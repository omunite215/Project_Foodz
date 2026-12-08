import { describe, expect, it } from 'vitest';
import { heldRows, movedIds } from './held-rows';

interface Row {
  id: string;
  status: string;
}
const row = (id: string, status = 'live'): Row => ({ id, status });
const id = (item: Row) => item.id;

describe('rows across a refresh (design 1.10)', () => {
  it('keeps every row where it stood with its new values, and one that left its tab', () => {
    const held = [row('kbbq'), row('noodle', 'paused'), row('first')];
    const fresh = [row('first', 'paused'), row('kbbq')];
    expect(heldRows(held, fresh, id, { addNew: false })).toEqual([
      row('kbbq'),
      row('noodle', 'paused'),
      row('first', 'paused'),
    ]);
  });

  it('brings a new row in where the server places it (N1)', () => {
    const held = [row('kbbq'), row('first')];
    const fresh = [row('thai'), row('kbbq'), row('lunar'), row('first'), row('free')];
    expect(heldRows(held, fresh, id, { addNew: true }).map(id)).toEqual([
      'thai',
      'kbbq',
      'lunar',
      'first',
      'free',
    ]);
  });

  it('leaves a new row out when the list doesn’t take them', () => {
    expect(heldRows([row('kbbq')], [row('thai'), row('kbbq')], id, { addNew: false })).toEqual([
      row('kbbq'),
    ]);
  });

  it('names the rows on screen the last answer no longer holds (M4)', () => {
    expect(movedIds([row('kbbq'), row('noodle'), row('first')], [row('first')])).toEqual([
      'kbbq',
      'noodle',
    ]);
    expect(movedIds([row('kbbq')], [row('kbbq')])).toEqual([]);
  });
});
