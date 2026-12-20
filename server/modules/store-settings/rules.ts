import { deliveryFee } from '@/server/modules/cart/pricing';
import { WEEKDAYS, type OpeningHours } from '@/server/modules/menu/schema';
import { formatClock, formatPrice, WEEKDAY_NAMES } from '@/lib/format';
import type {
  ChangeLine,
  HoursValues,
  SectionChange,
  StoreValues,
  Tick,
  TickPrompt,
} from './schema';

/*
 * F18 §1.7, §1.8: the store settings' rules, with no server imports so they are unit tested
 * alone. The service checks every bound and tick with them; the definer function checks the
 * bounds and the code step again, and the column CHECKs a third time.
 */

/** 25 km: farther needs a developer (Foodz has one kitchen). */
export const MOVE_LIMIT_M = 25_000;
/** Over 1 km: only while closed with no order in progress, and with the `move` tick. */
export const MOVE_TICK_M = 1_000;

/** The fee at 3 km (30 tenths), as checkout charges it (§1.8). */
export const feeAt3Km = (values: StoreValues['delivery']) =>
  deliveryFee(30, {
    baseDeliveryFeeCents: values.baseDeliveryFeeCents,
    perKmFeeCents: values.perKmFeeCents,
    taxRateBps: 0,
    deliveryRadiusKm: values.deliveryRadiusKm,
  });

const feeAt = (values: StoreValues['delivery'], km: number) =>
  deliveryFee(Math.round(km * 10), {
    baseDeliveryFeeCents: values.baseDeliveryFeeCents,
    perKmFeeCents: values.perKmFeeCents,
    taxRateBps: 0,
    deliveryRadiusKm: values.deliveryRadiusKm,
  });

const rad = (degrees: number) => (degrees * Math.PI) / 180;

