import { mirrorDist, videoToMirror, type CoverCrop, type Vec2 } from "../media/mirrorSpace";
import { OneEuro2 } from "../perception/oneEuro";
import { HAND_POINTS, type FaceObs, type PerceptionResult } from "../perception/landmarks";
import {
  GestureFsm,
  HOLD_MS,
  measureHand,
  type HandFeatures,
  type HandMeasure,
} from "./gestureFsm";

const MATCH_MAX_DIST = 0.25;
const MIN_CUTOFF_HZ = 1.2;
const BETA = 6.0;
const D_CUTOFF_HZ = 1.0;
const PREDICT_MAX_S = 0.06;
const PREDICT_GAIN = 0.6;
// Longer than HOLD_MS: perception results arrive up to ~180 ms apart on CPU backends.
const STALE_MS = 500;

export interface HandSlot {
  id: 0 | 1;
  role: "primary" | "secondary";
  fsm: GestureFsm;
  present: boolean;
  /** Absent for less than HOLD_MS: state is kept, nothing should be stamped. */
  held: boolean;
  pinch: Vec2;
  palm: Vec2;
  /** Pinch point for idle and pen, palm centre for wipe. */
  predicted: Vec2;
  velocity: Vec2;
  handScale: number;
  palmWidth: number;
  /** performance.now() of the last frame that saw this hand. */
  lastSeen: number;
  tCapture: number;
  features: HandFeatures | null;
  /** 21 points of (u, v, z), u and v in mirror space. */
  landmarks: Float32Array;
}

interface SlotFilters {
  pinch: OneEuro2;
  palm: OneEuro2;
  wrist: Vec2;
  since: number;
}

interface Observation {
  mirror: Float32Array;
  measure: HandMeasure;
  wrist: Vec2;
}

function createSlot(id: 0 | 1): HandSlot {
  return {
    id,
    role: "primary",
    fsm: new GestureFsm(),
    present: false,
    held: false,
    pinch: [0, 0],
    palm: [0, 0],
    predicted: [0, 0],
    velocity: [0, 0],
    handScale: 0,
    palmWidth: 0,
    lastSeen: 0,
    tCapture: 0,
    features: null,
    landmarks: new Float32Array(HAND_POINTS * 3),
  };
}

function createFilters(): SlotFilters {
  return {
    pinch: new OneEuro2(MIN_CUTOFF_HZ, BETA, D_CUTOFF_HZ),
    palm: new OneEuro2(MIN_CUTOFF_HZ, BETA, D_CUTOFF_HZ),
    wrist: [0, 0],
    since: 0,
  };
}

export class HandTracker {
  private readonly all: HandSlot[] = [createSlot(0), createSlot(1)];
  private readonly filters: SlotFilters[] = [createFilters(), createFilters()];
  private face: FaceObs | null = null;

  get slots(): readonly HandSlot[] {
    return this.all;
  }

  get lastFace(): FaceObs | null {
    return this.face;
  }

  update(r: PerceptionResult, crop: CoverCrop): void {
    this.face = r.face;
    const observations = r.hands.map((hand): Observation => {
      const mirror = new Float32Array(HAND_POINTS * 3);
      for (let i = 0; i < HAND_POINTS; i++) {
        const [u, v] = videoToMirror(
          hand.landmarks[i * 3] ?? 0,
          hand.landmarks[i * 3 + 1] ?? 0,
          crop,
        );
        // z is on the scale of video x; u divides x by (1 - 2*cropX), so z gets the same factor.
        mirror.set([u, v, (hand.landmarks[i * 3 + 2] ?? 0) / (1 - 2 * crop.cropX)], i * 3);
      }
      return {
        mirror,
        measure: measureHand(mirror, crop.aspect),
        wrist: [mirror[0] ?? 0, mirror[1] ?? 0],
      };
    });

    const { slotOfObs, takeover } = this.assign(observations, crop.aspect);
    const tS = r.t / 1000;
    this.all.forEach((slot, j) => {
      const filters = this.filters[j];
      if (filters === undefined) return;
      const obs = observations[slotOfObs.indexOf(j)];
      if (obs !== undefined) {
        const isNewHand = !slot.present && !slot.held;
        if (isNewHand || takeover.has(j)) {
          slot.fsm.reset();
          filters.pinch.reset();
          filters.palm.reset();
          // A taken-over slot keeps its age so a lone fast hand stays primary.
          if (isNewHand) filters.since = r.t;
        }
        filters.wrist = obs.wrist;
        slot.present = true;
        slot.held = false;
        slot.lastSeen = r.t;
        slot.tCapture = r.t;
        slot.landmarks = obs.mirror;
        slot.handScale = obs.measure.handScale;
        slot.palmWidth = obs.measure.palmWidth;
        slot.features = obs.measure;
        slot.pinch = filters.pinch.filter(obs.measure.pinchPoint, tS);
        slot.palm = filters.palm.filter(obs.measure.palmCentre, tS);
        slot.fsm.update(obs.measure, r.t);
        const wipe = slot.fsm.state === "wipe";
        slot.predicted = wipe ? slot.palm : slot.pinch;
        slot.velocity = wipe ? filters.palm.velocity() : filters.pinch.velocity();
      } else if (slot.present || slot.held) {
        this.expire(slot, filters, r.t);
      }
    });
    this.assignRoles();
  }

