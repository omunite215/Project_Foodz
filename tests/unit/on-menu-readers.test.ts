import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * F12.5 §3 (H6): "on the menu" is one rule, `menu_items.on_menu`. Every read of `menu_items`
 * outside the menu admin's own module either applies it (`onMenuWhere` or `onMenu` in a Prisma
 * call, `on_menu` in a SQL query) or is listed here with the reason it reads every dish.
 */

const ROOTS = ['server', 'lib'];
const SKIPPED = ['server/db/generated/', 'server/modules/dishes/'];

/** Reads that rightly see every dish, by file and function. */
const EVERY_DISH: Record<string, string> = {
  'server/modules/ratings/repo.ts orderDishes':
    "a delivered order is rated whatever its dishes are now; only the dish's picture is read (§9.7)",
  'server/modules/ratings/repo.ts findStaffRating':
    'a rating keeps its dish whatever its state; staff read and moderate it (§9.7)',
  'server/modules/ratings/repo.ts orderRatingRecords':
    "an order's ratings, whatever its dishes are now (§9.7)",
  'server/modules/ratings/repo.ts ratingsForExport':
    "a customer's own data export lists every rating she gave (§9.7)",
  'server/modules/reviews/repo.ts listShared':
    "staff moderate a shared review whatever its dish's state now; only the dish's title is read (F14)",
  'server/modules/analytics/repo.ts dishFacts':
    'the overview counts what sold in the range, whatever each dish is now (F16 dish table)',
};

const READS =
  /\.menuItem\.(findMany|findFirst|findFirstOrThrow|findUnique|findUniqueOrThrow|count|groupBy|aggregate)\(/g;
const SQL_READS = /\b(FROM|JOIN)\s+"?menu_items"?(?![\w"])/gi;

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(
      (entry) => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts'),
    )
    .map((entry) => relative('.', join(entry.parentPath, entry.name)).split(sep).join('/'))
    .filter((file) => !SKIPPED.some((skip) => file.startsWith(skip)));
}

/** The text of the call's arguments, from its opening parenthesis to the one that closes it. */
function callArguments(text: string, open: number): string {
  let depth = 0;
  for (let at = open; at < text.length; at += 1) {
    if (text[at] === '(') depth += 1;
    if (text[at] === ')') depth -= 1;
    if (depth === 0) return text.slice(open, at + 1);
  }
  return text.slice(open);
}

/** The tagged template a SQL fragment sits in. */
function templateAround(text: string, at: number): string {
  const start = text.lastIndexOf('`', at);
  const end = text.indexOf('`', at);
  return text.slice(start, end === -1 ? undefined : end);
}

/** The nearest function declared above a point, by name. */
function functionAt(text: string, at: number): string {
  const before = text.slice(0, at);
  const names = [
    ...before.matchAll(
      /(?:function\s+(\w+)|(?:const|let)\s+(\w+)\s*=\s*(?:async\s*)?\(|(\w+)\s*\([^)]*\)\s*\{)/g,
    ),
  ];
  const last = names.at(-1);
  return last ? (last[1] ?? last[2] ?? last[3] ?? '?') : '?';
}

interface Read {
  where: string;
  ruled: boolean;
}

function readsIn(file: string): Read[] {
  const text = readFileSync(file, 'utf8');
  const prisma = [...text.matchAll(READS)].map((match) => {
    const open = match.index + match[0].length - 1;
    return {
      where: `${file} ${functionAt(text, match.index)}`,
      ruled: /\bonMenu(Where)?\b/.test(callArguments(text, open)),
    };
  });
  const sql = [...text.matchAll(SQL_READS)].map((match) => ({
    where: `${file} ${functionAt(text, match.index)}`,
    ruled: /\bon_menu\b/.test(templateAround(text, match.index)),
  }));
  return [...prisma, ...sql];
}

describe('readers of menu_items (F12.5 §3)', () => {
  // It reads every server file: under a full verify the default 5 seconds can run out.
  const reads = ROOTS.flatMap(filesUnder).flatMap(readsIn);

  it('finds the readers it scans for', { timeout: 30_000 }, () => {
    expect(reads.filter((read) => read.ruled).length).toBeGreaterThanOrEqual(10);
  });

  it('applies the rule, or lists why a reader sees every dish', { timeout: 30_000 }, () => {
    const unruled = reads.filter((read) => !read.ruled && !(read.where in EVERY_DISH));
    expect(unruled.map((read) => read.where)).toEqual([]);
  });

  it('lists no reader that has gone or now applies the rule', { timeout: 30_000 }, () => {
    const listed = new Set(reads.filter((read) => !read.ruled).map((read) => read.where));
    expect(Object.keys(EVERY_DISH).filter((where) => !listed.has(where))).toEqual([]);
  });
});
