import { saveSettings, type Settings } from "../../app/settings";
import { h } from "../dom";

const SOURCE_URL = "https://github.com/[GITHUB-USERNAME]/fog-mirror";

const LINKS: [label: string, href: string][] = [
  ["Privacy", "#/privacy"],
  ["Cookies", "#/cookies"],
  ["Terms", "#/terms"],
  ["Credits", "#/credits"],
];

export function renderLanding(
  root: HTMLElement,
  opts: { settings: Settings; onStart: () => void },
): () => void {
  const mic = h("input", {
    type: "checkbox",
    checked: opts.settings.micEnabled,
    on: { change: () => saveSettings({ micEnabled: mic.checked }) },
  });
  const nav = h("nav", { ariaLabel: "Legal and source" });
  for (const [label, href] of LINKS) nav.append(h("a", { href }, label), " · ");
  nav.append(h("a", { href: SOURCE_URL, target: "_blank", rel: "noopener noreferrer" }, "Source"));

  const start = h(
    "button",
    { type: "button", class: "primary", on: { click: opts.onStart } },
    "Start",
  );
  const screen = h(
    "section",
    { class: "screen" },
    h("h1", {}, "Fog Mirror"),
    h("p", {}, "Breathe on your webcam mirror to fog it, then write in the fog with your finger."),
    h(
      "p",
      { class: "note" },
      "Everything runs in your browser. Your camera and microphone never leave this device.",
    ),
    h("label", {}, mic, "Use the microphone to detect breath (recommended)"),
    start,
    nav,
  );
  root.append(screen);
  start.focus();
  return () => screen.remove();
}
