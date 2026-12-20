import Link from 'next/link';
import { ContactList, OpeningHours } from '@/components/store/store-contact';
import type { StoreStatus } from '@/server/modules/menu/schema';
import { FooterLinks } from './footer-links';
import { LogoLink } from './logo';
import { PageContainer } from './page-container';

/** Only used when the store settings cannot be read. */
const FALLBACK_YEAR = '2026';
/** The built-in line, until Contact and footer has one (F15). */
const FOOTER_LINE =
  'Korean, Thai and Vietnamese food, cooked to order and delivered hot in Boston.';

/** Hours, address and links come from the store settings, so changing them changes the page. */
export function SiteFooter({ status }: { status: StoreStatus | null }) {
  const groups = status?.footerLinks ?? [];

  return (
    <footer className="border-t border-neutral-6 bg-neutral-8">
      <PageContainer className="py-10 md:py-15 xl:pt-15 xl:pb-10">
        <div className="flex flex-col gap-8 md:grid md:grid-cols-2 xl:grid-cols-12">
          <div className="xl:col-span-4">
            <LogoLink imageClassName="h-10" />
            <p className="mt-3 max-w-[336px] text-body-5 text-muted-foreground">
              {status?.texts?.footerLine || FOOTER_LINE}
            </p>
            {status ? <ContactList store={status.store} className="mt-6" /> : null}
          </div>
          <div className="xl:col-span-3">
            <OpeningHours status={status} />
            {status?.texts?.hoursNote ? (
              <p className="mt-3 max-w-[336px] text-body-5 text-muted-foreground">
                {status.texts.hoursNote}
              </p>
            ) : null}
          </div>
          {groups.length > 0 ? (
            <div className="md:col-span-2 xl:col-span-5">
              <FooterLinks groups={groups} />
            </div>
          ) : null}
        </div>
        <div className="mt-10 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-neutral-6 pt-6 text-body-5 text-muted-foreground">
          <p>© {status?.at.slice(0, 4) ?? FALLBACK_YEAR} Foodz</p>
          {/* Fixed here rather than in the editable footer links: the photo licences need it. */}
          <Link
            href="/credits"
            className="inline-flex min-h-11 items-center underline-offset-2 hover:text-neutral-2 hover:underline"
          >
            Photo credits
          </Link>
        </div>
      </PageContainer>
    </footer>
  );
}
