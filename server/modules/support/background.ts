import 'server-only';
import { formatPrice } from '@/lib/format';
import { runAsSystem } from '@/server/db/context';
import { logger } from '@/server/logger';
import { notify } from '@/server/modules/notifications/service';
import { cardLabel } from '@/server/modules/orders/text';
import { actionEmail, sendEmail } from '@/server/notifications/email';
import { deleteObject } from '@/server/storage/s3';
import type { SupportEmailKind } from '@/server/jobs/support-events';
import { storeClock } from './clock';
import { newCreditCode } from './credit-code';
import { announceCase } from './live';
import * as repo from './repo';
import { supportTimings } from './rules';
import { NOTICES, REJECT_WORDS, expiresOnWords } from './text';

/*
 * F10's background work (contract §12): the no-reply clock, the courier's warning once it may be
 * seen, leftover credit on delivery, the case emails, photo retention and orphan uploads, the
 * nightly checks, and the demo's practice answers. Everything runs as the platform and is keyed,
 * so a replayed event does nothing more.
 */

const siteUrl = () => process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3456';

/** S3.4: one reminder 24 hours after staff's question, if it's still the open question. */
export async function remindNoReply(caseId: string, askedAt: string): Promise<'remind' | 'none'> {
  const outcome = await runAsSystem('help no reply', (ctx) =>
    repo.supportRemind(ctx, caseId, new Date(askedAt)),
  );
  if (outcome.outcome !== 'remind') return 'none';
  const notice = await runAsSystem('help no reply', (ctx) => repo.findCaseNotice(ctx, caseId));
  if (notice?.customerId) {
    await notify({
      userId: notice.customerId,
      type: 'help.reminder',
      ...NOTICES.reminder(notice.order.number),
      link: `/orders/${notice.orderId}/help`,
      order: { orderId: notice.orderId, orderNumber: notice.order.number, status: 'help' },
    });
    if (notice.pool === 'REAL') await sendSupportEmail(caseId, 'reminder');
  }
  return 'remind';
}

/** A74.4: closed 48 hours after the question without a reply. */
export async function closeNoReply(caseId: string, askedAt: string): Promise<'closed' | 'none'> {
  const outcome = await runAsSystem('help no reply', (ctx) =>
    repo.closeNoReply(ctx, caseId, new Date(askedAt)),
  );
  if (outcome.outcome !== 'closed') return 'none';
  const notice = await runAsSystem('help no reply', (ctx) => repo.findCaseNotice(ctx, caseId));
  if (notice) {
    await announceCase({
      caseId,
      kind: notice.kind,
      urgent: false,
      pool: notice.pool,
      orderId: notice.orderId,
    });
  }
  return 'closed';
}

/** P69.1: the warning's one notice and email, once it may be seen. */
export async function releaseWarning(warningId: string): Promise<'released' | 'none'> {
  const outcome = await runAsSystem('courier warning', (ctx) =>
    repo.releaseWarning(ctx, warningId),
  );
  if (outcome.outcome !== 'release') return 'none';
  const userId = repo.outcomeText(outcome.userId);
  if (userId) {
    await notify({
      userId,
      type: 'support.warning',
      ...NOTICES.warning(),
      link: '/partner/profile/notices',
      email: true,
      partner: { type: 'support.warning' },
    });
  }
  return 'released';
}

/** M6.3: the credit left over once the order it paid for is delivered, exactly once. */
export async function issueLeftover(orderId: string, attempt = 0): Promise<'issued' | 'none'> {
  try {
    const outcome = await runAsSystem('credit leftover', (ctx) =>
      repo.issueCreditLeftover(ctx, orderId, newCreditCode()),
    );
    return outcome.outcome === 'issued' ? 'issued' : 'none';
  } catch (error) {
    // A fresh code only after a clash on the unique code (60 bits; practically never).
    if (!(error instanceof Error && /coupons_code_key|unique/i.test(error.message)) || attempt >= 2)
      throw error;
    return issueLeftover(orderId, attempt + 1);
  }
}

/** Q5.1: one email per case and change; never a code, a photo or a staff name. */
export async function sendSupportEmail(
  caseId: string,
  kind: SupportEmailKind,
): Promise<'sent' | 'skipped'> {
  const row = await runAsSystem('support email', (ctx) => repo.findCaseForEmail(ctx, caseId));
  const customer = row?.customer;
  if (!row || !customer || row.pool !== 'REAL' || customer.deletedAt || customer.banned)
    return 'skipped';
  const clock = await storeClock();
  const number = row.order.number;
  const card =
    row.order.cardBrand && row.order.cardLast4
      ? cardLabel(row.order.cardBrand, row.order.cardLast4)
      : 'your card';
  const total = formatPrice(row.decision?.totalCents ?? 0);
  const expires = row.credit?.endsAt
    ? ` It expires ${expiresOnWords(row.credit.endsAt, clock.timeZone)}.`
    : '';
  let heading = `Your request about order ${number}`;
  let message = 'Open the order to see the details.';
  switch (kind) {
    case 'received':
      heading = `We've got your request about order ${number}`;
      message =
        'Foodz support will look at it, usually within 30 minutes while the kitchen is open.';
      break;
    case 'more-info':
      heading = `We need a little more about order ${number}`;
      message = 'Foodz support has a question about your request. Open the order to reply.';
      break;
    case 'reminder':
      heading = `We still need a little more about order ${number}.`;
      message = "We'll close your request in 24 hours if we don't hear back.";
      break;
    case 'credit-instead':
      heading = `We've added ${total} Foodz credit instead`;
      message = `Your card couldn't take the refund, so the credit is in your account.${expires}`;
      break;
    case 'decided':
    default: {
      const decision = row.decision;
      if (!decision || decision.outcome === 'rejected') {
        const reason = decision?.reasonCode
          ? Object.entries(REJECT_WORDS).find(([key]) => key === decision.reasonCode)?.[1] ||
            (decision.message ?? '')
          : '';
        message =
          `We couldn't approve your request. ${reason} If you think we got this wrong, call us on ${clock.phoneDisplay}.`.replaceAll(
            '  ',
            ' ',
          );
      } else if (decision.outcome === 'nothing-owed') {
        message = "We looked into it. You don't owe anything for this order.";
      } else if (decision.route === 'card') {
        message = `We're refunding ${total} to ${card}. It can take 5 to 10 business days to appear.`;
      } else if (decision.route !== 'none') {
        message = `${total} Foodz credit is in your account. Use it on your next order.${expires}`;
      }
    }
  }
  await sendEmail({
    to: customer.email,
    subject: heading,
    ...actionEmail({
      heading,
      message,
      action: 'Open your order',
      url: new URL(`/orders/${row.orderId}/help`, siteUrl()).toString(),
    }),
  });
  return 'sent';
}

