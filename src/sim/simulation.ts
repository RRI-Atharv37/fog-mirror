import { drawFullscreen } from "../gl/fullscreen";
import { Program } from "../gl/program";
import { bindTarget, disposeTarget, PingPong, type RenderTarget } from "../gl/targets";
import type { GpuCaps } from "../gl/context";
import type { ScenePreset } from "./presets";
import type { StampQueue } from "./stamps";
import FILL_FRAG from "./shaders/fill.frag.glsl?raw";
import RESAMPLE_FRAG from "./shaders/resample.frag.glsl?raw";
import STAMP_FRAG from "./shaders/stamp.frag.glsl?raw";
import UPDATE_FRAG from "./shaders/update.frag.glsl?raw";

export interface SimSize {
  simScale: number;
  simMaxLong: number;
}

// Fog 0..1.2 and water 0..3 are scaled into 0..1 when the target is 8-bit.
const ENCODE_RGBA8: [number, number, number, number] = [1 / 1.2, 1 / 3, 1, 1];
const ENCODE_RGBA16F: [number, number, number, number] = [1, 1, 1, 1];

const STEP_S = 1 / 60;
// 8-bit targets get fewer, larger steps so each step's change is not
// rounded away; the dither covers what is left.
const STEP_S_RGBA8 = 0.05;
const MAX_STEPS_PER_FRAME = 3;
const STEP_COUNT_WRAP = 4096;

export interface SimGlobals {
  fogAllRate: number;
  cleanOil: boolean;
}

export class Simulation {
  private readonly gl: WebGL2RenderingContext;
  private readonly stampProgram: Program;
  private readonly updateProgram: Program;
  private readonly fillProgram: Program;
  private readonly resampleProgram: Program;
  private readonly stepS: number;
  private readonly dither: number;
  private preset: ScenePreset | null = null;
  private accumulatorS = 0;
  private timeS = 0;
  private cleanPending = false;
  private droplets = true;
  private stepCount = 0;
  private stampPassCount = 0;
  private lastSteps = 0;
  readonly format: GpuCaps["floatTargets"];
  private readonly encodeValue: [number, number, number, number];
  private readonly pingPong: PingPong;
  private width = 1;
  private height = 1;

  constructor(gl: WebGL2RenderingContext, caps: GpuCaps) {
    this.gl = gl;
    this.stampProgram = new Program(gl, STAMP_FRAG);
    this.updateProgram = new Program(gl, UPDATE_FRAG);
    this.fillProgram = new Program(gl, FILL_FRAG);
    this.resampleProgram = new Program(gl, RESAMPLE_FRAG);
    this.format = caps.floatTargets;
    const half = caps.floatTargets === "rgba16f";
    this.encodeValue = half ? ENCODE_RGBA16F : ENCODE_RGBA8;
    this.stepS = half ? STEP_S : STEP_S_RGBA8;
    this.dither = half ? 0 : 1;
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

  get stepsLastFrame(): number {
    return this.lastSteps;
  }

  resize(canvasW: number, canvasH: number, size: SimSize): void {
    const longSide = Math.max(
      1,
      Math.min(Math.round(Math.max(canvasW, canvasH) * size.simScale), size.simMaxLong),
    );
    const shortSide = Math.max(
      1,
      Math.round((longSide * Math.min(canvasW, canvasH)) / Math.max(canvasW, canvasH)),
    );
    const landscape = canvasW >= canvasH;
    const w = landscape ? longSide : shortSide;
    const h = landscape ? shortSide : longSide;
    if (w === this.width && h === this.height) return;
    const old = this.pingPong.resize(w, h);
    this.width = w;
    this.height = h;
    const gl = this.gl;
    bindTarget(gl, this.pingPong.write);
    this.resampleProgram.use();
    this.resampleProgram.bindTexture("uSrc", 0, old.tex);
    drawFullscreen(gl);
    this.pingPong.swap();
    disposeTarget(gl, old);
  }

  // Scene switch: new preset and fog level, water and wetness cleared, oil kept.
  setPreset(preset: ScenePreset, refill: boolean): void {
    this.preset = preset;
    if (refill) this.fill(preset.initialFog);
  }

  setDroplets(on: boolean): void {
    this.droplets = on;
  }

  fill(fog: number): void {
    const gl = this.gl;
    bindTarget(gl, this.pingPong.write);
    this.fillProgram.use();
    this.fillProgram.bindTexture("uState", 0, this.pingPong.read.tex);
    this.fillProgram.set4f("uEncode", ...this.encodeValue);
    this.fillProgram.set1f("uFog", fog);
    drawFullscreen(gl);
    this.pingPong.swap();
  }

  step(frameDt: number, stamps: StampQueue, aspect: number, globals: SimGlobals): void {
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
      program.set1i("uDither", this.dither);
      this.stampPassCount = (this.stampPassCount + 1) % STEP_COUNT_WRAP;
      program.set1f("uStep", this.stampPassCount);
      drawFullscreen(gl);
      this.pingPong.swap();
    }
    if (globals.cleanOil) this.cleanPending = true;
    if (this.preset === null) return;

    this.accumulatorS += frameDt;
    let steps = 0;
    while (this.accumulatorS >= this.stepS && steps < MAX_STEPS_PER_FRAME) {
      this.accumulatorS -= this.stepS;
      this.updateOnce(this.preset, globals.fogAllRate);
      steps += 1;
    }
    // Time beyond the step budget is dropped so a stalled frame cannot snowball.
    if (steps === MAX_STEPS_PER_FRAME) this.accumulatorS = 0;
    this.lastSteps = steps;
  }

  private updateOnce(p: ScenePreset, fogAllRate: number): void {
    const gl = this.gl;
    const program = this.updateProgram;
    this.timeS += this.stepS;
    bindTarget(gl, this.pingPong.write);
    program.use();
    program.bindTexture("uState", 0, this.pingPong.read.tex);
    program.set4f("uEncode", ...this.encodeValue);
    program.set2f("uSimRes", this.width, this.height);
    program.set1f("uTime", this.timeS);
    program.set1f("uDt", this.stepS);
    program.set1i("uDither", this.dither);
    program.set1f("uFogAllRate", fogAllRate);
    program.set1i("uCleanOil", this.cleanPending ? 1 : 0);
    program.set1f("uP_diffusion", p.diffusion);
    program.set1f("uP_evapConst", p.evapConst);
    program.set1f("uP_evapProp", p.evapProp);
    program.set1f("uP_ambientRate", p.ambientRate);
    program.set1f("uP_growth", p.growth);
    program.set1f("uP_siteDensity", p.siteDensity);
    program.set1f("uP_waterEvap", p.waterEvap);
    program.set1f("uP_runThreshold", p.runThreshold);
    program.set1f("uP_wetDecay", p.wetDecay);
    program.set1f("uP_residual", p.residual);
    program.set1f("uP_dripMoveChance", p.dripMoveChance);
    program.set1i("uDroplets", this.droplets ? 1 : 0);
    // Wrapped so the hash input keeps float precision in long sessions.
    this.stepCount = (this.stepCount + 1) % STEP_COUNT_WRAP;
    program.set1f("uStep", this.stepCount);
    drawFullscreen(gl);
    this.pingPong.swap();
    this.cleanPending = false;
  }

  dispose(): void {
    this.stampProgram.dispose();
    this.updateProgram.dispose();
    this.fillProgram.dispose();
    this.resampleProgram.dispose();
    this.pingPong.dispose();
  }
}
