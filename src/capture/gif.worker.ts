/// <reference lib="webworker" />
import { applyPalette, GIFEncoder, quantize } from "gifenc";

export interface GifJob {
  frames: Blob[];
  width: number;
  delayMs: number;
}
export type GifFromWorker =
  | { type: "progress"; fraction: number }
  | { type: "done"; bytes: Uint8Array<ArrayBuffer> }
  | { type: "failed"; message: string };

const GIF_COLORS = 256;

const scope = self as unknown as DedicatedWorkerGlobalScope;

function post(message: GifFromWorker, transfer: Transferable[] = []): void {
  scope.postMessage(message, transfer);
}

async function encode({ frames, width, delayMs }: GifJob): Promise<void> {
  const gif = GIFEncoder();
  let canvas: OffscreenCanvas | null = null;
  let height = 0;
  for (const [i, frame] of frames.entries()) {
    const bitmap = await createImageBitmap(frame);
    if (canvas === null) {
      height = Math.max(1, Math.round((width * bitmap.height) / bitmap.width));
      canvas = new OffscreenCanvas(width, height);
    }
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (ctx === null) throw new Error("2D canvas unavailable");
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    const rgba = ctx.getImageData(0, 0, width, height).data;
    // A palette per frame keeps the fog gradients from banding as the scene changes.
    const palette = quantize(rgba, GIF_COLORS);
    gif.writeFrame(applyPalette(rgba, palette), width, height, {
      palette,
      delay: delayMs,
      repeat: 0,
    });
    post({ type: "progress", fraction: (i + 1) / frames.length });
  }
  gif.finish();
  const bytes = gif.bytes();
  post({ type: "done", bytes }, [bytes.buffer]);
}

scope.onmessage = (event: MessageEvent<GifJob>) => {
  encode(event.data).catch((err: unknown) => {
    post({ type: "failed", message: err instanceof Error ? err.message : String(err) });
  });
};
