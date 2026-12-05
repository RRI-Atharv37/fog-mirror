import type { BreathFeatures } from "../audio/features";

const LEVEL_OFFSET_DB = 8;
const LEVEL_RANGE_DB = 22;
const LOW_RATIO_EDGES: [number, number] = [0.3, 0.65];
const FLATNESS_EDGES: [number, number] = [0.12, 0.35];
const VOICING_EDGES: [number, number] = [0.35, 0.6];
const ATTACK_TAU_S = 0.04;
const RELEASE_TAU_S = 0.15;
// Scales the median absolute deviation to a standard deviation for normal data.
const MAD_TO_STD = 1.4826;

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

  constructor(private c: Calibration) {}

  setCalibration(c: Calibration): void {
    this.c = c;
  }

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
  }
}
