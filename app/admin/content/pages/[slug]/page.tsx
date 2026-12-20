import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getContentHistory, getContentItem } from '@/server/modules/content/service';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { ItemEditor } from '@/components/content-admin/item-editor';
import { isPageSlug, ITEMS } from '@/lib/content/items';
import { contentAccess, contentPageMetadata } from '../../../staff-access';

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  return contentPageMetadata(isPageSlug(slug) ? ITEMS[slug].name : 'Site content');
}

/** One page's editor (F15 design 2): any other address is "Page not found". */
export default async function ContentPageEditor({ params }: Props) {
  const access = await contentAccess();
  if (access.kind === 'handledByLayout') return null;
  if (access.kind === 'noAccess') {
    return (
      <AdminPage>
        <StaffGate kind="contentNoAccess" />
      </AdminPage>
    );
  }
  const { slug } = await params;
  if (!isPageSlug(slug)) notFound();
  const [item, history] = await Promise.all([
    getContentItem(access.actor, { slug }),
    getContentHistory(access.actor, { slug }),
  ]);
  return <ItemEditor key={slug} initial={item} history={history} />;
}
