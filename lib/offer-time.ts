import { toStoreWall } from './store-time';

/*
 * An offer's end in a customer's words (F12 design 8.5, 8.7), always in the store's zone: "at
 * 9:00 pm" the same day, "at midnight" for a 12:00 am end, "at 1:30 am EST" in the hour that
 * happens twice, and "on Sunday, December 6 at 9:00 pm" when the page is read on another day.
 * Pure: the parts call these with the server's clock (lib/server-clock.ts).
 */

const format = (at: Date, zone: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-US', { timeZone: zone, ...options }).format(at);

/** "9:00 pm", with the zone in the repeated hour ("1:30 am EST"). */
function clock(at: Date, zone: string): string {
  const words = format(at, zone, { hour: 'numeric', minute: '2-digit', hour12: true })
    .replace(' AM', ' am')
    .replace(' PM', ' pm');
  const wall = toStoreWall(at, zone);
  return wall.fold ? `${words} ${wall.abbr}` : words;
}

/**
 * When an offer ended, after "ended": "at 9:00 pm", "at midnight", "on Sunday, December 6 at
 * 9:00 pm". A midnight end read on a later day names the day it ended on.
 */
export function endedWhenWords(endsAt: string, zone: string, nowMs: number): string {
  const at = new Date(endsAt);
  const wall = toStoreWall(at, zone);
  const today = toStoreWall(new Date(nowMs), zone).date === wall.date;
  const time = wall.time === '00:00' ? 'midnight' : clock(at, zone);
  if (today) return `at ${time}`;
  const day = format(at, zone, { weekday: 'long', month: 'long', day: 'numeric' });
  return `on ${day} at ${time}`;
}

/** The Home banner's line where "Copy code" was: "KBBQ5 ended at 9:00 pm, so it can't be used any more." */
export const codeEndedWords = (code: string, endsAt: string, zone: string, nowMs: number) =>
  `${code} ended ${endedWhenWords(endsAt, zone, nowMs)}, so it can't be used any more.`;

/** The bar's one line: "Thai Friday flash ended at 9:00 pm." */
export const barEndedWords = (title: string, endsAt: string, zone: string, nowMs: number) =>
  `${title} ended ${endedWhenWords(endsAt, zone, nowMs)}.`;

/** The dish page's code line: "KBBQ5 ended at 9:00 pm." */
export const dishOfferEndedWords = (code: string, endsAt: string, zone: string, nowMs: number) =>
  `${code} ended ${endedWhenWords(endsAt, zone, nowMs)}.`;

/** A cart offer row: "Ended at 9:00 pm". */
export const offerRowEndedWords = (endsAt: string, zone: string, nowMs: number) =>
  `Ended ${endedWhenWords(endsAt, zone, nowMs)}`;

/** Whether an offer with this end has ended at `nowMs` (an unreadable end never has). */
export function hasEnded(endsAt: string | null | undefined, nowMs: number): boolean {
  if (!endsAt) return false;
  const end = Date.parse(endsAt);
  return Number.isFinite(end) && nowMs >= end;
}
