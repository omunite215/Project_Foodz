import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import type { UserAccountView } from '@/server/modules/users/schema';
import { AdminPage } from '@/components/admin/admin-page';
import { AdminShell } from '@/components/admin/admin-shell';
import { StaffSignedOutCover } from '@/components/admin/signed-out-overlay';
import type { StaffShellValue } from '@/components/admin/staff-shell-context';
import { StaffGate } from '@/components/admin/staff-gate';
import { BADGE } from '@/components/support/staff/support.fixtures';
import { SUPPORT_KEYS } from '@/components/support/staff/use-support-badge';
import { AccountPage } from './account-page';
import { AccountMarks, AccountStatusChip, FlagTags, RoleChip } from './chips';
import {
  CancelPendingBanDialog,
  ChangeBanDialog,
  ChangeRoleDialog,
  LiftBanDialog,
  SignOutEverywhereDialog,
  UndoBanDialog,
} from './dialogs/account-dialogs';
import { BanDialog } from './dialogs/ban-dialog';
import { userKeys } from './queries';
import { UsersList } from './users-list';
import {
  DIEGO,
  EMPTY_BANNED,
  EZRA_FLAGGED,
  GRACE_WAITING,
  HISTORY,
  MASKED_ACCOUNT,
  MASKED_PAGE,
  MILA,
  MILA_BANNED,
  NO_MATCH,
  NOOR,
  OWN_ACCOUNT,
  PREVIEW_GRACE,
  PREVIEW_MILA,
  SAM_BACKFILLED,
  SUPPORT_PAGE,
  TZ,
  USERS_PAGE,
} from './users.fixtures';

/*
 * F11's staff screens (design 1 to 4) at 375, 1024, 1280 and 1440: the user list per tab and
 * state, the account page for each kind of account and ban, every dialog, the signed-out cover
 * and the gates.
 */

const VIEWPORTS = {
  phone: { name: '375', styles: { width: '375px', height: '812px' } },
  tablet: { name: '1024', styles: { width: '1024px', height: '768px' } },
  laptop: { name: '1280', styles: { width: '1280px', height: '800px' } },
  desktop: { name: '1440', styles: { width: '1440px', height: '900px' } },
};

const meta = {
  title: 'Admin/Users',
  parameters: {
    layout: 'fullscreen',
    viewport: { options: VIEWPORTS },
    nextjs: { appDirectory: true, navigation: { pathname: '/admin/users' } },
  },
  globals: { viewport: { value: 'desktop', isRotated: false } },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const noop = () => undefined;
const at = (value: keyof typeof VIEWPORTS) => ({ viewport: { value, isRotated: false } });

function shellOf(role: 'support' | 'admin' | 'demo'): StaffShellValue {
  return {
    frame: 'sidebar',
    user:
      role === 'demo'
        ? { name: 'Demo Admin', role: 'admin', isDemo: true }
        : role === 'admin'
          ? { name: 'Daniel Okafor', role: 'admin', isDemo: false }
          : { name: 'Morgan Diaz', role: 'support', isDemo: false },
    screens: ['orderBoard', 'support', 'users', 'liveMap', 'partners'],
    readOnly: role === 'demo',
    sessionExpiresAt: null,
    timeZone: TZ,
  };
}

function Frame({
  children,
  viewer = 'admin',
  account,
}: {
  children: ReactNode;
  viewer?: 'support' | 'admin' | 'demo';
  account?: UserAccountView;
}) {
  const [client] = useState(() => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { staleTime: Number.POSITIVE_INFINITY, retry: false, refetchOnMount: false },
      },
    });
    queryClient.setQueryData(SUPPORT_KEYS.badge, BADGE);
    if (account) {
      queryClient.setQueryData(userKeys.history(account.id), {
        pages: [HISTORY],
        pageParams: [''],
      });
    }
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

// ------------------------------------------------------------------ the list

export const List: Story = {
  render: () => (
    <Frame>
      <UsersList initial={USERS_PAGE} />
    </Frame>
  ),
};
export const ListLaptop: Story = { ...List, globals: at('laptop') };
export const ListTablet: Story = { ...List, globals: at('tablet') };
export const ListPhone: Story = { ...List, globals: at('phone') };

export const ListSupport: Story = {
  render: () => (
    <Frame viewer="support">
      <UsersList initial={SUPPORT_PAGE} />
    </Frame>
  ),
};

export const ListMasked: Story = {
  render: () => (
    <Frame viewer="demo">
      <UsersList initial={MASKED_PAGE} />
    </Frame>
  ),
};

