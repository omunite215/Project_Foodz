import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * F8 (design 2.12, A51.3, open item 7): F7's interim deliver screen and its delivered notice
 * are gone. No component, route or string from them remains.
 */

const ROOTS = ['components', 'app', 'lib'];
const GONE = [
  'Foodz support will mark it delivered.',
  "You're waiting for orders again.",
  'InterimDeliver',
  'DeliveryDock',
  'OpenInMapsLink',
];

/** One directory listing per folder (no stat per file), so a busy machine walks it quickly. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(ts|tsx)$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));
}

describe("F7's interim deliver screen", () => {
  // It reads every source file: under a full verify the default 5 seconds can run out.
  it('leaves nothing behind', { timeout: 30_000 }, () => {
    const found = ROOTS.flatMap(filesUnder).flatMap((file) => {
      const text = readFileSync(file, 'utf8');
      return GONE.filter((needle) => text.includes(needle)).map((needle) => `${file}: ${needle}`);
    });
    expect(found).toEqual([]);
  });
});
