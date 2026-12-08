import { execSync } from 'node:child_process';
import type { Locator, Page, Route } from '@playwright/test';
import { expectHeard, listenToLiveRegion, liveRegion, open } from '../account/support';
import { STAFF } from '../admin/support';
import { expectAccessibleBothThemes } from '../support/support';
import {
  expect,
  isWide,
  itemFor,
  signInAdmin,
  signInStaff,
  skipWithoutAdmin,
  test,
} from '../promotions/support';

/*
 * F12's quick actions and saves (design 3, 2.12, 6.4, 6.5), on seed:promotions fixtures only
 * (reseeded first): Taylor pauses a live campaign from the list and undoes it inside the 10
 * seconds; Taylor saves a new draft and deletes it; Taylor's markup-shaped words stay text in the
 * preview, on Home, in the list and in History, and end the campaign after; Daniel switches a
 * code off and undoes it; Daniel creates a coupon through the review and deletes it. At 1440,
 * then at 375.
 */

// One at a time, from the fixtures as seeded: each width starts from the same campaigns and codes.
test.describe.configure({ mode: 'serial' });
test.beforeAll(() => {
  execSync('npm run seed:promotions', { stdio: 'ignore', env: process.env, timeout: 150_000 });
});

const holds = new WeakMap<Page, { released: boolean }[]>();

/**
 * Fetches a held request and answers it `ms` later. A test that has what it needs may end while
 * one is held; that request has nowhere to go any more, and its route says so ("Test ended",
 * "Target page, context or browser has been closed"), which is not the test's failure.
 */
async function answerLater(route: Route, ms: number) {
  try {
    const response = await route.fetch();
    await new Promise((done) => setTimeout(done, ms));
    await route.fulfill({ response });
  } catch (error) {
    const gone = /Test ended|has been closed|Route is already handled/.test(String(error));
    if (!gone) throw error;
  }
}

/**
 * Lets the server take a server action at once but holds its answer back `ms`: an Undo pressed in
 * time whose answer comes late, or "What happens" still loading. `releaseAnswers` ends the hold.
 */
async function holdAnswers(page: Page, matches: (body: string) => boolean, ms: number) {
  const hold = { released: false };
  holds.set(page, [...(holds.get(page) ?? []), hold]);
  await page.route('**/*', async (route) => {
    const request = route.request();
    if (hold.released || request.method() !== 'POST' || !request.headers()['next-action']) {
      await route.fallback();
      return;
    }
    if (!matches(request.postData() ?? '')) {
      await route.fallback();
      return;
    }
    await answerLater(route, ms);
  });
}

/**
 * Lets every request through again. The route stays installed: removing it while a held answer
 * is in flight can leave a later request to two handlers (the sign-in's network route as well),
 * and that request is then never sent.
 */
function releaseAnswers(page: Page) {
  for (const hold of holds.get(page) ?? []) hold.released = true;
}

/** A write's request: every change sends its own key, its Undo's event or the version it read. */
const isWrite = (body: string) => /"(idempotencyKey|eventId|expectedVersion)"/.test(body);

/**
 * Holds back `ms` the answer to every read the page makes from now on, as a loaded server would
 * (A109.5): the staff reads, and any Server Action that changes nothing. `releaseAnswers` ends it.
 */
async function holdReads(page: Page, ms: number) {
  const hold = { released: false };
  holds.set(page, [...(holds.get(page) ?? []), hold]);
  await page.route('**/*', async (route) => {
    const request = route.request();
    const staffRead = new URL(request.url()).pathname.startsWith('/api/v1/admin/');
    const actionRead =
      request.method() === 'POST' &&
      Boolean(request.headers()['next-action']) &&
      !isWrite(request.postData() ?? '');
    if (hold.released || !(staffRead || actionRead)) {
      await route.fallback();
      return;
    }
    await answerLater(route, ms);
  });
}

/** When each Undo left the browser. */
function undoRequests(page: Page) {
  const sent: number[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && (request.postData() ?? '').includes('"eventId"')) {
      sent.push(Date.now());
    }
  });
  return sent;
}

/** Nothing sits over the middle of `control` (a notice, say): a pointer there reaches it. */
const uncovered = (control: Locator) =>
  control.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit !== null && element.contains(hit);
  });

const heardSoFar = (page: Page) =>
  page.evaluate(() => ((window as { foodzHeard?: string[] }).foodzHeard ?? []).join(' | '));

/**
 * Focus is on the list's current tab (design 3.5): its link from `md`, the status menu's button
 * below it.
 */
async function expectCurrentTabFocused(page: Page, label: string, tab: string) {
  const focused = page.locator(':focus');
  if (await page.locator('nav[aria-label="' + label + '"]').isVisible()) {
    await expect(focused).toHaveAttribute('aria-current', 'page');
    await expect(focused).toHaveAccessibleName(new RegExp(`^${tab}, `));
  } else {
    await expect(focused).toHaveAccessibleName(new RegExp(`^${label}: ${tab}, `));
  }
}

test('Taylor pauses First 100 orders from the list and undoes it', async ({ page }, testInfo) => {
  await signInStaff(page, STAFF.editor, '/admin/campaigns?q=First');
  const row = itemFor(page, testInfo, 'First 100 orders');
  const menu = row.getByRole('button', { name: 'More actions for First 100 orders' });
  await menu.click();
  await page.getByRole('menuitem', { name: 'Pause' }).click();

  // The answer first, then the notice with its Undo (design 3.1, 3.2).
  await expect(row.getByText('Paused', { exact: true })).toBeVisible();
  await expect(liveRegion(page)).toContainText('First 100 orders is paused.');
  await expect(
    page.getByRole('button', { name: 'Undo pausing First 100 orders' }).first(),
  ).toBeVisible();
  // Focus stays on the row's menu button (the focus table).
  await expect(menu).toBeFocused();

  // The inline Undo sits right after the control that acted, and the notice never covers it:
  // the row moves clear of the notices (design 3.1).
  const undo = row.getByRole('button', { name: 'Undo pausing First 100 orders' });
  await expect.poll(() => uncovered(undo)).toBe(true);
  await expect.poll(() => uncovered(menu)).toBe(true);

  // From the keyboard, inside its 10 seconds. While the answer is on its way the Undo stays,
  // named "Undoing…" and holding focus; then focus goes to the row's menu (design 3.1).
  await holdAnswers(page, (body) => body.includes('"eventId"'), 1_500);
  try {
    await undo.press('Enter');
    const undoing = row.getByRole('button', { name: 'Undoing…' });
    await expect(undoing).toBeFocused();
    await expect(undoing).toHaveAttribute('aria-disabled', 'true');
    await expect(liveRegion(page)).toContainText('First 100 orders is live again.');
    await expect(menu).toBeFocused();
  } finally {
    releaseAnswers(page);
  }
  await expect(row.getByText('Live', { exact: true })).toBeVisible();
  await expectAccessibleBothThemes(page);
});

