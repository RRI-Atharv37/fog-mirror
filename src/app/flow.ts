import { CameraError, openCamera, type CameraHandle } from "../media/camera";
import { openMicrophone, type MicResult } from "../media/microphone";
import { h } from "../ui/dom";
import { showHint } from "../ui/hints";
import { PerfHud } from "../ui/perfHud";
import { renderFatal } from "../ui/screens/fatal";
import { renderLanding } from "../ui/screens/landing";
import { renderLegal, type LegalPage } from "../ui/screens/legal";
import { renderSceneSelect } from "../ui/screens/sceneSelect";
import { debugLog, isDebug, onDebugChange } from "./debug";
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
const FPS_WINDOW_MS = 1000;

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
  let mic: MicResult | null = null;
  let micDenied = false;
  let cameraFailureName = "";
  let cleanupScreen: (() => void) | null = null;
  let cleanupLegal: (() => void) | null = null;
  let pushedLegalRoute = false;

  function hudLines(fps: number): string[] {
    const track = camera?.stream.getVideoTracks()[0];
    const s = track?.getSettings();
    const cameraLine = s ? `${s.width ?? "?"}x${s.height ?? "?"}@${s.frameRate ?? "?"}` : "none";
    const micLine = micDenied ? "denied" : mic ? "on" : "off";
    const ignored =
      mic && mic.ignoredConstraints.length > 0 ? mic.ignoredConstraints.join(", ") : "none";
    return [
      `fps ${fps}`,
      `camera ${cameraLine}`,
      `mic ${micLine}`,
      `mic constraints ignored: ${ignored}`,
    ];
  }

  // Only runs while the HUD is visible so normal use pays nothing for it.
  let fpsFrame = 0;
  function startFpsLoop(): void {
    let frames = 0;
    let windowStart = performance.now();
    hud.setLines(hudLines(0));
    const tick = (now: number): void => {
      frames += 1;
      if (now - windowStart >= FPS_WINDOW_MS) {
        hud.setLines(hudLines(Math.round((frames * 1000) / (now - windowStart))));
        frames = 0;
        windowStart = now;
      }
      fpsFrame = requestAnimationFrame(tick);
    };
    fpsFrame = requestAnimationFrame(tick);
  }
  onDebugChange((on) => {
    if (on) startFpsLoop();
    else cancelAnimationFrame(fpsFrame);
  });
  if (isDebug()) startFpsLoop();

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

  function go(state: FlowState): void {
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
        cleanupScreen = renderSceneSelect(screenHost, (scene) => {
          saveSettings({ scene });
          go("mirror");
        });
        break;
      case "mirror":
        showMicHints();
        break;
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
