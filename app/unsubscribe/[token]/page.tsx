import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { networkOf } from '@/server/client-ip';
import { AppError } from '@/server/errors';
import { unsubscribeState } from '@/server/modules/notifications/unsubscribe';
import { clientIp } from '@/server/request';
import { LogoLink } from '@/components/layout/logo';
import { PageContainer } from '@/components/layout/page-container';
import { UnsubscribeCard, type UnsubscribeView } from '@/components/notifications/unsubscribe-card';
import { authPageHref } from '@/lib/auth-links';
import { pressedReadsDone } from '@/lib/notifications/unsubscribe-flow';
import type { ListName } from '@/lib/notifications/unsubscribe-lists';
import { firstParam } from '@/lib/search-params';

/*
 * `/unsubscribe/<token>` (F17 design 5, contract 7.2). Outside the storefront's frame on purpose:
 * the page never reads or shows the session, so it works the same signed in, signed out or as
 * someone else. Opening it changes nothing (mail scanners open links); only the button does.
 * The token is in the address, so the page is never indexed and sends no referrer.
 */

export const metadata: Metadata = {
  title: 'Unsubscribe',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

const READY: Record<Exclude<ListName, 'offers-test'>, { heading: string; body: string }> = {
  offers: {
    heading: 'Stop offers by email?',
    body: "won't get offers from Foodz any more. Emails about your orders and your account still come.",
  },
  statement: {
    heading: 'Stop weekly statements?',
    body: "won't get the weekly statement any more. Emails about your money and your account still come.",
  },
  warnings: {
    heading: 'Stop warning emails?',
    body: "won't get warning emails any more. They stay in the partner app, and emails about your money and your account still come.",
  },
};

const SETTINGS: Record<
  ListName,
  '/account/notifications/settings' | '/partner/notifications/settings'
> = {
  offers: '/account/notifications/settings',
  'offers-test': '/account/notifications/settings',
  statement: '/partner/notifications/settings',
  warnings: '/partner/notifications/settings',
};

/** "l•••@test.dev" read as "an address starting with l, at test.dev". */
function spokenAddress(masked: string): string {
  const [start = '', domain = ''] = masked.split('@');
  return `An address starting with ${start.charAt(0)}, at ${domain},`;
}

type Params = Promise<{ token: string }>;
type SearchParams = Promise<Record<string, string | string[] | undefined>>;

async function viewFor(
  token: string,
  { pressed, failed }: { pressed: boolean; failed: boolean },
): Promise<UnsubscribeView> {
  const network = networkOf(clientIp(await headers()));
  try {
    const state = await unsubscribeState(token, network);
    if (state.state === 'test' || state.state === 'bad') return state;
    const signIn = authPageHref('/sign-in', SETTINGS[state.list]);
    if (state.state === 'done') return { state: 'done', heading: state.words, signIn };
    // A demo account's press changes nothing and still reads as done (contract 7.3). For anyone
    // else the address's `done` is never trusted: the list's stored state decides (review L1).
    if (pressedReadsDone(state, pressed)) {
      return { state: 'done', heading: "Done. You won't get these emails.", signIn };
    }
    if (state.list === 'offers-test') return { state: 'test' };
    const words = READY[state.list];
    return {
      state: 'ready',
      heading: words.heading,
      body: words.body,
      button: state.button,
      maskedTo: state.maskedTo,
      spoken: spokenAddress(state.maskedTo),
      failed,
    };
  } catch (error) {
    if (error instanceof AppError && error.code === 'RATE_LIMITED') {
      return { state: 'limited', message: error.message.replace(/^Too many tries\.\s*/, '') };
    }
    throw error;
  }
}

export default async function UnsubscribePage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: SearchParams;
}) {
  const [{ token }, query] = await Promise.all([params, searchParams]);
  const view = await viewFor(token, {
    pressed: firstParam(query.done) === '1',
    failed: firstParam(query.error) === '1',
  });
  return (
    <>
      <header className="bg-neutral-8">
        <PageContainer className="flex h-18 items-center lg:h-28">
          <LogoLink imageClassName="h-[18px] md:h-7 lg:h-10" />
        </PageContainer>
      </header>
      <main id="main" tabIndex={-1} className="focus:outline-none">
        <PageContainer>
          <div className="mx-auto max-w-[30rem] pt-12 pb-20 md:pt-20 md:pb-24">
            <UnsubscribeCard token={token} view={view} />
          </div>
        </PageContainer>
      </main>
    </>
  );
}
