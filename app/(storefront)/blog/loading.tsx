import { PostGridSkeleton } from '@/components/blog/post-card';
import { PageContainer } from '@/components/layout/page-container';
import { LoadingRegion } from '@/components/states/loading-region';

export default function BlogLoading() {
  return (
    <LoadingRegion label="Loading the blog">
      <PageContainer className="pt-10 pb-15 md:pt-20 md:pb-20">
        <div className="mx-auto mb-12 h-10 w-56 rounded bg-neutral-7 motion-safe:animate-skeleton" />
        <PostGridSkeleton />
      </PageContainer>
    </LoadingRegion>
  );
}
