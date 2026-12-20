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

/**
 * F14 §3.2: the contact hash key, when set, is neither of the two keys above, so one leak never
 * opens another. Unset is fine: the contact hashes then derive their own key from the field key.
 */
export function contactKeyDistinct(env: Record<string, string | undefined>): boolean {
  const contact = env.CONTACT_HASH_KEY;
  if (!contact) return true;
  const mine = Buffer.from(contact, 'base64');
  return [env.FIELD_ENCRYPTION_KEY, env.ID_NUMBER_HASH_KEY].every(
    (other) => !other || mine.compare(Buffer.from(other, 'base64')) !== 0,
  );
}
