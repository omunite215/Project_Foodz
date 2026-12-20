'use client';

import { useEffect } from 'react';
import { ErrorState } from '@/components/states/error-state';

/** The notifications page failed to render: plain words and "Try again" (F17 design 2.11). */
export default function NotificationsError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="mx-auto w-full max-w-md px-4 py-16 md:py-24">
      <ErrorState
        titleAs="h1"
        title="We couldn't load your notifications"
        description="Check your connection and try again."
        onRetry={retry}
      />
    </div>
  );
}
