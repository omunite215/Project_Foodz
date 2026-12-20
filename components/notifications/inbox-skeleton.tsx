'use client';

import { LoadingRegion } from '@/components/states/loading-region';
import { cn } from '@/lib/utils';

/*
 * The inbox and settings while a client navigation loads them (F17 design 2.11): the head, the
 * actions' row and five rows (a 40 px circle, a 60% and a 90% bar), in the theme's muted colour.
 */

const block = 'animate-skeleton bg-muted motion-reduce:animate-none';

function Bar({ className }: { className?: string }) {
  return <div className={cn(block, 'rounded-md', className)} />;
}

export function InboxSkeleton({ label = 'Loading your notifications' }: { label?: string }) {
  return (
    <LoadingRegion label={label}>
      <Bar className="h-10 w-48 md:h-[50px]" />
      <Bar className="mt-2 h-6 w-full max-w-72" />
      <Bar className="mt-4 h-11 w-64" />
      <div className="mt-6 md:mt-8">
        {Array.from({ length: 5 }, (_, index) => (
          <div key={index} className="flex gap-3 border-b border-border py-4">
            <div className={cn(block, 'size-10 shrink-0 rounded-full')} />
            <div className="min-w-0 flex-1">
              <Bar className="h-5 w-3/5" />
              <Bar className="mt-2 h-4 w-[90%]" />
            </div>
          </div>
        ))}
      </div>
    </LoadingRegion>
  );
}

export function SettingsSkeleton() {
  return (
    <LoadingRegion label="Loading your notification settings">
      <Bar className="h-10 w-64 md:h-[50px]" />
      <div className="mt-8 space-y-3">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="rounded-2xl border border-border p-5">
            <Bar className="h-6 w-40" />
            <Bar className="mt-2 h-4 w-3/4" />
            <Bar className="mt-4 h-11 w-full" />
            <Bar className="mt-2 h-11 w-full" />
          </div>
        ))}
      </div>
    </LoadingRegion>
  );
}
