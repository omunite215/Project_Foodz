import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import type { UserActor } from '@/server/auth/session';
import { db } from '@/server/db/client';
import { runAs, runAsSystem } from '@/server/db/context';
import { PrismaClient } from '@/server/db/generated/client';
import { EmailRefused } from '@/server/notifications/email';

// Realtime, the job queue and SMTP are outside the database; their calls are recorded instead.
const mocks = vi.hoisted(() => ({
  publish: vi.fn<(channel: string, event: string, data: unknown) => Promise<void>>(),
  send: vi.fn<(event: unknown) => Promise<unknown>>(),
  sendEmail:
    vi.fn<(email: Record<string, unknown>) => Promise<{ providerMessageId: string | null }>>(),
}));
vi.mock('@/server/realtime/pusher', () => ({ publish: mocks.publish }));
vi.mock('@/server/jobs/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/jobs/client')>()),
  inngest: { send: mocks.send },
}));
vi.mock('@/server/notifications/email', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/notifications/email')>()),
  sendEmail: mocks.sendEmail,
}));

const service = await import('@/server/modules/notifications/service');
const { unsubscribe, unsubscribeState } =
  await import('@/server/modules/notifications/unsubscribe');
const { makeUnsubscribeToken } = await import('@/server/modules/notifications/unsubscribe-token');
const { emailAddressHash } = await import('@/server/security/keyed-hash');
const { enforceRateLimit } = await import('@/server/security/rate-limit');
const route = await import('@/app/api/unsubscribe/[token]/route');

const actor = (
  userId: string,
  role: UserActor['role'] = 'customer',
  isDemo = false,
): UserActor => ({
  kind: 'user',
  userId,
  role,
  isDemo,
});

const ids = {
  alice: uuid(),
  bob: uuid(),
  banned: uuid(),
  deleted: uuid(),
  demo: uuid(),
  unconfirmed: uuid(),
  pager: uuid(),
  support: uuid(),
  editor: uuid(),
  partner: uuid(),
  applicant: uuid(),
  bounced: uuid(),
};
const email = (name: string, id: string) => `${name}-${id}@test.dev`;

let migrator: PrismaClient;

beforeAll(async () => {
  process.env.NEXT_PUBLIC_SITE_URL = 'https://foodz.example';
  process.env.EMAIL_FROM = 'Foodz <hello@foodz.example>';
  // The table owner: the demo flag is the seed's alone (users_guard_seed_flags).
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  await migrator.user.createMany({
    data: [
      { id: ids.alice, name: 'Alice', email: email('alice', ids.alice), emailVerified: true },
      { id: ids.bob, name: 'Bob', email: email('bob', ids.bob), emailVerified: true },
      { id: ids.banned, name: 'Banned', email: email('banned', ids.banned), banned: true },
      { id: ids.deleted, name: 'Gone', email: email('gone', ids.deleted), deletedAt: new Date() },
      { id: ids.demo, name: 'Demo', email: email('demo', ids.demo), isDemo: true },
      { id: ids.unconfirmed, name: 'Una', email: email('una', ids.unconfirmed) },
      { id: ids.pager, name: 'Pager', email: email('pager', ids.pager), emailVerified: true },
      { id: ids.support, name: 'Sam', email: email('sam', ids.support), role: 'support' },
      { id: ids.editor, name: 'Eve', email: email('eve', ids.editor), role: 'content_editor' },
      { id: ids.partner, name: 'Luis', email: email('luis', ids.partner), role: 'partner' },
      { id: ids.applicant, name: 'Ana', email: email('ana', ids.applicant) },
      { id: ids.bounced, name: 'Bo', email: email('bo', ids.bounced), role: 'partner' },
    ],
  });
  await migrator.deliveryPartner.createMany({
    data: [
      { userId: ids.partner, status: 'APPROVED', vehicleType: 'BICYCLE' },
      { userId: ids.applicant, status: 'APPLIED', vehicleType: 'BICYCLE' },
      { userId: ids.bounced, status: 'APPROVED', vehicleType: 'BICYCLE' },
    ],
  });
  await migrator.emailSuppression.create({
    data: {
      addressHash: new Uint8Array(emailAddressHash(email('bo', ids.bounced))),
      reason: 'hard-bounce',
    },
  });
});

afterAll(async () => {
  await migrator.$disconnect();
});

beforeEach(() => {
  mocks.publish.mockReset().mockResolvedValue();
  mocks.send.mockReset().mockResolvedValue({ ids: ['evt'] });
  mocks.sendEmail.mockReset().mockResolvedValue({ providerMessageId: 'mailpit-1' });
});