export const ListEmptyBanned: Story = {
  parameters: { nextjs: { navigation: { pathname: '/admin/users', query: { tab: 'banned' } } } },
  render: () => (
    <Frame>
      <UsersList initial={EMPTY_BANNED} />
    </Frame>
  ),
};

export const ListNoMatch: Story = {
  parameters: { nextjs: { navigation: { pathname: '/admin/users', query: { q: 'zz' } } } },
  render: () => (
    <Frame>
      <UsersList initial={NO_MATCH} />
    </Frame>
  ),
};

export const ListTooManySearches: Story = {
  render: () => (
    <Frame>
      <UsersList
        initial={USERS_PAGE}
        serverNotice="You've searched a lot this hour. Try again in 12 minutes."
      />
    </Frame>
  ),
};

export const Chips: Story = {
  parameters: { layout: 'padded' },
  render: () => (
    <div className="flex max-w-xl flex-wrap gap-2 bg-white p-6">
      <RoleChip kind="customer" words="Customer" />
      <RoleChip kind="applicant" words="Applicant" />
      <RoleChip kind="partner-suspended" words="Partner · Suspended" />
      <RoleChip kind="kitchen" words="Kitchen" />
      <RoleChip kind="support" words="Support" />
      <RoleChip kind="content-editor" words="Content editor" />
      <RoleChip kind="admin" words="Admin" />
      <AccountStatusChip kind="active" words="Active" />
      <AccountStatusChip kind="unconfirmed" words="Email not confirmed" />
      <AccountStatusChip
        kind="banned"
        words="Banned until Nov 27"
        spoken="Banned until November 27"
      />
      <AccountStatusChip
        kind="banned"
        words="Banned · ends in 12 min"
        spoken="Banned, ends in 12 minutes"
      />
      <AccountStatusChip kind="pending" words="Ban starts after order 1073" />
      <AccountMarks demo sample you />
      <FlagTags
        layout="wrap"
        flags={[
          { kind: 'frequent-requests', words: 'Frequent requests' },
          { kind: 'upheld-reports', words: '3 upheld reports in 30 days' },
          { kind: 'plate-used', words: 'Plate also used' },
          { kind: 'id-used', words: 'ID also used' },
          { kind: 'shared-phone', words: 'Same phone as a banned account' },
          { kind: 'shared-card', words: 'Card also used by a banned account' },
          { kind: 'no-two-factor', words: 'No two-factor' },
        ]}
      />
      <FlagTags
        layout="compact"
        flags={[
          { kind: 'shared-phone', words: 'Same phone as a banned account' },
          { kind: 'shared-card', words: 'Card also used by a banned account' },
        ]}
      />
    </div>
  ),
};

// ------------------------------------------------------------------ the account page

const accountStory = (account: UserAccountView, viewer: 'support' | 'admin' | 'demo' = 'admin') =>
  ({
    parameters: {
      nextjs: { navigation: { pathname: `/admin/users/${account.id}` } },
    },
    render: () => (
      <Frame viewer={viewer} account={account}>
        <AccountPage initial={account} view="overview" history={null} />
      </Frame>
    ),
  }) satisfies Story;

export const AccountCustomer: Story = accountStory(MILA, 'support');
export const AccountCustomerPhone: Story = { ...AccountCustomer, globals: at('phone') };
export const AccountCustomerTablet: Story = { ...AccountCustomer, globals: at('tablet') };
export const AccountBanned: Story = accountStory(MILA_BANNED);
export const AccountBannedPhone: Story = { ...AccountBanned, globals: at('phone') };
export const AccountBackfilled: Story = accountStory(SAM_BACKFILLED, 'support');
export const AccountFlags: Story = accountStory(EZRA_FLAGGED);
export const AccountPartner: Story = accountStory(DIEGO, 'support');
export const AccountWaiting: Story = accountStory(GRACE_WAITING);
export const AccountStaff: Story = accountStory(NOOR);
export const AccountMasked: Story = accountStory(MASKED_ACCOUNT, 'demo');
export const AccountOwn: Story = accountStory(OWN_ACCOUNT);

export const AccountHistory: Story = {
  parameters: {
    nextjs: {
      navigation: { pathname: `/admin/users/${MILA_BANNED.id}`, query: { view: 'history' } },
    },
  },
  render: () => (
    <Frame account={MILA_BANNED}>
      <AccountPage initial={MILA_BANNED} view="history" history={HISTORY} />
    </Frame>
  ),
};

