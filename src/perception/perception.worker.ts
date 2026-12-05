/// <reference lib="webworker" />
import type { FromWorker, ToWorker } from "./landmarks";
import { PerceptionCore } from "./perceptionCore";

const scope = self as unknown as DedicatedWorkerGlobalScope;
let core: PerceptionCore | null = null;

function post(message: FromWorker, transfer: Transferable[] = []): void {
  scope.postMessage(message, transfer);
}

scope.onmessage = (event: MessageEvent<ToWorker>): void => {
  const msg = event.data;
  switch (msg.type) {
    case "init":
      PerceptionCore.create({ ...msg, offscreen: true }).then(
        (created) => {
          core = created;
          post({ type: "ready", delegate: msg.delegate });
        },
        (err: unknown) => {
          post({ type: "initError", message: err instanceof Error ? err.message : String(err) });
        },
      );
      break;
    case "frame": {
      try {
        if (core === null) return;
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