const warn = (userId: string) =>
  service.notify({
    userId,
    type: 'support.warning',
    title: 'A warning about your deliveries',
    body: 'Please keep the bag closed.',
    link: '/partner/profile/notices',
    email: true,
  });

const network = () => `198.51.100.${Math.floor(Math.random() * 200) + 1}`;

const call = (method: string, token: string, init: { body?: string; type?: string } = {}) =>
  route.POST(
    new Request(`https://foodz.example/api/unsubscribe/${token}`, {
      method,
      headers: {
        'x-forwarded-for': network(),
        ...(init.type && { 'content-type': init.type }),
      },
      body: init.body,
    }),
    { params: Promise.resolve({ token }) },
  );

const make = (createdAt: Date, title: string) => ({
  id: uuid(),
  userId: ids.bob,
  type: 'help.answered',
  audience: 'customer',
  category: 'help',
  title,
  body: 'B',
  createdAt,
});

const store = (userId: string) => service.listNotifications(actor(userId), { surface: 'store' });

describe('notify and the one check (F17 §1.3)', () => {
  it('saves the notice for the recipient only, in her inbox, and pushes it live', async () => {
    const { id } = await service.notify({
      userId: ids.alice,
      type: 'order.ready',
      title: 'Your order is ready',
      body: 'Riley is picking it up now.',
      link: '/orders/1',
    });
    const mine = await store(ids.alice);
    expect(mine.rows).toEqual([
      expect.objectContaining({ id, title: 'Your order is ready', read: false, icon: 'order' }),
    ]);
    expect(mine.unread).toBe(1);
    expect((await store(ids.bob)).rows).toEqual([]);
    expect(mocks.publish).toHaveBeenCalledWith(
      `private-user-${ids.alice}`,
      'notification.created',
      expect.objectContaining({ id, type: 'order.ready', audience: 'customer', kind: 'general' }),
    );
    const row = await runAsSystem('read', (ctx) =>
      db(ctx).notification.findUniqueOrThrow({ where: { id: id ?? '' } }),
    );
    expect(row).toMatchObject({ audience: 'customer', category: 'orders', alsoEmailed: false });
  });

  it('refuses types outside the map, and email for kinds whose email can’t be turned off', async () => {
    await expect(
      service.notify({ userId: ids.alice, type: 'promo', title: 'Hi', body: 'There' }),
    ).rejects.toThrow(/Not a notification type/);
    await expect(
      service.notify({
        userId: ids.alice,
        type: 'order.cancelled',
        title: 'A',
        body: 'B',
        email: true,
      }),
    ).rejects.toThrow(/can't be turned off/);
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it('skips suspended and deleted accounts, staff kinds for others, and switched-off notices', async () => {
    const base = { title: 'Hello', body: 'There' };
    expect(await service.notify({ ...base, userId: ids.banned, type: 'order.ready' })).toEqual({
      id: null,
    });
    expect(await service.notify({ ...base, userId: ids.deleted, type: 'order.ready' })).toEqual({
      id: null,
    });
    expect(await service.notify({ ...base, userId: ids.bob, type: 'support.assigned' })).toEqual({
      id: null,
    });
    expect(await service.notify({ ...base, userId: ids.editor, type: 'support.assigned' })).toEqual(
      { id: null },
    );
    expect(await service.notify({ ...base, userId: ids.bob, type: 'support.warning' })).toEqual({
      id: null,
    });
    await service.setNotificationSetting(actor(ids.bob), {
      surface: 'store',
      category: 'rating-reminders',
      channel: 'app',
      on: false,
    });
    expect(await service.notify({ ...base, userId: ids.bob, type: 'order.rate-reminder' })).toEqual(
      { id: null },
    );
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(
      (await service.notify({ ...base, userId: ids.support, type: 'support.assigned' })).id,
    ).not.toBeNull();
  });

  it('saves a notice with a dedupe key once', async () => {
    const input = {
      userId: ids.bob,
      type: 'help.answered',
      title: 'A',
      body: 'B',
      dedupeKey: 'help:once1',
    };
    expect((await service.notify(input)).id).not.toBeNull();
    expect(await service.notify(input)).toEqual({ id: null });
    expect(mocks.publish).toHaveBeenCalledTimes(1);
  });
});

describe('row-level security on notices (C1188-1197)', () => {
  it('lets SUPPORT insert a notice for a customer but never read one, and editors neither', async () => {
    const { id } = await service.notify({
      userId: ids.alice,
      type: 'help.answered',
      title: 'A',
      body: 'B',
    });
    const seen = await runAs(actor(ids.support, 'support'), (ctx) =>
      db(ctx).notification.findMany({ where: { id: id ?? '' } }),
    );
    expect(seen).toEqual([]);
    const saved = await runAs(actor(ids.support, 'support'), (ctx) =>
      service.notifyIn(ctx, {
        userId: ids.alice,
        type: 'help.more-info',
        title: 'Q',
        body: 'More?',
      }),
    );
    expect(saved.skipped).toBe(false);
    await expect(
      runAs(actor(ids.editor, 'content_editor'), (ctx) =>
        db(ctx).notification.createMany({
          data: [
            {
              userId: ids.alice,
              type: 'help.answered',
              audience: 'customer',
              category: 'help',
              title: 'x',
              body: 'y',
            },
          ],
        }),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("never lets a customer read or rewrite another's notice, or change a title", async () => {
    const { id } = await service.notify({
      userId: ids.alice,
      type: 'help.answered',
      title: 'Mine',
      body: 'B',
    });
    const bobSees = await runAs(actor(ids.bob), (ctx) =>
      db(ctx).notification.findMany({ where: { id: id ?? '' } }),
    );
    expect(bobSees).toEqual([]);
    await expect(
      runAs(actor(ids.alice), (ctx) =>
        db(ctx).notification.updateMany({ where: { id: id ?? '' }, data: { title: 'Changed' } }),
      ),
    ).rejects.toThrow(/permission denied/);
  });
});

describe('the inbox (F17 §5 table)', () => {
  it('pages newest first, and notices added between pages never shift a page', async () => {
    for (let index = 0; index < 25; index += 1) {
      await service.notify({
        userId: ids.pager,
        type: 'help.answered',
        title: `N${index}`,
        body: 'B',
      });
    }
    const first = await store(ids.pager);
    expect(first.rows).toHaveLength(20);
    expect(first.rows[0]?.title).toBe('N24');
    expect(first.next).not.toBeNull();
    await service.notify({ userId: ids.pager, type: 'help.answered', title: 'Late', body: 'B' });
    const second = await service.listNotifications(actor(ids.pager), {
      surface: 'store',
      before: first.next ?? undefined,
    });
    expect(second.rows.map((row) => row.title)).toEqual(['N4', 'N3', 'N2', 'N1', 'N0']);
    expect(second.next).toBeNull();
    await expect(
      service.listNotifications(actor(ids.pager), { surface: 'store', limit: 21 }),
    ).rejects.toThrow(/Too big|too_big|less than or equal/);
  });

  it('marks only the caller’s own notices read; foreign ids mark nothing', async () => {
    const mine = await service.notify({
      userId: ids.alice,
      type: 'help.decided',
      title: 'A',
      body: 'A',
    });
    const bobs = await service.notify({
      userId: ids.bob,
      type: 'help.decided',
      title: 'B',
      body: 'B',
    });
    expect(
      await service.markNotificationsRead(actor(ids.alice), {
        surface: 'store',
        ids: [bobs.id ?? ''],
      }),
    ).toEqual({ marked: 0 });
    expect(
      await service.markNotificationsRead(actor(ids.alice), {
        surface: 'store',
        ids: [mine.id ?? '', bobs.id ?? ''],
      }),
    ).toEqual({ marked: 1 });
    expect(mocks.publish).toHaveBeenCalledWith(`private-user-${ids.alice}`, 'notification.read', {
      surface: 'store',
      ids: [mine.id, bobs.id],
    });
    const bobsView = await store(ids.bob);
    expect(bobsView.rows.find((row) => row.id === bobs.id)?.read).toBe(false);
  });

  it('marks all up to the moment asked, leaving later ones unread', async () => {
    await service.notify({ userId: ids.bob, type: 'help.reminder', title: 'Before', body: 'B' });
    const upTo = new Date().toISOString();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const later = await service.notify({
      userId: ids.bob,
      type: 'help.reminder',
      title: 'After',
      body: 'B',
    });
    await service.markAllNotificationsRead(actor(ids.bob), { surface: 'store', upTo });
    const view = await store(ids.bob);
    expect(view.unread).toBe(1);
    expect(view.rows.find((row) => !row.read)?.id).toBe(later.id);
    // A future upTo is clamped to now.
    await service.markAllNotificationsRead(actor(ids.bob), {
      surface: 'store',
      upTo: '2099-01-01T00:00:00Z',
    });
    expect((await store(ids.bob)).unread).toBe(0);
  });

  it('opens each inbox only to its own people', async () => {
    await expect(
      service.listNotifications(actor(ids.alice), { surface: 'staff' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      service.listNotifications(actor(ids.support, 'support'), { surface: 'store' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      service.listNotifications(actor(ids.applicant), { surface: 'partner' }),
    ).rejects.toMatchObject({ code: 'NOT_APPROVED' });
    await expect(service.unreadCount(actor(ids.support, 'kitchen'), 'staff')).rejects.toMatchObject(
      {
        code: 'FORBIDDEN',
      },
    );
    expect(await service.bellCount(actor(ids.alice), 'staff')).toBeNull();
    const staff = await service.listNotifications(actor(ids.support, 'support'), {
      surface: 'staff',
    });
    expect(staff.rows.every((row) => row.type.startsWith('support.'))).toBe(true);
  });
});

describe('settings (F17 §5.1, §5.2)', () => {
  it('merges defaults and stored rows, and reads locked rows as words', async () => {
    const view = await service.notificationSettings(actor(ids.alice), { surface: 'store' });
    const offers = view.rows.find((row) => row.category === 'offers');
    const orders = view.rows.find((row) => row.category === 'orders');
    expect(offers?.email).toMatchObject({ kind: 'switch', on: false });
    expect(orders?.app).toMatchObject({ kind: 'words', words: 'Always' });
    expect(view).toMatchObject({ emailConfirmed: true, demo: false });
  });

  it('refuses locked rows, offers to an unconfirmed address, and the demo', async () => {
    await expect(
      service.setNotificationSetting(actor(ids.alice), {
        surface: 'store',
        category: 'orders',
        channel: 'email',
        on: false,
      }),
    ).rejects.toMatchObject({ code: 'SETTING_LOCKED', status: 422 });
    await expect(
      service.setNotificationSetting(actor(ids.unconfirmed), {
        surface: 'store',
        category: 'offers',
        channel: 'email',
        on: true,
      }),
    ).rejects.toMatchObject({ code: 'EMAIL_NOT_CONFIRMED', status: 409 });
    await expect(
      service.setNotificationSetting(actor(ids.demo, 'customer', true), {
        surface: 'store',
        category: 'rating-reminders',
        channel: 'app',
        on: false,
      }),
    ).rejects.toMatchObject({
      code: 'DEMO_READ_ONLY',
      message: "Demo accounts can't change notification settings.",
    });
    // The database refuses the demo too, not only the service.
    await expect(
      runAs(actor(ids.demo, 'customer', true), (ctx) =>
        db(ctx).notificationSetting.create({
          data: {
            userId: ids.demo,
            audience: 'customer',
            category: 'offers',
            channel: 'email',
            on: true,
            how: 'settings',
          },
        }),
      ),
    ).rejects.toThrow(/row-level security/);
    // Another account's settings can't be written either.
    await expect(
      runAs(actor(ids.bob), (ctx) =>
        db(ctx).notificationSetting.create({
          data: {
            userId: ids.alice,
            audience: 'customer',
            category: 'offers',
            channel: 'email',
            on: true,
            how: 'settings',
          },
        }),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('saves the no-script form, ignoring locked and unknown rows', async () => {
    const result = await service.saveNotificationSettings(actor(ids.alice), {
      surface: 'store',
      rows: [
        { category: 'offers', channel: 'email', on: true },
        { category: 'rating-reminders', channel: 'app', on: true },
        { category: 'orders', channel: 'email', on: false },
      ],
    });
    expect(result).toEqual({ changed: 1 });
    const view = await service.notificationSettings(actor(ids.alice), { surface: 'store' });
    expect(view.rows.find((row) => row.category === 'offers')?.email.on).toBe(true);
  });
});

describe('the notification email (F17 §6.2)', () => {
  it('sends once, with its log id as the Message-ID and a one-click unsubscribe', async () => {
    const { id } = await warn(ids.partner);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(await service.sendNotificationEmail(id ?? '')).toBe('sent');
    expect(await service.sendNotificationEmail(id ?? '')).toBe('skipped');
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    const sent = mocks.sendEmail.mock.calls[0]?.[0] ?? {};
    const log = await runAsSystem('read', (ctx) =>
      db(ctx).emailLog.findUniqueOrThrow({ where: { idempotencyKey: `notification:${id}` } }),
    );
    expect(log).toMatchObject({
      status: 'SENT',
      kind: 'support.warning',
      providerMessageId: 'mailpit-1',
    });
    expect(log.maskedTo).toBe('l•••@test.dev');
    expect(sent.messageId).toBe(`<${log.id}@foodz.example>`);
    expect(sent.headers).toEqual({
      'List-Unsubscribe': expect.stringMatching(
        /^<https:\/\/foodz\.example\/api\/unsubscribe\/[A-Za-z0-9_-]{46}>$/,
      ),
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    });
    expect(String(sent.text)).toContain(
      'Manage your notifications: https://foodz.example/partner/notifications/settings',
    );
    const notice = await runAsSystem('read', (ctx) =>
      db(ctx).notification.findUniqueOrThrow({ where: { id: id ?? '' } }),
    );
    expect(notice.alsoEmailed).toBe(true);
  });

  it('gives up after three refusals, and skips a bounced address', async () => {
    mocks.sendEmail.mockRejectedValue(new EmailRefused(550));
    const { id } = await warn(ids.partner);
    await expect(service.sendNotificationEmail(id ?? '')).rejects.toThrow(EmailRefused);
    await expect(service.sendNotificationEmail(id ?? '')).rejects.toThrow(EmailRefused);
    expect(await service.sendNotificationEmail(id ?? '')).toBe('skipped');
    const log = await runAsSystem('read', (ctx) =>
      db(ctx).emailLog.findUniqueOrThrow({ where: { idempotencyKey: `notification:${id}` } }),
    );
    expect(log).toMatchObject({ status: 'NOT_SENT', notSentReason: 'refused', attempts: 2 });

    mocks.sendEmail.mockReset().mockResolvedValue({ providerMessageId: null });
    const bounced = await warn(ids.bounced);
    expect(await service.sendNotificationEmail(bounced.id ?? '')).toBe('skipped');
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    const skipped = await runAsSystem('read', (ctx) =>
      db(ctx).emailLog.findUniqueOrThrow({
        where: { idempotencyKey: `notification:${bounced.id}` },
      }),
    );
    expect(skipped).toMatchObject({ status: 'NOT_SENT', notSentReason: 'suppressed' });
  });

  it('stops waiting emails when their switch goes off, and sends none after', async () => {
    const { id } = await warn(ids.partner);
    await runAsSystem('queue', (ctx) =>
      db(ctx).emailLog.create({
        data: {
          id: uuid(),
          userId: ids.partner,
          kind: 'support.warning',
          category: 'support',
          subject: 'Waiting',
          maskedTo: 'l•••@test.dev',
          idempotencyKey: `waiting:${uuid()}`,
        },
      }),
    );
    await service.setNotificationSetting(actor(ids.partner, 'partner'), {
      surface: 'partner',
      category: 'support',
      channel: 'email',
      on: false,
    });
    const waiting = await runAsSystem('read', (ctx) =>
      db(ctx).emailLog.count({ where: { userId: ids.partner, status: 'QUEUED' } }),
    );
    expect(waiting).toBe(0);
    expect(await service.sendNotificationEmail(id ?? '')).toBe('skipped');
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    await service.setNotificationSetting(actor(ids.partner, 'partner'), {
      surface: 'partner',
      category: 'support',
      channel: 'email',
      on: true,
    });
  });
});

describe('unsubscribe (F17 §7)', () => {
  it('reads the page without writing, then turns the list off once', async () => {
    const token = makeUnsubscribeToken('warnings', ids.partner);
    const net = network();
    expect(await unsubscribeState(token, net)).toMatchObject({
      state: 'ready',
      maskedTo: 'l•••@test.dev',
      button: 'Turn off warning emails',
    });
    expect(await unsubscribe(token, net, 'unsubscribe')).toEqual({
      state: 'done',
      words: "Done. You won't get warning emails.",
    });
    expect(await unsubscribe(token, net, 'unsubscribe')).toMatchObject({ state: 'done' });
    expect(await unsubscribeState(token, net)).toMatchObject({ state: 'done' });
    const row = await runAsSystem('read', (ctx) =>
      db(ctx).notificationSetting.findUniqueOrThrow({
        where: {
          userId_audience_category_channel: {
            userId: ids.partner,
            audience: 'partner',
            category: 'support',
            channel: 'email',
          },
        },
      }),
    );
    expect(row).toMatchObject({ on: false, how: 'unsubscribe' });
  });

  it('changes nothing for a test token, a deleted or demo account', async () => {
    const net = network();
    expect(
      await unsubscribe(makeUnsubscribeToken('offers-test', ids.alice), net, 'unsubscribe'),
    ).toEqual({
      state: 'test',
    });
    expect(
      await unsubscribe(makeUnsubscribeToken('offers', ids.deleted), net, 'unsubscribe'),
    ).toMatchObject({
      state: 'done',
    });
    await unsubscribe(makeUnsubscribeToken('offers', ids.demo), net, 'unsubscribe');
    const rows = await runAsSystem('read', (ctx) =>
      db(ctx).notificationSetting.count({ where: { userId: { in: [ids.deleted, ids.demo] } } }),
    );
    expect(rows).toBe(0);
  });

  it('limits a network after 20 bad tokens, while valid tokens still work', async () => {
    const net = network();
    for (let index = 0; index < 20; index += 1) {
      expect(await unsubscribeState(`bad${index}`, net)).toEqual({ state: 'bad' });
    }
    await expect(unsubscribeState('bad-21', net)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    const valid = makeUnsubscribeToken('offers', ids.bob);
    expect(await unsubscribeState(valid, net)).toMatchObject({ state: 'done' });
  });

  describe('the one-click route', () => {
    it('turns the list off for a one-click POST and answers 200 every time', async () => {
      const token = makeUnsubscribeToken('warnings', ids.bounced);
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const response = await call('POST', token, {
          body: 'List-Unsubscribe=One-Click',
          type: 'application/x-www-form-urlencoded',
        });
        expect(response.status).toBe(200);
        expect(await response.text()).toBe('Done.');
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(response.headers.get('x-robots-tag')).toBe('noindex');
        expect(response.headers.get('referrer-policy')).toBe('no-referrer');
      }
      const row = await runAsSystem('read', (ctx) =>
        db(ctx).notificationSetting.findFirstOrThrow({ where: { userId: ids.bounced } }),
      );
      expect(row).toMatchObject({ on: false, how: 'one-click', category: 'support' });
    });

    it('redirects a GET to the page, refuses other methods, big bodies, and bad requests', async () => {
      const token = makeUnsubscribeToken('offers', ids.bob);
      const get = await call('GET', token);
      expect(get.status).toBe(303);
      expect(get.headers.get('location')).toBe(`/unsubscribe/${token}`);
      expect((await call('PUT', token, { body: 'x' })).status).toBe(405);
      expect(
        (
          await call('POST', token, {
            body: 'x'.repeat(2048),
            type: 'application/x-www-form-urlencoded',
          })
        ).status,
      ).toBe(413);
      expect(
        (await call('POST', token, { body: 'List-Unsubscribe=One-Click', type: 'text/plain' }))
          .status,
      ).toBe(400);
      expect(
        (
          await call('POST', token, {
            body: 'nothing=here',
            type: 'application/x-www-form-urlencoded',
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await call('POST', 'not-a-token', {
            body: 'List-Unsubscribe=One-Click',
            type: 'application/x-www-form-urlencoded',
          })
        ).status,
      ).toBe(400);
    });
  });
});

describe('the 90-day purge (F17 §5 jobs)', () => {
  it('deletes notices and log rows older than 90 days only', async () => {
    const old = new Date(Date.now() - 91 * 86_400_000);
    const recent = new Date(Date.now() - 89 * 86_400_000);
    await runAsSystem('seed', (ctx) =>
      db(ctx).notification.createMany({ data: [make(old, 'Old'), make(recent, 'Recent')] }),
    );
    await runAsSystem('seed', (ctx) =>
      db(ctx).emailLog.create({
        data: {
          id: uuid(),
          userId: ids.bob,
          kind: 'support.warning',
          category: 'support',
          subject: 'Old',
          maskedTo: 'b•••@test.dev',
          idempotencyKey: `old:${uuid()}`,
          queuedAt: old,
        },
      }),
    );
    expect(await service.purgeOldRows('notifications')).toBeGreaterThanOrEqual(1);
    expect(await service.purgeOldRows('email_log')).toBeGreaterThanOrEqual(1);
    const left = await runAsSystem('read', (ctx) =>
      db(ctx).notification.findMany({
        where: { userId: ids.bob, title: { in: ['Old', 'Recent'] } },
      }),
    );
    expect(left.map((row) => row.title)).toEqual(['Recent']);
  });
});

describe('limits (F17 §5 table)', () => {
  it('refuses the 121st inbox read in a minute', async () => {
    const key = `user:${uuid()}`;
    for (let index = 0; index < 120; index += 1) await enforceRateLimit('notifications.read', key);
    await expect(enforceRateLimit('notifications.read', key)).rejects.toMatchObject({
      status: 429,
    });
  });
});

const oneClick = (token: string, from: string) =>
  route.POST(
    new Request(`https://foodz.example/api/unsubscribe/${token}`, {
      method: 'POST',
      headers: {
        'x-forwarded-for': from,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: 'List-Unsubscribe=One-Click',
    }),
    { params: Promise.resolve({ token }) },
  );

const offersRow = (userId: string) =>
  migrator.notificationSetting.findUnique({
    where: {
      userId_audience_category_channel: {
        userId,
        audience: 'customer',
        category: 'offers',
        channel: 'email',
      },
    },
  });

describe('security review fixes (F17 L1, L2, L3, L5)', () => {
  it("L1: a valid link's page reads ready for a real account, whatever its address says", async () => {
    const id = uuid();
    await migrator.user.create({
      data: { id, name: 'Rae', email: email('rae', id), emailVerified: true, role: 'partner' },
    });
    const state = await unsubscribeState(makeUnsubscribeToken('warnings', id), network());
    expect(state).toMatchObject({ state: 'ready', demo: false });
  });

  it("L2: a mail provider's network past the ceiling still unsubscribes with valid tokens", async () => {
    const provider = `203.0.113.${Math.floor(Math.random() * 200) + 1}`;
    // The provider's network has spent the whole per-network ceiling already.
    for (let index = 0; index < 300; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- spending the ceiling point by point
      await enforceRateLimit('unsubscribe.ceiling', `network:${provider}`);
    }
    const people = [uuid(), uuid(), uuid()];
    await migrator.user.createMany({
      data: people.map((id) => ({ id, name: 'Reader', email: email('reader', id) })),
    });
    for (const id of people) {
      // oxlint-disable-next-line no-await-in-loop -- one POST at a time
      const response = await oneClick(makeUnsubscribeToken('offers', id), provider);
      expect(response.status).toBe(200);
      // oxlint-disable-next-line no-await-in-loop -- one read at a time
      expect(await offersRow(id)).toMatchObject({ on: false, how: 'one-click' });
    }
    // A bad token from that network is still refused by the ceiling.
    expect((await oneClick('bad-token', provider)).status).toBe(429);
  });

  it('L2: one token replayed past its account limit answers 200 and changes nothing', async () => {
    const id = uuid();
    await migrator.user.create({ data: { id, name: 'Rex', email: email('rex', id) } });
    const token = makeUnsubscribeToken('offers', id);
    for (let index = 0; index < 10; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one POST at a time
      expect((await oneClick(token, network())).status).toBe(200);
    }
    expect(await offersRow(id)).toMatchObject({ on: false });
    // Turned back on in the settings; the eleventh replay in the minute leaves it on.
    await migrator.notificationSetting.update({
      where: {
        userId_audience_category_channel: {
          userId: id,
          audience: 'customer',
          category: 'offers',
          channel: 'email',
        },
      },
      data: { on: true, how: 'settings' },
    });
    expect((await oneClick(token, network())).status).toBe(200);
    expect(await offersRow(id)).toMatchObject({ on: true, how: 'settings' });
  });

  it("L3a, L5.6: the demo admin can't add a notice to a real person's inbox", async () => {
    const demoAdmin = uuid();
    await migrator.user.create({
      data: {
        id: demoAdmin,
        name: 'Demo admin',
        email: email('demo-admin', demoAdmin),
        role: 'admin',
        isDemo: true,
      },
    });
    const row = {
      userId: ids.alice,
      type: 'help.answered',
      audience: 'customer',
      category: 'support',
      title: 'Planted',
      body: 'Planted',
    };
    await expect(
      runAs(actor(demoAdmin, 'admin', true), (ctx) =>
        db(ctx).notification.createMany({ data: [row] }),
      ),
    ).rejects.toThrow(/row-level security|permission denied/i);
    await expect(
      runAs(actor(ids.alice), (ctx) => db(ctx).notification.createMany({ data: [row] })),
    ).rejects.toThrow(/row-level security|permission denied/i);
    // Real support still can (support decisions notify under the staff context).
    expect(
      await runAs(actor(ids.support, 'support'), (ctx) =>
        db(ctx).notification.createMany({ data: [{ ...row, title: 'From support' }] }),
      ),
    ).toEqual({ count: 1 });
  });

  it("L3b: a demo account can't delete its own settings", async () => {
    await migrator.notificationSetting.create({
      data: {
        userId: ids.demo,
        audience: 'customer',
        category: 'rating-reminders',
        channel: 'app',
        on: true,
        how: 'settings',
      },
    });
    const { count } = await runAs(actor(ids.demo, 'customer', true), (ctx) =>
      db(ctx).notificationSetting.deleteMany({ where: { userId: ids.demo } }),
    );
    expect(count).toBe(0);
    expect(await migrator.notificationSetting.count({ where: { userId: ids.demo } })).toBe(1);
    await migrator.notificationSetting.deleteMany({ where: { userId: ids.demo } });
  });

  it("L3c, L5.1: nobody deletes their own send log, and nobody reads another's", async () => {
    const logId = uuid();
    await migrator.emailLog.create({
      data: {
        id: logId,
        userId: ids.alice,
        kind: 'help.answered',
        category: 'support',
        subject: 'Your help request',
        maskedTo: 'a•••@test.dev',
        idempotencyKey: `l3c-${logId}`,
      },
    });
    await migrator.notificationSetting.upsert({
      where: {
        userId_audience_category_channel: {
          userId: ids.alice,
          audience: 'customer',
          category: 'rating-reminders',
          channel: 'app',
        },
      },
      create: {
        userId: ids.alice,
        audience: 'customer',
        category: 'rating-reminders',
        channel: 'app',
        on: false,
        how: 'settings',
      },
      update: {},
    });
    const deleted = await runAs(actor(ids.alice), (ctx) =>
      db(ctx).emailLog.deleteMany({ where: { userId: ids.alice } }),
    );
    expect(deleted.count).toBe(0);
    expect(await migrator.emailLog.count({ where: { id: logId } })).toBe(1);
    const asBob = await runAs(actor(ids.bob), async (ctx) => ({
      logs: await db(ctx).emailLog.findMany({ where: { userId: ids.alice } }),
      settings: await db(ctx).notificationSetting.findMany({ where: { userId: ids.alice } }),
    }));
    expect(asBob).toEqual({ logs: [], settings: [] });
  });
});

/** The customer offers email row, the one an offers link changes. */
const offers = (row: { audience: string; category: string; channel: string }) =>
  row.audience === 'customer' && row.category === 'offers' && row.channel === 'email';

describe('security review fixes (F18 L3, F17 L5.2, L5.5)', () => {
  it('L3: page loads past the press limit still leave a one-click POST its write', async () => {
    const id = uuid();
    await migrator.user.create({
      data: { id, name: 'Sid', email: email('sid', id), emailVerified: true },
    });
    // Offers are opt-in: Sid turned them on.
    await migrator.notificationSetting.create({
      data: {
        userId: id,
        audience: 'customer',
        category: 'offers',
        channel: 'email',
        on: true,
        how: 'settings',
      },
    });
    const token = makeUnsubscribeToken('offers', id);
    // A mail scanner opens the link over and over in one minute.
    for (let index = 0; index < 12; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one page load at a time
      expect(await unsubscribeState(token, network())).toMatchObject({ state: 'ready' });
    }
    const response = await oneClick(token, network());
    expect(response.status).toBe(200);
    expect(await offersRow(id)).toMatchObject({ on: false, how: 'one-click' });
  });

  it('L3: page loads have their own limit, which a flood of them still meets', async () => {
    const id = uuid();
    await migrator.user.create({ data: { id, name: 'Flo', email: email('flo', id) } });
    const token = makeUnsubscribeToken('offers', id);
    for (let index = 0; index < 30; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one page load at a time
      await unsubscribeState(token, network());
    }
    await expect(unsubscribeState(token, network())).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });
    // The press is still there for the person.
    expect((await oneClick(token, network())).status).toBe(200);
    expect(await offersRow(id)).toMatchObject({ on: false });
  });

  it('L5.2: customers, support and admins can neither read nor add a bounced address', async () => {
    const admin = uuid();
    await migrator.user.create({
      data: {
        id: admin,
        name: 'Ada',
        email: email('ada', admin),
        role: 'admin',
        twoFactorEnabled: true,
        emailVerified: true,
      },
    });
    const people: UserActor[] = [
      actor(ids.alice),
      actor(ids.support, 'support'),
      actor(admin, 'admin'),
    ];
    expect(await migrator.emailSuppression.count()).toBeGreaterThan(0);
    for (const who of people) {
      // oxlint-disable-next-line no-await-in-loop -- one person at a time
      const seen = await runAs(who, (ctx) => db(ctx).emailSuppression.findMany());
      expect(seen).toEqual([]);
      await expect(
        // oxlint-disable-next-line no-await-in-loop -- one person at a time
        runAs(who, (ctx) =>
          db(ctx).emailSuppression.create({
            data: {
              addressHash: new Uint8Array(emailAddressHash(email('x', uuid()))),
              reason: 'hard-bounce',
            },
          }),
        ),
      ).rejects.toThrow(/row-level security|permission denied/i);
    }
  });

  it("L5.5: an offers one-click for a partner's account changes no partner row, only that setting", async () => {
    const partnerRow = () =>
      migrator.deliveryPartner.findUniqueOrThrow({ where: { userId: ids.partner } });
    const settings = () =>
      migrator.notificationSetting.findMany({
        where: { userId: ids.partner },
        orderBy: [{ audience: 'asc' }, { category: 'asc' }, { channel: 'asc' }],
      });
    await migrator.notificationSetting.upsert({
      where: {
        userId_audience_category_channel: {
          userId: ids.partner,
          audience: 'partner',
          category: 'weekly-statement',
          channel: 'email',
        },
      },
      create: {
        userId: ids.partner,
        audience: 'partner',
        category: 'weekly-statement',
        channel: 'email',
        on: true,
        how: 'settings',
      },
      update: {},
    });
    const partnerBefore = await partnerRow();
    const before = await settings();
    const response = await oneClick(makeUnsubscribeToken('offers', ids.partner), network());
    expect(response.status).toBe(200);
    expect(await partnerRow()).toEqual(partnerBefore);
    const after = await settings();
    expect(after.filter((row) => !offers(row))).toEqual(before.filter((row) => !offers(row)));
    expect(after.find(offers)).toMatchObject({ on: false, how: 'one-click' });
  });
});
