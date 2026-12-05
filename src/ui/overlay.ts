import { HOLD_MS } from "../input/gestureFsm";
import type { HandSlot } from "../input/handTracker";
import { videoToMirror, type CoverCrop } from "../media/mirrorSpace";
import { FACE_LM, type FaceObs } from "../perception/landmarks";
import { h } from "./dom";

const WIPE_RADIUS_PER_PALM = 0.75;
const WIPE_RADIUS_BASE = 0.02;
const WIPE_RADIUS_MIN = 0.05;
const WIPE_RADIUS_MAX = 0.16;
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
  brushRadius: number;
  debug: boolean;
  face: FaceObs | null;
  crop: CoverCrop;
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
      this.drawCursor(slot, rgb, fade, input.brushRadius, W, H);
      if (input.debug && slot.present) this.drawHandDebug(slot, W, H);
    }
    if (input.debug && input.face !== null) this.drawFaceDebug(input.face, input.crop, W, H);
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
      const r = Math.min(
        Math.max(WIPE_RADIUS_PER_PALM * slot.palmWidth + WIPE_RADIUS_BASE, WIPE_RADIUS_MIN),
        WIPE_RADIUS_MAX,
      );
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
