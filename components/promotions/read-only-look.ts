/*
 * How a promotions control looks when it can't be pressed (F12 design 2.2, 2.14, 6.1: "the
 * role's buttons, disabled"). The demo admin's header actions stay focusable and in the tab
 * order with `aria-disabled`, so these classes give them the disabled look: half opacity, the
 * not-allowed cursor, no hover change, and a destructive outline in its neighbours' neutral
 * colours. They only apply while `aria-disabled` is set.
 */

const DISABLED = 'aria-disabled:cursor-not-allowed aria-disabled:opacity-50';

export const READ_ONLY_LOOK = {
  /** Arrows and other icon controls. */
  plain: DISABLED,
  /** An outline action: Pause, Duplicate. */
  outline: `${DISABLED} aria-disabled:hover:bg-background aria-disabled:hover:text-current`,
  /** A filled action: Resume, Switch on. */
  filled: `${DISABLED} aria-disabled:hover:bg-primary`,
  /**
   * End now, Switch off, Delete: red while they can be pressed, neutral once they can't. The word
   * and icon say what they do either way.
   */
  destructive: `border-destructive text-destructive hover:bg-tag-4-bg hover:text-destructive ${DISABLED} aria-disabled:border-border aria-disabled:text-current aria-disabled:hover:bg-background aria-disabled:hover:text-current`,
} as const;
