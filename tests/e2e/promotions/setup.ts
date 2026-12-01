import { execSync } from 'node:child_process';
import { test } from '@playwright/test';

/*
 * F12's fixtures, once per run (playwright.config.ts `promotions-setup`): every campaign state,
 * the fixture codes and KBBQ5's uses (`npm run seed:promotions`, which clears its own rows first).
 * The read-only specs run at the design's three widths; the flows that change them run last.
 */

test('the promotions fixtures are in place', () => {
  execSync('npm run seed:promotions', { stdio: 'ignore', env: process.env, timeout: 150_000 });
});