test('Taylor’s Undo leaves at once while the page’s reads are slow (A109.5)', async ({
  page,
}, testInfo) => {
  await signInStaff(page, STAFF.editor, '/admin/campaigns?q=First');
  const row = itemFor(page, testInfo, 'First 100 orders');
  const menu = row.getByRole('button', { name: 'More actions for First 100 orders' });
  await expect(row.getByText('Live', { exact: true })).toBeVisible();
  const sent = undoRequests(page);

  // Every read takes 4 s from here: the answer's own refetch and the realtime event's.
  await holdReads(page, 4_000);
  try {
    await menu.click();
    await page.getByRole('menuitem', { name: 'Pause' }).click();
    const undo = row.getByRole('button', { name: 'Undo pausing First 100 orders' });
    await expect(undo).toBeVisible();
    await expect(row.getByText('Paused', { exact: true })).toBeVisible();

    // Pressed while those reads are on their way, the Undo still leaves at once.
    const pressed = Date.now();
    await undo.click();
    await expect.poll(() => sent.length, { timeout: 10_000 }).toBe(1);
    expect(sent[0]! - pressed).toBeLessThan(1_000);
    await expect(liveRegion(page)).toContainText('First 100 orders is live again.');
    await expect(menu).toBeFocused();
  } finally {
    releaseAnswers(page);
  }
  await expect(row.getByText('Live', { exact: true })).toBeVisible();
});

test('Taylor’s Pause on its page reads "Pausing…", then the chip, then the notice (design 3.2)', async ({
  page,
}, testInfo) => {
  await signInStaff(page, STAFF.editor, '/admin/campaigns?q=Korean');
  await itemFor(page, testInfo, 'Korean BBQ weekend')
    .getByRole('link', { name: 'Korean BBQ weekend', exact: true })
    .click();
  const heading = page.getByRole('heading', { level: 1, name: 'Korean BBQ weekend' });
  await expect(heading).toBeVisible();
  await listenToLiveRegion(page);
  const header = page.locator('header').filter({ has: heading });
  const resume = header.getByRole('button', { name: 'Resume', exact: true });

  // The pause's answer takes 1.5 s; every read after it takes 6 s.
  await holdAnswers(page, (body) => body.includes('"idempotencyKey"'), 1_500);
  await holdReads(page, 6_000);
  try {
    await header.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect(header.getByRole('button', { name: 'Pausing…' })).toBeVisible();
    // The answer turns the header at once, without waiting for the page's read.
    await expect(header.getByText('Paused', { exact: true })).toBeVisible({ timeout: 3_000 });
    await expect(resume).toBeVisible();
    await expectHeard(page, 'Korean BBQ weekend is paused.', { timeout: 3_000 });
    expect(await heardSoFar(page)).not.toContain('live again');
  } finally {
    releaseAnswers(page);
  }
  await resume.click();
  await expectHeard(page, 'Korean BBQ weekend is live again.');
  await expect(header.getByText('Live', { exact: true })).toBeVisible();
});

test('Taylor’s paused tab changes Noodle night in place when another window resumes it (M4)', async ({
  page,
  browser,
}, testInfo) => {
  await signInStaff(page, STAFF.editor, '/admin/campaigns?tab=paused&q=Noodle');
  const row = itemFor(page, testInfo, 'Noodle night');
  await expect(row.getByText('Paused', { exact: true })).toBeVisible();
  // The Paused tab: its link from md, the status menu's button below it.
  const pausedTab = page
    .getByRole('link', { name: /^Paused, \d+ campaigns?$/ })
    .or(page.getByRole('button', { name: /^Campaign status: Paused, \d+ campaigns?$/ }))
    .filter({ visible: true });
  const pausedBefore = await pausedTab.ariaSnapshot();

  const other = await browser.newContext({ viewport: page.viewportSize() ?? undefined });
  const second = await other.newPage();
  try {
    await signInStaff(second, STAFF.editor, '/admin/campaigns?tab=paused&q=Noodle');
    const theirs = itemFor(second, testInfo, 'Noodle night');
    await theirs.getByRole('button', { name: 'More actions for Noodle night' }).click();
    await second.getByRole('menuitem', { name: 'Resume' }).click();
    await expect(liveRegion(second)).toContainText('Noodle night is live again.');

    // Off this tab now, it stays where it stood with its new chip and words (design 1.10).
    await expect(row.getByText('Live', { exact: true })).toBeVisible({ timeout: 5_000 });
    await expect(row).not.toContainText('Paused by');
    // The tab's count changes at once.
    await expect.poll(() => pausedTab.ariaSnapshot()).not.toBe(pausedBefore);

    // Paused again, as seeded: the row reads so in place.
    await theirs.getByRole('button', { name: 'More actions for Noodle night' }).click();
    await second.getByRole('menuitem', { name: 'Pause' }).click();
    await expect(liveRegion(second)).toContainText('Noodle night is paused.');
    await expect(row.getByText('Paused', { exact: true })).toBeVisible({ timeout: 5_000 });
  } finally {
    await other.close();
  }
});

