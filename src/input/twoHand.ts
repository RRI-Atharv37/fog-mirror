import { mirrorDist, type Vec2 } from "../media/mirrorSpace";
import type { HandSlot } from "./handTracker";

const WINDOW_MS = 600;
const SPREAD_SCREEN_HEIGHTS = 0.25;
const COOLDOWN_MS = 3000;

interface Sample {
  t: number;
  dist: number;
}

export class TwoHandDetector {
  private history: Sample[] = [];
  private cooldownUntil = 0;

  update(slots: readonly HandSlot[], now: number, aspect: number): "fogAll" | null {
    const palms: Vec2[] = [];
    for (const slot of slots) {
      if (slot.present && !slot.held && slot.fsm.state === "wipe") palms.push(slot.palm);
    }
    const a = palms[0];
    const b = palms[1];
    if (a === undefined || b === undefined) {
      this.history = [];
      return null;
    }
    this.history.push({ t: now, dist: mirrorDist(a, b, aspect) });
    while (this.history.length > 0 && now - (this.history[0]?.t ?? now) > WINDOW_MS) {
      this.history.shift();
    }
    if (now < this.cooldownUntil) return null;
    const current = this.history[this.history.length - 1]?.dist ?? 0;
    const smallest = Math.min(...this.history.map((s) => s.dist));
    if (current - smallest < SPREAD_SCREEN_HEIGHTS) return null;
    this.cooldownUntil = now + COOLDOWN_MS;
    this.history = [];
    return "fogAll";
  }
}
