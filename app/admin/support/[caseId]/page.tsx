import type { Metadata } from 'next';
import { cache } from 'react';
import { getActor } from '@/server/auth/session';
import { getCasePage } from '@/server/modules/support/case-page';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { CasePage } from '@/components/support/staff/case/case-page';
import { supportAccess, supportPageMetadata } from '../../staff-access';

type Params = Promise<{ caseId: string }>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One read per request, shared by the page and its title. */
const loadCase = cache(async (caseId: string) => {
  if (!UUID.test(caseId)) return null;
  const actor = await getActor();
  if (actor.kind !== 'user') return null;
  return getCasePage(actor, { caseId }).catch(() => null);
});

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const access = await supportAccess();
  if (access.kind !== 'allowed') return supportPageMetadata('Support');
  const view = await loadCase((await params).caseId);
  return supportPageMetadata(view ? `Case ${view.number}` : 'Case not found');
}

/**
 * A support case (F10 design 3.6): the case as the viewer may read it, in the first HTML.
 * KITCHEN and CONTENT_EDITOR get the no-access page; an unknown case its not-found page.
 */
export default async function SupportCasePage({ params }: { params: Params }) {
  const access = await supportAccess();
  if (access.kind === 'handledByLayout') return null;
  if (access.kind === 'noAccess') {
    return (
      <AdminPage>
        <StaffGate kind="supportNoAccess" />
      </AdminPage>
    );
  }
  const view = await loadCase((await params).caseId);
  if (!view) {
    return (
      <AdminPage title="Support">
        <StaffGate kind="caseNotFound" />
      </AdminPage>
    );
  }
  return <CasePage initial={view} />;
}