test('Morgan’s list reads LASTONE off in place while Daniel has it off (M4)', async ({
  page,
  browser,
}, testInfo) => {
  const secret = skipWithoutAdmin();
  await signInStaff(page, STAFF.support, '/admin/coupons?q=LASTONE');
  const row = itemFor(page, testInfo, 'LASTONE');
  await expect(row.getByText('On', { exact: true })).toBeVisible();

  const other = await browser.newContext({ viewport: page.viewportSize() ?? undefined });
  const admin = await other.newPage();
  try {
    await signInAdmin(admin, secret, '/admin/coupons?q=LASTONE');
    const theirs = itemFor(admin, testInfo, 'LASTONE');
    await theirs.getByRole('button', { name: 'More actions for LASTONE' }).click();
    await admin.getByRole('menuitem', { name: 'Switch off…' }).click();
    const dialog = admin.getByRole('dialog', { name: 'Switch off LASTONE?' });
    await expect(dialog.getByText(/Customers who try LASTONE will read/)).toBeVisible();
    await dialog.getByRole('button', { name: 'Switch off' }).click();
    await expect(liveRegion(admin)).toContainText('LASTONE is off.');

    // Morgan's "On" tab keeps the row where it stood, and it says the code is off.
    await expect(row.getByText('Off', { exact: true })).toBeVisible({ timeout: 5_000 });

    await theirs.getByRole('button', { name: 'Undo switching off LASTONE' }).click();
    await expect(liveRegion(admin)).toContainText('LASTONE is on again.');
    await expect(row.getByText('On', { exact: true })).toBeVisible({ timeout: 5_000 });
  } finally {
    await other.close();
  }
});

test('Taylor’s Undo pressed in time waits for its answer, however late, and raises no banner', async ({
  page,
}, testInfo) => {
  await signInStaff(page, STAFF.editor, '/admin/campaigns?q=Korean');
  await itemFor(page, testInfo, 'Korean BBQ weekend')
    .getByRole('link', { name: 'Korean BBQ weekend', exact: true })
    .click();
  const heading = page.getByRole('heading', { level: 1, name: 'Korean BBQ weekend' });
  await expect(heading).toBeVisible();
  await listenToLiveRegion(page);
  const header = page.locator('header').filter({ has: heading });
  const pause = header.getByRole('button', { name: 'Pause', exact: true });
  const resume = header.getByRole('button', { name: 'Resume', exact: true });
  const undo = page.getByRole('button', { name: /^Undo(ing…| pause)$/ });
  // Design 2.13's banner is for a job that starts the campaign while it's open, never for hers.
  const banner = page.getByText(/went live\. Saving now changes the site at once\./);

  await pause.click();
  try {
    await expectHeard(page, 'Korean BBQ weekend is paused.');
    await expect(resume).toBeFocused();

    // The server takes the Undo at once; its answer comes after the 10 seconds are up.
    await holdAnswers(page, (body) => body.includes('"eventId"'), 12_000);
    await undo.click();
    const undoing = page.getByRole('button', { name: 'Undoing…' });
    await expect(undoing).toHaveAttribute('aria-disabled', 'true');
    // Past the deadline it still waits: the clock never takes a pressed Undo away.
    await page.waitForTimeout(11_000);
    await expect(undoing).toBeVisible();
    await expect(undo).toHaveCount(0, { timeout: 10_000 });
    await expectHeard(page, 'Korean BBQ weekend is live again.');
    await expect(header.getByText('Live', { exact: true })).toBeVisible();
    // Undone: focus on the page's heading (the focus table), and no "time is over".
    await expect(heading).toBeFocused();
    expect(await heardSoFar(page)).not.toContain('The time to undo is over.');
    releaseAnswers(page);
    await expect(banner).toHaveCount(0);

    // Her own Resume doesn't raise it either.
    await pause.click();
    await expect(resume).toBeFocused();
    await resume.click();
    await expect(pause).toBeFocused();
    await expect(header.getByText('Live', { exact: true })).toBeVisible();
    await expect(banner).toHaveCount(0);
    expect(await heardSoFar(page)).not.toContain('Saving now changes the site at once.');
  } finally {
    releaseAnswers(page);
    if (await resume.isVisible()) {
      await resume.click();
      await expect(pause).toBeVisible();
    }
  }
});

