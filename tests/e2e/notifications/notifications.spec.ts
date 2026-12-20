import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { Client } from 'pg';
import {
  ACCOUNTS,
  asOwnNetwork,
  DEMO_PASSWORD,
  open,
  SAMPLE_PASSWORD,
  signIn,
} from '../account/support';
import { expect, expectNoAxeViolations, signInStaff, STAFF, test } from '../admin/support';
import { PARTNERS, signInTo } from '../partner/support';

/*
 * F17 end to end: the bell in the first HTML, the inbox (mark one, mark all), the settings with
 * and without scripts, the unsubscribe page and the one-click POST, the staff inbox with Needs
 * attention (and KITCHEN's gate), the partner bell, inbox and settings, the demo's read-only
 * settings, and the header at 320 and 375. Notices are written straight to the database for
 * the seeded accounts, and every row a test changes is put back.
 */

// The keys the app signs with, for the unsubscribe token (never printed).
for (const line of readFileSync('.env', 'utf8').split(/\r?\n/)) {
  const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
  if (match?.[1] && process.env[match[1]] === undefined) {
    process.env[match[1]] = (match[2] ?? '').replace(/^(["'])(.*)\1$/, '$2');
  }
}

test.describe.configure({ mode: 'serial' });

async function sql<T extends object>(text: string, values: unknown[] = []): Promise<T[]> {
  const client = new Client({
    connectionString: process.env.DATABASE_MIGRATOR_URL ?? process.env.DATABASE_URL,
  });
  await client.connect();
  try {
    return (await client.query<T>(text, values)).rows;
  } finally {
    await client.end();
  }
}

async function userId(email: string): Promise<string> {
  const [row] = await sql<{ id: string }>('SELECT id FROM users WHERE email = $1', [email]);
  if (!row) throw new Error(`no seeded account ${email}`);
  return row.id;
}

/** A fresh inbox: this account's notices replaced by `titles`, newest last, all unread. */
async function seedNotices(
  email: string,
  titles: string[],
  kind: { type: string; audience: string; category: string },
) {
  const id = await userId(email);
  await sql('DELETE FROM notifications WHERE user_id = $1', [id]);
  for (const [index, title] of titles.entries()) {
    // oxlint-disable-next-line no-await-in-loop -- a handful of rows, in time order
    await sql(
      `INSERT INTO notifications (id, user_id, type, audience, category, title, body, link, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now() - make_interval(mins => $9))`,
      [
        randomUUID(),
        id,
        kind.type,
        kind.audience,
        kind.category,
        title,
        'We looked at what you sent and answered.',
        null,
        titles.length - index,
      ],
    );
  }
  return id;
}

const HELP = { type: 'help.answered', audience: 'customer', category: 'help' };

function unsubscribeToken(list: number, id: string): string {
  const key = Buffer.from(process.env.UNSUBSCRIBE_TOKEN_KEY ?? '', 'base64');
  const payload = Buffer.concat([
    Buffer.from([0x01, list]),
    Buffer.from(id.replaceAll('-', ''), 'hex'),
  ]);
  const mac = createHmac('sha256', key)
    .update(Buffer.from('foodz/unsubscribe/v1\0', 'utf8'))
    .update(payload)
    .digest()
    .subarray(0, 16);
  return Buffer.concat([payload, mac]).toString('base64url');
}

const bell = (page: Page) => page.locator('a[data-notification-bell]');

test.describe('the customer bell and inbox', () => {
  test('the count is in the first HTML, and the inbox marks one and then all read', async ({
    page,
  }) => {
    const titles = ['Your refund is on its way', 'We answered your question', 'One more thing'];
    await seedNotices(ACCOUNTS.second, titles, HELP);
    await signIn(page, ACCOUNTS.second, SAMPLE_PASSWORD);

    // The server's HTML, before any script runs, already says it.
    const html = await (await page.request.get('/')).text();
    expect(html, 'first HTML').toContain('aria-label="Notifications, 3 unread"');
    await expect(bell(page)).toHaveAccessibleName('Notifications, 3 unread');

    await bell(page).click();
    await page.waitForURL('**/account/notifications');
    await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible();
    for (const title of titles) await expect(page.getByText(title)).toBeVisible();
    await expect(bell(page)).toHaveAttribute('aria-current', 'page');
    await expectNoAxeViolations(page);

    await page.getByRole('button', { name: 'Mark as read: One more thing' }).click();
    await expect(bell(page)).toHaveAccessibleName('Notifications, 2 unread');

    await page.getByRole('button', { name: 'Mark all as read' }).click();
    await expect(page.locator('#main').getByText("You're all caught up.")).toBeFocused();
    await expect(bell(page)).toHaveAccessibleName('Notifications');
    const [left] = await sql<{ count: string }>(
      'SELECT count(*) FROM notifications WHERE user_id = $1 AND read_at IS NULL',
      [await userId(ACCOUNTS.second)],
    );
    expect(left?.count).toBe('0');
  });

  test('an empty inbox says what will show there', async ({ page }) => {
    await seedNotices(ACCOUNTS.second, [], HELP);
    await signIn(page, ACCOUNTS.second, SAMPLE_PASSWORD);
    await open(page, '/account/notifications');
    await expect(page.getByRole('heading', { name: 'No notifications yet' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Browse the menu' })).toBeVisible();
    await expectNoAxeViolations(page);
  });
});

test.describe('notification settings', () => {
  test('a switch saves on change and says so', async ({ page }) => {
    const id = await userId(ACCOUNTS.second);
    await sql('DELETE FROM notification_settings WHERE user_id = $1', [id]);
    await signIn(page, ACCOUNTS.second, SAMPLE_PASSWORD);
    await open(page, '/account/notifications/settings');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Notification settings' }),
    ).toBeVisible();
    // Locked cells are words, never a greyed switch.
    await expect(page.getByText('Always').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save settings' })).toHaveCount(0);
    const reminders = page.getByRole('switch', { name: 'Rating reminders, in the app' });
    await expect(reminders).toBeChecked();
    await reminders.click({ force: true });
    await expect(
      page
        .getByRole('listitem')
        .filter({ hasText: 'Rating reminders' })
        .getByText('Saved', { exact: true }),
    ).toBeVisible();
    await expect(reminders).not.toBeChecked();
    const [row] = await sql<{ on: boolean; how: string }>(
      `SELECT "on", how FROM notification_settings WHERE user_id = $1 AND category = 'rating-reminders'`,
      [id],
    );
    expect(row).toEqual({ on: false, how: 'settings' });
    await expectNoAxeViolations(page);
    await sql('DELETE FROM notification_settings WHERE user_id = $1', [id]);
  });

  test('before scripts, the form saves and the page says Saved', async ({
    page,
    browser,
    baseURL,
  }) => {
    const id = await userId(ACCOUNTS.second);
    await sql('DELETE FROM notification_settings WHERE user_id = $1', [id]);
    await signIn(page, ACCOUNTS.second, SAMPLE_PASSWORD);
    const context = await browser.newContext({
      javaScriptEnabled: false,
      storageState: await page.context().storageState(),
      viewport: page.viewportSize() ?? undefined,
    });
    await asOwnNetwork(context, baseURL);
    const plain = await context.newPage();
    try {
      await plain.goto('/account/notifications/settings');
      await plain
        .getByRole('switch', { name: 'Rating reminders, in the app' })
        .uncheck({ force: true });
      await plain.getByRole('button', { name: 'Save settings' }).click();
      await plain.waitForURL('**/account/notifications/settings?saved=1');
      await expect(plain.locator('#main').getByText('Saved', { exact: true })).toBeVisible();
      const [row] = await sql<{ on: boolean; how: string }>(
        `SELECT "on", how FROM notification_settings WHERE user_id = $1 AND category = 'rating-reminders'`,
        [id],
      );
      expect(row).toEqual({ on: false, how: 'form' });
    } finally {
      await context.close();
      await sql('DELETE FROM notification_settings WHERE user_id = $1', [id]);
    }
  });

  test('the demo reads its settings as words and changes nothing', async ({ page }) => {
    // Read now: the shared helper read it before this file loaded the .env.
    await signIn(page, ACCOUNTS.demo, process.env.DEMO_PASSWORD || DEMO_PASSWORD);
    await open(page, '/account/notifications/settings');
    await expect(
      page.locator('#main form').getByText("Demo accounts can't change notification settings."),
    ).toBeVisible();
    await expect(page.getByRole('switch')).toHaveCount(0);
    await expect(page.getByText('On', { exact: true }).first()).toBeVisible();
  });
});

test.describe('unsubscribe', () => {
  test('the page changes nothing until the button, then says done', async ({ page }) => {
    const id = await userId(PARTNERS.diego);
    await sql(`DELETE FROM notification_settings WHERE user_id = $1`, [id]);
    const token = unsubscribeToken(0x02, id);
    await open(page, `/unsubscribe/${token}`);
    await expect(page.getByRole('heading', { name: 'Stop weekly statements?' })).toBeVisible();
    expect(
      await sql('SELECT 1 FROM notification_settings WHERE user_id = $1', [id]),
      'no write on GET',
    ).toEqual([]);
    await expectNoAxeViolations(page);
    await page.getByRole('button', { name: 'Turn off weekly statements' }).click();
    await expect(
      page.getByRole('heading', { name: "Done. You won't get weekly statements." }),
    ).toBeVisible();
    const [row] = await sql<{ on: boolean; how: string }>(
      `SELECT "on", how FROM notification_settings WHERE user_id = $1 AND category = 'weekly-statement'`,
      [id],
    );
    expect(row).toEqual({ on: false, how: 'unsubscribe' });
    await sql(`DELETE FROM notification_settings WHERE user_id = $1`, [id]);
  });

  test('a mail app’s one-click POST turns it off with no page, and a bad link says so', async ({
    page,
  }) => {
    const id = await userId(PARTNERS.diego);
    const token = unsubscribeToken(0x02, id);
    const answer = await page.request.post(`/api/unsubscribe/${token}`, {
      form: { 'List-Unsubscribe': 'One-Click' },
    });
    expect(answer.status()).toBe(200);
    expect(await answer.text()).toBe('Done.');
    const [row] = await sql<{ on: boolean; how: string }>(
      `SELECT "on", how FROM notification_settings WHERE user_id = $1 AND category = 'weekly-statement'`,
      [id],
    );
    expect(row).toEqual({ on: false, how: 'one-click' });
    await sql(`DELETE FROM notification_settings WHERE user_id = $1`, [id]);

    await open(page, `/unsubscribe/${token.slice(0, -2)}xx`);
    await expect(page.getByRole('heading', { name: "This link isn't working." })).toBeVisible();
  });
});

test.describe('staff', () => {
  test('support sees Needs attention first, then their notifications', async ({ page }) => {
    await seedNotices(STAFF.support, ['Case 512 was assigned to you'], {
      type: 'support.assigned',
      audience: 'staff',
      category: 'cases',
    });
    await signInStaff(page, STAFF.support, '/admin/notifications');
    await expect(page.getByRole('heading', { name: /^Needs attention/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Your notifications' })).toBeVisible();
    await expect(page.getByText('Case 512 was assigned to you')).toBeVisible();
    await expect(bell(page)).toHaveAccessibleName('Notifications, 1 unread');
    await expectNoAxeViolations(page);
  });

  test('KITCHEN has no bell and gets the no-access page', async ({ page }) => {
    await signInStaff(page, STAFF.kitchen, '/admin/notifications');
    await expect(
      page.getByRole('heading', { level: 1, name: "You don't have access to this page" }),
    ).toBeVisible();
    await expect(bell(page)).toHaveCount(0);
  });
});

test.describe('the partner app', () => {
  test('the bell opens the partner inbox, and the settings show the statement switch', async ({
    page,
  }) => {
    await seedNotices(PARTNERS.diego, ['Your weekly statement is ready'], {
      type: 'partner.weekly-statement',
      audience: 'partner',
      category: 'weekly-statement',
    });
    await signInTo(page, PARTNERS.diego);
    await expect(bell(page)).toHaveAccessibleName('Notifications, 1 unread');
    await bell(page).click();
    await page.waitForURL('**/partner/notifications');
    await expect(page.getByText('Your weekly statement is ready')).toBeVisible();
    await expectNoAxeViolations(page);
    await page.getByRole('link', { name: 'Notification settings' }).click();
    await page.waitForURL('**/partner/notifications/settings');
    await expect(page.getByRole('switch', { name: 'Weekly statement, by email' })).toBeChecked();
    await expectNoAxeViolations(page);
  });
});

test.describe('the header at 320 and 375', () => {
  for (const width of [320, 375]) {
    test(`six icons fit at ${width} px with the bell`, async ({ page }) => {
      await signIn(page, ACCOUNTS.second, SAMPLE_PASSWORD);
      // Below 375 the account button moves into the menu, so sign in first, then narrow.
      await page.setViewportSize({ width, height: 760 });
      await open(page, '/');
      await expect(bell(page)).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    });
  }
});
