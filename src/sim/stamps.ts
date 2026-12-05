import { debugLog } from "../app/debug";
import type { Vec2 } from "../media/mirrorSpace";

export const enum StampKind {
  ClearPen = 0,
  Wipe = 1,
  Breath = 2,
  FogPen = 3,
  Water = 4,
}

// Breath: p0 = centre, p1 = major-axis unit vector in aspect-corrected space
// (x in screen heights, so it is not scaled by aspect), radius = sigmaMinor,
// aux = sigmaMajor, strength = rate per second. Other kinds: p0 -> p1 segment.
export interface Stamp {
  kind: StampKind;
  p0: Vec2;
  p1: Vec2;
  radius: number;
  strength: number;
  aux?: number;
}

export interface StampBatch {
  a: Float32Array;
  b: Float32Array;
  count: number;
}

const BATCH_SIZE = 32;
const MAX_STAMPS_PER_FRAME = 256;
// A stamp footprint is a capsule; spacing beyond this leaves visible beads.
const MAX_SEGMENT_RADII = 3;

export class StampQueue {
  private stamps: Stamp[] = [];
  private warnedOverflow = false;

  push(stamp: Stamp): void {
    this.stamps.push(stamp);
    if (this.stamps.length > MAX_STAMPS_PER_FRAME) {
      this.stamps.shift();
      if (!this.warnedOverflow) {
        debugLog("stamp queue overflow: dropping oldest stamps");
        this.warnedOverflow = true;
      }
    }
  }

  get count(): number {
    return this.stamps.length;
  }

  // Mirror space has v pointing down, GL textures have it pointing up.
  packBatches(): StampBatch[] {
    const batches: StampBatch[] = [];
    for (let start = 0; start < this.stamps.length; start += BATCH_SIZE) {
      const slice = this.stamps.slice(start, start + BATCH_SIZE);
      const a = new Float32Array(BATCH_SIZE * 4);
      const b = new Float32Array(BATCH_SIZE * 4);
      slice.forEach((s, i) => {
        a.set(
          [s.p0[0], 1 - s.p0[1], s.p1[0], s.kind === StampKind.Breath ? -s.p1[1] : 1 - s.p1[1]],
          i * 4,
        );
        b.set([s.radius, s.kind, s.strength, s.aux ?? 0], i * 4);
      });
      batches.push({ a, b, count: slice.length });
    }
    this.stamps = [];
    return batches;
  }
}

export function pushSegment(
  queue: StampQueue,
  kind: StampKind,
  a: Vec2,
  b: Vec2,
  radius: number,
  strength: number,
  aspect: number,
): void {
  const length = Math.hypot((b[0] - a[0]) * aspect, b[1] - a[1]);
  const pieces = Math.max(1, Math.ceil(length / (MAX_SEGMENT_RADII * radius)));
  let from = a;
  for (let i = 1; i <= pieces; i++) {
    const t = i / pieces;
    const to: Vec2 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    queue.push({ kind, p0: from, p1: to, radius, strength });
    from = to;
  }
}
