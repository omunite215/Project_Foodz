import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { KINDS, type KindRule } from '@/lib/notifications/kinds';
import { checkEmailHeaders, providerIdFrom } from '@/server/notifications/email';
import { maskAddress } from './deliver';
import { decideEmail, decideNotice, type DeliveryFacts } from './policy';
import { makeUnsubscribeToken, readUnsubscribeToken, TOKEN_LENGTH } from './unsubscribe-token';

const facts = (over: Partial<DeliveryFacts> = {}): DeliveryFacts => ({
  exists: true,
  role: 'customer',
  isDemo: false,
  deleted: false,
  banned: false,
  emailVerified: true,
  partnerStatus: null,
  settings: {},
  suppressed: false,
  ...over,
});

const warning: KindRule = KINDS['support.warning'];
const offers: KindRule = KINDS['offers.email'];
const reminder: KindRule = KINDS['order.rate-reminder'];
const staffCase: KindRule = KINDS['support.assigned'];
const partnerFacts = { role: 'partner', partnerStatus: 'APPROVED' };

describe('decideNotice (F17 §1.3)', () => {
  it('skips in order: deleted, banned, not staff, role, not a partner, switched off', () => {
    const all = facts({ deleted: true, banned: true, settings: { 'rating-reminders.app': false } });
    expect(decideNotice(reminder, all)).toEqual({ outcome: 'skip', reason: 'deleted' });
    expect(decideNotice(reminder, facts({ exists: false }))).toMatchObject({ reason: 'deleted' });
    expect(decideNotice(reminder, facts({ banned: true }))).toMatchObject({ reason: 'banned' });
    expect(decideNotice(staffCase, facts())).toMatchObject({ reason: 'not-staff' });
    expect(decideNotice(staffCase, facts({ role: 'content_editor' }))).toMatchObject({
      reason: 'role',
    });
    expect(decideNotice(warning, facts())).toMatchObject({ reason: 'not-partner' });
    expect(decideNotice(reminder, facts({ settings: { 'rating-reminders.app': false } }))).toEqual({
      outcome: 'skip',
      reason: 'switched-off',
    });
  });

  it('saves what is always shown, and switches that are on by default', () => {
    expect(decideNotice(reminder, facts())).toEqual({ outcome: 'save' });
    expect(decideNotice(staffCase, facts({ role: 'support' }))).toEqual({ outcome: 'save' });
    expect(decideNotice(warning, facts(partnerFacts))).toEqual({ outcome: 'save' });
  });
});

describe('decideEmail (F17 §1.3)', () => {
  it('skips the demo for every kind, and banned accounts unless the kind is for them', () => {
    expect(decideEmail(warning, facts({ ...partnerFacts, isDemo: true }))).toMatchObject({
      reason: 'demo',
    });
    expect(decideEmail(warning, facts({ ...partnerFacts, banned: true }))).toMatchObject({
      reason: 'banned',
    });
    expect(
      decideEmail({ ...warning, toBanned: true }, facts({ ...partnerFacts, banned: true })),
    ).toEqual({ outcome: 'send' });
  });

  it('rechecks the switch at send time, and keeps offers off by default', () => {
    expect(decideEmail(warning, facts(partnerFacts))).toEqual({ outcome: 'send' });
    expect(
      decideEmail(warning, facts({ ...partnerFacts, settings: { 'support.email': false } })),
    ).toMatchObject({ reason: 'switched-off' });
    expect(decideEmail(offers, facts())).toMatchObject({ reason: 'switched-off' });
  });

  it('needs a confirmed address for offers, and skips a bounced one unless asked for', () => {
    const on = { settings: { 'offers.email': true } };
    expect(decideEmail(offers, facts({ ...on, emailVerified: false }))).toMatchObject({
      reason: 'unconfirmed',
    });
    expect(decideEmail(offers, facts({ ...on, suppressed: true }))).toMatchObject({
      reason: 'suppressed',
    });
    expect(decideEmail({ ...offers, askedFor: true }, facts({ ...on, suppressed: true }))).toEqual({
      outcome: 'send',
    });
    expect(decideEmail(reminder, facts())).toMatchObject({ reason: 'not-sent' });
  });
});

