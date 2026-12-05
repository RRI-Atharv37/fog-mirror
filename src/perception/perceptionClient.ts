import { debugLog } from "../app/debug";
import type { Delegate, FromWorker, PerceptionResult, ToWorker } from "./landmarks";
import { PerceptionCore } from "./perceptionCore";

export type Backend = "worker-gpu" | "worker-cpu" | "main-cpu";

const WASM_BASE = "/mediapipe/vision";
const HAND_MODEL = "/models/v1/hand_landmarker.task";
const FACE_MODEL = "/models/v1/face_landmarker.task";
const INIT_TIMEOUT_MS = 20_000;
const DEFAULT_WIDTH_PX = 640;

// Debug switches for exercising the fallback chain by hand.
const FORCE_CPU = new URLSearchParams(location.search).has("nogpu");
const FORCE_MAIN = new URLSearchParams(location.search).has("noworker");

function startWorker(delegate: Delegate): Promise<Worker> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./perception.worker.ts", import.meta.url), {
      type: "module",
    });
    const fail = (err: Error): void => {
      window.clearTimeout(timer);
      worker.terminate();
      reject(err);
    };
    const timer = window.setTimeout(
      () => fail(new Error("worker init timed out")),
      INIT_TIMEOUT_MS,
    );
    worker.onmessage = (event: MessageEvent<FromWorker>): void => {
      const msg = event.data;
      if (msg.type === "ready") {
        window.clearTimeout(timer);
        resolve(worker);
      } else if (msg.type === "initError") {
        fail(new Error(msg.message));
      }
    };
    worker.onerror = (event): void => fail(new Error(event.message));
    const init: ToWorker = {
      type: "init",
      wasmBase: WASM_BASE,
      handModel: HAND_MODEL,
      faceModel: FACE_MODEL,
      delegate,
    };
    worker.postMessage(init);
  });
}

export class PerceptionClient {
  onResult: (result: PerceptionResult) => void = () => undefined;
  // Called when the worker dies after it was ready; the owner decides what to show.
  onFailed: () => void = () => undefined;
  private inFlight = false;
  private disposed = false;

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
        this.onResult(msg);
      };
      worker.onerror = (event): void => {
        debugLog("perception worker error", event.message);
        this.onFailed();
      };
    }
  }

  static async create(): Promise<PerceptionClient> {
    if (!FORCE_MAIN) {
      if (!FORCE_CPU) {
        try {
          return new PerceptionClient("worker-gpu", await startWorker("GPU"), null);
        } catch (err) {
          debugLog("worker GPU init failed", err);
        }
      }
      try {
        return new PerceptionClient("worker-cpu", await startWorker("CPU"), null);
      } catch (err) {
        debugLog("worker CPU init failed", err);
      }
    }
    const core = await PerceptionCore.create({
      wasmBase: WASM_BASE,
      handModel: HAND_MODEL,
      faceModel: FACE_MODEL,
      delegate: "CPU",
      offscreen: false,
    });
    return new PerceptionClient("main-cpu", null, core);
  }

  // Returns true when a frame was taken. Only one frame is ever in flight, so
  // a slow detector drops camera frames instead of queueing latency.
  submit(video: HTMLVideoElement, runFace: boolean, width = DEFAULT_WIDTH_PX): boolean {
    if (this.disposed || this.inFlight || video.readyState < 2 || video.videoWidth === 0) {
      return false;
    }
    const t = performance.now();
    if (this.core !== null) {
      this.onResult(this.core.detect(video, t, runFace));
      return true;
    }
    this.inFlight = true;
    const height = Math.round((width * video.videoHeight) / video.videoWidth);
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
