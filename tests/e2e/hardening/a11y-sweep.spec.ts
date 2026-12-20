import { AxeBuilder } from '@axe-core/playwright';
import type { BrowserContext, Page, TestInfo, WebSocketRoute } from '@playwright/test';
import { ACCOUNTS, DEMO_PASSWORD, expect, open, signIn, test } from '../account/support';
import { signInDemoAdmin } from '../admin/support';
import { PARTNERS, signInTo } from '../partner/support';
import { settleBeforeScan } from '../settle';

/*
 * F19 2.3: every page in the tree, signed out and as each side's demo account, at 375 and 1440 px
 * (the hardening projects), passes WCAG 2.2 AA (S H16), and none is wider than the screen at 320,
 * 375, 768 or 1280 px (S V6; checked once, in the 375 px project). A test collects every finding
 * and fails once at the end, so one run lists them all. The blog, contact and site pages (F13
 * to F15) are in CONTENT_ROUTES.
 */

const WIDTHS = [320, 375, 768, 1280] as const;
const SWEEP_TIMEOUT = 600_000;

/** A page to check: a fixed path, or one found from a list page (the first matching link). */
interface Route {
  path: string;
  /** Pick the first link under `path` whose address matches, and check that page instead. */
  firstLink?: RegExp;
  /** The page keeps a connection open (Stripe's scripts), so it never goes quiet: wait for hydration only. */
  neverQuiet?: true;
}

const SIGNED_OUT: Route[] = [
  { path: '/' },
  { path: '/menu' },
  { path: '/menu', firstLink: /^\/menu\/[a-z0-9-]+$/ },
  { path: '/sign-in' },
  { path: '/sign-up' },
  { path: '/forgot-password' },
  { path: '/reset-password' },
  { path: '/verify-email' },
  { path: '/deliver' },
  { path: '/credits' },
  { path: '/privacy' },
  { path: '/terms' },
  { path: '/unsubscribe/not-a-real-token' },
];

/** F13's blog, F14's contact form and F15's site pages, signed out. */
const CONTENT_ROUTES: Route[] = [
  { path: '/blog' },
  { path: '/blog', firstLink: /^\/blog\/(?!tag\/)[a-z0-9-]+$/ },
  { path: '/blog', firstLink: /^\/blog\/tag\/[a-z0-9-]+$/ },
  { path: '/contact' },
  { path: '/about' },
  { path: '/faq' },
  { path: '/refund-policy' },
];

const CUSTOMER: Route[] = [
  { path: '/account' },
  { path: '/account/orders' },
  { path: '/account/orders', firstLink: /^\/orders\/[0-9a-f-]+$/ },
  { path: '/account/addresses' },
  { path: '/account/addresses/new' },
  { path: '/account/cards' },
  { path: '/account/credit' },
  { path: '/account/favorites' },
  { path: '/account/notifications' },
  { path: '/account/notifications/settings' },
  { path: '/account/privacy' },
  { path: '/account/security' },
  { path: '/checkout', neverQuiet: true },
  { path: '/partner/apply' },
];

const PARTNER: Route[] = [
  { path: '/partner' },
  { path: '/partner/earnings' },
  { path: '/partner/notifications' },
  { path: '/partner/notifications/settings' },
  { path: '/partner/profile' },
  { path: '/partner/profile/notices' },
  { path: '/partner/profile/ratings' },
  { path: '/partner/profile/reports' },
  { path: '/partner/terms' },
];

