import type { Locator } from '@playwright/test';
import { expectNoSidewaysScroll, open } from '../account/support';
import { signInDemoAdmin, STAFF } from '../admin/support';
import { expectAccessibleBothThemes } from '../support/support';
import { expect, hydrated, isPhone, itemFor, signInStaff, test } from './support';

/*
 * F12's campaign screens, read-only (design 1, 2, 4, 7): Taylor's home and sidebar, "On the site
 * now", the list by status in the address, the timeline and its list, the builder with its preview
 * and its own checks before any save, history, and the gates for support and content editors. At
 * 375, 1024 and 1440, with axe in both colour schemes.
 */

test('Taylor lands on campaigns and reads what the site shows now', async ({ page }, testInfo) => {
  await signInStaff(page, STAFF.editor, '/admin');
  await expect(page).toHaveURL(/\/admin\/campaigns$/);
  await expect(page).toHaveTitle('Campaigns | Foodz Admin');
  const now = page.getByRole('region', { name: 'On the site now' });
  await expect(now.getByRole('article', { name: 'Announcement bar' })).toBeVisible();
  await expect(now.getByRole('article', { name: 'Home carousel' })).toBeVisible();
  await expect(now.getByRole('article', { name: 'Top of the menu' })).toBeVisible();
  // A hidden live campaign says why, in words (A103.4).
  await expect(now.getByText(/Hidden: FIRST100 has run out/)).toBeVisible();
  // Its title links to it (1.3).
  await expect(
    now
      .getByRole('listitem')
      .filter({ hasText: /Hidden: FIRST100/ })
      .getByRole('link', { name: 'First 100 orders', exact: true }),
  ).toHaveAttribute('href', /^\/admin\/campaigns\/[0-9a-f-]{36}$/);

  if (!isPhone(testInfo)) {
    await expect(page.getByRole('link', { name: 'Campaigns', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.getByRole('link', { name: /^Live, \d+ campaigns?$/ })).toHaveAttribute(
      'aria-current',
      'page',
    );
  }
  // Every live row says whether it's on the site, hidden or outranked (design 1.4).
  const first100 = itemFor(page, testInfo, 'First 100 orders');
  await expect(first100.getByText('Hidden', { exact: true })).toBeVisible();
  await expect(first100.getByText(/FIRST100 has run out/)).toBeVisible();
  await expectNoSidewaysScroll(page);
  await expectAccessibleBothThemes(page);

  // Search lives in the address; a code is found typed loosely.
  await page.getByLabel('Search title or code').fill('kbbq 5');
  await expect(page).toHaveURL(/q=kbbq/);
  await expect(itemFor(page, testInfo, 'Korean BBQ weekend')).toBeVisible();

  // Another tab keeps its own order; Drafts holds Lunar New Year feast.
  await open(page, '/admin/campaigns?tab=drafts');
  await expect(itemFor(page, testInfo, 'Lunar New Year feast')).toBeVisible();
  await expectAccessibleBothThemes(page);
});

test('the timeline lists each placement with exact times', async ({ page }, testInfo) => {
  await signInStaff(page, STAFF.editor, '/admin/campaigns?view=timeline');
  // In the graph (from lg) no bar drawn above it and no Now line covers a label's start (1.9).
  if (!isPhone(testInfo)) {
    const graph = page.locator('div[aria-hidden]').filter({ hasText: 'Now' }).last();
    await expect(graph.locator('span.truncate').first()).toBeVisible();
    const covered = await graph.locator('span.truncate').evaluateAll((labels) => {
      const now = [...document.querySelectorAll('span')]
        .find((one) => one.textContent === 'Now')
        ?.parentElement?.getBoundingClientRect();
      return labels.flatMap((label) => {
        // On screen, so the point can be hit-tested (at once: the page scrolls smoothly).
        label.scrollIntoView({ block: 'center', behavior: 'instant' });
        const box = label.getBoundingClientRect();
        if (box.width === 0) return [];
        const hit = document.elementFromPoint(box.left + 2, box.top + box.height / 2);
        const underBar = !hit || !label.parentElement?.contains(hit);
        const underNow = now ? now.right > box.left - 1 && now.left < box.left + 10 : false;
        return underBar || underNow ? [label.textContent] : [];
      });
    });
    expect(covered).toEqual([]);
  }
  await expect(page.getByRole('link', { name: 'Timeline' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  const weeks = page.getByRole('navigation', { name: 'Timeline weeks' });
  await expect(weeks.getByRole('button', { name: 'Earlier' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  const all = page.getByRole('region', { name: 'All campaigns' });
  for (const lane of ['Announcement bar', 'Home carousel', 'Top of the menu']) {
    await expect(all.getByRole('heading', { level: 3, name: lane })).toBeVisible();
  }
  await expect(all.getByRole('link', { name: 'Thai Friday flash' }).first()).toBeVisible();
  await expectNoSidewaysScroll(page);
  await expectAccessibleBothThemes(page);

  // "Later" moves the window by four weeks, in the address.
  await weeks.getByRole('link', { name: 'Later' }).click();
  await expect(page).toHaveURL(/view=timeline&from=\d{4}-\d{2}-\d{2}/);
  await expect(weeks.getByRole('link', { name: 'Earlier' })).toBeVisible();
});

test('the builder previews the bar and names every problem before saving', async ({
  page,
}, testInfo) => {
  await signInStaff(page, STAFF.editor, '/admin/campaigns/new');
  await expect(page).toHaveTitle('New campaign | Foodz Admin');
  await expect(page.getByRole('heading', { level: 1, name: 'New campaign' })).toBeVisible();

  await page.getByText('Announcement bar', { exact: true }).click();
  await expect(page.getByLabel('Title', { exact: true })).toBeVisible();
  // The bar has no picture, button or dishes (A107.1).
  await expect(page.getByRole('heading', { name: 'Picture (optional)' })).toHaveCount(0);
  await page.getByLabel('Title', { exact: true }).fill('Thai Friday flash');
  await page.getByLabel('Subtitle (optional)').fill('x'.repeat(101));
  await expect(page.getByText('101/100')).toBeVisible();

  // Below xl the preview is its own tab.
  const tabs = testInfo.project.name !== 'promotions-1440';
  if (tabs) await page.getByRole('tab', { name: 'Preview' }).click();
  const preview = page.getByRole('complementary', { name: 'Preview' });
  await expect(preview.getByRole('radiogroup', { name: 'Preview width' })).toBeVisible();
  await expect(preview.getByRole('region', { name: 'Preview, phone width' })).toBeVisible();
  // The stage is a picture: nothing in it can be reached.
  await expect(preview.getByRole('button', { name: 'Close announcement' })).toHaveCount(0);
  // At desktop width the caption gives the scale it's drawn at (design 2.11).
  await preview.getByRole('radio', { name: 'Desktop (1440)' }).click();
  await expect(preview.getByText(/^Desktop, 1440 px wide, shown at \d{1,3}%$/)).toBeVisible();
  await preview.getByRole('radio', { name: 'Phone (375)' }).click();
  if (tabs) await page.getByRole('tab', { name: 'Edit' }).click();

  // Nothing is sent until every field passes; the summary links to each (A104.5).
  await page.getByRole('button', { name: 'Save and schedule' }).click();
  await expect(page.getByText(/^Fix \d+ things? to save$/)).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'Subtitle: Keep the subtitle to 100 characters.' }),
  ).toBeVisible();
  await expect(page.getByRole('link', { name: 'Start: Enter a start date.' })).toBeVisible();
  await expect(page.getByLabel('Subtitle (optional)')).toHaveAttribute('aria-invalid', 'true');
  await expectNoSidewaysScroll(page);
  await expectAccessibleBothThemes(page);
});

test("a live campaign's builder: placement and start locked, then its history", async ({
  page,
}, testInfo) => {
  await signInStaff(page, STAFF.editor, '/admin/campaigns?q=Korean');
  await itemFor(page, testInfo, 'Korean BBQ weekend')
    .getByRole('link', { name: 'Korean BBQ weekend' })
    .click();
  await expect(page).toHaveTitle('Korean BBQ weekend | Foodz Admin');
  const h1 = page.getByRole('heading', { level: 1, name: 'Korean BBQ weekend' });
  await expect(h1).toBeVisible();
  // The status chip sits beside the title; the words under it give the end's date too (2.2).
  await expect(h1.locator('..').getByText('Live', { exact: true })).toBeVisible();
  const when =
    /(Mon|Tue|Wed|Thu|Fri|Sat|Sun), [A-Z][a-z]{2} \d{1,2}(, \d{4})?, \d{1,2}(:\d{2})? [ap]m$/;
  await expect(
    h1.locator('../..').getByText(new RegExp(`^ends in \\d+ days? · ${when.source}`)),
  ).toBeVisible();
  await expect(
    h1.locator('../..').getByText(new RegExp(`^Live, ends in \\d+ days?, ${when.source}`)),
  ).toHaveCount(1);
  await expect(
    page.getByText(/The placement can't change after it's been published/),
  ).toBeVisible();
  await expect(page.getByText(/so the start can't change/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'End now' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save changes (live)' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await expectNoSidewaysScroll(page);
  await expectAccessibleBothThemes(page);

  // "The start" shows the storefront's own words at the start: the seed runs it from a day ago
  // for 30 more days, so 31 days whatever the start's seconds (design 2.11).
  const tabs = testInfo.project.name !== 'promotions-1440';
  if (tabs) await page.getByRole('tab', { name: 'Preview' }).click();
  const preview = page.getByRole('complementary', { name: 'Preview' });
  await expect(preview.getByLabel('Show as at')).toHaveValue('start');
  await expect(
    preview
      .getByRole('region', { name: 'Preview, phone width' })
      .getByText('Ends in 31 days')
      .first(),
  ).toBeVisible();
  if (tabs) await page.getByRole('tab', { name: 'Edit' }).click();

  // From the keyboard, focus goes to the panel's heading and back (design 4, F11 2.1).
  const sections = page.getByRole('navigation', { name: 'Campaign sections' });
  await sections.getByRole('link', { name: 'History' }).press('Enter');
  await expect(page).toHaveURL(/view=history/);
  await expect(page).toHaveTitle('Korean BBQ weekend history | Foodz Admin');
  await expect(page.getByRole('heading', { level: 2, name: 'History' })).toBeFocused();
  // The current version says so once (design 4), however many quick actions came after it: the
  // fixtures keep the history earlier runs and reviews gave Korean BBQ weekend.
  const current = page.getByText(/^v\d+ · .+ · current$/);
  const older = page.getByRole('button', { name: 'Show older entries' });
  for (let pages = 0; pages < 10 && !(await current.isVisible()); pages += 1) {
    if (!(await older.isVisible())) break;
    await older.click();
    await expect(page.getByRole('button', { name: 'Loading…' })).toHaveCount(0);
  }
  await expect(current).toBeVisible();
  const compare = page.getByRole('button', { name: 'Compare with now' }).first();
  await compare.click();
  await expect(compare).toHaveAttribute('aria-expanded', 'true');
  await expectAccessibleBothThemes(page);
  await sections.getByRole('link', { name: 'Campaign' }).press('Enter');
  await expect(page).not.toHaveURL(/view=history/);
  await expect(page.getByRole('heading', { level: 1, name: 'Korean BBQ weekend' })).toBeFocused();
});

test('the list gives focus back after a dialog, dates every edit, and says when it is offline', async ({
  page,
  context,
}, testInfo) => {
  await signInStaff(page, STAFF.editor, '/admin/campaigns?q=Korean');
  const row = itemFor(page, testInfo, 'Korean BBQ weekend');
  const menu = row.getByRole('button', { name: 'More actions for Korean BBQ weekend' });

  // A dialog opened from a row's menu returns focus to that menu's button (the focus table).
  await menu.click();
  await page.getByRole('menuitem', { name: 'End now…' }).click();
  const dialog = page.getByRole('dialog', { name: 'End Korean BBQ weekend now?' });
  await dialog.getByRole('button', { name: 'Keep it live' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(menu).toBeFocused();

  // A card dates an edit made on another day; the time alone is for today (design 0).
  if (isPhone(testInfo)) {
    await open(page, '/admin/campaigns?tab=ended');
    await expect(
      page
        .locator('main ul > li p span')
        .filter({
          hasText:
            /^Edited by .+ · (Mon|Tue|Wed|Thu|Fri|Sat|Sun), [A-Z][a-z]{2} \d{1,2}(, \d{4})?, \d{1,2}:\d{2} [ap]m$/,
        })
        .first(),
    ).toBeVisible();
    return;
  }

  // Offline, another tab says so instead of showing this tab's rows as its own (design, States).
  await open(page, '/admin/campaigns');
  await context.setOffline(true);
  try {
    await page.getByRole('link', { name: /^Scheduled, \d+ campaigns?$/ }).click();
    await expect(
      page.getByText("You're offline. This list shows when you're back online."),
    ).toBeVisible();
    await expect(page.locator('main table').first()).toHaveAttribute('aria-busy', 'true');
  } finally {
    await context.setOffline(false);
  }
  await expect(
    page.getByText("You're offline. This list shows when you're back online."),
  ).toHaveCount(0);
  await expect(page.locator('main table caption').first()).toHaveText(/^Scheduled campaigns/);
});

test('the staff rail keeps Earnings and payouts with Partners, above the promotions', async ({
  page,
}, testInfo) => {
  test.skip(isPhone(testInfo), 'Phones get the drawer; the rail is 1024 and the sidebar 1440.');
  await signInDemoAdmin(page, '/admin/campaigns');
  await hydrated(page);
  // Design 1.1: the day's operations, then a separator, then Campaigns and Coupons.
  const nav = page.getByRole('navigation', { name: 'Staff' });
  const earnings = await nav.getByRole('link', { name: 'Earnings and payouts' }).boundingBox();
  const campaigns = await nav.getByRole('link', { name: 'Campaigns', exact: true }).boundingBox();
  expect(earnings?.y).toBeLessThan(campaigns?.y ?? 0);
});

/** An `aria-disabled` control drawn disabled: half opacity and the not-allowed cursor. */
async function looksDisabled(button: Locator) {
  await expect(button).toHaveAttribute('aria-disabled', 'true');
  await expect(button).toHaveCSS('opacity', '0.5');
  await expect(button).toHaveCSS('cursor', 'not-allowed');
}

/** A field's fill, border and text colours. */
function fieldLook(element: Element) {
  const style = getComputedStyle(element);
  return [style.backgroundColor, style.borderTopColor, style.color].join(' ');
}

test('the demo admin sees every change drawn disabled, and read-only fields alike', async ({
  page,
}, testInfo) => {
  test.skip(isPhone(testInfo), 'One width with the header actions as buttons is enough.');
  await signInDemoAdmin(page, '/admin/campaigns?q=Korean');
  await itemFor(page, testInfo, 'Korean BBQ weekend')
    .getByRole('link', { name: 'Korean BBQ weekend', exact: true })
    .click();
  const heading = page.getByRole('heading', { level: 1, name: 'Korean BBQ weekend' });
  await expect(heading).toBeVisible();
  const header = page.locator('header').filter({ has: heading });
  for (const name of ['Pause', 'Duplicate', 'End now']) {
    await looksDisabled(header.getByRole('button', { name, exact: true }));
  }
  // End now isn't drawn destructive while it can't be used: neutral, like the others.
  const end = header.getByRole('button', { name: 'End now', exact: true });
  const pause = header.getByRole('button', { name: 'Pause', exact: true });
  await expect(end).toHaveCSS('color', await pause.evaluate((el) => getComputedStyle(el).color));
  await expect(end).toHaveCSS(
    'border-top-color',
    await pause.evaluate((el) => getComputedStyle(el).borderTopColor),
  );
  // The Subtitle reads as read-only, as Title does, and neither answers the pointer.
  const titleField = page.getByRole('textbox', { name: 'Title', exact: true });
  const subtitleField = page.getByRole('textbox', { name: 'Subtitle (optional)' });
  await page.mouse.move(1, 1);
  const title = await titleField.evaluate(fieldLook);
  expect(await subtitleField.evaluate(fieldLook)).toBe(title);
  for (const field of [titleField, subtitleField]) {
    await field.hover();
    expect(await field.evaluate(fieldLook)).toBe(title);
  }
  // The schedule's locked values too, though their fieldset is disabled (design 0, "Locked
  // fields": read-only, not disabled-grey).
  for (const name of ['End date (Boston time)', 'End time (Boston time)']) {
    expect(await page.getByLabel(name, { exact: true }).evaluate(fieldLook)).toBe(title);
  }

  await open(page, '/admin/coupons?q=KBBQ5');
  await itemFor(page, testInfo, 'KBBQ5').getByRole('link', { name: 'KBBQ5' }).click();
  const code = page.getByRole('heading', { level: 1, name: 'KBBQ5' });
  await expect(code).toBeVisible();
  const couponHeader = page.locator('header').filter({ has: code });
  for (const name of ['Duplicate', 'Switch off']) {
    await looksDisabled(couponHeader.getByRole('button', { name, exact: true }));
  }
});

test('support gets the gate at campaigns, with no campaign data', async ({ page }) => {
  await signInStaff(page, STAFF.support, '/admin/campaigns');
  await expect(
    page.getByRole('heading', { level: 1, name: "You don't have access to this page" }),
  ).toBeVisible();
  await expect(
    page.getByText("You don't have access to campaigns. Ask an admin if you need it."),
  ).toBeVisible();
  await expect(page.getByText('Korean BBQ weekend')).toHaveCount(0);
  await expect(page).toHaveTitle('No access | Foodz Admin');
});

test('the kitchen tablet gets no campaign or coupon data and hears none of their changes', async ({
  page,
  baseURL,
}, testInfo) => {
  test.skip(!testInfo.project.name.endsWith('-1024'), 'The kitchen tablet is 1024 wide.');
  const site = new URL(baseURL ?? '');
  // The bar live as the test runs, whichever campaign holds it (the seed's clock moves on): read
  // from the storefront a guest gets, before the kitchen signs in.
  const home = await (await page.request.get('/')).text();
  const bar = /campaignId\\?":\\?"([0-9a-f-]{36})\\?",\\?"title\\?":\\?"([^"\\]+)\\?"/.exec(home);
  expect(bar, 'a campaign holds the announcement bar').not.toBeNull();
  const barId = bar?.[1] ?? '';
  const barTitle = bar?.[2] ?? '';
  const barCode = /\\?"code\\?":\\?"([A-Z0-9]+)\\?"/.exec(home.slice(bar?.index ?? 0))?.[1];
  await signInStaff(page, STAFF.kitchen, '/admin/orders');
  await expect(page.getByRole('heading', { level: 1, name: 'Order board' })).toBeVisible();
  // From here on, what the kitchen reads: the sign-in page before it is the storefront's, bar and
  // all, which any guest gets.
  const bodies: Promise<string>[] = [];
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (url.origin !== site.origin || url.pathname.startsWith('/_next/static')) return;
    // A body still streaming after 5 s (a live connection) is left out rather than waited for.
    const late = new Promise<string>((resolve) => setTimeout(() => resolve(''), 5_000));
    bodies.push(Promise.race([response.text().catch(() => ''), late]));
  });
  await open(page, '/admin/orders');
  await expect(page.getByRole('heading', { level: 1, name: 'Order board' })).toBeVisible();
  await expect(page.getByRole('link', { name: /^(Campaigns|Coupons)$/ })).toHaveCount(0);
  await open(page, '/admin/campaigns');
  await expect(
    page.getByRole('heading', { level: 1, name: "You don't have access to this page" }),
  ).toBeVisible();
  await open(page, '/admin/coupons');
  await expect(
    page.getByRole('heading', { level: 1, name: "You don't have access to this page" }),
  ).toBeVisible();
  // No page or answer the kitchen read carries a campaign (design, open item 10).
  const read = (await Promise.all(bodies)).join('\n');
  for (const title of ['Korean BBQ weekend', 'Thai Friday flash', 'Lunar New Year feast']) {
    expect(read).not.toContain(title);
  }
  // Nor the live bar, not even in the site's 404 that Next sends with every page (A118.3).
  expect(read).not.toContain(barId);
  expect(read).not.toContain(barTitle);
  if (barCode) expect(read).not.toContain(barCode);
  expect(read).not.toContain('campaignId');
  // Nor may it listen for their changes.
  const period = Math.floor(Date.now() / 30_000);
  for (const channel of ['private-campaigns', 'private-coupons']) {
    const answer = await page.request.post('/api/realtime/auth', {
      headers: {
        origin: site.origin,
        'content-type': 'application/x-www-form-urlencoded',
      },
      data: `socket_id=1234.5678&channel_name=${channel}.e${period}`,
    });
    expect(answer.status()).toBe(403);
  }
});

test('support at a new coupon gets the gate, titled No access, and goes back to coupons (N4)', async ({
  page,
}) => {
  await signInStaff(page, STAFF.support, '/admin/coupons/new');
  await expect(
    page.getByRole('heading', { level: 1, name: "You don't have access to this page" }),
  ).toBeVisible();
  await expect(
    page.getByText('Only an admin can create coupons. Ask one if you need a new code.'),
  ).toBeVisible();
  await expect(page).toHaveTitle('No access | Foodz Admin');
  await page.getByRole('link', { name: 'Back to coupons' }).click();
  await expect(page).toHaveURL(/\/admin\/coupons$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Coupons' })).toBeVisible();
});

test('a content editor at coupons is sent back to campaigns', async ({ page }) => {
  await signInStaff(page, STAFF.editor, '/admin/coupons');
  await expect(
    page.getByText("You don't have access to coupons. Ask an admin if you need it."),
  ).toBeVisible();
  await expect(page.getByRole('link', { name: 'Back to campaigns' })).toBeVisible();
  await expect(page.getByText('KBBQ5')).toHaveCount(0);
});
