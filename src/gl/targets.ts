import type { GpuCaps } from "./context";

export type TargetFormat = GpuCaps["floatTargets"];
export type TargetFilter = "linear" | "nearest";

export interface RenderTarget {
  tex: WebGLTexture;
  fbo: WebGLFramebuffer;
  width: number;
  height: number;
}

export function createTarget(
  gl: WebGL2RenderingContext,
  width: number,
  height: number,
  format: TargetFormat,
  filter: TargetFilter,
): RenderTarget {
  const half = format === "rgba16f";
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    half ? gl.RGBA16F : gl.RGBA8,
    width,
    height,
    0,
    gl.RGBA,
    half ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE,
    null,
  );
  const glFilter = filter === "linear" ? gl.LINEAR : gl.NEAREST;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, glFilter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, glFilter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  if (status !== gl.FRAMEBUFFER_COMPLETE) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fbo);
    gl.deleteTexture(tex);
    throw new Error(`Render target ${width}x${height} ${format} incomplete (status ${status})`);
  }
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return { tex, fbo, width, height };
}

export function disposeTarget(gl: WebGL2RenderingContext, target: RenderTarget): void {
  gl.deleteFramebuffer(target.fbo);
  gl.deleteTexture(target.tex);
}

// Passing null draws to the canvas; width and height then set the viewport.
export function bindTarget(
  gl: WebGL2RenderingContext,
  target: RenderTarget | null,
  width?: number,
  height?: number,
): void {
  if (target) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.viewport(0, 0, target.width, target.height);
  } else {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width ?? gl.drawingBufferWidth, height ?? gl.drawingBufferHeight);
  }
}

export class PingPong {
  private readonly gl: WebGL2RenderingContext;
  private readonly format: TargetFormat;
  private readonly filter: TargetFilter;
  private a: RenderTarget;
  private b: RenderTarget;

  constructor(
    gl: WebGL2RenderingContext,
    width: number,
    height: number,
    format: TargetFormat,
    filter: TargetFilter,
  ) {
    this.gl = gl;
    this.format = format;
    this.filter = filter;
    this.a = createTarget(gl, width, height, format, filter);
    this.b = createTarget(gl, width, height, format, filter);
  }

  get read(): RenderTarget {
    return this.a;
  }

  get write(): RenderTarget {
    return this.b;
  }

  swap(): void {
    [this.a, this.b] = [this.b, this.a];
  }

  // Returns the old read target so the caller can resample it; the caller
  // must dispose it.
  resize(width: number, height: number): RenderTarget {
    // Both new targets exist before anything is released, so a throw leaves the
    // old pair intact and usable.
    const nextA = createTarget(this.gl, width, height, this.format, this.filter);
    let nextB: RenderTarget;
    try {
      nextB = createTarget(this.gl, width, height, this.format, this.filter);
    } catch (err) {
      disposeTarget(this.gl, nextA);
      throw err;
    }
    const old = this.a;
    disposeTarget(this.gl, this.b);
    this.a = nextA;
    this.b = nextB;
    return old;
  }

  dispose(): void {
    disposeTarget(this.gl, this.a);
    disposeTarget(this.gl, this.b);
  }
}
