import 'server-only';
import { type KindType, kindOf } from '@/lib/notifications/kinds';
import { runAsSystem } from '@/server/db/context';
import { logger } from '@/server/logger';
import { EmailRefused, sendEmail } from '@/server/notifications/email';
import { emailAddressHash } from '@/server/security/keyed-hash';
import { decideEmail, type EmailSkip } from './policy';
import * as repo from './repo';
import { makeUnsubscribeToken } from './unsubscribe-token';

/*
 * F17 §6.2: the one send path for notification emails. It logs the email (QUEUED, once per
 * idempotency key), runs the one check, builds the words outside any transaction, sends with
 * the log id as the Message-ID and the one-click unsubscribe headers, then records SENT. It
 * runs inside an Inngest step: a retried step finds its row and sends nothing twice.
 */

/** The email service refused it this many times: "Not sent: the email service didn't accept it". */
export const MAX_REFUSALS = 3;

export type DeliverOutcome =
  | { outcome: 'sent'; logId: string }
  | { outcome: 'duplicate'; logId: string }
  | { outcome: 'skipped'; logId: string | null; reason: EmailSkip | 'refused' | 'stopped' };

export interface Built {
  text: string;
  html: string;
}

/** `f•••@foodz.example`: the first letter and the domain, never the address. */
export function maskAddress(address: string): string {
  const at = address.lastIndexOf('@');
  if (at < 1) return '•••';
  return `${Array.from(address)[0] ?? ''}•••${address.slice(at)}`;
}

/** The Message-ID's domain: EMAIL_FROM's, else the site's host. */
export function messageIdDomain(): string {
  const from = /@([a-z0-9.-]+)/i.exec(process.env.EMAIL_FROM ?? '')?.[1];
  if (from) return from.toLowerCase();
  return new URL(process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost').hostname;
}

export async function deliverEmail(input: {
  type: KindType;
  userId: string;
  idempotencyKey: string;
  subject: string;
  ref?: { kind: 'notification'; id: string };
  /** The words, read now from their source; null when there's nothing to say any more. */
  build: (to: { name: string; unsubscribeUrl: string | null }) => Built | null;
}): Promise<DeliverOutcome> {
  const kind = kindOf(input.type);
  const audience = kind.audience === 'account' ? null : kind.audience;

  const prepared = await runAsSystem(`email ${input.type}`, async (ctx) => {
    const facts = await repo.deliveryFacts(ctx, input.userId, audience, (email) =>
      emailAddressHash(email),
    );
    // No account, no log row (it would belong to nobody): nothing is sent.
    if (!facts.exists || !facts.email) return { kind: 'gone' as const };
    const log = await repo.queueEmailLog(ctx, {
      userId: input.userId,
      kind: input.type,
      category: kind.category,
      subject: input.subject.slice(0, 200),
      maskedTo: maskAddress(facts.email),
      idempotencyKey: input.idempotencyKey,
      refKind: input.ref?.kind,
      refId: input.ref?.id,
    });
    if (log.status !== 'QUEUED') return { kind: 'duplicate' as const, logId: log.id };
    const decision = decideEmail(kind, facts);
    if (decision.outcome === 'skip') {
      await repo.finishEmailLog(ctx, log.id, { status: 'NOT_SENT', reason: decision.reason });
      return { kind: 'skip' as const, logId: log.id, reason: decision.reason };
    }
    if (!kind.unsubscribe) {
      // Every notification email carries a one-click unsubscribe; a kind without a list is a
      // programming error, never sent without one.
      logger.warn({ type: input.type }, 'notification email kind has no unsubscribe list');
      await repo.finishEmailLog(ctx, log.id, { status: 'NOT_SENT', reason: 'not-sent' });
      return { kind: 'skip' as const, logId: log.id, reason: 'not-sent' as const };
    }
    return {
      kind: 'send' as const,
      logId: log.id,
      attempts: log.attempts,
      to: facts.email,
      name: facts.name ?? '',
      list: kind.unsubscribe,
    };
  });

  if (prepared.kind === 'gone') return { outcome: 'skipped', logId: null, reason: 'deleted' };
  if (prepared.kind === 'duplicate') return { outcome: 'duplicate', logId: prepared.logId };
  if (prepared.kind === 'skip') {
    return { outcome: 'skipped', logId: prepared.logId, reason: prepared.reason };
  }

  const site = process.env.NEXT_PUBLIC_SITE_URL ?? '';
  const token = makeUnsubscribeToken(prepared.list, input.userId);
  const oneClick = new URL(`/api/unsubscribe/${token}`, site).toString();
  const page = new URL(`/unsubscribe/${token}`, site).toString();
  const built = input.build({ name: prepared.name, unsubscribeUrl: page });
  if (!built) {
    await runAsSystem('email stopped', (ctx) =>
      repo.finishEmailLog(ctx, prepared.logId, { status: 'NOT_SENT', reason: 'stopped' }),
    );
    return { outcome: 'skipped', logId: prepared.logId, reason: 'stopped' };
  }

  try {
    const sent = await sendEmail({
      to: prepared.to,
      subject: input.subject,
      text: built.text,
      html: built.html,
      messageId: `<${prepared.logId}@${messageIdDomain()}>`,
      headers: {
        'List-Unsubscribe': `<${oneClick}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
    });
    await runAsSystem('email sent', async (ctx) => {
      await repo.finishEmailLog(ctx, prepared.logId, {
        status: 'SENT',
        providerMessageId: sent.providerMessageId,
      });
      if (input.ref?.kind === 'notification') await repo.markAlsoEmailed(ctx, input.ref.id);
    });
    return { outcome: 'sent', logId: prepared.logId };
  } catch (error) {
    if (!(error instanceof EmailRefused)) throw error;
    const attempts = prepared.attempts + 1;
    if (attempts >= MAX_REFUSALS) {
      await runAsSystem('email refused', (ctx) =>
        repo.finishEmailLog(ctx, prepared.logId, { status: 'NOT_SENT', reason: 'refused' }),
      );
      return { outcome: 'skipped', logId: prepared.logId, reason: 'refused' };
    }
    await runAsSystem('email refused', (ctx) =>
      repo.finishEmailLog(ctx, prepared.logId, { status: 'QUEUED', attempts }),
    );
    // The step retries; the row keeps the count.
    throw error;
  }
}
