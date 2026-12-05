import { saveSettings, type Settings } from "../app/settings";
import type { BreathMode } from "../breath/breathFusion";
import { h } from "./dom";
import { SettingsPanel, type SettingsRow } from "./settingsPanel";

const IDLE_HIDE_MS = 3000;
const BRUSH_MIN = 0.01;
const BRUSH_MAX = 0.06;
const BRUSH_STEP = 0.002;

const BREATH_BADGE: Record<BreathMode, string> = {
  av: "Mic + face",
  audioOnly: "Mic only",
  visionOnly: "Lips only",
  none: "No breath input",
};

export interface ToolbarHandlers {
  onScene(): void;
  onCleanGlass(): void;
  onBrush(size: number, auto: boolean): void;
  settingsRows: SettingsRow[];
}

export class Toolbar {
  private readonly el: HTMLElement;
  private hideTimer = 0;
  private readonly slider: HTMLInputElement;
  private readonly auto: HTMLInputElement;
  private readonly badge: HTMLElement;
  private readonly panel: SettingsPanel;

  constructor(parent: HTMLElement, settings: Settings, handlers: ToolbarHandlers) {
    const slider = h("input", {
      type: "range",
      id: "toolbar-brush",
      min: String(BRUSH_MIN),
      max: String(BRUSH_MAX),
      step: String(BRUSH_STEP),
      value: String(settings.brushSize),
    });
    const auto = h("input", { type: "checkbox", id: "toolbar-auto", checked: settings.brushAuto });
    const brushChanged = (): void => {
      const size = Number(slider.value);
      saveSettings({ brushSize: size, brushAuto: auto.checked });
      handlers.onBrush(size, auto.checked);
    };
    // While Auto is on the slider only displays the live size.
    const syncDisabled = (): void => {
      slider.disabled = auto.checked;
    };
    slider.addEventListener("input", brushChanged);
    auto.addEventListener("change", () => {
      syncDisabled();
      brushChanged();
    });
    syncDisabled();
    const badge = h("span", { class: "toolbar-badge", role: "status" }, BREATH_BADGE.none);
    this.badge = badge;
    this.slider = slider;
    this.auto = auto;

    const settingsButton = h(
      "button",
      { type: "button", on: { click: () => this.panel.toggle() } },
      "Settings",
    );

    this.el = parent.appendChild(
      h(
        "div",
        { class: "toolbar", role: "toolbar", ariaLabel: "Mirror controls" },
        h("button", { type: "button", on: { click: () => handlers.onScene() } }, "Scene"),
        h(
          "button",
          { type: "button", on: { click: () => handlers.onCleanGlass() } },
          "Clean the glass",
        ),
        h("label", { htmlFor: "toolbar-brush" }, "Brush"),
        slider,
        h("label", { htmlFor: "toolbar-auto" }, auto, "Auto"),
        settingsButton,
        badge,
      ),
    );
    this.panel = new SettingsPanel(settingsButton, handlers.settingsRows, (patch) => {
      saveSettings(patch);
    });
    document.addEventListener("pointermove", this.wake);
    this.el.addEventListener("focusin", this.wake);
    this.wake();
  }

  showAutoBrush(radius: number): void {
    if (this.auto.checked) this.slider.value = String(radius);
  }

  setBreathMode(mode: BreathMode): void {
    this.badge.textContent = BREATH_BADGE[mode];
  }

  private readonly wake = (): void => {
    this.el.classList.remove("toolbar-hidden");
    window.clearTimeout(this.hideTimer);
    this.hideTimer = window.setTimeout(() => {
      // Keyboard users keep the bar while a control has focus.
      if (!this.el.contains(document.activeElement)) this.el.classList.add("toolbar-hidden");
    }, IDLE_HIDE_MS);
  };

  dispose(): void {
    window.clearTimeout(this.hideTimer);
    document.removeEventListener("pointermove", this.wake);
    this.panel.dispose();
    this.el.remove();
  }
}
