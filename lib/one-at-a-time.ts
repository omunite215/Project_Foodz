/**
 * Wraps an async call so that a call made while the last one is still out is skipped, not queued.
 *
 * For pollers that call Server Actions on a timer. Next runs a page's actions one after another,
 * so a tick sent while a slow answer is still out waits behind it. Under load the line grows, each
 * call passes callAction's 15-second limit counting its wait, and every answer is dropped as late,
 * even the one saying the order went through.
 */
export function oneAtATime<T>(run: () => Promise<T>): () => Promise<T | undefined> {
  let out = false;
  return async () => {
    if (out) return undefined;
    out = true;
    try {
      return await run();
    } finally {
      out = false;
    }
  };
}
