import { execSync } from 'node:child_process';
import { createOTP } from '@better-auth/utils/otp';
import type { Browser, Locator, Page } from '@playwright/test';
import { Client } from 'pg';
import { asOwnNetwork, open, SAMPLE_PASSWORD } from '../account/support';
import { card as boardCard, codeFor, expect, signInStaff, STAFF, test } from '../admin/support';
import { ROUTE, signInTo } from '../partner/support';
import { expectAccessibleBothThemes } from '../support/support';

/*
 * F11's main flows, at 1440 after the read-only projects (they change accounts and put them
 * back): Morgan bans Priya from her account page with "What will happen" and the code step, the
 * ban panel shows, Priya reads the ban screen, Morgan undoes it within the 10 minutes; Priya
 * turns two-factor sign-in on from Security, saves her codes, and turns it off again; Casey sets
 * it up from the staff gate and ends on "Go to staff tools"; Grace is banned "Now" with Priya's
 * S1107 in her bag; and a ban from Luis's report (case 507) shows on the case at once. The board
 * fixtures are put back first (`npm run seed:board`): Priya's open orders, S1107 ready for pickup.
 */

const PRIYA = 'second.customer@foodz.example';
const GRACE = { email: 'stale.partner@foodz.example', name: 'Grace Okafor' };
const CARRIED = 'S1107';
/** Review S3: the page shows the new state as the dialog closes, not seconds later. */
const AT_ONCE = { timeout: 500 };

// One after another: each test changes Priya's account, and a ban signs her out everywhere.
test.describe.configure({ mode: 'serial' });

test.beforeAll(() => {
  execSync('npm run seed:board', { stdio: 'ignore', env: process.env, timeout: 120_000 });
});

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

/** Presses the dialog's action; when the server asks for the code step, enters it and presses again. */
async function pressWithCode(dialog: Locator, action: string) {
  const code = dialog.getByLabel('6-digit code from your authenticator app');
  const asked = await code.isVisible();
  if (asked) await code.fill(await codeFor(STAFF.support));
  await dialog.getByRole('button', { name: action, exact: true }).click();
  if (!asked) {
    await Promise.race([
      dialog.waitFor({ state: 'hidden', timeout: 20_000 }),
      code.waitFor({ state: 'visible', timeout: 20_000 }),
    ]);
    if (await code.isVisible()) {
      await code.fill(await codeFor(STAFF.support));
      await dialog.getByRole('button', { name: action, exact: true }).click();
    }
  }
  await expect(dialog).toBeHidden({ timeout: 20_000 });
}

async function signInCustomer(
  browser: Browser,
  baseURL: string | undefined,
  email: string,
): Promise<Page> {
  const context = await browser.newContext();
  await asOwnNetwork(context, baseURL);
  const page = await context.newPage();
  await open(page, '/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(SAMPLE_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  return page;
}

/** The key the setup shows ("JBSW Y3DP …") back to the raw secret the app derives codes from. */
function rawSecret(keyWords: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = keyWords.replaceAll(/\s+/g, '').toUpperCase();
  let bits = '';
  for (const char of clean) {
    const value = alphabet.indexOf(char);
    if (value >= 0) bits += value.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let index = 0; index + 8 <= bits.length; index += 8) {
    bytes.push(Number.parseInt(bits.slice(index, index + 8), 2));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

test('a run stopped half way is put back first (Morgan undoes her own ban within 10 minutes)', async ({
  page,
}) => {
  await signInStaff(page, STAFF.support, '/admin/users?q=second.customer');
  for (const [query, name] of [
    ['second.customer', 'Priya Shah'],
    ['stale.partner', GRACE.name],
  ]) {
    await open(page, `/admin/users?q=${query}`);
    await page.getByRole('link', { name }).filter({ visible: true }).first().click();
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
    const leftover = page.getByRole('button', { name: /^Undo ban[ ,·]/ });
    if (!(await leftover.isVisible())) continue;
    await leftover.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Undo ban', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Ban', exact: true })).toBeVisible({
      timeout: 20_000,
    });
  }
});

