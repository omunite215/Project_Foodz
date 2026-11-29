import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import type { ReactNode } from 'react';
import type { AccountDto, TwoFactorState } from '@/server/modules/account/schema';
import { AccountProvider } from '@/components/account/account-context';
import { QrCode } from '@/components/account/qr-code';
import { TwoFactorCard } from '@/components/account/two-factor-card';
import { BanScreenView } from '@/components/auth/ban-screen';
import { SignedOutNotice } from '@/components/layout/signed-out-notice';
import { DeliveryProblemBanner } from '@/components/orders/delivery-problem-banner';
import { Providers } from '@/components/providers';
import { BAN_SCREEN, BAN_SCREEN_OPEN, QR_GRID, STORE_PHONE } from './users.fixtures';

/*
 * F11's screens for the person (design 5 to 7): the customer's signed-out notice, the ban screen
 * with and without a reason and an end date, the partner's ban screen in both themes, Priya's
 * delivery problem banner, and the two-factor card in each state.
 */

const VIEWPORTS = {
  small: { name: '320', styles: { width: '320px', height: '568px' } },
  phone: { name: '375', styles: { width: '375px', height: '812px' } },
  tablet: { name: '1024', styles: { width: '1024px', height: '768px' } },
  desktop: { name: '1440', styles: { width: '1440px', height: '900px' } },
};

const meta = {
  title: 'Account/Suspension and two-factor',
  parameters: {
    layout: 'fullscreen',
    viewport: { options: VIEWPORTS },
    nextjs: { appDirectory: true, navigation: { pathname: '/sign-in' } },
  },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const noop = () => undefined;
const at = (value: keyof typeof VIEWPORTS) => ({ viewport: { value, isRotated: false } });

export const BanScreen: Story = {
  render: () => (
    <div className="min-h-dvh bg-neutral-8">
      <BanScreenView
        ban={BAN_SCREEN}
        tone="storefront"
        partnerTheme="light"
        phone={STORE_PHONE}
        onAnother={noop}
      />
    </div>
  ),
};
export const BanScreenPhone: Story = { ...BanScreen, globals: at('phone') };
export const BanScreenSmall: Story = { ...BanScreen, globals: at('small') };

export const BanScreenNoReasonNoEnd: Story = {
  render: () => (
    <div className="min-h-dvh bg-neutral-8">
      <BanScreenView
        ban={BAN_SCREEN_OPEN}
        tone="storefront"
        partnerTheme="light"
        phone={STORE_PHONE}
        onAnother={noop}
      />
    </div>
  ),
};

export const BanScreenPartnerOnStorefront: Story = {
  render: () => (
    <div className="min-h-dvh bg-neutral-8">
      <BanScreenView
        ban={{ ...BAN_SCREEN, kind: 'partner' }}
        tone="storefront"
        partnerTheme="light"
        phone={STORE_PHONE}
        onAnother={noop}
      />
    </div>
  ),
};

export const PartnerBanScreenLight: Story = {
  globals: at('phone'),
  render: () => (
    <BanScreenView
      ban={{ ...BAN_SCREEN, kind: 'partner' }}
      tone="partner"
      partnerTheme="light"
      phone={STORE_PHONE}
      onAnother={noop}
    />
  ),
};

export const PartnerBanScreenDark: Story = {
  ...PartnerBanScreenLight,
  render: () => (
    <BanScreenView
      ban={{ ...BAN_SCREEN, kind: 'partner' }}
      tone="partner"
      partnerTheme="dark"
      phone={STORE_PHONE}
      onAnother={noop}
    />
  ),
};
export const PartnerBanScreenFramed: Story = { ...PartnerBanScreenDark, globals: at('desktop') };

export const SignedOut: Story = {
  parameters: { nextjs: { navigation: { pathname: '/orders/1070' } } },
  render: () => (
    <Providers>
      <SignedOutNotice />
    </Providers>
  ),
};
export const SignedOutSmall: Story = { ...SignedOut, globals: at('small') };

export const ProblemBanner: Story = {
  parameters: { layout: 'padded' },
  render: () => (
    <div className="max-w-[600px]">
      <DeliveryProblemBanner phone="(617) 555-0142" animateIn={false} />
    </div>
  ),
};

// ------------------------------------------------------------------ two-factor (design 5)

const ACCOUNT: AccountDto = {
  id: '0190b000-0000-7000-8000-000000000001',
  name: 'Mila Novak',
  firstName: 'Mila',
  email: 'mila.customer@foodz.example',
  emailVerified: true,
  phone: '+16175550144',
  phoneCountry: 'US',
  phoneDisplay: '(617) 555-0144',
  role: 'customer',
  isDemo: false,
  isStaff: false,
  twoFactorEnabled: false,
  twoFactor: { on: false, canTurnOff: true, needsPassword: false, staffMustSetUp: false },
  hasPassword: true,
  googleLinked: false,
  signInMethods: ['password'],
  addressCount: 1,
  favoriteCount: 2,
  orderCount: 6,
  savedCardCount: 1,
  deviceCount: 2,
  createdAt: '2026-05-12T14:00:00.000Z',
  termsAcceptedVersion: 1,
  canEditProfile: true,
  canDelete: true,
  deleteBlockedReason: null,
};

function Card({ twoFactor, patch }: { twoFactor: TwoFactorState; patch?: Partial<AccountDto> }) {
  return (
    <Shell>
      <AccountProvider
        account={{ ...ACCOUNT, ...patch, twoFactor, twoFactorEnabled: twoFactor.on }}
      >
        <TwoFactorCard />
      </AccountProvider>
    </Shell>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return <div className="max-w-2xl bg-neutral-8 p-4 md:p-8">{children}</div>;
}

const off = { on: false, canTurnOff: true, needsPassword: false, staffMustSetUp: false };

export const TwoFactorOff: Story = {
  parameters: { layout: 'padded', nextjs: { navigation: { pathname: '/account/security' } } },
  render: () => <Card twoFactor={off} />,
};
export const TwoFactorOn: Story = {
  ...TwoFactorOff,
  render: () => <Card twoFactor={{ ...off, on: true }} />,
};
export const TwoFactorStaffOn: Story = {
  ...TwoFactorOff,
  render: () => (
    <Card
      twoFactor={{ ...off, on: true, canTurnOff: false }}
      patch={{ role: 'support', isStaff: true }}
    />
  ),
};
export const TwoFactorStaffMustSetUp: Story = {
  ...TwoFactorOff,
  render: () => (
    <Card twoFactor={{ ...off, staffMustSetUp: true }} patch={{ role: 'support', isStaff: true }} />
  ),
};
export const TwoFactorNeedsPassword: Story = {
  ...TwoFactorOff,
  render: () => <Card twoFactor={{ ...off, needsPassword: true }} patch={{ hasPassword: false }} />,
};
export const TwoFactorDemo: Story = {
  ...TwoFactorOff,
  render: () => <Card twoFactor={off} patch={{ isDemo: true }} />,
};

export const QrCodeStory: Story = {
  name: 'QR code',
  parameters: { layout: 'padded' },
  render: () => <QrCode grid={QR_GRID} label="QR code for your authenticator app" />,
};
