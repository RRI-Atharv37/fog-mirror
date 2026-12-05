export interface MicResult {
  stream: MediaStream;
  ignoredConstraints: string[];
}

// Voice-call processing would flatten the breath noise we want to detect.
const PROCESSING_CONSTRAINTS = ["noiseSuppression", "echoCancellation", "autoGainControl"] as const;

const DENIAL_ERRORS = new Set(["NotAllowedError", "NotFoundError", "SecurityError"]);

export async function openMicrophone(): Promise<MicResult | null> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        noiseSuppression: false,
        echoCancellation: false,
        autoGainControl: false,
        channelCount: 1,
      },
    });
  } catch (err) {
    if (err instanceof Error && DENIAL_ERRORS.has(err.name)) return null;
    throw err;
  }
  const settings = stream.getAudioTracks()[0]?.getSettings() ?? {};
  const ignoredConstraints = PROCESSING_CONSTRAINTS.filter((name) => settings[name] === true);
  return { stream, ignoredConstraints };
}