const ADMIN: Route[] = [
  { path: '/admin/orders' },
  { path: '/admin/overview' },
  { path: '/admin/map' },
  { path: '/admin/menu' },
  { path: '/admin/menu', firstLink: /^\/admin\/menu\/[0-9a-f-]+$/ },
  { path: '/admin/coupons' },
  { path: '/admin/coupons', firstLink: /^\/admin\/coupons\/[0-9a-f-]+$/ },
  { path: '/admin/campaigns' },
  { path: '/admin/campaigns', firstLink: /^\/admin\/campaigns\/[0-9a-f-]+$/ },
  { path: '/admin/users' },
  { path: '/admin/users', firstLink: /^\/admin\/users\/[0-9a-f-]+$/ },
  { path: '/admin/partners' },
  { path: '/admin/partners', firstLink: /^\/admin\/partners\/[0-9a-f-]+$/ },
  { path: '/admin/partners/earnings' },
  { path: '/admin/support' },
  { path: '/admin/support', firstLink: /^\/admin\/support\/[0-9a-f-]+$/ },
  { path: '/admin/settings' },
  { path: '/admin/audit' },
  { path: '/admin/audit', firstLink: /^\/admin\/audit\/[0-9a-f-]+$/ },
  { path: '/admin/notifications' },
  { path: '/admin/notifications/settings' },
];

const checksWidths = (testInfo: TestInfo) => testInfo.project.name === 'hardening-375';

/**
 * Axe on the page as it is. With `wholePage` the screen is made as tall as the page first, so the
 * partner app's sticky bottom tabs never sit over a target a courier would scroll to (axe counts
 * a covered target as too small). Only there: on the storefront a taller screen sets off the
 * scroll-in animations, and axe would measure colours half-way through them.
 */
async function axeFindings(page: Page, wholePage: boolean): Promise<string[]> {
  await settleBeforeScan(page);
  const original = page.viewportSize();
  if (wholePage && original) {
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width: original.width, height: Math.min(height, 8000) });
    await settleBeforeScan(page);
  }
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  if (wholePage && original) await page.setViewportSize(original);
  return results.violations.map(
    (violation) =>
      `${violation.id}: ${violation.nodes
        .slice(0, 5)
        .map((node) => node.target.join(' '))
        .join(', ')}`,
  );
}

/** How far the page reaches past the screen at each width (nothing listed: it fits). */
async function overflowFindings(page: Page): Promise<string[]> {
  const original = page.viewportSize();
  const findings: string[] = [];
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: original?.height ?? 800 });
    // Two frames: layout, then anything a resize observer moves.
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    if (overflow > 0) findings.push(`${overflow}px wider than ${width}px`);
  }
  if (original) await page.setViewportSize(original);
  return findings;
}

async function openRoute(page: Page, route: Route, path: string) {
  if (!route.neverQuiet) return open(page, path);
  const response = await page.goto(path);
  await page.locator('html[data-hydrated]').waitFor({ state: 'attached', timeout: 20_000 });
  return response;
}

async function firstLinkOn(page: Page, pattern: RegExp): Promise<string | null> {
  const hrefs = await page
    .locator('main a[href]')
    .evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? ''));
  return hrefs.find((href) => pattern.test(href)) ?? null;
}

/** Visits each route and returns every finding as "<path>: <what>". */
async function sweep(
  page: Page,
  testInfo: TestInfo,
  routes: Route[],
  options: { tag?: string; wholePage?: boolean } = {},
) {
  const { tag = '', wholePage = false } = options;
  const findings: string[] = [];
  for (const route of routes) {
    await test.step(`${route.path}${route.firstLink ? ' (first link)' : ''}${tag}`, async () => {
      let path = route.path;
      const response = await openRoute(page, route, route.path);
      if (route.firstLink) {
        const found = await firstLinkOn(page, route.firstLink);
        if (!found) {
          testInfo.annotations.push({
            type: 'note',
            description: `no link like ${route.firstLink} on ${route.path}`,
          });
          return;
        }
        path = found;
        await openRoute(page, route, path);
      } else if ((response?.status() ?? 0) >= 500) {
        findings.push(`${path}${tag}: answered ${response?.status()}`);
      }
      for (const finding of await axeFindings(page, wholePage)) {
        findings.push(`${path}${tag}: ${finding}`);
      }
      if (checksWidths(testInfo)) {
        for (const finding of await overflowFindings(page)) {
          findings.push(`${path}${tag}: ${finding}`);
        }
      }
    });
  }
  return findings;
}

