import type {
  CourierReportCard,
  MyCredits,
  OrderHelpCard,
  RequestCardDTO,
} from '@/server/modules/support/schema';
import type { PhotoUploads } from '@/components/support/photo-tiles';

/*
 * F10's customer fixtures for Storybook (story T = Fri, Nov 20, 2026, 8:20 pm, Boston): Priya's
 * 1042 (cash), Maya's 1044 (card), the request card in its states, the order-help and courier
 * report cards, the photo tiles and Store credit.
 */

export const TZ = 'America/New_York';
export const T = '2026-11-21T01:20:00.000Z';
const at = (minutes: number) => new Date(Date.parse(T) + minutes * 60_000).toISOString();

const base: RequestCardDTO = {
  caseId: '0190a000-0000-7000-8000-000000000501',
  state: 'sent',
  sentAt: at(2),
  version: 1,
  kind: 'food',
  headingWords: 'Request sent · 8:22 pm',
  lineWords: 'We usually reply within 30 minutes while the kitchen is open (until 11 pm).',
  asked: [
    { lineId: 'l1', words: 'Gimbap · 1 missing', figureWords: '$13.90' },
    { lineId: 'l2', words: 'Pad Thai · cold', figureWords: '$23.53' },
  ],
  note: 'The Pad Thai was cold when it arrived and one Gimbap roll was missing from the bag.',
  photos: [],
  messages: [],
  outcome: null,
  actions: { reply: false, addMessage: true, withdraw: true, photosLeft: 6 },
};

export const REQUESTS: Record<string, RequestCardDTO> = {
  sent: base,
  inReview: {
    ...base,
    state: 'inReview',
    headingWords: "We're looking at your request",
    lineWords: 'Foodz support is on it.',
  },
  needsInfo: {
    ...base,
    state: 'needsInfo',
    headingWords: 'We need a little more from you',
    lineWords: 'Could you send a photo of the label on the bag? A photo would help.',
    messages: [
      {
        id: 'm1',
        from: 'support',
        at: at(10),
        text: 'Could you send a photo of the label on the bag?',
        photos: [],
        isQuestion: true,
        askedForPhoto: true,
      },
    ],
    actions: { reply: true, addMessage: false, withdraw: true, photosLeft: 6 },
  },
  partlyApproved: {
    ...base,
    state: 'partlyApproved',
    headingWords: 'Partly approved',
    lineWords: '$25.67 of $37.43',
    outcome: {
      lines: [
        { words: 'Gimbap · 1 missing', approvedWords: '$13.90' },
        { words: 'Pad Thai · cold', approvedWords: '$11.77 of $23.53' },
      ],
      totalWords: '$25.67',
      whereWords: 'As Foodz credit',
      message: "Sorry it arrived cold. We've refunded half of the Pad Thai.",
      credit: { amountWords: '$25.67', expiresWords: 'Nov 20, 2027' },
      refund: null,
      reasonWords: null,
    },
    actions: { reply: false, addMessage: false, withdraw: false, photosLeft: 0 },
  },
  refunded: {
    ...base,
    state: 'refunded',
    headingWords: 'Refunded',
    lineWords:
      'Refunded $23.53 to Visa •••• 4242 on Nov 20. It can take 5 to 10 business days to appear.',
    outcome: {
      lines: [{ words: 'Pad Thai · cold', approvedWords: '$23.53' }],
      totalWords: '$23.53',
      whereWords: 'Back to Visa •••• 4242',
      message: null,
      credit: null,
      refund: { state: 'refunded', at: at(30) },
      reasonWords: null,
    },
    actions: { reply: false, addMessage: false, withdraw: false, photosLeft: 0 },
  },
  notApproved: {
    ...base,
    state: 'notApproved',
    headingWords: 'Not approved',
    lineWords: 'The photos show the dish as ordered.',
    outcome: {
      lines: [],
      totalWords: '$0.00',
      whereWords: '',
      message: 'We checked the photos with the kitchen.',
      credit: null,
      refund: null,
      reasonWords: 'The photos show the dish as ordered.',
    },
    actions: { reply: false, addMessage: false, withdraw: false, photosLeft: 0 },
  },
  refundDelayed: {
    ...base,
    state: 'refundDelayed',
    headingWords: 'Approved',
    lineWords:
      "We couldn't refund your card, so we're sorting out another way to pay you back. We'll update you here.",
    actions: { reply: false, addMessage: false, withdraw: false, photosLeft: 0 },
  },
  withdrawn: {
    ...base,
    state: 'withdrawn',
    headingWords: 'Withdrawn',
    lineWords: 'You withdrew this request at 8:30 pm.',
    actions: { reply: false, addMessage: false, withdraw: false, photosLeft: 0 },
  },
};

