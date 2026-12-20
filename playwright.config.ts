import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.E2E_PORT ?? 3456);
const baseURL = process.env.E2E_BASE_URL ?? `http://localhost:${port}`;
// The recorded stand-in for the public Photon geocoder (tests/e2e/photon-stub.mjs).
const photonPort = Number(process.env.PHOTON_STUB_PORT ?? 3480);
// F19 2.2: with E2E_SERVER_LOG set, the test server's output goes to that file (kept as a CI
// artifact) instead of being dropped, so a failure can be matched with the server's own log.
const serverLog = process.env.E2E_SERVER_LOG;

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  // Locally the default (half the cores) starts so many browsers that a dev machine running the
  // Docker stack runs out of memory. E2E_WORKERS overrides it.
  workers: process.env.CI ? undefined : Number(process.env.E2E_WORKERS ?? 4),
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  // Prices, quotes and address checks come from the server; under a loaded machine or a shared
  // CI runner they can take longer than the 5 s default to settle.
  expect: { timeout: 10_000 },
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'smoke', testMatch: /smoke\.spec\.ts/, use: { ...devices['Desktop Chrome'] } },
    {
      name: 'smoke-mobile',
      testMatch: /smoke\.spec\.ts/,
      use: { ...devices['Pixel 7'] },
    },
    // The storefront at the design's phone and desktop widths.
    {
      name: 'storefront-375',
      testMatch: /e2e\/storefront\/.*\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 375, height: 812 },
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      name: 'storefront-1440',
      testMatch: /e2e\/storefront\/.*\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    // Sign-in and account pages (F2). They create accounts and wait for emails, so each test
    // gets more time than a storefront page needs.
    {
      name: 'account-375',
      testMatch: /e2e\/account\/.*\.spec\.ts/,
      timeout: 90_000,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 375, height: 812 },
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      name: 'account-1440',
      testMatch: /e2e\/account\/.*\.spec\.ts/,
      timeout: 90_000,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    // The partner app (F6) at the design's phone widths and desktop. They need the partner
    // fixtures (`npm run seed:partners` first), so they run only with E2E_PARTNER=1.
    ...(process.env.E2E_PARTNER === '1'
      ? [
          ...[
            { width: 360, height: 760, name: 'partner-360' },
            { width: 375, height: 812, name: 'partner-375' },
          ].map(({ width, height, name }) => ({
            name,
            testMatch: /e2e\/partner\/.*\.spec\.ts/,
            timeout: 90_000,
            use: {
              ...devices['Desktop Chrome'],
              viewport: { width, height },
              isMobile: true,
              hasTouch: true,
            },
          })),
          {
            name: 'partner-1440',
            testMatch: /e2e\/partner\/.*\.spec\.ts/,
            timeout: 90_000,
            use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
          },
          // F8: one delivery from the offer to the door, after the projects above (it reuses
          // their couriers and orders), checking 360, 375 and 1440 px on the way.
          {
            name: 'partner-flows-375',
            testMatch: /e2e\/partner-flows\/.*\.spec\.ts/,
            dependencies: ['partner-360', 'partner-375', 'partner-1440'],
            timeout: 420_000,
            use: {
              ...devices['Desktop Chrome'],
              viewport: { width: 375, height: 812 },
              isMobile: true,
              hasTouch: true,
            },
          },
        ]
      : []),
    // The staff tools and the live order (F5). They need the seeded staff and the board's
    // fixtures (`npm run seed:board` first), so they run only with E2E_ADMIN=1.
    ...(process.env.E2E_ADMIN === '1'
      ? [
          {
            name: 'admin-375',
            testMatch: /e2e\/admin\/.*\.spec\.ts/,
            timeout: 90_000,
            use: {
              ...devices['Desktop Chrome'],
              viewport: { width: 375, height: 812 },
              isMobile: true,
              hasTouch: true,
            },
          },
          {
            name: 'admin-1024',
            testMatch: /e2e\/admin\/.*\.spec\.ts/,
            timeout: 90_000,
            use: { ...devices['Desktop Chrome'], viewport: { width: 1024, height: 768 } },
          },
          {
            name: 'admin-1440',
            testMatch: /e2e\/admin\/.*\.spec\.ts/,
            timeout: 90_000,
            use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
          },
          // Flows that change the fixtures for good (a refusal, then "Order again"): after the
          // projects above, one viewport at a time; each resets the fixtures first.
          {
            name: 'admin-flows-1440',
            testMatch: /e2e\/admin-flows\/.*\.spec\.ts/,
            dependencies: ['admin-375', 'admin-1024', 'admin-1440'],
            timeout: 120_000,
            use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
          },
          {
            name: 'admin-flows-375',
            testMatch: /e2e\/admin-flows\/.*\.spec\.ts/,
            dependencies: ['admin-flows-1440'],
            timeout: 120_000,
            use: {
              ...devices['Desktop Chrome'],
              viewport: { width: 375, height: 812 },
              isMobile: true,
              hasTouch: true,
            },
          },
          // Timers on the board (repeat chime, undo window, hidden-tab count) and "86 it" on the
          // menu: they change fixtures and dishes, so they run last, on their own.
          {
            name: 'admin-timing-1440',
            testMatch: /e2e\/admin-timing\/.*\.spec\.ts/,
            dependencies: ['admin-flows-375'],
            timeout: 180_000,
            use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
          },
          // F9: rating a delivered order. It resets the board's fixtures and delivers two of them
          // by hand, so it runs after everything else, at 1440 and at the design's 375 × 667.
          {
            name: 'rating-flows-1440',
            testMatch: /e2e\/rating-flows\/.*\.spec\.ts/,
            dependencies: ['admin-timing-1440'],
            timeout: 120_000,
            use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
          },
          {
            name: 'rating-flows-375',
            testMatch: /e2e\/rating-flows\/.*\.spec\.ts/,
            dependencies: ['rating-flows-1440'],
            timeout: 120_000,
            use: {
              ...devices['Desktop Chrome'],
              viewport: { width: 375, height: 667 },
              isMobile: true,
              hasTouch: true,
            },
          },
        ]
      : []),
    // F10: help requests, store credit, reports and the support queue. `support-setup` puts the
    // support fixtures back once (`npm run seed:support`); each spec file then keeps to its own
    // orders and cases, and a test that changes them runs at one width only (the staff decisions in
    // their own project, last). They need the
    // seeded staff, partners and board, so they run only with E2E_ADMIN=1.
    ...(process.env.E2E_ADMIN === '1'
      ? [
          {
            name: 'support-setup',
            testMatch: /e2e\/support\/setup\.ts/,
            timeout: 180_000,
          },
          ...[
            { width: 375, height: 812, name: 'support-375', phone: true },
            { width: 1024, height: 768, name: 'support-1024', phone: false },
            { width: 1440, height: 900, name: 'support-1440', phone: false },
          ].map(({ width, height, name, phone }) => ({
            name,
            testMatch: /e2e\/support\/.*\.spec\.ts/,
            testIgnore: /e2e\/support\/decisions\.spec\.ts/,
            dependencies: ['support-setup'],
            timeout: 120_000,
            use: {
              ...devices['Desktop Chrome'],
              viewport: { width, height },
              ...(phone ? { isMobile: true, hasTouch: true } : {}),
            },
          })),
          // Staff decisions change cases 501, 503, 505 and 506 for good: after the read-only
          // projects above, at 1440 only.
          {
            name: 'support-decisions',
            testMatch: /e2e\/support\/decisions\.spec\.ts/,
            dependencies: ['support-375', 'support-1024', 'support-1440'],
            timeout: 120_000,
            use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
          },
        ]
      : []),
    // F11: the user list, account pages, the ban screen and two-factor setup. `users-setup` puts the
    // users fixtures back once (`npm run seed:users`); the read-only specs run at the design's
    // three widths, then the flows that change Priya's account (and put it back) at 1440 only.
    ...(process.env.E2E_ADMIN === '1'
      ? [
          { name: 'users-setup', testMatch: /e2e\/users\/setup\.ts/, timeout: 180_000 },
          ...[
            { width: 375, height: 812, name: 'users-375', phone: true },
            { width: 1024, height: 768, name: 'users-1024', phone: false },
            { width: 1440, height: 900, name: 'users-1440', phone: false },
          ].map(({ width, height, name, phone }) => ({
            name,
            testMatch: /e2e\/users\/.*\.spec\.ts/,
            dependencies: ['users-setup'],
            timeout: 120_000,
            use: {
              ...devices['Desktop Chrome'],
              viewport: { width, height },
              ...(phone ? { isMobile: true, hasTouch: true } : {}),
            },
          })),
          {
            name: 'users-flows',
            testMatch: /e2e\/users-flows\/.*\.spec\.ts/,
            dependencies: ['users-375', 'users-1024', 'users-1440'],
            timeout: 180_000,
            use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
          },
        ]
      : []),
    // F12: campaigns and coupons. `promotions-setup` puts the promotions fixtures back once
    // (`npm run seed:promotions`); the read-only specs run at the design's three widths, then the
    // flows that change campaigns and codes (and put them back) at 1440, then at 375.
    ...(process.env.E2E_ADMIN === '1'
      ? [
          {
            name: 'promotions-setup',
            testMatch: /e2e\/promotions\/setup\.ts/,
            timeout: 180_000,
          },
          ...[
            { width: 375, height: 812, name: 'promotions-375', phone: true },
            { width: 1024, height: 768, name: 'promotions-1024', phone: false },
            { width: 1440, height: 900, name: 'promotions-1440', phone: false },
          ].map(({ width, height, name, phone }) => ({
            name,
            testMatch: /e2e\/promotions\/.*\.spec\.ts/,
            dependencies: ['promotions-setup'],
            timeout: 120_000,
            use: {
              ...devices['Desktop Chrome'],
              viewport: { width, height },
              ...(phone ? { isMobile: true, hasTouch: true } : {}),
            },
          })),
          {
            name: 'promotions-flows-1440',
            testMatch: /e2e\/promotions-flows\/.*\.spec\.ts/,
            dependencies: ['promotions-375', 'promotions-1024', 'promotions-1440'],
            timeout: 120_000,
            use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
          },
          {
            name: 'promotions-flows-375',
            testMatch: /e2e\/promotions-flows\/.*\.spec\.ts/,
            dependencies: ['promotions-flows-1440'],
            timeout: 120_000,
            use: {
              ...devices['Desktop Chrome'],
              viewport: { width: 375, height: 812 },
              isMobile: true,
              hasTouch: true,
            },
          },
        ]
      : []),
    // F17: the bell, the inboxes, the settings and the unsubscribe page, across the storefront,
    // the staff tools and the partner app. They need the seeded staff and partners, so they run
    // with E2E_ADMIN=1, at 1440 and then at 375 (they change rows and put them back).
    ...(process.env.E2E_ADMIN === '1'
      ? [
          {
            name: 'notifications-1440',
            testMatch: /e2e\/notifications\/.*\.spec\.ts/,
            timeout: 120_000,
            use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
          },
          {
            name: 'notifications-375',
            testMatch: /e2e\/notifications\/.*\.spec\.ts/,
            dependencies: ['notifications-1440'],
            timeout: 120_000,
            use: {
              ...devices['Desktop Chrome'],
              viewport: { width: 375, height: 812 },
              isMobile: true,
              hasTouch: true,
            },
          },
        ]
      : []),
    // F19: the error pages (H6) and the site-wide accessibility and overflow sweep (H1, V6), at
    // the design's phone width and desktop. The sweep's signed-in pages need the seeded staff and
    // partners, and skip without them (the nightly feature workflow has them).
    ...[
      { width: 375, height: 812, name: 'hardening-375', phone: true },
      { width: 1440, height: 900, name: 'hardening-1440', phone: false },
    ].map(({ width, height, name, phone }) => ({
      name,
      testMatch: /e2e\/hardening\/.*\.spec\.ts/,
      timeout: 180_000,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width, height },
        ...(phone ? { isMobile: true, hasTouch: true } : {}),
      },
    })),
    // F12.5: the menu admin. `menu-setup` puts the menu fixtures back once
    // (`npm run seed:menu-admin`); the read-only specs run at the design's three widths, then the
    // flows that change dishes (and put them back) at 1440.
    ...(process.env.E2E_ADMIN === '1'
      ? [
          {
            name: 'menu-setup',
            testMatch: /e2e\/menu-admin\/setup\.ts/,
            timeout: 180_000,
          },
          ...[
            { width: 375, height: 812, name: 'menu-375', phone: true },
            { width: 1024, height: 768, name: 'menu-1024', phone: false },
            { width: 1440, height: 900, name: 'menu-1440', phone: false },
          ].map(({ width, height, name, phone }) => ({
            name,
            testMatch: /e2e\/menu-admin\/.*\.spec\.ts/,
            dependencies: ['menu-setup'],
            timeout: 120_000,
            use: {
              ...devices['Desktop Chrome'],
              viewport: { width, height },
              ...(phone ? { isMobile: true, hasTouch: true } : {}),
            },
          })),
          {
            name: 'menu-flows-1440',
            testMatch: /e2e\/menu-admin-flows\/.*\.spec\.ts/,
            dependencies: ['menu-375', 'menu-1024', 'menu-1440'],
            timeout: 180_000,
            use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
          },
        ]
      : []),
    // F13: the blog's staff screens. The read-only specs run at 375 and 1440 against the seed's
    // posts; then the flows that change posts and tags (and put them back) at 1440.
    ...(process.env.E2E_ADMIN === '1'
      ? [
          ...[
            { width: 375, height: 812, name: 'blog-375', phone: true },
            { width: 1440, height: 900, name: 'blog-1440', phone: false },
          ].map(({ width, height, name, phone }) => ({
            name,
            testMatch: /e2e\/blog-admin\/.*\.spec\.ts/,
            timeout: 120_000,
            use: {
              ...devices['Desktop Chrome'],
              viewport: { width, height },
              ...(phone ? { isMobile: true, hasTouch: true } : {}),
            },
          })),
          {
            name: 'blog-flows-1440',
            testMatch: /e2e\/blog-admin-flows\/.*\.spec\.ts/,
            dependencies: ['blog-375', 'blog-1440'],
            timeout: 180_000,
            use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
          },
        ]
      : []),
    // F14: the contact form and the staff inbox, at 375 and 1440. The inbox flow sends its own
    // message first, so it needs no seeded one; staff sign in with the sample accounts.
    ...(process.env.E2E_ADMIN === '1'
      ? [
          { width: 375, height: 812, name: 'contact-375', phone: true },
          { width: 1440, height: 900, name: 'contact-1440', phone: false },
        ].map(({ width, height, name, phone }) => ({
          name,
          testMatch: /e2e\/contact\/.*\.spec\.ts/,
          timeout: 120_000,
          use: {
            ...devices['Desktop Chrome'],
            viewport: { width, height },
            ...(phone ? { isMobile: true, hasTouch: true } : {}),
          },
        }))
      : []),
    // F15: the site pages and the site content screens, at 375 and 1440; the flows that publish
    // run at 1440 only (they put About back; the Terms gain a version).
    ...(process.env.E2E_ADMIN === '1'
      ? [
          { width: 375, height: 812, name: 'content-375', phone: true },
          { width: 1440, height: 900, name: 'content-1440', phone: false },
        ].map(({ width, height, name, phone }) => ({
          name,
          testMatch: /e2e\/content\/.*\.spec\.ts/,
          timeout: 120_000,
          use: {
            ...devices['Desktop Chrome'],
            viewport: { width, height },
            ...(phone ? { isMobile: true, hasTouch: true } : {}),
          },
        }))
      : []),
  ],
  // Tests run against a production build, the same thing users get.
  webServer: [
    {
      // Address searches get recorded answers instead of waiting on photon.komoot.io. Started
      // for a server given through E2E_BASE_URL too (F19 2.2): start that one with
      // PHOTON_TEST_URL=http://127.0.0.1:<PHOTON_STUB_PORT>/api/, and a stand-in already
      // running there is used as it is.
      command: 'node tests/e2e/photon-stub.mjs',
      url: `http://127.0.0.1:${photonPort}/api/?q=`,
      reuseExistingServer: Boolean(process.env.E2E_BASE_URL),
      timeout: 20_000,
      env: { PHOTON_STUB_PORT: String(photonPort) },
    },
    ...(process.env.E2E_BASE_URL
      ? []
      : [
          {
            command: serverLog
              ? `npx next start --port ${port} > "${serverLog}" 2>&1`
              : `npx next start --port ${port}`,
            url: baseURL,
            // Always start a fresh production server: reusing whatever already listens on the port
            // (a forgotten `next dev`, say) would test different code from what is being pushed.
            // To test a server that is already running, set E2E_BASE_URL instead.
            reuseExistingServer: false,
            timeout: 120_000,
            env: {
              BETTER_AUTH_URL: baseURL,
              NEXT_PUBLIC_SITE_URL: baseURL,
              NEXT_TELEMETRY_DISABLED: '1',
              // Test-only: each test sends its own X-Forwarded-For, so per-network limits stay apart
              // (tests/e2e/account/support.ts). A server given through E2E_BASE_URL needs it too.
              CLIENT_IP_FROM_HEADER: '1',
              // Test-only: lets DISPATCH_* shorten the dispatch timings for the courier tests.
              FOODZ_TEST_TIMING: '1',
              // Test-only: address search goes to the stand-in above (server/photon-test-url.ts).
              PHOTON_TEST_URL: `http://127.0.0.1:${photonPort}/api/`,
              // Test-only: /e2e-error fails on purpose, for the 500 page (server/e2e-error-route.ts).
              E2E_ERROR_ROUTE: '1',
              // "Try the demo" on /sign-in (server/demo-sign-in.ts), whatever the local .env says.
              DEMO_SIGN_IN: '1',
            },
          },
        ]),
  ],
});
