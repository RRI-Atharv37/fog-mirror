import {
  FeatureExtractor,
  FRAME_SIZE,
  HOP_SIZE,
  type BreathFeatures,
} from "../../src/audio/features";
import { AudioPipeline } from "../../src/breath/audioPipeline";
import { BlowScorer, calibrate, UNCALIBRATED, type Calibration } from "../../src/breath/blowScore";
import { BreathFusion } from "../../src/breath/breathFusion";
import { mlBreathLikelihood, smoothMlLikelihood } from "../../src/breath/mlBreath";
import { openMicrophone } from "../../src/media/microphone";
import { h } from "../../src/ui/dom";
import type { ClassifyRequest, WindowScore } from "./classify.worker";

const LABELS = ["blow", "haaa", "speech", "music", "fan", "typing", "laugh", "silence"] as const;
const BREATH_LABELS = new Set<string>(["blow", "haaa"]);
const DEFAULT_RECORD_S = 10;
// The worklet's PCM chunk length (breathTap.worklet.ts).
const PCM_CHUNK_S = 0.5;
const ONSET_ABOVE_FLOOR_DB = 10;
const DETECTED_MIN_ON_S = 0.3;
// The app classifies the last second of audio every half second.
const YAMNET_CONTEXT_S = 1;
const YAMNET_HOP_S = 0.5;
const WAV_HEADER_BYTES = 44;
const PCM16_MAX = 32767;

type DetectorName = "handcrafted" | "yamnet";

interface Clip {
  label: string;
  sampleRate: number;
  samples: Float32Array;
  features: BreathFeatures[];
  frameEndMs: number[];
}

interface LabelStats {
  clips: number;
  percentOn: number;
  activationsPerMin: number;
  clipsDetected?: number;
  medianOnsetLatencyMs?: number | null;
}

type DetectorResults = Record<string, LabelStats>;

interface ClipTrace {
  on: boolean[];
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? (sorted[mid] ?? 0)
    : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function encodeWav(chunks: Float32Array[], sampleRate: number): Blob {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const view = new DataView(new ArrayBuffer(WAV_HEADER_BYTES + total * 2));
  const text = (offset: number, s: string): void => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + total * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, total * 2, true);
  let offset = WAV_HEADER_BYTES;
  for (const chunk of chunks) {
    for (const sample of chunk) {
      view.setInt16(offset, Math.round(Math.max(-1, Math.min(1, sample)) * PCM16_MAX), true);
      offset += 2;
    }
  }
  return new Blob([view], { type: "audio/wav" });
}

function timestamp(): string {
  const d = new Date();
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = h("a", { href: url, download: name });
  link.click();
  URL.revokeObjectURL(url);
}

async function recordClip(
  label: string,
  seconds: number,
  onProgress: (fraction: number) => void,
): Promise<void> {
  const mic = await openMicrophone();
  if (mic === null) throw new Error("Microphone access was denied.");
  const pipeline = await AudioPipeline.create(mic.stream);
  try {
    const wanted = Math.ceil(seconds / PCM_CHUNK_S);
    const chunks: Float32Array[] = [];
    const channel = new MessageChannel();
    await new Promise<void>((resolve) => {
      channel.port2.onmessage = (event: MessageEvent<Float32Array>) => {
        chunks.push(event.data);
        onProgress(chunks.length / wanted);
        if (chunks.length >= wanted) resolve();
      };
      pipeline.attachPcmPort(channel.port1);
    });
    pipeline.attachPcmPort(null);
    channel.port2.close();
    download(encodeWav(chunks, pipeline.sampleRate), `${label}-${timestamp()}.wav`);
  } finally {
    pipeline.dispose();
    for (const track of mic.stream.getTracks()) track.stop();
  }
}

async function loadClips(): Promise<Clip[]> {
  const urls = import.meta.glob<string>("./clips/**/*.wav", { query: "?url", import: "default" });
  const ctx = new AudioContext();
  const clips: Clip[] = [];
  try {
    for (const [path, load] of Object.entries(urls)) {
      const label = path.split("/")[2] ?? "unknown";
      const buffer = await ctx.decodeAudioData(await (await fetch(await load())).arrayBuffer());
      const samples = new Float32Array(buffer.length);
      for (let c = 0; c < buffer.numberOfChannels; c++) {
        const channel = buffer.getChannelData(c);
        for (let i = 0; i < samples.length; i++) {
          samples[i] = (samples[i] ?? 0) + (channel[i] ?? 0) / buffer.numberOfChannels;
        }
      }
      const extractor = new FeatureExtractor(buffer.sampleRate);
      const features: BreathFeatures[] = [];
      const frameEndMs: number[] = [];
      for (let start = 0; start + FRAME_SIZE <= samples.length; start += HOP_SIZE) {
        features.push(extractor.compute(samples.subarray(start, start + FRAME_SIZE)));
        frameEndMs.push(((start + FRAME_SIZE) / buffer.sampleRate) * 1000);
      }
      clips.push({ label, sampleRate: buffer.sampleRate, samples, features, frameEndMs });
    }
  } finally {
    await ctx.close();
  }
  return clips;
}

