import type { Metadata } from 'next';
import Link from 'next/link';
import { PageContainer } from '@/components/layout/page-container';
import { EmptyState } from '@/components/states/empty-state';
import { Button } from '@/components/ui/button';

export const metadata: Metadata = {
  title: "We couldn't read that address",
  robots: { index: false, follow: false },
};

/**
 * An address the server can't read, such as a broken `%` escape in `/menu/%E0%A4%A` (S H6, F1
 * N5). proxy.ts shows this page in place of the address, with a 400 and the storefront's frame,
 * instead of the framework's bare error.
 */
export default function BadRequestPage() {
  return (
    <PageContainer className="py-15 md:py-20">
      <EmptyState
        size="page"
        titleAs="h1"
        illustration="pageEaten"
        title="We couldn't read that address"
        description="Part of the link is garbled. Check it, or start again from the menu."
        action={
          <Button asChild size="touch">
            <Link href="/menu">Back to the menu</Link>
          </Button>
        }
      />
    </PageContainer>
  );
}
