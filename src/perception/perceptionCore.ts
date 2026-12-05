import {
  FaceLandmarker,
  FilesetResolver,
  HandLandmarker,
  type NormalizedLandmark,
} from "@mediapipe/tasks-vision";
import { blockCrossOriginFetch } from "./blockCrossOrigin";
import type { Delegate, FaceObs, HandObs, PerceptionResult } from "./landmarks";

const LUMA_EVERY_N_FRAMES = 30;
const LUMA_W = 16;
const LUMA_H = 9;
const MIN_CONFIDENCE = 0.5;

export interface CoreOptions {
  wasmBase: string;
  handModel: string;
  faceModel: string;
  delegate: Delegate;
  // In a worker the GPU delegate needs an OffscreenCanvas of its own; on the
  // main thread the tasks create their canvas themselves.
  offscreen: boolean;
}

function pack(points: NormalizedLandmark[]): Float32Array {
  const out = new Float32Array(points.length * 3);
  points.forEach((p, i) => out.set([p.x, p.y, p.z], i * 3));
  return out;
}

export class PerceptionCore {
  private lastHandT = -1;
  private lastFaceT = -1;
  private calls = 0;
  private lumaCtx: OffscreenCanvasRenderingContext2D | null = null;

  private constructor(
    private readonly hand: HandLandmarker,
    private readonly face: FaceLandmarker,
  ) {}

  static async create(opts: CoreOptions): Promise<PerceptionCore> {
    // Covers the worker and the main-thread fallback alike: both create their tasks here.
    blockCrossOriginFetch();
    const fileset = await FilesetResolver.forVisionTasks(opts.wasmBase, true);
    // A module worker loads the wasm loader with import(), which runs it once per URL. The
    // loader's global is cleared after the first task starts, so the second task needs a URL
    // the module cache has not seen.
    const faceFileset = {
      ...fileset,
      wasmLoaderPath: `${fileset.wasmLoaderPath}?face`,
    };
    const canvas = (): OffscreenCanvas | undefined =>
      opts.offscreen ? new OffscreenCanvas(1, 1) : undefined;
    const hand = await HandLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: opts.handModel, delegate: opts.delegate },
      runningMode: "VIDEO",
      numHands: 2,
      minHandDetectionConfidence: MIN_CONFIDENCE,
      minHandPresenceConfidence: MIN_CONFIDENCE,
      minTrackingConfidence: MIN_CONFIDENCE,
      canvas: canvas(),
    });
    try {
      const face = await FaceLandmarker.createFromOptions(faceFileset, {
        baseOptions: { modelAssetPath: opts.faceModel, delegate: opts.delegate },
        runningMode: "VIDEO",
        numFaces: 1,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true,
        canvas: canvas(),
      });
      return new PerceptionCore(hand, face);
    } catch (err) {
      hand.close();
      throw err;
    }
  }

  detect(image: ImageBitmap | HTMLVideoElement, t: number, runFace: boolean): PerceptionResult {
    // Each task rejects a timestamp that does not increase.
    const handT = Math.max(t, this.lastHandT + 1);
    this.lastHandT = handT;
    const h0 = performance.now();
    const handResult = this.hand.detectForVideo(image, handT);
    const handMs = performance.now() - h0;

    const hands: HandObs[] = handResult.landmarks.map((points, i) => {
      const top = handResult.handedness[i]?.[0];
      return {
        landmarks: pack(points),
        handedness: top?.categoryName === "Left" ? "Left" : "Right",
        score: top?.score ?? 0,
      };
    });

    let face: FaceObs | null = null;
    let faceMs = 0;
    if (runFace) {
      const faceT = Math.max(t, this.lastFaceT + 1);
      this.lastFaceT = faceT;
      const f0 = performance.now();
      const faceResult = this.face.detectForVideo(image, faceT);
      faceMs = performance.now() - f0;
      const points = faceResult.faceLandmarks[0];
      if (points !== undefined) {
        const blendshapes: Record<string, number> = {};
        for (const c of faceResult.faceBlendshapes[0]?.categories ?? []) {
          blendshapes[c.categoryName] = c.score;
        }
        const data = faceResult.facialTransformationMatrixes[0]?.data;
        face = {
          landmarks: pack(points),
          blendshapes,
          matrix: data === undefined ? null : Float32Array.from(data),
        };
      }
    }

    this.calls += 1;
    const luma = this.calls % LUMA_EVERY_N_FRAMES === 0 ? this.measureLuma(image) : null;
    return { t, hands, face, handMs, faceMs, luma };
  }

  private measureLuma(image: ImageBitmap | HTMLVideoElement): number {
    this.lumaCtx ??= new OffscreenCanvas(LUMA_W, LUMA_H).getContext("2d", {
      willReadFrequently: true,
    });
    const ctx = this.lumaCtx;
    if (ctx === null) return 0;
    ctx.drawImage(image, 0, 0, LUMA_W, LUMA_H);
    const px = ctx.getImageData(0, 0, LUMA_W, LUMA_H).data;
    let sum = 0;
    for (let i = 0; i < px.length; i += 4) {
      sum += 0.2126 * (px[i] ?? 0) + 0.7152 * (px[i + 1] ?? 0) + 0.0722 * (px[i + 2] ?? 0);
    }
    return sum / (LUMA_W * LUMA_H * 255);
  }

  close(): void {
    this.hand.close();
    this.face.close();
  }
}
