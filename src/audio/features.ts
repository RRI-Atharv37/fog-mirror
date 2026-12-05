import { fftInPlace, ifftInPlace } from "./fft";

export const FRAME_SIZE = 1024;
export const HOP_SIZE = 512;
export const BAND_COUNT = 32;

const AUTOCORR_SIZE = 2048;
const LOW_BAND_HZ: [number, number] = [50, 500];
const FULL_BAND_HZ: [number, number] = [50, 8000];
const FLATNESS_BAND_HZ: [number, number] = [150, 6000];
const PITCH_RANGE_HZ: [number, number] = [80, 400];
const SPECTRUM_RANGE_HZ: [number, number] = [60, 8000];
// Keeps log() finite on digital silence.
const SILENCE_EPS = 1e-9;
const POWER_EPS = 1e-12;

export interface BreathFeatures {
  rmsDb: number;
  lowRatio: number;
  flatness: number;
  voicing: number;
  centroidHz: number;
  bands: Float32Array;
}

export class FeatureExtractor {
  private readonly hann = new Float32Array(FRAME_SIZE);
  private readonly re = new Float32Array(FRAME_SIZE);
  private readonly im = new Float32Array(FRAME_SIZE);
  private readonly power = new Float32Array(FRAME_SIZE / 2 + 1);
  private readonly acRe = new Float32Array(AUTOCORR_SIZE);
  private readonly acIm = new Float32Array(AUTOCORR_SIZE);
  private readonly binHz: number;
  private readonly bandEdges = new Uint32Array(BAND_COUNT + 1);
  private readonly lagMin: number;
  private readonly lagMax: number;

  constructor(private readonly sampleRate: number) {
    this.binHz = sampleRate / FRAME_SIZE;
    for (let i = 0; i < FRAME_SIZE; i++) {
      this.hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME_SIZE - 1));
    }
    const [lo, hi] = SPECTRUM_RANGE_HZ;
    const nyquistBin = FRAME_SIZE / 2;
    for (let b = 0; b <= BAND_COUNT; b++) {
      const hz = lo * (hi / lo) ** (b / BAND_COUNT);
      this.bandEdges[b] = Math.min(nyquistBin + 1, Math.floor(hz / this.binHz));
    }
    this.lagMin = Math.floor(sampleRate / PITCH_RANGE_HZ[1]);
    this.lagMax = Math.min(FRAME_SIZE - 1, Math.ceil(sampleRate / PITCH_RANGE_HZ[0]));
  }

  compute(frame: Float32Array): BreathFeatures {
    const { re, im, power, hann } = this;
    let sumSq = 0;
    for (let i = 0; i < FRAME_SIZE; i++) {
      const s = frame[i] ?? 0;
      sumSq += s * s;
      re[i] = s * (hann[i] ?? 0);
      im[i] = 0;
    }
    const rmsDb = 20 * Math.log10(Math.sqrt(sumSq / FRAME_SIZE) + SILENCE_EPS);
    fftInPlace(re, im);
    for (let k = 0; k <= FRAME_SIZE / 2; k++) {
      const r = re[k] ?? 0;
      const i = im[k] ?? 0;
      power[k] = r * r + i * i;
    }
    const low = this.bandSum(LOW_BAND_HZ);
    const full = this.bandSum(FULL_BAND_HZ);
    return {
      rmsDb,
      lowRatio: full > 0 ? low / full : 0,
      flatness: this.flatness(),
      voicing: this.voicing(frame, sumSq),
      centroidHz: this.centroid(),
      bands: this.bands(),
    };
  }

  private binRange([loHz, hiHz]: [number, number]): [number, number] {
    const top = FRAME_SIZE / 2;
    return [
      Math.min(top, Math.ceil(loHz / this.binHz)),
      Math.min(top, Math.floor(hiHz / this.binHz)),
    ];
  }

  private bandSum(range: [number, number]): number {
    const [lo, hi] = this.binRange(range);
    let sum = 0;
    for (let k = lo; k <= hi; k++) sum += this.power[k] ?? 0;
    return sum;
  }

  private flatness(): number {
    const [lo, hi] = this.binRange(FLATNESS_BAND_HZ);
    const count = hi - lo + 1;
    if (count <= 0) return 0;
    let logSum = 0;
    let sum = 0;
    for (let k = lo; k <= hi; k++) {
      const p = (this.power[k] ?? 0) + POWER_EPS;
      logSum += Math.log(p);
      sum += p;
    }
    return Math.exp(logSum / count) / (sum / count);
  }

  private centroid(): number {
    let weighted = 0;
    let sum = 0;
    for (let k = 0; k <= FRAME_SIZE / 2; k++) {
      const p = this.power[k] ?? 0;
      weighted += k * this.binHz * p;
      sum += p;
    }
    return sum > 0 ? weighted / sum : 0;
  }

  // Autocorrelation through the power spectrum of the zero-padded frame; a
  // strong peak in the pitch range means the sound is periodic, i.e. voiced.
  private voicing(frame: Float32Array, sumSq: number): number {
    if (sumSq <= 0) return 0;
    const { acRe, acIm } = this;
    for (let i = 0; i < AUTOCORR_SIZE; i++) {
      acRe[i] = i < FRAME_SIZE ? (frame[i] ?? 0) : 0;
      acIm[i] = 0;
    }
    fftInPlace(acRe, acIm);
    for (let k = 0; k < AUTOCORR_SIZE; k++) {
      const r = acRe[k] ?? 0;
      const i = acIm[k] ?? 0;
      acRe[k] = r * r + i * i;
      acIm[k] = 0;
    }
    ifftInPlace(acRe, acIm);
    const r0 = acRe[0] ?? 0;
    if (r0 <= 0) return 0;
    let best = 0;
    for (let lag = this.lagMin; lag <= this.lagMax; lag++) {
      const r = acRe[lag] ?? 0;
      if (r > best) best = r;
    }
    return best / r0;
  }

  private bands(): Float32Array {
    const out = new Float32Array(BAND_COUNT);
    for (let b = 0; b < BAND_COUNT; b++) {
      const lo = this.bandEdges[b] ?? 0;
      const hi = Math.max(lo + 1, this.bandEdges[b + 1] ?? 0);
      let sum = 0;
      for (let k = lo; k < hi; k++) sum += this.power[k] ?? 0;
      out[b] = 10 * Math.log10(sum / (hi - lo) + POWER_EPS);
    }
    return out;
  }
}
