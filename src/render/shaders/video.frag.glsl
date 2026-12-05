#version 300 es

uniform sampler2D uVideo;
uniform vec2 uCrop;

in vec2 vUv;
out vec4 outColor;

// vUv.y is bottom-up while the video is uploaded top-down, hence the flip.
// The x flip is the mirroring.
void main() {
  float u = vUv.x;
  float v = 1.0 - vUv.y;
  vec2 videoUv = vec2(uCrop.x + (1.0 - u) * (1.0 - 2.0 * uCrop.x), uCrop.y + v * (1.0 - 2.0 * uCrop.y));
  outColor = vec4(texture(uVideo, videoUv).rgb, 1.0);
}
