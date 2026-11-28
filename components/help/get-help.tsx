import { LifeBuoy } from 'lucide-react';
import Link from 'next/link';
import { orderPath } from '@/lib/help-text';
import { Button } from '@/components/ui/button';

/** "Get help" at the end of the order page's top row (F10 design 1.2, D1). */
export function GetHelpButton({ orderId, number }: { orderId: string; number: string }) {
  return (
    <Button
      asChild
      variant="outline"
      size="touch"
      className="border-neutral-6 bg-white text-neutral-1 hover:bg-neutral-7 max-[359px]:px-3"
    >
      <Link href={orderPath(orderId, '/help')}>
        <LifeBuoy className="size-4" aria-hidden />
        Get help<span className="sr-only"> with order {number}</span>
      </Link>
    </Button>
  );
}

/** "Something wrong? Get help" under a low rating (F10 design 1.2, S1.7). */
export function RatingHelpLine({ orderId, number }: { orderId: string; number: string }) {
  return (
    <p className="mt-3 flex flex-wrap items-center gap-x-2 text-body-5 text-neutral-2">
      <LifeBuoy className="size-4 text-neutral-3" aria-hidden />
      Something wrong?
      <Link
        href={orderPath(orderId, '/help')}
        className="inline-flex min-h-11 items-center font-medium text-neutral-1 underline underline-offset-4"
      >
        Get help<span className="sr-only"> with order {number}</span>
      </Link>
    </p>
  );
}
