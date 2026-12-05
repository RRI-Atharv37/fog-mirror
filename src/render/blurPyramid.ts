import { drawFullscreen } from "../gl/fullscreen";
import { Program } from "../gl/program";
import { bindTarget, createTarget, disposeTarget, type RenderTarget } from "../gl/targets";
import type { CoverCrop } from "../media/mirrorSpace";
import DOWN_FRAG from "./shaders/down.frag.glsl?raw";
import VIDEO_FRAG from "./shaders/video.frag.glsl?raw";

export class BlurPyramid {
  private readonly gl: WebGL2RenderingContext;
  private readonly videoProgram: Program;
  private readonly downProgram: Program;
  private targets: RenderTarget[] = [];

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.videoProgram = new Program(gl, VIDEO_FRAG);
    this.downProgram = new Program(gl, DOWN_FRAG);
  }

  get levels(): readonly RenderTarget[] {
    return this.targets;
  }

  // Level 0 is a fraction of the canvas: fog never needs the sharp image from here.
  resize(canvasW: number, canvasH: number, levels: number, baseScale: 0.5 | 0.25): void {
    for (const t of this.targets) disposeTarget(this.gl, t);
    this.targets = [];
    let w = Math.max(1, Math.round(canvasW * baseScale));
    let h = Math.max(1, Math.round(canvasH * baseScale));
    for (let i = 0; i < levels; i++) {
      this.targets.push(createTarget(this.gl, w, h, "rgba8", "linear"));
      w = Math.max(1, Math.round(w / 2));
      h = Math.max(1, Math.round(h / 2));
    }
  }

  build(videoTex: WebGLTexture, crop: CoverCrop): void {
    const first = this.targets[0];
    if (first === undefined) return;
    const gl = this.gl;
    bindTarget(gl, first);
    this.videoProgram.use();
    this.videoProgram.bindTexture("uVideo", 0, videoTex);
    this.videoProgram.set2f("uCrop", crop.cropX, crop.cropY);
    drawFullscreen(gl);

    this.downProgram.use();
    for (let i = 1; i < this.targets.length; i++) {
      const src = this.targets[i - 1];
      const dst = this.targets[i];
      if (src === undefined || dst === undefined) continue;
      bindTarget(gl, dst);
      this.downProgram.bindTexture("uSource", 0, src.tex);
      this.downProgram.set2f("uSourceTexel", 1 / src.width, 1 / src.height);
      drawFullscreen(gl);
    }
  }

  dispose(): void {
    for (const t of this.targets) disposeTarget(this.gl, t);
    this.targets = [];
    this.videoProgram.dispose();
    this.downProgram.dispose();
  }
}
