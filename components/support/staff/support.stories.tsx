import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { expect, within } from 'storybook/test';
import type { RefundDialogOpening } from '@/server/modules/support/schema';
import { AdminShell } from '@/components/admin/admin-shell';
import type { StaffShellValue } from '@/components/admin/staff-shell-context';
import { CasePage } from './case/case-page';
import { DecideRefundDialog } from './dialogs/decide-refund-dialog';
import { CloseReportDialog } from './dialogs/report-dialogs';
import { AskCustomerDialog, CreditInsteadDialog } from './dialogs/small-dialogs';
import { DueBlock } from './queue/due-block';
import { SupportQueue } from './queue/support-queue';
import {
  BADGE,
  COURIER_CASE,
  MASKED_CASE,
  MASKED_QUEUE,
  QUEUE,
  REFUND_CASE,
  TZ,
} from './support.fixtures';
import { SUPPORT_KEYS } from './use-support-badge';

/*
 * F10's staff screens (design 3.1 to 3.22) at 375, 1024, 1280 and 1440: the queue with its due
 * tones, failed refund, needs-an-admin and flags; the demo admin's masked rows; the case page for
 * a cash refund, a courier's urgent report and a masked case; and the main dialogs.
 */

const VIEWPORTS = {
  phone: { name: '375', styles: { width: '375px', height: '812px' } },
  tablet: { name: '1024', styles: { width: '1024px', height: '768px' } },
  laptop: { name: '1280', styles: { width: '1280px', height: '800px' } },
  desktop: { name: '1440', styles: { width: '1440px', height: '900px' } },
};

const meta = {
  title: 'Admin/Support',
  parameters: {
    layout: 'fullscreen',
    viewport: { options: VIEWPORTS },
    nextjs: { appDirectory: true, navigation: { pathname: '/admin/support' } },
  },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const noop = () => undefined;

function shellOf(role: 'support' | 'admin' | 'demo'): StaffShellValue {
  return {
    frame: 'sidebar',
    user:
      role === 'demo'
        ? { name: 'Demo Admin', role: 'admin', isDemo: true }
        : role === 'admin'
          ? { name: 'Daniel Okafor', role: 'admin', isDemo: false }
          : { name: 'Morgan Diaz', role: 'support', isDemo: false },
    screens: ['orderBoard', 'support', 'liveMap', 'partners'],
    readOnly: role === 'demo',
    sessionExpiresAt: null,
    timeZone: TZ,
  };
}

function Frame({
  children,
  viewer = 'support',
  seed,
}: {
  children: ReactNode;
  viewer?: 'support' | 'admin' | 'demo';
  seed?: (client: QueryClient) => void;
}) {
  const [client] = useState(() => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { staleTime: Number.POSITIVE_INFINITY, retry: false, refetchOnMount: false },
      },
    });
    queryClient.setQueryData(SUPPORT_KEYS.badge, BADGE);
    seed?.(queryClient);
    return queryClient;
  });
  return (
    <QueryClientProvider client={client}>
      <AdminShell shell={shellOf(viewer)} sidebarOpen={false}>
        {children}
      </AdminShell>
    </QueryClientProvider>
  );
}

export const Queue: Story = {
  render: () => (
    <Frame>
      <SupportQueue initial={QUEUE} />
    </Frame>
  ),
};

export const QueuePhone: Story = {
  ...Queue,
  globals: { viewport: { value: 'phone', isRotated: false } },
};
export const QueueTablet: Story = {
  ...Queue,
  globals: { viewport: { value: 'tablet', isRotated: false } },
};

export const QueueMaskedForDemoAdmin: Story = {
  render: () => (
    <Frame viewer="demo">
      <SupportQueue initial={MASKED_QUEUE} />
    </Frame>
  ),
};

export const QueueEmpty: Story = {
  render: () => (
    <Frame>
      <SupportQueue initial={{ ...QUEUE, rows: [], total: 0 }} />
    </Frame>
  ),
};

export const DueTones: Story = {
  render: () => (
    <div className="flex flex-wrap gap-3 p-6">
      <DueBlock
        due={{
          tone: 'ok',
          words: 'Due in 1 h 40 min',
          spokenWords: 'Due in 1 hour 40 minutes',
          at: null,
        }}
      />
      <DueBlock
        due={{
          tone: 'soon',
          words: 'Due soon · 5 min',
          spokenWords: 'Due soon, in 5 minutes',
          at: null,
        }}
      />
      <DueBlock
        due={{
          tone: 'late',
          words: 'Overdue 12 min',
          spokenWords: 'Overdue by 12 minutes',
          at: null,
        }}
      />
      <DueBlock
        due={{
          tone: 'paused',
          words: 'Paused · opens 11 am',
          spokenWords: 'Paused until 11 am',
          at: null,
        }}
      />
      <DueBlock
        due={{
          tone: 'waiting',
          words: 'Waiting · asked 1 h ago',
          spokenWords: 'Waiting',
          at: null,
        }}
      />
      <DueBlock
        due={{ tone: 'hold', words: 'On hold · dispute', spokenWords: 'On hold', at: null }}
      />
      <DueBlock due={{ tone: 'ok', words: '', spokenWords: '', at: null }} failed />
    </div>
  ),
};

