import { debugLog } from "../app/debug";
import { FACE_MODEL, HAND_MODEL, VISION_WASM_BASE } from "./assetPaths";
import type { Delegate, FromWorker, PerceptionResult, ToWorker } from "./landmarks";
import { downloadPerceptionAssets, PerceptionCore } from "./perceptionCore";

export type Backend = "worker-gpu" | "worker-cpu" | "main-cpu";

// ARCHITECTURE §7: fastest first; a failure moves to the next one.
const BACKENDS: readonly Backend[] = ["worker-gpu", "worker-cpu", "main-cpu"];
// Counts task creation only; the download before it has no limit.
const INIT_TIMEOUT_MS = 20_000;
// A frame unanswered this long means the backend hung or lost the message.
const STALL_MS = 2000;
// The first GPU inference compiles its shaders, which can take seconds on its own.
const FIRST_FRAME_STALL_MS = 10_000;
const DEFAULT_WIDTH_PX = 640;

// Debug switches for exercising the fallback chain by hand.
const FORCE_CPU = new URLSearchParams(location.search).has("nogpu");
const FORCE_MAIN = new URLSearchParams(location.search).has("noworker");

// A model or runtime download that fails would fail on every backend, so it ends the chain
// instead of marking the GPU as broken.
class AssetDownloadError extends Error {}

function startWorker(delegate: Delegate): Promise<Worker> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./perception.worker.ts", import.meta.url), {
      type: "module",
    });
    let timer = 0;
    let fetched = false;
    const fail = (err: Error): void => {
      window.clearTimeout(timer);
      worker.terminate();
      reject(err);
    };
    worker.onmessage = (event: MessageEvent<FromWorker>): void => {
      const msg = event.data;
      if (msg.type === "loading") {
        fetched = true;
        timer = window.setTimeout(() => fail(new Error("worker init timed out")), INIT_TIMEOUT_MS);
      } else if (msg.type === "ready") {
        window.clearTimeout(timer);
        resolve(worker);
      } else if (msg.type === "initError") {
        fail(fetched ? new Error(msg.message) : new AssetDownloadError(msg.message));
      }
    };
    worker.onerror = (event): void => fail(new Error(event.message));
    const init: ToWorker = {
      type: "init",
      wasmBase: VISION_WASM_BASE,
      handModel: HAND_MODEL,
      faceModel: FACE_MODEL,
      delegate,
    };
    worker.postMessage(init);
  });
}

export class PerceptionClient {
  onResult: (result: PerceptionResult) => void = () => undefined;
  // Called when the backend dies, hangs or throws after it was ready; the owner decides
  // what comes next.
  onFailed: () => void = () => undefined;
  private inFlight = false;
  private submittedAt = 0;
  private answered = false;
  private disposed = false;
  private frameCanvas: OffscreenCanvas | null = null;
  private frameCtx: OffscreenCanvasRenderingContext2D | null = null;

  private constructor(
    readonly backend: Backend,
    private readonly worker: Worker | null,
    private readonly core: PerceptionCore | null,
  ) {
    if (worker !== null) {
      worker.onmessage = (event: MessageEvent<FromWorker>): void => {
        const msg = event.data;
        if (msg.type !== "result") return;
        this.inFlight = false;
        this.answered = true;
        this.onResult(msg);
      };
      worker.onerror = (event): void => {
        debugLog("perception worker error", event.message);
        this.onFailed();
      };
    }
  }

  /** Starts the first backend that works, after `startAfter` when one has already failed. */
  static async create(startAfter?: Backend): Promise<PerceptionClient> {
    const chain = BACKENDS.slice(
      startAfter === undefined ? 0 : BACKENDS.indexOf(startAfter) + 1,
    ).filter(
      (backend) =>
        !(FORCE_MAIN && backend !== "main-cpu") && !(FORCE_CPU && backend === "worker-gpu"),
    );
    const last = chain.pop();
    if (last === undefined) throw new Error("no tracking backend left");
    for (const backend of chain) {
      try {
        return await PerceptionClient.start(backend);
      } catch (err) {
        if (err instanceof AssetDownloadError) throw err;
        debugLog(`${backend} init failed`, err);
      }
    }
    return PerceptionClient.start(last);
  }

  private static async start(backend: Backend): Promise<PerceptionClient> {
    if (backend !== "main-cpu") {
      const worker = await startWorker(backend === "worker-gpu" ? "GPU" : "CPU");
      return new PerceptionClient(backend, worker, null);
    }
    const assets = await downloadPerceptionAssets(VISION_WASM_BASE, HAND_MODEL, FACE_MODEL);
    const core = await PerceptionCore.create({ assets, delegate: "CPU", inWorker: false });
    return new PerceptionClient(backend, null, core);
  }

  // Returns true when a frame was taken. Only one frame is ever in flight, so
  // a slow detector drops camera frames instead of queueing latency.
  submit(video: HTMLVideoElement, runFace: boolean, width = DEFAULT_WIDTH_PX): boolean {
    if (this.disposed) return false;
    if (this.inFlight) {
      const limit = this.answered ? STALL_MS : FIRST_FRAME_STALL_MS;
      if (performance.now() - this.submittedAt > limit) {
        debugLog("perception frame stalled", this.backend);
        this.dispose();
        this.onFailed();
      }
      return false;
    }
    if (video.readyState < 2 || video.videoWidth === 0) return false;
    const t = performance.now();
    const height = Math.round((width * video.videoHeight) / video.videoWidth);
    if (this.core !== null)
      return this.detectOnMainThread(this.core, video, t, runFace, width, height);
    this.inFlight = true;
    this.submittedAt = t;
    createImageBitmap(video, {
      resizeWidth: width,
      resizeHeight: height,
      resizeQuality: "low",
    }).then(
      (bitmap) => {
        if (this.disposed || this.worker === null) {
          bitmap.close();
          return;
        }
        const frame: ToWorker = { type: "frame", bitmap, t, runFace };
        this.worker.postMessage(frame, [bitmap]);
      },
      (err: unknown) => {
        this.inFlight = false;
        debugLog("createImageBitmap failed", err);
      },
    );
    return true;
  }

  // Runs on the render thread, so the frame is downscaled to the tier's camera width first.
  private detectOnMainThread(
    core: PerceptionCore,
    video: HTMLVideoElement,
    t: number,
    runFace: boolean,
    width: number,
    height: number,
  ): boolean {
    const canvas = (this.frameCanvas ??= new OffscreenCanvas(width, height));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    let result: PerceptionResult;
    try {
      this.frameCtx ??= canvas.getContext("2d");
      if (this.frameCtx === null) throw new Error("no 2D context for the perception frame");
      this.frameCtx.drawImage(video, 0, 0, width, height);
      result = core.detect(canvas, t, runFace);
    } catch (err) {
      // ARCHITECTURE §7: a crashed perception backend falls back; the session decides how.
      // MediaPipe throws here on GL loss in its own canvas, timestamp errors or memory.
      debugLog("main-thread detect failed", err);
      this.dispose();
      this.onFailed();
      return false;
    }
    this.onResult(result);
    return true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.core?.close();
    if (this.worker !== null) {
      const msg: ToWorker = { type: "dispose" };
      this.worker.postMessage(msg);
      // The worker closes itself after releasing the landmarkers; terminate is
      // the backstop if it is stuck inside a detect call.
      window.setTimeout(() => this.worker?.terminate(), 500);
    }
  }
}
