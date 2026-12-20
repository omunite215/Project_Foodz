import type { Route } from 'next';
import Link from 'next/link';
import { cn } from '@/lib/utils';

// Dark text on the light tag backgrounds (the strong tag colours fail as text, F1).
const TAG_STYLES: Record<number, string> = {
  1: 'bg-tag-1-bg',
  2: 'bg-tag-2-bg',
  3: 'bg-tag-3-bg',
  4: 'bg-tag-4-bg',
  5: 'bg-tag-5-bg',
  6: 'bg-tag-6-bg',
  7: 'bg-tag-7-bg',
  8: 'bg-tag-8-bg',
};

const BADGE =
  'inline-flex min-h-7 items-center justify-center rounded-sm px-2 py-1 text-caption font-medium text-neutral-1';

export const tagStyle = (color: number) => TAG_STYLES[color] ?? TAG_STYLES[1];

/** A post's tag (F13 S2): a link to its tag page, or plain when `href` is left out. */
export function TagBadge({
  name,
  color,
  href,
  className,
}: {
  name: string;
  color: number;
  href?: Route;
  className?: string;
}) {
  const classes = cn(BADGE, tagStyle(color), className);
  if (!href) return <span className={classes}>{name}</span>;
  return (
    <Link
      href={href}
      className={cn(
        classes,
        'min-h-11 px-3 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid md:min-h-8',
      )}
    >
      {name}
    </Link>
  );
}
