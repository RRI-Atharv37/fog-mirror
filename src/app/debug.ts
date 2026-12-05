import { isKiosk } from "./kiosk";
import { loadSettings, saveSettings } from "./settings";

const listeners = new Set<(on: boolean) => void>();
// An unattended installation must not inherit a debug flag saved by an earlier visit.
let debugOn = !isKiosk() && loadSettings().debug;

export function isDebug(): boolean {
  return debugOn;
}

/** `persist: false` keeps a one-off `?debug=1` from switching debug on for later visits. */
export function setDebug(on: boolean, { persist }: { persist: boolean }): void {
  if (on === debugOn) return;
  debugOn = on;
  if (persist) saveSettings({ debug: on });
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
  // Any visitor at a kiosk has a keyboard; the overlay and the context-loss key are for us.
  if (isKiosk()) return;
  if (event.key.toLowerCase() !== "d" || event.ctrlKey || event.metaKey || event.altKey) return;
  if (isTypingTarget(event.target)) return;
  setDebug(!debugOn, { persist: true });
});
