#version 300 es

uniform sampler2D uState;
uniform vec4 uEncode;
uniform vec2 uSimRes;
uniform float uTime;
uniform float uDt;
uniform int uDither;
uniform float uFogAllRate;
uniform int uCleanOil;
uniform float uP_diffusion;
uniform float uP_evapConst;
uniform float uP_evapProp;
uniform float uP_ambientRate;
uniform float uP_growth;
uniform float uP_siteDensity;
uniform float uP_waterEvap;
uniform float uP_runThreshold;
uniform float uP_wetDecay;

in vec2 vUv;
out vec4 outState;

const float FOG_MAX = 1.2;
const float WATER_MAX = 3.0;
const float OIL_FOG_RESIST = 0.6;
const float WET_FOG_RESIST = 0.8;
const float BEAD_HOLE_STRENGTH = 0.6;

// Decode before any arithmetic: in the 8-bit fallback the stored values are
// scaled, so a Laplacian on raw texels would mix differently scaled channels.
vec4 decodeAt(vec2 uv) {
  return texture(uState, uv) / uEncode;
}

void main() {
  vec2 texel = 1.0 / uSimRes;
  vec4 c = decodeAt(vUv);
  float fog = c.r;
  float water = c.g;
  float oil = c.b;
  float wet = c.a;
  float fogN = decodeAt(vUv + vec2(0.0, texel.y)).r;
  float fogS = decodeAt(vUv - vec2(0.0, texel.y)).r;
  float fogE = decodeAt(vUv + vec2(texel.x, 0.0)).r;
  float fogW = decodeAt(vUv - vec2(texel.x, 0.0)).r;

  fog += uP_diffusion * ((fogN + fogS + fogE + fogW) * 0.25 - fog);

  // Steam arrives unevenly, so a wiped band re-fogs in patches. Oil and
  // wetness shed condensation, which is why writing and fresh wipes lag behind.
  float amb = uP_ambientRate * (0.55 + 0.45 * fbm(vUv * 3.0 + vec2(0.0, uTime * 0.01)));
  fog += (amb + uFogAllRate) * (1.0 - OIL_FOG_RESIST * oil) * (1.0 - WET_FOG_RESIST * wet) * uDt;

  // The constant term removes the same amount everywhere, so thin fog (the
  // rim of a breath patch) reaches zero first and the patch recedes inward.
  fog -= (uP_evapConst + uP_evapProp * fog) * uDt;

  // Droplets only grow where the glass has a nucleation site, and only in fog.
  float site = step(1.0 - uP_siteDensity, hash12(floor(vUv * uSimRes)));
  water += uP_growth * fog * site * uDt;
  water -= uP_waterEvap * (1.0 - smoothstep(0.05, 0.3, fog)) * uDt * step(water, uP_runThreshold);

  // Standing water is clear: beads punch holes in the fog.
  fog *= 1.0 - BEAD_HOLE_STRENGTH * smoothstep(0.25, 0.6, water);
  wet = max(wet - uP_wetDecay * uDt, 0.0);
  if (uCleanOil == 1) oil = 0.0;

  vec4 next = vec4(clamp(fog, 0.0, FOG_MAX), clamp(water, 0.0, WATER_MAX), oil, wet) * uEncode;
  // Without dither, slow evaporation per step is below one 8-bit level and
  // the value would stall instead of decaying.
  if (uDither == 1) next += (bayer4(gl_FragCoord.xy) / 16.0 - 0.5) / 255.0;
  outState = next;
}