export const ORDER_HELP: Record<string, OrderHelpCard> = {
  cancelSent: {
    caseId: '0190a000-0000-7000-8000-000000000601',
    kind: 'cancel',
    state: 'sent',
    sentAt: at(2),
    headingWords: 'You asked us to cancel',
    lineWords: "We've asked the team. We'll answer here within 5 minutes.",
    reply: null,
    version: 1,
  },
  lateAnswered: {
    caseId: '0190a000-0000-7000-8000-000000000602',
    kind: 'late',
    state: 'answered',
    sentAt: at(2),
    headingWords: "We've answered",
    lineWords: 'Foodz support replied.',
    reply: { text: 'Luis is about 5 minutes away. Sorry for the wait.', at: at(5) },
    version: 2,
  },
};

export const REPORTS: Record<string, CourierReportCard> = {
  sent: {
    caseId: '0190a000-0000-7000-8000-000000000505',
    state: 'sent',
    category: 'UNSAFE_DRIVING',
    categoryWords: 'Unsafe driving',
    text: 'He rode on the sidewalk the whole way.',
    photos: [],
    canAskRefund: false,
    words: 'Report sent. Thanks for telling us.',
  },
  tampered: {
    caseId: '0190a000-0000-7000-8000-000000000506',
    state: 'reviewed',
    category: 'FOOD_TAMPERED',
    categoryWords: 'The food looked tampered with',
    text: 'The bag was open and the seal broken.',
    photos: [],
    canAskRefund: true,
    words: 'Reviewed',
  },
};

const noop = () => undefined;
export const uploadsOf = (
  tiles: PhotoUploads['tiles'],
  message: string | null = null,
): PhotoUploads => ({
  tiles,
  readyIds: tiles.flatMap((tile) =>
    tile.state.kind === 'ready' && tile.uploadId ? [tile.uploadId] : [],
  ),
  pendingCount: tiles.filter(
    (tile) => tile.state.kind === 'uploading' || tile.state.kind === 'checking',
  ).length,
  sendableCount: tiles.filter((tile) => tile.state.kind !== 'refused').length,
  max: 3,
  message,
  add: noop,
  remove: noop,
  crop: noop,
  clear: noop,
  refresh: noop,
  keep: noop,
});

export const TILE_STATES: PhotoUploads['tiles'] = [
  { key: 'a', uploadId: null, state: { kind: 'uploading', percent: 40, stalled: false } },
  { key: 'b', uploadId: 'u2', state: { kind: 'checking' } },
  {
    key: 'c',
    uploadId: 'u3',
    state: {
      kind: 'refused',
      message: "This photo couldn't be used. Try a JPEG, PNG or WebP photo.",
    },
  },
];

export const CREDITS: MyCredits = {
  availableCents: 3367,
  available: [
    {
      id: 'c1',
      cents: 2567,
      sourceOrderNumber: '1042',
      parent: null,
      expiresAt: '2027-11-21T05:00:00.000Z',
      expiresOnWords: 'Nov 20, 2027',
      hold: null,
    },
    {
      id: 'c2',
      cents: 800,
      sourceOrderNumber: null,
      parent: { cents: 1500 },
      expiresAt: '2027-11-21T05:00:00.000Z',
      expiresOnWords: 'Nov 20, 2027',
      hold: { orderNumber: '1061', freesAt: at(15) },
    },
  ],
  past: [
    {
      id: 'p1',
      cents: 1390,
      state: 'used',
      orderNumber: '1052',
      at: at(-3000),
      removedReasonWords: null,
    },
    {
      id: 'p2',
      cents: 500,
      state: 'expired',
      orderNumber: null,
      at: at(-1500),
      removedReasonWords: null,
    },
    {
      id: 'p3',
      cents: 1000,
      state: 'removed',
      orderNumber: null,
      at: at(1440),
      removedReasonWords: 'Given by mistake',
    },
  ],
};
