const emptyVaos = new WeakMap<WebGL2RenderingContext, WebGLVertexArrayObject>();

export function drawFullscreen(gl: WebGL2RenderingContext): void {
  let vao = emptyVaos.get(gl);
  // A restored context keeps the same object but invalidates the old VAO.
  if (vao === undefined || !gl.isVertexArray(vao)) {
    const created = gl.createVertexArray();
    emptyVaos.set(gl, created);
    vao = created;
  }
  gl.bindVertexArray(vao);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}
