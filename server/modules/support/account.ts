import 'server-only';
import type { UserActor } from '@/server/auth/session';
import { type DbContext, runAs, runAsSystem } from '@/server/db/context';
import { logger } from '@/server/logger';
import { deleteObject } from '@/server/storage/s3';
import { listMyCredits } from './help';
import * as repo from './repo';
import type { DeletionWarnings } from './schema';
import { deletionWarningWords } from './text';

/*
 * F2's hooks for F10 (contract §14, U21, Q9.2): what "Download my data" adds, the warning before
 * deleting an account, and the erasure itself. Decisions and amounts stay, unlinked; her own
 * texts, photos and unspent credits go.
 */

export type ErasedUpload = { upload_id: string; key: string; bucket: string };

/** Inside the deletion's transaction: withdraws, unlinks, removes credit, marks her photos. */
export function eraseSupportIn(ctx: DbContext): Promise<ErasedUpload[]> {
  return repo.eraseOwnSupportData(ctx);
}

/** After the deletion commits: her photo objects and upload rows go at once. */
export async function removeErasedUploads(rows: readonly ErasedUpload[]): Promise<void> {
  if (rows.length === 0) return;
  await Promise.all(
    rows.map((row) =>
      deleteObject(row.bucket === 'PUBLIC' ? 'PUBLIC' : 'PRIVATE', row.key).catch(
        (error: unknown) => {
          logger.warn({ err: error }, 'could not delete a support photo after an account deletion');
        },
      ),
    ),
  );
  await runAsSystem('account deletion photos', (ctx) =>
    repo.deleteUploadRows(
      ctx,
      rows.map((row) => row.upload_id),
    ),
  );
}

/** S8.8: "You have $33.67 of store credit and an open request." */
export async function deletionWarnings(actor: UserActor): Promise<DeletionWarnings> {
  const credits = await listMyCredits(actor).catch(() => null);
  const open = await runAs(actor, (ctx) => repo.countOpenRequests(ctx, actor.userId));
  const creditCents = credits?.availableCents ?? 0;
  return { creditCents, openRequests: open, words: deletionWarningWords(creditCents, open) };
}

/** S8.8: her requests, messages, reports (never the decision about the courier) and credits. */
export async function supportExportFor(actor: UserActor) {
  const rows = await runAs(actor, (ctx) => repo.findSupportExport(ctx, actor.userId));
  const credits = await listMyCredits(actor).catch(() => null);
  return {
    requests: rows.cases.map((row) => ({
      orderNumber: row.order.number,
      kind: row.refundRequest?.requestKind ?? row.orderHelp?.kind ?? row.kind.toLowerCase(),
      sentAt: row.sentAt.toISOString(),
      status: row.status,
      note: row.refundRequest?.note ?? row.orderHelp?.note ?? null,
      lines: row.requestLines.map((line) => ({
        problem: line.problem,
        count: line.count,
        figureCents: line.figureCents,
      })),
      messages: row.messages.map((message) => ({
        from: message.author === 'customer' ? 'you' : 'Foodz support',
        at: message.createdAt.toISOString(),
        text: message.body,
      })),
      outcome: row.decision
        ? { outcome: row.decision.outcome, cents: row.decision.totalCents }
        : null,
      photos: row.photos.map((photo) => ({ addedAt: photo.addedAt.toISOString() })),
    })),
    reports: rows.reports.map((report) => ({
      orderNumber: report.order.number,
      category: report.category,
      description: report.description,
      sentAt: report.createdAt.toISOString(),
    })),
    credits: credits ? { available: credits.available, past: credits.past } : null,
  };
}
