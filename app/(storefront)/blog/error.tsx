'use client';

import { useEffect } from 'react';
import { PageContainer } from '@/components/layout/page-container';
import { ErrorState } from '@/components/states/error-state';

/** The blog or a post could not be loaded: say so, offer "Try again"; header and footer stay. */
export default function BlogError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <PageContainer className="py-15 md:py-20">
      <ErrorState titleAs="h1" title="We couldn't load the blog" onRetry={retry} />
    </PageContainer>
  );
}
