import { displayPhone } from '@/lib/phone';

/* The signed-out covers' small rules (F11 design 7.1, 7.2), apart from the markup so they're tested. */

const KITCHEN_FALLBACK = '+16175550142';

/** The kitchen's number as the money line writes it, "(617) 555-0142", and its tel: target. */
export function kitchenCall(phone: string | null): { display: string; tel: string } {
  const digits = (phone ?? KITCHEN_FALLBACK).replace(/\D/g, '');
  const national = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  const tel = national.length === 10 ? `+1${national}` : `+${digits}`;
  return { display: displayPhone(tel).display, tel };
}

/** P75.1: the delivered body shows this long before the cover takes over. */
export const COVER_AFTER_DELIVERED_MS = 3_000;

/** What is left of those 3 s since the delivered body appeared (`deliveredAt`, epoch ms). */
export function coverDelayMs(deliveredAt: number | undefined, now: number): number {
  if (deliveredAt === undefined) return COVER_AFTER_DELIVERED_MS;
  return Math.max(0, COVER_AFTER_DELIVERED_MS - (now - deliveredAt));
}
