import type { Vec2 } from "../media/mirrorSpace";
import { pushSegment, StampKind, type StampQueue } from "../sim/stamps";

const MIN_MOVE_SCREEN_HEIGHTS = 0.002;
const CLEAR_STRENGTH = 0.95;
const WIPE_RADIUS = 0.09;
const WIPE_STRENGTH = 0.9;
const FOG_PEN_STRENGTH_PER_S = 3.0;
const BREATH_SIGMA = 0.06;
const BREATH_RATE_PER_S = 1.8;

const NON_MIRROR_TARGETS =
  "button, input, select, textarea, a, [role=dialog], .toolbar, .settings-panel, .screen";
// Dialogs and full-screen steps drawn over a running mirror.
const OVERLAY_SELECTOR = ".overlay, .screen";

type Tool = StampKind.ClearPen | StampKind.Wipe | StampKind.FogPen;

export class PointerInput {
  private readonly el: HTMLElement;
  private readonly getBrush: () => number;
  private position: Vec2 | null = null;
  private lastEmitted: Vec2 | null = null;
  private tool: Tool | null = null;
  private pointerId = -1;
  private breathing = false;

  constructor(el: HTMLElement, getBrush: () => number) {
    this.el = el;
    this.getBrush = getBrush;
    el.addEventListener("pointerdown", this.onPointerDown);
    el.addEventListener("pointermove", this.onPointerMove);
    el.addEventListener("pointerup", this.onPointerEnd);
    el.addEventListener("pointercancel", this.onPointerEnd);
    el.addEventListener("pointerleave", this.onPointerLeave);
    el.addEventListener("contextmenu", this.onContextMenu);
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onBlur);
  }

  get breathHeld(): boolean {
    return this.breathing && this.position !== null;
  }

  get cursor(): Vec2 | null {
    return this.position;
  }

  /** Where the mouse is writing with the clearing pen, or null. */
  get penPoint(): Vec2 | null {
    return this.tool === StampKind.ClearPen ? this.position : null;
  }

  emit(queue: StampQueue, aspect: number): void {
    if (this.position === null) return;
    if (this.breathing) {
      queue.push({
        kind: StampKind.Breath,
        p0: this.position,
        p1: [1, 0],
        radius: BREATH_SIGMA,
        strength: BREATH_RATE_PER_S,
        aux: BREATH_SIGMA,
      });
    }
    if (this.tool === null) return;
    const from = this.lastEmitted ?? this.position;
    const moved = Math.hypot((this.position[0] - from[0]) * aspect, this.position[1] - from[1]);
    const isFirst = this.lastEmitted === null;
    // Fog writes at a rate, so a held pen must keep stamping while still.
    if (!isFirst && moved < MIN_MOVE_SCREEN_HEIGHTS && this.tool !== StampKind.FogPen) return;
    const brush = this.getBrush();
    if (this.tool === StampKind.Wipe) {
      pushSegment(queue, this.tool, from, this.position, WIPE_RADIUS, WIPE_STRENGTH, aspect);
    } else {
      const strength = this.tool === StampKind.FogPen ? FOG_PEN_STRENGTH_PER_S : CLEAR_STRENGTH;
      pushSegment(queue, this.tool, from, this.position, brush, strength, aspect);
    }
    if (moved >= MIN_MOVE_SCREEN_HEIGHTS || isFirst) this.lastEmitted = this.position;
  }

  dispose(): void {
    const el = this.el;
    el.removeEventListener("pointerdown", this.onPointerDown);
    el.removeEventListener("pointermove", this.onPointerMove);
    el.removeEventListener("pointerup", this.onPointerEnd);
    el.removeEventListener("pointercancel", this.onPointerEnd);
    el.removeEventListener("pointerleave", this.onPointerLeave);
    el.removeEventListener("contextmenu", this.onContextMenu);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onBlur);
  }

  private toMirror(event: PointerEvent): Vec2 {
    const rect = this.el.getBoundingClientRect();
    return [(event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height];
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    // A second finger must not take over a stroke in progress.
    if (this.tool !== null) return;
    this.position = this.toMirror(event);
    let tool: Tool | null = null;
    if (event.button === 0) tool = event.shiftKey ? StampKind.FogPen : StampKind.ClearPen;
    else if (event.button === 2) tool = StampKind.Wipe;
    if (tool === null) return;
    this.tool = tool;
    this.pointerId = event.pointerId;
    this.lastEmitted = null;
    this.el.setPointerCapture(event.pointerId);
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (this.tool !== null && event.pointerId !== this.pointerId) return;
    this.position = this.toMirror(event);
  };

  private readonly onPointerEnd = (event: PointerEvent): void => {
    if (event.pointerId !== this.pointerId) return;
    this.tool = null;
    this.lastEmitted = null;
    this.pointerId = -1;
  };

  private readonly onPointerLeave = (): void => {
    // Captured pointers keep sending moves, so only forget the cursor when idle.
    if (this.tool === null) this.position = null;
  };

  private readonly onContextMenu = (event: Event): void => {
    event.preventDefault();
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.code !== "Space" || event.repeat) return;
    // Space belongs to a focused control or a dialog first (it activates buttons and scrolls
    // the legal pages); only the page or the mirror itself may turn it into breath.
    const target = event.target;
    if (target instanceof Element && target.closest(NON_MIRROR_TARGETS) !== null) return;
    if (document.querySelector(OVERLAY_SELECTOR) !== null) return;
    event.preventDefault();
    this.breathing = true;
  };

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    if (event.code === "Space") this.breathing = false;
  };

  private readonly onBlur = (): void => {
    this.breathing = false;
  };
}
