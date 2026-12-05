precision highp float;
precision highp int;
precision highp sampler2D;

// Dave Hoskins "hash without sine": stable across GPUs, unlike fract(sin()).
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float hash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 w = f * f * (3.0 - 2.0 * f);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
}

float fbm(vec2 p) {
  float sum = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 4; i++) {
    sum += amp * valueNoise(p);
    p *= 2.0;
    amp *= 0.5;
  }
  return sum;
}

float luma(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

const float BAYER4[16] = float[16](
  0.0, 8.0, 2.0, 10.0,
  12.0, 4.0, 14.0, 6.0,
  3.0, 11.0, 1.0, 9.0,
  15.0, 7.0, 13.0, 5.0
);

float bayer4(vec2 fragCoord) {
  ivec2 p = ivec2(mod(fragCoord, 4.0));
  return BAYER4[p.y * 4 + p.x];
}

// Shifting the Bayer pattern each step makes every texel cycle through all 16 offsets,
// so rounding is unbiased over time instead of stalling in fixed texels. The offsets
// span +-0.47 LSB with zero mean and never sit on a rounding tie.
float dither8(vec2 fragCoord, float stepIndex) {
  vec2 shift = vec2(mod(stepIndex, 4.0), mod(floor(stepIndex / 4.0), 4.0));
  return ((bayer4(fragCoord + shift) + 0.5) / 16.0 - 0.5) / 255.0;
}
