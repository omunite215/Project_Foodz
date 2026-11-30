import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { AnnouncementBar } from './announcement-bar';

const meta = {
  title: 'Storefront/AnnouncementBar',
  component: AnnouncementBar,
  parameters: { layout: 'fullscreen' },
  args: {
    campaignId: '0196a1b2-0000-7000-8000-000000000103',
    title: 'Free delivery on orders over $30',
    subtitle: "Spend $30 and delivery's on us. Use code FREEDELIVERY.",
    code: 'FREEDELIVERY',
  },
} satisfies Meta<typeof AnnouncementBar>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * F12 (U16): phones show the subtitle with its code, never clamped and never splitting the code;
 * wider screens add the title before it.
 */
export const Default: Story = {};

/** Thai Friday flash from 6:00 pm: two lines at 375 and 320, one line from 1024. */
export const ThaiFlash: Story = {
  args: {
    title: 'Thai Friday flash',
    subtitle: '20% off Thai dishes until 9 pm with code THAI20',
    code: 'THAI20',
  },
};

/** A subtitle that doesn't name the code gets " Code THAI20" after it, at every width. */
export const CodeAdded: Story = {
  args: { title: 'Thai Friday flash', subtitle: '20% off Thai dishes until 9 pm', code: 'THAI20' },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getAllByText('THAI20').length).toBeGreaterThan(0);
  },
};

/** 100 characters: three lines at 375, four at 320. Nothing is cut off. */
export const LongSubtitle: Story = {
  args: {
    title: 'Thai Friday flash',
    subtitle:
      'Twenty percent off every Thai dish tonight from six until nine, up to $8, with code THAI20 now',
    code: 'THAI20',
  },
};

/** At its known end, in place and at the same height: "Thai Friday flash ended at 9:00 pm." */
export const Ended: Story = {
  args: {
    title: 'Thai Friday flash',
    subtitle: '20% off Thai dishes until 9 pm with code THAI20',
    code: 'THAI20',
    endsAt: new Date(Date.now() - 60_000).toISOString(),
  },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(/^Thai Friday flash ended at /)).toBeVisible();
  },
};

/** Closing it keeps it closed for the rest of the visit. */
export const Close: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Close announcement' }));
    await waitFor(() => expect(canvas.queryByRole('region', { name: 'Announcement' })).toBeNull());
  },
};

/** A bar without a code. */
export const WithoutCode: Story = {
  args: { subtitle: null, code: null, title: 'We are open late on Fridays' },
};
