import { h } from "../dom";

export function renderFatal(root: HTMLElement, message: string, onRetry?: () => void): () => void {
  const screen = h("section", { class: "screen", role: "alert" }, h("p", {}, message));
  if (onRetry) {
    screen.append(
      h("button", { type: "button", class: "primary", on: { click: onRetry } }, "Retry"),
    );
  }
  root.append(screen);
  return () => screen.remove();
}
