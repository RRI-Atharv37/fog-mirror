import type { GifFromWorker, GifJob } from "./gif.worker";

/** Quantising 480 px frames takes long enough to hitch the mirror, so it runs in a worker. */
export function encodeGif(
  frames: Blob[],
  width: number,
  delayMs: number,
  onProgress: (fraction: number) => void,
  signal: AbortSignal,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const worker = new Worker(new URL("./gif.worker.ts", import.meta.url), { type: "module" });
    const onAbort = (): void => {
      worker.terminate();
      reject(new DOMException("Aborted", "AbortError"));
    };
    const end = (): void => {
      signal.removeEventListener("abort", onAbort);
      worker.terminate();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    worker.onmessage = (event: MessageEvent<GifFromWorker>) => {
      const message = event.data;
      if (message.type === "progress") {
        onProgress(message.fraction);
        return;
      }
      end();
      if (message.type === "done") resolve(new Blob([message.bytes], { type: "image/gif" }));
      else reject(new Error(message.message));
    };
    worker.onerror = () => {
      end();
      reject(new Error("GIF worker failed"));
    };
    const job: GifJob = { frames, width, delayMs };
    worker.postMessage(job);
  });
}
