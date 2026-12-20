import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { AdminShell } from '@/components/admin/admin-shell';
import type { StaffShellValue } from '@/components/admin/staff-shell-context';
import { StaffGate } from '@/components/admin/staff-gate';
import { CampaignBuilder } from './campaign-builder';
import { CampaignPreview } from './campaign-preview';
import { CampaignTimeline } from './campaign-timeline';
import { CampaignsList } from './campaigns-list';
import {
  CampaignStatus,
  CodeCheckedChip,
  CouponStatus,
  CreditStatus,
  FirstOrderOnlyChip,
  FirstOrderTag,
  PlacementChip,
  ShowingLine,
  UseStatusChip,
} from './chips';
import { CouponsList } from './coupons-list';
import { OnTheSiteNow } from './on-the-site-now';
import {
  CAMPAIGN_ROWS,
  CAMPAIGNS_PAGE,
  COUPONS_PAGE,
  CREDIT_PAGE,
  DISHES,
  EMPTY_CAMPAIGNS,
  FLASH_BANNER,
  KBBQ_VIEW,
  NO_MATCH_CAMPAIGNS,
  NOW,
  OPENING_HOURS,
  PICKABLE_COUPONS,
  TIMELINE,
  TZ,
} from './promotions.fixtures';

/*
 * F12's staff screens (design 1 to 6) at 375, 1280 and 1440: the campaign list with "On the site
 * now", an empty tab and a search with no match, the timeline, the builder (new, and a live
 * campaign read-only in the demo), the preview of the bar, the coupon list with store credit and
 * masked for the demo, every chip and the gates.
 */

const VIEWPORTS = {
  phone: { name: '375', styles: { width: '375px', height: '812px' } },
  laptop: { name: '1280', styles: { width: '1280px', height: '800px' } },
  desktop: { name: '1440', styles: { width: '1440px', height: '900px' } },
};

const meta = {
  title: 'Admin/Promotions',
  parameters: {
    layout: 'fullscreen',
    viewport: { options: VIEWPORTS },
    nextjs: { appDirectory: true, navigation: { pathname: '/admin/campaigns' } },
  },
  globals: { viewport: { value: 'desktop', isRotated: false } },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const at = (value: keyof typeof VIEWPORTS) => ({ viewport: { value, isRotated: false } });

function shellOf(role: 'content_editor' | 'admin' | 'support' | 'demo'): StaffShellValue {
  return {
    frame: 'sidebar',
    user:
      role === 'demo'
        ? { name: 'Demo Admin', role: 'admin', isDemo: true }
        : role === 'admin'
          ? { name: 'Daniel Okafor', role: 'admin', isDemo: false }
          : role === 'support'
            ? { name: 'Morgan Diaz', role: 'support', isDemo: false }
            : { name: 'Taylor Brooks', role: 'content_editor', isDemo: false },
    screens:
      role === 'content_editor' ? ['campaigns'] : ['orderBoard', 'users', 'campaigns', 'coupons'],
    readOnly: role === 'demo',
    sessionExpiresAt: null,
    timeZone: TZ,
  };
}

function Frame({
  children,
  viewer = 'content_editor',
}: {
  children: ReactNode;
  viewer?: 'content_editor' | 'admin' | 'support' | 'demo';
}) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { staleTime: Number.POSITIVE_INFINITY, retry: false, refetchOnMount: false },
        },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <AdminShell shell={shellOf(viewer)} sidebarOpen={false}>
        {children}
      </AdminShell>
    </QueryClientProvider>
  );
}

// ------------------------------------------------------------------ campaigns

/** Live tab at T: shown, hidden (FIRST100 ran out) and outranked rows, and the inline Undo. */
export const CampaignList: Story = {
  render: () => (
    <Frame>
      <CampaignsList initial={CAMPAIGNS_PAGE} initialNow={NOW} initialTimeline={null} />
    </Frame>
  ),
};
export const CampaignListLaptop: Story = { ...CampaignList, globals: at('laptop') };
export const CampaignListPhone: Story = { ...CampaignList, globals: at('phone') };