// Audio-only BreathFusion is the app's own on/off state machine for a mic without a face.
function runFusion(clip: Clip, likelihood: number[]): ClipTrace {
  const fusion = new BreathFusion();
  const on = clip.frameEndMs.map((t, i) => {
    fusion.update(t, likelihood[i] ?? 0, null, false);
    return fusion.active;
  });
  return { on };
}

function handcraftedTrace(clip: Clip, calibration: Calibration): ClipTrace {
  const scorer = new BlowScorer(calibration);
  const likelihood = clip.features.map((f, i) => {
    scorer.push(f, clip.frameEndMs[i] ?? 0);
    return scorer.likelihood;
  });
  return runFusion(clip, likelihood);
}

async function classifyClip(worker: Worker, clip: Clip): Promise<WindowScore[]> {
  return new Promise((resolve, reject) => {
    worker.onmessage = (event: MessageEvent<{ scores?: WindowScore[]; error?: string }>) => {
      if (event.data.scores) resolve(event.data.scores);
      else reject(new Error(event.data.error ?? "YAMNet worker failed"));
    };
    const request: ClassifyRequest = {
      samples: clip.samples,
      sampleRate: clip.sampleRate,
      contextS: YAMNET_CONTEXT_S,
      hopS: YAMNET_HOP_S,
    };
    worker.postMessage(request);
  });
}

function yamnetTrace(clip: Clip, scores: WindowScore[], floorDb: number): ClipTrace {
  let next = 0;
  let current = { maxBreath: 0, speech: 0 };
  let smoothed = 0;
  let lastMs: number | null = null;
  const likelihood = clip.features.map((f, i) => {
    const t = clip.frameEndMs[i] ?? 0;
    while (scores[next] !== undefined && (scores[next]?.endMs ?? Infinity) <= t) {
      current = scores[next] ?? current;
      next += 1;
    }
    const target = mlBreathLikelihood(current.maxBreath, current.speech, f.rmsDb, floorDb);
    smoothed = smoothMlLikelihood(smoothed, target, lastMs === null ? 0 : (t - lastMs) / 1000);
    lastMs = t;
    return smoothed;
  });
  return runFusion(clip, likelihood);
}

function summarise(label: string, clips: Clip[], traces: ClipTrace[], floorDb: number): LabelStats {
  const hopS = HOP_SIZE / (clips[0]?.sampleRate ?? 48000);
  let frames = 0;
  let onFrames = 0;
  let activations = 0;
  let detected = 0;
  const latencies: number[] = [];
  clips.forEach((clip, c) => {
    const on = traces[c]?.on ?? [];
    let clipOn = 0;
    on.forEach((isOn, i) => {
      if (isOn) clipOn += 1;
      if (isOn && on[i - 1] !== true) activations += 1;
    });
    frames += on.length;
    onFrames += clipOn;
    if (clipOn * hopS >= DETECTED_MIN_ON_S) detected += 1;
    const firstOn = on.indexOf(true);
    const firstLoud = clip.features.findIndex((f) => f.rmsDb > floorDb + ONSET_ABOVE_FLOOR_DB);
    if (firstOn >= 0 && firstLoud >= 0) {
      latencies.push((clip.frameEndMs[firstOn] ?? 0) - (clip.frameEndMs[firstLoud] ?? 0));
    }
  });
  const minutes = (frames * hopS) / 60;
  const stats: LabelStats = {
    clips: clips.length,
    percentOn: frames === 0 ? 0 : (100 * onFrames) / frames,
    activationsPerMin: minutes === 0 ? 0 : activations / minutes,
  };
  if (BREATH_LABELS.has(label)) {
    stats.clipsDetected = detected;
    stats.medianOnsetLatencyMs = median(latencies);
  }
  return stats;
}

