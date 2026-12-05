import { CameraError, openCamera, type CameraHandle } from "../media/camera";
import { openMicrophone, type MicResult } from "../media/microphone";
import { h } from "../ui/dom";
import { showHint } from "../ui/hints";
import { PerfHud } from "../ui/perfHud";
import { renderFatal } from "../ui/screens/fatal";
import { renderLanding } from "../ui/screens/landing";
import { renderLegal, type LegalPage } from "../ui/screens/legal";
import { renderSceneSelect } from "../ui/screens/sceneSelect";
import { Toolbar } from "../ui/toolbar";
import { debugLog, isDebug, onDebugChange } from "./debug";
import { PerceptionClient } from "../perception/perceptionClient";
import { createMirrorSession, type MirrorSession } from "./mirrorSession";
import { loadSettings, saveSettings } from "./settings";

type FlowState =
  | "landing"
  | "requestCamera"
  | "cameraBlocked"
  | "noCamera"
  | "cameraBusy"
  | "cameraFailed"
  | "noWebgl"
  | "requestMic"
  | "sceneSelect"
  | "mirror";

const LEGAL_PAGES: readonly LegalPage[] = ["privacy", "cookies", "terms", "credits"];
const MIC_HINT_MS = 8000;
const HUD_PERIOD_MS = 250;

const MESSAGES = {
  noWebgl:
    "Fog Mirror needs WebGL2, which this browser doesn't provide. Try a current Chrome, Edge or Firefox.",
  cameraBlocked:
    "Camera access is blocked. Allow the camera for this site (the camera icon in the address bar), then press Retry.",
  noCamera: "No camera found. Connect one and press Retry.",
  cameraBusy: "Your camera is in use by another app. Close it and press Retry.",
  micDenied: "Microphone off: purse your lips and hold to fog the glass.",
  micFiltered: "Your browser is filtering the microphone, so breath detection may be weaker.",
} as const;

function hasWebgl2(): boolean {
  return document.createElement("canvas").getContext("webgl2") !== null;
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

  function go(state: FlowState): void {
    closeSceneOverlay();
    cleanupScreen?.();
    cleanupScreen = null;
    const retry = (): void => go("requestCamera");
    switch (state) {
      case "landing":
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
      case "noWebgl":
        cleanupScreen = renderFatal(screenHost, MESSAGES.noWebgl);
        break;
      case "requestMic":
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
        cleanupScreen = renderSceneSelect(screenHost, (scene) => {
          saveSettings({ scene });
          go("mirror");
        });
        break;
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
          startPerception: () => PerceptionClient.create(),
          onAutoBrush: (radius) => toolbar?.showAutoBrush(radius),
        });
        perception = null;
        if (created === null) {
          canvas.remove();
          go("noWebgl");
          break;
        }
        session = created;
        toolbar = new Toolbar(root, loadSettings(), {
          onScene: openSceneOverlay,
          onCleanGlass: () => created.cleanGlass(),
          onBrush: (size, auto) => created.setBrush(size, auto),
        });
        cleanupScreen = () => {
          toolbar?.dispose();
          toolbar = null;
          created.dispose();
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
  go(hasWebgl2() ? "landing" : "noWebgl");
}
