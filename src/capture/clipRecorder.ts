import { pickVideoMime } from "./mediaTypes";

const MAX_CLIP_MS = 60_000;
const VIDEO_BITS_PER_SECOND = 8_000_000;
const TIMESLICE_MS = 1000;

export class ClipRecorder {
  /** Called when the length limit stops the clip; the owner then calls stop(). */
  onLimit: (() => void) | null = null;
  readonly mime: string | null = pickVideoMime();
  private readonly canvas: HTMLCanvasElement;
  private readonly fps: number;
  private recorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private chunks: Blob[] = [];
  private startedAt = 0;
  private limitTimer = 0;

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

  get elapsedMs(): number {
    return this.recorder === null ? 0 : performance.now() - this.startedAt;
  }

  start(): void {
    if (this.mime === null || this.recorder !== null) return;
    const stream = this.canvas.captureStream(this.fps);
    const recorder = new MediaRecorder(stream, {
      mimeType: this.mime,
      videoBitsPerSecond: VIDEO_BITS_PER_SECOND,
    });
    this.chunks = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) this.chunks.push(event.data);
    };
    recorder.start(TIMESLICE_MS);
    this.stream = stream;
    this.recorder = recorder;
    this.startedAt = performance.now();
    this.limitTimer = window.setTimeout(() => this.onLimit?.(), MAX_CLIP_MS);
  }

  stop(): Promise<Blob> {
    const recorder = this.recorder;
    const mime = this.mime;
    if (recorder === null || mime === null) return Promise.reject(new Error("not recording"));
    window.clearTimeout(this.limitTimer);
    return new Promise((resolve) => {
      recorder.onstop = () => {
        this.releaseStream();
        resolve(new Blob(this.chunks, { type: mime }));
        this.chunks = [];
      };
      this.recorder = null;
      recorder.stop();
    });
  }

  dispose(): void {
    window.clearTimeout(this.limitTimer);
    if (this.recorder !== null) {
      this.recorder.ondataavailable = null;
      this.recorder.onstop = null;
      if (this.recorder.state !== "inactive") this.recorder.stop();
      this.recorder = null;
    }
    this.releaseStream();
    this.chunks = [];
  }

  private releaseStream(): void {
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
  }
}
