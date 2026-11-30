import { z } from 'zod';

/*
 * The text fields of campaigns and coupons (F12 §0, Z2.4): NFC, every control character (line
 * breaks included) becomes a space, invisible format characters are removed except the two
 * joiners some scripts need, runs of spaces collapse, the ends are trimmed, and blank means none.
 * Lengths are counted in code points. The text is stored as typed apart from that and always
 * shown escaped.
 */

const CONTROL = /\p{Cc}/gu;
const FORMAT = /\p{Cf}/gu;
const keepJoiners = (char: string) => (char === '‌' || char === '‍' ? char : '');

export function cleanText(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(CONTROL, ' ')
    .replace(FORMAT, keepJoiners)
    .replace(/ {2,}/g, ' ')
    .trim();
}

export const codePoints = (value: string) => Array.from(value).length;

/** What the browser sends is allowed this much over a cap before it is refused unread. */
const SLACK = 400;

/**
 * An optional line: cleaned, blank becomes null, at most `max` code points (`tooLong` names the
 * field: "Keep the subtitle to 160 characters.").
 */
export const cleanLine = (max: number, tooLong: string) =>
  z
    .string()
    .max(max * 4 + SLACK)
    .transform((raw) => cleanText(raw) || null)
    .refine((value) => value === null || codePoints(value) <= max, { message: tooLong });

/** A required line: as cleanLine, and blank is refused with `missing` ("Enter a title."). */
export const requiredLine = (max: number, tooLong: string, missing: string) =>
  z
    .string()
    .max(max * 4 + SLACK)
    .transform(cleanText)
    .refine((value) => value.length > 0, { message: missing })
    .refine((value) => codePoints(value) <= max, { message: tooLong });
