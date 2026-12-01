import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { PrismaClient } from '@/server/db/generated/client';
import { seedCatalog } from '../../prisma/seeding';
import { nextHeaders, newBrowser, switchBrowser } from './support/browser';
import { PASSWORD } from './support/checkout';
import { type StaffMember, staffMember } from './support/staff';

/*
 * F11's staff tools against the real database (contract §2–§11, §4): the preview, a ban and what
 * it does at once, the ban screen at sign-in, the emails a suspended address gets, undo, lift,
 * change, the end at sign-in, staff's sign-out everywhere, role changes, the access table and
 * a courier whose ban waits for his delivery.
 */

interface SentEvent {
  name: string;
  data: Record<string, unknown>;
  id?: string;
}

const mocks = vi.hoisted(() => ({
  send: vi.fn<(event: unknown) => Promise<unknown>>(async () => ({ ids: [] })),
  publish: vi.fn<(channel: string, event: string, data: unknown) => Promise<void>>(
    async () => undefined,
  ),
}));
vi.mock('next/headers', () => nextHeaders);
vi.mock('next/headers.js', () => nextHeaders);
vi.mock('@/server/jobs/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/jobs/client')>()),
  inngest: { send: mocks.send },
}));
vi.mock('@/server/realtime/pusher', () => ({
  publish: mocks.publish,
  signSubscription: vi.fn<() => void>(),
}));
vi.mock('@/server/security/breached-passwords', () => ({
  checkPasswordBreach: async () => 'clean',
}));
vi.mock('@/server/security/turnstile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/security/turnstile')>()),
  checkTurnstile: async () => 'passed',
}));

const actions = await import('@/server/modules/users/actions');
const authActions = await import('@/server/modules/auth/actions');
const accountActions = await import('@/server/modules/account/actions');
const { unsealAccountEmail } = await import('@/server/modules/notifications/account-email');

let migrator: PrismaClient;
let morgan: StaffMember;
let daniel: StaffMember;
let alex: StaffMember;
let demoAdmin: StaffMember;

const events = (): SentEvent[] =>
  mocks.send.mock.calls.flatMap(([event]) =>
    Array.isArray(event) ? event : [event],
  ) as SentEvent[];
const named = (name: string) => events().filter((e) => e.name === name);
const accountEmails = () =>
  named('account.email-requested').map((e) => unsealAccountEmail(String(e.data.sealed)));

async function customer(name = 'Mila Novak') {
  const member = await staffMember(migrator, 'customer', { name });
  return member;
}

async function preview(staff: StaffMember, userId: string, startAfterDelivery?: boolean) {
  switchBrowser(staff.browser);
  const result = await actions.previewBanAction({
    userId,
    ...(startAfterDelivery !== undefined && { startAfterDelivery }),
  });
  expect(result?.serverError).toBeUndefined();
  return result.data!;
}

async function ban(staff: StaffMember, userId: string, extra: Record<string, unknown> = {}) {
  const opened = await preview(staff, userId);
  switchBrowser(staff.browser);
  return actions.banUserAction({
    userId,
    expectedVersion: opened.version,
    idempotencyKey: opened.idempotencyKey,
    previewToken: opened.previewToken,
    reason: 'Repeated misuse of refunds or promotions',
    staffNote: 'Test note',
    duration: { kind: 'none' },
    orderChoices: opened.orders.map((o) => ({ orderId: o.orderId, choice: 'cancel' as const })),
    seen: [...opened.orders, ...opened.unpaid].map((o) => ({
      orderId: o.orderId,
      status: o.status,
    })),
    ...extra,
  });
}

const versionOf = async (userId: string) =>
  (
    await migrator.user.findUniqueOrThrow({
      where: { id: userId },
      select: { accountVersion: true },
    })
  ).accountVersion;

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  await migrator.$transaction((tx) => seedCatalog(tx, { now: new Date() }), { timeout: 60_000 });
  morgan = await staffMember(migrator, 'support', { name: 'Morgan Diaz' });
  daniel = await staffMember(migrator, 'admin', { name: 'Foodz Admin' });
  alex = await staffMember(migrator, 'kitchen', { name: 'Alex Kim' });
  demoAdmin = await staffMember(migrator, 'admin', { demo: true });
});

