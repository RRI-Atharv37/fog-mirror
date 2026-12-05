type Props<K extends keyof HTMLElementTagNameMap> = Partial<HTMLElementTagNameMap[K]> & {
  class?: string;
  on?: Record<string, EventListener>;
};

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props<K> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  const { class: className, on, ...rest } = props;
  Object.assign(el, rest);
  if (className) el.className = className;
  if (on) {
    for (const [type, listener] of Object.entries(on)) el.addEventListener(type, listener);
  }
  el.append(...children);
  return el;
}
