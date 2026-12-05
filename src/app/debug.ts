import { loadSettings, saveSettings } from "./settings";

const listeners = new Set<(on: boolean) => void>();
let debugOn = loadSettings().debug;

export function isDebug(): boolean {
  return debugOn;
}

export function setDebug(on: boolean): void {
  if (on === debugOn) return;
  debugOn = on;
  saveSettings({ debug: on });
  for (const cb of listeners) cb(on);
}

export function onDebugChange(cb: (on: boolean) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function debugLog(...args: unknown[]): void {
  if (debugOn) console.debug("[fog-mirror]", ...args);
}

function isTypingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}

window.addEventListener("keydown", (event) => {
  if (event.key.toLowerCase() !== "d" || event.ctrlKey || event.metaKey || event.altKey) return;
  if (isTypingTarget(event.target)) return;
  setDebug(!debugOn);
});
