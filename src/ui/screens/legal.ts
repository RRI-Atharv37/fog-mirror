import { marked } from "marked";
import privacy from "../../../legal/PRIVACY.md?raw";
import cookies from "../../../legal/COOKIES.md?raw";
import terms from "../../../legal/TERMS.md?raw";
import credits from "../../../THIRD_PARTY_NOTICES.md?raw";
import { h } from "../dom";

export type LegalPage = "privacy" | "cookies" | "terms" | "credits";

const SOURCES: Record<LegalPage, string> = { privacy, cookies, terms, credits };

export function renderLegal(root: HTMLElement, page: LegalPage, onClose: () => void): () => void {
  const article = h("article");
  // Source is our own bundled Markdown, not user input.
  article.innerHTML = marked.parse(SOURCES[page], { async: false });
  const close = h("button", { type: "button", class: "close", on: { click: onClose } }, "Close");
  const overlay = h("div", { class: "overlay", role: "dialog", ariaModal: "true" }, close, article);
  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") onClose();
  };
  document.addEventListener("keydown", onKeydown);
  root.append(overlay);

  const heading = article.querySelector("h1, h2");
  if (heading instanceof HTMLElement) {
    heading.tabIndex = -1;
    heading.focus();
  }
  return () => {
    document.removeEventListener("keydown", onKeydown);
    overlay.remove();
  };
}
