import { z } from 'zod';
import { DATE_PRESETS } from '@/lib/audit/view';
import { CATEGORY_SLUGS, type CategorySlug } from './catalog';
import type { AuditRowDto } from './shape';

/*
 * F18 §3: the viewer's inputs. The view arrives as the page parsed it from its address; the
 * server checks every part again and never takes a search's text from the address.
 */

const storeDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const [firstSlug = 'sign-in', ...otherSlugs] = CATEGORY_SLUGS;
const slugs: [CategorySlug, ...CategorySlug[]] = [firstSlug, ...otherSlugs];

export const auditViewInput = z
  .object({
    categories: z.array(z.enum(slugs)).max(slugs.length),
    person: z
      .discriminatedUnion('kind', [
        z.object({ kind: z.literal('account'), id: z.uuid() }).strict(),
        z.object({ kind: z.literal('anonymous') }).strict(),
        z.object({ kind: z.literal('system') }).strict(),
      ])
      .nullable(),
    side: z.enum(['either', 'by', 'about']),
    dates: z.union([
      z.object({ preset: z.enum(DATE_PRESETS) }).strict(),
      z.object({ from: storeDate, to: storeDate }).strict(),
    ]),
    search: z
      .discriminatedUnion('kind', [
        z.object({ kind: z.literal('order'), orderId: z.uuid() }).strict(),
        z.object({ kind: z.literal('case'), caseId: z.uuid() }).strict(),
        z.object({ kind: z.literal('entry'), entryId: z.string().regex(/^\d{1,12}$/) }).strict(),
      ])
      .nullable(),
  })
  .strict();

export const auditEntriesInput = z
  .object({
    view: auditViewInput,
    before: z
      .string()
      .regex(/^\d{13}_\d{1,19}$/)
      .optional(),
  })
  .strict();

export const auditSearchInput = z.object({ text: z.string().max(254) }).strict();

export const auditEntryInput = z.object({ id: z.string().max(24) }).strict();

export const auditPeopleInput = z.object({ text: z.string().max(80) }).strict();

export type AuditSearchAnswer =
  | { kind: 'found'; search: NonNullable<z.infer<typeof auditViewInput>['search']>; words: string }
  | {
      kind: 'choose';
      options: { search: NonNullable<z.infer<typeof auditViewInput>['search']>; words: string }[];
    }
  | { kind: 'notFound'; words: string }
  | { kind: 'shapeless'; words: string };

export interface AuditPersonOption {
  id: string;
  name: string;
  role: string;
}

export interface AuditPage {
  rows: AuditRowDto[];
  next: string | null;
  count: number | 'over';
}
