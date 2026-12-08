import { displayPhone } from '@/lib/phone';

/*
 * F11 4.1.1, 4.1.2: the board's words for orders a ban touches (support and admin only).
 */

const firstOf = (name: string) => name.trim().split(/\s+/)[0] ?? name;

/** "Grace O." from "Grace Okafor". */
export function shortCourierName(name: string): string {
  const [first = name, last] = name.trim().split(/\s+/);
  return last ? `${first} ${last[0]}.` : first;
}

/** "Courier signed out · call Grace" / "Confirm hand-over by phone". */
export const banChipText = (
  flag: { kind: 'courier-signed-out'; courierName: string } | { kind: 'hand-over-by-phone' },
) =>
  flag.kind === 'courier-signed-out'
    ? `Courier signed out · call ${firstOf(flag.courierName)}`
    : 'Confirm hand-over by phone';

/** "Order 1073: Grace O. was signed out and can't finish the delivery. Call Grace on (617) 555-0163." */
export function signedOutBannerText(number: string, courierName: string, phone: string | null) {
  const first = firstOf(courierName);
  const call = phone ? `Call ${first} on ${displayPhone(phone).display}.` : `Call ${first}.`;
  return `Order ${number}: ${shortCourierName(courierName)} was signed out and can't finish the delivery. ${call}`;
}
