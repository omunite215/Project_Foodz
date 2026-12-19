import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import type { UserActor } from '@/server/auth/session';
import { AppError } from '@/server/errors';
import { getDishEditor, getDishFormContext } from '@/server/modules/dishes/directory';
import { AdminPage } from '@/components/admin/admin-page';
import { StaffGate } from '@/components/admin/staff-gate';
import { DishEditor } from '@/components/menu-admin/dish-editor';
import { menuAccess, menuPageMetadata } from '../../staff-access';

type Props = { params: Promise<{ id: string }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One read per request, shared by the page and its title; unknown or deleted is null. */
const loadDish = cache(async (actor: UserActor, id: string) => {
  if (!UUID.test(id)) return null;
  try {
    return await getDishEditor(actor, id);
  } catch (error) {
    if (error instanceof AppError && error.code === 'NOT_FOUND') return null;
    throw error;
  }
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const access = await menuAccess();
  if (access.kind !== 'allowed') return menuPageMetadata('Menu');
  const dish = await loadDish(access.actor, (await params).id);
  if (!dish) notFound();
  return { title: dish.title };
}

/** A saved dish (F12.5 design 3): its header, actions and form. */
export default async function DishPage({ params }: Props) {
  const access = await menuAccess();
  if (access.kind === 'handledByLayout') return null;
  if (access.kind === 'noAccess') {
    return (
      <AdminPage>
        <StaffGate kind="menuNoAccess" />
      </AdminPage>
    );
  }
  const id = (await params).id;
  const [dish, context] = await Promise.all([
    loadDish(access.actor, id),
    getDishFormContext(access.actor),
  ]);
  if (!dish) notFound();
  return <DishEditor key={id} initial={dish} context={context} />;
}
