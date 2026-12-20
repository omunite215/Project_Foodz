import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { contentAccess, contentPageMetadata } from '../../staff-access';

export function generateMetadata(): Promise<Metadata> {
  return contentPageMetadata('Page not found');
}

/** Any other address under site content: "Page not found" with a 404 (F15 design D L458). */
export default async function UnknownContentAddress() {
  const access = await contentAccess();
  if (access.kind === 'handledByLayout') return null;
  if (access.kind === 'noAccess') {
    return (
      <AdminPage>
        <StaffGate kind="contentNoAccess" />
      </AdminPage>
    );
  }
  return notFound();
}
