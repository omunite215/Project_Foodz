'use client';

import { PageContainer } from '@/components/layout/page-container';
import { ServerError } from '@/components/states/server-error';

/**
 * A page outside the storefront and staff frames failed to render (S H6): the illustrated 500,
 * plain words, "Try again" and the reference, never a stack trace.
 */
export default function PageError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <PageContainer className="py-15 md:py-20">
      <ServerError error={error} retry={retry} />
    </PageContainer>
  );
}
