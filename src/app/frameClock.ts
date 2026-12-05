const WINDOW_INTERVALS = 120;
const MAX_DT_S = 0.05;

export interface FrameStats {
  fps: number;
  frameMsAvg: number;
  frameMsP95: number;
}

export class FrameClock {
  private readonly intervalsMs: number[] = [];
  private last: number | null = null;

  // Clamped so a backgrounded tab does not hand the simulation a huge step.
  tick(now: number): number {
    const intervalMs = this.last === null ? 0 : now - this.last;
    this.last = now;
    if (intervalMs > 0) {
      this.intervalsMs.push(intervalMs);
      if (this.intervalsMs.length > WINDOW_INTERVALS) this.intervalsMs.shift();
    }
    return Math.min(intervalMs / 1000, MAX_DT_S);
  }

  stats(): FrameStats {
    const n = this.intervalsMs.length;
    if (n === 0) return { fps: 0, frameMsAvg: 0, frameMsP95: 0 };
    const avg = this.intervalsMs.reduce((sum, ms) => sum + ms, 0) / n;
    const sorted = [...this.intervalsMs].sort((a, b) => a - b);
    const p95 = sorted[Math.min(n - 1, Math.floor(n * 0.95))] ?? avg;
    return { fps: 1000 / avg, frameMsAvg: avg, frameMsP95: p95 };
  }
}
