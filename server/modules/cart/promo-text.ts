import { CUISINE_LABELS, formatPrice } from '@/lib/format';
import { toStoreWall } from '@/lib/store-time';
import type { Cuisine } from '@/server/db/enums';
import type { PromoReason } from './schema';

/*
 * The story's sentences for a code that gives nothing (S4 table). Each one names the code, says
 * why in plain words and what to do; the word "invalid" never appears. Dates are in the store's
 * time zone. No server imports, so the browser can use the same wording.
 */

export const PROMO_UNAVAILABLE =
  "We can't check promo codes right now. Your cart is fine. Try the code again in a minute.";

const joined = (cuisines: Cuisine[], word: 'and' | 'or') => {
  const names = cuisines.map((cuisine) => CUISINE_LABELS[cuisine]);
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} ${word} ${names.at(-1)}`;
};

const day = (iso: string, timeZone: string, weekday: boolean) =>
  new Intl.DateTimeFormat('en-US', {
    timeZone,
    ...(weekday && { weekday: 'long' }),
    month: 'long',
    day: 'numeric',
  }).format(new Date(iso));

const perCustomer = (count: number) => (count === 1 ? 'one' : String(count));

/** "9:00 pm", with the zone in the hour that happens twice ("1:30 am EST"). */
function clock(at: Date, timeZone: string) {
  const words = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  })
    .format(at)
    .replace(' AM', ' am')
    .replace(' PM', ' pm');
  const wall = toStoreWall(at, timeZone);
  return wall.fold ? `${words} ${wall.abbr}` : words;
}

const storeDay = (at: Date, timeZone: string) => toStoreWall(at, timeZone).date;
const atMidnight = (at: Date, timeZone: string) => toStoreWall(at, timeZone).time === '00:00';

/** "at 6:00 pm today" · "on Friday, December 11 at 5:30 pm" · "on Saturday, December 5". */
function startWords(iso: string, timeZone: string, now: Date) {
  const at = new Date(iso);
  if (atMidnight(at, timeZone)) return `on ${day(iso, timeZone, true)}`;
  if (storeDay(at, timeZone) === storeDay(now, timeZone)) return `at ${clock(at, timeZone)} today`;
  return `on ${day(iso, timeZone, true)} at ${clock(at, timeZone)}`;
}

/** "THAI20 ended at 9:00 pm today" · "SUMMER25 ended on November 1" · "KBBQ5's last day was …". */
function endWords(code: string, iso: string, timeZone: string, now: Date) {
  const at = new Date(iso);
  if (atMidnight(at, timeZone)) {
    return `${code}'s last day was ${day(new Date(at.getTime() - 60_000).toISOString(), timeZone, true)}`;
  }
  if (storeDay(at, timeZone) === storeDay(now, timeZone))
    return `${code} ended at ${clock(at, timeZone)} today`;
  return `${code} ended on ${day(iso, timeZone, false)}`;
}

/**
 * F12 (S3.7, S7.1, §13.2): a code that was applied and no longer is, with the quote's own total.
 * Null for the reasons that never take an applied code off.
 */
export function takenOffMessage(
  code: string,
  reason: PromoReason,
  totalCents: number,
  options: { timeZone: string; now: Date },
): string | null {
  const total = `Your total is now ${formatPrice(totalCents)}.`;
  switch (reason.code) {
    case 'ended': {
      const at = new Date(reason.endedAt);
      const { timeZone, now } = options;
      if (atMidnight(at, timeZone)) {
        return storeDay(at, timeZone) === storeDay(now, timeZone)
          ? `${code} ended at midnight, so it's no longer applied. ${total}`
          : `${code}'s last day was ${day(new Date(at.getTime() - 60_000).toISOString(), timeZone, true)}, so it's no longer applied. ${total}`;
      }
      return storeDay(at, timeZone) === storeDay(now, timeZone)
        ? `${code} ended at ${clock(at, timeZone)}, so it's no longer applied. ${total}`
        : `${code} ended on ${day(reason.endedAt, timeZone, true)} at ${clock(at, timeZone)}, so it's no longer applied. ${total}`;
    }
    case 'switchedOff':
      return `${code} isn't available any more, so we took it off. ${total}`;
    case 'usedUp':
      return `Sorry, ${code} has run out, so we took it off. ${total}`;
    default:
      return null;
  }
}

