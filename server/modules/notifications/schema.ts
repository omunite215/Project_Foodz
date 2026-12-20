import { z } from 'zod';
import { CATEGORY_KEYS } from '@/lib/notifications/categories';
import { isKindType, kindOf } from '@/lib/notifications/kinds';
import { PARTNER_NOTICE_TYPES } from '@/lib/realtime/events';

/** Links point inside the site only: a path, never another host. */
const internalPath = z
  .string()
  .max(300)
  .regex(/^\/(?![/\\])\S*$/, 'Must be a path on this site, like /orders/123');

export const notifyInput = z
  .object({
    userId: z.uuid(),
    /** A key of the type map (lib/notifications/kinds.ts): order.ready, help.answered, ... */
    type: z
      .string()
      .regex(/^[a-z]+(?:[.-][a-z]+)*$/)
      .max(50)
      .refine(isKindType, 'Not a notification type'),
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().min(1).max(500),
    link: internalPath.optional(),
    /**
     * Also send it by email (from a background job, with retries). Only kinds whose email can
     * be switched off: every notification email carries a one-click unsubscribe.
     */
    email: z.boolean().default(false),
    /** A notice that must exist once for this account (F17 §2.1). */
    dedupeKey: z
      .string()
      .regex(/^[a-z-]+:[0-9a-z:-]+$/)
      .max(120)
      .optional(),
    /**
     * An order notice (F5 S6.1): which order and step it is about, so the browser can keep it
     * off that order's page and the orders list.
     */
    order: z
      .object({
        orderId: z.uuid(),
        orderNumber: z.string().min(1).max(20),
        status: z.enum(['accepted', 'ready', 'pickedUp', 'delivered', 'cancelled', 'rate', 'help']),
      })
      .strict()
      .optional(),
    /** Partner news (F6 design 11): the pending screen acts on `type` without reading text. */
    partner: z
      .object({ type: z.enum(PARTNER_NOTICE_TYPES) })
      .strict()
      .optional(),
  })
  .strict()
  .refine((input) => !input.email || kindOf(input.type).email === 'switch', {
    message: "This type's email can't be turned off, so it isn't sent from a notice",
    path: ['email'],
  });

export type NotifyInput = z.input<typeof notifyInput>;

export const surfaceSchema = z.enum(['store', 'staff', 'partner']);

export const listNotificationsInput = z
  .object({
    surface: surfaceSchema,
    before: z.string().max(60).optional(),
    limit: z.int().min(1).max(20).default(20),
  })
  .strict();

export const surfaceInput = z.object({ surface: surfaceSchema }).strict();

export const markReadInput = z
  .object({ surface: surfaceSchema, ids: z.array(z.uuid()).min(1).max(100) })
  .strict();

export const markAllReadInput = z
  .object({ surface: surfaceSchema, upTo: z.iso.datetime() })
  .strict();

export const setSettingInput = z
  .object({
    surface: surfaceSchema,
    category: z.enum(CATEGORY_KEYS),
    channel: z.enum(['app', 'email']),
    on: z.boolean(),
  })
  .strict();

export const saveSettingsInput = z
  .object({
    surface: surfaceSchema,
    rows: z
      .array(
        z
          .object({
            category: z.enum(CATEGORY_KEYS),
            channel: z.enum(['app', 'email']),
            on: z.boolean(),
          })
          .strict(),
      )
      .max(20),
  })
  .strict();