test('Morgan bans Priya with the preview and the code, Priya reads the ban screen, Morgan undoes it', async ({
  page,
  browser,
  baseURL,
}) => {
  await signInStaff(page, STAFF.support, '/admin/users?q=second.customer');
  await page.getByRole('link', { name: 'Priya Shah' }).filter({ visible: true }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'Priya Shah' })).toBeVisible();
  // The ban dialog: what will happen, from the server, before anything happens (A88.2).
  await page.getByRole('button', { name: 'Ban', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Ban Priya Shah?' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'What will happen' })).toBeVisible();
  await expect(dialog.getByText("We'll email Priya.")).toBeVisible();
  await dialog.getByLabel('Start with').selectOption({ label: 'Breaking our Terms' });
  await expect(dialog.getByLabel('Reason Priya sees (optional)')).toHaveValue('Breaking our Terms');
  // Any order Priya has open is let finish, so the test never cancels one (A90.1).
  const finishes = dialog.getByText('Let it finish', { exact: true });
  for (let index = 0; index < (await finishes.count()); index += 1) {
    await finishes.nth(index).click();
  }
  const notes = dialog.getByLabel('Why it can finish');
  for (let index = 0; index < (await notes.count()); index += 1) {
    await notes.nth(index).fill('A test hand-over; the ban is undone at once.');
  }
  await dialog.getByText('7 days', { exact: true }).click();
  await expect(dialog.getByText(/^Until .* \(Boston time\)$/)).toBeVisible();
  await expectAccessibleBothThemes(page);

  // The code step (A99.1): asked at most every 10 minutes, so a fresh session may not need it.
  const code = dialog.getByLabel('6-digit code from your authenticator app');
  if (await code.isVisible()) await code.fill(await codeFor(STAFF.support));
  await dialog.getByRole('button', { name: 'Ban Priya' }).click();
  // Either it went through, or the server asked for the code (STEP_UP_REQUIRED).
  await Promise.race([
    dialog.waitFor({ state: 'hidden', timeout: 20_000 }),
    code.waitFor({ state: 'visible', timeout: 20_000 }),
  ]);
  if (await code.isVisible()) {
    await code.fill(await codeFor(STAFF.support));
    await dialog.getByRole('button', { name: 'Ban Priya' }).click();
  }
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  await expect(page.getByRole('heading', { level: 2, name: 'Banned' })).toBeFocused(AT_ONCE);
  await expect(page.getByText('Priya Shah is banned.').first()).toBeVisible();
  await expect(page.getByText('Breaking our Terms').first()).toBeVisible();
  const undo = page.getByRole('button', { name: /^Undo ban · / });
  await expect(undo).toBeVisible();
  await expectAccessibleBothThemes(page);

  // Priya: the right password shows the ban screen with the reason, never a staff name.
  const priya = await signInCustomer(browser, baseURL, PRIYA);
  await expect(
    priya.getByRole('heading', { level: 1, name: 'Your Foodz account is suspended' }),
  ).toBeVisible();
  await expect(priya.getByText('Breaking our Terms')).toBeVisible();
  await expect(priya.getByText(/Morgan|Diaz/)).toHaveCount(0);
  await priya.context().close();

  // F11 4.1.2: the orders Priya's ban lets finish carry "Confirm hand-over by phone" on the board.
  const board = await page.context().newPage();
  await open(board, '/admin/orders');
  await expect(boardCard(board, CARRIED).getByText('Confirm hand-over by phone')).toBeVisible({
    timeout: 20_000,
  });
  await board.close();

  // Undo within the 10 minutes, no code (A93.1).
  await undo.click();
  const undoDialog = page.getByRole('dialog', { name: "Undo Priya Shah's ban?" });
  await expect(undoDialog).toBeVisible();
  await undoDialog.getByRole('button', { name: 'Undo ban' }).click();
  await expect(undoDialog).toBeHidden({ timeout: 20_000 });
  // Review S3: the panel is gone as the dialog closes, and focus never sits on the stale button.
  await expect(page.getByRole('heading', { level: 2, name: 'Banned' })).toHaveCount(0, AT_ONCE);
  await expect(page.getByRole('heading', { level: 1, name: 'Priya Shah' })).toBeFocused(AT_ONCE);
  await expect(page.getByRole('button', { name: /^Undo ban[ ,·]/ })).toHaveCount(0);
  await expect(page.getByText("Priya Shah's ban is undone.").first()).toBeVisible();
});

