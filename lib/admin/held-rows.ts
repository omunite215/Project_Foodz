/*
 * A list's rows across a refresh of the same query (F12 design 1.10): every row stays where it
 * stood and takes its new values; a row the refresh no longer holds stays too, until the next
 * search, filter, sort or page; a row new to the query comes in where the server places it.
 */

/** The rows on screen after a refresh. */
export function heldRows<R>(
  held: readonly R[],
  fresh: readonly R[],
  rowId: (row: R) => string,
  { addNew }: { addNew: boolean },
): R[] {
  const freshById = new Map(fresh.map((row) => [rowId(row), row]));
  const rows = held.map((row) => freshById.get(rowId(row)) ?? row);
  if (!addNew) return rows;
  const heldIds = new Set(held.map(rowId));
  // Each new row goes after the row the server gives just before it (the top when none).
  let after = -1;
  for (const row of fresh) {
    const id = rowId(row);
    if (heldIds.has(id)) {
      after = rows.findIndex((item) => rowId(item) === id);
      continue;
    }
    rows.splice(after + 1, 0, row);
    after += 1;
  }
  return rows;
}

/** The rows on screen that the list's last answer no longer holds: they changed tab. */
export function movedIds(
  shown: readonly { id: string }[],
  latest: readonly { id: string }[],
): string[] {
  const fresh = new Set(latest.map((row) => row.id));
  return shown.filter((row) => !fresh.has(row.id)).map((row) => row.id);
}