test('Taylor ends First 100 orders from its page: focus on its heading, then she undoes it', async ({
  page,
}, testInfo) => {
  await signInStaff(page, STAFF.editor, '/admin/campaigns?q=First');
  await itemFor(page, testInfo, 'First 100 orders')
    .getByRole('link', { name: 'First 100 orders', exact: true })
    .click();
  const heading = page.getByRole('heading', { level: 1, name: 'First 100 orders' });
  await expect(heading).toBeVisible();
  await listenToLiveRegion(page);
  const header = page.locator('header').filter({ has: heading });
  await header.getByRole('button', { name: 'End now', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'End First 100 orders now?' });
  await dialog.getByRole('button', { name: 'End now', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expectHeard(page, 'First 100 orders has ended.');
  // Done: the heading takes focus, never the page itself (the focus table).
  await expect(heading).toBeFocused();

  // While the Undo waits for its answer the strip keeps its own words.
  await holdAnswers(page, (body) => body.includes('"eventId"'), 1_500);
  try {
    await page.getByRole('button', { name: 'Undo end', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Undoing…' })).toBeVisible();
    await expect(page.getByText('Ended just now.', { exact: true })).toBeVisible();
    await expect(page.getByText('Paused just now.', { exact: true })).toHaveCount(0);
    await expectHeard(page, 'First 100 orders is back on until');
  } finally {
    releaseAnswers(page);
  }
  await expect(header.getByText('Live', { exact: true })).toBeVisible();
  await expect(heading).toBeFocused();
});

/** Records, frame by frame, whether focus sat on the page itself (nothing focused). */
async function recordFocusOnBody(page: Page) {
  await page.evaluate(() => {
    const record = { frames: 0, onBody: 0, on: true };
    Object.assign(window, { foodzFocusRecord: record });
    const tick = () => {
      if (!record.on) return;
      record.frames += 1;
      if (document.activeElement === null || document.activeElement === document.body) {
        record.onBody += 1;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

const stopFocusRecord = (page: Page) =>
  page.evaluate(() => {
    const record = (
      window as { foodzFocusRecord?: { frames: number; onBody: number; on: boolean } }
    ).foodzFocusRecord;
    if (!record) return { frames: 0, onBody: 0 };
    record.on = false;
    return { frames: record.frames, onBody: record.onBody };
  });

test('Taylor’s Undo from the notice waits there for its answer, then focus goes to the heading', async ({
  page,
}, testInfo) => {
  await signInStaff(page, STAFF.editor, '/admin/campaigns?q=Korean');
  await itemFor(page, testInfo, 'Korean BBQ weekend')
    .getByRole('link', { name: 'Korean BBQ weekend', exact: true })
    .click();
  const heading = page.getByRole('heading', { level: 1, name: 'Korean BBQ weekend' });
  await expect(heading).toBeVisible();
  await listenToLiveRegion(page);
  const header = page.locator('header').filter({ has: heading });
  const pause = header.getByRole('button', { name: 'Pause', exact: true });
  const resume = header.getByRole('button', { name: 'Resume', exact: true });
  const notices = page.locator('[data-board-notices]');
  const undo = notices.getByRole('button', {
    name: /^(Undo pausing Korean BBQ weekend|Undoing…)$/,
  });

  await pause.click();
  try {
    await expectHeard(page, 'Korean BBQ weekend is paused.');
    await expect(resume).toBeFocused();

    // The server takes the Undo at once; its answer reaches the page 1.5 s later. Meanwhile the
    // notice stays, its Undo aria-disabled, named "Undoing…" after 300 ms and holding focus
    // (design 3.1: "Pressing either").
    await holdAnswers(page, (body) => body.includes('"eventId"'), 1_500);
    await undo.focus();
    await recordFocusOnBody(page);
    await undo.press('Enter');
    await expect(undo).toHaveAttribute('aria-disabled', 'true');
    const undoing = notices.getByRole('button', { name: 'Undoing…' });
    await expect(undoing).toBeFocused();
    await expectHeard(page, 'Korean BBQ weekend is live again.');
    await expect(header.getByText('Live', { exact: true })).toBeVisible();
    // Undone: focus on the page's heading, with no frame left on the page itself.
    await expect(heading).toBeFocused();
    await expect(undo).toHaveCount(0);
    const record = await stopFocusRecord(page);
    expect(record.frames).toBeGreaterThan(0);
    expect(record.onBody).toBe(0);
    expect(await heardSoFar(page)).not.toContain('The time to undo is over.');
  } finally {
    releaseAnswers(page);
    if (await resume.isVisible()) {
      await resume.click();
      await expect(pause).toBeVisible();
    }
  }
});

test('Taylor pauses Korean BBQ weekend from its page, and an Undo too late gives Resume back', async ({
  page,
}, testInfo) => {
  await signInStaff(page, STAFF.editor, '/admin/campaigns?q=Korean');
  await itemFor(page, testInfo, 'Korean BBQ weekend')
    .getByRole('link', { name: 'Korean BBQ weekend', exact: true })
    .click();
  const heading = page.getByRole('heading', { level: 1, name: 'Korean BBQ weekend' });
  await expect(heading).toBeVisible();
  await listenToLiveRegion(page);
  const header = page.locator('header').filter({ has: heading });
  const pause = header.getByRole('button', { name: 'Pause', exact: true });
  const resume = header.getByRole('button', { name: 'Resume', exact: true });
  const undo = page.getByRole('button', { name: /^Undo(ing…| pause)$/ });

  // Focus moves to the control now in Pause's place, and the strip's Undo follows the header
  // (design 3.1, the focus table).
  await pause.click();
  try {
    await expectHeard(page, 'Korean BBQ weekend is paused.');
    await expect(resume).toBeFocused();
    await expect(undo).toBeVisible();

    // Left alone, the Undo goes at the server's deadline and focus comes back to Resume.
    await undo.focus();
    await expect(undo).toHaveCount(0, { timeout: 15_000 });
    await expectHeard(page, 'The time to undo is over.');
    await expect(resume).toBeFocused();

    // Resume gives Pause back, focused.
    await resume.press('Enter');
    await expectHeard(page, 'Korean BBQ weekend is live again.');
    await expect(pause).toBeFocused();

    // An Undo that reaches the server after the window is refused in words; the strip doesn't
    // stay on "Undoing…", the campaign stays paused, and focus is on Resume.
    await pause.click();
    await expect(resume).toBeFocused();
    let held = false;
    await page.route('**/*', async (route) => {
      const request = route.request();
      if (!held && request.method() === 'POST' && request.headers()['next-action']) {
        held = true;
        await new Promise((done) => setTimeout(done, 11_000));
      }
      await route.fallback();
    });
    await undo.click();
    await expect(undo).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByText('The time to undo is over.').first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(resume).toBeFocused();
    await page.unrouteAll({ behavior: 'wait' });
    await expect(header.getByText('Paused', { exact: true })).toBeVisible();
  } finally {
    // Live again, whatever happened above: the other specs read it as live.
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    if (await resume.isVisible()) {
      await resume.click();
      await expectHeard(page, 'Korean BBQ weekend is live again.');
    }
  }
  await expect(header.getByText('Live', { exact: true })).toBeVisible();
});

/** An instant as Boston's wall clock, the way the builder's fields take it ("2026-12-04", "03:15"). */
function bostonWall(at: number) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(at))
      .map((part) => [part.type, part.value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
  };
}

/** An instant as the app writes Boston's clock: "6:00 pm". */
const bostonClock = (at: number) =>
  new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  })
    .format(new Date(at))
    .replace(/\s+/g, ' ')
    .replace(' AM', ' am')
    .replace(' PM', ' pm');

test('Taylor’s builder stays saved when a job starts the campaign, and keeps what she typed', async ({
  page,
}, testInfo) => {
  // The save bar's words show from md; the start is watched once, at 1440, and takes up to
  // a minute and a half.
  test.skip(!isWide(testInfo), 'Watched at 1440 only.');
  test.setTimeout(240_000);
  const title = `Supper club ${Date.now() % 100000}`;
  // Leaving a page with unsaved changes asks first (the browser's own prompt): the cleanup leaves.
  page.on(
    'dialog',
    (dialog) => void (dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss()),
  );
  await signInStaff(page, STAFF.editor, '/admin/campaigns/new');
  await page.getByText('Home carousel', { exact: true }).click();
  await page.getByLabel('Title', { exact: true }).fill(title);
  // The next whole minute at least 30 s away (the fields take minutes), a week long.
  const startsAt = Math.ceil((Date.now() + 30_000) / 60_000) * 60_000;
  const start = bostonWall(startsAt);
  await page.getByLabel('Start date (Boston time)').fill(start.date);
  await page.getByLabel('Start time (Boston time)').fill(start.time);
  await page.getByRole('button', { name: 'In 7 days' }).click();
  await page.getByRole('button', { name: 'Save and schedule' }).click();
  await expect(page).toHaveURL(/\/admin\/campaigns\/[0-9a-f-]{36}$/);
  await expect(liveRegion(page)).toContainText(`${title} is scheduled for`);
  const address = new URL(page.url()).pathname;
  const heading = page.getByRole('heading', { level: 1, name: title });
  const header = page.locator('header').filter({ has: heading });
  const status = page
    .locator('p')
    .filter({ hasText: /^(Unsaved changes|All changes saved · v\d+|Saving…)/ });
  const primary = page.getByRole('button', { name: /^Save changes( \(live\))?$/ });
  const subtitle = page.getByLabel('Subtitle (optional)');

  let started = false;
  try {
    await expect(status).toHaveText(/^All changes saved · v1/);
    // Something she typed before the start.
    await subtitle.fill('Supper for two, Fridays.');
    await expect(status).toHaveText(/^Unsaved changes/);

    // The job starts it while the builder is open; the page reads it again on the job's event,
    // or here when the tab comes back (A117.3).
    const banner = page.getByText(new RegExp(`^${title} went live`));
    await expect
      .poll(
        async () => {
          if (Date.now() > startsAt) {
            await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
          }
          return banner.count();
        },
        { timeout: 150_000, intervals: [3_000] },
      )
      .toBe(1);
    started = true;
    await expect(header.getByText('Live', { exact: true })).toBeVisible();
    // When it went live, in store time: its start (design 2.13).
    await expect(banner).toHaveText(
      `${title} went live at ${bostonClock(startsAt)}. Saving now changes the site at once.`,
    );

    // What she typed stays, and still counts as a change to save.
    await expect(subtitle).toHaveValue('Supper for two, Fridays.');
    await expect(status).toHaveText(/^Unsaved changes · Saving changes the site at once\.$/);
    await expect(primary).toHaveText('Save changes (live)');
    await expect(primary).not.toHaveAttribute('aria-disabled', 'true');

    // The start the job moved is no change of hers: with her words put back, nothing is unsaved.
    await subtitle.fill('');
    await expect(status).toHaveText(/^All changes saved · v1 · Saving changes the site at once\.$/);
    await expect(primary).toHaveAttribute('aria-disabled', 'true');
    await expect(page.getByText('No changes to save.', { exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'Back to campaigns' }).click();
    await expect(page).toHaveURL(/\/admin\/campaigns(\?.*)?$/);
    await expect(page.getByRole('alertdialog', { name: 'Leave without saving?' })).toHaveCount(0);
  } finally {
    // Off the site again, whatever happened above.
    if (started || Date.now() > startsAt) {
      await open(page, address);
      const end = page.getByRole('button', { name: 'End now', exact: true }).first();
      if ((await end.count()) > 0) {
        await end.click();
        await page
          .getByRole('dialog', { name: `End ${title} now?` })
          .getByRole('button', { name: 'End now' })
          .click();
        await expect(liveRegion(page)).toContainText(`${title} has ended.`);
      }
    } else {
      await open(page, address);
      await page.getByRole('button', { name: 'Pause', exact: true }).click();
      await expect(liveRegion(page)).toContainText(`${title} is paused.`);
    }
  }
});

test('Taylor restores an earlier version of Lunar New Year feast from History (A110.3)', async ({
  page,
}, testInfo) => {
  // Leaving with the restored words unsaved asks first (the browser's own prompt).
  page.on(
    'dialog',
    (dialog) => void (dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss()),
  );
  await signInStaff(page, STAFF.editor, '/admin/campaigns?tab=drafts&q=Lunar');
  await itemFor(page, testInfo, 'Lunar New Year feast')
    .getByRole('link', { name: 'Lunar New Year feast', exact: true })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'Lunar New Year feast' })).toBeVisible();
  const status = page
    .locator('p')
    .filter({ hasText: /^(Unsaved changes|All changes saved · v\d+|Saving…)/ });
  const subtitle = page.getByLabel('Subtitle (optional)');
  const before = await subtitle.inputValue();

  // A save to restore from: the words she has now become the version before.
  await subtitle.fill('Lion dances at noon, dumplings all day.');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(status).toHaveText(/^All changes saved · v\d+/);
  const saved = Number(/v(\d+)/.exec((await status.textContent()) ?? '')?.[1]);
  const earlier = saved - 1;

  await page.getByRole('link', { name: 'History', exact: true }).click();
  await expect(page).toHaveURL(/view=history/);
  const entry = page.getByRole('listitem').filter({ hasText: new RegExp(`\\bv${earlier} · `) });
  await entry.getByRole('button', { name: 'Restore this version' }).click();

  // Back on the Campaign view, the earlier words are in the form as an unsaved change, and the
  // note says so, with focus (design 4).
  await expect(page).not.toHaveURL(/view=history/);
  await expect(subtitle).toHaveValue(before);
  await expect(status).toHaveText(/^Unsaved changes/);
  const note = page.getByText(`Restored from v${earlier}. Check the preview, then save.`);
  await expect(note).toBeVisible();
  await expect(page.locator(':focus')).toContainText(
    `Restored from v${earlier}. Check the preview, then save.`,
  );
});

test('Daniel’s open builder names who saved Lunar New Year feast, when and what (S7)', async ({
  page,
  browser,
}, testInfo) => {
  const secret = skipWithoutAdmin();
  const lunar = '/admin/campaigns?tab=drafts&q=Lunar';
  await signInAdmin(page, secret, lunar);
  await itemFor(page, testInfo, 'Lunar New Year feast')
    .getByRole('link', { name: 'Lunar New Year feast', exact: true })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'Lunar New Year feast' })).toBeVisible();

  const other = await browser.newContext({ viewport: page.viewportSize() ?? undefined });
  const taylor = await other.newPage();
  try {
    await signInStaff(taylor, STAFF.editor, lunar);
    await itemFor(taylor, testInfo, 'Lunar New Year feast')
      .getByRole('link', { name: 'Lunar New Year feast', exact: true })
      .click();
    await taylor.getByLabel('Subtitle (optional)').fill('Dumplings and lion dances all weekend.');
    await taylor.getByRole('button', { name: 'Save draft' }).click();
    // Saved: the announcement, at every width ("All changes saved" shows from md).
    await expect(liveRegion(taylor)).toContainText('Saved as a draft.');

    // Who, when and what (design 2.x), as soon as the save is heard.
    await expect(
      page
        .locator('#main')
        .getByText(
          /^Taylor Brooks saved changes at \d{1,2}:\d{2} [ap]m \(Subtitle\)\. Your save will ask you to review them\.$/,
        ),
    ).toBeVisible({ timeout: 5_000 });
  } finally {
    await other.close();
  }
});

test('Taylor’s preview counts down only once the campaign has an end (N2, N5)', async ({
  page,
}, testInfo) => {
  // Below xl the preview is its own tab.
  const tabs = testInfo.project.name !== 'promotions-flows-1440';
  const show = async (tab: 'Edit' | 'Preview') => {
    if (tabs) await page.getByRole('tab', { name: tab }).click();
  };
  await signInStaff(page, STAFF.editor, '/admin/campaigns/new');
  await page.getByText('Home carousel', { exact: true }).click();
  await page.getByLabel('Title', { exact: true }).fill('Countdown check');
  const preview = page.getByRole('complementary', { name: 'Preview' });
  await show('Preview');
  await expect(preview.getByText('Add a schedule to see the countdown.')).toBeVisible();
  // (The preview's hidden copies, which measure the title, aren't what Taylor sees.)
  await expect(preview.getByText(/^Ends in /).filter({ visible: true })).toHaveCount(0);
  // With "No code", the subtitle's hint names no code; with one, it names that one (N5).
  await show('Edit');
  await expect(page.getByText(/the site adds/)).toHaveCount(0);
  const code = page.getByLabel('Code', { exact: true });
  const kbbq5 = await code.locator('option', { hasText: /^KBBQ5 / }).getAttribute('value');
  await code.selectOption(kbbq5 ?? '');
  await expect(
    page.getByText(`If it doesn't name the code, the site adds "Code KBBQ5" after it.`),
  ).toBeVisible();

  await code.selectOption('');
  await expect(page.getByText(/the site adds/)).toHaveCount(0);

  // With an end, the banner counts down to it from the start (6 hours and 30 minutes).
  await page.getByText('At a date and time', { exact: true }).click();
  await page.getByLabel('Start date (Boston time)').fill('2027-11-13');
  await page.getByLabel('Start time (Boston time)').fill('20:00');
  await page.getByLabel('End date (Boston time)').fill('2027-11-14');
  await page.getByLabel('End time (Boston time)').fill('02:30');
  await show('Preview');
  await expect(preview.getByText('Ends in 6 h')).toBeVisible();
});

test('Taylor picks which 1:30 am an end in the clock change means, once (A106.5)', async ({
  page,
}) => {
  await signInStaff(page, STAFF.editor, '/admin/campaigns/new');
  await page.getByText('Home carousel', { exact: true }).click();
  await page.getByLabel('Title', { exact: true }).fill('Clock change check');
  await page.getByText('At a date and time', { exact: true }).click();
  await page.getByLabel('Start date (Boston time)').fill('2027-11-06');
  await page.getByLabel('Start time (Boston time)').fill('20:00');
  await page.getByLabel('End date (Boston time)').fill('2027-11-07');
  await page.getByLabel('End time (Boston time)').fill('01:30');

  // The question names the hour and the day (design 2.9), for the end.
  const twice = page.getByRole('group', {
    name: '1:30 am happens twice on Sun, Nov 7, 2027, when clocks go back. Which one?',
  });
  await expect(twice).toBeVisible();
  const second = twice.getByRole('radio', { name: 'The second 1:30 am (EST)' });
  await second.check();
  // The first pick holds, and the summary settles on it.
  await expect(second).toBeChecked();
  await expect(
    page.getByText(
      'Sat, Nov 6, 2027, 8:00 pm → Sun, Nov 7, 1:30 am EST · runs 6 hours and 30 minutes (clocks go back on Sun, Nov 7)',
    ),
  ).toBeVisible();
  await expect(second).toBeChecked();
  await expect(twice.getByRole('radio', { name: 'The first 1:30 am (EDT)' })).not.toBeChecked();

  // A start in the hour the clocks skip is refused at the save; changing it takes the words away
  // (N3).
  await page.getByLabel('Start date (Boston time)').fill('2027-03-14');
  await page.getByLabel('Start time (Boston time)').fill('02:30');
  await page.getByLabel('End date (Boston time)').fill('2027-03-15');
  await page.getByLabel('End time (Boston time)').fill('12:00');
  await page.getByRole('button', { name: 'Save and schedule' }).click();
  const skipped = page.locator('[data-field="start"]').getByText(/^2:30 am doesn't exist/);
  await expect(skipped).toBeVisible();
  await page.getByLabel('Start time (Boston time)').fill('03:30');
  await expect(skipped).toHaveCount(0);
});

test('Taylor saves a new Home draft, then deletes it, and focus lands on Drafts (design 3.5)', async ({
  page,
}) => {
  const title = `Spring picnic ${Date.now() % 100000}`;
  await signInStaff(page, STAFF.editor, '/admin/campaigns/new');
  await page.getByText('Home carousel', { exact: true }).click();
  await page.getByLabel('Title', { exact: true }).fill(title);
  await page.getByLabel('Subtitle (optional)').fill('Picnic boxes for two.');
  await page.getByRole('button', { name: 'Save draft' }).click();

  await expect(page).toHaveURL(/\/admin\/campaigns\/[0-9a-f-]{36}$/);
  await expect(liveRegion(page)).toContainText('Saved as a draft.');
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();

  await page.getByRole('button', { name: 'Delete draft' }).click();
  const dialog = page.getByRole('dialog', { name: `Delete the draft ${title}?` });
  await expect(dialog.getByText("This can't be undone.")).toBeVisible();
  await expectAccessibleBothThemes(page);
  await dialog.getByRole('button', { name: 'Delete draft' }).click();
  await expect(page).toHaveURL(/\/admin\/campaigns\?tab=drafts$/);
  await expect(liveRegion(page)).toContainText(`${title} is deleted.`);
  await expectCurrentTabFocused(page, 'Campaign status', 'Drafts');
});

/** Every picture's alt text in `scope`, as the browser holds it. */
const altsIn = (scope: Locator) =>
  scope.locator('img').evaluateAll((images) => images.map((i) => i.getAttribute('alt')));

/** None of the payloads below became an element: no picture from `src=x`, no handler. */
async function expectNoInjectedMarkup(page: Page) {
  await expect(page.locator('img[src="x"], img[onerror], svg[onload]')).toHaveCount(0);
}

test('Taylor’s campaign words stay words: preview, Home, list and history (A105.4)', async ({
  page,
}, testInfo) => {
  const run = Date.now() % 100000;
  const title = `<img src=x onerror=alert(1)> ${run}`;
  const firstSubtitle = '<img src=x onerror=alert(2)>';
  const subtitle = '<script>alert(3)</script><img src=x onerror=alert(4)>';
  const words = '<svg onload=alert(5)>';
  const alt = '"><img src=x onerror=alert(6)>';
  // Any alert, confirm or prompt is a payload that ran.
  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    if (dialog.type() === 'beforeunload') return void dialog.accept();
    dialogs.push(`${dialog.type()}: ${dialog.message()}`);
    return void dialog.dismiss();
  });

  await signInStaff(page, STAFF.editor, '/admin/campaigns/new');
  await page.getByText('Home carousel', { exact: true }).click();
  await page.getByLabel('Title', { exact: true }).fill(title);
  await page.getByLabel('Subtitle (optional)').fill(firstSubtitle);
  await page.getByRole('button', { name: 'Use an https address instead' }).click();
  await page.getByLabel('Picture address').fill('/Blog/blog1.png');
  await page.getByLabel('Picture address').blur();
  await page.getByLabel('Describe the picture').check();
  await page.getByLabel('Description', { exact: true }).fill(alt);
  await page.getByLabel('Add a button').check();
  await page.getByLabel('Button words').fill(words);

  // The preview draws the storefront's own parts: the words are text, the alt an attribute.
  if (!isWide(testInfo)) await page.getByRole('tab', { name: 'Preview' }).click();
  const preview = page.getByRole('complementary', { name: 'Preview' });
  await expect(preview.getByText(title, { exact: true }).first()).toBeVisible();
  await expect(preview.getByText(firstSubtitle, { exact: true }).first()).toBeVisible();
  await expect(preview.getByText(words, { exact: true }).first()).toBeVisible();
  expect(await altsIn(preview)).toContain(alt);
  await expectNoInjectedMarkup(page);
  if (!isWide(testInfo)) await page.getByRole('tab', { name: 'Edit' }).click();

  // A draft first, so History has an earlier version to compare.
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page).toHaveURL(/\/admin\/campaigns\/[0-9a-f-]{36}$/);
  await expect(liveRegion(page)).toContainText('Saved as a draft.');
  const address = new URL(page.url()).pathname;
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();

  let live = false;
  try {
    await page.getByLabel('Subtitle (optional)').fill(subtitle);
    await page.getByLabel('Now', { exact: true }).check();
    // A week on, at noon in Boston (the presets count from a start date, and Now has none).
    const weekOn = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(
      new Date(Date.now() + 7 * 86_400_000),
    );
    await page.getByLabel('End date (Boston time)').fill(weekOn);
    await page.getByLabel('End time (Boston time)').fill('12:00');
    live = true;
    await page.getByRole('button', { name: 'Save and go live now' }).click();
    await expect(liveRegion(page)).toContainText(`${title} is live.`);

    // On Home, where every visitor reads it. The start is the database's clock and Home decides
    // at the app server's, so a load in the moment they differ shows it from the next one.
    const home = page.locator('main');
    await expect(async () => {
      await open(page, '/');
      await expect(home.locator('h2, h3').filter({ hasText: title }).first()).toHaveText(title, {
        timeout: 2_000,
      });
    }).toPass({ timeout: 15_000 });
    await expect(home.getByText(subtitle, { exact: true }).first()).toBeAttached();
    await expect(home.locator('a').filter({ hasText: words }).first()).toHaveText(words);
    expect(await altsIn(home)).toContain(alt);
    await expectNoInjectedMarkup(page);

    // In the list, by the run's number.
    await open(page, `/admin/campaigns?q=${run}`);
    await expect(itemFor(page, testInfo, title)).toBeVisible();
    await expectNoInjectedMarkup(page);

    // In History: the draft's words against now's, side by side.
    await open(page, `${address}?view=history`);
    await page.getByRole('button', { name: 'Compare with now' }).first().click();
    const compared = page.locator('dl');
    await expect(compared.getByText(firstSubtitle)).toBeVisible();
    await expect(compared.getByText(subtitle)).toBeVisible();
    await expectNoInjectedMarkup(page);
  } finally {
    // Off the site again, whatever happened above.
    if (live) await open(page, address);
    const end = page.getByRole('button', { name: 'End now' }).first();
    if (live && (await end.count()) > 0) {
      await end.click();
      await page
        .getByRole('dialog', { name: `End ${title} now?` })
        .getByRole('button', { name: 'End now' })
        .click();
      await expect(liveRegion(page)).toContainText(`${title} has ended.`);
    }
  }
  expect(dialogs).toEqual([]);
});

