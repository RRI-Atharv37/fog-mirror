import { saveSettings, type Settings } from "../app/settings";
import { h } from "./dom";

const IDLE_HIDE_MS = 3000;
const BRUSH_MIN = 0.01;
const BRUSH_MAX = 0.06;
const BRUSH_STEP = 0.002;

export interface ToolbarHandlers {
  onScene(): void;
  onCleanGlass(): void;
  onBrush(size: number, auto: boolean): void;
}

export class Toolbar {
  private readonly el: HTMLElement;
  private hideTimer = 0;
  private readonly slider: HTMLInputElement;
  private readonly auto: HTMLInputElement;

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
    this.slider = slider;
    this.auto = auto;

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
      ),
    );
    document.addEventListener("pointermove", this.wake);
    this.el.addEventListener("focusin", this.wake);
    this.wake();
  }

  showAutoBrush(radius: number): void {
    if (this.auto.checked) this.slider.value = String(radius);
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
    this.el.remove();
  }
}
