import { h } from "../dom";

export function renderFatal(root: HTMLElement, message: string, onRetry?: () => void): () => void {
  const screen = h("section", { class: "screen", role: "alert" }, h("p", {}, message));
  if (onRetry) {
    const retry = h("button", { type: "button", class: "primary" }, "Retry");
    // Opening a device takes a moment; a second click would open a second capture.
    retry.addEventListener("click", () => {
      retry.disabled = true;
      onRetry();
    });
    screen.append(retry);
  }
  root.append(screen);
  return () => screen.remove();
}