  predict(now: number): void {
    this.all.forEach((slot, j) => {
      if (!slot.present && !slot.held) return;
      const filters = this.filters[j];
      if (filters !== undefined && now - slot.lastSeen > STALE_MS) {
        this.expire(slot, filters, now);
        return;
      }
      const dt = Math.min(Math.max(now - slot.tCapture, 0) / 1000, PREDICT_MAX_S) * PREDICT_GAIN;
      const base = slot.fsm.state === "wipe" ? slot.palm : slot.pinch;
      slot.predicted = [base[0] + slot.velocity[0] * dt, base[1] + slot.velocity[1] * dt];
    });
  }

  private expire(slot: HandSlot, filters: SlotFilters, t: number): void {
    slot.fsm.update(null, t);
    slot.present = false;
    slot.features = null;
    slot.held = t - slot.lastSeen <= HOLD_MS;
    if (!slot.held) {
      slot.fsm.reset();
      filters.pinch.reset();
      filters.palm.reset();
      slot.velocity = [0, 0];
    }
  }

  // Returns, per observation, the slot index it was given, and the held slots handed to a
  // hand that moved too far to match.
  private assign(
    observations: Observation[],
    aspect: number,
  ): { slotOfObs: number[]; takeover: Set<number> } {
    const slotOfObs = observations.map(() => -1);
    const taken = new Set<number>();
    const takeover = new Set<number>();
    const pairs: { obs: number; slot: number; d: number }[] = [];
    observations.forEach((obs, i) => {
      this.all.forEach((slot, j) => {
        const filters = this.filters[j];
        if (filters === undefined || !(slot.present || slot.held)) return;
        const d = mirrorDist(obs.wrist, filters.wrist, aspect);
        if (d <= MATCH_MAX_DIST) pairs.push({ obs: i, slot: j, d });
      });
    });
    pairs.sort((a, b) => a.d - b.d);
    for (const { obs, slot } of pairs) {
      if (slotOfObs[obs] !== -1 || taken.has(slot)) continue;
      slotOfObs[obs] = slot;
      taken.add(slot);
    }
    observations.forEach((_, i) => {
      if (slotOfObs[i] !== -1) return;
      // A lone hand that jumped past the match radius takes back its own held slot.
      const occupied = this.all.flatMap((s, j) => (s.present || s.held ? [j] : []));
      const only = occupied.length === 1 ? (occupied[0] ?? -1) : -1;
      if (only !== -1 && !taken.has(only) && !this.all[only]?.present) {
        slotOfObs[i] = only;
        taken.add(only);
        takeover.add(only);
        return;
      }
      const free = this.all.findIndex((s, j) => !taken.has(j) && !s.present && !s.held);
      if (free === -1) return;
      slotOfObs[i] = free;
      taken.add(free);
    });
    return { slotOfObs, takeover };
  }

  private assignRoles(): void {
    let primary = -1;
    this.all.forEach((slot, j) => {
      if (!slot.present && !slot.held) return;
      const since = this.filters[j]?.since ?? 0;
      if (primary === -1 || since < (this.filters[primary]?.since ?? 0)) primary = j;
    });
    this.all.forEach((slot, j) => {
      slot.role = j === primary || primary === -1 ? "primary" : "secondary";
    });
  }
}
