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
uniform float uP_residual;
uniform float uP_dripMoveChance;
uniform int uDroplets;
uniform float uStep;

in vec2 vUv;
out vec4 outState;

const float FOG_MAX = 1.2;
const float WATER_MAX = 3.0;
const float OIL_FOG_RESIST = 0.6;
const float WET_FOG_RESIST = 0.8;
const float BEAD_HOLE_STRENGTH = 0.6;
// A running drop wipes most of the fog from its path.
const float DRIP_FOG_KEEP = 0.15;
// Preset diffusion is the per-step fraction at 60 Hz when the short side of the sim is this many texels.
const float REF_SIM_SHORT_TEXELS = 540.0;
const float DIFFUSION_MAX = 0.24;

// Decode before any arithmetic: in the 8-bit fallback the stored values are
// scaled, so a Laplacian on raw texels would mix differently scaled channels.
vec4 decodeAt(vec2 uv) {
  return texture(uState, uv) / uEncode;
}

float waterAtTexel(vec2 p) {
  return decodeAt((p + 0.5) / uSimRes).g;
}

float dripDir(vec2 p) {
  float h = hash13(vec3(p, uStep) + 17.0);
  return h < 0.15 ? -1.0 : (h > 0.85 ? 1.0 : 0.0);
}

// Moving is decided per source texel from the step counter, so the texel that
// loses water and the texel that gains it always agree. A drop that would step
// sideways off the glass stays put; only the bottom edge drains.
bool dripMoves(vec2 p, float water) {
  if (water <= uP_runThreshold || hash13(vec3(p, uStep)) >= uP_dripMoveChance) return false;
  float destX = p.x + dripDir(p);
  return destX >= 0.0 && destX < uSimRes.x;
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

  // The spread per second in screen units is k times the texel area, so k
  // scales with the texel count squared and with the step length. The explicit
  // scheme blows up above 0.25. On the 8-bit path (0.05 s steps) the 3x step
  // factor hits the clamp, so fog spreads somewhat slower there.
  float simShort = min(uSimRes.x, uSimRes.y) / REF_SIM_SHORT_TEXELS;
  float k = min(uP_diffusion * (uDt * 60.0) * simShort * simShort, DIFFUSION_MAX);
  fog += k * ((fogN + fogS + fogE + fogW) * 0.25 - fog);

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
  // Without drips, excess water would have run off the glass.
  if (uDroplets == 0) water = min(water, uP_runThreshold);

  // Heavy water runs down: GL y-1 is down the glass, so a drop gathers from the
  // texel above it and from its upper left and right neighbours.
  float dripInflow = 0.0;
  if (uDroplets == 1) {
    vec2 texelPos = floor(vUv * uSimRes);
    float stored = c.g;
    if (dripMoves(texelPos, stored)) water -= stored - uP_residual;
    for (int i = -1; i <= 1; i++) {
      vec2 src = texelPos + vec2(float(i), 1.0);
      if (src.x < 0.0 || src.x >= uSimRes.x || src.y >= uSimRes.y) continue;
      float srcWater = waterAtTexel(src);
      if (dripMoves(src, srcWater) && dripDir(src) == -float(i)) {
        dripInflow += srcWater - uP_residual;
      }
    }
    water += dripInflow;
    if (dripInflow > 0.0) {
      wet = 1.0;
      fog *= DRIP_FOG_KEEP;
    }
  }

  // Standing water is clear: beads punch holes in the fog.
  fog *= 1.0 - BEAD_HOLE_STRENGTH * smoothstep(0.25, 0.6, water);
  wet = max(wet - uP_wetDecay * uDt, 0.0);
  if (uCleanOil == 1) oil = 0.0;

  vec4 next = vec4(clamp(fog, 0.0, FOG_MAX), clamp(water, 0.0, WATER_MAX), oil, wet) * uEncode;
  // Without dither, slow evaporation per step is below one 8-bit level and
  // the value would stall instead of decaying.
  if (uDither == 1) next += dither8(gl_FragCoord.xy, uStep);
  outState = next;
}
