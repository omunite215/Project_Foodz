/*
 * F17: the "Show older notifications" cursor, `?before=<time>.<id>`. Paging is by
 * (created_at, id) descending, so notices inserted while someone pages never shift a page:
 * new ones sort before the first page, never into a later one.
 */

export interface Cursor {
  at: Date;
  id: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_LENGTH = 60;

export function encodeCursor(cursor: Cursor): string {
  return `${cursor.at.getTime().toString(36)}.${cursor.id}`;
}

/** The cursor in an address, or null for anything malformed (the page then shows the newest). */
export function decodeCursor(raw: string | null | undefined): Cursor | null {
  if (!raw || raw.length > MAX_LENGTH) return null;
  const dot = raw.indexOf('.');
  if (dot < 1) return null;
  const time = raw.slice(0, dot);
  const id = raw.slice(dot + 1).toLowerCase();
  if (!/^[0-9a-z]{1,12}$/.test(time) || !UUID.test(id)) return null;
  const ms = Number.parseInt(time, 36);
  if (!Number.isSafeInteger(ms) || ms <= 0) return null;
  return { at: new Date(ms), id };
}
