/*
 * F17 §1.2: the settings rows per surface. A row is `(audience, category, channel)`; a rule of
 * `always` or `never` is shown as words and can't be written (SETTING_LOCKED); `switch` rows
 * are the only ones stored, and only once someone changes them (absent means the default).
 * Rows for kinds this build doesn't send yet (credit reminders, reviews, policy, pop-ups,
 * overdue messages) are left out until those features land.
 */

export type Surface = 'store' | 'staff' | 'partner';
export type SettingAudience = 'customer' | 'partner' | 'staff';
export type Channel = 'app' | 'email';
export type Rule = 'always' | 'switch' | 'never';

export const CATEGORY_KEYS = [
  'orders',
  'refunds',
  'help',
  'rating-reminders',
  'offers',
  'account',
  'cases',
  'attention',
  'weekly-statement',
  'money',
  'support',
  'partner-account',
  'general',
] as const;
export type CategoryKey = (typeof CATEGORY_KEYS)[number];

export interface CategoryRow {
  category: CategoryKey;
  label: string;
  /** One line under the label. */
  hint: string;
  app: Rule;
  email: Rule;
  /** A switch's value when nothing is stored. */
  defaults?: Partial<Record<Channel, boolean>>;
  /** Words for a locked row, per channel ("Always", "Not sent" when absent). */
  words?: Partial<Record<Channel, string>>;
  /** Staff rows: the roles that see the row. */
  roles?: readonly ('support' | 'content_editor' | 'admin')[];
}

export const SURFACE_AUDIENCE: Record<Surface, SettingAudience> = {
  store: 'customer',
  staff: 'staff',
  partner: 'partner',
};

/** The inboxes a surface shows: `account` notices appear in the customer and partner ones. */
export const SURFACE_INBOX: Record<
  Surface,
  readonly ('customer' | 'partner' | 'staff' | 'account')[]
> = {
  store: ['customer', 'account'],
  staff: ['staff'],
  partner: ['partner', 'account'],
};

export const CATEGORY_ROWS: Record<SettingAudience, readonly CategoryRow[]> = {
  customer: [
    {
      category: 'orders',
      label: 'Orders',
      hint: 'Updates about an order you placed, and its receipt.',
      app: 'always',
      email: 'always',
      words: { email: 'Receipts and cancellations' },
    },
    {
      category: 'refunds',
      label: 'Refunds and credit',
      hint: 'Money back, and store credit added or removed.',
      app: 'always',
      email: 'always',
    },
    {
      category: 'help',
      label: 'Help requests',
      hint: 'Answers and decisions about something you asked us.',
      app: 'always',
      email: 'always',
    },
    {
      category: 'rating-reminders',
      label: 'Rating reminders',
      hint: 'A nudge to rate an order after it arrives.',
      app: 'switch',
      email: 'never',
      defaults: { app: true },
    },
    {
      category: 'offers',
      label: 'Offers',
      hint: 'Deals and new dishes, at most once a week.',
      app: 'never',
      email: 'switch',
      defaults: { email: false },
    },
    {
      category: 'account',
      label: 'Your account',
      hint: 'Sign-in, password and security emails.',
      app: 'never',
      email: 'always',
    },
  ],
  staff: [
    {
      category: 'cases',
      label: 'Cases',
      hint: 'A case assigned to you or taken over from you.',
      app: 'always',
      email: 'never',
      roles: ['support', 'admin'],
    },
    {
      category: 'attention',
      label: 'Needs attention',
      hint: 'Worked out live at the top of this page.',
      app: 'always',
      email: 'never',
      words: { app: 'Always shown' },
      roles: ['support', 'content_editor', 'admin'],
    },
  ],
  partner: [
    {
      category: 'weekly-statement',
      label: 'Weekly statement',
      hint: 'Your deliveries and money for the week, each Monday.',
      app: 'never',
      email: 'switch',
      defaults: { email: true },
    },
    {
      category: 'money',
      label: 'Money',
      hint: 'Cash, payouts and adjustments Foodz records for you.',
      app: 'always',
      email: 'always',
      words: { email: 'Cash and payouts' },
    },
    {
      category: 'support',
      label: 'Reports and warnings',
      hint: 'Reports about your deliveries and what support decided.',
      app: 'always',
      email: 'switch',
      defaults: { email: true },
    },
    {
      category: 'partner-account',
      label: 'Partner account',
      hint: 'Your application, and going offline or being paused.',
      app: 'always',
      email: 'always',
      words: { email: 'Application and account changes' },
    },
    {
      category: 'account',
      label: 'Your account',
      hint: 'Sign-in, password and security emails.',
      app: 'never',
      email: 'always',
    },
  ],
};

export interface SwitchKey {
  audience: SettingAudience;
  category: CategoryKey;
  channel: Channel;
}

/** Every row that can be switched (the migration's CHECK holds the same list). */
export const SWITCHABLE: readonly SwitchKey[] = (['customer', 'partner', 'staff'] as const).flatMap(
  (audience) =>
    CATEGORY_ROWS[audience].flatMap((row) =>
      (['app', 'email'] as const)
        .filter((channel) => row[channel] === 'switch')
        .map((channel) => ({ audience, category: row.category, channel })),
    ),
);

export function categoryRow(audience: SettingAudience, category: string): CategoryRow | undefined {
  return CATEGORY_ROWS[audience].find((row) => row.category === category);
}

/** A switch's value with nothing stored. */
export function defaultOn(row: CategoryRow, channel: Channel): boolean {
  return row.defaults?.[channel] ?? true;
}

/** The words a locked cell reads. */
export function lockedWords(row: CategoryRow, channel: Channel): string {
  if (row[channel] === 'never') return 'Not sent';
  return row.words?.[channel] ?? 'Always';
}

/** The rows a surface shows for a role (staff rows by role). */
export function rowsFor(surface: Surface, role: string): readonly CategoryRow[] {
  const rows = CATEGORY_ROWS[SURFACE_AUDIENCE[surface]];
  return rows.filter((row) => !row.roles || (row.roles as readonly string[]).includes(role));
}
