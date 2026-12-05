import { isKiosk } from "../app/kiosk";
import { h } from "./dom";

interface HintOptions {
  durationMs?: number;
  action?: { label: string; run: () => void };
}

interface ActiveHint {
  el: HTMLElement;
  timer: number | null;
}

const active = new Map<string, ActiveHint>();
let container: HTMLElement | null = null;

function getContainer(): HTMLElement {
  container ??= document.body.appendChild(h("div", { class: "hint-stack", ariaLive: "polite" }));
  return container;
}

export function hideHint(id: string): void {
  const hint = active.get(id);
  if (!hint) return;
  if (hint.timer !== null) window.clearTimeout(hint.timer);
  hint.el.remove();
  active.delete(id);
}

export function showHint(id: string, text: string, opts: HintOptions = {}): void {
  // Nobody at an installation can act on a hint; fatal screens are separate.
  if (isKiosk()) return;
  hideHint(id);
  const el = h("div", { class: "hint" }, h("span", {}, text));
  if (opts.action) {
    const { label, run } = opts.action;
    el.append(h("button", { type: "button", on: { click: run } }, label));
  }
  getContainer().append(el);
  const timer =
    opts.durationMs === undefined ? null : window.setTimeout(() => hideHint(id), opts.durationMs);
  active.set(id, { el, timer });
}
