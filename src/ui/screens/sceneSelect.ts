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

export function renderSceneSelect(root: HTMLElement, onPick: (s: SceneId) => void): () => void {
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
  cards.querySelector("button")?.focus();
  return () => screen.remove();
}
