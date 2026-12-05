// The wasm folders carry the installed package version so a runtime upgrade gets new URLs.
// vite.config.ts reads the version from node_modules, the same place scripts/fetch-assets.mjs
// names the folders from, so the two cannot disagree.
export const VISION_WASM_BASE = `/mediapipe/vision-${__VISION_WASM_VERSION__}`;
export const AUDIO_WASM_BASE = `/mediapipe/audio-${__AUDIO_WASM_VERSION__}`;

// Keep in step with MODEL_DIR in scripts/fetch-assets.mjs.
const MODEL_DIR = "/models/v1";
export const HAND_MODEL = `${MODEL_DIR}/hand_landmarker.task`;
export const FACE_MODEL = `${MODEL_DIR}/face_landmarker.task`;
export const YAMNET_MODEL = `${MODEL_DIR}/yamnet.tflite`;
