import type { Vec2 } from "../media/mirrorSpace";
import { StampKind, type StampQueue } from "../sim/stamps";
import { smoothstep } from "./blowScore";
import type { MouthState } from "./mouth";

export type BreathMode = "av" | "audioOnly" | "visionOnly" | "none";

const ON_THRESHOLD = 0.35;
const OFF_THRESHOLD = 0.2;
const ON_HOLD_MS = 60;
const OFF_HOLD_MS = 120;
// Lower-centre of the screen: where a laptop user's mouth is relative to the glass.
const AUDIO_ONLY_LOC: Vec2 = [0.5, 0.72];
// Without a face to gate it, the mic over-reports.
const AUDIO_ONLY_WEIGHT = 0.8;
const DRIFT_MS = 1500;
const SHAPE_EDGES: [number, number] = [0.2, 0.55];
// "haaa" opens the jaw without pursing, so it counts at a discount (IMP-007).
const JAW_OPEN_WEIGHT = 0.8;
const AV_SHAPE_FLOOR = 0.5;
// No audio to reject speech, so only lip rounding counts and jawOpen is ignored.
const VISION_EDGES: [number, number] = [0.35, 0.7];
const VISION_HOLD_MS = 400;
const VISION_STRENGTH = 0.55;
const FACE_REFERENCE_SCALE = 0.12;
const SIGMA_BASE = 0.045;
const SIGMA_GROWTH = 0.6;
const SIGMA_GROWTH_SECONDS = 2;
const SIGMA_YAW_STRETCH = 1.5;
const YAW_STRETCH_MAX = 0.6;
const YAW_AXIS_MIN = 0.1;
const AXIS_TILT = 0.15;
// Head turn pushes the breath sideways, in screen heights per radian.
const YAW_SHIFT_PER_RAD = 0.06;
const YAW_SHIFT_Y = 0.01;
const STRENGTH_GAIN = 1.8;

export class BreathFusion {
  private currentMode: BreathMode = "none";
  private isOn = false;
  private b = 0;
  private shape = 0;
  private crossedSince: number | null = null;
  private visionHoldStart: number | null = null;
  private onSeconds = 0;
  private loc: Vec2 | null = null;
  private yaw = 0;
  private faceScale = FACE_REFERENCE_SCALE;
  private lastMouthPos: Vec2 | null = null;
  private tFaceLost: number | null = null;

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

  /** Mouth-shape gate v of the last update, 0..1. */
  get mouthShape(): number {
    return this.shape;
  }

  get location(): Vec2 | null {
    return this.loc;
  }

  /**
   * `audio` is the smoothed blow likelihood, or null without a microphone.
   * `mouth` is the filtered mouth state, or null before any face was seen.
   */
  update(now: number, audio: number | null, mouth: MouthState | null, faceFresh: boolean): void {
    const hasMic = audio !== null;
    this.currentMode = hasMic
      ? faceFresh
        ? "av"
        : "audioOnly"
      : faceFresh
        ? "visionOnly"
        : "none";
    if (faceFresh && mouth !== null) {
      this.lastMouthPos = mouth.pos;
      this.tFaceLost = null;
      this.yaw = mouth.yaw;
      this.faceScale = mouth.faceScale;
      this.shape = smoothstep(
        SHAPE_EDGES[0],
        SHAPE_EDGES[1],
        Math.max(mouth.pucker, mouth.funnel, JAW_OPEN_WEIGHT * mouth.jawOpen),
      );
    } else {
      this.tFaceLost ??= now;
      this.shape = 0;
    }

    const a = audio ?? 0;
    switch (this.currentMode) {
      case "av":
        this.b = a * (AV_SHAPE_FLOOR + (1 - AV_SHAPE_FLOOR) * this.shape);
        this.loc = mouth?.pos ?? AUDIO_ONLY_LOC;
        break;
      case "audioOnly": {
        this.b = AUDIO_ONLY_WEIGHT * a;
        const drift = Math.min(1, Math.max(0, (now - (this.tFaceLost ?? now)) / DRIFT_MS));
        const from = this.lastMouthPos ?? AUDIO_ONLY_LOC;
        this.loc = [
          from[0] + (AUDIO_ONLY_LOC[0] - from[0]) * drift,
          from[1] + (AUDIO_ONLY_LOC[1] - from[1]) * drift,
        ];
        this.yaw = 0;
        this.faceScale = FACE_REFERENCE_SCALE;
        break;
      }
      case "visionOnly": {
        const rounding = mouth === null ? 0 : Math.max(mouth.pucker, mouth.funnel);
        const held = smoothstep(VISION_EDGES[0], VISION_EDGES[1], rounding) > 0.5;
        this.visionHoldStart = held ? (this.visionHoldStart ?? now) : null;
        this.b =
          this.visionHoldStart !== null && now - this.visionHoldStart >= VISION_HOLD_MS
            ? VISION_STRENGTH
            : 0;
        this.loc = mouth?.pos ?? null;
        break;
      }
      case "none":
        this.b = 0;
        this.loc = null;
        break;
    }
    if (this.currentMode !== "visionOnly") this.visionHoldStart = null;
    this.advanceFsm(now);
  }

  private advanceFsm(now: number): void {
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

  /** `aspect` is width / height of the glass. */
  emit(queue: StampQueue, dt: number, aspect: number): void {
    if (!this.isOn || this.loc === null || this.currentMode === "none") return;
    this.onSeconds += dt;
    const sigmaMinor =
      SIGMA_BASE *
      (this.faceScale / FACE_REFERENCE_SCALE) *
      (1 + (SIGMA_GROWTH * Math.min(this.onSeconds, SIGMA_GROWTH_SECONDS)) / SIGMA_GROWTH_SECONDS);
    const sigmaMajor =
      sigmaMinor * (1 + SIGMA_YAW_STRETCH * Math.min(Math.abs(this.yaw), YAW_STRETCH_MAX));
    let axis: Vec2 = [1, 0];
    if (Math.abs(this.yaw) > YAW_AXIS_MIN) {
      const sx = Math.sign(this.yaw);
      const len = Math.hypot(sx, AXIS_TILT);
      axis = [sx / len, AXIS_TILT / len];
    }
    queue.push({
      kind: StampKind.Breath,
      // loc is in screen widths and the shift in screen heights.
      p0: [this.loc[0] + (YAW_SHIFT_PER_RAD * this.yaw) / aspect, this.loc[1] + YAW_SHIFT_Y],
      p1: axis,
      radius: sigmaMinor,
      strength: STRENGTH_GAIN * this.b,
      aux: sigmaMajor,
    });
  }
}
