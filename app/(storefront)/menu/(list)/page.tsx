import type { Metadata } from 'next';
import { PageContainer } from '@/components/layout/page-container';
import { MenuBrowser } from '@/components/menu/menu-browser';
import { MenuIntro } from '@/components/menu/menu-intro';
import { MenuSkeleton } from '@/components/menu/menu-skeleton';
import { MenuSpecials } from '@/components/menu/menu-specials';
import { HoldSkeleton } from '@/components/states/loading-region';
import { countDishesByCuisine, listMenu, searchMenu } from '@/server/modules/menu/service';
import { requestInfo } from '@/server/request';
import { enforceRateLimit } from '@/server/security/rate-limit';
import { parseMenuQuery, priceBounds } from '@/lib/menu-query';
import { loadStoreStatus, loadStorefrontPromotions, readOrNull } from '@/lib/storefront-data';

export const metadata: Metadata = { title: 'Menu' };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * The whole menu in one render: every cuisine, available dishes first and sold-out ones after.
 * The tabs and the price range filter in the browser; a search in the address (a reload, a
 * shared link) is run here, so the same results show before any script does (F3 S6.13). If the
 * menu cannot be read, error.tsx offers "Try again".
 */
export default async function MenuPage({ searchParams }: { searchParams: SearchParams }) {
  const [params, dishes, counts, promotions, status] = await Promise.all([
    searchParams,
    listMenu(),
    countDishesByCuisine(),
    loadStorefrontPromotions(),
    loadStoreStatus(),
  ]);
  const bounds = priceBounds(dishes);
  const query = parseMenuQuery(params, bounds);
  // A search run here counts against the same per-network limit as one from the browser (F3
  // security S5). One that fails or is over the limit is run again by the browser, which then
  // shows the limit's message.
  const search = query.q
    ? await readOrNull('menu search', async () => {
        await enforceRateLimit('search', `ip:${(await requestInfo()).ip}`);
        return searchMenu({ q: query.q });
      })
    : null;
  const campaign = promotions?.menuTop ?? null;

  return (
    <HoldSkeleton skeleton={<MenuSkeleton />}>
      <PageContainer className="pt-10 pb-15 md:pt-20 md:pb-20">
        <MenuIntro status={status} />
        <MenuSpecials campaign={campaign} />
        <MenuBrowser
          dishes={dishes}
          counts={counts}
          bounds={bounds}
          initialSearch={search}
          specials={campaign?.dishes ?? []}
        />
      </PageContainer>
    </HoldSkeleton>
  );
}