test('Priya turns two-factor sign-in on, saves her codes, and turns it off', async ({
  browser,
  baseURL,
}) => {
  const page = await signInCustomer(browser, baseURL, PRIYA);
  await page.waitForURL((url) => !url.pathname.startsWith('/sign-in'), { timeout: 30_000 });
  await open(page, '/account/security');
  const card = page.getByRole('region', { name: 'Two-factor sign-in' });
  await card.getByRole('button', { name: 'Turn on' }).click();

  await expect(card.getByRole('heading', { name: /Confirm your password/ })).toBeFocused();
  await card.getByLabel('Password', { exact: true }).fill(SAMPLE_PASSWORD);
  await card.getByRole('button', { name: 'Continue' }).click();

  await expect(card.getByRole('heading', { name: /Scan this code/ })).toBeFocused();
  await expect(card.getByRole('img', { name: 'QR code for your authenticator app' })).toBeVisible();
  const key =
    (await card.locator('p.font-mono').filter({ visible: true }).first().textContent()) ?? '';
  expect(key).toMatch(/^[A-Z2-7]{4}( [A-Z2-7]{1,4})+$/);
  await expectAccessibleBothThemes(page);
  await card
    .getByLabel('6-digit code from the app')
    .fill(await createOTP(rawSecret(key), { digits: 6 }).totp());
  await card.getByRole('button', { name: 'Turn on' }).click();

  await expect(card.getByRole('heading', { name: /Save your backup codes/ })).toBeFocused();
  await expect(card.getByRole('list', { name: 'Backup codes' }).getByRole('listitem')).toHaveCount(
    10,
  );
  // Review S7: the buttons say what they do, and their names are the words they show.
  await expect(card.getByRole('button', { name: 'Copy backup codes' })).toBeVisible();
  await expect(card.getByRole('button', { name: 'Download backup codes' })).toBeVisible();
  await expectAccessibleBothThemes(page);
  // Acceptance N2: "Done" isn't greyed out with no reason; pressed early, it says why.
  const done = card.getByRole('button', { name: 'Done' });
  await expect(done).not.toHaveAttribute('aria-disabled');
  await done.click();
  await expect(card.getByText("Tick the box once you've saved your codes.")).toBeVisible();
  await expect(card.getByLabel("I've saved my backup codes")).toBeFocused();
  await card.getByLabel("I've saved my backup codes").check();
  await card.getByRole('button', { name: 'Done' }).click();
  await expect(
    card.getByText("Two-factor sign-in is on. We'll ask for a code when you sign in."),
  ).toBeVisible();
  await expect(card.getByText('On', { exact: true })).toBeVisible();

  // Turn it off again (customers may).
  await card.getByRole('button', { name: 'Turn off' }).click();
  await card.getByLabel('Password', { exact: true }).fill(SAMPLE_PASSWORD);
  await card.getByRole('button', { name: 'Turn off' }).click();
  await expect(card.getByRole('button', { name: 'Turn on' })).toBeVisible({ timeout: 20_000 });
  await page.context().close();
});

