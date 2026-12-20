import type { AuditEntry } from './repo';

/** The database's limit on an entry's data (check `audit_logs_data_shape`), in bytes. */
export const AUDIT_DATA_MAX_BYTES = 8192;
const KEPT_KEYS = 50;
const KEY_CHARS = 64;

type Json = NonNullable<AuditEntry['data']>;
type JsonObject = Exclude<Json, string | number | boolean | readonly unknown[]>;

const isObject = (value: Json): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Bytes of the value as an indented copy: never fewer than the text Postgres measures for the
 * check (it puts one space after each `:` and `,`; the copy puts a line break and indent there).
 */
const sizeOf = (value: Json) => new TextEncoder().encode(JSON.stringify(value, null, 1)).length;

/**
 * An entry's data, shaped to pass the database's check so an oversized entry never rolls back
 * the action it records (F18 security review L5). An object within 8 KB is kept as it is;
 * another value is wrapped as `{ value }`; anything over the line keeps only its first key
 * names, marked `truncated`.
 */
export function fitAuditData(data: Json | undefined): {
  data: Json | undefined;
  truncated: boolean;
  bytes: number;
} {
  if (data === undefined) return { data, truncated: false, bytes: 0 };
  const shaped: JsonObject = isObject(data) ? data : { value: data };
  const bytes = sizeOf(shaped);
  if (bytes <= AUDIT_DATA_MAX_BYTES) return { data: shaped, truncated: false, bytes };
  const keys = isObject(data)
    ? Object.keys(data)
        .slice(0, KEPT_KEYS)
        .map((key) => key.slice(0, KEY_CHARS))
    : [];
  return { data: { truncated: true, keys }, truncated: true, bytes };
}
