import type { Metadata } from 'next';
import { getContentList } from '@/server/modules/content/service';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { ContentListScreen } from '@/components/content-admin/content-list';
import { contentAccess, contentPageMetadata } from '../staff-access';

export function generateMetadata(): Promise<Metadata> {
  return contentPageMetadata('Site content');
}

/** Site content (F15 design 1): the six pages and two site texts. KITCHEN and SUPPORT get the gate. */
export default async function ContentAdminPage() {
  const access = await contentAccess();
  if (access.kind === 'handledByLayout') return null;
  if (access.kind === 'noAccess') {
    return (
      <AdminPage>
        <StaffGate kind="contentNoAccess" />
      </AdminPage>
    );
  }
  return <ContentListScreen list={await getContentList(access.actor)} />;
}
