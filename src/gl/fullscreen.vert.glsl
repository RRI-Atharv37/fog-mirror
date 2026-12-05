#version 300 es

out vec2 vUv;

// One oversized triangle covers the viewport without a vertex buffer or a
// diagonal seam: ids 0,1,2 map to (0,0), (2,0), (0,2).
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
