import { mirrorDist, type Vec2 } from "../media/mirrorSpace";
import { pushSegment, StampKind, type StampQueue } from "../sim/stamps";
import type { GestureState } from "./gestureFsm";
import type { HandSlot } from "./handTracker";

const AUTO_BRUSH_PER_HAND_SCALE = 0.22;
const AUTO_BRUSH_MIN = 0.01;
const AUTO_BRUSH_MAX = 0.05;
const WIPE_RADIUS_PER_PALM = 0.75;
const WIPE_RADIUS_BASE = 0.02;
const WIPE_RADIUS_MIN = 0.05;
const WIPE_RADIUS_MAX = 0.16;
// Screen heights; below this the filtered fingertip is jitter, not motion.
const MIN_SEGMENT_SCREEN_HEIGHTS = 0.002;
const CLEAR_PEN_STRENGTH = 0.95;
const WIPE_STRENGTH = 0.9;
// Per second: the stamp shader scales fog deposits by the frame time.
const FOG_PEN_STRENGTH_PER_S = 3.0;

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(Math.max(x, lo), hi);
}

// A hand closer to the camera appears larger and should write wider, which
// keeps the stroke width tied to what the fingertip covers on the glass.
export function autoBrushRadius(handScale: number): number {
  return clamp(AUTO_BRUSH_PER_HAND_SCALE * handScale, AUTO_BRUSH_MIN, AUTO_BRUSH_MAX);
}

export function wipeRadius(palmWidth: number): number {
  return clamp(
    WIPE_RADIUS_PER_PALM * palmWidth + WIPE_RADIUS_BASE,
    WIPE_RADIUS_MIN,
    WIPE_RADIUS_MAX,
  );
}

export class StrokeEmitter {
  private prev: Vec2 | null = null;
  private prevState: GestureState = "idle";
  private prevKind: StampKind | null = null;

  emit(slot: HandSlot, brush: number, queue: StampQueue, aspect: number): void {
    const tool = slot.fsm.state;
    if (tool === "idle" || slot.held || !slot.present) {
      this.reset();
      return;
    }
    const wipe = tool === "wipe";
    const fog = !wipe && slot.role === "secondary";
    const kind = wipe ? StampKind.Wipe : fog ? StampKind.FogPen : StampKind.ClearPen;
    // A stroke must never connect two stamp kinds: a wipe to a pen point, or a fog point to a
    // clear point after the roles swap while the same gesture state continues.
    if (tool !== this.prevState || kind !== this.prevKind) this.prev = null;
    this.prevState = tool;
    this.prevKind = kind;

    const cur = slot.predicted;
    const radius = wipe ? wipeRadius(slot.palmWidth) : brush;
    const strength = wipe ? WIPE_STRENGTH : fog ? FOG_PEN_STRENGTH_PER_S : CLEAR_PEN_STRENGTH;

    if (this.prev === null) {
      pushSegment(queue, kind, cur, cur, radius, strength, aspect);
      this.prev = cur;
    } else if (mirrorDist(this.prev, cur, aspect) > MIN_SEGMENT_SCREEN_HEIGHTS) {
      pushSegment(queue, kind, this.prev, cur, radius, strength, aspect);
      this.prev = cur;
    } else if (fog) {
      // Fog is deposited at a rate, so a still fingertip keeps adding it.
      pushSegment(queue, kind, cur, cur, radius, strength, aspect);
    }
  }

  reset(): void {
    this.prev = null;
    this.prevState = "idle";
    this.prevKind = null;
  }
}