async function evaluate(status: (text: string) => void): Promise<{
  clipsPerLabel: Record<string, number>;
  results: Record<DetectorName, DetectorResults>;
}> {
  status("Decoding clips...");
  const clips = await loadClips();
  if (clips.length === 0) throw new Error("No clips found in eval/breath/clips/<label>/.");
  const silence = clips.filter((c) => c.label === "silence").flatMap((c) => c.features);
  const calibration = silence.length > 0 ? calibrate(silence) : UNCALIBRATED;
  const floorDb = calibration.noiseFloorDb;
  status("Loading YAMNet...");
  const worker = new Worker(new URL("./classify.worker.ts", import.meta.url), { type: "module" });
  const clipsPerLabel: Record<string, number> = {};
  const results: Record<DetectorName, DetectorResults> = { handcrafted: {}, yamnet: {} };
  const labels = [...new Set(clips.map((c) => c.label))];
  for (const label of labels) {
    status(`Evaluating ${label}...`);
    const group = clips.filter((c) => c.label === label);
    clipsPerLabel[label] = group.length;
    results.handcrafted[label] = summarise(
      label,
      group,
      group.map((c) => handcraftedTrace(c, calibration)),
      floorDb,
    );
    const yamnetTraces: ClipTrace[] = [];
    for (const clip of group) {
      yamnetTraces.push(yamnetTrace(clip, await classifyClip(worker, clip), floorDb));
    }
    results.yamnet[label] = summarise(label, group, yamnetTraces, floorDb);
    // Lets the status text paint between labels.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  worker.terminate();
  return { clipsPerLabel, results };
}

function renderTable(results: Record<DetectorName, DetectorResults>): HTMLElement {
  const fmt = (v: number | null | undefined, digits: number): string =>
    v === null || v === undefined ? "-" : v.toFixed(digits);
  const head = ["label", "clips"].concat(
    (["handcrafted", "yamnet"] as const).flatMap((d) => [
      `${d} % on`,
      `${d} act/min`,
      `${d} detected`,
      `${d} onset ms`,
    ]),
  );
  const rows = Object.keys(results.handcrafted).map((label) => {
    const cells = [label, String(results.handcrafted[label]?.clips ?? 0)];
    for (const d of ["handcrafted", "yamnet"] as const) {
      const s = results[d][label];
      cells.push(
        fmt(s?.percentOn, 1),
        fmt(s?.activationsPerMin, 1),
        s?.clipsDetected === undefined ? "-" : `${s.clipsDetected}/${s.clips}`,
        fmt(s?.medianOnsetLatencyMs, 0),
      );
    }
    return h("tr", {}, ...cells.map((c) => h("td", {}, c)));
  });
  return h(
    "table",
    {},
    h("thead", {}, h("tr", {}, ...head.map((c) => h("th", {}, c)))),
    h("tbody", {}, ...rows),
  );
}

function buildPage(root: HTMLElement): void {
  const labelSelect = h("select", {}, ...LABELS.map((l) => h("option", { value: l }, l)));
  const seconds = h("input", { type: "number", min: "1", value: String(DEFAULT_RECORD_S) });
  const status = h("p", { id: "status" });
  const recordButton = h("button", { type: "button" }, "Record");
  const evalButton = h("button", { type: "button" }, "Evaluate");
  const downloadButton = h("button", { type: "button", disabled: true }, "Download results.json");
  const machine = h("input", { type: "text", size: 30 });
  const browser = h("input", {
    type: "text",
    size: 40,
    placeholder: "e.g. Chrome 140, Windows 11",
  });
  const mic = h("input", { type: "text", size: 30 });
  const notes = h("input", { type: "text", size: 50 });
  const output = h("div");
  let latest: Awaited<ReturnType<typeof evaluate>> | null = null;

  const run = async (task: () => Promise<void>): Promise<void> => {
    recordButton.disabled = true;
    evalButton.disabled = true;
    try {
      await task();
    } catch (err) {
      status.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      recordButton.disabled = false;
      evalButton.disabled = false;
    }
  };

  recordButton.addEventListener("click", () => {
    void run(async () => {
      const duration = Math.max(1, Number(seconds.value) || DEFAULT_RECORD_S);
      status.textContent = "Recording...";
      await recordClip(labelSelect.value, duration, (f) => {
        status.textContent = `Recording ${Math.round(f * 100)} %`;
      });
      status.textContent = "Saved. Move the downloaded file into eval/breath/clips/<label>/.";
    });
  });
  evalButton.addEventListener("click", () => {
    void run(async () => {
      latest = await evaluate((text) => {
        status.textContent = text;
      });
      status.textContent = "Done.";
      output.replaceChildren(renderTable(latest.results));
      downloadButton.disabled = false;
    });
  });
  downloadButton.addEventListener("click", () => {
    if (latest === null) return;
    const json = {
      date: new Date().toISOString(),
      machine: machine.value,
      browser: browser.value,
      mic: mic.value,
      notes: notes.value,
      clipsPerLabel: latest.clipsPerLabel,
      results: latest.results,
    };
    download(
      new Blob([JSON.stringify(json, null, 2)], { type: "application/json" }),
      "results.json",
    );
  });

  const field = (text: string, input: HTMLElement): HTMLElement => h("label", {}, text, " ", input);
  root.append(
    h(
      "fieldset",
      {},
      h("legend", {}, "Record"),
      field("Label", labelSelect),
      field("Seconds", seconds),
      recordButton,
      h(
        "p",
        {},
        "Move the downloaded WAV files into eval/breath/clips/<label>/ (git-ignored), then reload this page.",
      ),
    ),
    h(
      "fieldset",
      {},
      h("legend", {}, "Evaluate"),
      h("p", {}, field("Machine", machine)),
      h("p", {}, field("Browser", browser)),
      h("p", {}, field("Microphone", mic)),
      h("p", {}, field("Notes", notes)),
      evalButton,
      downloadButton,
    ),
    status,
    output,
  );
}

const root = document.getElementById("app");
if (root === null) throw new Error("Missing #app");
buildPage(root);
