#version 300 es

uniform sampler2D uState;
uniform vec4 uEncode;
uniform float uFog;

in vec2 vUv;
out vec4 outState;

// Oil is the glass's memory of past strokes and survives a scene switch.
void main() {
  float oil = texture(uState, vUv).b;
  outState = vec4(uFog * uEncode.r, 0.0, oil, 0.0);
}
