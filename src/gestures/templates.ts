import { makeTemplate, type GesturePoint, type Recognition, type Template } from "./pdollar";

export const REACTION_NAMES = ["heart", "hi", "circle"] as const;
export type ReactionName = (typeof REACTION_NAMES)[number];

const ACCEPT_MIN_SCORE = 0.8;
const ACCEPT_MIN_MARGIN = 0.08;
const CIRCLE_POINTS = 64;
const HEART_POINTS = 64;
const ARC_POINTS = 16;
const LINE_POINTS = 16;
// Each heart and "hi" template is also stored tilted by these angles. Circles are skipped: their
// four start angles already cover a rotated circle.
const TILTS_DEG = [0, 8, -8, 16, -16];

type Xy = [number, number];

/** Points along a polyline, `perSegment` per leg, all in stroke `id`. */
function polyline(id: number, corners: Xy[], perSegment = LINE_POINTS): GesturePoint[] {
  const out: GesturePoint[] = [];
  for (let i = 1; i < corners.length; i++) {
    const a = corners[i - 1];
    const b = corners[i];
    if (a === undefined || b === undefined) continue;
    for (let k = i === 1 ? 0 : 1; k <= perSegment; k++) {
      const t = k / perSegment;
      out.push({ x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t, id });
    }
  }
  return out;
}

function arc(
  id: number,
  centre: Xy,
  radii: Xy,
  fromRad: number,
  toRad: number,
  count: number,
): GesturePoint[] {
  const out: GesturePoint[] = [];
  for (let k = 0; k <= count; k++) {
    const a = fromRad + ((toRad - fromRad) * k) / count;
    out.push({
      x: centre[0] + radii[0] * Math.cos(a),
      y: centre[1] + radii[1] * Math.sin(a),
      id,
    });
  }
  return out;
}

function circleTemplates(): Template[] {
  const top = -Math.PI / 2;
  const make = (name: string, from: number, sign: number): Template =>
    makeTemplate(name, arc(0, [0, 0], [1, 1], from, from + sign * Math.PI * 2, CIRCLE_POINTS));
  return [
    make("circle", top, 1),
    make("circle", top, -1),
    make("circle", Math.PI / 2, 1),
    make("circle", Math.PI / 2, -1),
    make("circle", Math.PI, 1),
    make("circle", 0, -1),
  ];
}

// y points down: the minus sign turns the usual y-up heart curve over.
function heartAt(t: number, id: number): GesturePoint {
  return {
    x: 16 * Math.sin(t) ** 3,
    y: -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)),
    id,
  };
}

function heartRun(from: number, to: number, id: number, count: number): GesturePoint[] {
  const out: GesturePoint[] = [];
  for (let k = 0; k <= count; k++) out.push(heartAt(from + ((to - from) * k) / count, id));
  return out;
}

// $P is rotation-sensitive by design, and a tracked hand tilts a drawn shape by several degrees.
function rotatedAboutCentroid(points: GesturePoint[], deg: number): GesturePoint[] {
  const cx = points.reduce((sum, p) => sum + p.x, 0) / points.length;
  const cy = points.reduce((sum, p) => sum + p.y, 0) / points.length;
  const cos = Math.cos((deg * Math.PI) / 180);
  const sin = Math.sin((deg * Math.PI) / 180);
  return points.map((p) => ({
    x: cx + (p.x - cx) * cos - (p.y - cy) * sin,
    y: cy + (p.x - cx) * sin + (p.y - cy) * cos,
    id: p.id,
  }));
}

function tiltedTemplates(name: string, shape: GesturePoint[]): Template[] {
  return TILTS_DEG.map((deg) =>
    makeTemplate(name, deg === 0 ? shape : rotatedAboutCentroid(shape, deg)),
  );
}

