import { saveSettings, type Settings } from "../app/settings";
import type { BreathMode } from "../breath/breathFusion";
import { h } from "./dom";
import { SettingsPanel, type SettingsRow } from "./settingsPanel";

const IDLE_HIDE_MS = 3000;
const BRUSH_MIN = 0.01;
const BRUSH_MAX = 0.06;
const BRUSH_STEP = 0.002;
const RECORD_CLOCK_MS = 250;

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
  onCapture(): void;
  onRecord(): void;
  onTimelapse(): void;
  recordSupported: boolean;
  onSetting(patch: Partial<Settings>): void;
  settingsRows: SettingsRow[];
}

export class Toolbar {
  private readonly el: HTMLElement;
  private hideTimer = 0;
  private readonly slider: HTMLInputElement;
  private readonly auto: HTMLInputElement;
  private readonly badge: HTMLElement;
  private readonly panel: SettingsPanel;
  private readonly recordButton: HTMLButtonElement;
  private recordTimer = 0;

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

    const recordButton = h(
      "button",
      {
        type: "button",
        disabled: !handlers.recordSupported,
        title: handlers.recordSupported ? "" : "Video recording isn't supported in this browser.",
        on: { click: () => handlers.onRecord() },
      },
      "Record",
    );
    this.recordButton = recordButton;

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
        h("button", { type: "button", on: { click: () => handlers.onCapture() } }, "Capture"),
        recordButton,
        h("button", { type: "button", on: { click: () => handlers.onTimelapse() } }, "Time-lapse"),
        settingsButton,
        badge,
      ),
    );
    this.panel = new SettingsPanel(settingsButton, handlers.settingsRows, (patch) => {
      saveSettings(patch);
      handlers.onSetting(patch);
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

  /** Pass the elapsed-time source while recording, null when idle. */
  setRecording(elapsedMs: (() => number) | null): void {
    window.clearInterval(this.recordTimer);
    if (elapsedMs === null) {
      this.recordButton.replaceChildren("Record");
      return;
    }
    const dot = h("span", { class: "rec-dot" });
    const time = h("span", {}, "0:00");
    this.recordButton.replaceChildren(dot, time, " Stop");
    this.recordTimer = window.setInterval(() => {
      const total = Math.floor(elapsedMs() / 1000);
      time.textContent = `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
    }, RECORD_CLOCK_MS);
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
    window.clearInterval(this.recordTimer);
    document.removeEventListener("pointermove", this.wake);
    this.panel.dispose();
    this.el.remove();
  }
}
