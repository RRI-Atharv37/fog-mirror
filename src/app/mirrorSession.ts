import { captureStill } from "../capture/still";
import { ClipRecorder } from "../capture/clipRecorder";
import { Timelapse } from "../capture/timelapse";
import { createGl, detectCaps, type GpuCaps } from "../gl/context";
import type { AudioPipeline } from "../breath/audioPipeline";
import type { BlowScorer } from "../breath/blowScore";
import { BreathFusion, type BreathMode } from "../breath/breathFusion";
import { MouthTracker } from "../breath/mouth";
import type { BreathFeatures } from "../audio/features";
import { HandTracker } from "../input/handTracker";
import { PointerInput } from "../input/pointerInput";
import { autoBrushRadius, StrokeEmitter } from "../input/strokes";
import { TwoHandDetector } from "../input/twoHand";
import { computeCrop, type Vec2 } from "../media/mirrorSpace";
import type { PerceptionResult } from "../perception/landmarks";
import type { PerceptionClient } from "../perception/perceptionClient";
import { Renderer, type DebugView } from "../render/renderer";
import { PRESETS } from "../sim/presets";
import { Simulation } from "../sim/simulation";
import { StampQueue } from "../sim/stamps";
import { hideHint, showHint } from "../ui/hints";
import { Overlay } from "../ui/overlay";
import type { SettingsRow } from "../ui/settingsPanel";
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
const FACE_FRESH_MS = 300;
const BREATH_MODE_REPORT_MS = 500;
const FOG_ALL_RATE_PER_S = 1.2;
const FOG_ALL_DURATION_MS = 800;
// Screen heights; keeps the toolbar slider from being rewritten every frame.
const AUTO_BRUSH_REPORT_STEP = 0.0005;
// Reflection shift per unit of head offset from rest, in screen widths.
const PARALLAX_GAIN = 0.02;
const HEAD_REST: Vec2 = [0.5, 0.45];
const PARALLAX_EASE_OUT_S = 0.5;
const DROPLETS_ENABLED = new URLSearchParams(location.search).get("droplets") !== "0";
const DEBUG_VIEWS: DebugView[] = ["none", "fog", "water", "oil"];

/** Rows of the toolbar settings panel; later sprints add theirs here. */
export const SETTINGS_ROWS: SettingsRow[] = [{ id: "parallax", label: "Parallax", kind: "switch" }];

export interface PerceptionStats {
  backend: string;
  handMs: number;
  faceMs: number;
  hz: number;
  latencyMs: number;
}

export interface BreathStats {
  mode: BreathMode;
  audio: number;
  combined: number;
  on: boolean;
  noiseFloorDb: number;
  features: BreathFeatures | null;
}

export interface MirrorStats extends FrameStats {
  breath: BreathStats;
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
  brushLabel: "auto" | "slider";
  brushRadius: number;
  stepsPerFrame: number;
  simFormat: GpuCaps["floatTargets"];
}

export interface MirrorSession {
  setScene(scene: SceneId): void;
  cleanGlass(): void;
  setBrush(size: number, auto: boolean): void;
  getStats(): MirrorStats;
  /** Midpoint between the eyes in mirror space, or null while no face has been seen. */
  headPos(): Vec2 | null;
  /** Resolves with a PNG of the next rendered frame (no overlay, no cursor). */
  requestStill(): Promise<Blob>;
  readonly recorder: ClipRecorder;
  readonly timelapse: Timelapse;
  dispose(): void;
}

