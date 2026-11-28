import 'server-only';
import type { UserActor } from '@/server/auth/session';
import { staffOrderTimeline } from '@/server/modules/board/service';
import { getCase } from './queue';

/*
 * The case page (contract §7.2): the case with the order's staff timeline, its payment rows and
 * the customer's feedback (A72.1). The board owns the timeline; a masked case gets neither.
 */

export async function getCasePage(actor: UserActor, input: unknown, now = new Date()) {
  const view = await getCase(actor, input, now);
  if (view.masked) return { ...view, timeline: [], feedback: null, payment: null };
  const order = await staffOrderTimeline(actor, view.orderId, now);
  return {
    ...view,
    timeline: order?.timeline ?? [],
    feedback: order?.feedback ?? null,
    payment: order?.payment ?? null,
  };
}
