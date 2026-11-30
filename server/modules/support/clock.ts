import 'server-only';
import { displayPhone } from '@/lib/phone';
import { openRangesFrom } from '@/server/modules/menu/hours';
import { openingHoursSchema } from '@/server/modules/menu/schema';
import { getStoreStatus } from '@/server/modules/menu/service';
import { addOpenMinutes, dueBudget, type DueSubject, supportTimings } from './rules';
import { clockWords } from './text';

/*
 * The store's clock for support (Q2.2): whether the kitchen is open, its openings for the due
 * walk, the phone the customer is told to call. Read outside any transaction.
 */

export interface StoreClock {
  now: Date;
  timeZone: string;
  isOpen: boolean;
  ranges: [number, number][];
  opensWords: string | null;
  closesWords: string | null;
  phone: string;
  phoneDisplay: string;
}

const hourWords = (at: Date, timeZone: string) => clockWords(at, timeZone).replace(':00 ', ' ');

export async function storeClock(now = new Date()): Promise<StoreClock> {
  const status = await getStoreStatus(now);
  const hours = openingHoursSchema.parse(
    Object.fromEntries(
      status.weeklyHours.flatMap((day) => (day.hours ? [[day.weekday, day.hours]] : [])),
    ),
  );
  return {
    now,
    timeZone: status.timeZone,
    isOpen: status.isOpen,
    ranges: openRangesFrom(hours, status.timeZone, now),
    opensWords: status.opensAt ? hourWords(new Date(status.opensAt.at), status.timeZone) : null,
    closesWords: status.closesAt ? hourWords(new Date(status.closesAt.at), status.timeZone) : null,
    phone: status.store.phone,
    phoneDisplay: displayPhone(status.store.phone).display,
  };
}

/**
 * A new clock for a case: its budget and when it falls due, in open minutes (Q2.1, Q2.2). An
 * urgent case (an accident, danger, an order that's late now) runs in wall time: a courier can
 * be out after closing with orders placed before it (F10 acceptance U2).
 */
export function newClock(subject: DueSubject, clock: StoreClock) {
  const budget = dueBudget(subject, supportTimings().dueScale);
  return {
    ...budget,
    dueAt: budget.urgent
      ? new Date(clock.now.getTime() + budget.minutes * 60_000)
      : addOpenMinutes(clock.now, budget.minutes, clock.ranges),
  };
}
