import { isDebug, onDebugChange } from "../app/debug";
import { h } from "./dom";

export class PerfHud {
  private readonly el: HTMLElement;
  private readonly unsubscribe: () => void;

  constructor(parent: HTMLElement) {
    this.el = parent.appendChild(h("pre", { class: "hud" }));
    this.el.hidden = !isDebug();
    this.unsubscribe = onDebugChange((on) => {
      this.el.hidden = !on;
    });
  }

  setLines(lines: string[]): void {
    this.el.textContent = lines.join("\n");
  }

  dispose(): void {
    this.unsubscribe();
    this.el.remove();
  }
}