export const RefundCase: Story = {
  parameters: {
    nextjs: { appDirectory: true, navigation: { pathname: '/admin/support/case-501' } },
  },
  render: () => (
    <Frame>
      <CasePage initial={REFUND_CASE} />
    </Frame>
  ),
};

export const RefundCasePhone: Story = {
  ...RefundCase,
  globals: { viewport: { value: 'phone', isRotated: false } },
};

export const CourierUrgentCase: Story = {
  render: () => (
    <Frame>
      <CasePage initial={COURIER_CASE} />
    </Frame>
  ),
};

/** F11 (A95.1): case 501 went back to the queue when Noor lost staff access. */
export const CaseReleasedWhenHolderLostAccess: Story = {
  render: () => (
    <Frame>
      <CasePage
        initial={{
          ...REFUND_CASE,
          history: [
            ...REFUND_CASE.history,
            {
              at: '2026-11-21T01:05:00.000Z',
              type: 'released',
              byName: null,
              by: 'system',
              words: 'Released: Noor Rahman can no longer use staff tools',
            },
          ],
        }}
      />
    </Frame>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByText('Released: Noor Rahman can no longer use staff tools'),
    ).toBeInTheDocument();
  },
};

/** F11 (A92.1): a report upheld with a ban reads "Upheld · banned" in the header. */
export const ReportUpheldAndBanned: Story = {
  render: () => (
    <Frame>
      <CasePage
        initial={{
          ...COURIER_CASE,
          status: 'UPHELD',
          actions: { ...COURIER_CASE.actions, closeReport: false, addPay: false },
          history: [
            ...COURIER_CASE.history,
            {
              at: '2026-11-21T01:10:00.000Z',
              type: 'banned',
              byName: 'Morgan Diaz',
              by: 'staff',
              words: 'Upheld · banned',
            },
          ],
        }}
      />
    </Frame>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getAllByText('Upheld · banned').length).toBeGreaterThan(0);
  },
};

export const MaskedCase: Story = {
  render: () => (
    <Frame viewer="demo">
      <CasePage initial={MASKED_CASE} />
    </Frame>
  ),
};

const OPENING: RefundDialogOpening = {
  idempotencyKey: '0190a000-0000-7000-8000-0000000000aa',
  mode: 'case',
  caseId: REFUND_CASE.caseId,
  caseVersion: 1,
  orderId: REFUND_CASE.orderId,
  refundableNowCents: 4113,
  paidCents: 4113,
  route: 'credit',
  whereWords: 'As Foodz credit',
  creditExpiresOnWords: 'Nov 20, 2027',
  creditInsteadOffered: false,
  lines: [
    {
      lineId: 'l1',
      orderItemId: 'i1',
      title: 'Kimchi',
      problemWords: '1 missing',
      countWords: '1 of 2',
      figureCents: 748,
      halfCents: 374,
      perCountCents: [748, 1496],
    },
  ],
  addable: { deliveryFeeCents: 264, tipCents: 0, dishes: [] },
  capCents: 10_000,
  stepUpRequired: true,
  nothingOwed: false,
  presets: [{ key: 'missing', words: 'Sorry about the missing dish.' }],
  rejectReasons: [],
  whyNot: null,
};

export const DecideRefund: Story = {
  render: () => (
    <Frame seed={(client) => client.setQueryData(['refund-dialog', REFUND_CASE.caseId], OPENING)}>
      <DecideRefundDialog
        target={{
          mode: 'case',
          caseId: REFUND_CASE.caseId,
          caseVersion: 1,
          customer: 'Hana Kim',
          orderNumber: 'S3001',
          nothingOwed: false,
        }}
        onClose={noop}
        onDone={noop}
      />
    </Frame>
  ),
};

export const DecideRefundPhone: Story = {
  ...DecideRefund,
  globals: { viewport: { value: 'phone', isRotated: false } },
};

export const AskCustomer: Story = {
  render: () => (
    <Frame>
      <AskCustomerDialog view={REFUND_CASE} onClose={noop} onDone={noop} />
    </Frame>
  ),
};

export const CreditInstead: Story = {
  render: () => (
    <Frame>
      <CreditInsteadDialog
        view={{
          ...REFUND_CASE,
          money: {
            ...REFUND_CASE.money,
            paidWith: 'card',
            refund: { state: 'failed', cents: 1390, attempts: 1, failureWords: null },
          },
        }}
        onClose={noop}
        onDone={noop}
      />
    </Frame>
  ),
};

export const CloseCourierReport: Story = {
  render: () => (
    <Frame>
      <CloseReportDialog view={COURIER_CASE} onClose={noop} onDone={noop} />
    </Frame>
  ),
};
