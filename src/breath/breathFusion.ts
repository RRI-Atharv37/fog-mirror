import type { Vec2 } from "../media/mirrorSpace";
import { StampKind, type StampQueue } from "../sim/stamps";

export type BreathMode = "av" | "audioOnly" | "visionOnly" | "none";

const ON_THRESHOLD = 0.35;
const OFF_THRESHOLD = 0.2;
const ON_HOLD_MS = 60;
const OFF_HOLD_MS = 120;
// Lower-centre of the screen: where a laptop user's mouth is relative to the glass.
const AUDIO_ONLY_LOC: Vec2 = [0.5, 0.72];
// The mic alone over-reports against the face-based estimate added in the next stage.
const AUDIO_ONLY_WEIGHT = 0.8;
const SIGMA_BASE = 0.045;
const SIGMA_GROWTH = 0.6;
const SIGMA_GROWTH_SECONDS = 2;
const STRENGTH_GAIN = 1.8;

export class BreathFusion {
  private currentMode: BreathMode = "none";
  private isOn = false;
  private b = 0;
  private crossedSince: number | null = null;
  private onSeconds = 0;

  get mode(): BreathMode {
    return this.currentMode;
  }

  get active(): boolean {
    return this.isOn;
  }

  get strength(): number {
    return this.b;
  }

  get duration(): number {
    return this.onSeconds;
  }

  /** `audio` is the smoothed blow likelihood, or null when there is no microphone. */
  update(now: number, audio: number | null): void {
    this.currentMode = audio === null ? "none" : "audioOnly";
    this.b = audio === null ? 0 : AUDIO_ONLY_WEIGHT * audio;
    const wantsFlip = this.isOn ? this.b < OFF_THRESHOLD : this.b > ON_THRESHOLD;
    if (!wantsFlip) {
      this.crossedSince = null;
      return;
    }
    this.crossedSince ??= now;
    const holdMs = this.isOn ? OFF_HOLD_MS : ON_HOLD_MS;
    if (now - this.crossedSince < holdMs) return;
    this.isOn = !this.isOn;
    this.crossedSince = null;
    if (!this.isOn) this.onSeconds = 0;
  }

  emit(queue: StampQueue, dt: number): void {
    if (!this.isOn) return;
    this.onSeconds += dt;
    const sigma =
      SIGMA_BASE *
      (1 + (SIGMA_GROWTH * Math.min(this.onSeconds, SIGMA_GROWTH_SECONDS)) / SIGMA_GROWTH_SECONDS);
    queue.push({
      kind: StampKind.Breath,
      p0: AUDIO_ONLY_LOC,
      p1: [1, 0],
      radius: sigma,
      strength: STRENGTH_GAIN * this.b,
      aux: sigma,
    });
  }
}