// ------------------------------------------------------------------ dialogs

const dialogBase = { timeZone: TZ, checking: false, onClose: noop, onDone: noop };

export const BanCustomer: Story = {
  render: () => (
    <Frame>
      <BanDialog
        userId={MILA.id}
        name="Mila Novak"
        timeZone={TZ}
        previewSeed={PREVIEW_MILA}
        onClose={noop}
        onDone={noop}
      />
    </Frame>
  ),
};
export const BanCustomerPhone: Story = { ...BanCustomer, globals: at('phone') };

export const BanCourierCarrying: Story = {
  render: () => (
    <Frame>
      <BanDialog
        userId={GRACE_WAITING.id}
        name="Grace Okafor"
        timeZone={TZ}
        previewSeed={PREVIEW_GRACE}
        onSuspendInstead={noop}
        onClose={noop}
        onDone={noop}
      />
    </Frame>
  ),
};

export const BanFromCourierReport: Story = {
  render: () => (
    <Frame>
      <BanDialog
        userId={MILA.id}
        name="Hana Kim"
        timeZone={TZ}
        previewSeed={{
          ...PREVIEW_MILA,
          name: 'Hana Kim',
          firstName: 'Hana',
          orders: [],
          unpaid: [],
        }}
        source={{
          caseId: MILA.id,
          caseNumber: 507,
          reason: 'Abusive or threatening behaviour',
          extra: 'Hana is never told a courier reported this.',
        }}
        onClose={noop}
        onDone={noop}
      />
    </Frame>
  ),
};

export const Undo: Story = {
  render: () => (
    <Frame>
      <UndoBanDialog account={MILA_BANNED} {...dialogBase} />
    </Frame>
  ),
};

export const UndoWindowOver: Story = {
  render: () => (
    <Frame>
      <UndoBanDialog
        account={{
          ...MILA_BANNED,
          ban: MILA_BANNED.ban ? { ...MILA_BANNED.ban, undo: null } : null,
        }}
        {...dialogBase}
      />
    </Frame>
  ),
};

export const Lift: Story = {
  render: () => (
    <Frame>
      <LiftBanDialog account={MILA_BANNED} {...dialogBase} />
    </Frame>
  ),
};

export const Change: Story = {
  render: () => (
    <Frame>
      <ChangeBanDialog account={MILA_BANNED} {...dialogBase} />
    </Frame>
  ),
};

export const CancelPending: Story = {
  render: () => (
    <Frame>
      <CancelPendingBanDialog account={GRACE_WAITING} {...dialogBase} />
    </Frame>
  ),
};

export const SignOutEverywhere: Story = {
  render: () => (
    <Frame>
      <SignOutEverywhereDialog account={DIEGO} {...dialogBase} />
    </Frame>
  ),
};

export const SignOutCarrying: Story = {
  render: () => (
    <Frame>
      <SignOutEverywhereDialog
        account={{
          ...DIEGO,
          actions: {
            ...DIEGO.actions,
            signOut: { devicesToday: 1, online: true, carrying: { orderNumber: '1042' } },
          },
        }}
        {...dialogBase}
      />
    </Frame>
  ),
};

export const ChangeRole: Story = {
  render: () => (
    <Frame>
      <ChangeRoleDialog account={MILA} {...dialogBase} />
    </Frame>
  ),
};

export const ChangeRoleStaff: Story = {
  render: () => (
    <Frame>
      <ChangeRoleDialog account={NOOR} {...dialogBase} />
    </Frame>
  ),
};

// ------------------------------------------------------------------ covers and gates

export const SignedOutCover: Story = {
  render: () => (
    <Frame>
      <AdminPage title="Users">
        <p className="p-6">The page behind.</p>
      </AdminPage>
      <StaffSignedOutCover />
    </Frame>
  ),
};

export const UsersNoAccess: Story = {
  render: () => (
    <Frame>
      <AdminPage>
        <StaffGate kind="usersNoAccess" />
      </AdminPage>
    </Frame>
  ),
};

export const AccountNotFound: Story = {
  render: () => (
    <Frame>
      <AdminPage title="Users">
        <StaffGate kind="accountNotFound" />
      </AdminPage>
    </Frame>
  ),
};

export const TwoFactorGate: Story = {
  render: () => (
    <Frame>
      <AdminPage>
        <StaffGate kind="twoFactor" />
      </AdminPage>
    </Frame>
  ),
};
