import { FeatureExtractor, FRAME_SIZE, HOP_SIZE } from "./features";

// Worklet scope has no DOM and no performance clock; sampleRate and
// currentTime are globals. process() must not allocate beyond the posted message.
class BreathTap extends AudioWorkletProcessor {
  private readonly extractor = new FeatureExtractor(sampleRate);
  private readonly ring = new Float32Array(FRAME_SIZE);
  private readonly frame = new Float32Array(FRAME_SIZE);
  private writeIndex = 0;
  private sinceLastFrame = 0;
  private filled = 0;

  process(inputs: Float32Array[][]): boolean {
    const channel = inputs[0]?.[0];
    if (channel === undefined) return true;
    for (let i = 0; i < channel.length; i++) {
      this.ring[this.writeIndex] = channel[i] ?? 0;
      this.writeIndex = (this.writeIndex + 1) % FRAME_SIZE;
    }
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
}

registerProcessor("breath-tap", BreathTap);
