import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import type { UserActor } from '@/server/auth/session';
import { AppError } from '@/server/errors';
import { getEditorContext, getPostEditor } from '@/server/modules/blog/service';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { PostEditor } from '@/components/blog-admin/post-editor';
import { blogAccess, blogPageMetadata } from '../../staff-access';

type Props = { params: Promise<{ id: string }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One read per request, shared by the page and its title; unknown or hidden is null. */
const loadPost = cache(async (actor: UserActor, id: string) => {
  if (!UUID.test(id)) return null;
  try {
    return await getPostEditor(actor, { postId: id.toLowerCase() });
  } catch (error) {
    if (error instanceof AppError && error.code === 'NOT_FOUND') return null;
    throw error;
  }
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const access = await blogAccess();
  if (access.kind !== 'allowed') return blogPageMetadata('Blog');
  const post = await loadPost(access.actor, (await params).id);
  if (!post) notFound();
  return blogPageMetadata(post.title || 'Untitled post');
}

/** A saved post (F13 design 4): its header, checklist, actions and form. */
export default async function PostPage({ params }: Props) {
  const access = await blogAccess();
  if (access.kind === 'handledByLayout') return null;
  if (access.kind === 'noAccess') {
    return (
      <AdminPage>
        <StaffGate kind="blogNoAccess" />
      </AdminPage>
    );
  }
  const id = (await params).id;
  const [post, context] = await Promise.all([
    loadPost(access.actor, id),
    getEditorContext(access.actor),
  ]);
  if (!post) notFound();
  return <PostEditor key={id} initial={post} context={context} demo={false} />;
}
