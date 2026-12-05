import { HOLD_MS } from "../input/gestureFsm";
import type { HandSlot } from "../input/handTracker";
import { wipeRadius } from "../input/strokes";
import { videoToMirror, type CoverCrop, type Vec2 } from "../media/mirrorSpace";
import { FACE_LM, type FaceObs } from "../perception/landmarks";
import type { BreathFeatures } from "../audio/features";
import { h } from "./dom";

const IDLE_RING_PX = 1.5;
const PEN_RING_PX = 2.5;
const PEN_DOT_RADIUS_PX = 3;
const WIPE_DASH_PX: [number, number] = [8, 6];
const PRIMARY_RGB = "255 255 255";
const SECONDARY_RGB = "190 215 255";
const DEBUG_DOT_PX = 2.5;
const DEBUG_FACE_POINTS = [
  FACE_LM.NOSE_TIP,
  FACE_LM.UPPER_INNER_LIP,
  FACE_LM.LOWER_INNER_LIP,
  FACE_LM.LEFT_EYE_OUTER,
  FACE_LM.RIGHT_EYE_OUTER,
];
const LOCATION_CROSS_PX = 10;
const METER_MARGIN_PX = 24;
const METER_WIDTH_PX = 18;
const METER_HEIGHT_FRACTION = 0.4;
const METER_ON_LINE = 0.35;
const METER_OFF_LINE = 0.2;
const SPECTRUM_HEIGHT_PX = 48;
const SPECTRUM_BAR_PX = 5;
// Band powers are plotted over this dB range (relative to full scale).
const SPECTRUM_MIN_DB = -60;
const SPECTRUM_MAX_DB = 60;
const BONES: [number, number][] = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  [0, 5],
  [5, 6],
  [6, 7],
  [7, 8],
  [5, 9],
  [9, 10],
  [10, 11],
  [11, 12],
  [9, 13],
  [13, 14],
  [14, 15],
  [15, 16],
  [13, 17],
  [17, 18],
  [18, 19],
  [19, 20],
  [0, 17],
];

export interface OverlayInput {
  slots: readonly HandSlot[];
  /** Per slot id, in screen heights. */
  brushRadii: readonly number[];
  debug: boolean;
  face: FaceObs | null;
  crop: CoverCrop;
  /** Last recognised gesture, shown in debug whether or not it triggered a reaction. */
  gesture: { name: string; score: number; second: number; accepted: boolean } | null;
  breath: {
    on: boolean;
    level: number;
    features: BreathFeatures | null;
    floorDb: number | null;
    mode: string;
    /** Mouth-shape gate, 0..1. */
    shape: number;
    /** Where the fog stamp goes, mirror space. */
    location: Vec2 | null;
    mouthPos: Vec2 | null;
    yaw: number;
  };
}

export class Overlay {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;

  constructor(parent: HTMLElement) {
    this.canvas = parent.appendChild(h("canvas", { class: "overlay-canvas" }));
    const ctx = this.canvas.getContext("2d");
    if (ctx === null) throw new Error("2D canvas is unavailable");
    this.ctx = ctx;
  }

  resize(w: number, h: number): void {
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
  }

  draw(input: OverlayInput): void {
    const { ctx } = this;
    const { width: W, height: H } = this.canvas;
    const now = performance.now();
    ctx.clearRect(0, 0, W, H);
    for (const slot of input.slots) {
      if (!slot.present && !slot.held) continue;
      // Held slots fade over the hold window so a lost hand does not pop out.
      const fade = slot.present ? 1 : Math.max(0, 1 - (now - slot.lastSeen) / HOLD_MS);
      const rgb = slot.role === "primary" ? PRIMARY_RGB : SECONDARY_RGB;
      this.drawCursor(slot, rgb, fade, input.brushRadii[slot.id] ?? 0, W, H);
      if (input.debug && slot.present) this.drawHandDebug(slot, W, H);
    }
    if (input.debug && input.face !== null) this.drawFaceDebug(input.face, input.crop, W, H);
    if (input.debug) this.drawBreathDebug(input.breath, W, H);
    if (input.debug && input.gesture !== null) this.drawGestureDebug(input.gesture, H);
  }

