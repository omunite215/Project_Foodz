/**
 * The ID number hash key and the field encryption key are never the same secret (F6 B4): a
 * shared key would let one leak open both. Checked at server start and before each hash.
 */
export function hashKeyDistinct(env: Record<string, string | undefined>): boolean {
  const hash = env.ID_NUMBER_HASH_KEY;
  const field = env.FIELD_ENCRYPTION_KEY;
  return !hash || !field || Buffer.from(hash, 'base64').compare(Buffer.from(field, 'base64')) !== 0;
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
