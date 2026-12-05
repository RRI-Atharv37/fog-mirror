import type { Vec2 } from "../media/mirrorSpace";
import { pushSegment, StampKind, type StampQueue } from "../sim/stamps";
import type { RecordedGesture } from "./recorder";
import type { ReactionName } from "./templates";

const HEART_OUTLINE_POINTS = 48;
const HEART_SCALE = 1.25;
const HEART_DRAW_S = 0.6;
const HEART_PEN_RADIUS = 0.012;
const HEART_PEN_STRENGTH_PER_S = 3.0;
const HEART_PULSE_STARTS_S = [0.8, 1.2];
const HEART_PULSE_S = 0.15;
const HEART_PULSE_POINTS = 8;
const HEART_PULSE_SIGMA = 0.03;
const HEART_PULSE_RATE_PER_S = 1.2;

const SMILEY_OFFSET_SIZES = 1.0;
const SMILEY_RADIUS_PER_SIZE = 0.5;
const SMILEY_BREATH_S = 0.6;
const SMILEY_FACE_END_S = 1.2;
const SMILEY_BREATH_SIGMA_PER_R = 0.5;
const SMILEY_BREATH_RATE_PER_S = 2.5;
const SMILEY_EYE_RADIUS_PER_R = 0.15;
const SMILEY_EYE_X_PER_R = 0.35;
const SMILEY_EYE_Y_PER_R = -0.25;
const SMILEY_SMILE_RADIUS_PER_R = 0.55;
const SMILEY_SMILE_FROM_DEG = 200;
const SMILEY_SMILE_TO_DEG = 340;
const SMILEY_SMILE_POINTS = 24;
const SMILEY_PEN_STRENGTH = 0.95;

const WATER_BEADS = 12;
const WATER_AREA_PER_RADIUS = 0.8;
const WATER_RADIUS = 0.008;
const WATER_STRENGTH = 0.9;

const REACTION_END_S: Record<ReactionName, number> = {
  heart: Math.max(...HEART_PULSE_STARTS_S) + HEART_PULSE_S,
  hi: SMILEY_FACE_END_S,
  circle: 0,
};

interface Playing {
  name: ReactionName;
  bbox: RecordedGesture["bbox"];
  startedAt: number;
  lastT: number;
  /** Fixed at start so a dwelling hand does not move the heart. */
  outline: Vec2[];
  beads: Vec2[];
}

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}

// Outline of the usual parametric heart, y down, scaled so its longer side is
// `size` screen heights, centred on `centre`. x is divided by aspect to get
// back into mirror space.
function heartOutline(centre: Vec2, size: number, aspect: number): Vec2[] {
  const raw: Vec2[] = [];
  for (let k = 0; k <= HEART_OUTLINE_POINTS; k++) {
    // Starts at the bottom tip (t = pi) so the pen draws up one side and down the other.
    const t = Math.PI + (k / HEART_OUTLINE_POINTS) * Math.PI * 2;
    raw.push([
      16 * Math.sin(t) ** 3,
      -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)),
    ]);
  }
  const xs = raw.map((p) => p[0]);
  const ys = raw.map((p) => p[1]);
  const [minX, maxX, minY, maxY] = [
    Math.min(...xs),
    Math.max(...xs),
    Math.min(...ys),
    Math.max(...ys),
  ];
  const scale = size / Math.max(maxX - minX, maxY - minY);
  return raw.map((p) => [
    centre[0] + ((p[0] - (minX + maxX) / 2) * scale) / aspect,
    centre[1] + (p[1] - (minY + maxY) / 2) * scale,
  ]);
}

