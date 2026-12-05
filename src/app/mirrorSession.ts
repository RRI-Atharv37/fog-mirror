import { createGl, detectCaps, type GpuCaps } from "../gl/context";
import { HandTracker } from "../input/handTracker";
import { PointerInput } from "../input/pointerInput";
import { computeCrop } from "../media/mirrorSpace";
import type { PerceptionResult } from "../perception/landmarks";
import type { PerceptionClient } from "../perception/perceptionClient";
import { Renderer, type DebugView } from "../render/renderer";
import { PRESETS } from "../sim/presets";
import { Simulation } from "../sim/simulation";
import { StampQueue } from "../sim/stamps";
import { hideHint, showHint } from "../ui/hints";
import { Overlay } from "../ui/overlay";
import { debugLog, isDebug } from "./debug";
import { FrameClock, type FrameStats } from "./frameClock";
import { loadSettings, type SceneId } from "./settings";

const MAX_PIXEL_RATIO = 1.5;
const MAX_LONG_SIDE_PX = 2560;
const RESTORE_DELAY_MS = 1000;
const SIM_SIZE = { simScale: 0.5, simMaxLong: 960 };
const DEBUG_FILL_FOG = 0.9;
const FACE_EVERY = 2;
const PERCEPTION_WIDTH_PX = 640;
const STAT_SMOOTHING = 0.1;
const DEBUG_VIEWS: DebugView[] = ["none", "fog", "water", "oil"];

export interface PerceptionStats {
  backend: string;
  handMs: number;
  faceMs: number;
  hz: number;
  latencyMs: number;
}

export interface MirrorStats extends FrameStats {
  perception: PerceptionStats | null;
  canvasW: number;
  canvasH: number;
  floatTargets: GpuCaps["floatTargets"];
  renderer: string;
  simW: number;
  simH: number;
  debugView: DebugView;
  baseline: boolean;
  scene: SceneId;
  stepsPerFrame: number;
  simFormat: GpuCaps["floatTargets"];
}

export interface MirrorSession {
  setScene(scene: SceneId): void;
  cleanGlass(): void;
  getStats(): MirrorStats;
  dispose(): void;
}

