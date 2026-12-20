import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { deviceName, UNNAMED_DEVICE } from './device';
import {
  ANONYMOUS,
  DELETED,
  HIDDEN,
  type PersonFacts,
  type RowFacts,
  shapeEntry,
  shapeRow,
  SYSTEM,
} from './shape';

/*
 * F18 §5: the one shaping function, per reader. Rows never carry an email, a network address or
 * a device; the demo admin sees only demo and sample names; network details only for a real
 * admin, and only inside 90 days.
 */

const robin: PersonFacts = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Robin Hayes',
  role: 'admin',
  isDemo: false,
  isSample: false,
  deleted: false,
};
const sample: PersonFacts = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Mila Novak',
  role: 'customer',
  isDemo: false,
  isSample: true,
  deleted: false,
};
const gone: PersonFacts = { ...robin, id: '33333333-3333-4333-8333-333333333333', deleted: true };
const people = new Map([robin, sample, gone].map((p) => [p.id, p]));
const names = { orders: new Map([['o-1', 'S3022']]), cases: new Map<string, string>() };

const row = (patch: Partial<RowFacts> = {}): RowFacts => ({
  id: 48213n,
  actorId: robin.id,
  actorRole: 'admin',
  action: 'user.banned',
  targetType: 'user',
  targetId: sample.id,
  subjectId: sample.id,
  data: { reason: 'abuse', email: 'mila@example.com', ip: '203.0.113.7' },
  createdAt: new Date('2026-12-19T15:30:00.000Z'),
  ...patch,
});

const SECRET = /@example\.com|203\.0\.113\.7|Mozilla/;

describe('shapeRow', () => {
  it('names the person, their role then and what they did, for a real admin', () => {
    const shaped = shapeRow({ kind: 'admin' }, row(), people, names);
    expect(shaped.who).toEqual({
      words: 'Robin Hayes',
      role: 'Admin',
      href: `/admin/users/${robin.id}`,
    });
    expect(shaped.sentence).toMatch(/^Robin Hayes /);
    expect(shaped.about).toEqual({
      words: 'Mila Novak\u2019s account',
      href: `/admin/users/${sample.id}`,
    });
    expect(shaped.id).toBe('48213');
    expect(shaped.when).toBe('Sat, Dec 19, 10:30 am');
    expect(JSON.stringify(shaped)).not.toMatch(SECRET);
  });

  it('hides real people from the demo admin, and keeps sample accounts named', () => {
    const shaped = shapeRow({ kind: 'demo' }, row(), people, names);
    expect(shaped.who).toEqual({ words: HIDDEN, role: 'Admin', href: null });
    expect(shaped.sentence.startsWith(HIDDEN)).toBe(true);
    expect(shaped.about?.words).toBe('Mila Novak\u2019s account');
    expect(shaped.about?.href).toBeNull();
    expect(JSON.stringify(shaped)).not.toMatch(/Robin|@example|203\.0/);
  });

  it('words the signed-out, the platform and deleted accounts', () => {
    const admin = { kind: 'admin' } as const;
    expect(
      shapeRow(admin, row({ actorId: null, actorRole: 'anonymous' }), people, names).who.words,
    ).toBe(ANONYMOUS);
    expect(
      shapeRow(admin, row({ actorId: null, actorRole: 'system' }), people, names).who.words,
    ).toBe(SYSTEM);
    const deleted = shapeRow(admin, row({ actorId: gone.id }), people, names);
    expect(deleted.who).toMatchObject({ words: DELETED, href: null });
  });

  it('falls back to the plain sentence for an action the catalog lacks', () => {
    const shaped = shapeRow({ kind: 'admin' }, row({ action: 'legacy.gone' }), people, names);
    expect(shaped.sentence).toBe("An entry of a kind this page doesn't describe [legacy.gone].");
    expect(shaped.category).toBeNull();
  });

  it('links an order only for a real admin', () => {
    const order = row({ action: 'order.refunded', targetType: 'order', targetId: 'o-1' });
    expect(shapeRow({ kind: 'admin' }, order, people, names).about).toEqual({
      words: 'Order S3022',
      href: '/admin/orders/o-1',
    });
    expect(shapeRow({ kind: 'demo' }, order, people, names).about?.href).toBeNull();
  });
});

const entry = (patch: Partial<Parameters<typeof shapeEntry>[1]> = {}) => ({
  ...row(),
  ip: '198.51.100.4',
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
  networkKept: true,
  ...patch,
});

describe('shapeEntry', () => {
  it('gives a real admin the network details inside 90 days', () => {
    const shaped = shapeEntry({ kind: 'admin' }, entry(), people, names);
    expect(shaped.network).toMatchObject({ ip: '198.51.100.4', device: 'Firefox 133 on Linux' });
    expect(shaped.whenUtc).toBe('2026-12-19 15:30:00 UTC');
    expect(shaped.when).toMatch(/^Sat, Dec 19, 2026, 10:30:00 am EST$/);
  });

  it("answers 'expired' past 90 days and 'unknown' with no address", () => {
    expect(
      shapeEntry({ kind: 'admin' }, entry({ networkKept: false, ip: null }), people, names).network,
    ).toBe('expired');
    expect(shapeEntry({ kind: 'admin' }, entry({ ip: null }), people, names).network).toBe(
      'unknown',
    );
    expect(shapeEntry({ kind: 'admin' }, entry({ ip: 'unknown' }), people, names).network).toBe(
      'unknown',
    );
  });

  it('never gives the demo admin network details, emails or real names', () => {
    const shaped = shapeEntry({ kind: 'demo' }, entry(), people, names);
    expect(shaped.network).toBeNull();
    expect(JSON.stringify(shaped)).not.toMatch(/198\.51|Mozilla|@example|Robin/);
  });

  it("shows only the catalog's facts, never an email or address kept in the data", () => {
    const shaped = shapeEntry({ kind: 'admin' }, entry(), people, names);
    expect(JSON.stringify(shaped.facts)).not.toMatch(SECRET);
    const unknown = shapeEntry({ kind: 'admin' }, entry({ action: 'legacy.gone' }), people, names);
    expect(unknown.facts).toEqual({ raw: '{"reason":"abuse"}' });
  });
});

describe('the list query', () => {
  it('never selects ip or user_agent for a list or a count', () => {
    const source = readFileSync(path.resolve('server/modules/audit/repo.ts'), 'utf8');
    const columns = /export const LIST_COLUMNS = Prisma\.sql`([^`]*)`/.exec(source)?.[1] ?? '';
    expect(columns).toContain('a.action');
    expect(columns).not.toMatch(/\bip\b|user_agent/);
    for (const name of ['listEntries', 'countEntries', 'whereOf']) {
      const start = source.indexOf(`function ${name}`);
      const body = source.slice(start, source.indexOf('\n}\n', start));
      expect(start).toBeGreaterThan(0);
      expect(body).not.toMatch(/\bip\b|user_agent/);
    }
  });
});

describe('deviceName', () => {
  it.each([
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Chrome 131 on Windows',
    ],
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
      'Edge 131 on Windows',
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
      'Safari on iPhone',
    ],
    [
      'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
      'Samsung Internet on Android',
    ],
    [
      'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
      'Firefox 133 on Linux',
    ],
    ['curl/8.4.0', UNNAMED_DEVICE],
    [null, UNNAMED_DEVICE],
  ])('%s reads %s', (agent, words) => {
    expect(deviceName(agent)).toBe(words);
  });
});
