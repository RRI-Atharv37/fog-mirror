export interface GpuCaps {
  floatTargets: "rgba16f" | "rgba8";
  maxTextureSize: number;
  renderer: string;
}

const CONTEXT_ATTRIBUTES: WebGLContextAttributes = {
  alpha: false,
  antialias: false,
  depth: false,
  stencil: false,
  premultipliedAlpha: false,
  preserveDrawingBuffer: false,
  powerPreference: "high-performance",
  desynchronized: false,
};

// Enabling an extension is not proof: some drivers expose it but still reject
// the framebuffer, so build one and ask.
function canRenderToHalfFloat(gl: WebGL2RenderingContext): boolean {
  const tex = gl.createTexture();
  const fbo = gl.createFramebuffer();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 4, 4, 0, gl.RGBA, gl.HALF_FLOAT, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindTexture(gl.TEXTURE_2D, null);
  gl.deleteFramebuffer(fbo);
  gl.deleteTexture(tex);
  return complete;
}

// Also called after a context restore, which drops every enabled extension.
export function detectCaps(gl: WebGL2RenderingContext): GpuCaps {
  const hasFloat = gl.getExtension("EXT_color_buffer_float") !== null;
  const hasHalf = gl.getExtension("EXT_color_buffer_half_float") !== null;
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  // Firefox may hide the real name and return a generic string.
  const renderer = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  // ?rgba8=1 exercises the 8-bit fallback on hardware that has float targets.
  const forceRgba8 = new URLSearchParams(location.search).get("rgba8") === "1";
  return {
    floatTargets:
      !forceRgba8 && (hasFloat || hasHalf) && canRenderToHalfFloat(gl) ? "rgba16f" : "rgba8",
    maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
    renderer,
  };
}

export function createGl(
  canvas: HTMLCanvasElement,
): { gl: WebGL2RenderingContext; caps: GpuCaps } | null {
  const gl = canvas.getContext("webgl2", CONTEXT_ATTRIBUTES);
  if (gl === null) return null;
  return { gl, caps: detectCaps(gl) };
}
