import { drawFullscreen } from "../gl/fullscreen";
import { Program } from "../gl/program";
import { bindTarget } from "../gl/targets";
import type { CoverCrop } from "../media/mirrorSpace";
import VIDEO_FRAG from "./shaders/video.frag.glsl?raw";

const HAVE_CURRENT_DATA = 2;

export class Renderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly videoProgram: Program;
  private readonly videoTex: WebGLTexture;
  private width = 1;
  private height = 1;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.videoProgram = new Program(gl, VIDEO_FRAG);
    this.videoTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  }

  uploadVideo(video: HTMLVideoElement): void {
    if (video.readyState < HAVE_CURRENT_DATA) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
  }

  render(p: { crop: CoverCrop }): void {
    bindTarget(this.gl, null, this.width, this.height);
    this.videoProgram.use();
    this.videoProgram.bindTexture("uVideo", 0, this.videoTex);
    this.videoProgram.set2f("uCrop", p.crop.cropX, p.crop.cropY);
    drawFullscreen(this.gl);
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
  }

  dispose(): void {
    this.videoProgram.dispose();
    this.gl.deleteTexture(this.videoTex);
  }
}
