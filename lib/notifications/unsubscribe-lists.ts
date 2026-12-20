import type { CategoryKey, SettingAudience } from './categories';
import type { UnsubscribeList } from './kinds';

/*
 * F17 §7.1: the lists a one-click token can turn off, by the byte the token carries. The bytes
 * are fixed forever (links already sent carry them); a new list takes a new byte. Each list is
 * one switchable email row: turning it off is the same as switching that row off.
 */

export interface ListInfo {
  byte: number;
  audience: SettingAudience;
  category: CategoryKey;
  /** A test email's token: the page says so and nothing changes. */
  test?: boolean;
  button: string;
  done: string;
}

export const UNSUBSCRIBE_LISTS: Record<UnsubscribeList | 'offers-test', ListInfo> = {
  offers: {
    byte: 0x01,
    audience: 'customer',
    category: 'offers',
    button: 'Turn off offers emails',
    done: "Done. You won't get offers emails.",
  },
  statement: {
    byte: 0x02,
    audience: 'partner',
    category: 'weekly-statement',
    button: 'Turn off weekly statements',
    done: "Done. You won't get weekly statements.",
  },
  'offers-test': {
    byte: 0x03,
    audience: 'customer',
    category: 'offers',
    test: true,
    button: 'Turn off offers emails',
    done: "Done. You won't get offers emails.",
  },
  warnings: {
    byte: 0x04,
    audience: 'partner',
    category: 'support',
    button: 'Turn off warning emails',
    done: "Done. You won't get warning emails.",
  },
};

export type ListName = keyof typeof UNSUBSCRIBE_LISTS;

const LIST_NAMES: readonly ListName[] = ['offers', 'statement', 'offers-test', 'warnings'];

export function listByByte(byte: number): ListName | null {
  return LIST_NAMES.find((name) => UNSUBSCRIBE_LISTS[name].byte === byte) ?? null;
}
