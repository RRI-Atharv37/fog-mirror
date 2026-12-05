import privacy from "../../../legal/PRIVACY.md?legal";
import cookies from "../../../legal/COOKIES.md?legal";
import terms from "../../../legal/TERMS.md?legal";
import credits from "../../../THIRD_PARTY_NOTICES.md?legal";
import { h } from "../dom";

export type LegalPage = "privacy" | "cookies" | "terms" | "credits";

const PAGES: Record<LegalPage, string> = { privacy, cookies, terms, credits };

export function renderLegal(root: HTMLElement, page: LegalPage, onClose: () => void): () => void {
  const article = h("article");
  // HTML is generated from our Markdown at build time with raw HTML removed (see vite.config.ts).
  article.innerHTML = PAGES[page];
  // Leaving the page would end the camera session; "#/..." links navigate inside the app.
  for (const link of article.querySelectorAll("a")) {
    if (link.getAttribute("href")?.startsWith("#")) continue;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  }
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
