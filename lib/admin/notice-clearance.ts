/*
 * Keeping a list row clear of the board notices (F12 design 3.1): after a row's Pause, End now or
 * Switch off, its inline Undo sits right after the control that acted, so the notice stack must
 * not cover it. Pure, so the arithmetic is tested apart from the page.
 */

export interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

const GAP_PX = 16;

/**
 * How far to scroll the page down (px) so `target` ends `gap` above the notice stack; 0 when the
 * stack doesn't cover it. The row's top never goes above `topInset` (the top bar), so a row too
 * tall for the room left keeps its start in view.
 */
export function scrollToClear(
  target: Box,
  stack: Box,
  { gap = GAP_PX, topInset = 0 }: { gap?: number; topInset?: number } = {},
): number {
  if (stack.bottom <= stack.top) return 0;
  const besides = target.right <= stack.left || target.left >= stack.right;
  const clear = target.bottom <= stack.top - gap || target.top >= stack.bottom;
  if (besides || clear) return 0;
  const wanted = target.bottom - (stack.top - gap);
  return Math.max(0, Math.min(wanted, target.top - topInset));
}
