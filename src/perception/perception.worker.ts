/// <reference lib="webworker" />
import type { FromWorker, ToWorker } from "./landmarks";
import { downloadPerceptionAssets, PerceptionCore } from "./perceptionCore";

const scope = self as unknown as DedicatedWorkerGlobalScope;
let core: PerceptionCore | null = null;
function post(message: FromWorker, transfer: Transferable[] = []): void {
  scope.postMessage(message, transfer);
}

async function initCore(msg: Extract<ToWorker, { type: "init" }>): Promise<void> {
  const assets = await downloadPerceptionAssets(msg.wasmBase, msg.handModel, msg.faceModel);
  post({ type: "loading", phase: "fetched" });
  core = await PerceptionCore.create({ assets, delegate: msg.delegate, inWorker: true });
  post({ type: "ready", delegate: msg.delegate });
}

scope.onmessage = (event: MessageEvent<ToWorker>): void => {
  const msg = event.data;
  switch (msg.type) {
    case "init":
      initCore(msg).catch((err: unknown) => {
        post({ type: "initError", message: err instanceof Error ? err.message : String(err) });
      });
      break;
    case "frame": {
      try {
        if (core === null) {
          // The client keeps one frame in flight; an answer is what lets it send the next.
          post({
            type: "result",
            t: msg.t,
            hands: [],
            face: null,
            faceRan: false,
            handMs: 0,
            faceMs: 0,
            luma: null,
          });
          return;
        }
        const result = core.detect(msg.bitmap, msg.t, msg.runFace);
        const transfer: Transferable[] = result.hands.map((hand) => hand.landmarks.buffer);
        if (result.face !== null) {
          transfer.push(result.face.landmarks.buffer);
          if (result.face.matrix !== null) transfer.push(result.face.matrix.buffer);
        }
        post({ type: "result", ...result }, transfer);
      } finally {
        msg.bitmap.close();
      }
      break;
    }
    case "dispose":
      core?.close();
      core = null;
      scope.close();
      break;
  }
};
