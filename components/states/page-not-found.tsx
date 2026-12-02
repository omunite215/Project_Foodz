import Link from 'next/link';
import { PageContainer } from '@/components/layout/page-container';
import { EmptyState } from '@/components/states/empty-state';
import { Button } from '@/components/ui/button';

/** The site's "We couldn't find that page", inside whatever frame the address has. */
export function PageNotFound() {
  return (
    <PageContainer className="py-15 md:py-20">
      <EmptyState
        size="page"
        titleAs="h1"
        illustration="pageEaten"
        title="We couldn't find that page"
        description="It may have been moved, or eaten."
        action={
          <Button asChild size="touch">
            <Link href="/menu">Back to the menu</Link>
          </Button>
        }
      />
    </PageContainer>
  );
}
