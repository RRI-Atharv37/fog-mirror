export type Vec2 = [number, number];

// Fractions of the video trimmed from each side so it covers the canvas
// without stretching; aspect is canvas width over height.
export interface CoverCrop {
  cropX: number;
  cropY: number;
  aspect: number;
}

export function computeCrop(
  videoW: number,
  videoH: number,
  canvasW: number,
  canvasH: number,
): CoverCrop {
  const scale = Math.max(canvasW / videoW, canvasH / videoH);
  return {
    cropX: (1 - canvasW / (videoW * scale)) / 2,
    cropY: (1 - canvasH / (videoH * scale)) / 2,
    aspect: canvasW / canvasH,
  };
}

// x and y are normalised video coordinates (row 0 at the top). The result is
// in mirror space: u runs left to right as the user sees it, v top to bottom.
export function videoToMirror(x: number, y: number, crop: CoverCrop): Vec2 {
  return [1 - (x - crop.cropX) / (1 - 2 * crop.cropX), (y - crop.cropY) / (1 - 2 * crop.cropY)];
}

// Distance in screen heights, so a circle of radius r stays round on any aspect.
export function mirrorDist(a: Vec2, b: Vec2, aspect: number): number {
  return Math.hypot((a[0] - b[0]) * aspect, a[1] - b[1]);
}
