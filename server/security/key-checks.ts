/** The secrets that must never be the same value: a shared key would let one leak open both. */
export const DISTINCT_KEYS = [
  'FIELD_ENCRYPTION_KEY',
  'ID_NUMBER_HASH_KEY',
  'EMAIL_ADDRESS_HASH_KEY',
  'UNSUBSCRIBE_TOKEN_KEY',
  'UNSUBSCRIBE_TOKEN_KEY_PREVIOUS',
] as const;

/**
 * The field encryption key, the ID number hash key (F6 B4), the email address hash key and the
 * unsubscribe keys (F17) are all different secrets. Checked at server start and before each
 * use. Keys that aren't set are left to their own checks.
 */
export function hashKeyDistinct(env: Record<string, string | undefined>): boolean {
  const set = DISTINCT_KEYS.flatMap((name) => {
    const value = env[name];
    return value ? [Buffer.from(value, 'base64').toString('hex')] : [];
  });
  return new Set(set).size === set.length;
}
