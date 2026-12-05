import type { SceneId } from "../../app/settings";
import { h } from "../dom";

const SCENES: { id: SceneId; title: string; blurb: string }[] = [
  {
    id: "breath",
    title: "Breath",
    blurb: "The mirror starts clear. Breathe on it to fog it, then write.",
  },
  {
    id: "shower",
    title: "Shower",
    blurb: "The mirror starts steamed up. Wipe it and write; the steam keeps coming back.",
  },
];

// onCancel is given when the screen is an overlay over a running mirror.
export function renderSceneSelect(
  root: HTMLElement,
  onPick: (s: SceneId) => void,
  onCancel?: () => void,
): () => void {
  const cards = h("div", { class: "scene-cards" });
  for (const scene of SCENES) {
    cards.append(
      h(
        "button",
        { type: "button", class: "scene-card", on: { click: () => onPick(scene.id) } },
        h("strong", {}, scene.title),
        scene.blurb,
      ),
    );
  }
  const screen = h("section", { class: "screen" }, h("h1", {}, "Choose a scene"), cards);
  root.append(screen);
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") onCancel?.();
  };
  if (onCancel) window.addEventListener("keydown", onKeyDown);
  cards.querySelector("button")?.focus();
  return () => {
    window.removeEventListener("keydown", onKeyDown);
    screen.remove();
  };
}
