import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PARTNER_NOTICE_TYPES } from '@/lib/realtime/events';
import { CATEGORY_ROWS, SWITCHABLE } from './categories';
import { isKindType, KIND_TYPES, KINDS, kindOf, partnerNoticeTypes } from './kinds';
import { UNSUBSCRIBE_LISTS } from './unsubscribe-lists';

/** Every .ts file under a folder, tests left out. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'generated' ? [] : sources(path);
    return name.endsWith('.ts') && !name.endsWith('.test.ts') ? [path] : [];
  });
}

/** What `order.${x}` can expand to at its call sites (the shipped step and email kinds). */
const TEMPLATE_EXPANSIONS: Record<string, string[]> = {
  'order.${step}': ['accepted', 'ready', 'picked-up', 'delivered'],
  'order.${effect.email}': [
    'receipt',
    'receipt-late',
    'cancelled',
    'refunded',
    'late-refund',
    'mismatch-refund',
  ],
};

describe('the type map (F17 §1.1)', () => {
  it('holds every type a module passes to notify() or notifyIn()', () => {
    const found = new Set<string>();
    for (const file of sources(join(process.cwd(), 'server'))) {
      const text = readFileSync(file, 'utf8');
      for (const match of text.matchAll(/type: '([a-z]+(?:[.-][a-z]+)+)'/g)) {
        const type = match[1] ?? '';
        if (/^(order|help|credit|partner|earnings|support|offers)\./.test(type)) found.add(type);
      }
      for (const match of text.matchAll(/type: `(order\.\$\{[a-z.]+\})`/g)) {
        const template = match[1] ?? '';
        const expansions = TEMPLATE_EXPANSIONS[template];
        expect(expansions, `unknown template ${template} in ${file}`).toBeDefined();
        for (const step of expansions ?? []) found.add(`order.${step}`);
      }
    }
    for (const type of PARTNER_NOTICE_TYPES) found.add(type);
    const missing = [...found].filter((type) => !isKindType(type));
    expect(missing).toEqual([]);
    expect(found.size).toBeGreaterThan(30);
  });

  it('gives every kind a category its audience has, and reads unknown types as plain notices', () => {
    for (const type of KIND_TYPES) {
      const kind = KINDS[type];
      const rows = CATEGORY_ROWS[kind.audience].map((row) => row.category);
      expect(rows, `kind ${type}`).toContain(kind.category);
    }
    expect(kindOf('promo.unknown')).toMatchObject({
      category: 'general',
      app: 'always',
      icon: 'general',
    });
  });

  it('keeps categories off prefixes: the rating reminder switches, the cancellation never does', () => {
    expect(kindOf('order.rate-reminder').app).toBe('switch');
    expect(kindOf('order.cancelled').app).toBe('always');
  });

  it('derives the partner notice types F6 acts on', () => {
    expect(partnerNoticeTypes().toSorted()).toEqual([...PARTNER_NOTICE_TYPES].toSorted());
  });

  it('gives every email that can be switched off a one-click list for the same row', () => {
    for (const type of KIND_TYPES) {
      const kind: {
        email: string;
        unsubscribe?: keyof typeof UNSUBSCRIBE_LISTS;
        audience: string;
        category: string;
      } = KINDS[type];
      if (kind.email !== 'switch') continue;
      expect(kind.unsubscribe, `kind ${type}`).toBeDefined();
      const list = UNSUBSCRIBE_LISTS[kind.unsubscribe ?? 'offers'];
      expect({ audience: list.audience, category: list.category }, `kind ${type}`).toEqual({
        audience: kind.audience,
        category: kind.category,
      });
      expect(SWITCHABLE, `kind ${type}`).toContainEqual({
        audience: kind.audience,
        category: kind.category,
        channel: 'email',
      });
    }
  });
});

describe('the unsubscribe lists (F17 §7.1)', () => {
  it('uses each byte once', () => {
    const bytes = Object.values(UNSUBSCRIBE_LISTS).map((list) => list.byte);
    expect(new Set(bytes).size).toBe(bytes.length);
  });
});