export interface PromoTextOptions {
  /** The store's IANA time zone. */
  timeZone: string;
  /**
   * F12 (§13.2): the server's clock. With it, a start or end today names its time ("at 9:00 pm
   * today"), another day its day and time, and a 12:00 am one only the day.
   */
  now?: Date;
  /** With reason rateLimited: the limiter's sentence, with the real wait. */
  rateLimitMessage?: string;
}

/** The sentence for a refusal, R9 or an unchecked code. */
export function promoMessage(code: string, reason: PromoReason, options: PromoTextOptions): string {
  switch (reason.code) {
    case 'notFound':
      return `We couldn't find the code ${code}. Check the spelling, or try another code.`;
    case 'notStarted':
      return options.now
        ? `${code} starts ${startWords(reason.startsAt, options.timeZone, options.now)}. You can use it from then.`
        : `${code} starts on ${day(reason.startsAt, options.timeZone, true)}. You can use it from then.`;
    case 'ended':
      return options.now
        ? `${endWords(code, reason.endedAt, options.timeZone, options.now)}, so it can't be used any more.`
        : `${code} ended on ${day(reason.endedAt, options.timeZone, false)}, so it can't be used any more.`;
    case 'switchedOff':
      return `${code} isn't available any more, so it can't be used.`;
    case 'notFirstOrder':
      return `${code} is for a first order, and you've ordered with us before. Try another code.`;
    case 'usedUp':
      return `Sorry, ${code} has run out.`;
    case 'signInRequired':
      return reason.why === 'firstOrder'
        ? `Sign in to use ${code}. It's for a first order, so we need to know it's you.`
        : `Sign in to use ${code}. It's ${perCustomer(reason.perCustomer)} per customer, so we need to know it's you.`;
    case 'alreadyUsed':
      return reason.perCustomer === 1
        ? `You've already used ${code}. It's one per customer.`
        : `You've already used ${code} ${reason.perCustomer} times. It's ${reason.perCustomer} per customer.`;
    case 'onHold':
      return `${code} is on hold for your unpaid order ${reason.orderNumber}. It frees up if you cancel that order, or if it isn't paid within 15 minutes.`;
    case 'notForTheseDishes':
      return `${code} is for ${joined(reason.cuisines, 'and')} dishes. Add a ${joined(reason.cuisines, 'or')} dish to use it.`;
    case 'minimumNotReached':
      return reason.cuisines.length === 0
        ? `${code} needs a subtotal of ${formatPrice(reason.minSubtotalCents)}. Add ${formatPrice(reason.shortfallCents)} more to use it.`
        : `${code} needs ${formatPrice(reason.minSubtotalCents)} of ${joined(reason.cuisines, 'and')} dishes. You have ${formatPrice(reason.eligibleCents)}, so add ${formatPrice(reason.shortfallCents)} more.`;
    case 'rateLimited':
      return (
        options.rateLimitMessage ?? 'Too many codes tried. You can try again in a few minutes.'
      );
    case 'unavailable':
    default:
      return PROMO_UNAVAILABLE;
  }
}

const shortDay = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric' }).format(at);

/**
 * F10 (S5.6): the refusal for one of the caller's own store credits. It never names the code.
 * Null for the reasons a credit shares with every code.
 */
export function creditPromoMessage(
  reason: PromoReason,
  credit: { cents: number; usedOnOrder: string | null },
  timeZone: string,
): string | null {
  switch (reason.code) {
    case 'ended':
      // A credit ends at the start of the day after its last day.
      return `Your ${formatPrice(credit.cents)} store credit expired on ${shortDay(new Date(Date.parse(reason.endedAt) - 1), timeZone)}, so it can't be used.`;
    case 'usedUp':
    case 'alreadyUsed':
      return credit.usedOnOrder
        ? `You've already used this store credit on order ${credit.usedOnOrder}.`
        : "You've already used this store credit.";
    case 'onHold':
      return `Your ${formatPrice(credit.cents)} store credit is on hold for your unpaid order ${reason.orderNumber}. It frees up if that order isn't paid within 15 minutes.`;
    default:
      return null;
  }
}
