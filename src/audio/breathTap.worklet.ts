import { FeatureExtractor, FRAME_SIZE, HOP_SIZE } from "./features";

const PCM_CHUNK_S = 0.5;

// Worklet scope has no DOM and no performance clock; sampleRate and
// currentTime are globals. process() must not allocate beyond the posted message.
class BreathTap extends AudioWorkletProcessor {
  private readonly extractor = new FeatureExtractor(sampleRate);
  private readonly ring = new Float32Array(FRAME_SIZE);
  private readonly frame = new Float32Array(FRAME_SIZE);
  private writeIndex = 0;
  private sinceLastFrame = 0;
  private filled = 0;
  private pcmPort: MessagePort | null = null;
  private readonly pcmChunkSize = Math.round(sampleRate * PCM_CHUNK_S);
  private pcmChunk = new Float32Array(this.pcmChunkSize);
  private pcmFilled = 0;

  constructor() {
    super();
    this.port.onmessage = (event: MessageEvent<{ type: "pcmPort"; port: MessagePort | null }>) => {
      this.pcmPort?.close();
      this.pcmPort = event.data.port;
      this.pcmFilled = 0;
    };
  }

  process(inputs: Float32Array[][]): boolean {
    const channel = inputs[0]?.[0];
    if (channel === undefined) return true;
    for (let i = 0; i < channel.length; i++) {
      this.ring[this.writeIndex] = channel[i] ?? 0;
      this.writeIndex = (this.writeIndex + 1) % FRAME_SIZE;
    }
    if (this.pcmPort !== null) this.appendPcm(channel);
    this.filled = Math.min(FRAME_SIZE, this.filled + channel.length);
    this.sinceLastFrame += channel.length;
    while (this.sinceLastFrame >= HOP_SIZE) {
      this.sinceLastFrame -= HOP_SIZE;
      if (this.filled < FRAME_SIZE) continue;
      // The oldest sample sits at writeIndex once the ring is full.
      const tail = FRAME_SIZE - this.writeIndex;
      this.frame.set(this.ring.subarray(this.writeIndex), 0);
      this.frame.set(this.ring.subarray(0, this.writeIndex), tail);
      const f = this.extractor.compute(this.frame);
      this.port.postMessage({
        rmsDb: f.rmsDb,
        lowRatio: f.lowRatio,
        flatness: f.flatness,
        voicing: f.voicing,
        centroidHz: f.centroidHz,
        bands: f.bands,
        t: currentTime * 1000,
      });
    }
    return true;
  }

  // Raw PCM goes straight to the YAMNet worker, never through the main thread.
  // Transferring empties the chunk, so a fresh one is allocated twice a second.
  private appendPcm(channel: Float32Array): void {
    let read = 0;
    while (read < channel.length) {
      const take = Math.min(channel.length - read, this.pcmChunkSize - this.pcmFilled);
      this.pcmChunk.set(channel.subarray(read, read + take), this.pcmFilled);
      this.pcmFilled += take;
      read += take;
      if (this.pcmFilled === this.pcmChunkSize) {
        this.pcmPort?.postMessage(this.pcmChunk, [this.pcmChunk.buffer]);
        this.pcmChunk = new Float32Array(this.pcmChunkSize);
        this.pcmFilled = 0;
      }
    }
  }
}

registerProcessor("breath-tap", BreathTap);
