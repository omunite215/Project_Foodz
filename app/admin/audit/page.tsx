import type { Metadata } from 'next';
import { AppError } from '@/server/errors';
import { limitedRead } from '@/server/limit-key';
import {
  auditEntries,
  auditPersonName,
  auditRetention,
  auditSearchWords,
} from '@/server/modules/audit/reads';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { AuditList } from '@/components/audit/audit-list';
import { parseAuditView } from '@/lib/audit/view';
import { adminOnlyPageMetadata, auditAccess } from '../staff-access';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export function generateMetadata(): Promise<Metadata> {
  return adminOnlyPageMetadata('auditLog', 'Audit log');
}

/**
 * The audit log (F18 design 2, A264): the first page, the keeping line and the chips' words in
 * the first HTML. ADMIN reads every entry; the demo admin reads demo-visible entries with names
 * hidden; KITCHEN, SUPPORT and CONTENT_EDITOR get the no-access page with nothing read.
 */
export default async function AuditPage({ searchParams }: { searchParams: SearchParams }) {
  const access = await auditAccess();
  if (access.kind === 'handledByLayout') return null;
  if (access.kind === 'noAccess') {
    return (
      <AdminPage>
        <StaffGate kind="adminOnlyNoAccess" />
      </AdminPage>
    );
  }
  const { view, before } = parseAuditView(await searchParams);
  const initialKey = JSON.stringify([view, before]);
  const [initial, retention, personName, searchWords] = await Promise.all([
    // The first page counts against the list's own read limit, like every later one (F12.5 L1).
    limitedRead('audit.read', access.actor, () =>
      auditEntries(access.actor, { view, ...(before ? { before } : {}) }),
    ).catch((error: unknown) => {
      // Too many reads this minute: the page shows, and the list says so with the real wait.
      if (error instanceof AppError && error.code === 'RATE_LIMITED') return null;
      throw error;
    }),
    auditRetention(access.actor).catch(() => null),
    view.person?.kind === 'account'
      ? auditPersonName(access.actor, view.person.id).then((name) =>
          name && view.person?.kind === 'account' ? { id: view.person.id, name } : null,
        )
      : null,
    auditSearchWords(access.actor, view.search),
  ]);
  return (
    <AuditList
      initial={initial}
      initialKey={initialKey}
      retention={retention}
      personName={personName}
      searchWords={searchWords}
    />
  );
}
