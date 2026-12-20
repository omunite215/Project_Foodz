'use client';

import { PageContainer } from '@/components/layout/page-container';
import { ServerError } from '@/components/states/server-error';

/**
 * A storefront page failed to render (S H6): the illustrated 500 inside the storefront's header
 * and footer, with "Try again", "Go home" and the reference, never a stack trace.
 */
export default function StorefrontError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <PageContainer className="py-15 md:py-20">
      <ServerError error={error} retry={retry} />
    </PageContainer>
  );
}