export function createMirrorSession(opts: {
  canvas: HTMLCanvasElement;
  video: HTMLVideoElement;
  scene: SceneId;
  perception: Promise<PerceptionClient>;
  startPerception: () => Promise<PerceptionClient>;
  /** Live brush radius of the primary hand while Auto is on. */
  onAutoBrush: (radius: number) => void;
  audio: { pipeline: AudioPipeline; scorer: BlowScorer } | null;
  /** Called at most twice a second, only when the mode changed. */
  onBreathMode: (mode: BreathMode) => void;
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
  sim.setDroplets(DROPLETS_ENABLED);
  let cleanRequested = false;
  let stillRequests: { resolve: (blob: Blob) => void; reject: (err: unknown) => void }[] = [];
  const recorder = new ClipRecorder(canvas);
  const timelapse = new Timelapse(canvas);
  const stamps = new StampQueue();
  const initial = loadSettings();
  const brush = { size: initial.brushSize, auto: initial.brushAuto };
  const pointer = new PointerInput(canvas, () => brush.size);
  const emitters = [new StrokeEmitter(), new StrokeEmitter()];
  const twoHand = new TwoHandDetector();
  const fusion = new BreathFusion();
  const mouth = new MouthTracker();
  let reportedMode: BreathMode | null = null;
  let modeReportedAt = 0;
  const scorer = opts.audio?.scorer ?? null;
  let lastFeatures: BreathFeatures | null = null;
  if (opts.audio) {
    opts.audio.pipeline.onFeatures = (f, t) => {
      lastFeatures = f;
      opts.audio?.scorer.push(f, t);
    };
  }
  let fogAllUntil = 0;
  const parallax: Vec2 = [0, 0];
  let reportedAutoBrush = 0;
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
    const crop = computeCrop(video.videoWidth, video.videoHeight, canvas.width, canvas.height);
    tracker.update(r, crop);
    // Only face frames carry a face; the frames between must not count as "lost".
    mouth.update(r.face, crop, r.t);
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
    const radii = tracker.slots.map((slot) =>
      brush.auto ? autoBrushRadius(slot.handScale) : brush.size,
    );
    tracker.slots.forEach((slot, i) => {
      emitters[i]?.emit(slot, radii[i] ?? brush.size, stamps, aspect);
    });
    if (twoHand.update(tracker.slots, now, aspect) === "fogAll") {
      fogAllUntil = now + FOG_ALL_DURATION_MS;
    }
    const primary = tracker.slots.findIndex((s) => s.role === "primary" && (s.present || s.held));
    const primaryRadius = radii[primary];
    if (
      brush.auto &&
      primaryRadius !== undefined &&
      Math.abs(primaryRadius - reportedAutoBrush) > AUTO_BRUSH_REPORT_STEP
    ) {
      reportedAutoBrush = primaryRadius;
      opts.onAutoBrush(primaryRadius);
    }
    const faceFresh = mouth.lastSeen > 0 && now - mouth.lastSeen < FACE_FRESH_MS;
    fusion.update(now, scorer?.likelihood ?? null, mouth.state, faceFresh);
    fusion.emit(stamps, dt);
    if (fusion.mode !== reportedMode && now - modeReportedAt >= BREATH_MODE_REPORT_MS) {
      reportedMode = fusion.mode;
      modeReportedAt = now;
      opts.onBreathMode(fusion.mode);
    }
    overlay.draw({
      breath: {
        on: fusion.active,
        level: fusion.strength,
        features: lastFeatures,
        floorDb: scorer?.calibration.noiseFloorDb ?? null,
        mode: fusion.mode,
        shape: fusion.mouthShape,
        location: fusion.location,
        mouthPos: faceFresh ? (mouth.state?.pos ?? null) : null,
        yaw: mouth.state?.yaw ?? 0,
      },
      slots: tracker.slots,
      brushRadii: radii,
      debug: isDebug(),
      face: tracker.lastFace,
      crop: computeCrop(video.videoWidth, video.videoHeight, canvas.width, canvas.height),
    });
    pointer.emit(stamps, aspect);
    sim.step(dt, stamps, aspect, {
      fogAllRate: now < fogAllUntil ? FOG_ALL_RATE_PER_S : 0,
      cleanOil: cleanRequested,
    });
    cleanRequested = false;
    const head = mouth.state?.headPos;
    if (head && faceFresh && loadSettings().parallax) {
      parallax[0] = (head[0] - HEAD_REST[0]) * PARALLAX_GAIN;
      parallax[1] = (head[1] - HEAD_REST[1]) * PARALLAX_GAIN;
    } else {
      const keep = Math.exp(-dt / (PARALLAX_EASE_OUT_S / 3));
      parallax[0] *= keep;
      parallax[1] *= keep;
    }
    renderer.render(sim.state, {
      crop: computeCrop(video.videoWidth, video.videoHeight, canvas.width, canvas.height),
      debugView: DEBUG_VIEWS[debugViewIndex] ?? "none",
      baseline,
      parallax: [parallax[0], parallax[1]],
      droplets: DROPLETS_ENABLED,
      simSize: sim.size,
      time: now / 1000,
      encode: sim.encode,
    });
    if (stillRequests.length > 0) {
      const waiting = stillRequests;
      stillRequests = [];
      const png = captureStill(canvas);
      for (const request of waiting) png.then(request.resolve, request.reject);
    }
    timelapse.sample(now);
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
    sim.setDroplets(DROPLETS_ENABLED);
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
    headPos: () => mouth.state?.headPos ?? null,
    requestStill: () =>
      new Promise<Blob>((resolve, reject) => {
        stillRequests.push({ resolve, reject });
      }),
    recorder,
    timelapse,
    getStats: () => ({
      breath: {
        mode: fusion.mode,
        audio: scorer?.likelihood ?? 0,
        combined: fusion.strength,
        on: fusion.active,
        noiseFloorDb: scorer?.calibration.noiseFloorDb ?? 0,
        features: lastFeatures,
      },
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
      brushLabel: brush.auto ? "auto" : "slider",
      brushRadius: brush.auto ? reportedAutoBrush : brush.size,
      stepsPerFrame: sim?.stepsLastFrame ?? 0,
      simFormat: sim?.format ?? caps.floatTargets,
    }),
    setScene(next) {
      scene = next;
      sim?.setPreset(PRESETS[next], true);
    },
    setBrush(size, auto) {
      brush.size = size;
      brush.auto = auto;
    },
    cleanGlass() {
      cleanRequested = true;
    },
    dispose() {
      disposed = true;
      if (opts.audio) opts.audio.pipeline.onFeatures = () => {};
      client?.dispose();
      client = null;
      overlay.dispose();
      recorder.dispose();
      timelapse.dispose();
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
