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

type WasmFileset = Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>;

export interface PerceptionAssets {
  fileset: WasmFileset;
  handModel: Uint8Array;
  faceModel: Uint8Array;
}

export interface CoreOptions {
  assets: PerceptionAssets;
  delegate: Delegate;
  // In a worker the GPU delegate needs an OffscreenCanvas of its own and MediaPipe imports
  // the wasm loader itself; on the main thread neither holds.
  inWorker: boolean;
}

let mainLoaderImports = 0;

async function fetchBytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * Downloads everything task creation needs, so a caller can time task creation alone:
 * on a slow link the 26 MB download takes minutes and says nothing about the GPU.
 */
export async function downloadPerceptionAssets(
  wasmBase: string,
  handUrl: string,
  faceUrl: string,
): Promise<PerceptionAssets> {
  const fileset = await FilesetResolver.forVisionTasks(wasmBase, true);
  const [handModel, faceModel] = await Promise.all([
    fetchBytes(handUrl),
    fetchBytes(faceUrl),
    // MediaPipe fetches the wasm itself; reading it once here puts it in the HTTP cache
    // (served immutable), so its own request is not part of the timed phase.
    fetchBytes(fileset.wasmBinaryPath),
  ]);
  return { fileset, handModel, faceModel };
}

// MediaPipe clears globalThis.ModuleFactory once a task starts, and a module URL runs only
// once per realm, so every task needs a loader URL the module cache has not seen (IMP-021).
async function filesetForTask(
  fileset: WasmFileset,
  inWorker: boolean,
  task: "hand" | "face",
): Promise<WasmFileset> {
  if (inWorker) {
    return task === "hand"
      ? fileset
      : { ...fileset, wasmLoaderPath: `${fileset.wasmLoaderPath}?face` };
  }
  // Outside a worker MediaPipe injects the loader as a classic <script>, where this module
  // loader is a SyntaxError. Importing it sets the global; with an empty loader path
  // MediaPipe skips the injection and only checks that global.
  mainLoaderImports += 1;
  await import(/* @vite-ignore */ `${fileset.wasmLoaderPath}?main-${task}-${mainLoaderImports}`);
  return { ...fileset, wasmLoaderPath: "" };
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
    const { fileset } = opts.assets;
    const canvas = (): OffscreenCanvas | undefined =>
      opts.inWorker ? new OffscreenCanvas(1, 1) : undefined;
    const handFileset = await filesetForTask(fileset, opts.inWorker, "hand");
    const hand = await HandLandmarker.createFromOptions(handFileset, {
      baseOptions: { modelAssetBuffer: opts.assets.handModel, delegate: opts.delegate },
      runningMode: "VIDEO",
      numHands: 2,
      minHandDetectionConfidence: MIN_CONFIDENCE,
      minHandPresenceConfidence: MIN_CONFIDENCE,
      minTrackingConfidence: MIN_CONFIDENCE,
      canvas: canvas(),
    });
    try {
      const faceFileset = await filesetForTask(fileset, opts.inWorker, "face");
      const face = await FaceLandmarker.createFromOptions(faceFileset, {
        baseOptions: { modelAssetBuffer: opts.assets.faceModel, delegate: opts.delegate },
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

  detect(image: ImageBitmap | OffscreenCanvas, t: number, runFace: boolean): PerceptionResult {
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
    return { t, hands, face, faceRan: runFace, handMs, faceMs, luma };
  }

  private measureLuma(image: ImageBitmap | OffscreenCanvas): number {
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
