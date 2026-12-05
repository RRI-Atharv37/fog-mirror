import { drawFullscreen } from "../gl/fullscreen";
import { Program } from "../gl/program";
import { bindTarget, PingPong, type RenderTarget } from "../gl/targets";
import type { GpuCaps } from "../gl/context";
import type { StampQueue } from "./stamps";
import STAMP_FRAG from "./shaders/stamp.frag.glsl?raw";

export interface SimSize {
  simScale: number;
  simMaxLong: number;
}

// Fog 0..1.2 and water 0..3 are scaled into 0..1 when the target is 8-bit.
const ENCODE_RGBA8: [number, number, number, number] = [1 / 1.2, 1 / 3, 1, 1];
const ENCODE_RGBA16F: [number, number, number, number] = [1, 1, 1, 1];

export class Simulation {
  private readonly gl: WebGL2RenderingContext;
  private readonly stampProgram: Program;
  private readonly encodeValue: [number, number, number, number];
  private readonly pingPong: PingPong;
  private width = 1;
  private height = 1;

  constructor(gl: WebGL2RenderingContext, caps: GpuCaps) {
    this.gl = gl;
    this.stampProgram = new Program(gl, STAMP_FRAG);
    this.encodeValue = caps.floatTargets === "rgba16f" ? ENCODE_RGBA16F : ENCODE_RGBA8;
    this.pingPong = new PingPong(gl, 1, 1, caps.floatTargets, "linear");
  }

  get state(): RenderTarget {
    return this.pingPong.read;
  }

  get encode(): [number, number, number, number] {
    return this.encodeValue;
  }

  get size(): { width: number; height: number } {
    return { width: this.width, height: this.height };
  }

  resize(canvasW: number, canvasH: number, size: SimSize): void {
    const longSide = Math.min(
      Math.round(Math.max(canvasW, canvasH) * size.simScale),
      size.simMaxLong,
    );
    const shortSide = Math.max(
      1,
      Math.round((longSide * Math.min(canvasW, canvasH)) / Math.max(canvasW, canvasH)),
    );
    const landscape = canvasW >= canvasH;
    const w = landscape ? longSide : shortSide;
    const h = landscape ? shortSide : longSide;
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.pingPong.resize(w, h);
  }

  fill(fog: number): void {
    const gl = this.gl;
    bindTarget(gl, this.pingPong.read);
    gl.clearColor(fog * this.encodeValue[0], 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  step(frameDt: number, stamps: StampQueue, aspect: number): void {
    const gl = this.gl;
    const program = this.stampProgram;
    for (const batch of stamps.packBatches()) {
      bindTarget(gl, this.pingPong.write);
      program.use();
      program.bindTexture("uState", 0, this.pingPong.read.tex);
      program.set4f("uEncode", ...this.encodeValue);
      program.set1i("uStampCount", batch.count);
      program.set4fv("uStampA", batch.a);
      program.set4fv("uStampB", batch.b);
      program.set1f("uDt", frameDt);
      program.set1f("uAspect", aspect);
      drawFullscreen(gl);
      this.pingPong.swap();
    }
  }

  dispose(): void {
    this.stampProgram.dispose();
    this.pingPong.dispose();
  }
}
