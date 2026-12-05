import { BlowScorer, type Calibration } from "../breath/blowScore";
import { AudioPipeline } from "../breath/audioPipeline";
import { CameraError, openCamera, type CameraHandle } from "../media/camera";
import { openMicrophone, type MicResult } from "../media/microphone";
import { h } from "../ui/dom";
import { showHint } from "../ui/hints";
import { PerfHud } from "../ui/perfHud";
import { renderCalibration } from "../ui/screens/calibration";
import { renderFatal } from "../ui/screens/fatal";
import { renderLanding } from "../ui/screens/landing";
import { renderLegal, type LegalPage } from "../ui/screens/legal";
import { renderSceneSelect } from "../ui/screens/sceneSelect";
import { saveBlob, timestampName } from "../capture/saveBlob";
import { flashScreen } from "../ui/flash";
import { openExportPanel } from "../ui/screens/exportPanel";
import { Toolbar } from "../ui/toolbar";
import { debugLog, isDebug, onDebugChange } from "./debug";
import { isKiosk } from "./kiosk";
import { PerceptionClient } from "../perception/perceptionClient";
import {
  createMirrorSession,
  SETTINGS_ROWS,
  type MirrorAudio,
  type MirrorSession,
} from "./mirrorSession";
import { loadSettings, saveSettings } from "./settings";

type FlowState =
  | "landing"
  | "requestCamera"
  | "cameraBlocked"
  | "noCamera"
  | "cameraBusy"
  | "cameraFailed"
  | "cameraEnded"
  | "noWebgl"
  | "requestMic"
  | "sceneSelect"
  | "calibrating"
  | "mirror";

const LEGAL_PAGES: readonly LegalPage[] = ["privacy", "cookies", "terms", "credits"];
const MIC_HINT_MS = 8000;
const HUD_PERIOD_MS = 250;
const BLOW_TEST_MIN_LIKELIHOOD = 0.3;
const WEAK_MIC_OFFSET_STEP_DB = 4;
const MIN_LEVEL_OFFSET_DB = 1;
const NOISY_FLOOR_DB = -35;

const KIOSK_NOTICE = "Processed on this device. Nothing is recorded.";

const MESSAGES = {
  noWebgl:
    "Fog Mirror needs WebGL2, which this browser doesn't provide. Try a current Chrome, Edge or Firefox.",
  cameraBlocked:
    "Camera access is blocked. Allow the camera for this site (the camera icon in the address bar), then press Retry.",
  noCamera: "No camera found. Connect one and press Retry.",
  cameraBusy: "Your camera is in use by another app. Close it and press Retry.",
  cameraEnded: "The camera stopped. Reconnect it and press Retry.",
  micDenied: "Microphone off: purse your lips and hold to fog the glass.",
  micWeak: "Try blowing closer to your laptop's microphone.",
  noisy: "It's noisy here, so breath detection may misfire.",
  micFiltered: "Your browser is filtering the microphone, so breath detection may be weaker.",
  micStopped: "The microphone stopped, so breath uses your lips only.",
} as const;

function hasWebgl2(): boolean {
  const gl = document.createElement("canvas").getContext("webgl2");
  if (gl === null) return false;
  // Browsers cap live contexts, and an unreferenced one lingers until GC.
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return true;
}

function legalPageFromHash(): LegalPage | null {
  const match = /^#\/(\w+)$/.exec(location.hash);
  const name = match?.[1];
  return LEGAL_PAGES.find((page) => page === name) ?? null;
}

