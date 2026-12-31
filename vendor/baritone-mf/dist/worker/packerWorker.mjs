import {
  ChunkPacker,
  Settings,
  applySettingsSnapshot,
  chunkToCacheMessage
} from "../chunk-CXX6TP6Y.mjs";
import "../chunk-AY6SANSI.mjs";

// src/worker/packerWorker.ts
import { parentPort, workerData } from "worker_threads";
function handlePackRequest(message, dimension, settings = new Settings()) {
  if (message.settings !== void 0) {
    applySettingsSnapshot(settings, message.settings);
  }
  const chunk = ChunkPacker.packChunk(message.snapshot, dimension, settings);
  return chunkToCacheMessage(chunk);
}
var port = parentPort;
if (port !== null) {
  const dimension = workerData.dimension;
  const settings = new Settings();
  port.on("message", (message) => {
    if (message.type !== "pack") {
      return;
    }
    try {
      const packed = handlePackRequest(message, dimension, settings);
      port.postMessage({ type: "packed", id: message.id, message: packed });
    } catch (err) {
      port.postMessage({
        type: "packError",
        id: message.id,
        error: err instanceof Error ? err.message : String(err)
      });
    }
  });
}
export {
  handlePackRequest
};
//# sourceMappingURL=packerWorker.mjs.map