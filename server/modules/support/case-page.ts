import 'server-only';
import type { UserActor } from '@/server/auth/session';
import type { StaffTimelineEntry } from '@/server/modules/board/schema';
import { staffOrderTimeline } from '@/server/modules/board/service';
import { getCase } from './queue';

/*
 * The case page (contract §7.2): the case with the order's staff timeline, its payment rows and
 * the customer's feedback (A72.1). The board owns the timeline; a masked case gets neither.
 */

export async function getCasePage(actor: UserActor, input: unknown, now = new Date()) {
  const view = await getCase(actor, input, now);
  if (view.masked)
    return { ...view, timeline: [], feedback: null, payment: null, handedOverBy: null };
  const order = await staffOrderTimeline(actor, view.orderId, now);
  const timeline = order?.timeline ?? [];
  return {
    ...view,
    timeline,
    feedback: order?.feedback ?? null,
    payment: order?.payment ?? null,
    handedOverBy: handedOverBy(timeline),
  };
}

/**
 * A72.1: who handed the order over when it wasn't the courier with the code: the staff member
 * who confirmed or marked it, or the kitchen's own driver or the customer collecting.
 */
function handedOverBy(timeline: readonly StaffTimelineEntry[]) {
  const entry = timeline.findLast((item) => item.type === 'delivered');
  if (!entry || entry.type !== 'delivered') return null;
  return {
    reason: entry.reason,
    staff: entry.by.kind === 'staff' ? { name: entry.by.name, role: entry.by.role } : null,
  };
}
