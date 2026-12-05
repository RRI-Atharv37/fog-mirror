import type { Vec2 } from "../media/mirrorSpace";

function alpha(cutoffHz: number, dtS: number): number {
  return 1 / (1 + 1 / (2 * Math.PI * cutoffHz * dtS));
}

// Casiez et al. 2012: low cutoff when slow (kills jitter), higher cutoff when
// fast (kills lag). Times are in seconds, so units are per second.
export class OneEuro {
  private x: number | null = null;
  private dx = 0;
  private lastT = 0;

  constructor(
    private readonly minCutoff: number,
    private readonly beta: number,
    private readonly dCutoff: number,
  ) {}

  filter(value: number, t: number): number {
    if (this.x === null) {
      this.x = value;
      this.lastT = t;
      return value;
    }
    const dt = t - this.lastT;
    if (dt <= 0) return this.x;
    this.lastT = t;
    const rate = (value - this.x) / dt;
    this.dx += alpha(this.dCutoff, dt) * (rate - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += alpha(cutoff, dt) * (value - this.x);
    return this.x;
  }

  velocity(): number {
    return this.dx;
  }

  reset(): void {
    this.x = null;
    this.dx = 0;
  }
}

export class OneEuro2 {
  private readonly fx: OneEuro;
  private readonly fy: OneEuro;

  constructor(minCutoff: number, beta: number, dCutoff: number) {
    this.fx = new OneEuro(minCutoff, beta, dCutoff);
    this.fy = new OneEuro(minCutoff, beta, dCutoff);
  }

  filter(p: Vec2, t: number): Vec2 {
    return [this.fx.filter(p[0], t), this.fy.filter(p[1], t)];
  }

  velocity(): Vec2 {
    return [this.fx.velocity(), this.fy.velocity()];
  }

  reset(): void {
    this.fx.reset();
    this.fy.reset();
  }
}
