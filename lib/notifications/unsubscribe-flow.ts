/*
 * F17 §7.3 with the security review's L1: what the unsubscribe button's press leads to. The
 * page says "Done" only when the server said so, and never because of its own address: a
 * `?done=1` someone typed or kept from an earlier visit reads the list's real state again.
 */

/** The query the page gets after a press, from the action's answer. */
export function unsubscribeQuery(
  result:
    | {
        data?: { state: string } | undefined;
        serverError?: { code: string } | undefined;
      }
    | null
    | undefined,
): 'done=1' | 'limited=1' | 'error=1' | null {
  if (result?.serverError?.code === 'RATE_LIMITED') return 'limited=1';
  const state = result?.data?.state;
  if (state === 'done') return 'done=1';
  // A test or bad token: the page reads it again and says so.
  if (state === 'test' || state === 'bad') return null;
  return 'error=1';
}

/**
 * Whether the page shows "Done" for a list that is still on. Only a demo account's press does:
 * it changes nothing on purpose (contract 7.3). For everyone else the stored state decides.
 */
export const pressedReadsDone = (state: { demo: boolean }, pressed: boolean) =>
  pressed && state.demo;
