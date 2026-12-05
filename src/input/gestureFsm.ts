import type { Vec2 } from "../media/mirrorSpace";
import { LM } from "../perception/landmarks";

export type GestureState = "idle" | "pen" | "wipe";

export interface HandFeatures {
  pinchRatio: number;
  extendedCount: number;
  spread: number;
}

export const HOLD_MS = 150;

const PINCH_ON_RATIO = 0.25;
const PINCH_OFF_RATIO = 0.38;
const PINCH_ON_FRAMES = 2;
const PINCH_OFF_FRAMES = 3;
const PALM_ENTER_FRAMES = 4;
const PALM_EXIT_FRAMES = 3;
const EXTENDED_TIP_OVER_PIP = 1.15;
const PALM_SPREAD = 0.55;
const PALM_SPREAD_EXIT = 0.45;
const PALM_PINCH_RATIO = 0.5;
const PALM_EXTENDED = 4;
const PALM_EXTENDED_EXIT = 3;

export interface HandMeasure extends HandFeatures {
  pinchPoint: Vec2;
  palmCentre: Vec2;
  handScale: number;
  palmWidth: number;
}

// lm is 21 points of (u, v, z) with u, v in mirror space. Distances are taken
// with u scaled by aspect so they are isotropic in screen heights.
export function measureHand(lm: Float32Array, aspect: number): HandMeasure {
  const x = (i: number): number => (lm[i * 3] ?? 0) * aspect;
  const y = (i: number): number => lm[i * 3 + 1] ?? 0;
  const z = (i: number): number => (lm[i * 3 + 2] ?? 0) * aspect;
  const dist3 = (a: number, b: number): number => Math.hypot(x(a) - x(b), y(a) - y(b), z(a) - z(b));
  const dist2 = (a: number, b: number): number => Math.hypot(x(a) - x(b), y(a) - y(b));

  // Wrist to middle MCP barely changes while the fingers move, unlike palm area.
  const handScale = Math.max(dist3(LM.WRIST, LM.MIDDLE_MCP), 1e-6);
  const pinchRatio = dist3(LM.THUMB_TIP, LM.INDEX_TIP) / handScale;
  const fingers: [number, number][] = [
    [LM.INDEX_TIP, LM.INDEX_PIP],
    [LM.MIDDLE_TIP, LM.MIDDLE_PIP],
    [LM.RING_TIP, LM.RING_PIP],
    [LM.PINKY_TIP, LM.PINKY_PIP],
  ];
  let extendedCount = 0;
  for (const [tip, pip] of fingers) {
    if (dist3(tip, LM.WRIST) > EXTENDED_TIP_OVER_PIP * dist3(pip, LM.WRIST)) extendedCount += 1;
  }
  const spread = dist3(LM.INDEX_MCP, LM.PINKY_MCP) / handScale;

  const mid = (a: number, b: number, k: 0 | 1): number =>
    ((lm[a * 3 + k] ?? 0) + (lm[b * 3 + k] ?? 0)) / 2;
  const palmIds = [LM.WRIST, LM.INDEX_MCP, LM.MIDDLE_MCP, LM.RING_MCP, LM.PINKY_MCP];
  const palmCentre: Vec2 = [0, 0];
  for (const id of palmIds) {
    palmCentre[0] += (lm[id * 3] ?? 0) / palmIds.length;
    palmCentre[1] += (lm[id * 3 + 1] ?? 0) / palmIds.length;
  }
  return {
    pinchRatio,
    extendedCount,
    spread,
    pinchPoint: [mid(LM.THUMB_TIP, LM.INDEX_TIP, 0), mid(LM.THUMB_TIP, LM.INDEX_TIP, 1)],
    palmCentre,
    handScale,
    palmWidth: dist2(LM.INDEX_MCP, LM.PINKY_MCP),
  };
}

function isPalmPose(f: HandFeatures): boolean {
  return (
    f.extendedCount === PALM_EXTENDED && f.spread > PALM_SPREAD && f.pinchRatio > PALM_PINCH_RATIO
  );
}

function isPalmPoseExit(f: HandFeatures): boolean {
  return f.extendedCount >= PALM_EXTENDED_EXIT && f.spread > PALM_SPREAD_EXIT;
}

// Counters give hysteresis in frames on top of the ratio gap between the
// pinch on and off thresholds, so landmark noise cannot flicker the state.
export class GestureFsm {
  private current: GestureState = "idle";
  private pinchOn = 0;
  private pinchOff = 0;
  private palmIn = 0;
  private palmOut = 0;
  private absentSince: number | null = null;

  get state(): GestureState {
    return this.current;
  }

  reset(): void {
    this.current = "idle";
    this.clearCounters();
    this.absentSince = null;
  }

  update(f: HandFeatures | null, tMs: number): GestureState {
    if (f === null) {
      this.absentSince ??= tMs;
      this.clearCounters();
      if (tMs - this.absentSince > HOLD_MS) this.current = "idle";
      return this.current;
    }
    this.absentSince = null;

    const pinching = f.pinchRatio < PINCH_ON_RATIO;
    this.pinchOn = pinching ? this.pinchOn + 1 : 0;
    switch (this.current) {
      case "idle":
        this.palmIn = isPalmPose(f) ? this.palmIn + 1 : 0;
        if (this.pinchOn >= PINCH_ON_FRAMES) this.enter("pen");
        else if (this.palmIn >= PALM_ENTER_FRAMES) this.enter("wipe");
        break;
      case "pen":
        this.pinchOff = f.pinchRatio > PINCH_OFF_RATIO ? this.pinchOff + 1 : 0;
        if (this.pinchOff >= PINCH_OFF_FRAMES) this.enter("idle");
        break;
      case "wipe":
        this.palmOut = isPalmPoseExit(f) ? 0 : this.palmOut + 1;
        if (this.pinchOn >= PINCH_ON_FRAMES) this.enter("pen");
        else if (this.palmOut >= PALM_EXIT_FRAMES) this.enter("idle");
        break;
    }
    return this.current;
  }

  private enter(next: GestureState): void {
    this.current = next;
    this.clearCounters();
  }

  private clearCounters(): void {
    this.pinchOn = 0;
    this.pinchOff = 0;
    this.palmIn = 0;
    this.palmOut = 0;
  }
}
