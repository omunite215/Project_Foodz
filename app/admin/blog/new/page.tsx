import type { Metadata } from 'next';
import { getEditorContext } from '@/server/modules/blog/service';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { PostEditor } from '@/components/blog-admin/post-editor';
import { blogAccess, blogPageMetadata } from '../../staff-access';

export function generateMetadata(): Promise<Metadata> {
  return blogPageMetadata('New post');
}

/** A new post (F13 design 4): the empty form; the post exists from its first save. */
export default async function NewPostPage() {
  const access = await blogAccess();
  if (access.kind === 'handledByLayout') return null;
  if (access.kind === 'noAccess') {
    return (
      <AdminPage>
        <StaffGate kind="blogNoAccess" />
      </AdminPage>
    );
  }
  const context = await getEditorContext(access.actor);
  return <PostEditor initial={null} context={context} demo={access.actor.isDemo} />;
}
