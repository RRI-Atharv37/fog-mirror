import type { Vec2 } from "../media/mirrorSpace";
import type { GesturePoint } from "./pdollar";

const GESTURE_GAP_MS = 1200;
const MIN_PATH_SCREEN_HEIGHTS = 0.15;
// Screen heights; closer points are tracker jitter and only slow the matcher.
const MIN_POINT_SPACING = 0.004;
const MAX_POINTS = 1500;

export interface RecordedGesture {
  /** x in screen heights (mirror x times aspect), y in mirror space: undistorted shapes. */
  points: GesturePoint[];
  /** Centre in mirror space; size is the longer bbox side in screen heights. */
  bbox: { centre: Vec2; size: number };
}

/**
 * Collects the pen points the primary hand or the mouse stamped. Strokes less
 * than GESTURE_GAP_MS apart belong to one gesture, which is released once the
 * pen has been up that long.
 */
export class GestureRecorder {
  private points: GesturePoint[] = [];
  private strokeId = -1;
  private penWasDown = false;
  private lastPenAt = 0;
  private aspect = 1;

  /** `pen` is where the pen is stamping this frame, or null while it is up. */
  feed(pen: Vec2 | null, now: number, aspect: number): void {
    this.aspect = aspect;
    if (pen === null) {
      this.penWasDown = false;
      return;
    }
    this.lastPenAt = now;
    if (!this.penWasDown) this.strokeId += 1;
    this.penWasDown = true;
    const x = pen[0] * aspect;
    const y = pen[1];
    const last = this.points[this.points.length - 1];
    const sameStroke = last !== undefined && last.id === this.strokeId;
    if (sameStroke && Math.hypot(x - last.x, y - last.y) < MIN_POINT_SPACING) return;
    if (this.points.length < MAX_POINTS) this.points.push({ x, y, id: this.strokeId });
  }

  /** Returns the finished gesture once, or null. Short scribbles are dropped. */
  poll(now: number): RecordedGesture | null {
    if (this.points.length === 0 || this.penWasDown || now - this.lastPenAt < GESTURE_GAP_MS) {
      return null;
    }
    const points = this.points;
    this.reset();
    let length = 0;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    points.forEach((p, i) => {
      const prev = points[i - 1];
      if (prev !== undefined && prev.id === p.id) length += Math.hypot(p.x - prev.x, p.y - prev.y);
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    });
    if (length < MIN_PATH_SCREEN_HEIGHTS) return null;
    return {
      points,
      bbox: {
        centre: [(minX + maxX) / 2 / this.aspect, (minY + maxY) / 2],
        size: Math.max(maxX - minX, maxY - minY),
      },
    };
  }

  reset(): void {
    this.points = [];
    this.strokeId = -1;
    this.penWasDown = false;
  }
}