beforeEach(() => {
  mocks.send.mockClear();
  mocks.publish.mockClear();
});

afterAll(async () => {
  await migrator.$disconnect();
});

describe('banning a customer (A88, K2)', () => {
  it("reads an ended session as signed out without touching the tab's cookies (QA N4)", async () => {
    const noor = await staffMember(migrator, 'support', { name: 'Noor Rahman' });
    const cookie = [...noor.browser.jar.keys()].find((name) => name.includes('session_token'));
    expect(cookie).toBeDefined();
    const banned = await ban(daniel, noor.userId);
    expect(banned?.serverError).toBeUndefined();
    // A write here re-renders the page inside a Server Action, and the layout then sends the tab
    // to sign-in before its "You've been signed out" cover shows; during a render it can land
    // after the response, where Next refuses it.
    switchBrowser(noor.browser);
    const { getSession } = await import('@/server/auth/session');
    expect(await getSession()).toBeNull();
    expect(noor.browser.jar.has(cookie!)).toBe(true);
    switchBrowser(noor.browser);
    expect((await actions.usersListAction({}))?.serverError?.code).toBe('UNAUTHENTICATED');
    expect(noor.browser.jar.has(cookie!)).toBe(true);
  });

  it('previews in words, then signs her out everywhere at once and says so', async () => {
    const mila = await customer();
    const opened = await preview(morgan, mila.userId);
    expect(opened.lines.map((l) => l.words)).toEqual([
      'Mila will be signed out on every device at once (1 device active today).',
      "We'll email Mila.",
    ]);
    expect(opened.stepUpRequired).toBe(false);

    const result = await ban(morgan, mila.userId);
    expect(result?.serverError).toBeUndefined();
    expect(result?.data).toMatchObject({
      state: 'ACTIVE',
      noticeWords: 'Mila Novak is banned.',
      replayed: false,
    });

    expect(await migrator.session.count({ where: { userId: mila.userId } })).toBe(0);
    expect(named('user.banned')).toHaveLength(1);
    expect(mocks.publish).toHaveBeenCalledWith(
      `private-user-${mila.userId}`,
      'session.ended',
      expect.any(Object),
    );
    expect(mocks.publish).toHaveBeenCalledWith(
      'private-users',
      'users.changed',
      expect.objectContaining({ id: mila.userId }),
    );
    const entry = await migrator.auditLog.findFirstOrThrow({
      where: { action: 'user.banned', targetId: mila.userId },
    });
    expect(entry.data).toMatchObject({
      reasonGiven: true,
      noteGiven: true,
      targetRole: 'customer',
    });
    expect(JSON.stringify(entry.data)).not.toContain('Repeated misuse');

    // Her old cookie is signed out everywhere (S1.5).
    switchBrowser(mila.browser);
    expect((await accountActions.getAccountAction())?.serverError?.code).toBe('UNAUTHENTICATED');
  });

  it('shows the ban screen only after the right password (S1.2, S1.3)', async () => {
    const mila = await customer();
    expect((await ban(morgan, mila.userId))?.serverError).toBeUndefined();
    switchBrowser(newBrowser());
    expect(
      (await authActions.signInAction({ email: mila.email, password: 'wrong password' }))
        ?.serverError?.code,
    ).toBe('INVALID_CREDENTIALS');
    switchBrowser(newBrowser());
    const refused = await authActions.signInAction({
      email: mila.email,
      password: PASSWORD,
      captchaToken: 'ok',
    });
    expect(refused?.serverError).toMatchObject({
      code: 'ACCOUNT_SUSPENDED',
      details: {
        ban: {
          kind: 'customer',
          until: null,
          reason: 'Repeated misuse of refunds or promotions',
          untilWords: 'No end date',
        },
      },
    });
    expect(JSON.stringify(refused?.serverError)).not.toMatch(/Morgan|Test note/);
  });

  it('answers a suspended address on sign-up and reset without a link (S4.1, S4.2)', async () => {
    const mila = await customer();
    expect((await ban(morgan, mila.userId))?.serverError).toBeUndefined();
    mocks.send.mockClear();
    switchBrowser(newBrowser());
    const again = await authActions.signUpAction({
      name: 'Mila',
      email: mila.email,
      password: PASSWORD,
      captchaToken: 'ok',
    });
    expect(again?.data?.signedIn).toBe(false);
    switchBrowser(newBrowser());
    await authActions.requestPasswordResetAction({ email: mila.email, captchaToken: 'ok' });
    await vi.waitFor(() =>
      expect(
        accountEmails()
          .map((e) => e.kind)
          .toSorted(),
      ).toEqual(['account-exists-suspended', 'reset-refused-suspended']),
    );
    expect(accountEmails().every((e) => !('url' in e))).toBe(true);
  });

  it('refuses a stale preview in words and writes nothing (A88.2)', async () => {
    const mila = await customer();
    const opened = await preview(morgan, mila.userId);
    await migrator.order.create({
      data: {
        number: `U-${Date.now()}`,
        userId: mila.userId,
        status: 'PLACED',
        paymentMethod: 'CASH',
        contactName: 'Mila',
        contactPhone: '+16175550144',
        addressText: '1 Faneuil Hall Square, Boston, MA 02109',
        addressLat: 42.36,
        addressLng: -71.05,
        distanceKm: 1.3,
        subtotalCents: 4800,
        deliveryFeeCents: 264,
        taxCents: 333,
        totalCents: 5397,
      },
    });
    switchBrowser(morgan.browser);
    const result = await actions.banUserAction({
      userId: mila.userId,
      expectedVersion: opened.version,
      idempotencyKey: opened.idempotencyKey,
      previewToken: opened.previewToken,
      duration: { kind: 'none' },
      orderChoices: [],
      seen: [],
    });
    expect(result?.serverError?.code).toBe('BAN_PREVIEW_CHANGED');
    expect(result?.serverError?.message).toMatch(
      /^Something changed: Mila placed order U-\d+ a moment ago\.$/,
    );
    expect(await migrator.userBan.count({ where: { userId: mila.userId } })).toBe(0);
  });

  it('refuses an end under an hour away (A88.4)', async () => {
    const mila = await customer();
    const opened = await preview(morgan, mila.userId);
    const soon = new Date(Date.now() + 30 * 60_000);
    const date = soon.toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
    const time = soon.toLocaleTimeString('en-GB', {
      timeZone: 'America/New_York',
      hour: '2-digit',
      minute: '2-digit',
    });
    switchBrowser(morgan.browser);
    const result = await actions.banUserAction({
      userId: mila.userId,
      expectedVersion: opened.version,
      idempotencyKey: opened.idempotencyKey,
      previewToken: opened.previewToken,
      duration: { kind: 'until', date, time },
    });
    expect(result?.serverError).toMatchObject({
      code: 'INVALID_INPUT',
      fieldErrors: { duration: ['Choose a time at least an hour from now.'] },
    });
  });
});

