#version 300 es

uniform sampler2D uState;
uniform vec4 uEncode;
uniform int uStampCount;
uniform vec4 uStampA[32];
uniform vec4 uStampB[32];
uniform float uDt;
uniform float uAspect;
uniform int uDither;
uniform float uStep;

in vec2 vUv;
out vec4 outState;

const int KIND_CLEAR_PEN = 0;
const int KIND_WIPE = 1;
const int KIND_BREATH = 2;
const int KIND_FOG_PEN = 3;
const int KIND_WATER = 4;
const float FOG_MAX = 1.2;
const float WATER_MAX = 3.0;

float distanceToSegment(vec2 p, vec2 a, vec2 b) {
  vec2 ab = b - a;
  float len2 = dot(ab, ab);
  float t = len2 < 1e-10 ? 0.0 : clamp(dot(p - a, ab) / len2, 0.0, 1.0);
  return length(p - (a + ab * t));
}

void main() {
  vec4 st = texture(uState, vUv) / uEncode;
  float fog = st.r;
  float water = st.g;
  float oil = st.b;
  float wet = st.a;
  vec2 aspect = vec2(uAspect, 1.0);
  vec2 q = vUv * aspect;

  for (int i = 0; i < 32; i++) {
    if (i >= uStampCount) break;
    vec4 sa = uStampA[i];
    vec4 sb = uStampB[i];
    vec2 a = sa.xy * aspect;
    float r = sb.x;
    int kind = int(sb.y + 0.5);
    float strength = sb.z;

    if (kind == KIND_BREATH) {
      // Already a direction in aspect-corrected space; scaling it again would flatten the tilt.
      vec2 axis = normalize(sa.zw);
      vec2 rel = q - a;
      float along = dot(rel, axis) / sb.w;
      float across = dot(rel, vec2(-axis.y, axis.x)) / r;
      float g = exp(-0.5 * (along * along + across * across));
      // Oil and wet glass resist condensation.
      fog += g * strength * uDt * (1.0 - 0.6 * oil) * (1.0 - 0.7 * wet);
      continue;
    }

    vec2 b = sa.zw * aspect;
    float d = distanceToSegment(q, a, b);

    if (kind == KIND_CLEAR_PEN) {
      float cov = 1.0 - smoothstep(0.7 * r, r, d);
      // Water pushed aside by the finger piles into a ridge at the stroke edge.
      float band = smoothstep(0.9 * r, 1.05 * r, d) * (1.0 - smoothstep(1.05 * r, 1.45 * r, d));
      water += band * 0.45 * fog;
      fog *= 1.0 - cov * strength;
      water *= 1.0 - cov * 0.9;
      oil = max(oil, cov * 0.9);
      wet = max(wet, cov);
    } else if (kind == KIND_WIPE) {
      vec2 dir = b - a;
      vec2 dirPerp = dot(dir, dir) < 1e-10 ? vec2(0.0, 1.0) : normalize(vec2(-dir.y, dir.x));
      // Bristle-like variation across the stroke leaves streaky residue.
      float streak = 0.8 + 0.2 * valueNoise(vec2(dot(q, dirPerp) * 60.0, 0.5));
      float cov = 1.0 - smoothstep(0.5 * r, r, d);
      fog *= 1.0 - cov * strength * streak;
      water *= 1.0 - cov * 0.7;
      oil = max(oil, cov * 0.4 * streak);
      wet = max(wet, 0.8 * cov);
    } else if (kind == KIND_FOG_PEN) {
      float cov = 1.0 - smoothstep(0.6 * r, r, d);
      fog += cov * strength * uDt;
    } else if (kind == KIND_WATER) {
      float cov = 1.0 - smoothstep(0.5 * r, r, d);
      water += cov * strength;
    }
  }

  fog = clamp(fog, 0.0, FOG_MAX);
  water = clamp(water, 0.0, WATER_MAX);
  vec4 next = vec4(fog, water, oil, wet) * uEncode;
  if (uDither == 1) next += dither8(gl_FragCoord.xy, uStep);
  outState = next;
}
