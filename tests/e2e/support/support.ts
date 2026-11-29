import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import { settleBeforeScan } from '../settle';

/*
 * Shared by F10's specs: WCAG 2.2 AA in the light and the dark colour scheme (customer and staff
 * screens stay light; the scan must pass either way), naming the elements that fail.
 */
export async function expectAccessibleBothThemes(page: Page) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await settleBeforeScan(page);
    // The urgent banner rises in with a short tween the page's animation list doesn't hold.
    await page
      .waitForFunction(
        () =>
          [...document.querySelectorAll('#urgent-alert > div')].every(
            (banner) => getComputedStyle(banner).opacity === '1',
          ),
        null,
        { timeout: 3_000 },
      )
      .catch(() => undefined);
    // A background refresh (the badge, a realtime refetch) re-renders the head, so its title can
    // be gone for a moment between the wait and the scan. Only that lone finding is scanned again.
    let violations = await scan(page);
    for (let retry = 0; retry < 2 && onlyMissingTitle(violations); retry++) {
      violations = await scan(page);
    }
    expect(
      violations.map(
        (violation) =>
          `${colorScheme} ${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`,
      ),
    ).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

async function scan(page: Page) {
  await page.waitForFunction(() => document.title.trim() !== '', null, { timeout: 10_000 });
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  return results.violations;
}

const onlyMissingTitle = (violations: readonly { id: string }[]) =>
  violations.length === 1 && violations[0]?.id === 'document-title';
