export interface HandObs {
  /** 21 points x (x, y, z), normalised video coordinates. */
  landmarks: Float32Array;
  handedness: "Left" | "Right";
  score: number;
}

export interface FaceObs {
  /** 478 points x (x, y, z), normalised video coordinates. */
  landmarks: Float32Array;
  blendshapes: Record<string, number>;
  matrix: Float32Array | null;
}

export type Delegate = "GPU" | "CPU";

export type ToWorker =
  | { type: "init"; wasmBase: string; handModel: string; faceModel: string; delegate: Delegate }
  | { type: "frame"; bitmap: ImageBitmap; t: number; runFace: boolean }
  | { type: "dispose" };

export interface PerceptionResult {
  /** performance.now() on the main thread when the frame was captured. */
  t: number;
  hands: HandObs[];
  face: FaceObs | null;
  /** Face detection ran on this frame; a null face then means no face was in view. */
  faceRan: boolean;
  handMs: number;
  faceMs: number;
  /** Mean Rec.709 luma 0..1 of a 16x9 downscale, every 30th frame only. */
  luma: number | null;
}

export type FromWorker =
  // Models and wasm are downloaded; task creation, the part that can hang on a bad GPU, starts.
  | { type: "loading"; phase: "fetched" }
  | { type: "ready"; delegate: Delegate }
  | { type: "initError"; message: string }
  | ({ type: "result" } & PerceptionResult);

export const LM = {
  WRIST: 0,
  THUMB_TIP: 4,
  INDEX_MCP: 5,
  INDEX_PIP: 6,
  INDEX_TIP: 8,
  MIDDLE_MCP: 9,
  MIDDLE_PIP: 10,
  MIDDLE_TIP: 12,
  RING_MCP: 13,
  RING_PIP: 14,
  RING_TIP: 16,
  PINKY_MCP: 17,
  PINKY_PIP: 18,
  PINKY_TIP: 20,
} as const;

export const FACE_LM = {
  NOSE_TIP: 1,
  UPPER_INNER_LIP: 13,
  LOWER_INNER_LIP: 14,
  LEFT_EYE_OUTER: 33,
  RIGHT_EYE_OUTER: 263,
  CHEEK_L: 234,
  CHEEK_R: 454,
} as const;

export const HAND_POINTS = 21;
export const FACE_POINTS = 478;
