import type { CampaignBanner as Campaign } from '@/server/modules/menu/schema';
import { PageContainer } from '@/components/layout/page-container';
import { CampaignBanner } from './campaign-banner';
import { OfferCarousel } from './offer-carousel';

/** Home shows at most this many (F12 Z6.1). */
export const HOME_SLIDES = 5;

/**
 * Running Home campaigns. Nothing at all when none is running: no gap and no empty carousel.
 * Two or more become slides of a carousel the visitor moves, at most five; the slide in view is
 * kept in the history entry, so Back returns to it (S4.6).
 */
export function CampaignSection({ campaigns }: { campaigns: Campaign[] }) {
  const shown = campaigns.slice(0, HOME_SLIDES);
  const [only] = shown;
  if (!only) return null;

  return (
    <section className="pt-10 md:pt-15 xl:pt-20">
      <PageContainer>
        {shown.length === 1 ? (
          <CampaignBanner campaign={only} />
        ) : (
          <OfferCarousel
            label="Offers"
            rememberAs="foodzOfferSlide"
            slides={shown.map((campaign, index) => ({
              key: campaign.id,
              content: <CampaignBanner campaign={campaign} eagerPicture={index === 0} />,
            }))}
            slideClassName="basis-full"
            controlsClassName="mt-4 justify-end"
          />
        )}
      </PageContainer>
    </section>
  );
}