export function createMirrorSession(opts: {
  canvas: HTMLCanvasElement;
  video: HTMLVideoElement;
  scene: SceneId;
  perception: Promise<PerceptionClient>;
  startPerception: () => Promise<PerceptionClient>;
}): MirrorSession | null {
  const { canvas, video } = opts;
  let scene = opts.scene;
  const created = createGl(canvas);
  if (created === null) return null;
  const { gl } = created;
  let caps = created.caps;
  let renderer: Renderer | null = new Renderer(gl);
  let sim: Simulation | null = new Simulation(gl, caps);
  sim.setPreset(PRESETS[scene], true);
  let cleanRequested = false;
  const stamps = new StampQueue();
  const pointer = new PointerInput(canvas, () => loadSettings().brushSize);
  const clock = new FrameClock();
  const tracker = new HandTracker();
  const overlay = new Overlay(document.body);
  let client: PerceptionClient | null = null;
  let disposed = false;
  let perceptionStats: PerceptionStats | null = null;
  let lastResultAt = 0;
  let submitCount = 0;
  let debugViewIndex = 0;
  let baseline = false;

  let rafId = 0;
  let lost = false;
  let restoreTimer = 0;
  // Without requestVideoFrameCallback every frame is uploaded, which is
  // wasteful for a 30 fps camera on a 60 Hz display but always correct.
  const hasFrameCallback = "requestVideoFrameCallback" in video;
  let newVideoFrame = true;
  let frameCallbackId = 0;

  function watchVideoFrames(): void {
    frameCallbackId = video.requestVideoFrameCallback(() => {
      newVideoFrame = true;
      watchVideoFrames();
    });
  }
  if (hasFrameCallback) watchVideoFrames();

  let freshForPerception = true;
  let perceptionCallbackId = 0;
  function watchPerceptionFrames(): void {
    perceptionCallbackId = video.requestVideoFrameCallback(() => {
      freshForPerception = true;
      watchPerceptionFrames();
    });
  }
  if (hasFrameCallback) watchPerceptionFrames();

  function onPerceptionResult(r: PerceptionResult): void {
    const arrival = performance.now();
    tracker.update(
      r,
      computeCrop(video.videoWidth, video.videoHeight, canvas.width, canvas.height),
    );
    const prev = perceptionStats;
    const hz = lastResultAt > 0 ? 1000 / (arrival - lastResultAt) : 0;
    lastResultAt = arrival;
    const smooth = (old: number | undefined, next: number): number =>
      old === undefined || old === 0 ? next : old + (next - old) * STAT_SMOOTHING;
    perceptionStats = {
      backend: client?.backend ?? "none",
      handMs: smooth(prev?.handMs, r.handMs),
      faceMs: r.faceMs > 0 ? smooth(prev?.faceMs, r.faceMs) : (prev?.faceMs ?? 0),
      hz: hz > 0 ? smooth(prev?.hz, hz) : (prev?.hz ?? 0),
      latencyMs: smooth(prev?.latencyMs, arrival - r.t),
    };
  }

  function showTrackingFailed(): void {
    showHint(
      "tracking-failed",
      "Hand and face tracking couldn't load. You can still write with the mouse.",
      {
        action: { label: "Retry", run: retryPerception },
      },
    );
  }

  function onPerceptionFailed(): void {
    client?.dispose();
    client = null;
    showTrackingFailed();
  }

  function attachPerception(pending: Promise<PerceptionClient>): void {
    showHint("tracking-loading", "Loading hand tracking...");
    pending.then(
      (created) => {
        hideHint("tracking-loading");
        if (disposed) {
          created.dispose();
          return;
        }
        client = created;
        created.onResult = onPerceptionResult;
        created.onFailed = onPerceptionFailed;
      },
      (err: unknown) => {
        hideHint("tracking-loading");
        if (disposed) return;
        debugLog("perception failed", err);
        showTrackingFailed();
      },
    );
  }

  function retryPerception(): void {
    hideHint("tracking-failed");
    attachPerception(opts.startPerception());
  }
  attachPerception(opts.perception);

  // Called with the canvas laid out by CSS; the backing store follows it.
  function fitCanvas(): void {
    const ratio = Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO);
    let w = Math.max(1, Math.round(canvas.clientWidth * ratio));
    let h = Math.max(1, Math.round(canvas.clientHeight * ratio));
    const shrink = Math.min(1, MAX_LONG_SIDE_PX / Math.max(w, h));
    w = Math.max(1, Math.round(w * shrink));
    h = Math.max(1, Math.round(h * shrink));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    overlay.resize(w, h);
    renderer?.resize(w, h);
    sim?.resize(w, h, SIM_SIZE);
  }

  function frame(now: number): void {
    rafId = requestAnimationFrame(frame);
    const dt = clock.tick(now);
    if (renderer === null || sim === null || video.videoWidth === 0) return;
    if (!hasFrameCallback || newVideoFrame) {
      renderer.uploadVideo(video);
      newVideoFrame = false;
    }
    if (client !== null && (!hasFrameCallback || freshForPerception)) {
      if (client.submit(video, submitCount % FACE_EVERY === 0, PERCEPTION_WIDTH_PX)) {
        freshForPerception = false;
        submitCount += 1;
      }
    }
    const aspect = canvas.width / canvas.height;
    tracker.predict(now);
    overlay.draw({
      slots: tracker.slots,
      brushRadius: loadSettings().brushSize,
      debug: isDebug(),
      face: tracker.lastFace,
      crop: computeCrop(video.videoWidth, video.videoHeight, canvas.width, canvas.height),
    });
    pointer.emit(stamps, aspect);
    sim.step(dt, stamps, aspect, { fogAllRate: 0, cleanOil: cleanRequested });
    cleanRequested = false;
    renderer.render(sim.state, {
      crop: computeCrop(video.videoWidth, video.videoHeight, canvas.width, canvas.height),
      debugView: DEBUG_VIEWS[debugViewIndex] ?? "none",
      baseline,
      parallax: [0, 0],
      time: now / 1000,
      encode: sim.encode,
    });
  }

  function onContextLost(event: Event): void {
    // Without preventDefault the browser never fires webglcontextrestored.
    event.preventDefault();
    lost = true;
    cancelAnimationFrame(rafId);
    renderer = null;
    sim = null;
    showHint("gl-lost", "Graphics reset, restoring...");
    debugLog("webgl context lost");
  }

  function onContextRestored(): void {
    caps = detectCaps(gl);
    renderer = new Renderer(gl);
    sim = new Simulation(gl, caps);
    sim.setPreset(PRESETS[scene], true);
    fitCanvas();
    newVideoFrame = true;
    lost = false;
    hideHint("gl-lost");
    debugLog("webgl context restored");
    rafId = requestAnimationFrame(frame);
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
    if (!isDebug() || lost) return;
    switch (event.key.toLowerCase()) {
      case "l": {
        const ext = gl.getExtension("WEBGL_lose_context");
        if (ext === null) return;
        ext.loseContext();
        restoreTimer = window.setTimeout(() => ext.restoreContext(), RESTORE_DELAY_MS);
        break;
      }
      case "b":
        baseline = !baseline;
        break;
      case "v":
        debugViewIndex = (debugViewIndex + 1) % DEBUG_VIEWS.length;
        break;
      case "g":
        sim?.fill(DEBUG_FILL_FOG);
        break;
      case "c":
        sim?.fill(0);
        break;
    }
  }

  canvas.addEventListener("webglcontextlost", onContextLost);
  canvas.addEventListener("webglcontextrestored", onContextRestored);
  window.addEventListener("keydown", onKeyDown);
  const resizeObserver = new ResizeObserver(fitCanvas);
  resizeObserver.observe(canvas);
  fitCanvas();
  rafId = requestAnimationFrame(frame);

  return {
    getStats: () => ({
      ...clock.stats(),
      perception: perceptionStats,
      canvasW: canvas.width,
      canvasH: canvas.height,
      floatTargets: caps.floatTargets,
      renderer: caps.renderer,
      simW: sim?.size.width ?? 0,
      simH: sim?.size.height ?? 0,
      debugView: DEBUG_VIEWS[debugViewIndex] ?? "none",
      baseline,
      scene,
      stepsPerFrame: sim?.stepsLastFrame ?? 0,
      simFormat: sim?.format ?? caps.floatTargets,
    }),
    setScene(next) {
      scene = next;
      sim?.setPreset(PRESETS[next], true);
    },
    cleanGlass() {
      cleanRequested = true;
    },
    dispose() {
      disposed = true;
      client?.dispose();
      client = null;
      overlay.dispose();
      hideHint("tracking-loading");
      hideHint("tracking-failed");
      cancelAnimationFrame(rafId);
      window.clearTimeout(restoreTimer);
      if (hasFrameCallback) {
        video.cancelVideoFrameCallback(frameCallbackId);
        video.cancelVideoFrameCallback(perceptionCallbackId);
      }
      resizeObserver.disconnect();
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("webglcontextrestored", onContextRestored);
      window.removeEventListener("keydown", onKeyDown);
      hideHint("gl-lost");
      pointer.dispose();
      renderer?.dispose();
      renderer = null;
      sim?.dispose();
      sim = null;
    },
  };
}
