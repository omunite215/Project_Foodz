import { execSync } from 'node:child_process';
import { test } from '@playwright/test';

/*
 * F10's fixtures, once per run (playwright.config.ts `support-setup`): cases 501–507 in their
 * states and clocks, the decided cases, S3008–S3010, the customers' credits and Dana's practice
 * credit (`npm run seed:support`, story Q10.1). The spec files share them and keep to their own
 * orders and cases.
 */

test('the support fixtures are in place', () => {
  execSync('npm run seed:support', { stdio: 'ignore', env: process.env, timeout: 150_000 });
});
