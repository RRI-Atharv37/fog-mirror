import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

// Keep in step with src/perception/assetPaths.ts. Bump the folder name when a pinned hash changes,
// because the folder is served as immutable and returning visitors would otherwise keep the old file.
const MODEL_DIR = "public/models/v1";
const MEDIAPIPE_DIR = "public/mediapipe";
const MEDIAPIPE_NOTICE_SRC = "node_modules/@mediapipe/tasks-vision/NOTICE";
const MEDIAPIPE_NOTICE_FILE = "NOTICE.txt";

// Only the module variants are copied: the wasm is 23 MB and Cloudflare caps a file at 25 MiB.
const WASM_SETS = [
  {
    pkg: "tasks-vision",
    prefix: "vision",
    files: ["vision_wasm_module_internal.js", "vision_wasm_module_internal.wasm"],
  },
  {
    pkg: "tasks-audio",
    prefix: "audio",
    files: ["audio_wasm_module_internal.js", "audio_wasm_module_internal.wasm"],
  },
];

// Numbered paths serve the same bytes as "latest" (checked against these hashes on 2026-12-06),
// and unlike "latest" they cannot change under a pinned hash.
const MODELS = [
  {
    name: "hand_landmarker.task",
    url: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
    sha256: "fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1",
  },
  {
    name: "face_landmarker.task",
    url: "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
    sha256: "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff",
  },
  {
    name: "yamnet.tflite",
    url: "https://storage.googleapis.com/mediapipe-models/audio_classifier/yamnet/float32/1/yamnet.tflite",
    sha256: "4d8b4a53282dc83ef04e3e7dbc4fbc98082e34e44ed798e16c3a0cdd4c584faf",
  },
];

function sha256Of(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function readIfPresent(file) {
  try {
    return await readFile(file);
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
}

async function fetchModel({ name, url, sha256 }) {
  const dest = path.join(MODEL_DIR, name);
  const existing = await readIfPresent(dest);
  if (existing !== null && sha256Of(existing) === sha256) {
    console.log(`skip   ${name} (sha256 ${sha256.slice(0, 8)})`);
    return;
  }
  const res = await fetch(url);
  if (!res.ok) {
    console.error(`${url} -> HTTP ${res.status}`);
    process.exit(1);
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  await writeFile(`${dest}.part`, bytes);
  const actual = sha256Of(bytes);
  if (actual !== sha256) {
    await rm(`${dest}.part`);
    console.error(`${name}: sha256 mismatch\n  expected ${sha256}\n  actual   ${actual}`);
    process.exit(1);
  }
  await rename(`${dest}.part`, dest);
  console.log(`fetch  ${name} (${bytes.length} bytes, sha256 ${sha256.slice(0, 8)})`);
}

async function removeStale(dir, keep) {
  for (const entry of await readdir(dir)) {
    if (keep.includes(entry)) continue;
    await rm(path.join(dir, entry), { recursive: true });
    console.log(`remove ${path.join(dir, entry)}`);
  }
}

async function copyWasmSet({ pkg, prefix, files }) {
  const src = `node_modules/@mediapipe/${pkg}`;
  const { version } = JSON.parse(await readFile(`${src}/package.json`, "utf8"));
  const folder = `${prefix}-${version}`;
  const dest = path.join(MEDIAPIPE_DIR, folder);
  await mkdir(dest, { recursive: true });
  for (const file of files) {
    await copyFile(path.join(src, "wasm", file), path.join(dest, file));
    console.log(`copy   ${folder}/${file}`);
  }
  return folder;
}

await mkdir(MODEL_DIR, { recursive: true });
await mkdir(MEDIAPIPE_DIR, { recursive: true });

for (const model of MODELS) await fetchModel(model);
await removeStale(path.dirname(MODEL_DIR), [path.basename(MODEL_DIR)]);

const wasmFolders = [];
for (const set of WASM_SETS) wasmFolders.push(await copyWasmSet(set));

// The vision and audio NOTICE files are byte-identical, so one copy covers both.
// It sits outside the versioned folders so the Credits page can link a fixed path.
await copyFile(MEDIAPIPE_NOTICE_SRC, path.join(MEDIAPIPE_DIR, MEDIAPIPE_NOTICE_FILE));
console.log(`copy   ${MEDIAPIPE_NOTICE_FILE}`);
await removeStale(MEDIAPIPE_DIR, [...wasmFolders, MEDIAPIPE_NOTICE_FILE]);
