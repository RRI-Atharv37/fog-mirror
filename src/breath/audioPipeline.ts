import tapUrl from "../audio/breathTap.worklet.ts?worker&url";
import type { BreathFeatures } from "../audio/features";

interface TapMessage extends BreathFeatures {
  t: number;
}

export class AudioPipeline {
  onFeatures: (f: BreathFeatures, t: number) => void = () => {};
  private unlock: (() => void) | null = null;

  private constructor(
    private readonly ctx: AudioContext,
    private readonly source: MediaStreamAudioSourceNode,
    private readonly tap: AudioWorkletNode,
    private readonly silence: GainNode,
  ) {
    tap.port.onmessage = (event: MessageEvent<TapMessage>) => {
      this.onFeatures(event.data, event.data.t);
    };
    // Safari "interrupts" a running context (a call, another tab taking audio);
    // like a suspended one it resumes only from a gesture.
    ctx.onstatechange = () => {
      if (ctx.state === "running") this.removeUnlock();
      else this.ensureRunning();
    };
  }

  static async create(stream: MediaStream): Promise<AudioPipeline> {
    const ctx = new AudioContext({ latencyHint: "interactive" });
    try {
      await ctx.audioWorklet.addModule(tapUrl);
      const source = ctx.createMediaStreamSource(stream);
      const tap = new AudioWorkletNode(ctx, "breath-tap", {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      });
      // A silent path to the destination keeps the tap pulled in every browser.
      const silence = ctx.createGain();
      silence.gain.value = 0;
      source.connect(tap).connect(silence).connect(ctx.destination);
      const pipeline = new AudioPipeline(ctx, source, tap, silence);
      pipeline.ensureRunning();
      return pipeline;
    } catch (err) {
      await ctx.close();
      throw err;
    }
  }

  get sampleRate(): number {
    return this.ctx.sampleRate;
  }

  /** False while the context is suspended (no gesture yet) or interrupted by the OS. */
  get running(): boolean {
    return this.ctx.state === "running";
  }

  /** Starts (or, with null, stops) 0.5 s raw PCM chunks from the worklet on `port`. */
  attachPcmPort(port: MessagePort | null): void {
    this.tap.port.postMessage({ type: "pcmPort", port }, port === null ? [] : [port]);
  }

  dispose(): void {
    this.removeUnlock();
    this.ctx.onstatechange = null;
    this.tap.port.onmessage = null;
    this.source.disconnect();
    this.tap.disconnect();
    this.silence.disconnect();
    void this.ctx.close();
  }

  // resume() can stay pending until a user gesture, so it is never awaited;
  // the listeners retry on the next gesture until the context is running.
  private ensureRunning(): void {
    if (this.ctx.state === "running" || this.ctx.state === "closed" || this.unlock !== null) {
      return;
    }
    void this.ctx.resume();
    const unlock = (): void => {
      if (this.ctx.state !== "running") {
        void this.ctx.resume();
        return;
      }
      this.removeUnlock();
    };
    this.unlock = unlock;
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);
  }

  private removeUnlock(): void {
    if (this.unlock === null) return;
    window.removeEventListener("pointerdown", this.unlock);
    window.removeEventListener("keydown", this.unlock);
    this.unlock = null;
  }
}
