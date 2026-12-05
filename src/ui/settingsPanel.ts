import { loadSettings, type Settings } from "../app/settings";
import { h } from "./dom";

export interface SettingsRow {
  id: keyof Settings;
  label: string;
  kind: "switch";
}

export class SettingsPanel {
  private readonly el: HTMLElement;
  private readonly anchor: HTMLElement;
  private isOpen = false;

  constructor(
    anchor: HTMLElement,
    rows: SettingsRow[],
    onChange: (patch: Partial<Settings>) => void,
  ) {
    this.anchor = anchor;
    const current = loadSettings();
    const items = rows.map((row) => {
      const box = h("input", {
        type: "checkbox",
        role: "switch",
        checked: current[row.id] === true,
        on: { change: () => onChange({ [row.id]: box.checked }) },
      });
      return h("label", { class: "settings-row" }, box, row.label);
    });
    this.el = h(
      "div",
      { class: "settings-panel", role: "dialog", ariaLabel: "Settings", hidden: true },
      ...items,
    );
    anchor.after(this.el);
  }

  open(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    this.el.hidden = false;
    document.addEventListener("keydown", this.onKeyDown);
    document.addEventListener("pointerdown", this.onPointerDown);
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.el.hidden = true;
    document.removeEventListener("keydown", this.onKeyDown);
    document.removeEventListener("pointerdown", this.onPointerDown);
    this.anchor.focus();
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") this.close();
  };

  private readonly onPointerDown = (event: PointerEvent): void => {
    const target = event.target;
    if (target instanceof Node && !this.el.contains(target) && !this.anchor.contains(target)) {
      this.close();
    }
  };

  dispose(): void {
    this.isOpen = false;
    document.removeEventListener("keydown", this.onKeyDown);
    document.removeEventListener("pointerdown", this.onPointerDown);
    this.el.remove();
  }
}
