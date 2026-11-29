import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import type { ReactNode } from 'react';
import { PartnerRoot } from '../partner-root';
import type { PartnerTheme } from '@/lib/partner/text';
import { DetailsStep, UrgentStep } from '../delivery/problem-sheet';

/*
 * F10's courier steps (design 2.3, 2.4) in light and dark at 390 × 844: the 911 step while it
 * tells Foodz support, once told, and saved offline; the details step after a report and from
 * Earnings history.
 */

const noop = () => undefined;

function Frame({ theme, children }: { theme: PartnerTheme; children: ReactNode }) {
  return (
    <div className="relative h-[844px] w-[390px] overflow-auto rounded-xl border border-neutral-6 [transform:translateZ(0)]">
      <PartnerRoot initialTheme={theme}>
        <div className="min-h-full bg-card px-4 pt-6 pb-6 text-foreground">{children}</div>
      </PartnerRoot>
    </div>
  );
}

function Both({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap gap-6 p-4">
      <Frame theme="light">{children}</Frame>
      <Frame theme="dark">{children}</Frame>
    </div>
  );
}

const meta = {
  title: 'Partner/Reports',
  parameters: { layout: 'fullscreen' },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const UrgentTelling: Story = {
  render: () => (
    <Both>
      <UrgentStep status="sending" kitchenPhone="(617) 555-0142" onDetails={noop} onBack={noop} />
    </Both>
  ),
};

export const UrgentTold: Story = {
  render: () => (
    <Both>
      <UrgentStep status="told" kitchenPhone="(617) 555-0142" onDetails={noop} onBack={noop} />
    </Both>
  ),
};

export const UrgentSavedOffline: Story = {
  render: () => (
    <Both>
      <UrgentStep status="held" kitchenPhone="+16175550142" onDetails={noop} onBack={noop} />
    </Both>
  ),
};

/** P67.2: a refused or failed urgent report says so plainly, with the kitchen's number. */
export const UrgentFailed: Story = {
  render: () => (
    <Both>
      <UrgentStep status="failed" kitchenPhone="+16175550142" onDetails={noop} onBack={noop} />
    </Both>
  ),
};

export const DetailsAfterReport: Story = {
  render: () => (
    <Both>
      <DetailsStep
        deliveryId="0190a000-0000-7000-8000-0000000000d1"
        kind="address"
        label="I can't find the address"
        onSent={noop}
        onSkip={noop}
      />
    </Both>
  ),
};

export const DetailsFromHistory: Story = {
  render: () => (
    <Both>
      <DetailsStep
        deliveryId="0190a000-0000-7000-8000-0000000000d1"
        kind="other"
        label="Something else"
        history={{ line: 'Order S3007 · Fri, Nov 20' }}
        onSent={noop}
        onSkip={noop}
      />
    </Both>
  ),
};