test('Daniel switches LASTONE off, reads what happens, and undoes it', async ({
  page,
}, testInfo) => {
  const secret = skipWithoutAdmin();
  await signInAdmin(page, secret, '/admin/coupons?q=LASTONE');
  const row = itemFor(page, testInfo, 'LASTONE');
  const menu = row.getByRole('button', { name: 'More actions for LASTONE' });
  const dialog = page.getByRole('dialog', { name: 'Switch off LASTONE?' });

  // Kept on, focus goes back to the menu's button (the focus table), at 375 the card's.
  await menu.click();
  await page.getByRole('menuitem', { name: 'Switch off…' }).click();
  await dialog.getByRole('button', { name: 'Keep it on' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(menu).toBeFocused();

  await menu.click();
  await page.getByRole('menuitem', { name: 'Switch off…' }).click();
  await expect(dialog.getByText(/Customers who try LASTONE will read/)).toBeVisible();
  await expectAccessibleBothThemes(page);
  await dialog.getByRole('button', { name: 'Switch off' }).click();
  await expect(liveRegion(page)).toContainText('LASTONE is off.');
  await expect(row.getByText('Off', { exact: true })).toBeVisible();

  const undo = row.getByRole('button', { name: 'Undo switching off LASTONE' });
  await expect.poll(() => uncovered(undo)).toBe(true);
  await undo.press('Enter');
  await expect(liveRegion(page)).toContainText('LASTONE is on again.');
  // Undone: focus on the row's menu button, never left on the page (design 3.1).
  await expect(menu).toBeFocused();
});

test('Daniel switches LASTONE off from its page once "What happens" has loaded', async ({
  page,
}, testInfo) => {
  const secret = skipWithoutAdmin();
  await signInAdmin(page, secret, '/admin/coupons?q=LASTONE');
  await itemFor(page, testInfo, 'LASTONE').getByRole('link', { name: 'LASTONE' }).click();
  const heading = page.getByRole('heading', { level: 1, name: 'LASTONE' });
  await expect(heading).toBeVisible();
  await listenToLiveRegion(page);
  const header = page.locator('header').filter({ has: heading });
  const dialog = page.getByRole('dialog', { name: 'Switch off LASTONE?' });
  const confirm = dialog.getByRole('button', { name: 'Switch off', exact: true });

  // Blocked until ready: "Switch off" can't be pressed while "What happens" is checking.
  await holdReads(page, 2_000);
  try {
    await header.getByRole('button', { name: 'Switch off', exact: true }).click();
    await expect(dialog.getByText('Checking…')).toBeVisible();
    await expect(confirm).toHaveAttribute('aria-disabled', 'true');
    // A press then does nothing (forced: the button is disabled to Playwright too).
    await confirm.click({ force: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(/Customers who try LASTONE will read/)).toBeVisible();
    await expect(confirm).not.toHaveAttribute('aria-disabled', 'true');
  } finally {
    releaseAnswers(page);
  }

  // Done: the heading takes focus (the focus table), then the strip's Undo puts it back.
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  await expectHeard(page, 'LASTONE is off.');
  await expect(heading).toBeFocused();
  await page.getByRole('button', { name: 'Undo switch-off', exact: true }).click();
  await expectHeard(page, 'LASTONE is on again.');
  await expect(heading).toBeFocused();
});

test('Daniel raises KBBQ5 to $7 off and the review warns its words still say $5 (Q1)', async ({
  page,
}, testInfo) => {
  const secret = skipWithoutAdmin();
  await signInAdmin(page, secret, '/admin/coupons?q=KBBQ5');
  await itemFor(page, testInfo, 'KBBQ5').getByRole('link', { name: 'KBBQ5' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'KBBQ5' })).toBeVisible();
  await page.getByLabel('Amount off').fill('7');
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();

  const review = page.getByRole('dialog', { name: 'Save changes to KBBQ5?' });
  await expect(review.getByText('What changes')).toBeVisible();
  // An end nobody touched is neither listed nor changed (S2).
  await expect(review.getByRole('term').filter({ hasText: /^Ends$/ })).toHaveCount(0);
  // It warns and doesn't block: "Save changes" stays ready.
  await expect(
    review.getByText(
      "What customers read still names $5: '$5 off Korean dishes over $25'. Keep editing to change it, or save as it is.",
    ),
  ).toBeVisible();
  await expect(review.getByRole('button', { name: 'Save changes' })).not.toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await review.getByRole('button', { name: 'Keep editing' }).click();
  await expect(review).toHaveCount(0);
});

test('Daniel creates a coupon through the review, then deletes it', async ({ page }) => {
  const secret = skipWithoutAdmin();
  await signInAdmin(page, secret, '/admin/coupons/new');
  await expect(page.getByRole('heading', { level: 1, name: 'New coupon' })).toBeVisible();

  // The schema's own words, before anything is sent.
  await page.getByRole('button', { name: 'Create coupon' }).click();
  await expect(
    page.getByRole('link', { name: /^What customers read: Write what customers read\.$/ }),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Make one up' }).click();
  await expect(page.getByRole('textbox', { name: 'Code', exact: true })).toHaveValue(
    /^[A-Z2-9]{8}$/,
  );
  const code = await page.getByRole('textbox', { name: 'Code', exact: true }).inputValue();
  await page.getByRole('textbox', { name: 'What customers read' }).fill('$3 off any order');
  await page.getByText('$ off the food', { exact: true }).click();
  await page.getByLabel('Amount off').fill('3');
  await page.getByLabel('Uses in total').fill('10');
  const createButton = page.getByRole('button', { name: 'Create coupon' });
  await createButton.click();

  // "Keep editing" gives focus back to the button that opened the review.
  const review = page.getByRole('dialog', { name: `Create ${code}?` });
  await expect(review.getByText('What changes')).toBeVisible();
  await review.getByRole('button', { name: 'Keep editing' }).click();
  await expect(review).toHaveCount(0);
  await expect(createButton).toBeFocused();
  await createButton.click();
  await expect(review.getByText('What changes')).toBeVisible();
  await expectAccessibleBothThemes(page);
  await review.getByRole('button', { name: 'Create coupon' }).click();
  await expect(page).toHaveURL(/\/admin\/coupons\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { level: 1, name: code })).toBeVisible();
  await expect(liveRegion(page)).toContainText(`${code} is created.`);

  // Never used and never advertised: it can be deleted.
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  const remove = page.getByRole('dialog', { name: `Delete ${code}?` });
  await remove.getByRole('button', { name: 'Delete coupon' }).click();
  await expect(page).toHaveURL(/\/admin\/coupons$/);
  await expect(liveRegion(page)).toContainText(`${code} is deleted.`);
  await expectCurrentTabFocused(page, 'Coupon status', 'On');
});