/** The demo admin: every action drawn disabled under "Read-only in the demo". */
export const CampaignListDemo: Story = {
  render: () => (
    <Frame viewer="demo">
      <CampaignsList initial={CAMPAIGNS_PAGE} initialNow={NOW} initialTimeline={null} />
    </Frame>
  ),
};

/** An empty tab: unDraw "No data" and the way back to live campaigns. */
export const CampaignListEmpty: Story = {
  parameters: {
    nextjs: {
      appDirectory: true,
      navigation: { pathname: '/admin/campaigns', query: { tab: 'paused' } },
    },
  },
  render: () => (
    <Frame>
      <CampaignsList initial={EMPTY_CAMPAIGNS} initialNow={NOW} initialTimeline={null} />
    </Frame>
  ),
};

/** A search with no match: the words name the search, with the way back. */
export const CampaignListNoMatch: Story = {
  parameters: {
    nextjs: {
      appDirectory: true,
      navigation: { pathname: '/admin/campaigns', query: { q: 'zz' } },
    },
  },
  render: () => (
    <Frame>
      <CampaignsList initial={NO_MATCH_CAMPAIGNS} initialNow={NOW} initialTimeline={null} />
    </Frame>
  ),
};

export const OnTheSiteNowCards: Story = {
  render: () => (
    <div className="bg-neutral-8 p-6">
      <OnTheSiteNow data={NOW} failed={false} loading={false} onRetry={() => undefined} />
    </div>
  ),
};
export const OnTheSiteNowPhone: Story = { ...OnTheSiteNowCards, globals: at('phone') };

/** The cards' first read failed: the words say so, with "Try again". */
export const OnTheSiteNowFailed: Story = {
  render: () => (
    <div className="bg-neutral-8 p-6">
      <OnTheSiteNow data={null} failed loading={false} onRetry={() => undefined} />
    </div>
  ),
};

/** The graph (lg and up) and the list under it. */
export const TimelineView: Story = {
  render: () => (
    <div className="bg-neutral-8 p-6">
      <CampaignTimeline
        timeline={TIMELINE}
        zone={TZ}
        busy={false}
        hrefFor={() => '/admin/campaigns?view=timeline'}
      />
    </div>
  ),
};
export const TimelinePhone: Story = { ...TimelineView, globals: at('phone') };
export const TimelineLaptop: Story = { ...TimelineView, globals: at('laptop') };

/** The bar's preview: the storefront's own part, inert, at phone width. */
export const BarPreview: Story = {
  render: () => (
    <div className="max-w-[560px] bg-neutral-8 p-6">
      <CampaignPreview
        placement="ANNOUNCEMENT_BAR"
        banner={FLASH_BANNER}
        startsAt={FLASH_BANNER.startsAt}
        endsAt={FLASH_BANNER.endsAt}
        timeZone={TZ}
        lines={['Visitors who closed the bar today won’t see this one change.']}
      />
    </div>
  ),
};

/** A new campaign: the placement first; the form and the preview follow the choice. */
export const BuilderNew: Story = {
  parameters: {
    nextjs: { appDirectory: true, navigation: { pathname: '/admin/campaigns/new' } },
  },
  render: () => (
    <Frame>
      <CampaignBuilder
        initial={null}
        dishes={DISHES}
        coupons={PICKABLE_COUPONS}
        timeZone={TZ}
        openingHours={OPENING_HOURS}
        view="campaign"
        history={null}
      />
    </Frame>
  ),
};
export const BuilderNewLaptop: Story = { ...BuilderNew, globals: at('laptop') };
export const BuilderNewPhone: Story = { ...BuilderNew, globals: at('phone') };

/** Korean BBQ weekend, live, for the demo admin: every field drawn, nothing can be sent. */
export const BuilderLiveDemo: Story = {
  parameters: {
    nextjs: {
      appDirectory: true,
      navigation: { pathname: `/admin/campaigns/${KBBQ_VIEW.id}` },
    },
  },
  render: () => (
    <Frame viewer="demo">
      <CampaignBuilder
        initial={KBBQ_VIEW}
        dishes={DISHES}
        coupons={PICKABLE_COUPONS}
        timeZone={TZ}
        openingHours={OPENING_HOURS}
        view="campaign"
        history={null}
      />
    </Frame>
  ),
};
export const BuilderLiveDemoPhone: Story = { ...BuilderLiveDemo, globals: at('phone') };

