import type { Metadata } from 'next';
import { getActor } from '@/server/auth/session';
import { contactViewer } from '@/server/modules/contact/service';
import { ContactForm } from '@/components/contact/contact-form';
import { PageContainer } from '@/components/layout/page-container';
import { ContactList, OpeningHours } from '@/components/store/store-contact';
import { topicFromSearch } from '@/lib/contact-topics';
import { loadStoreStatus } from '@/lib/storefront-data';

export const metadata: Metadata = {
  title: 'Contact',
  description:
    'Send the Foodz kitchen a message about an order, allergies, catering or anything else.',
};

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** The built-in line, until Contact and footer has one (F15). */
const CONTACT_LINE =
  "Questions about an order, allergies or catering? Send us a message and we'll reply by email.";

/**
 * Contact us (F14 design 1): the form, with the topic from `?topic=` when it names one, and the
 * other ways to reach the kitchen beside it. A signed-in sender's name and phone are filled in
 * and their account's email is used.
 */
export default async function ContactPage({ searchParams }: { searchParams: SearchParams }) {
  const [status, viewer, params] = await Promise.all([
    loadStoreStatus(),
    getActor().then((actor) => contactViewer(actor).catch(() => null)),
    searchParams,
  ]);

  return (
    <PageContainer className="pt-10 pb-15 md:pt-20 md:pb-20">
      <h1 className="text-center font-heading text-h4 leading-tight text-neutral-2 md:text-h2">
        Contact us
      </h1>
      <p className="mx-auto mt-3 max-w-[560px] text-center text-body-4 text-muted-foreground md:text-body-2">
        {status?.texts?.contactLine || CONTACT_LINE}
      </p>

      <div className="mx-auto mt-10 grid max-w-[1100px] gap-8 md:mt-15 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="rounded-2xl border border-neutral-6 bg-white p-6 md:p-10">
          <ContactForm
            viewer={viewer}
            initialTopic={topicFromSearch(params.topic)}
            phoneDisplay={status?.store.phone ?? null}
          />
        </div>
        <aside
          aria-labelledby="contact-other-ways"
          className="space-y-8 rounded-2xl border border-neutral-6 bg-white p-6 md:p-8"
        >
          <div>
            <h2 id="contact-other-ways" className="text-button-1 font-medium text-neutral-1">
              Other ways to reach us
            </h2>
            {status ? (
              <ContactList store={status.store} className="mt-4" />
            ) : (
              <p className="mt-4 text-body-4 text-muted-foreground">
                Contact details unavailable right now
              </p>
            )}
          </div>
          <div>
            <OpeningHours status={status} />
            {status?.texts?.hoursNote ? (
              <p className="mt-3 text-body-4 text-muted-foreground">{status.texts.hoursNote}</p>
            ) : null}
          </div>
        </aside>
      </div>
    </PageContainer>
  );
}
