#version 300 es

uniform sampler2D uSource;
uniform vec2 uSourceTexel;

in vec2 vUv;
out vec4 outColor;

// Dual-filter downsample: the four diagonal taps sit on texel corners, so
// bilinear filtering makes each one an average of four source texels.
void main() {
  vec3 sum = texture(uSource, vUv).rgb * 4.0;
  sum += texture(uSource, vUv + uSourceTexel * vec2(-1.0, -1.0)).rgb;
  sum += texture(uSource, vUv + uSourceTexel * vec2(1.0, -1.0)).rgb;
  sum += texture(uSource, vUv + uSourceTexel * vec2(-1.0, 1.0)).rgb;
  sum += texture(uSource, vUv + uSourceTexel * vec2(1.0, 1.0)).rgb;
  outColor = vec4(sum / 8.0, 1.0);
}