describe('who may (A94, A99.2)', () => {
  it('refuses the kitchen, the demo admin and SUPPORT on staff', async () => {
    const mila = await customer();
    switchBrowser(alex.browser);
    expect((await actions.usersListAction({}))?.serverError?.code).toBe('FORBIDDEN');
    switchBrowser(demoAdmin.browser);
    expect((await actions.usersListAction({}))?.serverError).toBeUndefined();
    expect(
      (
        await actions.banUserAction({
          userId: mila.userId,
          expectedVersion: 0,
          idempotencyKey: uuid(),
          previewToken: '0'.repeat(64),
          duration: { kind: 'none' },
        })
      )?.serverError?.code,
    ).toBe('DEMO_READ_ONLY');
    switchBrowser(morgan.browser);
    expect((await actions.userAccountAction({ userId: alex.userId }))?.serverError?.code).toBe(
      'NOT_FOUND',
    );
    expect((await actions.previewBanAction({ userId: alex.userId }))?.serverError?.code).toBe(
      'NOT_FOUND',
    );
    expect(
      (
        await actions.banUserAction({
          userId: alex.userId,
          expectedVersion: 0,
          idempotencyKey: uuid(),
          previewToken: '0'.repeat(64),
          duration: { kind: 'none' },
        })
      )?.serverError,
    ).toMatchObject({
      code: 'STAFF_NEEDS_ADMIN',
      message: 'Only an admin can ban a staff account.',
    });
    switchBrowser(daniel.browser);
    expect((await actions.previewBanAction({ userId: daniel.userId }))?.serverError?.code).toBe(
      'CANNOT_BAN_SELF',
    );
  });
});

