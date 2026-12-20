import type { Page } from '@playwright/test';
import {
  expect,
  expectNoAxeViolations,
  isPhone,
  SAMPLE_PASSWORD,
  signInDemoAdmin,
  signInStaff,
  STAFF,
  test,
} from './support';

/*
 * The overview (F16 A214 to A237): the demo admin sees Today so far and all nine sections,
 * changes the range in the address and reads a chart as a table; SUPPORT never sees Sales,
 * Payments or Couriers; the content editor sees only Campaigns and Dishes; KITCHEN gets the
 * no-access page. Read-only: nothing here writes. Runs with E2E_ADMIN=1 like the other admin
 * specs; the figures come from whatever the seed holds, so only the page's shape is asserted.
 */

const ALL = [
  'Sales',
  'Orders and customers',
  'Payments',
  'Refunds and cancellations',
  'Codes',
  'Campaigns',
  'Dishes',
  'Delivery and kitchen',
  'Couriers',
];

test.beforeEach(() => {
  test.skip(!SAMPLE_PASSWORD, 'Needs the sample password (E2E_SEED_OUTPUT).');
});

const sectionHeading = (page: Page, name: string) =>
  page.getByRole('heading', { level: 2, name, exact: true });

/** Every section has its figures, its empty sentence or its error, never a skeleton. */
async function settled(page: Page, names: readonly string[]) {
  for (const name of names) {
    const section = page.getByRole('region', { name, exact: true });
    await expect(section).not.toHaveAttribute('aria-busy', 'true', { timeout: 20_000 });
    await expect(section.getByRole('alert')).toHaveCount(0);
  }
}

test('the demo admin sees Today so far and all nine sections, in order', async ({
  page,
}, testInfo) => {
  await signInDemoAdmin(page, '/admin/overview');
  await expect(page).toHaveTitle('Overview | Foodz Admin');
  await expect(sectionHeading(page, 'Today so far')).toBeVisible();
  const headings = page.getByRole('heading', { level: 2 });
  await expect(headings).toHaveText(['Today so far', ...ALL]);
  await expect(
    page.getByRole('navigation', { name: 'Jump to a section' }).getByRole('link'),
  ).toHaveText(ALL);
  await expect(page.getByText('Only sample and demo orders count in the demo.')).toBeVisible();
  await settled(page, ALL);
  if (!isPhone(testInfo)) {
    const nav = page.getByRole('navigation', { name: 'Staff' });
    await expect(nav.getByRole('link', { name: 'Overview' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  }
  await expectNoAxeViolations(page);
});

test('the range lives in the address, and a chart reads as a table', async ({ page }) => {
  await signInDemoAdmin(page, '/admin/overview');
  await page.getByRole('button', { name: /change dates/ }).click();
  const dates = page.getByRole('dialog', { name: 'Dates' });
  await dates.getByRole('radio', { name: /^Last 30 days/ }).check();
  await dates.getByRole('radio', { name: 'Nothing' }).check();
  await dates.getByRole('button', { name: 'Show figures' }).click();
  await expect(page).toHaveURL(/from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}&compare=none/);
  await expect(page.getByText(/^Not compared/)).toBeVisible();
  await settled(page, ['Sales']);

  const sales = page.getByRole('region', { name: 'Sales', exact: true });
  const chart = sales.getByRole('figure', { name: /^Sales per/ });
  const asTable = chart
    .getByRole('radio', { name: 'Table' })
    .or(chart.getByRole('button', { name: 'Table' }));
  // An empty range has no switch: the sentence stands in for the table.
  if ((await asTable.count()) > 0) {
    await asTable.click();
    await expect(chart.getByRole('table')).toBeVisible();
    await expect(chart.getByRole('columnheader', { name: 'Day' })).toBeVisible();
  }

  // A refused range says why, and reads nothing.
  await page.goto('/admin/overview?from=2026-12-10&to=2026-12-01');
  await expect(
    page.getByRole('alert').filter({ hasText: 'Choose a start on or before the end' }),
  ).toBeVisible();
  await expect(sectionHeading(page, 'Sales')).toHaveCount(0);
});

test('SUPPORT sees the service side, never Sales, Payments or Couriers', async ({ page }) => {
  await signInStaff(page, STAFF.support, '/admin/overview');
  await expect(page.getByRole('heading', { level: 2 })).toHaveText([
    'Today so far',
    'Orders and customers',
    'Refunds and cancellations',
    'Codes',
    'Delivery and kitchen',
  ]);
  await settled(page, ['Orders and customers', 'Refunds and cancellations', 'Codes']);
  await expect(page.getByRole('term').filter({ hasText: /^Sales$/ })).toHaveCount(0);
  await expectNoAxeViolations(page);
});

test('the content editor sees only Campaigns and Dishes', async ({ page }) => {
  await signInStaff(page, STAFF.editor, '/admin/overview');
  await expect(page.getByRole('heading', { level: 2 })).toHaveText(['Campaigns', 'Dishes']);
  await settled(page, ['Campaigns', 'Dishes']);
  await expectNoAxeViolations(page);
});

test('KITCHEN gets the no-access page', async ({ page }) => {
  await signInStaff(page, STAFF.kitchen, '/admin/overview');
  await expect(page.getByRole('heading', { level: 1, name: 'No access' })).toBeVisible();
  await expect(page.getByText("You don't have access to the overview.")).toBeVisible();
});
