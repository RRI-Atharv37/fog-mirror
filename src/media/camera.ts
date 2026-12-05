export type CameraErrorKind = "blocked" | "notFound" | "busy" | "unknown";

export class CameraError extends Error {
  readonly kind: CameraErrorKind;

  constructor(kind: CameraErrorKind, message: string) {
    super(message);
    this.name = "CameraError";
    this.kind = kind;
  }
}

export interface CameraHandle {
  stream: MediaStream;
  video: HTMLVideoElement;
}

function toCameraError(err: unknown): CameraError {
  const name = err instanceof Error ? err.name : "UnknownError";
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
      return new CameraError("blocked", name);
    case "NotFoundError":
    case "OverconstrainedError":
      return new CameraError("notFound", name);
    case "NotReadableError":
    case "AbortError":
      return new CameraError("busy", name);
    default:
      return new CameraError("unknown", name);
  }
}

export async function openCamera(): Promise<CameraHandle> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: "user",
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30 },
      },
      audio: false,
    });
  } catch (err) {
    throw toCameraError(err);
  }

  const video = document.createElement("video");
  video.className = "camera-source";
  video.playsInline = true;
  video.muted = true;
  video.autoplay = true;
  video.srcObject = stream;
  // Some browsers reject play() on an element that is not in the document.
  document.body.append(video);
  try {
    await new Promise<void>((resolve) => {
      video.addEventListener("loadedmetadata", () => resolve(), { once: true });
    });
    await video.play();
  } catch (err) {
    for (const track of stream.getTracks()) track.stop();
    video.remove();
    throw toCameraError(err);
  }
  return { stream, video };
}
