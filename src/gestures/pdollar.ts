// $P point-cloud recogniser: Vatavu, Anthony and Wobbrock, "Gestures as Point
// Clouds", ICMI 2012. Pure maths, no DOM, so it can be exercised from Node.

export interface GesturePoint {
  x: number;
  y: number;
  /** Stroke index; distances are only summed inside one stroke. */
  id: number;
}

export interface Template {
  name: string;
  points: GesturePoint[];
}

export interface Recognition {
  name: string;
  score: number;
  /** Best score of any template with a different name. */
  second: number;
}

const CLOUD_SIZE = 32;
// Fewer start points in the greedy match; 0.5 is the paper's speed/accuracy trade.
const GREEDY_EPSILON = 0.5;
const MAX_DISTANCE = 2.0;

function dist(a: GesturePoint, b: GesturePoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function pathLength(points: readonly GesturePoint[]): number {
  let length = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (a && b && a.id === b.id) length += dist(a, b);
  }
  return length;
}

function resample(points: readonly GesturePoint[], n: number): GesturePoint[] {
  const interval = pathLength(points) / (n - 1);
  const pts = points.map((p) => ({ ...p }));
  const first = pts[0];
  if (first === undefined) return [];
  const out: GesturePoint[] = [first];
  let accumulated = 0;
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1];
    const cur = pts[i];
    if (prev === undefined || cur === undefined || prev.id !== cur.id) continue;
    const d = dist(prev, cur);
    if (accumulated + d >= interval) {
      const t = (interval - accumulated) / d;
      const q = { x: prev.x + t * (cur.x - prev.x), y: prev.y + t * (cur.y - prev.y), id: cur.id };
      out.push(q);
      // The new point becomes the start of the next measured piece.
      pts.splice(i, 0, q);
      accumulated = 0;
    } else {
      accumulated += d;
    }
  }
  // Rounding can leave the cloud one or two points short of n.
  const last = pts[pts.length - 1];
  while (out.length < n && last !== undefined) out.push({ ...last });
  return out.slice(0, n);
}

function scaleAndCentre(points: GesturePoint[]): GesturePoint[] {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const size = Math.max(maxX - minX, maxY - minY) || 1;
  const scaled = points.map((p) => ({ x: (p.x - minX) / size, y: (p.y - minY) / size, id: p.id }));
  const cx = scaled.reduce((sum, p) => sum + p.x, 0) / scaled.length;
  const cy = scaled.reduce((sum, p) => sum + p.y, 0) / scaled.length;
  return scaled.map((p) => ({ x: p.x - cx, y: p.y - cy, id: p.id }));
}

function normalize(points: readonly GesturePoint[]): GesturePoint[] {
  return scaleAndCentre(resample(points, CLOUD_SIZE));
}

function cloudDistance(a: GesturePoint[], b: GesturePoint[], start: number): number {
  const n = a.length;
  const matched = new Array<boolean>(n).fill(false);
  let sum = 0;
  let i = start;
  do {
    const from = a[i];
    let bestJ = -1;
    let bestD = Infinity;
    for (let j = 0; j < n; j++) {
      const to = b[j];
      if (matched[j] === true || from === undefined || to === undefined) continue;
      const d = dist(from, to);
      if (d < bestD) {
        bestD = d;
        bestJ = j;
      }
    }
    matched[bestJ] = true;
    // Early points of the walk weigh more, so a bad pairing is not hidden by later ones.
    const weight = 1 - ((i - start + n) % n) / n;
    sum += weight * bestD;
    i = (i + 1) % n;
  } while (i !== start);
  return sum;
}

function greedyCloudMatch(a: GesturePoint[], b: GesturePoint[]): number {
  const n = a.length;
  const step = Math.floor(Math.pow(n, 1 - GREEDY_EPSILON));
  let best = Infinity;
  for (let i = 0; i < n; i += step) {
    best = Math.min(best, cloudDistance(a, b, i), cloudDistance(b, a, i));
  }
  return best;
}

export function makeTemplate(name: string, raw: readonly GesturePoint[]): Template {
  return { name, points: normalize(raw) };
}

function toScore(distance: number): number {
  return Math.max(0, (MAX_DISTANCE - distance) / MAX_DISTANCE);
}

/** Null when the input has no length to compare (a single dot) or there are no templates. */
export function recognize(
  raw: readonly GesturePoint[],
  templates: readonly Template[],
): Recognition | null {
  if (pathLength(raw) <= 0) return null;
  const cloud = normalize(raw);
  const bestByName = new Map<string, number>();
  for (const t of templates) {
    const score = toScore(greedyCloudMatch(cloud, t.points));
    if (score > (bestByName.get(t.name) ?? -1)) bestByName.set(t.name, score);
  }
  const ranked = [...bestByName.entries()].sort((a, b) => b[1] - a[1]);
  const top = ranked[0];
  if (top === undefined) return null;
  return { name: top[0], score: top[1], second: ranked[1]?.[1] ?? 0 };
}