async function darkPartnerTheme(context: BrowserContext, baseURL: string | undefined) {
  await context.addCookies([{ name: 'foodz-partner-theme', value: 'dark', url: baseURL ?? '' }]);
}

test.describe('accessibility and width sweep', () => {
  test.describe.configure({ timeout: SWEEP_TIMEOUT });

  test('signed out', async ({ page }, testInfo) => {
    expect(await sweep(page, testInfo, [...SIGNED_OUT, ...CONTENT_ROUTES])).toEqual([]);
  });

  test('as the demo customer', async ({ page }, testInfo) => {
    test.skip(!DEMO_PASSWORD, 'DEMO_PASSWORD is not set (the demo accounts sign in with it).');
    await signIn(page, ACCOUNTS.demo, DEMO_PASSWORD);
    expect(await sweep(page, testInfo, CUSTOMER)).toEqual([]);
  });

  test('as the demo courier, in the light and the dark theme', async ({
    page,
    context,
    baseURL,
  }, testInfo) => {
    test.skip(!DEMO_PASSWORD, 'DEMO_PASSWORD is not set (the demo accounts sign in with it).');
    await signInTo(page, PARTNERS.riley);
    const light = await sweep(page, testInfo, PARTNER, { wholePage: true });
    await darkPartnerTheme(context, baseURL);
    const dark = await sweep(page, testInfo, PARTNER, { tag: ' (dark)', wholePage: true });
    expect([...light, ...dark]).toEqual([]);
  });

  test('as the demo admin', async ({ page }, testInfo) => {
    test.skip(!DEMO_PASSWORD, 'DEMO_PASSWORD is not set (the demo accounts sign in with it).');
    await signInDemoAdmin(page);
    expect(await sweep(page, testInfo, ADMIN)).toEqual([]);
  });
});

test.describe('the staff board while it reconnects', () => {
  test('its top bar fits a 320 px screen while it says Reconnecting…', async ({
    page,
  }, testInfo) => {
    test.skip(!checksWidths(testInfo), 'Widths are checked in the 375 px project.');
    test.skip(!DEMO_PASSWORD, 'DEMO_PASSWORD is not set (the demo accounts sign in with it).');
    // The board goes live, then the socket is cut and every new one refused, so it keeps trying.
    // The signal is the board's own channel (private-ops) subscribing on the page's latest socket:
    // the bell's channel can subscribe first, the chip says "Live" for the first 10 s before
    // anything connects, and the landing can open a second socket; a board that never connected
    // says "Not live" instead.
    let cut = false;
    const sockets: WebSocketRoute[] = [];
    const subscribed = new Set<WebSocketRoute>();
    await page.routeWebSocket(/.*/, (socket) => {
      if (cut) {
        void socket.close();
        return;
      }
      const server = socket.connectToServer();
      server.onMessage((message) => {
        const text = String(message);
        if (text.includes('subscription_succeeded') && text.includes('"channel":"private-ops.')) {
          subscribed.add(socket);
        }
        socket.send(message);
      });
      sockets.push(socket);
    });
    const boardLive = () => {
      const latest = sockets.at(-1);
      return latest !== undefined && subscribed.has(latest);
    };
    await signInDemoAdmin(page);
    await page.setViewportSize({ width: 320, height: 720 });
    await expect.poll(boardLive, { timeout: 30_000 }).toBe(true);
    await page.waitForLoadState('networkidle');
    await expect.poll(boardLive, { timeout: 30_000 }).toBe(true);
    await expect(page.getByRole('banner').getByText('Live', { exact: true })).toBeVisible();
    cut = true;
    for (const socket of sockets) await socket.close();
    await expect(page.getByText('Reconnecting…').first()).toBeVisible({ timeout: 30_000 });
    expect(await overflowFindings(page)).toEqual([]);
  });
});
