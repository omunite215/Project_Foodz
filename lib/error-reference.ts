/**
 * The reference shown on the "Something went wrong" page: the digest Next gives an error thrown
 * on the server, which the server's log line carries too, so support can find the failure from
 * what the customer reads out. Errors thrown in the browser have none, and anything that doesn't
 * look like a digest is never shown.
 */
export function errorReference(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('digest' in error)) return null;
  const { digest } = error;
  return typeof digest === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(digest) ? digest : null;
}
