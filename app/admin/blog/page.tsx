import type { Metadata } from 'next';
import { AppError } from '@/server/errors';
import { getPostsPage } from '@/server/modules/blog/service';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { PostsList } from '@/components/blog-admin/posts-list';
import { blogQueryFrom } from '@/lib/admin/blog-url';
import { blogAccess, blogPageMetadata } from '../staff-access';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export function generateMetadata(): Promise<Metadata> {
  return blogPageMetadata('Blog');
}

/**
 * The blog's posts (F13 design 1): the first page in the HTML, read from the address leniently.
 * Roles without the blog get the gate and no post data.
 */
export default async function BlogAdminPage({ searchParams }: { searchParams: SearchParams }) {
  const access = await blogAccess();
  if (access.kind === 'handledByLayout') return null;
  if (access.kind === 'noAccess') {
    return (
      <AdminPage>
        <StaffGate kind="blogNoAccess" />
      </AdminPage>
    );
  }
  const query = blogQueryFrom(await searchParams);
  const initial = await getPostsPage(access.actor, query).catch(async (error: unknown) => {
    // Too many reads this hour: the list shows without the search.
    if (!(error instanceof AppError) || error.code !== 'RATE_LIMITED' || !query.q) throw error;
    return getPostsPage(access.actor, { ...query, q: '' });
  });
  return <PostsList initial={initial} />;
}
