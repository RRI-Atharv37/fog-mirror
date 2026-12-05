const FLASH_MS = 150;

export function flashScreen(): void {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const el = document.createElement("div");
  el.className = "capture-flash";
  document.body.append(el);
  window.setTimeout(() => el.remove(), FLASH_MS);
}
