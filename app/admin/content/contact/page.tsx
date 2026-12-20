import type { Metadata } from 'next';
import { getContentHistory, getContentItem } from '@/server/modules/content/service';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { ItemEditor } from '@/components/content-admin/item-editor';
import { contentAccess, contentPageMetadata } from '../../staff-access';

export function generateMetadata(): Promise<Metadata> {
  return contentPageMetadata('Contact and footer');
}

/** Contact and footer (F15 design 3): the form, its checks and the publish bar. */
export default async function SiteTextEditor() {
  const access = await contentAccess();
  if (access.kind === 'handledByLayout') return null;
  if (access.kind === 'noAccess') {
    return (
      <AdminPage>
        <StaffGate kind="contentNoAccess" />
      </AdminPage>
    );
  }
  const [item, history] = await Promise.all([
    getContentItem(access.actor, { slug: 'contact-and-footer' }),
    getContentHistory(access.actor, { slug: 'contact-and-footer' }),
  ]);
  return <ItemEditor key="contact-and-footer" initial={item} history={history} />;
}
