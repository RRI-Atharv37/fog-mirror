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
const HEART_PULSE_RATE_PER_S = 4.0;
// The pen draws the outline once, but evaporation and diffusion erase one pass within about a
// second, so the whole outline is laid down again every frame until this time.
const HEART_HOLD_END_S = 2.4;
const HEART_HOLD_STRENGTH_PER_S = 1.5;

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
// Without droplet shading a water stamp is nearly invisible, so the beads are also drawn as
// small clear dots, kept for a while because the fog diffuses back into a single dot.
const BEAD_DOT_RADIUS = 0.012;
const BEAD_DOT_STRENGTH = 0.95;
const BEAD_DOT_HOLD_S = 2.0;

/** What the current scene and quality tier can show. */
export interface ReactionLook {
  /** Steam scene: fog on fog cannot show, so the heart is cleared out of it instead. */
  shower: boolean;
  droplets: boolean;
}

interface Playing {
  name: ReactionName;
  look: ReactionLook;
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

  /** Drops a running reaction, so switching reactions off never leaves one to resume late. */
  cancel(): void {
    this.playing = null;
  }

  start(
    name: ReactionName,
    bbox: RecordedGesture["bbox"],
    now: number,
    aspect: number,
    look: ReactionLook,
  ): void {
    this.playing = {
      name,
      look,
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
    else this.emitCircle(queue, p, t);
    p.lastT = t;
    if (t >= reactionEndS(p)) this.playing = null;
  }

  private emitHeart(queue: StampQueue, p: Playing, t: number, aspect: number): void {
    const kind = p.look.shower ? StampKind.ClearPen : StampKind.FogPen;
    const drawing = p.lastT < HEART_DRAW_S;
    if (drawing) {
      pushPolylineSpan(
        queue,
        kind,
        p.outline,
        clamp01(p.lastT / HEART_DRAW_S),
        clamp01(t / HEART_DRAW_S),
        HEART_PEN_RADIUS,
        p.look.shower ? SMILEY_PEN_STRENGTH : HEART_PEN_STRENGTH_PER_S,
        aspect,
      );
    }
    if (t >= HEART_DRAW_S && t < HEART_HOLD_END_S) {
      pushPolylineSpan(
        queue,
        kind,
        p.outline,
        0,
        1,
        HEART_PEN_RADIUS,
        p.look.shower ? SMILEY_PEN_STRENGTH : HEART_HOLD_STRENGTH_PER_S,
        aspect,
      );
    }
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

  private emitCircle(queue: StampQueue, p: Playing, t: number): void {
    // Water adds up, so it is deposited once.
    if (p.lastT === -Infinity) {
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
    if (p.look.droplets || t >= BEAD_DOT_HOLD_S) return;
    for (const bead of p.beads) {
      pushSegment(queue, StampKind.ClearPen, bead, bead, BEAD_DOT_RADIUS, BEAD_DOT_STRENGTH, 1);
    }
  }
}

function reactionEndS(p: Playing): number {
  if (p.name === "heart") return Math.max(...HEART_PULSE_STARTS_S, HEART_HOLD_END_S);
  if (p.name === "hi") return SMILEY_FACE_END_S;
  return p.look.droplets ? 0 : BEAD_DOT_HOLD_S;
}
