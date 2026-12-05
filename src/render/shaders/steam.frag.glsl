#version 300 es

in vec2 vCorner;
in float vAlpha;
out vec4 outColor;

const vec3 STEAM_COLOR = vec3(0.9, 0.92, 0.95);

void main() {
  float g = exp(-4.0 * dot(vCorner, vCorner));
  // Premultiplied for additive blending; alpha stays 0 so the canvas keeps its own.
  outColor = vec4(STEAM_COLOR * vAlpha * g, 0.0);
}