async function removeUploads(
  rows: readonly { upload_id?: string; id?: string; key: string; bucket: string }[],
) {
  await Promise.all(
    rows.map((row) =>
      deleteObject(row.bucket === 'PUBLIC' ? 'PUBLIC' : 'PRIVATE', row.key).catch(
        (error: unknown) => {
          logger.warn({ err: error }, 'could not delete a support photo object');
        },
      ),
    ),
  );
}

/** G4: photos of cases closed more than 180 days ago leave storage; the case keeps the count. */
export async function photoRetention(): Promise<number> {
  const rows = await runAsSystem('support photos', (ctx) =>
    repo.photoRetention(ctx, supportTimings().photoRetentionDays),
  );
  await removeUploads(rows);
  return rows.length;
}

/** G2.1, G5.1: support photos never attached after a day, or never checked after an hour. */
export async function deleteOrphanUploads(now = new Date()): Promise<number> {
  const rows = await runAsSystem('support orphans', (ctx) =>
    repo.findOrphanSupportUploads(
      ctx,
      new Date(now.getTime() - 86_400_000),
      new Date(now.getTime() - 3_600_000),
    ),
  );
  if (rows.length === 0) return 0;
  await removeUploads(rows.map((row) => ({ key: row.key, bucket: row.bucket })));
  await runAsSystem('support orphans', (ctx) =>
    repo.deleteUploadRows(
      ctx,
      rows.map((row) => row.id),
    ),
  );
  return rows.length;
}

/** The nightly catch-up: missing leftovers are issued; stuck refunds and credit figures alert. */
export async function supportNightly(): Promise<{ leftovers: number; mismatches: number }> {
  const missing = await runAsSystem('support nightly', (ctx) =>
    repo.findMissingLeftovers(ctx, 200),
  );
  const issued = await missing.reduce<Promise<number>>(async (count, row) => {
    const done = await count;
    return (await issueLeftover(row.order_id)) === 'issued' ? done + 1 : done;
  }, Promise.resolve(0));
  const mismatches = await runAsSystem('support nightly', (ctx) =>
    repo.findReconcileMismatches(ctx),
  );
  if (mismatches.length > 0) {
    logger.error(
      { alert: 'support-reconcile-mismatch', ids: mismatches.slice(0, 20) },
      'support figures need a look',
    );
  }
  return { leftovers: issued, mismatches: mismatches.length };
}

/** U20: "Foodz demo support" answers a demo case: practice credit in full, or a reply. */
export async function demoBotAnswer(caseId: string): Promise<'answered' | 'none'> {
  const row = await runAsSystem('demo support', (ctx) => repo.findDemoCase(ctx, caseId));
  if (!row || row.pool !== 'DEMO' || !['SENT', 'IN_REVIEW'].includes(row.status)) return 'none';
  const total = row.requestLines.reduce((sum, line) => sum + line.figureCents, 0);
  const outcome = await runAsSystem('demo support', async (ctx) => {
    const ends = await repo.creditEndsAt(ctx, supportTimings().creditMonths);
    return repo.demoBotAnswer(ctx, caseId, newCreditCode(), ends, {
      outcome: total > 0 ? 'approved' : 'rejected',
      status: total > 0 ? 'APPROVED' : 'REJECTED',
      total,
      route: 'credit',
      reasonCode: total > 0 ? null : 'not-refundable',
      message:
        row.kind === 'ORDER_HELP'
          ? "We're on it. This is a practice answer from Foodz demo support."
          : 'Practice credit from Foodz demo support.',
      paidCents: total,
      externalCents: 0,
      refundKey: `demo-${caseId}`,
      lines: row.requestLines.map((line) => ({
        requestLineId: line.id,
        kind: line.kind,
        orderItemId: line.orderItemId,
        choice: 'all',
        figureCents: line.figureCents,
        approvedCents: line.figureCents,
        addedReason: null,
      })),
    });
  });
  return outcome.outcome === 'decided' ? 'answered' : 'none';
}

export async function resetDemoSupport() {
  return runAsSystem('demo reset', (ctx) => repo.resetDemo(ctx));
}
