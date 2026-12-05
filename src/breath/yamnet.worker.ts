/// <reference lib="webworker" />
import { blockCrossOriginFetch } from "../perception/blockCrossOrigin";
import { AudioClassifier, FilesetResolver } from "@mediapipe/tasks-audio";
import { pickBreathScores } from "./yamnetClasses";

blockCrossOriginFetch();

export type YamnetToWorker = { type: "init"; port: MessagePort; sampleRate: number };
export type YamnetFromWorker =
  | { type: "ready" }
  | { type: "initError"; message: string }
  | { type: "score"; maxBreath: number; speech: number; classifyMs: number };

const WASM_BASE = "/mediapipe/audio";
const MODEL_URL = "/models/v1/yamnet.tflite";
// YAMNet looks at 0.975 s; one second of context guarantees a full window.
const CONTEXT_S = 1;

const scope = self as unknown as DedicatedWorkerGlobalScope;

function post(message: YamnetFromWorker): void {
  scope.postMessage(message);
}

async function start(port: MessagePort, sampleRate: number): Promise<void> {
  const fileset = await FilesetResolver.forAudioTasks(WASM_BASE, true);
  const classifier = await AudioClassifier.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: MODEL_URL },
    maxResults: -1,
  });
  const ring = new Float32Array(Math.round(sampleRate * CONTEXT_S));
  let filled = 0;
  port.onmessage = (event: MessageEvent<Float32Array>): void => {
    const chunk = event.data;
    // Newest samples at the end; the oldest fall off the front.
    const n = Math.min(chunk.length, ring.length);
    ring.copyWithin(0, n);
    ring.set(chunk.subarray(chunk.length - n), ring.length - n);
    filled = Math.min(ring.length, filled + chunk.length);
    if (filled < ring.length) return;
    const t0 = performance.now();
    const results = classifier.classify(ring, sampleRate);
    const categories = results.at(-1)?.classifications[0]?.categories ?? [];
    post({ type: "score", ...pickBreathScores(categories), classifyMs: performance.now() - t0 });
  };
  post({ type: "ready" });
}

scope.onmessage = (event: MessageEvent<YamnetToWorker>): void => {
  const { port, sampleRate } = event.data;
  start(port, sampleRate).catch((err: unknown) => {
    post({ type: "initError", message: err instanceof Error ? err.message : String(err) });
  });
};
