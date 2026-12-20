import type { Metadata } from 'next';
import { getDishFormContext } from '@/server/modules/dishes/directory';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { DishEditor } from '@/components/menu-admin/dish-editor';
import { menuAccess, menuPageMetadata } from '../../staff-access';

export function generateMetadata(): Promise<Metadata> {
  return menuPageMetadata('New dish');
}

/** A new dish (F12.5 design 3, A123): the empty form; nothing exists until the first save. */
export default async function NewDishPage() {
  const access = await menuAccess();
  if (access.kind === 'handledByLayout') return null;
  if (access.kind === 'noAccess') {
    return (
      <AdminPage>
        <StaffGate kind="menuNoAccess" />
      </AdminPage>
    );
  }
  const context = await getDishFormContext(access.actor);
  return <DishEditor initial={null} context={context} />;
}