test('Casey sets up two-factor sign-in from the staff gate and ends on "Go to staff tools"', async ({
  page,
}) => {
  const casey = await sql<{ id: string }>('SELECT id::text AS id FROM users WHERE email = $1', [
    STAFF.noFactor,
  ]);
  test.skip(casey.length === 0, 'Needs the seeded staff member without two-factor.');
  try {
    await signInStaff(page, STAFF.noFactor, '/admin');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Two-factor sign-in needed' }),
    ).toBeVisible();
    await page.getByRole('link', { name: 'Set up two-factor sign-in' }).click();
    await page.waitForURL(/\/account\/security/);
    const card = page.getByRole('region', { name: 'Two-factor sign-in' });
    await card.getByRole('button', { name: 'Set up two-factor sign-in' }).click();
    await card.getByLabel('Password', { exact: true }).fill(SAMPLE_PASSWORD);
    await card.getByRole('button', { name: 'Continue' }).click();
    await expect(card.getByRole('heading', { name: /Scan this code/ })).toBeFocused();
    const key =
      (await card.locator('p.font-mono').filter({ visible: true }).first().textContent()) ?? '';
    await card
      .getByLabel('6-digit code from the app')
      .fill(await createOTP(rawSecret(key), { digits: 6 }).totp());
    await card.getByRole('button', { name: 'Turn on' }).click();

    // Review S6: the same card carries on (it isn't drawn again elsewhere) and stays staff.
    await expect(card.getByRole('heading', { name: /Save your backup codes/ })).toBeFocused();
    await card.getByLabel("I've saved my backup codes").check();
    await card.getByRole('button', { name: 'Done' }).click();
    await expect(
      card.getByText('Two-factor sign-in is on. You can use staff tools now.'),
    ).toBeVisible();
    const back = card.getByRole('link', { name: 'Go to staff tools' });
    await expect(back).toHaveAttribute('href', '/admin');
    await back.click();
    await page.waitForURL((url) => url.pathname.startsWith('/admin'));
    await expect(
      page.getByRole('heading', { level: 1, name: 'Two-factor sign-in needed' }),
    ).toHaveCount(0);
  } finally {
    // Casey stays the staff member without two-factor that the shell tests need.
    await sql('DELETE FROM two_factors WHERE user_id = $1::uuid', [casey[0]?.id]);
    await sql('UPDATE users SET two_factor_enabled = false WHERE id = $1::uuid', [casey[0]?.id]);
  }
});

/** Grace on her phone at the kitchen, online and waiting for orders. */
async function courierAtKitchen(browser: Browser, baseURL: string | undefined) {
  const context = await browser.newContext({
    viewport: { width: 375, height: 812 },
    isMobile: true,
    hasTouch: true,
  });
  await asOwnNetwork(context, baseURL);
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ ...ROUTE.R0, accuracy: 15 });
  const grace = await context.newPage();
  await signInTo(grace, GRACE.email);
  // A press before the page has taken over does nothing, so it's pressed until she's online.
  const waiting = grace.getByRole('heading', { name: 'Waiting for orders' });
  await expect(async () => {
    const goOnline = grace.getByRole('button', { name: /^Go online/ });
    if (await goOnline.isVisible()) await goOnline.click();
    await expect(waiting).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 40_000 });
  return grace;
}

async function openGraceBan(page: Page) {
  await page.getByRole('button', { name: 'Ban', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: `Ban ${GRACE.name}?` });
  await expect(dialog.getByRole('heading', { name: 'What will happen' })).toBeVisible();
  await dialog.getByLabel('Start with').selectOption({ label: 'Breaking our Terms' });
  await dialog.getByText('7 days', { exact: true }).click();
  return dialog;
}

