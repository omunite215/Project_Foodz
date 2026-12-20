import Link from 'next/link';
import { PageContainer } from '@/components/layout/page-container';
import { EmptyState } from '@/components/states/empty-state';
import { Button } from '@/components/ui/button';

/** A post or tag readers can't see (F13 S7.4): it says nothing about what was there. */
export default function BlogNotFound() {
  return (
    <PageContainer className="py-15 md:py-20">
      <EmptyState
        size="page"
        titleAs="h1"
        illustration="pageEaten"
        title="We couldn't find that post"
        description="It may have been moved or taken down, or the address is wrong."
        action={
          <Button asChild size="touch">
            <Link href="/blog">Back to the blog</Link>
          </Button>
        }
      />
    </PageContainer>
  );
}
