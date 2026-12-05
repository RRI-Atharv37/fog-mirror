import { debugLog } from "../app/debug";
import { pickVideoMime } from "./mediaTypes";

const MAX_CLIP_MS = 60_000;
const VIDEO_BITS_PER_SECOND = 8_000_000;
const TIMESLICE_MS = 1000;

export class ClipRecorder {
  /** Called when the length limit stops the clip; the owner then calls stop(). */
  onLimit: (() => void) | null = null;
  /** Called when the browser ends the recording itself; the owner then calls stop() to get the result. */
  onAutoStop: (() => void) | null = null;
  /** Called once the capture stream is released, after a stop of any kind. */
  onEnded: (() => void) | null = null;
  readonly mime: string | null = pickVideoMime();
  private readonly canvas: HTMLCanvasElement;
  private readonly fps: number;
  private recorder: MediaRecorder | null = null;
  private result: Promise<Blob> | null = null;
  private stream: MediaStream | null = null;
  private startedAt = 0;
  private limitTimer = 0;
  private stopRequested = false;

  constructor(canvas: HTMLCanvasElement, fps = 60) {
    this.canvas = canvas;
    this.fps = fps;
  }

  get supported(): boolean {
    return this.mime !== null;
  }

  get recording(): boolean {
    return this.recorder !== null;
  }

  /** True until the stream is released, which is after stop() returns; the canvas size must not change meanwhile. */
  get capturing(): boolean {
    return this.stream !== null;
  }

  get elapsedMs(): number {
    return this.recorder === null ? 0 : performance.now() - this.startedAt;
  }

  /** Throws when the browser refuses the recorder; nothing is left running in that case. */
  start(): void {
    if (this.mime === null || this.recorder !== null) return;
    const mime = this.mime;
    const stream = this.canvas.captureStream(this.fps);
    try {
      const recorder = new MediaRecorder(stream, {
        mimeType: mime,
        videoBitsPerSecond: VIDEO_BITS_PER_SECOND,
      });
      const chunks: Blob[] = [];
      this.stopRequested = false;
      this.result = new Promise<Blob>((resolve, reject) => {
        recorder.ondataavailable = (event) => {
          if (event.data.size > 0) chunks.push(event.data);
        };
        // The spec fires stop after error, so onstop settles the promise.
        recorder.onerror = (event) => debugLog("clip recorder error", event);
        recorder.onstop = () => {
          window.clearTimeout(this.limitTimer);
          this.releaseStream();
          if (chunks.length === 0) reject(new Error("recording is empty"));
          else resolve(new Blob(chunks, { type: mime }));
          if (!this.stopRequested) this.onAutoStop?.();
          this.onEnded?.();
        };
      });
      recorder.start(TIMESLICE_MS);
      this.recorder = recorder;
    } catch (err) {
      stream.getTracks().forEach((track) => track.stop());
      this.result = null;
      throw err;
    }
    this.stream = stream;
    this.startedAt = performance.now();
    this.limitTimer = window.setTimeout(() => this.onLimit?.(), MAX_CLIP_MS);
  }

  stop(): Promise<Blob> {
    const { recorder, result } = this;
    if (recorder === null || result === null) return Promise.reject(new Error("not recording"));
    this.stopRequested = true;
    window.clearTimeout(this.limitTimer);
    this.recorder = null;
    this.result = null;
    // A recorder that stopped by itself is inactive and has already settled the promise.
    if (recorder.state !== "inactive") recorder.stop();
    return result;
  }

  dispose(): void {
    window.clearTimeout(this.limitTimer);
    this.onEnded = null;
    if (this.recorder !== null) {
      this.recorder.ondataavailable = null;
      this.recorder.onstop = null;
      this.recorder.onerror = null;
      if (this.recorder.state !== "inactive") this.recorder.stop();
      this.recorder = null;
    }
    this.result = null;
    this.releaseStream();
  }

  private releaseStream(): void {
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
  }
}
