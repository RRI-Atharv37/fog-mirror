import { drawFullscreen } from "../gl/fullscreen";
import { Program } from "../gl/program";
import { bindTarget, type RenderTarget } from "../gl/targets";
import type { CoverCrop, Vec2 } from "../media/mirrorSpace";
import { BlurPyramid } from "./blurPyramid";
import COMPOSITE_FRAG from "./shaders/composite.frag.glsl?raw";

const HAVE_CURRENT_DATA = 2;
// The composite shader declares uLevel0..uLevel4; a tier uses this many or fewer.
const MAX_PYRAMID_LEVELS = 5;

export type DebugView = "none" | "fog" | "water" | "oil";

const DEBUG_VIEW_INDEX: Record<DebugView, number> = { none: 0, fog: 1, water: 2, oil: 3 };

export interface RenderParams {
  crop: CoverCrop;
  debugView: DebugView;
  baseline: boolean;
  parallax: Vec2;
  droplets: boolean;
  simSize: { width: number; height: number };
  time: number;
  encode: [number, number, number, number];
}

export class Renderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly compositeProgram: Program;
  private readonly pyramid: BlurPyramid;
  private readonly videoTex: WebGLTexture;
  private width = 1;
  private height = 1;
  private pyramidLevels = MAX_PYRAMID_LEVELS;
  private pyramidBase: 0.5 | 0.25 = 0.5;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.compositeProgram = new Program(gl, COMPOSITE_FRAG);
    this.pyramid = new BlurPyramid(gl);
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

  render(state: RenderTarget, p: RenderParams): void {
    const gl = this.gl;
    this.pyramid.build(this.videoTex, p.crop);

    bindTarget(gl, null, this.width, this.height);
    const prog = this.compositeProgram;
    prog.use();
    prog.bindTexture("uVideo", 0, this.videoTex);
    prog.bindTexture("uState", 1, state.tex);
    this.pyramid.levels.forEach((level, i) => {
      prog.bindTexture(`uLevel${i}`, 2 + i, level.tex);
    });
    prog.set1f("uLevels", this.pyramid.levels.length);
    prog.set2f("uCrop", p.crop.cropX, p.crop.cropY);
    prog.set4f("uEncode", ...p.encode);
    prog.set2f("uParallax", p.parallax[0], p.parallax[1]);
    prog.set1i("uDebugView", DEBUG_VIEW_INDEX[p.debugView]);
    prog.set2f("uSimRes", p.simSize.width, p.simSize.height);
    prog.set1i("uDroplets", p.droplets ? 1 : 0);
    prog.set1i("uBaseline", p.baseline ? 1 : 0);
    prog.set2f("uRes", this.width, this.height);
    drawFullscreen(gl);
  }

  resize(width: number, height: number): void {
    if (width === this.width && height === this.height) return;
    this.width = width;
    this.height = height;
    this.pyramid.resize(width, height, this.pyramidLevels, this.pyramidBase);
  }

  setPyramid(levels: number, baseScale: 0.5 | 0.25): void {
    this.pyramidLevels = levels;
    this.pyramidBase = baseScale;
    this.pyramid.resize(this.width, this.height, levels, baseScale);
  }

  dispose(): void {
    this.compositeProgram.dispose();
    this.pyramid.dispose();
    this.gl.deleteTexture(this.videoTex);
  }
}