/** Great-circle distance in metres (the review's; the database checks with PostGIS). */
export function moveMeters(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number },
): number {
  const dLat = rad(to.lat - from.lat);
  const dLng = rad(to.lng - from.lng);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(from.lat)) * Math.cos(rad(to.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_008.8 * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Address, point, fees, area or tax: a code from the authenticator first (U10). */
export function isRisky(current: StoreValues, change: SectionChange): boolean {
  switch (change.section) {
    case 'kitchen':
      return (
        change.values.addressText !== current.kitchen.addressText ||
        change.values.point.lat !== current.kitchen.point.lat ||
        change.values.point.lng !== current.kitchen.point.lng
      );
    case 'delivery':
      return (
        change.values.deliveryRadiusKm !== current.delivery.deliveryRadiusKm ||
        change.values.baseDeliveryFeeCents !== current.delivery.baseDeliveryFeeCents ||
        change.values.perKmFeeCents !== current.delivery.perKmFeeCents
      );
    case 'tax':
      return change.values.taxRateBps !== current.tax.taxRateBps;
    default:
      return false;
  }
}

const percent = (bps: number) => `${(bps / 100).toFixed(2)}%`;
const km = (value: number) => `${Number.isInteger(value) ? value : value.toFixed(1)} km`;

/** The checks the change needs ticked in the review (SS4.2), with their numbers. */
export function ticksFor(current: StoreValues, change: SectionChange): TickPrompt[] {
  if (change.section === 'delivery') {
    const before = feeAt3Km(current.delivery);
    const after = feeAt3Km(change.values);
    const toZero = after === 0 && before > 0;
    if (toZero || Math.abs(after - before) * 2 > before) {
      const label = `I've checked: delivery at 3 km goes from ${formatPrice(before)} to ${formatPrice(after)}.`;
      return [
        {
          key: 'fee',
          label: toZero
            ? `${label} Couriers would be paid only the tip for new deliveries.`
            : label,
        },
      ];
    }
  }
  if (change.section === 'tax') {
    const before = current.tax.taxRateBps;
    const after = change.values.taxRateBps;
    if (Math.abs(after - before) > 100) {
      const food = 4797;
      const taxOf = (bps: number) => Math.round((food * bps) / 10_000);
      return [
        {
          key: 'tax',
          label: `I've checked: tax goes from ${percent(before)} to ${percent(after)}. On ${formatPrice(food)} of food, tax would be ${formatPrice(taxOf(after))} (now ${formatPrice(taxOf(before))}).`,
        },
      ];
    }
  }
  if (change.section === 'kitchen') {
    const meters = moveMeters(current.kitchen.point, change.values.point);
    if (meters > MOVE_TICK_M) {
      return [
        {
          key: 'move',
          label: `I've checked: the kitchen is moving to ${change.values.addressText}, ${(meters / 1000).toFixed(1)} km away.`,
        },
      ];
    }
  }
  return [];
}

/** The ticks a save is missing (`CONFIRM_REQUIRED`). */
export const missingTicks = (needed: TickPrompt[], given: readonly Tick[]): Tick[] =>
  needed.map((tick) => tick.key).filter((key) => !given.includes(key));

const minutesOf = (clock: string) => {
  const [hours = 0, minutes = 0] = clock.split(':').map(Number);
  return hours * 60 + minutes;
};

/**
 * A296-style checks on the weekly hours (§1.7): `open = close` only as all day (00:00-00:00);
 * a close at or before the open runs past midnight and must end by the next day's opening.
 * Answers field errors keyed by weekday.
 */
export function hoursErrors(values: HoursValues): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const days = values.weeklyHours;
  days.forEach((day, index) => {
    if (!day.hours) return;
    const open = minutesOf(day.hours.open);
    const close = minutesOf(day.hours.close);
    if (open === close && open !== 0) {
      errors[day.weekday] = [
        'Opening and closing are the same. For all day, use 12:00 am to 12:00 am.',
      ];
      return;
    }
    if (close <= open && !(open === 0 && close === 0)) {
      const next = days[(index + 1) % 7];
      if (next?.hours && minutesOf(next.hours.open) < close) {
        errors[day.weekday] = [
          `${WEEKDAY_NAMES[day.weekday]} runs past midnight, so it must close by ${formatClock(next.hours.open)}, when ${WEEKDAY_NAMES[next.weekday]} opens.`,
        ];
      }
    }
  });
  return errors;
}

export const toOpeningHours = (values: HoursValues): OpeningHours =>
  Object.fromEntries(values.weeklyHours.map((day) => [day.weekday, day.hours]));

export const fromOpeningHours = (hours: OpeningHours): HoursValues => ({
  weeklyHours: WEEKDAYS.map((weekday) => ({ weekday, hours: hours[weekday] ?? null })),
});

const dayWords = (hours: { open: string; close: string } | null) =>
  hours ? `${formatClock(hours.open)} – ${formatClock(hours.close)}` : 'Closed';

/** What the change moves, in words (A274.2): "Fee per km: $0.50 → $0.60". */
export function changeLines(current: StoreValues, change: SectionChange): ChangeLine[] {
  const lines: ChangeLine[] = [];
  const push = (label: string, from: string, to: string) => {
    if (from !== to) lines.push({ label, from, to });
  };
  switch (change.section) {
    case 'kitchen': {
      push('Kitchen name', current.kitchen.storeName, change.values.storeName);
      push('Address', current.kitchen.addressText, change.values.addressText);
      const meters = moveMeters(current.kitchen.point, change.values.point);
      if (meters > 0) {
        lines.push({
          label: 'Map point',
          from: `${current.kitchen.point.lat.toFixed(5)}, ${current.kitchen.point.lng.toFixed(5)}`,
          to: `${change.values.point.lat.toFixed(5)}, ${change.values.point.lng.toFixed(5)} (moved ${meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(1)} km`})`,
        });
      }
      break;
    }
    case 'delivery':
      push(
        'Delivery area',
        km(current.delivery.deliveryRadiusKm),
        km(change.values.deliveryRadiusKm),
      );
      push(
        'Base fee',
        formatPrice(current.delivery.baseDeliveryFeeCents),
        formatPrice(change.values.baseDeliveryFeeCents),
      );
      push(
        'Fee per km',
        formatPrice(current.delivery.perKmFeeCents),
        formatPrice(change.values.perKmFeeCents),
      );
      break;
    case 'tax':
      push('Tax', percent(current.tax.taxRateBps), percent(change.values.taxRateBps));
      break;
    case 'hours':
      change.values.weeklyHours.forEach((day, index) => {
        push(
          WEEKDAY_NAMES[day.weekday],
          dayWords(current.hours.weeklyHours[index]?.hours ?? null),
          dayWords(day.hours),
        );
      });
      break;
  }
  return lines;
}

/** The fees at 1 km, 3 km and the edge of the area, old → new (A277.2). */
export function feeExamples(current: StoreValues, change: SectionChange) {
  if (change.section !== 'delivery') return [];
  const edge = change.values.deliveryRadiusKm;
  return [1, 3, edge].map((distance, index) => ({
    label: index === 2 ? `At the edge (${km(distance)})` : `At ${km(distance)}`,
    from:
      distance > current.delivery.deliveryRadiusKm
        ? 'Outside the area'
        : formatPrice(feeAt(current.delivery, distance)),
    to: formatPrice(feeAt(change.values, distance)),
  }));
}

/** The effects the review always says, by section (A275–A279). */
export function effectsFor(change: SectionChange): string[] {
  const kept = 'Orders already placed keep the fee, tax and courier pay they were placed with.';
  switch (change.section) {
    case 'kitchen':
      return [
        'Distances, delivery fees and the delivery area are measured from the new point from the next order.',
        'Receipts, emails and the contact page show the new name and address from now on.',
        kept,
      ];
    case 'delivery':
      return ['New quotes and checkouts use the new area and fees at once.', kept];
    case 'tax':
      return ['New quotes and checkouts use the new rate at once.', kept];
    default:
      return ['The storefront, checkout and the board follow the new hours at once.', kept];
  }
}

/** The strip's sentence after a save. */
export function savedWords(change: SectionChange): string {
  switch (change.section) {
    case 'kitchen':
      return `Saved. The kitchen is ${change.values.storeName}, ${change.values.addressText}.`;
    case 'delivery':
      return `Saved. Delivery now costs ${formatPrice(change.values.baseDeliveryFeeCents)}, plus ${formatPrice(change.values.perKmFeeCents)} a km, up to ${km(change.values.deliveryRadiusKm)}.`;
    case 'tax':
      return `Saved. Tax is now ${percent(change.values.taxRateBps)}.`;
    default:
      return 'Saved. The new opening hours apply now.';
  }
}