test('Grace, banned "Now" with Priya\'s food in her bag, gets the call-the-kitchen cover', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(480_000);
  const grace = await courierAtKitchen(browser, baseURL);

  // Morgan offers S1107 to Grace; dispatch may have offered it a moment before.
  await signInStaff(page, STAFF.support, '/admin/orders');
  await boardCard(page, CARRIED)
    .getByRole('button', { name: new RegExp(`actions for order ${CARRIED}`, 'i') })
    .click();
  await page.getByRole('menuitem', { name: 'Assign courier' }).click();
  const assign = page.getByRole('dialog', { name: `Assign a courier to order ${CARRIED}` });
  await assign.getByRole('radio', { name: new RegExp(`^${GRACE.name},`) }).check();
  await assign.getByRole('button', { name: 'Send offer' }).click();
  const changed = assign.getByText(new RegExp(`^Order ${CARRIED} changed a moment ago`));
  await expect(async () => {
    if (await changed.isVisible()) await assign.getByRole('button', { name: 'Close' }).click();
    await expect(assign).toHaveCount(0, { timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
  const orderId =
    (await boardCard(page, CARRIED).locator('h3 a').getAttribute('href'))?.split('/').pop() ?? '';

  // Grace accepts, and picks the food up at the counter.
  const offer = grace.getByRole('dialog', { name: 'New order offer' });
  await expect(offer).toBeVisible({ timeout: 20_000 });
  await offer.getByRole('button', { name: /Accept order, earn/ }).focus();
  await grace.keyboard.press('Enter');
  await expect(
    grace.getByRole('heading', { level: 1, name: `Pick up order ${CARRIED}` }),
  ).toBeVisible({ timeout: 20_000 });
  await expect(grace.getByRole('region', { name: 'At the kitchen' })).toBeVisible({
    timeout: 60_000,
  });
  const slider = grace.getByRole('button', { name: new RegExp(`picked up order ${CARRIED}$`) });
  await slider.click();
  await grace.waitForTimeout(1_000);
  await slider.click();
  await expect(
    grace.getByRole('heading', { level: 1, name: `Deliver order ${CARRIED}` }),
  ).toBeVisible({ timeout: 20_000 });

  // Priya follows her order on the laptop.
  const priya = await signInCustomer(browser, baseURL, PRIYA);
  await priya.waitForURL((url) => !url.pathname.startsWith('/sign-in'), { timeout: 30_000 });
  await open(priya, `/orders/${orderId}`);
  await expect(priya.getByRole('heading', { level: 1 })).toBeVisible();

  await open(page, '/admin/users?q=stale.partner');
  await page.getByRole('link', { name: GRACE.name }).filter({ visible: true }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: GRACE.name })).toBeVisible();
  const graceAccount = new URL(page.url()).pathname;

  // "After this delivery" waits; cancelling it shows at once (review S3).
  let dialog = await openGraceBan(page);
  await expect(
    dialog.getByRole('radio', { name: /^After this delivery \(recommended\)/ }),
  ).toBeChecked();
  await pressWithCode(dialog, 'Ban Grace');
  const cancelBan = page.getByRole('button', { name: 'Cancel the ban', exact: true });
  await cancelBan.click();
  await pressWithCode(
    page.getByRole('dialog', { name: `Cancel ${GRACE.name}'s ban?` }),
    'Cancel the ban',
  );
  await expect(page.getByRole('button', { name: 'Ban', exact: true })).toBeVisible(AT_ONCE);
  await expect(cancelBan).toHaveCount(0);

  // "Now": Grace is signed out at once and can't enter the customer's code.
  dialog = await openGraceBan(page);
  await dialog.getByRole('radio', { name: /^Now\b/ }).check();
  await pressWithCode(dialog, 'Ban Grace');

  // Review B1 (P75.2): within 5 seconds the deliver screen gives way to the carrying cover, and
  // it stays: the app doesn't go to sign-in, and the customer's notice never shows.
  await expect(grace.getByRole('heading', { name: "You've been signed out" })).toBeVisible({
    timeout: 5_000,
  });
  await expect(grace.getByText(`Call Foodz Kitchen about order ${CARRIED}.`)).toBeVisible();
  await expect(grace.getByRole('link', { name: /^Call Foodz Kitchen, / })).toHaveAttribute(
    'href',
    /^tel:\+1\d{10}$/,
  );
  // QA N2: the kitchen's number as the money line writes it.
  await expect(grace.getByText(/^Foodz Kitchen · \(\d{3}\) \d{3}-\d{4}$/)).toBeVisible();
  // QA N1: the cover sits on whole pixels: nothing of the header shows at its left edge.
  // Grace's phone is 375 wide, narrower than the shell, so the cover starts at x = 0.
  const box = await grace.locator('section[aria-labelledby="suspension-title"]').boundingBox();
  expect(box?.x).toBe(0);
  // Review S4: Priya's banner within 5 seconds, and nothing on her page names the courier.
  await expect(
    priya.getByText("We're sorting out a problem with your delivery.").first(),
  ).toBeVisible({ timeout: 5_000 });
  await expect(priya.locator('main').getByText(/\bGrace\b/)).toHaveCount(0);
  await grace.waitForTimeout(3_000);
  await expect(grace).toHaveURL(/\/partner$/);
  await expect(grace.getByText(`Call Foodz Kitchen about order ${CARRIED}.`)).toBeVisible();
  await expect(grace.getByRole('link', { name: 'Go to the menu' })).toHaveCount(0);
  await expectAccessibleBothThemes(grace);
  await priya.context().close();
  await grace.context().close();

  // F11 4.1.1: the board's chip and banner say who to call (Out for delivery starts folded).
  await open(page, '/admin/orders');
  const folded = page.getByRole('button', { name: /^Expand Out for delivery/ });
  if (await folded.isVisible()) await folded.click();
  await expect(boardCard(page, CARRIED).getByText('Courier signed out · call Grace')).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.locator('[data-banner="courier-signed-out"]')).toContainText(
    `Order ${CARRIED}: Grace O. was signed out and can't finish the delivery.`,
  );

  // Put it back: Priya confirms on the phone, and Morgan undoes her own ban.
  await open(page, `/admin/orders/${orderId}`);
  await page.getByRole('button', { name: 'Confirm hand-over' }).first().click();
  const handOver = page.getByRole('dialog', { name: `Confirm hand-over of order ${CARRIED}?` });
  await handOver.getByText('Customer confirmed by phone', { exact: true }).click();
  await pressWithCode(handOver, 'Confirm hand-over');
  await open(page, graceAccount);
  await page.getByRole('button', { name: /^Undo ban · / }).click();
  await pressWithCode(page.getByRole('dialog', { name: `Undo ${GRACE.name}'s ban?` }), 'Undo ban');
  await expect(page.getByRole('button', { name: 'Ban', exact: true })).toBeVisible(AT_ONCE);
});

