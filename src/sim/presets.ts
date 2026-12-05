import type { SceneId } from "../app/settings";

export interface ScenePreset {
  diffusion: number;
  evapConst: number;
  evapProp: number;
  ambientRate: number;
  growth: number;
  siteDensity: number;
  waterEvap: number;
  runThreshold: number;
  residual: number;
  wetDecay: number;
  dripMoveChance: number;
  initialFog: number;
}

// Rates are per second; diffusion is the per-step fraction at 60 Hz on a
// 540-texel short side, rescaled in the shader for other step lengths and sizes.
export const PRESETS: Record<SceneId, ScenePreset> = {
  breath: {
    diffusion: 0.18,
    evapConst: 0.16,
    evapProp: 0.08,
    ambientRate: 0.0,
    growth: 0.02,
    siteDensity: 0.012,
    waterEvap: 0.02,
    runThreshold: 0.6,
    residual: 0.08,
    wetDecay: 0.08,
    dripMoveChance: 0.55,
    initialFog: 0.0,
  },
  shower: {
    diffusion: 0.1,
    evapConst: 0.004,
    evapProp: 0.0,
    ambientRate: 0.035,
    growth: 0.06,
    siteDensity: 0.02,
    waterEvap: 0.005,
    runThreshold: 0.6,
    residual: 0.08,
    wetDecay: 0.04,
    dripMoveChance: 0.55,
    initialFog: 0.85,
  },
};
