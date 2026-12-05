import type { TierId } from "./settings";

export interface TierSpec {
  simScale: number;
  simMaxLong: number;
  pyramidLevels: number;
  pyramidBase: 0.5 | 0.25;
  droplets: boolean;
  faceEvery: number;
  steam: boolean;
  parallax: boolean;
  cameraWidthPx: number;
}

export const TIERS: Record<TierId, TierSpec> = {
  high: {
    simScale: 0.5,
    simMaxLong: 960,
    pyramidLevels: 5,
    pyramidBase: 0.5,
    droplets: true,
    faceEvery: 2,
    steam: true,
    parallax: true,
    cameraWidthPx: 640,
  },
  medium: {
    simScale: 0.34,
    simMaxLong: 640,
    pyramidLevels: 4,
    pyramidBase: 0.5,
    droplets: false,
    faceEvery: 3,
    steam: false,
    parallax: true,
    cameraWidthPx: 640,
  },
  low: {
    simScale: 0.25,
    simMaxLong: 480,
    pyramidLevels: 3,
    pyramidBase: 0.25,
    droplets: false,
    faceEvery: 4,
    steam: false,
    parallax: false,
    cameraWidthPx: 480,
  },
};

const ORDER: readonly TierId[] = ["low", "medium", "high"];

const EMA_WEIGHT = 0.05;
const SLOW_ABOVE_MS = 20;
const SLOW_FOR_MS = 3000;
// Frames are locked to the display refresh, so a 60 Hz screen never reads
// below 16.7 ms however light the load is; the card's 14 ms could never fire there.
const FAST_BELOW_MS = 17.5;
const FAST_FOR_MS = 6000;
const STEP_UP_QUIET_MS = 30_000;
const MAX_STEP_UPS = 2;
// A gap this long is a hidden tab or a stall, not a measurement of render cost.
const IGNORE_INTERVAL_ABOVE_MS = 250;

function rank(tier: TierId): number {
  return ORDER.indexOf(tier);
}

function lower(tier: TierId): TierId {
  return ORDER[Math.max(0, rank(tier) - 1)] ?? tier;
}

function higher(tier: TierId): TierId {
  return ORDER[Math.min(ORDER.length - 1, rank(tier) + 1)] ?? tier;
}

export class TierGovernor {
  private tier: TierId;
  private override: TierId | null;
  private ceiling: TierId = "high";
  private ema = 0;
  private slowSince: number | null = null;
  private fastSince: number | null = null;
  private lastStepDownAt = Number.NEGATIVE_INFINITY;
  private stepUps = 0;

  constructor(start: TierId, override: TierId | null) {
    this.tier = start;
    this.override = override;
  }

  /** The tier to render at: the user's choice if any, otherwise the governed one, never above the ceiling. */
  get current(): TierId {
    const wanted = this.override ?? this.tier;
    return rank(wanted) > rank(this.ceiling) ? this.ceiling : wanted;
  }

  get auto(): boolean {
    return this.override === null;
  }

  /** Hardware limit (8-bit targets, main-thread tracking): nothing above it is ever chosen. */
  setCeiling(ceiling: TierId): void {
    this.ceiling = ceiling;
    if (rank(this.tier) > rank(ceiling)) this.tier = ceiling;
  }

  /** Start lower for a slower tracking backend; counts as a step down so promotion waits. */
  demoteTo(tier: TierId, now: number): void {
    if (rank(tier) >= rank(this.tier)) return;
    this.tier = tier;
    this.lastStepDownAt = now;
    this.resetTimers();
  }

  setOverride(override: TierId | null): void {
    this.override = override;
    if (override !== null) this.tier = override;
    this.resetTimers();
  }

  /** Returns the new tier when this frame changes it. */
  update(frameMs: number, now: number, isRecording: boolean): TierId | null {
    if (frameMs > IGNORE_INTERVAL_ABOVE_MS) {
      this.resetTimers();
      return null;
    }
    this.ema = this.ema === 0 ? frameMs : this.ema + EMA_WEIGHT * (frameMs - this.ema);
    if (this.override !== null || isRecording) {
      this.resetTimers();
      return null;
    }

    if (this.ema > SLOW_ABOVE_MS && this.tier !== "low") {
      this.slowSince ??= now;
      if (now - this.slowSince >= SLOW_FOR_MS) {
        this.tier = lower(this.tier);
        this.lastStepDownAt = now;
        this.resetTimers();
        return this.tier;
      }
    } else {
      this.slowSince = null;
    }

    const canRise = this.tier !== this.ceiling && this.tier !== "high";
    if (this.ema < FAST_BELOW_MS && canRise) {
      this.fastSince ??= now;
      const quiet = now - this.lastStepDownAt >= STEP_UP_QUIET_MS;
      if (now - this.fastSince >= FAST_FOR_MS && quiet && this.stepUps < MAX_STEP_UPS) {
        this.tier = higher(this.tier);
        this.stepUps += 1;
        this.resetTimers();
        return this.tier;
      }
    } else {
      this.fastSince = null;
    }
    return null;
  }

  private resetTimers(): void {
    this.slowSince = null;
    this.fastSince = null;
  }
}
