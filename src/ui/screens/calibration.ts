import type { BreathFeatures } from "../../audio/features";
import type { AudioPipeline } from "../../breath/audioPipeline";
import { BlowScorer, calibrate, UNCALIBRATED, type Calibration } from "../../breath/blowScore";
import { h } from "../dom";

const QUIET_MS = 2000;
const BLOW_MS = 3000;
// About 0.4 s of audio at hop 512 / 48 kHz; fewer frames give no usable noise floor.
const MIN_CALIBRATION_FRAMES = 40;
const SUSPENDED_TEXT = "Tap anywhere to start the microphone.";

// onDone gets the peak smoothed likelihood of the blow test, or null when the
// test was skipped.
export function renderCalibration(
  root: HTMLElement,
  pipeline: AudioPipeline,
  onDone: (c: Calibration, peakTest: number | null) => void,
  quietOnly = false,
): () => void {
  const title = h("h1", {}, "Stay quiet for a moment...");
  const bar = h("div", { class: "meter" }, h("div", { class: "meter-fill" }));
  const fill = bar.firstElementChild as HTMLElement;
  // Skip appears only once the noise floor is measured; skipping earlier would
  // leave an uncalibrated floor that lets room noise read as breath.
  const skip = h("button", { type: "button", on: { click: () => finish(true) } }, "Skip");
  skip.hidden = true;
  const suspendedNote = h("p", {}, SUSPENDED_TEXT);
  suspendedNote.hidden = true;
  const screen = h(
    "section",
    { class: "screen" },
    title,
    bar,
    suspendedNote,
    ...(quietOnly ? [] : [h("nav", {}, skip)]),
  );
  root.append(screen);

  const quiet: BreathFeatures[] = [];
  let scorer: BlowScorer | null = null;
  let calibration = UNCALIBRATED;
  let peak = 0;
  let startedAt = performance.now();
  let rafId = 0;
  let finished = false;

  pipeline.onFeatures = (f, t) => {
    if (scorer === null) {
      quiet.push(f);
      return;
    }
    scorer.push(f, t);
    peak = Math.max(peak, scorer.likelihood);
  };

  function finish(skipped: boolean): void {
    if (finished) return;
    finished = true;
    onDone(calibration, skipped || scorer === null ? null : peak);
  }

  function tick(now: number): void {
    const elapsed = now - startedAt;
    if (scorer === null) {
      // A suspended context delivers no frames, so the quiet phase waits for them.
      suspendedNote.hidden = pipeline.running;
      const progress = Math.min(elapsed / QUIET_MS, quiet.length / MIN_CALIBRATION_FRAMES);
      fill.style.width = `${Math.min(1, progress) * 100}%`;
      if (elapsed >= QUIET_MS && quiet.length >= MIN_CALIBRATION_FRAMES) {
        calibration = calibrate(quiet);
        if (quietOnly) {
          finish(true);
          return;
        }
        scorer = new BlowScorer(calibration);
        title.textContent = "Now blow gently towards the screen.";
        suspendedNote.hidden = true;
        skip.hidden = false;
        skip.focus();
        startedAt = now;
      }
    } else {
      fill.style.width = `${Math.min(1, scorer.likelihood) * 100}%`;
      if (elapsed >= BLOW_MS) {
        finish(false);
        return;
      }
    }
    rafId = requestAnimationFrame(tick);
  }
  rafId = requestAnimationFrame(tick);

  return () => {
    cancelAnimationFrame(rafId);
    pipeline.onFeatures = () => {};
    screen.remove();
  };
}
