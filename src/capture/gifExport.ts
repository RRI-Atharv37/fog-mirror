import { applyPalette, GIFEncoder, quantize } from "gifenc";

const GIF_COLORS = 256;

export async function encodeGif(
  frames: Blob[],
  width: number,
  delayMs: number,
  onProgress: (fraction: number) => void,
): Promise<Blob> {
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
    onProgress((i + 1) / frames.length);
    // Encoding is synchronous per frame; yielding keeps the mirror and progress bar alive.
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
  }
  gif.finish();
  return new Blob([gif.bytes()], { type: "image/gif" });
}
