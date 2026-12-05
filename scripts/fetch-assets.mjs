import { copyFile, mkdir, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";

const MODEL_DIR = "public/models/v1";
const WASM_SRC_DIR = "node_modules/@mediapipe/tasks-vision/wasm";
const WASM_DEST_DIR = "public/mediapipe/vision";
const WASM_FILES = ["vision_wasm_module_internal.js", "vision_wasm_module_internal.wasm"];

const MODELS = [
  {
    name: "hand_landmarker.task",
    url: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task",
    expectedBytes: 7_819_105,
  },
  {
    name: "face_landmarker.task",
    url: "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/latest/face_landmarker.task",
    expectedBytes: 3_758_596,
  },
];

async function sizeOf(file) {
  try {
    return (await stat(file)).size;
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
}

async function fetchModel({ name, url, expectedBytes }) {
  const dest = path.join(MODEL_DIR, name);
  if ((await sizeOf(dest)) === expectedBytes) {
    console.log(`skip   ${name} (${expectedBytes} bytes)`);
    return;
  }
  const res = await fetch(url);
  if (!res.ok) {
    console.error(`${url} -> HTTP ${res.status}`);
    process.exit(1);
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  await writeFile(`${dest}.part`, bytes);
  await rename(`${dest}.part`, dest);
  // Google republishes "latest", so a size change is expected over time.
  const note = bytes.length === expectedBytes ? "" : ` (WARNING: expected ${expectedBytes})`;
  console.log(`fetch  ${name} (${bytes.length} bytes)${note}`);
}

await mkdir(MODEL_DIR, { recursive: true });
await mkdir(WASM_DEST_DIR, { recursive: true });

for (const model of MODELS) await fetchModel(model);

for (const file of WASM_FILES) {
  await copyFile(path.join(WASM_SRC_DIR, file), path.join(WASM_DEST_DIR, file));
  console.log(`copy   ${file}`);
}
