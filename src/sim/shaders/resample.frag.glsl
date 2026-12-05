#version 300 es

uniform sampler2D uSrc;

in vec2 vUv;
out vec4 outState;

// Source and destination share one format, so the encoded values copy as is.
void main() {
  outState = texture(uSrc, vUv);
}
