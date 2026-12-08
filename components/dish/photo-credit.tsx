import type { ReactNode } from 'react';
import { type PhotoCredit, photoCredit } from '@/lib/dish-photos';
import { cn } from '@/lib/utils';

const link = 'underline underline-offset-2 hover:text-neutral-2';

function Out({ href, children }: { href: string | null; children: ReactNode }) {
  if (!href) return <>{children}</>;
  return (
    <a href={href} rel="noopener noreferrer" className={link}>
      {children}
    </a>
  );
}

/**
 * One photo's credit, in the form its source asks for: "Photo by … on Unsplash", or the title,
 * author and licence for Creative Commons photos, which are marked as changed.
 */
export function PhotoCreditText({ credit }: { credit: PhotoCredit }) {
  if (credit.site.name === 'Unsplash') {
    return (
      <>
        Photo by <Out href={credit.authorUrl}>{credit.author}</Out> on{' '}
        <Out href={credit.site.url}>Unsplash</Out>
      </>
    );
  }
  return (
    <>
      Photo: <Out href={credit.photoUrl}>“{credit.title}”</Out> by{' '}
      <Out href={credit.authorUrl}>{credit.author}</Out> on {credit.site.name},{' '}
      <Out href={credit.license.url}>{credit.license.name}</Out>, cut out from the original
    </>
  );
}

/** Credits for a dish's photos, under its gallery. Photos with no listed source show nothing. */
export function DishPhotoCredits({ images, className }: { images: string[]; className?: string }) {
  const credits = [...new Set(images)].flatMap((src) => {
    const credit = photoCredit(src);
    return credit ? [credit] : [];
  });
  if (credits.length === 0) return null;

  return (
    <div className={cn('text-caption leading-normal text-muted-foreground', className)}>
      {credits.map((credit) => (
        <p key={credit.src}>
          <PhotoCreditText credit={credit} />
        </p>
      ))}
    </div>
  );
}
