'use client';

import { RefreshCw } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Button } from '@/components/ui/button';
import { EmptyState } from './empty-state';

/**
 * Something could not be loaded: plain words and a "Try again" that really asks again. Never a
 * stack trace, and the header and footer stay usable around it. A whole-page failure can add a
 * second way out (`secondaryAction`, "Go home") and a line under the buttons (`footnote`, the
 * error's reference).
 */
export function ErrorState({
  title,
  description = 'Check your connection and try again.',
  onRetry,
  titleAs,
  className,
  secondaryAction,
  footnote,
}: {
  title: string;
  description?: string;
  onRetry: () => void;
  titleAs?: 'h1' | 'h2' | 'h3';
  className?: string;
  secondaryAction?: ReactNode;
  footnote?: ReactNode;
}) {
  const [retrying, setRetrying] = useState(false);

  const retry = (
    <Button
      type="button"
      variant="outline"
      size="touch"
      aria-disabled={retrying || undefined}
      onClick={() => {
        if (retrying) return;
        setRetrying(true);
        onRetry();
        // A retry that fails again re-renders this state; allow another try after a moment.
        setTimeout(() => setRetrying(false), 1500);
      }}
      className="border-brand-strong text-brand-strong"
    >
      <RefreshCw
        className="size-4 motion-safe:data-[spinning=true]:animate-spin"
        data-spinning={retrying}
        aria-hidden
      />
      Try again
    </Button>
  );

  return (
    <EmptyState
      illustration="warning"
      title={title}
      description={description}
      titleAs={titleAs}
      className={className}
      action={
        secondaryAction || footnote ? (
          <div className="flex flex-col items-center gap-6">
            <div className="flex flex-wrap items-center justify-center gap-3">
              {retry}
              {secondaryAction}
            </div>
            {footnote}
          </div>
        ) : (
          retry
        )
      }
    />
  );
}
