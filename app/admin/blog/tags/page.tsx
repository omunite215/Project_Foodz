import type { Metadata } from 'next';
import { getTagsPage } from '@/server/modules/blog/service';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { TagsScreen } from '@/components/blog-admin/tags-screen';
import { blogAccess, blogPageMetadata } from '../../staff-access';

export function generateMetadata(): Promise<Metadata> {
  return blogPageMetadata('Tags');
}

/** The blog's tags (F13 design 7): the list, and for the blog's editors its changes. */
export default async function BlogTagsPage() {
  const access = await blogAccess();
  if (access.kind === 'handledByLayout') return null;
  if (access.kind === 'noAccess') {
    return (
      <AdminPage>
        <StaffGate kind="blogNoAccess" />
      </AdminPage>
    );
  }
  return <TagsScreen initial={await getTagsPage(access.actor)} />;
}
