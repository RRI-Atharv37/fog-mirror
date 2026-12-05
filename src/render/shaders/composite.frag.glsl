#version 300 es

uniform sampler2D uVideo;
uniform sampler2D uState;
uniform sampler2D uLevel0;
uniform sampler2D uLevel1;
uniform sampler2D uLevel2;
uniform sampler2D uLevel3;
uniform sampler2D uLevel4;
uniform float uLevels;
uniform vec2 uCrop;
uniform vec4 uEncode;
uniform vec2 uParallax;
uniform int uDebugView;
uniform int uBaseline;
uniform vec2 uRes;
uniform vec2 uSimRes;
uniform int uDroplets;

in vec2 vUv;
out vec4 outColor;

const float LEVEL_GAIN = 1.15;
const float DESATURATION = 0.55;
const float CONTRAST_LOSS = 0.45;
const float LIFT = 0.22;
const vec3 AMBIENT = vec3(0.85, 0.88, 0.90);
const float GRAIN_SIZE_PX = 1.5;
const float GRAIN_AMOUNT = 0.04;
const float MICRO_OFFSET = 0.002;
const float BASELINE_THRESHOLD = 0.3;
const float FOG_MAX = 1.2;
const float WATER_MAX = 3.0;
const float LENS_STRENGTH = 0.035;
const float GRADIENT_GAIN = 0.02;
const vec3 LIGHT_DIR = vec3(-0.4, 0.6, 1.0);

// Same mapping as video.frag.glsl: x flip is the mirroring, y flip matches
// the top-down upload.
vec3 sampleVideo(vec2 uv) {
  vec2 videoUv = vec2(
    uCrop.x + (1.0 - uv.x) * (1.0 - 2.0 * uCrop.x),
    uCrop.y + (1.0 - uv.y) * (1.0 - 2.0 * uCrop.y)
  );
  return texture(uVideo, videoUv).rgb;
}

// Four taps at half a texel off-centre average a 2x2 block per bilinear fetch
// and hide the blocky look of coarse levels.
vec3 tent(sampler2D level, vec2 uv) {
  vec2 o = 0.5 / vec2(textureSize(level, 0));
  return 0.25 * (
    texture(level, uv + vec2(-o.x, -o.y)).rgb +
    texture(level, uv + vec2(o.x, -o.y)).rgb +
    texture(level, uv + vec2(-o.x, o.y)).rgb +
    texture(level, uv + vec2(o.x, o.y)).rgb
  );
}

vec3 ramp(float x) {
  return mix(vec3(0.05, 0.1, 0.4), vec3(1.0), clamp(x, 0.0, 1.0));
}

float waterAt(vec2 uv) {
  return texture(uState, uv).g / uEncode.g;
}

// 3x3 tent of decoded water; smooths the texel grid so drops read as round.
float blurredWater(vec2 uv, vec2 texel) {
  float sum = 0.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      float w = (2.0 - abs(float(i))) * (2.0 - abs(float(j)));
      sum += w * waterAt(uv + vec2(float(i), float(j)) * texel);
    }
  }
  return sum / 16.0;
}

void main() {
  vec4 st = texture(uState, vUv) / uEncode;
  float f = smoothstep(0.0, 1.0, st.r) * (1.0 - 0.3 * st.b);
  vec2 refl = vUv + uParallax;

  float grainN = valueNoise(gl_FragCoord.xy / GRAIN_SIZE_PX);
  vec2 microOff = vec2(dFdx(grainN), dFdy(grainN)) * MICRO_OFFSET * f;

  float lvl = clamp(f * (uLevels - 1.0) * LEVEL_GAIN, 0.0, uLevels - 1.0);
  vec2 buv = refl + microOff;
  vec3 blur = vec3(0.0);
  float w0 = max(0.0, 1.0 - abs(lvl - 0.0));
  float w1 = max(0.0, 1.0 - abs(lvl - 1.0));
  float w2 = max(0.0, 1.0 - abs(lvl - 2.0));
  float w3 = max(0.0, 1.0 - abs(lvl - 3.0));
  float w4 = max(0.0, 1.0 - abs(lvl - 4.0));
  if (w0 > 0.0) blur += w0 * tent(uLevel0, buv);
  if (w1 > 0.0) blur += w1 * tent(uLevel1, buv);
  if (w2 > 0.0) blur += w2 * tent(uLevel2, buv);
  if (w3 > 0.0) blur += w3 * tent(uLevel3, buv);
  if (w4 > 0.0) blur += w4 * tent(uLevel4, buv);

  vec3 sharp = sampleVideo(refl);
  // Fog scatters light: it desaturates, lowers contrast and lifts the blacks.
  vec3 scat = mix(blur, vec3(luma(blur)), DESATURATION * f);
  scat = (scat - 0.5) * (1.0 - CONTRAST_LOSS * f) + 0.5;
  scat += AMBIENT * LIFT * f;
  scat += (grainN - 0.5) * GRAIN_AMOUNT * f;
  vec3 col = mix(sharp, scat, f);

  if (uDroplets == 1) {
    vec2 texel = 1.0 / uSimRes;
    float hc = smoothstep(0.08, 0.8, blurredWater(vUv, texel));
    float hx = smoothstep(0.08, 0.8, blurredWater(vUv + vec2(texel.x, 0.0), texel))
      - smoothstep(0.08, 0.8, blurredWater(vUv - vec2(texel.x, 0.0), texel));
    float hy = smoothstep(0.08, 0.8, blurredWater(vUv + vec2(0.0, texel.y), texel))
      - smoothstep(0.08, 0.8, blurredWater(vUv - vec2(0.0, texel.y), texel));
    // Central differences on the state texture: dFdx would show 2x2 quad steps.
    vec2 g = vec2(hx, hy) * uSimRes * GRADIENT_GAIN;
    vec3 nrm = normalize(vec3(-g, 1.0));
    float drop = smoothstep(0.15, 0.4, hc);
    // A bead is a lens: the sampled offset inverts and magnifies the scene.
    vec3 refr = sampleVideo(refl - nrm.xy * LENS_STRENGTH * hc);
    float spec = pow(max(dot(nrm, normalize(LIGHT_DIR)), 0.0), 40.0) * 0.6;
    col = mix(col, refr * 0.92 + spec, drop);
    col *= 1.0 - 0.35 * smoothstep(0.1, 0.3, length(g));
  }

  if (uBaseline == 1) {
    col = mix(sharp, tent(uLevel2, refl), step(BASELINE_THRESHOLD, st.r));
  }

  if (uDebugView == 1) col = mix(sharp * 0.3, ramp(st.r / FOG_MAX), 0.8);
  else if (uDebugView == 2) col = mix(sharp * 0.3, ramp(st.g / WATER_MAX), 0.8);
  else if (uDebugView == 3) col = mix(sharp * 0.3, ramp(st.b), 0.8);

  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
