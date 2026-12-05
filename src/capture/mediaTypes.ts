// Order matters: MP4 plays everywhere, WebM is the fallback (Firefox records only WebM).
const CANDIDATE_MIMES = [
  "video/mp4;codecs=avc1.42E01E",
  "video/mp4",
  "video/webm;codecs=vp9",
  "video/webm;codecs=vp8",
  "video/webm",
];

export function pickVideoMime(): string | null {
  if (typeof MediaRecorder === "undefined") return null;
  return CANDIDATE_MIMES.find((mime) => MediaRecorder.isTypeSupported(mime)) ?? null;
}

export function extensionFor(mime: string): "mp4" | "webm" {
  return mime.startsWith("video/mp4") ? "mp4" : "webm";
}