test('a ban from case 507 shows "Account banned" at once, and so does its Undo', async ({
  page,
}) => {
  const open507 = await sql<{ id: string }>(
    "SELECT id::text AS id FROM support_cases WHERE number = 507 AND status IN ('SENT', 'IN_REVIEW')",
  );
  test.skip(open507.length === 0, "Case 507 isn't open: run seed:support first.");
  await signInStaff(page, STAFF.support, `/admin/support/${open507[0]?.id}`);
  await expect(page).toHaveTitle('Case 507 | Foodz Admin');
  const banned = page.getByText('Account banned', { exact: true });
  await expect(banned).toHaveCount(0);

  await page.getByRole('button', { name: 'Ban Hana' }).click();
  const dialog = page.getByRole('dialog', { name: 'Ban Hana Kim?' });
  await expect(dialog.getByRole('heading', { name: 'What will happen' })).toBeVisible();
  await dialog.getByText('7 days', { exact: true }).click();
  await pressWithCode(dialog, 'Ban Hana');
  // Review S3 and F11 4.2: the case reads the ban as the dialog closes.
  await expect(banned).toBeVisible(AT_ONCE);

  await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
  await pressWithCode(page.getByRole('dialog', { name: "Undo Hana Kim's ban?" }), 'Undo ban');
  await expect(banned).toHaveCount(0, AT_ONCE);
});
