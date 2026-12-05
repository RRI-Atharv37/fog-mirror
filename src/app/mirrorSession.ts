import { createGl, detectCaps, type GpuCaps } from "../gl/context";
import { PointerInput } from "../input/pointerInput";
import { computeCrop } from "../media/mirrorSpace";
import { Renderer, type DebugView } from "../render/renderer";
import { PRESETS } from "../sim/presets";
import { Simulation } from "../sim/simulation";
import { StampQueue } from "../sim/stamps";
import { hideHint, showHint } from "../ui/hints";
import { debugLog, isDebug } from "./debug";
import { FrameClock, type FrameStats } from "./frameClock";
import { loadSettings, type SceneId } from "./settings";

const MAX_PIXEL_RATIO = 1.5;
const MAX_LONG_SIDE_PX = 2560;
const RESTORE_DELAY_MS = 1000;
const SIM_SIZE = { simScale: 0.5, simMaxLong: 960 };
const DEBUG_FILL_FOG = 0.9;
const DEBUG_VIEWS: DebugView[] = ["none", "fog", "water", "oil"];

export interface MirrorStats extends FrameStats {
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
    const aspect = canvas.width / canvas.height;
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
      cancelAnimationFrame(rafId);
      window.clearTimeout(restoreTimer);
      if (hasFrameCallback) video.cancelVideoFrameCallback(frameCallbackId);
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
