import { execSync } from 'node:child_process';
import { test } from '@playwright/test';

/*
 * F12.5's fixtures, once per run (playwright.config.ts `menu-setup`): Mango Sticky Rice hidden
 * and sold out, Copy of Kimchi as a draft, S4301 to S4303 and Naengmyeon sold out for days
 * (`npm run seed:menu-admin`, after the seed, `seed:users` and `seed:support`). The read-only
 * specs run at the design's three widths; the flows that change dishes run last.
 */

test('the menu admin fixtures are in place', () => {
  for (const script of ['seed:users', 'seed:support', 'seed:menu-admin']) {
    execSync(`npm run ${script}`, { stdio: 'ignore', env: process.env, timeout: 150_000 });
  }
});