  dispose(): void {
    this.canvas.remove();
  }

  private drawCursor(
    slot: HandSlot,
    rgb: string,
    fade: number,
    brushRadius: number,
    W: number,
    H: number,
  ): void {
    const { ctx } = this;
    const x = slot.predicted[0] * W;
    const y = slot.predicted[1] * H;
    const state = slot.fsm.state;
    ctx.save();
    ctx.setLineDash([]);
    if (state === "wipe") {
      const r = wipeRadius(slot.palmWidth);
      ctx.setLineDash(WIPE_DASH_PX);
      ctx.lineWidth = PEN_RING_PX;
      ctx.strokeStyle = `rgb(${rgb} / ${0.8 * fade})`;
      ctx.beginPath();
      ctx.arc(x, y, r * H, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      const pen = state === "pen";
      ctx.lineWidth = pen ? PEN_RING_PX : IDLE_RING_PX;
      ctx.strokeStyle = `rgb(${rgb} / ${(pen ? 0.9 : 0.45) * fade})`;
      ctx.beginPath();
      ctx.arc(x, y, brushRadius * H, 0, Math.PI * 2);
      ctx.stroke();
      if (pen) {
        ctx.fillStyle = `rgb(${rgb} / ${0.9 * fade})`;
        ctx.beginPath();
        ctx.arc(x, y, PEN_DOT_RADIUS_PX, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  private drawHandDebug(slot: HandSlot, W: number, H: number): void {
    const { ctx } = this;
    const lm = slot.landmarks;
    ctx.save();
    ctx.strokeStyle = "rgb(120 255 160 / 0.8)";
    ctx.fillStyle = "rgb(120 255 160 / 0.9)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (const [a, b] of BONES) {
      ctx.moveTo((lm[a * 3] ?? 0) * W, (lm[a * 3 + 1] ?? 0) * H);
      ctx.lineTo((lm[b * 3] ?? 0) * W, (lm[b * 3 + 1] ?? 0) * H);
    }
    ctx.stroke();
    for (let i = 0; i < lm.length / 3; i++) {
      ctx.beginPath();
      ctx.arc((lm[i * 3] ?? 0) * W, (lm[i * 3 + 1] ?? 0) * H, DEBUG_DOT_PX, 0, Math.PI * 2);
      ctx.fill();
    }
    const f = slot.features;
    if (f !== null) {
      ctx.font = "12px ui-monospace, Consolas, monospace";
      ctx.fillText(
        `${slot.role} ${slot.fsm.state} r=${f.pinchRatio.toFixed(2)} ext=${f.extendedCount} spr=${f.spread.toFixed(2)}`,
        (lm[0] ?? 0) * W + 12,
        (lm[1] ?? 0) * H + 18,
      );
    }
    ctx.restore();
  }

  private drawBreathDebug(breath: OverlayInput["breath"], W: number, H: number): void {
    const { ctx } = this;
    const meterH = H * METER_HEIGHT_FRACTION;
    const x = W - METER_MARGIN_PX - METER_WIDTH_PX;
    const bottom = H * 0.5 + meterH / 2;
    ctx.save();
    if (breath.mouthPos !== null) {
      ctx.fillStyle = "rgb(255 90 90 / 0.9)";
      ctx.beginPath();
      ctx.arc(breath.mouthPos[0] * W, breath.mouthPos[1] * H, DEBUG_DOT_PX + 2, 0, Math.PI * 2);
      ctx.fill();
    }
    if (breath.location !== null) {
      const cx = breath.location[0] * W;
      const cy = breath.location[1] * H;
      ctx.strokeStyle = breath.on ? "rgb(120 255 160 / 0.9)" : "rgb(255 255 255 / 0.6)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx - LOCATION_CROSS_PX, cy);
      ctx.lineTo(cx + LOCATION_CROSS_PX, cy);
      ctx.moveTo(cx, cy - LOCATION_CROSS_PX);
      ctx.lineTo(cx, cy + LOCATION_CROSS_PX);
      ctx.stroke();
    }
    ctx.font = "12px ui-monospace, Consolas, monospace";
    ctx.fillStyle = "rgb(255 255 255 / 0.9)";
    ctx.textAlign = "right";
    ctx.fillText(
      `${breath.mode} v ${breath.shape.toFixed(2)} yaw ${breath.yaw.toFixed(2)}`,
      W - METER_MARGIN_PX,
      H * 0.5 - meterH / 2 - 10,
    );
    ctx.strokeStyle = "rgb(255 255 255 / 0.6)";
    ctx.lineWidth = 1;
    ctx.strokeRect(x, bottom - meterH, METER_WIDTH_PX, meterH);
    ctx.fillStyle = breath.on ? "rgb(120 255 160 / 0.9)" : "rgb(200 200 200 / 0.7)";
    const fill = Math.min(1, Math.max(0, breath.level)) * meterH;
    ctx.fillRect(x, bottom - fill, METER_WIDTH_PX, fill);
    ctx.strokeStyle = "rgb(255 190 90 / 0.9)";
    for (const line of [METER_ON_LINE, METER_OFF_LINE]) {
      const y = bottom - line * meterH;
      ctx.beginPath();
      ctx.moveTo(x - 4, y);
      ctx.lineTo(x + METER_WIDTH_PX + 4, y);
      ctx.stroke();
    }
    const f = breath.features;
    if (f !== null) {
      ctx.font = "12px ui-monospace, Consolas, monospace";
      ctx.fillStyle = "rgb(255 255 255 / 0.9)";
      ctx.textAlign = "right";
      const textX = W - METER_MARGIN_PX;
      const floor = breath.floorDb === null ? "-" : breath.floorDb.toFixed(1);
      ctx.fillText(`rms ${f.rmsDb.toFixed(1)} dB (floor ${floor})`, textX, bottom + 18);
      ctx.fillText(
        `low ${f.lowRatio.toFixed(2)} flat ${f.flatness.toFixed(2)} voice ${f.voicing.toFixed(2)}`,
        textX,
        bottom + 34,
      );
      const base = bottom + 40 + SPECTRUM_HEIGHT_PX;
      ctx.fillStyle = "rgb(120 200 255 / 0.8)";
      const left = textX - f.bands.length * SPECTRUM_BAR_PX;
      f.bands.forEach((db, i) => {
        const t = Math.min(
          1,
          Math.max(0, (db - SPECTRUM_MIN_DB) / (SPECTRUM_MAX_DB - SPECTRUM_MIN_DB)),
        );
        ctx.fillRect(
          left + i * SPECTRUM_BAR_PX,
          base - t * SPECTRUM_HEIGHT_PX,
          SPECTRUM_BAR_PX - 1,
          t * SPECTRUM_HEIGHT_PX,
        );
      });
    }
    ctx.restore();
  }

  private drawGestureDebug(g: NonNullable<OverlayInput["gesture"]>, H: number): void {
    const { ctx } = this;
    ctx.save();
    ctx.font = "12px ui-monospace, Consolas, monospace";
    ctx.fillStyle = g.accepted ? "rgb(120 255 160 / 0.9)" : "rgb(255 255 255 / 0.9)";
    ctx.textAlign = "left";
    ctx.fillText(
      `gesture ${g.name} ${g.score.toFixed(2)} (next ${g.second.toFixed(2)}) ${g.accepted ? "reaction" : "no reaction"}`,
      METER_MARGIN_PX,
      H - METER_MARGIN_PX * 2,
    );
    ctx.restore();
  }

  private drawFaceDebug(face: FaceObs, crop: CoverCrop, W: number, H: number): void {
    const { ctx } = this;
    ctx.save();
    ctx.fillStyle = "rgb(255 190 90 / 0.9)";
    for (const id of DEBUG_FACE_POINTS) {
      const [u, v] = videoToMirror(
        face.landmarks[id * 3] ?? 0,
        face.landmarks[id * 3 + 1] ?? 0,
        crop,
      );
      ctx.beginPath();
      ctx.arc(u * W, v * H, DEBUG_DOT_PX + 1, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}