describe('ending and changing (A93, K4, K5)', () => {
  it('undoes for whoever banned, and lifts for an admin only', async () => {
    const mila = await customer();
    const banned = await ban(morgan, mila.userId);
    const banId = banned.data!.banId;
    switchBrowser(daniel.browser);
    expect(
      (await actions.undoBanAction({ banId, expectedVersion: await versionOf(mila.userId) }))
        ?.serverError?.code,
    ).toBe('FORBIDDEN');
    switchBrowser(morgan.browser);
    const undone = await actions.undoBanAction({
      banId,
      expectedVersion: await versionOf(mila.userId),
    });
    expect(undone?.data?.noticeWords).toBe("Mila Novak's ban is undone.");
    expect(named('user.unbanned')[0]?.data).toMatchObject({ how: 'undone', wasActive: true });
    expect((await migrator.user.findUniqueOrThrow({ where: { id: mila.userId } })).banned).toBe(
      false,
    );

    const again = await ban(morgan, mila.userId);
    const second = again.data!.banId;
    switchBrowser(morgan.browser);
    expect(
      (
        await actions.liftBanAction({
          banId: second,
          expectedVersion: await versionOf(mila.userId),
        })
      )?.serverError?.code,
    ).toBe('FORBIDDEN');
    switchBrowser(daniel.browser);
    const lifted = await actions.liftBanAction({
      banId: second,
      expectedVersion: await versionOf(mila.userId),
      note: 'Mistake',
    });
    expect(lifted?.data?.noticeWords).toBe("Mila Novak's ban is lifted. We've emailed Mila.");
  });

  it('changes the end date with a new sleeper and an email (A93.4)', async () => {
    const mila = await customer();
    const banned = await ban(morgan, mila.userId, { duration: { kind: 'for', hours: 168 } });
    const banId = banned.data!.banId;
    expect(named('user.ban-scheduled')[0]?.data).toMatchObject({ banId, version: 0 });
    mocks.send.mockClear();
    switchBrowser(daniel.browser);
    const changed = await actions.changeBanAction({
      banId,
      expectedVersion: await versionOf(mila.userId),
      duration: { kind: 'for', hours: 720 },
    });
    expect(changed?.serverError).toBeUndefined();
    expect(named('user.ban-scheduled')).toHaveLength(1);
    expect(named('user.email-requested')[0]?.data).toMatchObject({ kind: 'changed', banId });
    switchBrowser(daniel.browser);
    const history = await actions.userHistoryAction({ userId: mila.userId });
    expect(history?.data?.entries.map((e) => e.kind)).toEqual(['ban-ends-changed', 'banned']);
  });

  it('ends a ban whose time is up at sign-in, once, through the record (K4.2)', async () => {
    const theo = await customer('Theo Grant');
    await migrator.$executeRaw`
      INSERT INTO user_bans (user_id, state, banned_by, banned_by_name, banned_by_role, source, starts_at, ends_at,
        started_how, idempotency_key, created_at)
      VALUES (${theo.userId}::uuid, 'ACTIVE', ${morgan.userId}::uuid, 'Morgan Diaz', 'support', 'account',
        app_now() - interval '20 minutes', app_now() - interval '1 second', 'now', gen_random_uuid(),
        app_now() - interval '20 minutes')`;
    await migrator.$executeRaw`UPDATE users SET banned = true WHERE id = ${theo.userId}::uuid`;
    await migrator.session.deleteMany({ where: { userId: theo.userId } });
    switchBrowser(newBrowser());
    const signedIn = await authActions.signInAction({
      email: theo.email,
      password: PASSWORD,
      captchaToken: 'ok',
    });
    expect(signedIn?.data?.status).toBe('signed-in');
    expect(
      await migrator.userAccountEvent.count({
        where: { userId: theo.userId, kind: 'ban-expired' },
      }),
    ).toBe(1);
    expect(named('user.unbanned')[0]?.data).toMatchObject({ how: 'expired' });
  });
});

