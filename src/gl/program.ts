import COMMON_SRC from "./common.glsl?raw";
import FULLSCREEN_VERT from "./fullscreen.vert.glsl?raw";

export const COMMON_GLSL = COMMON_SRC;

function numberLines(src: string): string {
  return src
    .split("\n")
    .map((line, i) => `${String(i + 1).padStart(4)}  ${line}`)
    .join("\n");
}

// "#version 300 es" must stay the first line, so the prelude goes after it.
function withCommon(fragSrc: string): string {
  const newline = fragSrc.indexOf("\n");
  return `${fragSrc.slice(0, newline + 1)}${COMMON_GLSL}\n${fragSrc.slice(newline + 1)}`;
}

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const shader = gl.createShader(type);
  if (shader === null) throw new Error("WebGL could not create a shader (context lost?)");
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Shader compile failed:\n${String(log)}\n${numberLines(src)}`);
  }
  return shader;
}

export class Program {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly locations = new Map<string, WebGLUniformLocation | null>();

  constructor(gl: WebGL2RenderingContext, fragSrc: string, vertSrc: string = FULLSCREEN_VERT) {
    this.gl = gl;
    const fragFull = withCommon(fragSrc);
    const vert = compile(gl, gl.VERTEX_SHADER, vertSrc);
    const frag = compile(gl, gl.FRAGMENT_SHADER, fragFull);
    const program = gl.createProgram();
    gl.attachShader(program, vert);
    gl.attachShader(program, frag);
    gl.linkProgram(program);
    gl.deleteShader(vert);
    gl.deleteShader(frag);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program);
      gl.deleteProgram(program);
      throw new Error(
        `Program link failed:\n${String(log)}\n${numberLines(vertSrc)}\n${numberLines(fragFull)}`,
      );
    }
    this.program = program;
  }

  use(): void {
    this.gl.useProgram(this.program);
  }

  // A null location (uniform optimised out) makes the uniform* calls no-ops.
  private location(name: string): WebGLUniformLocation | null {
    let loc = this.locations.get(name);
    if (loc === undefined) {
      loc = this.gl.getUniformLocation(this.program, name);
      this.locations.set(name, loc);
    }
    return loc;
  }

  set1f(name: string, x: number): void {
    this.gl.uniform1f(this.location(name), x);
  }

  set2f(name: string, x: number, y: number): void {
    this.gl.uniform2f(this.location(name), x, y);
  }

  set3f(name: string, x: number, y: number, z: number): void {
    this.gl.uniform3f(this.location(name), x, y, z);
  }

  set4f(name: string, x: number, y: number, z: number, w: number): void {
    this.gl.uniform4f(this.location(name), x, y, z, w);
  }

  set1i(name: string, x: number): void {
    this.gl.uniform1i(this.location(name), x);
  }

  set4fv(name: string, values: Float32Array): void {
    this.gl.uniform4fv(this.location(name), values);
  }

  bindTexture(name: string, unit: number, tex: WebGLTexture): void {
    this.gl.activeTexture(this.gl.TEXTURE0 + unit);
    this.gl.bindTexture(this.gl.TEXTURE_2D, tex);
    this.set1i(name, unit);
  }

  dispose(): void {
    this.gl.deleteProgram(this.program);
  }
}
