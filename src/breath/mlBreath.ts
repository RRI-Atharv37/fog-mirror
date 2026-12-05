import { debugLog } from "../app/debug";
import type { AudioPipeline } from "./audioPipeline";
import { smoothstep } from "./blowScore";
import type { YamnetFromWorker, YamnetToWorker } from "./yamnet.worker";

const BREATH_SCORE_EDGES: [number, number] = [0.05, 0.4];
const SPEECH_VETO_SCORE = 0.5;
// YAMNet also fires on distant fans; the handcrafted level gate keeps it to near-field sound.
const LEVEL_GATE_DB = 4;
const ATTACK_TAU_S = 0.1;
const RELEASE_TAU_S = 0.3;
// Scores come every 0.5 s; three missed ones mean the worker stalled, so its
// last score must not hold the breath on.
const SCORE_STALE_MS = 1500;
// The model is a few MB; past this the worker is assumed stuck, so the toggle can retry.
const LOAD_TIMEOUT_MS = 30_000;

export function mlBreathLikelihood(
  maxBreath: number,
  speech: number,
  rmsDb: number,
  noiseFloorDb: number,
): number {
  if (speech > SPEECH_VETO_SCORE || rmsDb <= noiseFloorDb + LEVEL_GATE_DB) return 0;
  return smoothstep(BREATH_SCORE_EDGES[0], BREATH_SCORE_EDGES[1], maxBreath);
}

/** One smoothing step: fast attack, slower release. `dtS` is the time since the last step. */
export function smoothMlLikelihood(previous: number, target: number, dtS: number): number {
  const tau = target > previous ? ATTACK_TAU_S : RELEASE_TAU_S;
  return previous + (target - previous) * (1 - Math.exp(-dtS / tau));
}

export class MlBreathDetector {
  private smoothed = 0;
  private lastNow: number | null = null;
  private maxBreath = 0;
  private speech = 0;
  private classifyMs = 0;
  private lastScoreAt = performance.now();

  /** The worker failed after it was ready; the owner disposes the detector. */
  onFailed: () => void = () => {};

  private constructor(
    private readonly pipeline: AudioPipeline,
    private readonly worker: Worker,
    private readonly port: MessagePort,
  ) {
    // A classifier exception in the worker surfaces here, not as a message.
    worker.onerror = (event) => {
      debugLog("yamnet worker error", event.message);
      this.onFailed();
    };
    worker.onmessageerror = () => {
      debugLog("yamnet worker message could not be read");
      this.onFailed();
    };
    worker.onmessage = (event: MessageEvent<YamnetFromWorker>) => {
      const msg = event.data;
      if (msg.type !== "score") return;
      this.maxBreath = msg.maxBreath;
      this.speech = msg.speech;
      this.classifyMs = msg.classifyMs;
      this.lastScoreAt = performance.now();
    };
  }

  /** Rejects when the model or wasm fails to load or times out; nothing is left running then. */
  static create(pipeline: AudioPipeline): Promise<MlBreathDetector> {
    const worker = new Worker(new URL("./yamnet.worker.ts", import.meta.url), { type: "module" });
    const channel = new MessageChannel();
    return new Promise((resolve, reject) => {
      const fail = (message: string): void => {
        window.clearTimeout(timeout);
        worker.terminate();
        channel.port1.close();
        reject(new Error(message));
      };
      const timeout = window.setTimeout(() => fail("YAMNet load timed out"), LOAD_TIMEOUT_MS);
      worker.onerror = (event) => fail(event.message);
      worker.onmessage = (event: MessageEvent<YamnetFromWorker>) => {
        const msg = event.data;
        if (msg.type === "initError") {
          fail(msg.message);
        } else if (msg.type === "ready") {
          window.clearTimeout(timeout);
          // PCM only starts flowing once the model is loaded, so no backlog builds up.
          pipeline.attachPcmPort(channel.port1);
          resolve(new MlBreathDetector(pipeline, worker, channel.port1));
        }
      };
      const init: YamnetToWorker = {
        type: "init",
        port: channel.port2,
        sampleRate: pipeline.sampleRate,
      };
      worker.postMessage(init, [channel.port2]);
    });
  }

  get likelihood(): number {
    return this.smoothed;
  }

  get lastClassifyMs(): number {
    return this.classifyMs;
  }

  update(rmsDb: number, noiseFloorDb: number, now: number): void {
    const target =
      now - this.lastScoreAt > SCORE_STALE_MS
        ? 0
        : mlBreathLikelihood(this.maxBreath, this.speech, rmsDb, noiseFloorDb);
    const dt = this.lastNow === null ? 0 : Math.max(0, (now - this.lastNow) / 1000);
    this.lastNow = now;
    this.smoothed = smoothMlLikelihood(this.smoothed, target, dt);
  }

  dispose(): void {
    this.pipeline.attachPcmPort(null);
    this.worker.terminate();
    this.port.close();
  }
}
