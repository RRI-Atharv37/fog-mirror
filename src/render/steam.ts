import { Program } from "../gl/program";
import STEAM_FRAG from "./shaders/steam.frag.glsl?raw";
import STEAM_VERT from "./shaders/steam.vert.glsl?raw";

const PARTICLE_COUNT = 200;
const RISE_MIN_PER_S = 0.02;
const RISE_MAX_PER_S = 0.05;
const DRIFT_PER_S = 0.01;
const DRIFT_RAD_PER_S = 0.7;
const LIFE_MIN_S = 8;
const LIFE_MAX_S = 14;
const SIZE_MIN = 0.08;
const SIZE_MAX = 0.2;
const PEAK_ALPHA_MIN = 0.04;
const PEAK_ALPHA_MAX = 0.08;
const FADE_IN_S = 1;
const FADE_OUT_S = 2;
const SPAWN_Y_MIN = 1.0;
const SPAWN_Y_MAX = 1.1;
const FLOATS_PER_INSTANCE = 4;

interface Particle {
  x: number;
  y: number;
  phase: number;
  life: number;
  maxLife: number;
  rise: number;
  size: number;
  peak: number;
}

function between(lo: number, hi: number): number {
  return lo + Math.random() * (hi - lo);
}

function spawn(p: Particle, age: number): void {
  p.rise = between(RISE_MIN_PER_S, RISE_MAX_PER_S);
  p.maxLife = between(LIFE_MIN_S, LIFE_MAX_S);
  p.life = age;
  p.x = Math.random();
  p.y = between(SPAWN_Y_MIN, SPAWN_Y_MAX) - p.rise * age;
  p.phase = between(0, Math.PI * 2);
  p.size = between(SIZE_MIN, SIZE_MAX);
  p.peak = between(PEAK_ALPHA_MIN, PEAK_ALPHA_MAX);
}

export class SteamLayer {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: Program;
  private readonly vao: WebGLVertexArrayObject;
  private readonly buffer: WebGLBuffer;
  private readonly particles: Particle[] = [];
  private readonly instances = new Float32Array(PARTICLE_COUNT * FLOATS_PER_INSTANCE);
  private time = 0;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.program = new Program(gl, STEAM_FRAG, STEAM_VERT);
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const p: Particle = {
        x: 0,
        y: 0,
        phase: 0,
        life: 0,
        maxLife: 1,
        rise: 0,
        size: 0,
        peak: 0,
      };
      // Pre-aged so the first frame already shows a steady cloud, not a start-up burst.
      spawn(p, Math.random() * LIFE_MAX_S);
      p.life = Math.min(p.life, p.maxLife);
      this.particles.push(p);
    }
    this.vao = gl.createVertexArray();
    this.buffer = gl.createBuffer();
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.instances.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, FLOATS_PER_INSTANCE, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.bindVertexArray(null);
  }

  update(dt: number): void {
    this.time += dt;
    this.particles.forEach((p, i) => {
      p.life += dt;
      if (p.life >= p.maxLife) spawn(p, 0);
      p.y -= p.rise * dt;
      p.x += DRIFT_PER_S * Math.sin(this.time * DRIFT_RAD_PER_S + p.phase) * dt;
      const envelope = Math.min(1, p.life / FADE_IN_S, (p.maxLife - p.life) / FADE_OUT_S);
      this.instances.set(
        [p.x, p.y, p.size, p.peak * Math.max(0, envelope)],
        i * FLOATS_PER_INSTANCE,
      );
    });
  }

  draw(aspect: number): void {
    const gl = this.gl;
    this.program.use();
    this.program.set1f("uAspect", aspect);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.instances);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, PARTICLE_COUNT);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    this.program.dispose();
    this.gl.deleteVertexArray(this.vao);
    this.gl.deleteBuffer(this.buffer);
  }
}
