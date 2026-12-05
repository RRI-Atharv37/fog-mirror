/** Must run in the same task as the composite draw: the drawing buffer is not preserved. */
export function captureStill(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob === null) reject(new Error("canvas.toBlob returned no data"));
      else resolve(blob);
    }, "image/png");
  });
}
