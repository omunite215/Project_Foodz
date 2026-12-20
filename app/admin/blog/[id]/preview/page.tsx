import { ArrowLeft, Eye } from 'lucide-react';
import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import type { UserActor } from '@/server/auth/session';
import { AppError } from '@/server/errors';
import type { PublicCover } from '@/server/modules/blog/schema';
import { getPostPreview } from '@/server/modules/blog/service';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { PostStateChip } from '@/components/blog-admin/chips';
import { PostCover } from '@/components/blog/post-card';
import { TagBadge } from '@/components/blog/tag-badge';
import { CreditLine } from '@/components/content/credit-line';
import { RichText } from '@/components/content/rich-text';
import { FormAlert } from '@/components/forms/form-alert';
import { Button } from '@/components/ui/button';
import { readingMinutes } from '@/lib/content/document';
import { isSitePath } from '@/lib/navigation';
import { blogAccess, blogPageMetadata } from '../../../staff-access';

type Props = { params: Promise<{ id: string }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const loadPreview = cache(async (actor: UserActor, id: string) => {
  if (!UUID.test(id)) return null;
  try {
    return await getPostPreview(actor, { postId: id.toLowerCase() });
  } catch (error) {
    if (error instanceof AppError && error.code === 'NOT_FOUND') return null;
    throw error;
  }
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const access = await blogAccess();
  if (access.kind !== 'allowed') return blogPageMetadata('Blog');
  const preview = await loadPreview(access.actor, (await params).id);
  if (!preview) notFound();
  return blogPageMetadata(`Preview: ${preview.view.title || 'Untitled post'}`);
}

/**
 * The staff preview (F13 design 6): the saved post as the post page draws it, with a banner that
 * says readers don't see it yet. Links open in a new tab; posts that aren't public are text.
 */
export default async function PostPreviewPage({ params }: Props) {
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
  const preview = await loadPreview(access.actor, id);
  if (!preview) notFound();
  const { view, blocks, tags } = preview;
  const back = `/admin/blog/${view.id}`;
  const backHref: Route = isSitePath(back) ? back : '/admin/blog';
  const alt = view.coverDecorative ? '' : view.coverAlt;
  const cover: PublicCover | null =
    view.cover.kind === 'upload' && view.cover.status === 'READY' && view.cover.src
      ? {
          src: view.cover.src,
          width: view.cover.width ?? 1200,
          height: view.cover.height ?? 600,
          alt,
          remote: true,
        }
      : view.cover.kind === 'design-file'
        ? { src: view.cover.src, width: 1200, height: 600, alt, remote: false }
        : null;
  const live = view.state === 'published';

  return (
    <AdminPage title="Blog" titleAs="p">
      <div className="mx-auto w-full max-w-[1440px] px-4 pb-16 lg:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3 pt-6">
          <Button asChild variant="ghost" size="touch" className="-ml-3 text-neutral-1">
            <Link href={backHref}>
              <ArrowLeft className="size-5" aria-hidden />
              Back to the editor
            </Link>
          </Button>
          <PostStateChip state={view.state} />
        </div>
        <FormAlert variant="info" icon={Eye} className="mt-4">
          {live
            ? 'Preview of the saved post. Readers see this version now.'
            : "Preview of the saved post. Readers don't see it until it's published."}
        </FormAlert>
        <article className="mx-auto mt-8 max-w-[880px] rounded-2xl bg-white p-5 md:p-10">
          <header className="flex flex-col gap-4">
            {tags.length ? (
              <ul className="flex flex-wrap gap-2" aria-label="Tags">
                {tags.map((tag) => (
                  <li key={tag.id}>
                    <TagBadge name={tag.name} color={tag.color} />
                  </li>
                ))}
              </ul>
            ) : null}
            <h1 className="font-heading text-h4 leading-tight text-neutral-2 md:text-h2">
              {view.title || 'Untitled post'}
            </h1>
            <p className="text-body-5 text-muted-foreground">
              {readingMinutes(view.wordCount)} min read
            </p>
            {view.excerpt ? (
              <p className="text-body-3 text-neutral-3 md:text-body-2">{view.excerpt}</p>
            ) : null}
          </header>
          {cover ? (
            <figure className="mt-8">
              <PostCover cover={cover} sizes="(min-width: 1024px) 800px, calc(100vw - 72px)" />
              {view.creditLine ? (
                <figcaption className="mt-3 text-caption text-muted-foreground">
                  <CreditLine line={view.creditLine} />
                </figcaption>
              ) : null}
            </figure>
          ) : null}
          <div className="mx-auto mt-10 max-w-[720px]">
            {blocks.length ? (
              <RichText blocks={blocks} preview />
            ) : (
              <p className="text-body-3 text-neutral-3">The body is empty.</p>
            )}
          </div>
        </article>
      </div>
    </AdminPage>
  );
}
