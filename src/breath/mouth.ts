import { mirrorDist, videoToMirror, type CoverCrop, type Vec2 } from "../media/mirrorSpace";
import { OneEuro2 } from "../perception/oneEuro";
import { FACE_LM, type FaceObs } from "../perception/landmarks";

const POS_MIN_CUTOFF_HZ = 0.8;
const POS_BETA = 2.0;
const HEAD_MIN_CUTOFF_HZ = 0.5;
const HEAD_BETA = 1.0;
const D_CUTOFF_HZ = 1.0;
const YAW_TAU_S = 0.1;
// Face frames arrive every other perception frame; a longer gap means the
// filters would blend an old position into a new one.
const FILTER_RESET_GAP_MS = 500;
// Nose offset from the cheek midline, as a fraction of cheek width, is about
// sin(yaw)/2 for a head turn; doubling it gives radians.
const NOSE_YAW_GAIN = 2;

export interface MouthState {
  /** Mouth centre between the inner lips, mirror space. */
  pos: Vec2;
  /** Outer-eye distance in screen heights; grows as the user leans in. */
  faceScale: number;
  pucker: number;
  funnel: number;
  jawOpen: number;
  /** Radians, negative when the face turns toward the screen's left. */
  yaw: number;
  /** Midpoint between the outer eye corners, mirror space. */
  headPos: Vec2;
  /** performance.now() of the source frame. */
  t: number;
}

function landmark(face: FaceObs, id: number, crop: CoverCrop): Vec2 {
  return videoToMirror(face.landmarks[id * 3] ?? 0, face.landmarks[id * 3 + 1] ?? 0, crop);
}

function mid(a: Vec2, b: Vec2): Vec2 {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

function measureYaw(face: FaceObs, crop: CoverCrop): number {
  const m = face.matrix;
  if (m !== null) {
    // Column-major: element (row, col) is m[col * 4 + row]. Rotation about the
    // vertical axis gives R02 = sin(yaw), R22 = cos(yaw) in camera space, where
    // positive turns the nose toward the image's right, which is the screen's
    // left once mirrored. The sign is flipped so left is negative.
    return -Math.atan2(m[8] ?? 0, m[10] ?? 1);
  }
  const nose = landmark(face, FACE_LM.NOSE_TIP, crop);
  const cheekA = landmark(face, FACE_LM.CHEEK_L, crop);
  const cheekB = landmark(face, FACE_LM.CHEEK_R, crop);
  const width = Math.abs(cheekB[0] - cheekA[0]);
  if (width < 1e-4) return 0;
  return NOSE_YAW_GAIN * ((nose[0] - mid(cheekA, cheekB)[0]) / width);
}

export function measureMouth(face: FaceObs, crop: CoverCrop, t: number): MouthState {
  const eyeA = landmark(face, FACE_LM.LEFT_EYE_OUTER, crop);
  const eyeB = landmark(face, FACE_LM.RIGHT_EYE_OUTER, crop);
  return {
    pos: mid(
      landmark(face, FACE_LM.UPPER_INNER_LIP, crop),
      landmark(face, FACE_LM.LOWER_INNER_LIP, crop),
    ),
    faceScale: mirrorDist(eyeA, eyeB, crop.aspect),
    pucker: face.blendshapes["mouthPucker"] ?? 0,
    funnel: face.blendshapes["mouthFunnel"] ?? 0,
    jawOpen: face.blendshapes["jawOpen"] ?? 0,
    yaw: measureYaw(face, crop),
    headPos: mid(eyeA, eyeB),
    t,
  };
}

export class MouthTracker {
  private readonly posFilter = new OneEuro2(POS_MIN_CUTOFF_HZ, POS_BETA, D_CUTOFF_HZ);
  private readonly headFilter = new OneEuro2(HEAD_MIN_CUTOFF_HZ, HEAD_BETA, D_CUTOFF_HZ);
  private filtered: MouthState | null = null;
  private seenAt = 0;
  private ranAt = 0;

  /** performance.now() of the last frame that contained a face; 0 before any. */
  get lastSeen(): number {
    return this.seenAt;
  }

  /** performance.now() of the last frame that ran face detection; 0 before any. */
  get lastRun(): number {
    return this.ranAt;
  }

  get state(): MouthState | null {
    return this.filtered;
  }

  /** Frames without face detection change nothing; a face-run frame without a face marks it lost. */
  update(face: FaceObs | null, faceRan: boolean, crop: CoverCrop, t: number): void {
    if (!faceRan) return;
    this.ranAt = t;
    if (face === null) return;
    const raw = measureMouth(face, crop, t);
    const gapMs = t - this.seenAt;
    if (this.filtered === null || gapMs > FILTER_RESET_GAP_MS) {
      this.posFilter.reset();
      this.headFilter.reset();
    }
    const tS = t / 1000;
    const previousYaw = this.filtered?.yaw ?? raw.yaw;
    const yawAlpha =
      this.filtered === null || gapMs > FILTER_RESET_GAP_MS
        ? 1
        : 1 - Math.exp(-(gapMs / 1000) / YAW_TAU_S);
    this.filtered = {
      ...raw,
      pos: this.posFilter.filter(raw.pos, tS),
      headPos: this.headFilter.filter(raw.headPos, tS),
      yaw: previousYaw + yawAlpha * (raw.yaw - previousYaw),
    };
    this.seenAt = t;
  }
}
