import type { Metadata } from 'next';
import { StorefrontChrome } from '@/components/layout/storefront-chrome';
import { PageNotFound } from '@/components/states/page-not-found';

export const metadata: Metadata = { title: 'Page not found' };

/**
 * Any address the site does not have, with the storefront's header and footer. Dish addresses
 * get their own message (app/(storefront)/menu). Customers and couriers who open a staff address
 * land here too, with no hint that staff tools exist (F5 A1.3).
 *
 * Next sends this element with every route of the app, staff pages included, so it carries no
 * promotion: no announcement bar (F12 A118.3, "no promotion data in any payload"). A storefront
 * page's own "not found" keeps the bar (app/(storefront)/not-found.tsx).
 */
export default function NotFound() {
  return (
    <StorefrontChrome announcement={false}>
      <PageNotFound />
    </StorefrontChrome>
  );
}
