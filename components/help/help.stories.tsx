import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { useRef, useState } from 'react';
import { CreditLeftover } from '@/components/cart/cart-credits';
import { StoreCredit } from '@/components/credit/store-credit';
import { HelpWordChip } from '@/components/orders/order-row';
import { PhotoTiles } from '@/components/support/photo-tiles';
import { orderPath, PHOTO_WORDS } from '@/lib/help-text';
import {
  CREDITS,
  ORDER_HELP,
  REPORTS,
  REQUESTS,
  TILE_STATES,
  TZ,
  uploadsOf,
} from './help.fixtures';
import { CountSpinbutton } from './help-forms';
import {
  type CardContext,
  CourierReportCardView,
  OrderHelpCardView,
  RequestCard,
  RequestSummaryCard,
} from './request-card';

/*
 * F10's customer pieces (design 1.8, 1.12 to 1.19) at the design's widths: the request card in
 * its states, the order page's summary, the order-help and courier report cards, the photo
 * tiles, the count, the Orders list words and Store credit.
 */

const VIEWPORTS = {
  narrow: { name: '320', styles: { width: '320px', height: '640px' } },
  phone: { name: '375 × 667', styles: { width: '375px', height: '667px' } },
  tablet: { name: '1024', styles: { width: '1024px', height: '768px' } },
  desktop: { name: '1440', styles: { width: '1440px', height: '900px' } },
};

const meta = {
  title: 'Customer/Help',
  parameters: { layout: 'padded', viewport: { options: VIEWPORTS } },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const context: CardContext = {
  timeZone: TZ,
  phone: '(617) 555-0142',
  demo: false,
  freshLink: () => Promise.resolve(null),
  refetch: () => Promise.resolve(),
};

function Card({ state }: { state: keyof typeof REQUESTS }) {
  const ref = useRef<HTMLHeadingElement>(null);
  const card = REQUESTS[state];
  if (!card) return null;
  return (
    <div className="mx-auto max-w-[600px]">
      <RequestCard card={card} context={context} headingRef={ref} notice={null} />
    </div>
  );
}

export const RequestStates: Story = {
  render: () => (
    <div className="space-y-6">
      {Object.keys(REQUESTS).map((state) => (
        <Card key={state} state={state} />
      ))}
    </div>
  ),
};

export const RequestStatesPhone: Story = {
  ...RequestStates,
  globals: { viewport: { value: 'phone', isRotated: false } },
};

export const OrderPageSummary: Story = {
  render: () => (
    <div className="mx-auto max-w-[600px]">
      <RequestSummaryCard
        card={REQUESTS.needsInfo ?? REQUESTS.sent!}
        orderId="0190a000-0000-7000-8000-000000001042"
      />
      <RequestSummaryCard
        card={REQUESTS.partlyApproved ?? REQUESTS.sent!}
        orderId="0190a000-0000-7000-8000-000000001042"
      />
    </div>
  ),
};

function OrderHelpAndReportsView() {
  const ref = useRef<HTMLHeadingElement>(null);
  return (
    <div className="mx-auto max-w-[600px] space-y-6">
      <OrderHelpCardView card={ORDER_HELP.cancelSent!} timeZone={TZ} headingId="oh-1" />
      <OrderHelpCardView card={ORDER_HELP.lateAnswered!} timeZone={TZ} headingId="oh-2" />
      <CourierReportCardView
        report={REPORTS.sent!}
        context={context}
        headingRef={ref}
        askRefundHref={null}
      />
      <CourierReportCardView
        report={REPORTS.tampered!}
        context={context}
        headingRef={ref}
        askRefundHref={orderPath(
          '0190a000-0000-7000-8000-000000001042',
          '/help?kind=food&from=report',
        )}
      />
    </div>
  );
}

export const OrderHelpAndReports: Story = { render: () => <OrderHelpAndReportsView /> };

export const PhotoTileStates: Story = {
  render: () => (
    <div className="mx-auto max-w-[600px] space-y-8">
      <PhotoTiles
        uploads={uploadsOf(TILE_STATES)}
        tone="storefront"
        title={PHOTO_WORDS.title}
        hint={PHOTO_WORDS.hint}
      />
      <PhotoTiles
        uploads={uploadsOf(
          [{ key: 'd', uploadId: null, state: { kind: 'uploading', percent: 12, stalled: true } }],
          'You can add up to 3 photos here.',
        )}
        tone="storefront"
        title={PHOTO_WORDS.title}
        hint={PHOTO_WORDS.hint}
      />
    </div>
  ),
};

export const PhotoTilesNarrow: Story = {
  ...PhotoTileStates,
  globals: { viewport: { value: 'narrow', isRotated: false } },
};

function CountView() {
  const [count, setCount] = useState(2);
  return (
    <CountSpinbutton
      title="Gimbap"
      problem="missing"
      count={count}
      quantity={2}
      onChange={setCount}
    />
  );
}

export const Count: Story = { render: () => <CountView /> };

export const OrdersListWords: Story = {
  render: () => (
    <div className="flex flex-wrap gap-2">
      <HelpWordChip help={{ word: 'requested', cents: null }} />
      <HelpWordChip help={{ word: 'moreInfo', cents: null }} />
      <HelpWordChip help={{ word: 'refunding', cents: 2353 }} />
      <HelpWordChip help={{ word: 'refunded', cents: 2353 }} />
      <HelpWordChip help={{ word: 'credit', cents: 2567 }} />
      <HelpWordChip help={{ word: 'notApproved', cents: null }} />
      <HelpWordChip help={{ word: 'onHold', cents: null }} />
    </div>
  ),
};

export const StoreCreditWithCredits: Story = {
  render: () => (
    <div className="mx-auto max-w-[760px]">
      <StoreCredit initial={CREDITS} timeZone={TZ} orderLinks={{}} />
    </div>
  ),
};

/** S5.4: the leftover line under an applied credit, in the cart and at checkout. */
export const CreditLeftoverLine: Story = {
  render: () => (
    <div className="mx-auto max-w-[400px] bg-white p-4">
      <CreditLeftover credit={{ cents: 800, leftoverCents: 101 }} />
    </div>
  ),
};

export const StoreCreditEmpty: Story = {
  render: () => (
    <div className="mx-auto max-w-[760px]">
      <StoreCredit
        initial={{ availableCents: 0, available: [], past: [] }}
        timeZone={TZ}
        orderLinks={{}}
      />
    </div>
  ),
};

export const StoreCreditError: Story = {
  render: () => (
    <div className="mx-auto max-w-[760px]">
      <StoreCredit initial={null} timeZone={TZ} orderLinks={{}} />
    </div>
  ),
};
