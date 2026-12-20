import type { Metadata } from 'next';
import { storeSettings } from '@/server/modules/store-settings/service';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { SettingsScreen } from '@/components/store-settings/settings-screen';
import { adminOnlyPageMetadata, settingsAccess } from '../staff-access';

export function generateMetadata(): Promise<Metadata> {
  return adminOnlyPageMetadata('storeSettings', 'Store settings');
}

/**
 * Store settings (F18 design 5, A273): every value and "Orders right now" in the first HTML.
 * ADMIN changes them; the demo admin reads them; KITCHEN, SUPPORT and CONTENT_EDITOR get the
 * no-access page with nothing read.
 */
export default async function StoreSettingsPage() {
  const access = await settingsAccess();
  if (access.kind === 'handledByLayout') return null;
  if (access.kind === 'noAccess') {
    return (
      <AdminPage>
        <StaffGate kind="adminOnlyNoAccess" />
      </AdminPage>
    );
  }
  const initial = await storeSettings(access.actor);
  return <SettingsScreen initial={initial} />;
}