function heartTemplates(): Template[] {
  const full = Math.PI * 2;
  const shapes: GesturePoint[][] = [];
  // Hearts start at the cleft (t = 0) or the bottom tip (t = pi) and go either way.
  for (const start of [0, Math.PI]) {
    for (const sign of [1, -1]) {
      shapes.push(heartRun(start, start + sign * full, 0, HEART_POINTS));
    }
  }
  // Two arcs, one per side, as people draw it with two strokes.
  shapes.push([
    ...heartRun(0, Math.PI, 0, HEART_POINTS / 2),
    ...heartRun(full, Math.PI, 1, HEART_POINTS / 2),
  ]);
  shapes.push([
    ...heartRun(Math.PI, 0, 0, HEART_POINTS / 2),
    ...heartRun(Math.PI, full, 1, HEART_POINTS / 2),
  ]);
  return shapes.flatMap((shape) => tiltedTemplates("heart", shape));
}

// Letter h: stem 0..1 tall at x = 0; shoulder arches from the stem's middle.
function letterH(firstId: number, retraceStem: boolean): GesturePoint[] {
  const shoulder = arc(
    firstId + (retraceStem ? 0 : 1),
    [0.22, 0.62],
    [0.22, 0.22],
    Math.PI,
    2 * Math.PI,
    ARC_POINTS,
  );
  const leg = polyline(
    firstId + (retraceStem ? 0 : 1),
    [
      [0.44, 0.62],
      [0.44, 1],
    ],
    6,
  );
  if (retraceStem) {
    // One stroke: down the stem, back up to the shoulder, over and down the leg.
    return [
      ...polyline(
        firstId,
        [
          [0, 0],
          [0, 1],
          [0, 0.62],
        ],
        10,
      ),
      ...shoulder,
      ...leg,
    ];
  }
  return [
    ...polyline(
      firstId,
      [
        [0, 0],
        [0, 1],
      ],
      10,
    ),
    ...shoulder,
    ...leg,
  ];
}

function hiTemplates(): Template[] {
  const i = (firstId: number): GesturePoint[] => [
    ...polyline(
      firstId,
      [
        [0.8, 0.45],
        [0.8, 1],
      ],
      8,
    ),
    ...polyline(
      firstId + 1,
      [
        [0.8, 0.2],
        [0.8, 0.24],
      ],
      2,
    ),
  ];
  return [
    ...tiltedTemplates("hi", [...letterH(0, false), ...i(2)]),
    ...tiltedTemplates("hi", [...letterH(0, true), ...i(1)]),
  ];
}

// Shapes that must win over a reaction when they match better, so ordinary
// writing and doodles do not trigger one.
function distractorTemplates(): Template[] {
  const strokeOf = (name: string, corners: Xy[]): Template =>
    makeTemplate(name, polyline(0, corners));
  return [
    strokeOf("line", [
      [0, 0],
      [1, 0],
    ]),
    strokeOf("line", [
      [0, 0],
      [0, 1],
    ]),
    strokeOf("line", [
      [0, 0],
      [1, 1],
    ]),
    strokeOf("line", [
      [0, 1],
      [1, 0],
    ]),
    strokeOf("zigzag", [
      [0, 0],
      [0.33, 1],
      [0.66, 0],
      [1, 1],
    ]),
    strokeOf("letterL", [
      [0, 0],
      [0, 1],
      [0.6, 1],
    ]),
    makeTemplate("letterH", letterH(0, false)),
    makeTemplate("letterH", letterH(0, true)),
  ];
}

export function buildTemplates(): Template[] {
  return [...circleTemplates(), ...heartTemplates(), ...hiTemplates(), ...distractorTemplates()];
}

/** The reaction to play, or null when the match is weak, ambiguous or a distractor. */
export function acceptedReaction(result: Recognition | null): ReactionName | null {
  if (result === null) return null;
  if (result.score < ACCEPT_MIN_SCORE || result.score - result.second < ACCEPT_MIN_MARGIN) {
    return null;
  }
  return REACTION_NAMES.find((name) => name === result.name) ?? null;
}