describe('the list and the account page (A86, A87)', () => {
  it('answers SUPPORT on a staff account with a real 404, before anything streams (A94.2)', async () => {
    const page = await import('@/app/admin/users/[id]/page');
    const props = {
      params: Promise.resolve({ id: alex.userId }),
      searchParams: Promise.resolve({}),
    };
    // `notFound()` throws Next's 404 signal; the status is set because nothing has streamed yet.
    const notFound = { digest: expect.stringMatching(/404/) };
    switchBrowser(morgan.browser);
    await expect(page.generateMetadata(props)).rejects.toMatchObject(notFound);
    switchBrowser(morgan.browser);
    await expect(page.default(props)).rejects.toMatchObject(notFound);
    // ADMIN reads the same account.
    switchBrowser(daniel.browser);
    await expect(page.generateMetadata(props)).resolves.toMatchObject({
      title: expect.any(String),
    });
    // Importing the page's component tree takes a while when every suite runs at once.
  }, 120_000);

  it('finds an account by email and shows its ban panel', async () => {
    const mila = await customer();
    expect((await ban(morgan, mila.userId))?.serverError).toBeUndefined();
    switchBrowser(daniel.browser);
    const page = await actions.usersListAction({ q: mila.email, tab: 'banned' });
    expect(page?.data?.rows.map((r) => [r.id, r.statusWords])).toEqual([[mila.userId, 'Banned']]);
    switchBrowser(morgan.browser);
    const view = await actions.userAccountAction({ userId: mila.userId });
    expect(view?.data?.ban).toMatchObject({
      kind: 'banned',
      reason: 'Repeated misuse of refunds or promotions',
      note: 'Test note',
      endsWords: 'No end date',
    });
    expect(view?.data?.ban?.sinceWords).toMatch(/^Banned since .* by Morgan Diaz \(Support\)$/);
    expect(view?.data?.ban?.effects.map((e) => e.words)).toContain('Signed out of 1 device');
    expect(view?.data?.ban?.undo).not.toBeNull();
    expect(view?.data?.titleWords).toBe('Customer account');
  });

  it("keeps staff out of SUPPORT's list and masks real people for the demo admin", async () => {
    switchBrowser(morgan.browser);
    const list = await actions.usersListAction({ q: alex.email });
    expect(list?.data?.rows).toEqual([]);
    expect(list?.data?.counts.staff).toBeNull();
    switchBrowser(demoAdmin.browser);
    const masked = await actions.userAccountAction({ userId: morgan.userId });
    expect(masked?.data?.masked).toBe(true);
    expect(masked?.data?.header.name).toMatch(/•••$/);
    expect(masked?.data?.header.phoneWords).toBeNull();
  });
});

