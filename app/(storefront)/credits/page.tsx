import type { Metadata } from 'next';
import { DishPlate } from '@/components/dish/dish-plate';
import { PhotoCreditText } from '@/components/dish/photo-credit';
import { PageContainer } from '@/components/layout/page-container';
import { DISH_PHOTOS } from '@/lib/dish-photos';

export const metadata: Metadata = {
  title: 'Photo credits',
  description: 'Who took the dish photos on Foodz, and the licences they are used under.',
};

/** Every dish photo with its photographer, source and licence. Linked from every page's footer. */
export default function CreditsPage() {
  return (
    <PageContainer>
      <article className="mx-auto max-w-[662px] pt-10 pb-15 md:pt-15 md:pb-20">
        <h1 className="font-sans text-body-2 font-medium text-neutral-3 md:text-h4 xl:text-h3">
          Photo credits
        </h1>
        <p className="mt-4 text-body-4 text-neutral-3">
          Our dish photos come from photographers who share their work on Unsplash, Flickr and
          Wikimedia Commons. We cut each dish, with its plate or bowl, out of the original photo;
          the links below go to the originals and their licences.
        </p>

        <ul className="mt-8 divide-y divide-neutral-6 border-y border-neutral-6">
          {DISH_PHOTOS.map((credit) => (
            <li key={credit.src} className="flex items-center gap-4 py-4">
              <DishPlate src={credit.src} sizes="64px" className="w-16" />
              <div className="min-w-0">
                <h2 className="text-body-4 font-semibold text-neutral-2">{credit.dish}</h2>
                <p className="mt-1 text-body-5 break-words text-muted-foreground">
                  <PhotoCreditText credit={credit} />
                </p>
                <p className="mt-1 text-body-5 text-muted-foreground">
                  <a
                    href={credit.photoUrl}
                    rel="noopener noreferrer"
                    className="underline underline-offset-2 hover:text-neutral-2"
                  >
                    Original photo<span className="sr-only"> of {credit.dish}</span>
                  </a>
                  {credit.site.name === 'Unsplash' ? (
                    <>
                      {' · '}
                      <a
                        href={credit.license.url}
                        rel="noopener noreferrer"
                        className="underline underline-offset-2 hover:text-neutral-2"
                      >
                        {credit.license.name}
                      </a>
                    </>
                  ) : null}
                </p>
              </div>
            </li>
          ))}
        </ul>

        <p className="mt-8 text-body-5 text-muted-foreground">
          The illustrations are from{' '}
          <a
            href="https://undraw.co"
            rel="noopener noreferrer"
            className="underline underline-offset-2 hover:text-neutral-2"
          >
            unDraw
          </a>
          , recoloured to match Foodz.
        </p>
      </article>
    </PageContainer>
  );
}
