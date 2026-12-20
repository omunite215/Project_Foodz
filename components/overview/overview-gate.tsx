import { ShieldAlert } from 'lucide-react';
import Link from 'next/link';
import { EmptyState } from '@/components/states/empty-state';
import { Button } from '@/components/ui/button';

/*
 * F5 1.8's no-access page for the overview (F16 A214.1): KITCHEN goes back to the board.
 * Nothing about the figures is read or sent to this page.
 */

export function OverviewNoAccess({ back }: { back: 'board' | null }) {
  return (
    <div className="mx-auto w-full max-w-md px-4 py-16 text-center md:py-24">
      <EmptyState
        size="page"
        titleAs="h1"
        title="No access"
        description="You don't have access to the overview. Ask an admin if you need it."
        media={
          <span
            aria-hidden
            className="flex size-16 items-center justify-center rounded-full bg-neutral-7 text-neutral-3"
          >
            <ShieldAlert className="size-8" />
          </span>
        }
        action={
          back === 'board' ? (
            <Button asChild size="touch">
              <Link href="/admin/orders">Back to the board</Link>
            </Button>
          ) : (
            <Button asChild variant="outline" size="touch">
              <Link href="/">Go to the site</Link>
            </Button>
          )
        }
      />
    </div>
  );
}