// ------------------------------------------------------------------ coupons

export const CouponList: Story = {
  parameters: {
    nextjs: { appDirectory: true, navigation: { pathname: '/admin/coupons' } },
  },
  render: () => (
    <Frame viewer="admin">
      <CouponsList initial={COUPONS_PAGE} />
    </Frame>
  ),
};
export const CouponListPhone: Story = { ...CouponList, globals: at('phone') };

/** Support reads the list: no "New coupon", no row menus. */
export const CouponListSupport: Story = {
  ...CouponList,
  render: () => (
    <Frame viewer="support">
      <CouponsList initial={COUPONS_PAGE} />
    </Frame>
  ),
};

/** The demo admin: the list as an admin sees it, every action drawn disabled. */
export const CouponListDemo: Story = {
  ...CouponList,
  render: () => (
    <Frame viewer="demo">
      <CouponsList initial={COUPONS_PAGE} />
    </Frame>
  ),
};

/** Store credit: read-only, last fours only, with the order or case each came from. */
export const StoreCredit: Story = {
  parameters: {
    nextjs: {
      appDirectory: true,
      navigation: { pathname: '/admin/coupons', query: { tab: 'credit' } },
    },
  },
  render: () => (
    <Frame viewer="support">
      <CouponsList initial={CREDIT_PAGE} />
    </Frame>
  ),
};
export const StoreCreditPhone: Story = { ...StoreCredit, globals: at('phone') };

// ------------------------------------------------------------------ parts

export const Chips: Story = {
  render: () => {
    const [kbbq, first100, freeDelivery] = CAMPAIGN_ROWS;
    return (
      <div className="space-y-4 bg-white p-6">
        <div className="flex flex-wrap gap-3">
          <CampaignStatus status="live" words="ends in 30 days" />
          <CampaignStatus status="scheduled" words="starts in 30 min · Fri, Dec 4, 6:00 pm" />
          <CampaignStatus status="paused" words="by Taylor Brooks · 4:12 pm" />
          <CampaignStatus status="draft" words="No schedule" />
          <CampaignStatus status="ended" words="early · by Taylor Brooks · 5:41 pm" />
        </div>
        <ShowingLine showing={kbbq?.showing ?? null} />
        <ShowingLine showing={first100?.showing ?? null} />
        <ShowingLine showing={freeDelivery?.showing ?? null} />
        <div className="flex flex-wrap gap-3">
          <PlacementChip placement="ANNOUNCEMENT_BAR" words="Announcement bar" />
          <PlacementChip placement="HOME_CAROUSEL" words="Home carousel" />
          <PlacementChip placement="MENU_TOP" words="Top of the menu" />
        </div>
        <div className="flex flex-wrap gap-3">
          <CouponStatus status="on" words="no end" />
          <CouponStatus status="scheduled" words="starts Fri, Dec 11, 5:30 pm" />
          <CouponStatus status="off" words="since 6:05 pm · Foodz Admin" />
          <CouponStatus status="ended" words="Sun, Nov 1" />
          <CouponStatus status="used-up" words="100 of 100 used" />
        </div>
        <div className="flex flex-wrap gap-3">
          <FirstOrderOnlyChip />
          <FirstOrderTag />
          <UseStatusChip status="used" words="Used" />
          <UseStatusChip status="on-hold" words="On hold · unpaid order 1092" />
          <UseStatusChip status="given-back-cancelled" words="Given back · order cancelled" />
          <CodeCheckedChip />
        </div>
        <div className="flex flex-wrap gap-3">
          <CreditStatus status="available" words="Available" />
          <CreditStatus status="on-hold" words="On hold for order 1061" />
          <CreditStatus status="used" words="Used on order 1052" />
          <CreditStatus status="expired" words="Expired Nov 19" />
        </div>
      </div>
    );
  },
};

export const Gates: Story = {
  render: () => (
    <Frame viewer="support">
      <StaffGate kind="campaignsNoAccess" />
    </Frame>
  ),
};
