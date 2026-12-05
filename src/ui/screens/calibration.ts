import type { BreathFeatures } from "../../audio/features";
import type { AudioPipeline } from "../../breath/audioPipeline";
import { BlowScorer, calibrate, UNCALIBRATED, type Calibration } from "../../breath/blowScore";
import { h } from "../dom";

const QUIET_MS = 2000;
const BLOW_MS = 3000;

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
  const skip = h("button", { type: "button", on: { click: () => finish(true) } }, "Skip");
  const screen = h(
    "section",
    { class: "screen" },
    title,
    bar,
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
      fill.style.width = `${Math.min(1, elapsed / QUIET_MS) * 100}%`;
      if (elapsed >= QUIET_MS) {
        calibration = calibrate(quiet);
        if (quietOnly) {
          finish(true);
          return;
        }
        scorer = new BlowScorer(calibration);
        title.textContent = "Now blow gently towards the screen.";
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
  if (!quietOnly) skip.focus();

  return () => {
    cancelAnimationFrame(rafId);
    pipeline.onFeatures = () => {};
    screen.remove();
  };
}
