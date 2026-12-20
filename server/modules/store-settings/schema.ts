import { z } from 'zod';
import { WEEKDAYS, weekdaySchema } from '@/server/modules/menu/schema';
import { stepUpInput } from '@/server/modules/staff/schema';

/*
 * F18 §1.7, §3.2: the store settings' sections, their values and the inputs of the page's
 * actions. Every object is strict: an unknown key (the time zone, say) is refused, never kept.
 */

export const STORE_SECTIONS = ['kitchen', 'delivery', 'tax', 'hours'] as const;
export type StoreSection = (typeof STORE_SECTIONS)[number];

export const TICKS = ['fee', 'tax', 'move'] as const;
export type Tick = (typeof TICKS)[number];

/** NFC, trimmed, no control characters or line breaks; brackets and quotes kept as text. */
const plainText = (max: number, label: string) =>
  z
    .string()
    .max(max * 4)
    .transform((value) => value.normalize('NFC').trim())
    .pipe(
      z
        .string()
        .min(1, `Enter the ${label}.`)
        .max(max, `Keep the ${label} to ${max} characters.`)
        .refine(
          // oxlint-disable-next-line no-control-regex -- control characters are what it refuses
          (value) => !/[\u0000-\u001f\u007f]/.test(value),
          `Use plain text for the ${label}.`,
        ),
    );

const quarterHour = z
  .string()
  .regex(/^(?:[01]\d|2[0-3]):(?:00|15|30|45)$/, 'Choose a time on the quarter hour.');

export const kitchenValues = z
  .object({
    storeName: plainText(60, 'kitchen name'),
    addressText: plainText(200, 'address'),
    point: z
      .object({
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
      })
      .strict(),
  })
  .strict();

export const deliveryValues = z
  .object({
    deliveryRadiusKm: z
      .number()
      .min(1, 'The area is 1 to 25 km.')
      .max(25, 'The area is 1 to 25 km.')
      .refine((km) => km * 2 === Math.round(km * 2), 'Use steps of 0.5 km.'),
    baseDeliveryFeeCents: z
      .int()
      .min(0, 'The base fee is $0.00 to $15.00.')
      .max(1500, 'The base fee is $0.00 to $15.00.'),
    perKmFeeCents: z
      .int()
      .min(0, 'The fee per km is $0.00 to $3.00.')
      .max(300, 'The fee per km is $0.00 to $3.00.'),
  })
  .strict();

export const taxValues = z
  .object({
    taxRateBps: z.int().min(0, 'Tax is 0% to 15%.').max(1500, 'Tax is 0% to 15%.'),
  })
  .strict();

export const dayHours = z.object({ open: quarterHour, close: quarterHour }).strict();

export const hoursValues = z
  .object({
    weeklyHours: z
      .array(z.object({ weekday: weekdaySchema, hours: dayHours.nullable() }).strict())
      .length(7)
      .refine(
        (days) => days.every((day, index) => day.weekday === WEEKDAYS[index]),
        'List the days from Monday to Sunday.',
      ),
  })
  .strict();

export type KitchenValues = z.infer<typeof kitchenValues>;
export type DeliveryValues = z.infer<typeof deliveryValues>;
export type TaxValues = z.infer<typeof taxValues>;
export type HoursValues = z.infer<typeof hoursValues>;

export interface StoreValues {
  kitchen: KitchenValues;
  delivery: DeliveryValues;
  tax: TaxValues;
  hours: HoursValues;
}

const sectionChange = <S extends StoreSection, V extends z.ZodType>(section: S, values: V) =>
  z.object({ section: z.literal(section), values }).strict();

/** One section's values, as the review and the save take them. */
export const sectionValues = z.discriminatedUnion('section', [
  sectionChange('kitchen', kitchenValues),
  sectionChange('delivery', deliveryValues),
  sectionChange('tax', taxValues),
  sectionChange('hours', hoursValues),
]);
export type SectionChange = z.infer<typeof sectionValues>;

const common = {
  baseVersion: z.int().min(1),
};

export const previewStoreChangeInput = z.object({ change: sectionValues, ...common }).strict();

export const saveStoreSectionInput = z
  .object({
    change: sectionValues,
    ...common,
    key: z.uuid(),
    ticks: z.array(z.enum(TICKS)).max(3).default([]),
    stepUp: stepUpInput.optional(),
  })
  .strict();
export type SaveStoreSectionInput = z.infer<typeof saveStoreSectionInput>;

export const PAUSE_MINUTES = [15, 30, 60] as const;

export const pauseOrdersInput = z.union([
  z
    .object({ minutes: z.union([z.literal(15), z.literal(30), z.literal(60)]), key: z.uuid() })
    .strict(),
  z.object({ untilClosing: z.literal(true), key: z.uuid() }).strict(),
]);
export type PauseOrdersInput = z.infer<typeof pauseOrdersInput>;

export const resumeOrdersInput = z.object({ key: z.uuid() }).strict();

// ------------------------------------------------------------------ answers

export interface OrdersNow {
  state: 'open' | 'closed' | 'paused';
  /** "Open · taking orders until 10:00 pm", "New orders paused until 7:45 pm". */
  words: string;
  /** The current opening's real end, while open. */
  closesAt: string | null;
  pausedUntil: string | null;
  untilClosing: boolean;
}

export interface StoreSettingsPage {
  version: number;
  values: StoreValues;
  timeZone: string;
  ordersNow: OrdersNow;
  /** The demo admin: every value shown, nothing changeable (A273.5). */
  readOnly: boolean;
  canPause: boolean;
  /** The lengths that end before closing. */
  pauseOptions: (typeof PAUSE_MINUTES)[number][];
  /** When "Until closing" would end ("10:00 pm"), or null while closed. */
  untilClosingWords: string | null;
  stepUpFreshUntil: string | null;
  serverNow: string;
}

export interface ChangeLine {
  label: string;
  from: string;
  to: string;
}

export interface TickPrompt {
  key: Tick;
  label: string;
}

export interface StoreChangePreview {
  section: StoreSection;
  currentVersion: number;
  nothingChanged: boolean;
  changes: ChangeLine[];
  examples: { label: string; from: string; to: string }[];
  effects: string[];
  ticks: TickPrompt[];
  stepUpRequired: boolean;
  refusal: { code: 'MOVE_TOO_FAR' | 'MOVE_WHILE_OPEN'; message: string } | null;
}

export interface SaveAnswer {
  version: number;
  replayed: boolean;
  words: string;
}