function pointOnPolyline(points: readonly Vec2[], fraction: number): Vec2 {
  const f = clamp01(fraction) * (points.length - 1);
  const i = Math.min(points.length - 2, Math.floor(f));
  const a = points[i] ?? [0, 0];
  const b = points[i + 1] ?? a;
  const t = f - i;
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/** Draws `from..to` (fractions of the polyline) as connected stamp segments. */
function pushPolylineSpan(
  queue: StampQueue,
  kind: StampKind,
  points: readonly Vec2[],
  from: number,
  to: number,
  radius: number,
  strength: number,
  aspect: number,
): void {
  if (to <= from) return;
  const steps = Math.max(1, Math.ceil((to - from) * (points.length - 1)));
  let prev = pointOnPolyline(points, from);
  for (let s = 1; s <= steps; s++) {
    const next = pointOnPolyline(points, from + ((to - from) * s) / steps);
    pushSegment(queue, kind, prev, next, radius, strength, aspect);
    prev = next;
  }
}

function randomInDisc(centre: Vec2, radius: number, aspect: number): Vec2 {
  const r = radius * Math.sqrt(Math.random());
  const a = Math.random() * Math.PI * 2;
  return [centre[0] + (r * Math.cos(a)) / aspect, centre[1] + r * Math.sin(a)];
}

export class ReactionPlayer {
  private playing: Playing | null = null;

  get busy(): boolean {
    return this.playing !== null;
  }

  start(name: ReactionName, bbox: RecordedGesture["bbox"], now: number, aspect: number): void {
    this.playing = {
      name,
      bbox,
      startedAt: now,
      lastT: -Infinity,
      outline: name === "heart" ? heartOutline(bbox.centre, bbox.size * HEART_SCALE, aspect) : [],
      beads:
        name === "circle"
          ? Array.from({ length: WATER_BEADS }, () =>
              randomInDisc(bbox.centre, (bbox.size / 2) * WATER_AREA_PER_RADIUS, aspect),
            )
          : [],
    };
  }

  emit(queue: StampQueue, now: number, aspect: number): void {
    const p = this.playing;
    if (p === null) return;
    const t = (now - p.startedAt) / 1000;
    if (p.name === "heart") this.emitHeart(queue, p, t, aspect);
    else if (p.name === "hi") this.emitSmiley(queue, p, t, aspect);
    else this.emitCircle(queue, p);
    p.lastT = t;
    if (t >= REACTION_END_S[p.name]) this.playing = null;
  }

  private emitHeart(queue: StampQueue, p: Playing, t: number, aspect: number): void {
    pushPolylineSpan(
      queue,
      StampKind.FogPen,
      p.outline,
      clamp01(p.lastT / HEART_DRAW_S),
      clamp01(t / HEART_DRAW_S),
      HEART_PEN_RADIUS,
      HEART_PEN_STRENGTH_PER_S,
      aspect,
    );
    for (const start of HEART_PULSE_STARTS_S) {
      if (t < start || t > start + HEART_PULSE_S) continue;
      for (let k = 0; k < HEART_PULSE_POINTS; k++) {
        queue.push({
          kind: StampKind.Breath,
          p0: pointOnPolyline(p.outline, k / HEART_PULSE_POINTS),
          p1: [1, 0],
          radius: HEART_PULSE_SIGMA,
          strength: HEART_PULSE_RATE_PER_S,
          aux: HEART_PULSE_SIGMA,
        });
      }
    }
  }

  private emitSmiley(queue: StampQueue, p: Playing, t: number, aspect: number): void {
    const size = p.bbox.size;
    const r = size * SMILEY_RADIUS_PER_SIZE;
    const centre: Vec2 = [
      p.bbox.centre[0] + (SMILEY_OFFSET_SIZES * size) / aspect,
      p.bbox.centre[1],
    ];
    if (t <= SMILEY_BREATH_S) {
      queue.push({
        kind: StampKind.Breath,
        p0: centre,
        p1: [1, 0],
        radius: SMILEY_BREATH_SIGMA_PER_R * r,
        strength: SMILEY_BREATH_RATE_PER_S,
        aux: SMILEY_BREATH_SIGMA_PER_R * r,
      });
    }
    if (t < SMILEY_BREATH_S) return;
    const eyeRadius = SMILEY_EYE_RADIUS_PER_R * r;
    if (p.lastT < SMILEY_BREATH_S) {
      for (const side of [-1, 1]) {
        const eye: Vec2 = [
          centre[0] + (side * SMILEY_EYE_X_PER_R * r) / aspect,
          centre[1] + SMILEY_EYE_Y_PER_R * r,
        ];
        pushSegment(queue, StampKind.ClearPen, eye, eye, eyeRadius, SMILEY_PEN_STRENGTH, aspect);
      }
    }
    // The card's 200..340 degrees are measured y-up, so the arc dips below the centre.
    const smile: Vec2[] = [];
    for (let k = 0; k <= SMILEY_SMILE_POINTS; k++) {
      const deg =
        SMILEY_SMILE_FROM_DEG +
        ((SMILEY_SMILE_TO_DEG - SMILEY_SMILE_FROM_DEG) * k) / SMILEY_SMILE_POINTS;
      const a = (deg * Math.PI) / 180;
      smile.push([
        centre[0] + (SMILEY_SMILE_RADIUS_PER_R * r * Math.cos(a)) / aspect,
        centre[1] - SMILEY_SMILE_RADIUS_PER_R * r * Math.sin(a),
      ]);
    }
    const span = SMILEY_FACE_END_S - SMILEY_BREATH_S;
    pushPolylineSpan(
      queue,
      StampKind.ClearPen,
      smile,
      clamp01((p.lastT - SMILEY_BREATH_S) / span),
      clamp01((t - SMILEY_BREATH_S) / span),
      eyeRadius,
      SMILEY_PEN_STRENGTH,
      aspect,
    );
  }

  // One shot: the reaction ends in the same emit call, so no repeat guard is needed.
  private emitCircle(queue: StampQueue, p: Playing): void {
    for (const bead of p.beads) {
      queue.push({
        kind: StampKind.Water,
        p0: bead,
        p1: bead,
        radius: WATER_RADIUS,
        strength: WATER_STRENGTH,
      });
    }
  }
}
