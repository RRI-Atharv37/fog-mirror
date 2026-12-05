import { loadSettings, type Settings, type TierId } from "../app/settings";
import { h } from "./dom";

export type SettingsRow =
  | { id: keyof Settings; label: string; kind: "switch" }
  | {
      id: "tierOverride";
      label: string;
      kind: "select";
      options: { label: string; value: TierId | null }[];
    };

export class SettingsPanel {
  private readonly el: HTMLElement;
  private readonly anchor: HTMLElement;
  private isOpen = false;
  private readonly boxes: [keyof Settings, HTMLInputElement][] = [];

  constructor(
    anchor: HTMLElement,
    rows: SettingsRow[],
    onChange: (patch: Partial<Settings>) => void,
  ) {
    this.anchor = anchor;
    const current = loadSettings();
    const items = rows.map((row) => {
      if (row.kind === "select") {
        const selected = row.options.findIndex((o) => o.value === current[row.id]);
        const select = h(
          "select",
          {
            on: {
              change: () => {
                const option = row.options[select.selectedIndex];
                if (option) onChange({ [row.id]: option.value });
              },
            },
          },
          ...row.options.map((o, i) =>
            h("option", { value: String(i), selected: i === selected }, o.label),
          ),
        );
        return h("label", { class: "settings-row" }, row.label, select);
      }
      const box = h("input", {
        type: "checkbox",
        role: "switch",
        checked: current[row.id] === true,
        on: { change: () => onChange({ [row.id]: box.checked }) },
      });
      this.boxes.push([row.id, box]);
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
    // A switch can be reverted behind the panel's back (the ML detector failing to load).
    const current = loadSettings();
    for (const [id, box] of this.boxes) box.checked = current[id] === true;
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
