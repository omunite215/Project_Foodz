import { execSync } from 'node:child_process';
import { test } from '@playwright/test';

/*
 * F11's fixtures, once per run (playwright.config.ts `users-setup`): Mila, Theo, Ezra and Robin,
 * Sam's and Nora's ban records and Theo's timed ban (`npm run seed:users`). The specs keep to
 * their own accounts; the flows that change one run last, at one width.
 */

test('the users fixtures are in place', () => {
  execSync('npm run seed:users', { stdio: 'ignore', env: process.env, timeout: 150_000 });
});
