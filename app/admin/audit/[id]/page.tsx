import { ArrowLeft } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import type { UserActor } from '@/server/auth/session';
import { AppError } from '@/server/errors';
import { auditEntry } from '@/server/modules/audit/reads';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { EntryDetail } from '@/components/audit/entry/entry-detail';
import { adminOnlyPageMetadata, auditAccess } from '../../staff-access';

type Props = { params: Promise<{ id: string }> };

/**
 * One read per request, shared by the page and its title. Missing, removed, past the 13-month
 * line, unseen by this reader or malformed: all the same 404 (F18 §4.5).
 */
const loadEntry = cache(async (actor: UserActor, id: string) => {
  try {
    return await auditEntry(actor, { id });
  } catch (error) {
    if (error instanceof AppError && error.code === 'NOT_FOUND') return null;
    throw error;
  }
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const access = await auditAccess();
  if (access.kind !== 'allowed') return adminOnlyPageMetadata('auditLog', 'Audit log');
  const entry = await loadEntry(access.actor, (await params).id);
  if (!entry) notFound();
  return { title: `Audit entry ${entry.id}` };
}

/** One audit entry (F18 design 3): the same component as the list's drawer. */
export default async function AuditEntryPage({ params }: Props) {
  const access = await auditAccess();
  if (access.kind === 'handledByLayout') return null;
  if (access.kind === 'noAccess') {
    return (
      <AdminPage>
        <StaffGate kind="adminOnlyNoAccess" />
      </AdminPage>
    );
  }
  const entry = await loadEntry(access.actor, (await params).id);
  if (!entry) notFound();
  return (
    <AdminPage title="Audit log" titleAs="p">
      <div className="mx-auto w-full max-w-3xl space-y-6 px-4 pt-4 pb-10 lg:px-6">
        <Link
          href="/admin/audit"
          className="inline-flex min-h-11 items-center gap-1.5 text-body-5 font-medium text-neutral-1 underline-offset-4 hover:underline"
        >
          <ArrowLeft className="size-4" aria-hidden />
          Back to the audit log
        </Link>
        <div className="rounded-2xl border border-neutral-6 bg-white p-5 lg:p-6">
          <h1 className="mb-4 font-heading text-title-2 text-neutral-1">Entry {entry.id}</h1>
          <EntryDetail entry={entry} />
        </div>
        <p className="text-body-5 text-neutral-3">
          Entries can&apos;t be changed or removed. We keep them for 13 months.
        </p>
      </div>
    </AdminPage>
  );
}
