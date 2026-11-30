import 'server-only';
import { formatPrice } from '@/lib/format';
import type { UserActor } from '@/server/auth/session';
import { runAs } from '@/server/db/context';
import { requireCouponRead, zoneAt } from './directory';
import * as repo from './repo';
import { type StoreCreditPage, storeCreditListInput } from './schema';
import { CREDIT_DEMO_WORDS, creditStatusWords, creditSummaryWords, last4Words } from './text';

/*
 * Store credit, read-only (contract §10.5, A116): from the view that never carries the code; the
 * demo admin reads only sample and demo people's credit. No action here changes a credit; F10's
 * case page is the only place one is removed.
 */

export async function getStoreCredit(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<StoreCreditPage> {
  requireCouponRead(actor);
  const parsed = storeCreditListInput.parse(input);
  const zone = await zoneAt(now);
  const pageSize = 50;
  const { rows, total, summary } = await runAs(actor, (ctx) =>
    repo.findCredits(ctx, parsed.q, (parsed.page - 1) * pageSize, pageSize),
  );
  return {
    summaryWords: creditSummaryWords(summary.available, summary.customers, summary.expiring),
    demoWords: actor.isDemo ? CREDIT_DEMO_WORDS : null,
    rows: rows.map((row) => {
      const last4 = last4Words(row.last4);
      const caseNumber = row.case_number === null ? null : Number(row.case_number);
      return {
        couponId: row.coupon_id,
        customer: {
          userId: row.masked ? null : row.user_id,
          name: row.customer_name,
          masked: row.masked,
        },
        cents: row.cents,
        status: row.status,
        statusWords: creditStatusWords(
          row.status,
          {
            useOrderNumber: row.use_order_number,
            endsAt: row.ends_at,
            removedReason: row.removed_reason,
          },
          zone,
        ),
        source: {
          orderId: row.source_order_id,
          orderNumber: row.source_order_number,
          caseId: row.case_id,
          caseNumber,
        },
        parentWords:
          row.parent_cents === null ? null : `left from a ${formatPrice(row.parent_cents)} credit`,
        expiresAt: row.ends_at?.toISOString() ?? null,
        expiresWords: row.ends_at
          ? new Intl.DateTimeFormat('en-US', {
              timeZone: zone,
              month: 'short',
              day: 'numeric',
              year: 'numeric',
            }).format(row.ends_at)
          : null,
        last4Words: last4.words,
        last4Spoken: last4.spoken,
        caseLink:
          row.case_id && caseNumber !== null
            ? { caseId: row.case_id, words: `Open case ${caseNumber}` }
            : null,
      };
    }),
    total,
    page: parsed.page,
    pageCount: Math.max(1, Math.ceil(total / pageSize)),
  };
}