describe('the unsubscribe token (F17 §7.1)', () => {
  const key = randomBytes(32);
  const userId = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

  it('is 46 characters that name one list and one account', () => {
    const token = makeUnsubscribeToken('warnings', userId, key);
    expect(token).toHaveLength(TOKEN_LENGTH);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(readUnsubscribeToken(token, [key])).toEqual({ ok: true, list: 'warnings', userId });
  });

  it('works under the previous key while rotating, and not under another', () => {
    const old = randomBytes(32);
    const token = makeUnsubscribeToken('offers', userId, old);
    expect(readUnsubscribeToken(token, [key, old])).toMatchObject({ ok: true, list: 'offers' });
    expect(readUnsubscribeToken(token, [key])).toEqual({ ok: false });
  });

  it('refuses forgeries: another account, another list, a changed MAC, a bad version or length', () => {
    const token = makeUnsubscribeToken('offers', userId, key);
    const bytes = Buffer.from(token, 'base64url');
    const flip = (index: number, value: number) => {
      const copy = Buffer.from(bytes);
      copy[index] = value;
      return copy.toString('base64url');
    };
    expect(readUnsubscribeToken(flip(0, 2), [key])).toEqual({ ok: false });
    expect(readUnsubscribeToken(flip(1, 0x02), [key])).toEqual({ ok: false });
    expect(readUnsubscribeToken(flip(1, 0x7f), [key])).toEqual({ ok: false });
    expect(readUnsubscribeToken(flip(5, (bytes[5] ?? 0) ^ 1), [key])).toEqual({ ok: false });
    expect(readUnsubscribeToken(flip(33, (bytes[33] ?? 0) ^ 1), [key])).toEqual({ ok: false });
    expect(readUnsubscribeToken(token.slice(0, 45), [key])).toEqual({ ok: false });
    expect(readUnsubscribeToken(`${token.slice(0, 45)}=`, [key])).toEqual({ ok: false });
    expect(readUnsubscribeToken('', [key])).toEqual({ ok: false });
    expect(readUnsubscribeToken(token, [])).toEqual({ ok: false });
  });
});

describe('email headers (F17 §6.1)', () => {
  const site = 'https://foodz.example';
  const link = `<${site}/api/unsubscribe/abc>`;

  it('allows one https unsubscribe address on the site and the one-click value', () => {
    expect(
      checkEmailHeaders(
        { 'List-Unsubscribe': link, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
        site,
      ),
    ).toEqual({ 'List-Unsubscribe': link, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });
  });

  it('refuses other headers, mailto, other hosts, two addresses and injected lines', () => {
    const bad: Record<string, string>[] = [
      { Bcc: 'x@evil.example' },
      { 'List-Unsubscribe': '<mailto:stop@foodz.example>' },
      { 'List-Unsubscribe': '<https://evil.example/api/unsubscribe/abc>' },
      { 'List-Unsubscribe': `${link}, <${site}/x>` },
      { 'List-Unsubscribe': `<${site}/a>\r\nBcc: x@evil.example` },
      { 'List-Unsubscribe': `<http://foodz.example/api/unsubscribe/abc>` },
      { 'List-Unsubscribe-Post': 'yes' },
    ];
    for (const headers of bad) {
      expect(() => checkEmailHeaders(headers, site), `headers ${JSON.stringify(headers)}`).toThrow(
        Error,
      );
    }
  });

  it("reads the provider's id from the SMTP answer", () => {
    expect(providerIdFrom('250 Ok 0100018f-abc-def')).toBe('0100018f-abc-def');
    expect(providerIdFrom('250 2.0.0 Ok: queued')).toBeNull();
    expect(providerIdFrom(undefined)).toBeNull();
  });
});

describe('the email log (F17 §2.3)', () => {
  it('holds no body, link, token or address column', () => {
    const dir = join(process.cwd(), 'prisma', 'migrations');
    const name = readdirSync(dir).find((entry) => entry.endsWith('_f17_notifications'));
    const sql = readFileSync(join(dir, name ?? '', 'migration.sql'), 'utf8');
    const table = /CREATE TABLE "email_log" \(([\s\S]*?)\n\);/.exec(sql)?.[1] ?? '';
    const columns = [...table.matchAll(/^\s+"([a-z_]+)" /gm)].map((match) => match[1]);
    expect(columns).toEqual([
      'id',
      'user_id',
      'kind',
      'category',
      'subject',
      'masked_to',
      'status',
      'not_sent_reason',
      'queued_at',
      'sent_at',
      'provider_message_id',
      'attempts',
      'ref_kind',
      'ref_id',
      'idempotency_key',
    ]);
  });

  it('masks the address to its first letter and domain', () => {
    expect(maskAddress('maya.lee@example.com')).toBe('m•••@example.com');
    expect(maskAddress('nope')).toBe('•••');
  });
});

describe('a setting never mutes an always email (security review L5.3)', () => {
  it.each(Object.entries(KINDS).filter(([, kind]) => kind.email === 'always'))(
    '%s still sends with its category switched off',
    (_name, kind) => {
      const role =
        kind.audience === 'staff'
          ? (kind.roles?.[0] ?? 'admin')
          : kind.audience === 'partner'
            ? 'partner'
            : 'customer';
      const settings = { [`${kind.category}.email`]: false, [`${kind.category}.app`]: false };
      expect(
        decideEmail(
          kind,
          facts({ role, partnerStatus: role === 'partner' ? 'APPROVED' : null, settings }),
        ),
      ).toEqual({ outcome: 'send' });
    },
  );
});