describe('sign out everywhere and role changes (A96, A97)', () => {
  it('signs a customer out on every device without a ban, with an email', async () => {
    const priya = await customer('Priya Shah');
    switchBrowser(morgan.browser);
    const result = await actions.signOutEverywhereAction({
      userId: priya.userId,
      expectedVersion: await versionOf(priya.userId),
      idempotencyKey: uuid(),
    });
    expect(result?.data?.noticeWords).toBe(
      "Priya Shah is signed out on every device. We've emailed Priya.",
    );
    expect(await migrator.session.count({ where: { userId: priya.userId } })).toBe(0);
    expect(named('user.email-requested')[0]?.data).toMatchObject({ kind: 'signed-out-everywhere' });
    const entry = await migrator.userAccountEvent.findFirstOrThrow({
      where: { userId: priya.userId },
    });
    expect(entry).toMatchObject({ kind: 'signed-out-everywhere', actorName: 'Morgan Diaz' });
  });

  it('changes a role for an admin, refuses SUPPORT and yourself', async () => {
    const priya = await customer('Priya Shah');
    switchBrowser(morgan.browser);
    expect(
      (
        await actions.changeRoleAction({
          userId: priya.userId,
          expectedVersion: 0,
          idempotencyKey: uuid(),
          role: 'support',
        })
      )?.serverError?.code,
    ).toBe('FORBIDDEN');
    switchBrowser(daniel.browser);
    const changed = await actions.changeRoleAction({
      userId: priya.userId,
      expectedVersion: await versionOf(priya.userId),
      idempotencyKey: uuid(),
      role: 'support',
    });
    expect(changed?.data?.noticeWords).toBe(
      "Priya Shah's role is now Support. We've emailed Priya.",
    );
    expect(named('user.email-requested')[0]?.data).toMatchObject({ kind: 'staff-access-granted' });
    switchBrowser(daniel.browser);
    expect(
      (
        await actions.changeRoleAction({
          userId: daniel.userId,
          expectedVersion: await versionOf(daniel.userId),
          idempotencyKey: uuid(),
          role: 'support',
        })
      )?.serverError,
    ).toMatchObject({ code: 'ROLE_CHANGE_REFUSED', message: "You can't change your own role." });
  });
});

describe('a courier whose ban waits for his delivery (K3.1)', () => {
  it('keeps only his delivery routes', async () => {
    const grace = await staffMember(migrator, 'partner', { name: 'Grace Okafor' });
    const partner = await migrator.deliveryPartner.create({
      data: {
        userId: grace.userId,
        status: 'APPROVED',
        vehicleType: 'SCOOTER',
        approvedAt: new Date(),
        welcomedAt: new Date(),
      },
      select: { id: true },
    });
    const order = await migrator.order.create({
      data: {
        number: `G-${Date.now()}`,
        userId: morgan.userId,
        status: 'PICKED_UP',
        paymentMethod: 'CASH',
        contactName: 'Priya',
        contactPhone: '+16175550101',
        addressText: '1 Faneuil Hall Square',
        addressLat: 42.36,
        addressLng: -71.05,
        distanceKm: 1.3,
        subtotalCents: 4800,
        deliveryFeeCents: 264,
        taxCents: 333,
        totalCents: 5397,
      },
      select: { id: true },
    });
    const delivery = await migrator.delivery.create({
      data: {
        orderId: order.id,
        partnerId: partner.id,
        status: 'PICKED_UP',
        pickedUpAt: new Date(),
      },
      select: { id: true },
    });
    await migrator.$executeRaw`
      INSERT INTO user_bans (user_id, state, banned_by, banned_by_name, banned_by_role, source, starts_after_delivery_id,
        pending_cap_at, idempotency_key, created_at)
      VALUES (${grace.userId}::uuid, 'PENDING', ${daniel.userId}::uuid, 'Foodz Admin', 'admin', 'account',
        ${delivery.id}::uuid, app_now() + interval '90 minutes', gen_random_uuid(), app_now())`;
    switchBrowser(grace.browser);
    const availability = await import('@/app/api/v1/partner/availability/route');
    const refused = await availability.PUT(
      new Request('http://localhost:3456/api/v1/partner/availability', {
        method: 'PUT',
        headers: { origin: 'http://localhost:3456', 'content-type': 'application/json' },
        body: JSON.stringify({ online: true }),
      }),
    );
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: 'PARTNER_UNAVAILABLE' });
    const me = await import('@/app/api/v1/partner/me/route');
    const allowed = await me.GET(new Request('http://localhost:3456/api/v1/partner/me'));
    expect(allowed.status).toBe(200);
    // No Server Action either.
    expect((await accountActions.getAccountAction())?.serverError?.code).toBe('UNAUTHENTICATED');
  });
});
