import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { PageContainer } from '@/components/layout/page-container';
import { HelpPage } from '@/components/help/help-page';
import { getActor } from '@/server/auth/session';
import { loadOrder } from '../load-order';

/** "Get help with order 1042 | Foodz" on every view (design 1.3); never indexed, never kept. */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const order = await loadOrder((await params).id);
  return {
    // The order layout's own title has no template, so the page names itself in full.
    title: {
      absolute: order ? `Get help with order ${order.number} | Foodz` : 'Order not found | Foodz',
    },
    robots: { index: false },
  };
}

/** F10's help page (design 1.3): the rows, dishes and window line in the first HTML (S9.4). */
export default async function OrderHelp({ params }: { params: Promise<{ id: string }> }) {
  const view = await loadOrder((await params).id);
  const actor = await getActor();
  if (!view || actor.kind !== 'user') notFound();
  return (
    <PageContainer className="pt-6 pb-16 md:pt-10 md:pb-20 xl:pt-12 xl:pb-24">
      <Suspense>
        <HelpPage view={view} userId={actor.userId} />
      </Suspense>
    </PageContainer>
  );
}