export function startFlow(root: HTMLElement): void {
  const screenHost = root.appendChild(h("div"));
  const overlayHost = root.appendChild(h("div"));
  const hud = new PerfHud(root);

  let camera: CameraHandle | null = null;
  let session: MirrorSession | null = null;
  let mic: MicResult | null = null;
  let micDenied = false;
  let audio: MirrorAudio | null = null;
  let cameraFailureName = "";
  let cleanupScreen: (() => void) | null = null;
  let cleanupLegal: (() => void) | null = null;
  let cleanupSceneOverlay: (() => void) | null = null;
  let pushedLegalRoute = false;
  let perception: Promise<PerceptionClient> | null = null;
  let toolbar: Toolbar | null = null;

  function hudLines(): string[] {
    const track = camera?.stream.getVideoTracks()[0];
    const s = track?.getSettings();
    const cameraLine = s ? `${s.width ?? "?"}x${s.height ?? "?"}@${s.frameRate ?? "?"}` : "none";
    const micLine = micDenied ? "denied" : mic ? "on" : "off";
    const ignored =
      mic && mic.ignoredConstraints.length > 0 ? mic.ignoredConstraints.join(", ") : "none";
    const gpu = session?.getStats();
    return [
      gpu ? `fps ${gpu.fps.toFixed(1)}` : "fps -",
      gpu
        ? `frame avg/p95 ${gpu.frameMsAvg.toFixed(1)}/${gpu.frameMsP95.toFixed(1)} ms`
        : "frame avg/p95 -",
      gpu ? `canvas ${gpu.canvasW}x${gpu.canvasH}` : "canvas -",
      gpu ? `sim ${gpu.simW}x${gpu.simH}` : "sim -",
      gpu ? `scene ${gpu.scene}` : "scene -",
      gpu ? `tier ${gpu.tier}${gpu.tierAuto ? " (auto)" : ""}` : "tier -",
      gpu
        ? `breath ${gpu.breath.mode} a ${gpu.breath.audio.toFixed(2)} b ${gpu.breath.combined.toFixed(2)} ${gpu.breath.on ? "on" : "off"}`
        : "breath -",
      gpu && audio ? `noise floor ${gpu.breath.noiseFloorDb.toFixed(1)} dB` : "noise floor -",
      gpu && audio
        ? `detector ${gpu.breath.detector} yamnet ${gpu.breath.yamnetMs.toFixed(1)} ms`
        : "detector -",
      gpu?.breath.features
        ? `blow rms ${gpu.breath.features.rmsDb.toFixed(1)} low ${gpu.breath.features.lowRatio.toFixed(2)} flat ${gpu.breath.features.flatness.toFixed(2)} voice ${gpu.breath.features.voicing.toFixed(2)}`
        : "blow features -",
      gpu ? `brush ${gpu.brushLabel} ${gpu.brushRadius.toFixed(3)}` : "brush -",
      gpu ? `steps/frame ${gpu.stepsPerFrame}` : "steps/frame -",
      gpu ? `sim format ${gpu.simFormat}` : "sim format -",
      gpu ? `view ${gpu.debugView}${gpu.baseline ? " (baseline)" : ""}` : "view -",
      gpu ? `float targets ${gpu.floatTargets}` : "float targets -",
      gpu ? `renderer ${gpu.renderer}` : "renderer -",
      `tracking ${gpu?.perception?.backend ?? "-"}`,
      `hand ms ${gpu?.perception?.handMs.toFixed(1) ?? "-"}`,
      `face ms ${gpu?.perception?.faceMs.toFixed(1) ?? "-"}`,
      `perception Hz ${gpu?.perception?.hz.toFixed(1) ?? "-"}`,
      `latency ms ${gpu?.perception?.latencyMs.toFixed(1) ?? "-"}`,
      `camera ${cameraLine}`,
      `mic ${micLine}`,
      `mic constraints ignored: ${ignored}`,
    ];
  }

  // Only runs while the HUD is visible so normal use pays nothing for it.
  let hudTimer = 0;
  function startHudLoop(): void {
    hud.setLines(hudLines());
    hudTimer = window.setInterval(() => hud.setLines(hudLines()), HUD_PERIOD_MS);
  }
  onDebugChange((on) => {
    if (on) startHudLoop();
    else window.clearInterval(hudTimer);
  });
  if (isDebug()) startHudLoop();

  function stopStream(stream: MediaStream): void {
    for (const track of stream.getTracks()) track.stop();
  }

  function releaseCamera(handle: CameraHandle): void {
    stopStream(handle.stream);
    handle.video.remove();
  }

  function onCameraError(err: unknown): void {
    if (!(err instanceof CameraError)) throw err;
    switch (err.kind) {
      case "blocked":
        go("cameraBlocked");
        break;
      case "notFound":
        go("noCamera");
        break;
      case "busy":
        go("cameraBusy");
        break;
      case "unknown":
        cameraFailureName = err.message;
        go("cameraFailed");
        break;
    }
  }

  function showMicHints(): void {
    if (micDenied) showHint("mic", MESSAGES.micDenied, { durationMs: MIC_HINT_MS });
    else if (mic && mic.ignoredConstraints.length > 0) {
      showHint("mic", MESSAGES.micFiltered, { durationMs: MIC_HINT_MS });
    }
  }

  // A weak blow test lowers the level threshold; a loud room only warns.
  function applyBlowTest(c: Calibration, peak: number | null): Calibration {
    let result = c;
    if (peak !== null && peak < BLOW_TEST_MIN_LIKELIHOOD) {
      showHint("mic-weak", MESSAGES.micWeak, { durationMs: MIC_HINT_MS });
      result = {
        ...c,
        levelOffsetDb: Math.max(MIN_LEVEL_OFFSET_DB, c.levelOffsetDb - WEAK_MIC_OFFSET_STEP_DB),
      };
    }
    if (c.noiseFloorDb > NOISY_FLOOR_DB) {
      showHint("noisy", MESSAGES.noisy, { durationMs: MIC_HINT_MS });
    }
    return result;
  }

  function closeSceneOverlay(): void {
    cleanupSceneOverlay?.();
    cleanupSceneOverlay = null;
  }

  function openSceneOverlay(): void {
    if (cleanupSceneOverlay) return;
    cleanupSceneOverlay = renderSceneSelect(
      overlayHost,
      (scene) => {
        saveSettings({ scene });
        session?.setScene(scene);
        closeSceneOverlay();
      },
      closeSceneOverlay,
    );
  }

  let cleanupExport: (() => void) | null = null;
  function closeExportPanel(): void {
    cleanupExport?.();
    cleanupExport = null;
  }

  function capturePng(active: MirrorSession): void {
    flashScreen();
    active.requestStill().then(
      (blob) => saveBlob(blob, timestampName("png")),
      () => showHint("capture-failed", "Capture failed.", { durationMs: 4000 }),
    );
  }

  function openTimelapsePanel(active: MirrorSession): void {
    closeExportPanel();
    cleanupExport = openExportPanel(overlayHost, {
      kind: "timelapse",
      timelapse: active.timelapse,
      mime: active.recorder.mime,
      onClose: closeExportPanel,
    });
  }

  function toggleRecording(active: MirrorSession): void {
    const { recorder } = active;
    if (!recorder.recording) {
      try {
        recorder.start();
      } catch (err) {
        debugLog("recording could not start", err);
        showHint("record-failed", "Recording failed.", { durationMs: 4000 });
        return;
      }
      toolbar?.setRecording(() => recorder.elapsedMs);
      return;
    }
    finishRecording(active);
  }

  function finishRecording(active: MirrorSession): void {
    const { recorder } = active;
    toolbar?.setRecording(null);
    recorder.stop().then(
      (clip) => {
        closeExportPanel();
        cleanupExport = openExportPanel(overlayHost, {
          kind: "clip",
          clip,
          mime: recorder.mime,
          onClose: closeExportPanel,
        });
      },
      () => showHint("record-failed", "Recording failed.", { durationMs: 4000 }),
    );
  }

  function go(state: FlowState): void {
    closeSceneOverlay();
    closeExportPanel();
    cleanupScreen?.();
    cleanupScreen = null;
    const retry = (): void => go("requestCamera");
    switch (state) {
      case "landing":
        if (isKiosk()) {
          go("requestCamera");
          break;
        }
        cleanupScreen = renderLanding(screenHost, {
          settings: loadSettings(),
          onStart: () => go("requestCamera"),
        });
        break;
      case "requestCamera":
        openCamera().then((handle) => {
          camera = handle;
          go(loadSettings().micEnabled ? "requestMic" : "sceneSelect");
        }, onCameraError);
        break;
      case "cameraBlocked":
        cleanupScreen = renderFatal(screenHost, MESSAGES.cameraBlocked, retry);
        break;
      case "noCamera":
        cleanupScreen = renderFatal(screenHost, MESSAGES.noCamera, retry);
        break;
      case "cameraBusy":
        cleanupScreen = renderFatal(screenHost, MESSAGES.cameraBusy, retry);
        break;
      case "cameraFailed":
        cleanupScreen = renderFatal(
          screenHost,
          `The camera couldn't start: ${cameraFailureName}.`,
          retry,
        );
        break;
      case "cameraEnded": {
        // The microphone stays open, so Retry goes straight back to the mirror.
        if (camera) {
          releaseCamera(camera);
          camera = null;
        }
        cleanupScreen = renderFatal(screenHost, MESSAGES.cameraEnded, () => {
          openCamera().then((handle) => {
            if (camera) {
              releaseCamera(handle);
              return;
            }
            camera = handle;
            go(mic ? "calibrating" : "mirror");
          }, onCameraError);
        });
        break;
      }
      case "noWebgl":
        cleanupScreen = renderFatal(screenHost, MESSAGES.noWebgl);
        break;
      case "requestMic":
        // A Retry after camera loss comes back here with the microphone still open.
        if (mic?.stream.getAudioTracks()[0]?.readyState === "live") {
          go("sceneSelect");
          break;
        }
        if (mic) stopStream(mic.stream);
        mic = null;
        openMicrophone()
          .catch((err: unknown) => {
            debugLog("microphone failed", err);
            return null;
          })
          .then((result) => {
            mic = result;
            micDenied = result === null;
            go("sceneSelect");
          }, debugLog);
        break;
      case "sceneSelect":
        // Model loading overlaps with the scene choice so tracking is often
        // ready by the time the mirror appears.
        perception ??= PerceptionClient.create();
        perception.catch(debugLog);
        if (isKiosk()) {
          go(mic ? "calibrating" : "mirror");
          break;
        }
        cleanupScreen = renderSceneSelect(screenHost, (scene) => {
          saveSettings({ scene });
          go(mic ? "calibrating" : "mirror");
        });
        break;
      case "calibrating": {
        const stream = mic?.stream;
        if (!stream) {
          go("mirror");
          break;
        }
        AudioPipeline.create(stream).then(
          (pipeline) => {
            cleanupScreen = renderCalibration(
              screenHost,
              pipeline,
              (c, peak) => {
                audio = { pipeline, scorer: new BlowScorer(applyBlowTest(c, peak)) };
                go("mirror");
              },
              isKiosk(),
            );
          },
          (err: unknown) => {
            debugLog("audio pipeline failed", err);
            // Without a pipeline the microphone is unused, so its capture indicator must go off.
            stopStream(stream);
            mic = null;
            micDenied = false;
            go("mirror");
            showHint("mic", MESSAGES.micDenied, { durationMs: MIC_HINT_MS });
          },
        );
        break;
      }
      case "mirror": {
        if (!camera) {
          go("requestCamera");
          break;
        }
        const canvas = h("canvas", { class: "mirror" });
        document.body.append(canvas);
        const created = createMirrorSession({
          canvas,
          video: camera.video,
          scene: loadSettings().scene,
          perception: perception ?? PerceptionClient.create(),
          startPerception: (startAfter) => PerceptionClient.create(startAfter),
          onAutoBrush: (radius) => toolbar?.showAutoBrush(radius),
          audio,
          onBreathMode: (mode) => toolbar?.setBreathMode(mode),
          onCameraEnded: () => go("cameraEnded"),
          kiosk: isKiosk(),
        });
        perception = null;
        if (created === null) {
          canvas.remove();
          go("noWebgl");
          break;
        }
        session = created;
        created.recorder.onLimit = () => toggleRecording(created);
        created.recorder.onAutoStop = () => finishRecording(created);
        // An installation has no controls and no capture path at all.
        toolbar = isKiosk()
          ? null
          : new Toolbar(root, loadSettings(), {
              onScene: openSceneOverlay,
              onCleanGlass: () => created.cleanGlass(),
              onBrush: (size, auto) => created.setBrush(size, auto),
              onCapture: () => capturePng(created),
              onRecord: () => toggleRecording(created),
              onTimelapse: () => openTimelapsePanel(created),
              recordSupported: created.recorder.supported,
              onSetting: (patch) => {
                if (patch.tierOverride !== undefined) created.setTierOverride(patch.tierOverride);
                if (patch.mlBreath !== undefined) created.setMlBreath(patch.mlBreath);
              },
              settingsRows: SETTINGS_ROWS,
            });
        // An unplugged or revoked microphone ends its track; breath falls back to the lips.
        const micTrack = audio === null ? undefined : mic?.stream.getAudioTracks()[0];
        const onMicEnded = (): void => {
          created.setAudio(null);
          audio?.pipeline.dispose();
          audio = null;
          if (mic) stopStream(mic.stream);
          mic = null;
          showHint("mic", MESSAGES.micStopped, { durationMs: MIC_HINT_MS });
        };
        micTrack?.addEventListener("ended", onMicEnded);
        cleanupScreen = () => {
          micTrack?.removeEventListener("ended", onMicEnded);
          toolbar?.dispose();
          toolbar = null;
          created.dispose();
          audio?.pipeline.dispose();
          audio = null;
          canvas.remove();
          session = null;
        };
        showMicHints();
        break;
      }
    }
  }

  function syncLegal(): void {
    cleanupLegal?.();
    cleanupLegal = null;
    const page = legalPageFromHash();
    if (!page) return;
    cleanupLegal = renderLegal(overlayHost, page, () => {
      if (pushedLegalRoute) history.back();
      else location.hash = "";
    });
  }

  window.addEventListener("hashchange", () => {
    if (legalPageFromHash()) pushedLegalRoute = true;
    else pushedLegalRoute = false;
    syncLegal();
  });
  syncLegal();
  if (isKiosk()) {
    document.documentElement.classList.add("kiosk");
    root.append(h("p", { class: "kiosk-notice" }, KIOSK_NOTICE));
  }
  go(hasWebgl2() ? "landing" : "noWebgl");
}
