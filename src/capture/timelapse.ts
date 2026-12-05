import { debugLog } from "../app/debug";
import { ClipRecorder } from "./clipRecorder";
import { encodeGif } from "./gifExport";

const START_INTERVAL_MS = 250;
const MAX_FRAMES = 240;
const SAMPLE_WIDTH_PX = 640;
const JPEG_QUALITY = 0.8;
const PLAYBACK_FPS = 30;
const GIF_WIDTH_PX = 480;
const GIF_MAX_FRAMES = 120;
const GIF_DELAY_MS = 66;

export class Timelapse {
  private readonly source: HTMLCanvasElement;
  private frames: Blob[] = [];
  private intervalMs = START_INTERVAL_MS;
  private lastSampleAt = Number.NEGATIVE_INFINITY;
  private readonly scratch = new OffscreenCanvas(SAMPLE_WIDTH_PX, 1);
  // convertToBlob calls resolve in any order; chaining keeps frames in time order.
  private tail: Promise<unknown> = Promise.resolve();
  private generation = 0;
  // Frames of the user's face are kept only after they ask for a time-lapse.
  private active = false;

  constructor(source: HTMLCanvasElement) {
    this.source = source;
  }

  get isActive(): boolean {
    return this.active;
  }

  get frameCount(): number {
    return this.frames.length;
  }

  get durationS(): number {
    return this.frames.length / PLAYBACK_FPS;
  }

  /** Call in the same task right after the composite draw; the drawing buffer is not preserved. */
  sample(now: number): void {
    if (!this.active) return;
    if (now - this.lastSampleAt < this.intervalMs || this.source.width === 0) return;
    this.lastSampleAt = now;
    const height = Math.max(
      1,
      Math.round((SAMPLE_WIDTH_PX * this.source.height) / this.source.width),
    );
    if (this.scratch.height !== height) this.scratch.height = height;
    const ctx = this.scratch.getContext("2d");
    if (ctx === null) return;
    ctx.drawImage(this.source, 0, 0, SAMPLE_WIDTH_PX, height);
    const generation = this.generation;
    // A frame that fails to encode is dropped; a rejected tail would stop every later frame too.
    const pending = this.scratch
      .convertToBlob({ type: "image/jpeg", quality: JPEG_QUALITY })
      .catch((err: unknown) => {
        debugLog("time-lapse frame dropped", err);
        return null;
      });
    this.tail = Promise.all([this.tail, pending]).then(([, blob]) => {
      if (blob !== null && generation === this.generation) this.push(blob);
    });
  }

  start(): void {
    this.active = true;
    this.lastSampleAt = Number.NEGATIVE_INFINITY;
  }

  /** Drops every frame and stops sampling until the next start(). */
  reset(): void {
    this.active = false;
    this.generation += 1;
    this.frames = [];
    this.intervalMs = START_INTERVAL_MS;
  }

  async exportVideo(onProgress: (fraction: number) => void, signal: AbortSignal): Promise<Blob> {
    const frames = this.frames.slice();
    const first = frames[0];
    if (first === undefined) throw new Error("no frames");
    const firstBitmap = await createImageBitmap(first);
    const canvas = document.createElement("canvas");
    canvas.width = firstBitmap.width;
    canvas.height = firstBitmap.height;
    const ctx = canvas.getContext("2d");
    if (ctx === null) {
      firstBitmap.close();
      throw new Error("2D canvas unavailable");
    }
    // Drawn before the recorder starts so the clip's first frame is not blank.
    ctx.drawImage(firstBitmap, 0, 0, canvas.width, canvas.height);
    firstBitmap.close();
    const recorder = new ClipRecorder(canvas, PLAYBACK_FPS);
    try {
      recorder.start();
      // MediaRecorder stamps frames by arrival time, so playback speed is set by real-time pacing.
      const frameMs = 1000 / PLAYBACK_FPS;
      const startedAt = performance.now();
      for (const [i, frame] of frames.entries()) {
        signal.throwIfAborted();
        if (i > 0) {
          const bitmap = await createImageBitmap(frame);
          ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
          bitmap.close();
        }
        onProgress((i + 1) / frames.length);
        const wait = startedAt + (i + 1) * frameMs - performance.now();
        await new Promise<void>((resolve) => window.setTimeout(resolve, Math.max(0, wait)));
      }
      signal.throwIfAborted();
      return await recorder.stop();
    } finally {
      recorder.dispose();
    }
  }

  exportGif(onProgress: (fraction: number) => void, signal: AbortSignal): Promise<Blob> {
    const step = this.frames.length > GIF_MAX_FRAMES ? 2 : 1;
    const frames = this.frames.filter((_, i) => i % step === 0);
    return encodeGif(frames, GIF_WIDTH_PX, GIF_DELAY_MS, onProgress, signal);
  }

  dispose(): void {
    this.reset();
  }

  private push(blob: Blob): void {
    this.frames.push(blob);
    if (this.frames.length >= MAX_FRAMES) {
      this.frames = this.frames.filter((_, i) => i % 2 === 0);
      this.intervalMs *= 2;
    }
  }
}
