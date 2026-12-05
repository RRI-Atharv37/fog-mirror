/// <reference lib="webworker" />
import { AUDIO_WASM_BASE, YAMNET_MODEL } from "../../src/perception/assetPaths";
import { blockCrossOriginFetch } from "../../src/perception/blockCrossOrigin";
import { AudioClassifier, FilesetResolver } from "@mediapipe/tasks-audio";
import { pickBreathScores } from "../../src/breath/yamnetClasses";

blockCrossOriginFetch();

export interface ClassifyRequest {
  samples: Float32Array;
  sampleRate: number;
  contextS: number;
  hopS: number;
}
export interface WindowScore {
  endMs: number;
  maxBreath: number;
  speech: number;
}

const scope = self as unknown as DedicatedWorkerGlobalScope;

// The module wasm loader only runs in a worker, so the page classifies here, as the app does.
const classifier = FilesetResolver.forAudioTasks(AUDIO_WASM_BASE, true).then((fileset) =>
  AudioClassifier.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: YAMNET_MODEL },
    maxResults: -1,
  }),
);

scope.onmessage = (event: MessageEvent<ClassifyRequest>): void => {
  const { samples, sampleRate, contextS, hopS } = event.data;
  classifier.then(
    (c) => {
      const context = Math.round(sampleRate * contextS);
      const hop = Math.round(sampleRate * hopS);
      const scores: WindowScore[] = [];
      for (let end = context; end <= samples.length; end += hop) {
        const results = c.classify(samples.subarray(end - context, end), sampleRate);
        const categories = results.at(-1)?.classifications[0]?.categories ?? [];
        scores.push({ endMs: (end / sampleRate) * 1000, ...pickBreathScores(categories) });
      }
      scope.postMessage({ scores });
    },
    (err: unknown) => {
      scope.postMessage({ error: err instanceof Error ? err.message : String(err) });
    },
  );
};
