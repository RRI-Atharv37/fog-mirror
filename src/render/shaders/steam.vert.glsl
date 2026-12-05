#version 300 es

// Per instance: x, y in mirror space (y down), quad edge in screen heights, alpha.
layout(location = 0) in vec4 aInstance;

uniform float uAspect;

out vec2 vCorner;
out float vAlpha;

void main() {
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;
  vCorner = corner;
  vAlpha = aInstance.w;
  vec2 centre = vec2(aInstance.x * 2.0 - 1.0, 1.0 - aInstance.y * 2.0);
  // Clip space is 2 units tall, so an edge of `size` screen heights has half-extent `size`.
  vec2 extent = vec2(aInstance.z / uAspect, aInstance.z);
  gl_Position = vec4(centre + corner * extent, 0.0, 1.0);
}
