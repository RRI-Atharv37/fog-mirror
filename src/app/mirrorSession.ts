import { captureStill } from "../capture/still";
import { ClipRecorder } from "../capture/clipRecorder";
import { Timelapse } from "../capture/timelapse";
import { createGl, detectCaps, type GpuCaps } from "../gl/context";
import type { AudioPipeline } from "../breath/audioPipeline";
import type { BlowScorer } from "../breath/blowScore";
import { MlBreathDetector } from "../breath/mlBreath";
import { BreathFusion, type BreathMode } from "../breath/breathFusion";
import { MouthTracker } from "../breath/mouth";
import type { BreathFeatures } from "../audio/features";
import { acceptedReaction, buildTemplates } from "../gestures/templates";
import { recognize, type Recognition } from "../gestures/pdollar";
import { ReactionPlayer } from "../gestures/reactions";
import { GestureRecorder, type RecordedGesture } from "../gestures/recorder";
import { HandTracker } from "../input/handTracker";
import { PointerInput } from "../input/pointerInput";
import { autoBrushRadius, StrokeEmitter } from "../input/strokes";
import { TwoHandDetector } from "../input/twoHand";
import { computeCrop, type Vec2 } from "../media/mirrorSpace";
import type { PerceptionResult } from "../perception/landmarks";
import type { Backend, PerceptionClient } from "../perception/perceptionClient";
import { Renderer, type DebugView } from "../render/renderer";
import { SteamLayer } from "../render/steam";
import { PRESETS } from "../sim/presets";
import { Simulation } from "../sim/simulation";
import { StampQueue } from "../sim/stamps";
import { hideHint, showHint } from "../ui/hints";
import { Overlay } from "../ui/overlay";
import type { SettingsRow } from "../ui/settingsPanel";
import { debugLog, isDebug } from "./debug";
import { FrameClock, type FrameStats } from "./frameClock";
import { TierGovernor, TIERS } from "./qualityTiers";
import { IdleReset } from "./kiosk";
import { loadSettings, saveSettings, type SceneId, type TierId } from "./settings";

const MAX_PIXEL_RATIO = 1.5;
const MAX_LONG_SIDE_PX = 2560;
const RESTORE_DELAY_MS = 1000;
// A GPU process that keeps crashing may never fire webglcontextrestored.
const RESTORE_TIMEOUT_MS = 5000;
const DEBUG_FILL_FOG = 0.9;
const START_TIER: TierId = "medium";
const LOW_LIGHT_LUMA = 0.22;
const LOW_LIGHT_AFTER_MS = 3000;
const LOW_LIGHT_HINT_EVERY_MS = 60_000;
const LOW_LIGHT_HINT_MS = 8000;
const TIER_HINT_MS = 2500;
const TIER_LABEL: Record<TierId, string> = { high: "High", medium: "Medium", low: "Low" };
const STAT_SMOOTHING = 0.1;
const FACE_FRESH_MS = 300;
// Face frames may be this many face periods apart (jitter, a dropped frame) and still count.
const FACE_CADENCE_MARGIN = 2.5;
// Audio frames arrive every ~11 ms; a gap this long means the context or the mic stopped.
const AUDIO_STALE_MS = 300;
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
// A face frame arrives every few perception frames; this bridges the gaps.
const KIOSK_PRESENT_GRACE_MS = 1000;
const ML_FAILED_HINT_MS = 6000;
// Crashes that move to the next tracking backend; one more inside the window gives up.
const MAX_FALLBACKS_PER_WINDOW = 2;
const CRASH_WINDOW_MS = 60_000;
// Nobody can press Retry at a kiosk, so tracking retries itself, backing off to 5 min.
const KIOSK_RETRY_MS = [5000, 30_000, 120_000, 300_000];
// A backend that ran this long was healthy; the next failure starts the back-off again.
const KIOSK_STABLE_MS = 300_000;
const DEBUG_VIEWS: DebugView[] = ["none", "fog", "water", "oil"];

