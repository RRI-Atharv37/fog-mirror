import type { BreathFeatures } from "../audio/features";

const LEVEL_OFFSET_DB = 2;
const LEVEL_RANGE_DB = 10;
const LOW_RATIO_EDGES: [number, number] = [0.3, 0.65];
const FLATNESS_EDGES: [number, number] = [0.12, 0.35];
const VOICING_EDGES: [number, number] = [0.35, 0.6];
const ATTACK_TAU_S = 0.04;
const RELEASE_TAU_S = 0.15;
// Scales the median absolute deviation to a standard deviation for normal data.
const MAD_TO_STD = 1.4826;
// The room can get louder after calibration (a fan starts), so the floor slowly
// follows a low percentile of the level, moving only while nothing sounds like a
// blow (IMP-041). The percentile sees every frame: sampling only quiet frames
// would drop the louder ones and walk the floor down.
const FLOOR_QUIET_LIKELIHOOD = 0.1;
const FLOOR_WINDOW_MS = 10_000;
const FLOOR_SAMPLE_MS = 100;
const FLOOR_PERCENTILE = 0.2;
// The 20th percentile of normal noise lies this many standard deviations below
// the median, which is what calibrate() calls the floor.
const FLOOR_PERCENTILE_TO_MEDIAN_STD = 0.8416;
const FLOOR_MIN_SAMPLES = 20;
// The calibrated floor was measured in silence; the room rarely gets quieter than that.
const FLOOR_MAX_DROP_DB = 3;
// The floor moves at most one calibrated standard deviation per second, but never
// slower than this, so a calibration with no measured spread can still adapt.
const FLOOR_MIN_RATE_DB_PER_S = 0.5;

export interface Calibration {
  noiseFloorDb: number;
  noiseStdDb: number;
  levelOffsetDb: number;
}

export const UNCALIBRATED: Calibration = {
  noiseFloorDb: -60,
  noiseStdDb: 0,
  levelOffsetDb: LEVEL_OFFSET_DB,
};

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? (sorted[mid] ?? 0)
    : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

export function smoothstep(lo: number, hi: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
}

export function calibrate(samples: BreathFeatures[]): Calibration {
  if (samples.length === 0) return UNCALIBRATED;
  const levels = samples.map((s) => s.rmsDb);
  const noiseFloorDb = median(levels);
  const noiseStdDb = MAD_TO_STD * median(levels.map((l) => Math.abs(l - noiseFloorDb)));
  return { noiseFloorDb, noiseStdDb, levelOffsetDb: LEVEL_OFFSET_DB };
}

export class BlowScorer {
  private smoothed = 0;
  private rawScore = 0;
  private lastT: number | null = null;
  private calibratedFloorDb: number;
  private floorSamples: { t: number; db: number }[] = [];
  private lastFloorSampleT = Number.NEGATIVE_INFINITY;

  constructor(private c: Calibration) {
    this.calibratedFloorDb = c.noiseFloorDb;
  }

  setCalibration(c: Calibration): void {
    this.c = c;
    this.calibratedFloorDb = c.noiseFloorDb;
    this.floorSamples = [];
  }

  /** The calibration with the noise floor as currently tracked. */
  get calibration(): Calibration {
    return this.c;
  }

  get likelihood(): number {
    return this.smoothed;
  }

  get raw(): number {
    return this.rawScore;
  }

  push(f: BreathFeatures, t: number): void {
    const level = Math.min(
      1,
      Math.max(0, (f.rmsDb - (this.c.noiseFloorDb + this.c.levelOffsetDb)) / LEVEL_RANGE_DB),
    );
    const spec =
      0.5 * smoothstep(LOW_RATIO_EDGES[0], LOW_RATIO_EDGES[1], f.lowRatio) +
      0.5 * smoothstep(FLATNESS_EDGES[0], FLATNESS_EDGES[1], f.flatness);
    const voicePen = smoothstep(VOICING_EDGES[0], VOICING_EDGES[1], f.voicing);
    this.rawScore = level * spec * (1 - voicePen);
    const dt = this.lastT === null ? 0 : Math.max(0, (t - this.lastT) / 1000);
    this.lastT = t;
    const tau = this.rawScore > this.smoothed ? ATTACK_TAU_S : RELEASE_TAU_S;
    this.smoothed += (this.rawScore - this.smoothed) * (1 - Math.exp(-dt / tau));
    this.trackFloor(f.rmsDb, t);
  }

  private trackFloor(rmsDb: number, t: number): void {
    if (t - this.lastFloorSampleT < FLOOR_SAMPLE_MS) return;
    this.lastFloorSampleT = t;
    const samples = this.floorSamples;
    samples.push({ t, db: rmsDb });
    while (samples.length > 0 && t - (samples[0]?.t ?? t) > FLOOR_WINDOW_MS) samples.shift();
    if (samples.length < FLOOR_MIN_SAMPLES || this.smoothed >= FLOOR_QUIET_LIKELIHOOD) return;
    const sorted = samples.map((s) => s.db).sort((a, b) => a - b);
    const low = sorted[Math.floor(FLOOR_PERCENTILE * (sorted.length - 1))] ?? this.c.noiseFloorDb;
    const target = Math.max(
      this.calibratedFloorDb - FLOOR_MAX_DROP_DB,
      low + FLOOR_PERCENTILE_TO_MEDIAN_STD * this.c.noiseStdDb,
    );
    const maxStep = (Math.max(FLOOR_MIN_RATE_DB_PER_S, this.c.noiseStdDb) * FLOOR_SAMPLE_MS) / 1000;
    const step = Math.min(maxStep, Math.max(-maxStep, target - this.c.noiseFloorDb));
    this.c = { ...this.c, noiseFloorDb: this.c.noiseFloorDb + step };
  }
}
