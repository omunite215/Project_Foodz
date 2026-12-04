/*
 * "This code never shows" checks. A four-digit code can turn up by chance inside a random id or
 * a timestamp, so those are blanked first and the digits must stand on their own.
 */

const ID = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi;
const TIME = /\d{4}-\d{2}-\d{2}T[\d:.]+Z/g;

/** A value as JSON, with every id and timestamp blanked. */
export function shownText(value: unknown) {
  return JSON.stringify(value).replace(ID, '<id>').replace(TIME, '<time>');
}

/** Matches the digits only where no other digit sits next to them. */
export function standalone(digits: string) {
  if (!/^\d+$/.test(digits)) throw new Error(`standalone() takes digits, got "${digits}"`);
  return new RegExp(`(?<!\\d)${digits}(?!\\d)`);
}
