/*
 * A full-viewport cover drawn inside the page's tree (the partner ban screen, the customer's
 * signed-out notice): everything outside it becomes inert, so Tab and a screen reader stay in
 * the cover (WCAG 2.4.3, 2.4.11). Returns the undo.
 */
export function inertOutside(cover: Element, hide = false): () => void {
  const touched: { element: HTMLElement; inert: boolean; hidden: HTMLElement['hidden'] }[] = [];
  let node: Element | null = cover;
  while (node && node !== document.body) {
    const parent: Element | null = node.parentElement;
    if (!parent) break;
    for (const sibling of parent.children) {
      if (sibling === node || !(sibling instanceof HTMLElement)) continue;
      if (sibling.tagName === 'SCRIPT' || sibling.tagName === 'STYLE') continue;
      touched.push({ element: sibling, inert: sibling.inert, hidden: sibling.hidden });
      sibling.inert = true;
      if (hide) sibling.hidden = true;
    }
    node = parent;
  }
  return () => {
    for (const { element, inert, hidden } of touched) {
      element.inert = inert;
      element.hidden = hidden;
    }
  };
}