/** Rows of the toolbar settings panel; later sprints add theirs here. */
export const SETTINGS_ROWS: SettingsRow[] = [
  { id: "parallax", label: "Parallax", kind: "switch" },
  { id: "steam", label: "Steam", kind: "switch" },
  { id: "gestureReactions", label: "Drawing reactions", kind: "switch" },
  { id: "mlBreath", label: "ML breath detector", kind: "switch" },
  {
    id: "tierOverride",
    label: "Quality",
    kind: "select",
    options: [
      { label: "Auto", value: null },
      { label: "High", value: "high" },
      { label: "Medium", value: "medium" },
      { label: "Low", value: "low" },
    ],
  },
];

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
  detector: "handcrafted" | "yamnet";
  yamnetMs: number;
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
  tier: TierId;
  tierAuto: boolean;
}

export interface MirrorAudio {
  pipeline: AudioPipeline;
  scorer: BlowScorer;
}

export interface MirrorSession {
  setScene(scene: SceneId): void;
  /** Replaces the breath audio; null when the microphone stopped (the owner disposes the pipeline). */
  setAudio(audio: MirrorAudio | null): void;
  /** null selects Auto. Shows a short hint, since only the user's own change calls this. */
  setTierOverride(tier: TierId | null): void;
  cleanGlass(): void;
  setBrush(size: number, auto: boolean): void;
  /** Loads the YAMNet detector on first use; on failure shows a hint and reverts the setting. */
  setMlBreath(on: boolean): void;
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
  /** Starts the tracking chain, after `startAfter` when that backend just crashed. */
  startPerception: (startAfter?: Backend) => Promise<PerceptionClient>;
  /** Live brush radius of the primary hand while Auto is on. */
  onAutoBrush: (radius: number) => void;
  audio: MirrorAudio | null;
  /** Called at most twice a second, only when the mode changed. */
  onBreathMode: (mode: BreathMode) => void;
  /** The camera track ended (unplugged or revoked); the owner shows a retry screen. */
  onCameraEnded: () => void;
  /** Installation mode: no time-lapse sampling, and the glass resets when nobody is there. */
  kiosk: boolean;
}): MirrorSession | null {
  const { canvas, video } = opts;
  let scene = opts.scene;
  const created = createGl(canvas);
  if (created === null) return null;
  const { gl } = created;
  let caps = created.caps;
  let renderer: Renderer | null = new Renderer(gl);
  let steam: SteamLayer | null = new SteamLayer(gl);
  let sim: Simulation | null = new Simulation(gl, caps);
  sim.setPreset(PRESETS[scene], true);
  let cleanRequested = false;
  let stillRequests: { resolve: (blob: Blob) => void; reject: (err: unknown) => void }[] = [];
  const recorder = new ClipRecorder(canvas);
  const timelapse = new Timelapse(canvas);
  const stamps = new StampQueue();
  const initial = loadSettings();
  const governor = new TierGovernor(initial.tierOverride ?? START_TIER, initial.tierOverride);
  // Fog 0..1.2 and water 0..3 are squeezed into 8 bits there; High would not look better.
  if (caps.floatTargets === "rgba8") governor.setCeiling("medium");
  let tier = governor.current;
  let lastFrameAt = 0;
  let presentAt = performance.now();
  let lastLuma: number | null = null;
  let lastLowLightHintAt = Number.NEGATIVE_INFINITY;
  const brush = { size: initial.brushSize, auto: initial.brushAuto };
  const pointer = new PointerInput(canvas, () => brush.size);
  const emitters = [new StrokeEmitter(), new StrokeEmitter()];
  const twoHand = new TwoHandDetector();
  const gestureRecorder = new GestureRecorder();
  const gestureTemplates = buildTemplates();
  const reactions = new ReactionPlayer();
  const idleReset = new IdleReset();
  let lastGesture: (Recognition & { accepted: boolean }) | null = null;
  const fusion = new BreathFusion();
  const mouth = new MouthTracker();
  let reportedMode: BreathMode | null = null;
  let modeReportedAt = 0;
  let audio: MirrorAudio | null = null;
  let scorer: BlowScorer | null = null;
  let lastFeatures: BreathFeatures | null = null;
  let lastFeaturesAt = Number.NEGATIVE_INFINITY;
  let ml: MlBreathDetector | null = null;
  let mlLoading = false;
  let fogAllUntil = 0;
  const parallax: Vec2 = [0, 0];
  let reportedAutoBrush = 0;
  const clock = new FrameClock();
  const tracker = new HandTracker();
  const overlay = new Overlay(document.body);
  let client: PerceptionClient | null = null;
  let attachedAt = 0;
  let crashTimes: number[] = [];
  let kioskRetryStep = 0;
  let kioskRetryTimer = 0;
  let disposed = false;
  let perceptionStats: PerceptionStats | null = null;
  let lastResultAt = 0;
  let submitCount = 0;
  let debugViewIndex = 0;
  let baseline = false;

  let rafId = 0;
  let lost = false;
  let restoreTimer = 0;
  let restoreTimeoutTimer = 0;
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
    if (r.hands.length > 0 || r.face !== null) presentAt = arrival;
    if (r.luma !== null) lastLuma = r.luma;
    // Only face frames carry a face; the frames between must not count as "lost".
    mouth.update(r.face, r.faceRan, crop, r.t);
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

  // A face is lost when a face-detection frame found none, not when time passes:
  // slow backends run face detection only every few hundred ms. The ceiling still
  // ends a face whose frames stopped arriving.
  function isFaceFresh(now: number, faceEvery: number): boolean {
    const seen = mouth.lastSeen;
    if (seen === 0 || seen < mouth.lastRun) return false;
    const hz = perceptionStats?.hz ?? 0;
    const cadenceMs = hz > 0 ? FACE_CADENCE_MARGIN * faceEvery * (1000 / hz) : 0;
    return now - seen < Math.max(FACE_FRESH_MS, cadenceMs);
  }

  function setAudio(next: MirrorAudio | null): void {
    if (audio !== null) audio.pipeline.onFeatures = () => {};
    ml?.dispose();
    ml = null;
    audio = next;
    scorer = next?.scorer ?? null;
    lastFeatures = null;
    lastFeaturesAt = Number.NEGATIVE_INFINITY;
    if (next === null) return;
    next.pipeline.onFeatures = (f, t) => {
      lastFeatures = f;
      lastFeaturesAt = performance.now();
      next.scorer.push(f, t);
    };
    if (loadSettings().mlBreath) setMlBreath(true);
  }

  function setMlBreath(on: boolean): void {
    if (!on) {
      ml?.dispose();
      ml = null;
      return;
    }
    if (audio === null || ml !== null || mlLoading) return;
    mlLoading = true;
    showHint("ml-loading", "Loading the ML breath detector...");
    const loadingFor = audio;
    MlBreathDetector.create(audio.pipeline).then(
      (detector) => {
        mlLoading = false;
        hideHint("ml-loading");
        // The user may have switched it off, left, or lost the microphone while the model loaded.
        if (disposed || audio !== loadingFor || !loadSettings().mlBreath) {
          detector.dispose();
          return;
        }
        ml = detector;
        detector.onFailed = () => {
          if (ml !== detector) return;
          detector.dispose();
          ml = null;
          revertMlBreath();
        };
      },
      (err: unknown) => {
        mlLoading = false;
        hideHint("ml-loading");
        debugLog("ml breath detector failed", err);
        revertMlBreath();
      },
    );
  }

  function revertMlBreath(): void {
    saveSettings({ mlBreath: false });
    showHint("ml-failed", "The ML breath detector couldn't load, so the built-in one is used.", {
      durationMs: ML_FAILED_HINT_MS,
    });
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

  function onTrackingLost(): void {
    if (!opts.kiosk) {
      showTrackingFailed();
      return;
    }
    const delay = KIOSK_RETRY_MS[Math.min(kioskRetryStep, KIOSK_RETRY_MS.length - 1)];
    kioskRetryStep += 1;
    window.clearTimeout(kioskRetryTimer);
    kioskRetryTimer = window.setTimeout(retryPerception, delay);
  }

  function onPerceptionFailed(failed: PerceptionClient): void {
    // A replaced client's worker can still report an error while it shuts down.
    if (failed !== client) return;
    client = null;
    failed.dispose();
    const now = performance.now();
    if (now - attachedAt > KIOSK_STABLE_MS) kioskRetryStep = 0;
    crashTimes = crashTimes.filter((at) => now - at < CRASH_WINDOW_MS);
    crashTimes.push(now);
    if (crashTimes.length > MAX_FALLBACKS_PER_WINDOW) {
      debugLog("tracking crashed too often", failed.backend);
      onTrackingLost();
      return;
    }
    // ARCHITECTURE §7: a crashed backend hands over to the next one in the chain.
    debugLog("tracking backend crashed", failed.backend);
    attachPerception(opts.startPerception(failed.backend));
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
        // Slower backends cannot feed the faster tiers' cadence.
        if (created.backend === "main-cpu") governor.setCeiling("low");
        else if (created.backend === "worker-cpu") governor.demoteTo("low", performance.now());
        applyTier(governor.current);
        presentAt = performance.now();
        attachedAt = presentAt;
        created.onResult = onPerceptionResult;
        created.onFailed = () => onPerceptionFailed(created);
      },
      (err: unknown) => {
        hideHint("tracking-loading");
        if (disposed) return;
        debugLog("perception failed", err);
        onTrackingLost();
      },
    );
  }

  function retryPerception(): void {
    hideHint("tracking-failed");
    crashTimes = [];
    attachPerception(opts.startPerception());
  }
  attachPerception(opts.perception);

  // Called with the canvas laid out by CSS; the backing store follows it.
  function fitCanvas(): void {
    // A size change mid-clip corrupts the file or stops the recorder; CSS keeps stretching the canvas.
    if (recorder.capturing) return;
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
    sim?.resize(w, h, TIERS[tier]);
  }

  // Zooming or moving the window to another monitor changes devicePixelRatio
  // without changing the canvas CSS size, so the ResizeObserver stays silent.
  // The query only matches the current ratio, so each change re-arms it.
  let pixelRatioQuery: MediaQueryList | null = null;
  function watchPixelRatio(): void {
    pixelRatioQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    pixelRatioQuery.addEventListener("change", onPixelRatioChange, { once: true });
  }
  function onPixelRatioChange(): void {
    fitCanvas();
    watchPixelRatio();
  }

  // The sim keeps its state across a resize (it is resampled), so a tier
  // change never wipes the glass.
  function applyTier(next: TierId, force = false): void {
    if (next === tier && !force) return;
    tier = next;
    const spec = TIERS[next];
    renderer?.setPyramid(spec.pyramidLevels, spec.pyramidBase);
    sim?.setDroplets(spec.droplets && DROPLETS_ENABLED);
    sim?.resize(canvas.width, canvas.height, spec);
    debugLog("quality tier", next);
  }

  function checkLowLight(now: number): void {
    if (
      lastLuma !== null &&
      lastLuma < LOW_LIGHT_LUMA &&
      now - presentAt > LOW_LIGHT_AFTER_MS &&
      now - lastLowLightHintAt > LOW_LIGHT_HINT_EVERY_MS
    ) {
      lastLowLightHintAt = now;
      showHint("low-light", "More light on your face and hands will help tracking.", {
        durationMs: LOW_LIGHT_HINT_MS,
      });
    }
  }

  // Matching is a few hundred thousand distance evaluations: it runs after the frame that
  // ended the gesture, not inside it.
  function recognizeLater(gesture: RecordedGesture, aspect: number): void {
    setTimeout(() => {
      if (disposed || !loadSettings().gestureReactions) return;
      const result = recognize(gesture.points, gestureTemplates);
      const reaction = acceptedReaction(result);
      lastGesture = result === null ? null : { ...result, accepted: reaction !== null };
      debugLog("gesture", result?.name, result?.score, result?.second, reaction);
      if (reaction !== null && !reactions.busy) {
        reactions.start(reaction, gesture.bbox, performance.now(), aspect, {
          shower: scene === "shower",
          droplets: TIERS[tier].droplets && DROPLETS_ENABLED,
        });
      }
    }, 0);
  }

  function frame(now: number): void {
    rafId = requestAnimationFrame(frame);
    const dt = clock.tick(now);
    const intervalMs = lastFrameAt === 0 ? 0 : now - lastFrameAt;
    lastFrameAt = now;
    if (renderer === null || sim === null || video.videoWidth === 0) return;
    if (intervalMs > 0) {
      const next = governor.update(intervalMs, now, recorder.recording);
      if (next !== null) applyTier(next);
    }
    checkLowLight(now);
    let videoChanged = false;
    if (!hasFrameCallback || newVideoFrame) {
      videoChanged = renderer.uploadVideo(video);
      newVideoFrame = false;
    }
    const crop = computeCrop(video.videoWidth, video.videoHeight, canvas.width, canvas.height);
    const spec = TIERS[tier];
    // Hidden tabs usually stop rAF anyway; this covers browsers that keep ticking.
    if (!document.hidden && client !== null && (!hasFrameCallback || freshForPerception)) {
      if (client.submit(video, submitCount % spec.faceEvery === 0, spec.cameraWidthPx)) {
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
    const faceFresh = isFaceFresh(now, spec.faceEvery);
    if (ml !== null && scorer !== null && lastFeatures !== null) {
      ml.update(lastFeatures.rmsDb, scorer.calibration.noiseFloorDb, now);
    }
    // The likelihoods only change when audio arrives; without it they would hold
    // their last value, so a breath that was on would keep fogging.
    const audioFresh = now - lastFeaturesAt <= AUDIO_STALE_MS;
    const audioLikelihood = !audioFresh
      ? null
      : ml !== null
        ? ml.likelihood
        : (scorer?.likelihood ?? null);
    fusion.update(now, audioLikelihood, mouth.state, faceFresh);
    fusion.emit(stamps, dt, aspect);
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
      crop,
      gesture: lastGesture,
    });
    pointer.emit(stamps, aspect);
    if (loadSettings().gestureReactions) {
      const penSlot = tracker.slots.find(
        (s) => s.role === "primary" && s.present && !s.held && s.fsm.state === "pen",
      );
      gestureRecorder.feed(penSlot?.predicted ?? pointer.penPoint, now, aspect);
      const gesture = gestureRecorder.poll(now);
      if (gesture !== null) recognizeLater(gesture, aspect);
      reactions.emit(stamps, now, aspect);
    } else {
      gestureRecorder.reset();
      reactions.cancel();
    }
    if (opts.kiosk && idleReset.update(now - presentAt < KIOSK_PRESENT_GRACE_MS, now)) {
      cleanRequested = true;
      sim.setPreset(PRESETS[scene], true);
    }
    sim.step(dt, stamps, aspect, {
      fogAllRate: now < fogAllUntil ? FOG_ALL_RATE_PER_S : 0,
      cleanOil: cleanRequested,
    });
    cleanRequested = false;
    const head = mouth.state?.headPos;
    if (head && faceFresh && spec.parallax && loadSettings().parallax) {
      parallax[0] = (head[0] - HEAD_REST[0]) * PARALLAX_GAIN;
      // GL uv y points up while head y grows downward in mirror space.
      parallax[1] = -(head[1] - HEAD_REST[1]) * PARALLAX_GAIN;
    } else {
      const keep = Math.exp(-dt / (PARALLAX_EASE_OUT_S / 3));
      parallax[0] *= keep;
      parallax[1] *= keep;
    }
    renderer.render(
      sim.state,
      {
        crop,
        debugView: DEBUG_VIEWS[debugViewIndex] ?? "none",
        baseline,
        parallax: [parallax[0], parallax[1]],
        droplets: spec.droplets && DROPLETS_ENABLED,
        simSize: sim.size,
        time: now / 1000,
        encode: sim.encode,
      },
      videoChanged,
    );
    if (scene === "shower" && spec.steam && steam !== null && loadSettings().steam) {
      steam.update(dt);
      steam.draw(aspect);
    }
    if (stillRequests.length > 0) {
      const waiting = stillRequests;
      stillRequests = [];
      const png = captureStill(canvas);
      for (const request of waiting) png.then(request.resolve, request.reject);
    }
    if (!document.hidden && !opts.kiosk) timelapse.sample(now);
  }

  function onContextLost(event: Event): void {
    // Without preventDefault the browser never fires webglcontextrestored.
    event.preventDefault();
    lost = true;
    cancelAnimationFrame(rafId);
    renderer = null;
    steam = null;
    sim = null;
    rejectStillRequests();
    showHint("gl-lost", "Graphics reset, restoring...");
    window.clearTimeout(restoreTimeoutTimer);
    restoreTimeoutTimer = window.setTimeout(() => {
      showHint("gl-lost", "Graphics couldn't be restored.", {
        action: { label: "Reload", run: () => location.reload() },
      });
    }, RESTORE_TIMEOUT_MS);
    debugLog("webgl context lost");
  }

  // A still waits for a rendered frame, which will not come after the session
  // closes or the context is lost.
  function rejectStillRequests(): void {
    const waiting = stillRequests;
    stillRequests = [];
    for (const request of waiting) request.reject(new Error("Mirror closed"));
  }

  function onContextRestored(): void {
    window.clearTimeout(restoreTimeoutTimer);
    caps = detectCaps(gl);
    renderer = new Renderer(gl);
    steam = new SteamLayer(gl);
    sim = new Simulation(gl, caps);
    sim.setPreset(PRESETS[scene], true);
    if (caps.floatTargets === "rgba8") governor.setCeiling("medium");
    applyTier(governor.current, true);
    fitCanvas();
    newVideoFrame = true;
    lost = false;
    hideHint("gl-lost");
    debugLog("webgl context restored");
    rafId = requestAnimationFrame(frame);
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
    if (!isDebug() || lost || opts.kiosk) return;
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
  // After a hidden spell nothing was tracked, which is not a sign of poor light.
  function onVisibilityChange(): void {
    if (!document.hidden) presentAt = performance.now();
  }
  document.addEventListener("visibilitychange", onVisibilityChange);

  const cameraTracks =
    video.srcObject instanceof MediaStream ? video.srcObject.getVideoTracks() : [];
  const onTrackEnded = (): void => {
    if (!disposed) opts.onCameraEnded();
  };
  for (const track of cameraTracks) track.addEventListener("ended", onTrackEnded);

  const resizeObserver = new ResizeObserver(fitCanvas);
  resizeObserver.observe(canvas);
  recorder.onEnded = fitCanvas;
  watchPixelRatio();
  applyTier(tier, true);
  fitCanvas();
  setAudio(opts.audio);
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
        audio: ml !== null ? ml.likelihood : (scorer?.likelihood ?? 0),
        combined: fusion.strength,
        on: fusion.active,
        noiseFloorDb: scorer?.calibration.noiseFloorDb ?? 0,
        features: lastFeatures,
        detector: ml !== null ? "yamnet" : "handcrafted",
        yamnetMs: ml?.lastClassifyMs ?? 0,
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
      tier,
      tierAuto: governor.auto,
    }),
    setTierOverride(next) {
      governor.setOverride(next);
      applyTier(governor.current);
      showHint("quality", `Quality: ${next === null ? "Auto" : TIER_LABEL[governor.current]}`, {
        durationMs: TIER_HINT_MS,
      });
    },
    setScene(next) {
      scene = next;
      sim?.setPreset(PRESETS[next], true);
    },
    setBrush(size, auto) {
      brush.size = size;
      brush.auto = auto;
    },
    setMlBreath,
    setAudio,
    cleanGlass() {
      cleanRequested = true;
    },
    dispose() {
      disposed = true;
      setAudio(null);
      hideHint("ml-loading");
      client?.dispose();
      client = null;
      overlay.dispose();
      recorder.dispose();
      timelapse.dispose();
      hideHint("tracking-loading");
      hideHint("tracking-failed");
      cancelAnimationFrame(rafId);
      window.clearTimeout(restoreTimer);
      window.clearTimeout(restoreTimeoutTimer);
      window.clearTimeout(kioskRetryTimer);
      rejectStillRequests();
      if (hasFrameCallback) {
        video.cancelVideoFrameCallback(frameCallbackId);
        video.cancelVideoFrameCallback(perceptionCallbackId);
      }
      resizeObserver.disconnect();
      pixelRatioQuery?.removeEventListener("change", onPixelRatioChange);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      for (const track of cameraTracks) track.removeEventListener("ended", onTrackEnded);
      hideHint("low-light");
      hideHint("quality");
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("webglcontextrestored", onContextRestored);
      window.removeEventListener("keydown", onKeyDown);
      hideHint("gl-lost");
      pointer.dispose();
      renderer?.dispose();
      renderer = null;
      steam?.dispose();
      steam = null;
      sim?.dispose();
      sim = null;
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
