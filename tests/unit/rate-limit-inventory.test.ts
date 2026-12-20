import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { POLICY_KEYS, rateLimitTable, windowText } from '@/server/security/rate-limit-inventory';

/*
 * F19 2.1 (S H8): the README's rate-limit table is the code's. A limit added without a key, or a
 * table left behind after a change, fails here. To rewrite the table after changing a limit:
 *   UPDATE_RATE_LIMITS=1 npx vitest run --project unit tests/unit/rate-limit-inventory.test.ts
 *   npx oxfmt README.md
 */

vi.mock('@/server/redis', () => ({ redis: {}, waitUntilReady: async () => {} }));

const { POLICIES } = await import('@/server/security/rate-limit');

const README = path.join(import.meta.dirname, '../../README.md');
const START = '<!-- rate-limits:start -->';
const END = '<!-- rate-limits:end -->';

/** The formatter pads table cells to line up; the padding is not part of the table. */
const unpadded = (markdown: string) =>
  markdown
    .trim()
    .split('\n')
    .map((line) =>
      line.startsWith('|')
        ? line
            .replaceAll(/ *\| */g, ' | ')
            .replaceAll(/-{3,}/g, '---')
            .trim()
        : line,
    )
    .join('\n');

function readmeBlock() {
  const text = readFileSync(README, 'utf8');
  const start = text.indexOf(START);
  const end = text.indexOf(END);
  expect(start, `README.md needs the ${START} and ${END} markers`).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return { text, start: start + START.length, end };
}

describe('rate-limit inventory', () => {
  it('names what every limit counts per, and nothing else', () => {
    expect(Object.keys(POLICY_KEYS).toSorted()).toEqual(Object.keys(POLICIES).toSorted());
  });

  it('writes windows the short way', () => {
    expect([2, 60, 900, 3600, 86_400].map(windowText)).toEqual([
      '2 s',
      '1 min',
      '15 min',
      '1 h',
      '24 h',
    ]);
  });

  it('the README table matches the limits', () => {
    const table = rateLimitTable(POLICIES);
    const block = readmeBlock();
    if (process.env.UPDATE_RATE_LIMITS === '1') {
      const text = `${block.text.slice(0, block.start)}\n\n${table}\n\n${block.text.slice(block.end)}`;
      writeFileSync(README, text);
    }
    const { text, start, end } = readmeBlock();
    expect(unpadded(text.slice(start, end))).toBe(unpadded(table));
    for (const name of Object.keys(POLICIES)) expect(table).toContain(`| \`${name}\` |`);
  });
});
