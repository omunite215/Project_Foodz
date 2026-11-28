import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Role } from '@/server/auth/roles';
import { db } from '@/server/db/client';
import { type Actor, runAs, runAsSystem } from '@/server/db/context';
import { PrismaClient } from '@/server/db/generated/client';

/*
 * F11's tables and functions against the real database (contract §1, §20): row-level security
 * and grants for every table and role with the service bypassed, the definer functions'
 * refusals, the guards that keep the auth library's ban columns and the ban record together,
 * the admin rule under a race, and the hourly stop.
 */

let migrator: PrismaClient;
let readonly: PrismaClient;
const DENIED = /permission denied|insufficient_privilege/i;

const as = (userId: string, role: Role, isDemo = false): Actor => ({
  kind: 'user',
  userId,
  role,
  isDemo,
});

interface Person {
  id: string;
  actor: Actor;
}

async function person(
  role: Role,
  options: { twoFactor?: boolean; demo?: boolean; sample?: boolean; phone?: string } = {},
) {
  const id = uuid();
  await migrator.user.create({
    data: {
      id,
      name: `${role} ${id.slice(-6)}`,
      email: `${role}-${id}@test.dev`,
      role,
      phone: options.phone ?? null,
      isDemo: options.demo ?? false,
      isSample: options.sample ?? false,
      twoFactorEnabled: options.twoFactor ?? role !== 'customer',
      emailVerified: true,
    },
  });
  return { id, actor: as(id, role, options.demo ?? false) } satisfies Person;
}

async function session(userId: string) {
  await migrator.session.create({
    data: {
      id: uuid(),
      userId,
      token: `t-${uuid()}`,
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });
}

type Outcome = Record<string, unknown> & { outcome: string };

const call = async (
  actor: Actor,
  sql: (ctx: Parameters<Parameters<typeof runAs>[1]>[0]) => Promise<{ r: Outcome }[]>,
) => (await runAs(actor, sql))[0]?.r as Outcome;

const ban = (actor: Actor, target: string, extra: Record<string, unknown> = {}) =>
  runAs(actor, async (ctx) => {
    const version = (
      await migrator.user.findUniqueOrThrow({
        where: { id: target },
        select: { accountVersion: true },
      })
    ).accountVersion;
    const payload = {
      userId: target,
      key: uuid(),
      expectedVersion: version,
      reason: 'Repeated misuse of refunds or promotions',
      staffNote: 'Test note',
      effects: [{ kind: 'sessions' }, { kind: 'email' }],
      ...extra,
    };
    const rows = await db(ctx).$queryRaw<
      { r: Outcome }[]
    >`SELECT app_ban_user(${JSON.stringify(payload)}::jsonb) AS r`;
    return rows[0]?.r as Outcome;
  });

let morgan: Person;
let daniel: Person;
let mila: Person;
let theo: Person;
let alex: Person;
let demoAdmin: Person;
let sample: Person;

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  const url = new URL(inject('migratorUrl'));
  url.username = 'foodz_readonly';
  url.password = 'test-readonly';
  readonly = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });
  morgan = await person('support');
  daniel = await person('admin');
  mila = await person('customer', { phone: '+16175550144' });
  theo = await person('customer');
  alex = await person('kitchen');
  demoAdmin = await person('admin', { demo: true, twoFactor: false });
  sample = await person('customer', { sample: true });
});

afterAll(async () => {
  await migrator.$disconnect();
  await readonly.$disconnect();
});

describe('starting a ban (K2.1)', () => {
  it('writes the record, the library columns and the history, and ends every session in one go', async () => {
    await session(mila.id);
    await session(mila.id);
    const r = await ban(morgan.actor, mila.id);
    expect(r).toMatchObject({ outcome: 'banned', state: 'ACTIVE', sessions: 2 });

    const user = await migrator.user.findUniqueOrThrow({
      where: { id: mila.id },
      select: { banned: true, banReason: true, banExpires: true, emailLinksValidAfter: true },
    });
    expect(user).toMatchObject({
      banned: true,
      banReason: 'Repeated misuse of refunds or promotions',
      banExpires: null,
    });
    expect(user.emailLinksValidAfter).not.toBeNull();
    expect(await migrator.session.count({ where: { userId: mila.id } })).toBe(0);
    const record = await migrator.userBan.findFirstOrThrow({ where: { userId: mila.id } });
    expect(record).toMatchObject({
      state: 'ACTIVE',
      bannedBy: morgan.id,
      bannedByRole: 'support',
      startedHow: 'now',
    });
    const effects = await migrator.userBanEffect.findMany({ where: { banId: record.id } });
    expect(effects.find((e) => e.kind === 'sessions')).toMatchObject({
      state: 'done',
      detail: { count: 2 },
    });
    expect(effects.find((e) => e.kind === 'email')).toMatchObject({ state: 'pending' });
    expect(
      await migrator.userAccountEvent.count({ where: { userId: mila.id, kind: 'banned' } }),
    ).toBe(1);
  });

  it('answers a repeat of the same opening with the first result', async () => {
    const target = await person('customer');
    const key = uuid();
    const first = await ban(morgan.actor, target.id, { key });
    const again = await ban(morgan.actor, target.id, { key, expectedVersion: 0 });
    expect(again).toMatchObject({ outcome: 'replayed', banId: first.banId });
    expect(await migrator.userBan.count({ where: { userId: target.id } })).toBe(1);
  });

  it.each([
    ['yourself', () => morgan.id, () => morgan.actor, 'self'],
    ['a demo account', () => demoAdmin.id, () => daniel.actor, 'demo'],
    ['staff, as support', () => alex.id, () => morgan.actor, 'staff-needs-admin'],
    ['someone already banned', () => mila.id, () => daniel.actor, 'already-banned'],
  ])('refuses %s', async (_label, target, actor, outcome) => {
    expect((await ban(actor(), target())).outcome).toBe(outcome);
  });

  it('refuses a stale version with the newest history entry', async () => {
    const target = await person('customer');
    const r = await ban(morgan.actor, target.id, { expectedVersion: 7 });
    expect(r.outcome).toBe('changed');
  });

  it('refuses the kitchen, content editors, customers and the demo admin', async () => {
    const target = await person('customer');
    for (const actor of [alex.actor, as(uuid(), 'content_editor'), theo.actor, demoAdmin.actor]) {
      expect((await ban(actor, target.id)).outcome).toBe('not-allowed');
    }
  });

  it('stops the 21st ban by one account in an hour, in the database (A99.3)', async () => {
    const busy = await person('support');
    const outcomes: string[] = [];
    for (let n = 0; n < 21; n++) {
      const target = await person('customer');
      outcomes.push((await ban(busy.actor, target.id)).outcome);
    }
    expect(outcomes.slice(0, 20).every((o) => o === 'banned')).toBe(true);
    expect(outcomes[20]).toBe('rate-limited');
  });
});

describe('row-level security and grants', () => {
  it('shows ban rows only to the staff who may see the account', async () => {
    const staffTarget = await person('content_editor');
    expect((await ban(daniel.actor, staffTarget.id)).outcome).toBe('banned');
    const seen = (actor: Actor) =>
      runAs(actor, (ctx) =>
        db(ctx).userBan.findMany({
          where: { userId: { in: [mila.id, staffTarget.id] } },
          select: { userId: true },
        }),
      );

    expect((await seen(morgan.actor)).map((b) => b.userId)).toEqual([mila.id]);
    expect((await seen(daniel.actor)).map((b) => b.userId).toSorted()).toEqual(
      [mila.id, staffTarget.id].toSorted(),
    );
    expect(await seen(mila.actor)).toEqual([]);
    expect(await seen(theo.actor)).toEqual([]);
    expect(await seen(alex.actor)).toEqual([]);
    expect(await seen(as(uuid(), 'partner'))).toEqual([]);
    expect(await seen({ kind: 'anonymous' })).toEqual([]);
    // The demo admin reads real people only through the masked views.
    expect(await seen(demoAdmin.actor)).toEqual([]);
  });

  it("masks a real person's ban for the demo admin and shows a sample account's in full", async () => {
    expect((await ban(daniel.actor, sample.id)).outcome).toBe('banned');
    const rows = await runAs(
      demoAdmin.actor,
      (ctx) =>
        db(ctx).$queryRaw<
          {
            user_id: string;
            reason: string | null;
            banned_by_name: string | null;
            masked: boolean;
          }[]
        >`
        SELECT user_id::text, reason, banned_by_name, masked FROM user_ban_directory
        WHERE user_id IN (${mila.id}::uuid, ${sample.id}::uuid)`,
    );
    const real = rows.find((r) => r.user_id === mila.id);
    const shown = rows.find((r) => r.user_id === sample.id);
    expect(real).toMatchObject({ reason: null, banned_by_name: null, masked: true });
    expect(shown).toMatchObject({
      reason: 'Repeated misuse of refunds or promotions',
      masked: false,
    });

    const directory = await runAs(
      demoAdmin.actor,
      (ctx) =>
        db(ctx).$queryRaw<{ name: string; email: string; phone: string | null }[]>`
        SELECT name, email, phone FROM user_account_directory WHERE id = ${mila.id}::uuid`,
    );
    expect(directory[0]?.name).toMatch(/•••$/);
    expect(directory[0]?.email).toMatch(/•••@•••$/);
    expect(directory[0]?.phone).toBeNull();
  });

  it("keeps staff rows out of support's directory and every row out of the kitchen's", async () => {
    const count = (actor: Actor) =>
      runAs(
        actor,
        async (ctx) =>
          (
            await db(ctx).$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM user_account_directory WHERE id IN (${alex.id}::uuid, ${mila.id}::uuid)`
          )[0]?.n,
      );
    expect(await count(morgan.actor)).toBe(1);
    expect(await count(daniel.actor)).toBe(2);
    expect(await count(alex.actor)).toBe(0);
    expect(await count(mila.actor)).toBe(0);
  });

  it('never lets the app role write F11 tables directly, whoever it acts for', async () => {
    const banRow = await migrator.userBan.findFirstOrThrow({ where: { userId: mila.id } });
    for (const actor of [daniel.actor, { kind: 'system', reason: 'test' } as Actor]) {
      await expect(
        runAs(actor, (ctx) =>
          db(ctx).userBan.update({ where: { id: banRow.id }, data: { reason: 'x' } }),
        ),
      ).rejects.toThrow(DENIED);
      await expect(
        runAs(actor, (ctx) => db(ctx).userBan.delete({ where: { id: banRow.id } })),
      ).rejects.toThrow(DENIED);
      await expect(
        runAs(actor, (ctx) =>
          db(ctx).userAccountEvent.create({
            data: {
              userId: mila.id,
              kind: 'banned',
              actorKind: 'staff',
              actorName: 'x',
              actorRole: 'admin',
              at: new Date(),
            },
          }),
        ),
      ).rejects.toThrow(DENIED);
      await expect(runAs(actor, (ctx) => db(ctx).paymentFingerprint.count())).rejects.toThrow(
        DENIED,
      );
    }
  });

  it('gives the analytics role nothing', async () => {
    await expect(readonly.userBan.count()).rejects.toThrow(DENIED);
    await expect(readonly.userAccountEvent.count()).rejects.toThrow(DENIED);
    await expect(readonly.$queryRaw`SELECT count(*) FROM user_account_directory`).rejects.toThrow(
      DENIED,
    );
  });
});

describe('the library columns follow the record (K1.2)', () => {
  it('refuses any other writer of banned, ban_reason or ban_expires', async () => {
    for (const actor of [
      daniel.actor,
      { kind: 'system', reason: 'test' } as Actor,
      { kind: 'anonymous' } as Actor,
    ]) {
      await expect(
        runAs(actor, (ctx) =>
          db(ctx).user.update({ where: { id: theo.id }, data: { banned: true } }),
        ),
      ).rejects.toThrow(DENIED);
    }
    // The auth library runs outside any request context.
    const { prisma } = await import('@/server/db/client');
    await expect(
      prisma.user.update({ where: { id: mila.id }, data: { banned: false } }),
    ).rejects.toThrow(DENIED);
    await expect(
      prisma.user.update({ where: { id: mila.id }, data: { banExpires: new Date() } }),
    ).rejects.toThrow(DENIED);
  });

  it('keeps who set a ban, and an ended ban, unchangeable even for the owner', async () => {
    const record = await migrator.userBan.findFirstOrThrow({ where: { userId: mila.id } });
    await expect(
      migrator.userBan.update({ where: { id: record.id }, data: { staffNote: 'x' } }),
    ).rejects.toThrow(/never change/);
  });
});

describe('ending (K4)', () => {
  it('undoes only for whoever banned, within the window', async () => {
    const target = await person('customer');
    const r = await ban(morgan.actor, target.id);
    const version = (await migrator.user.findUniqueOrThrow({ where: { id: target.id } }))
      .accountVersion;
    const undo = (actor: Actor, window: number) =>
      call(
        actor,
        (ctx) =>
          db(ctx)
            .$queryRaw`SELECT app_undo_ban(${r.banId as string}::uuid, ${version}, ${window}) AS r`,
      );
    expect((await undo(daniel.actor, 10)).outcome).toBe('not-yours');
    expect((await undo(morgan.actor, 0)).outcome).toBe('window-over');
    expect(await undo(morgan.actor, 10)).toMatchObject({
      outcome: 'ended',
      how: 'UNDONE',
      wasActive: true,
    });
    expect((await migrator.user.findUniqueOrThrow({ where: { id: target.id } })).banned).toBe(
      false,
    );
  });

  it('lifts for an admin only, once, whoever races it', async () => {
    const target = await person('customer');
    const r = await ban(morgan.actor, target.id);
    const version = (await migrator.user.findUniqueOrThrow({ where: { id: target.id } }))
      .accountVersion;
    const lift = (actor: Actor) =>
      call(
        actor,
        (ctx) =>
          db(ctx)
            .$queryRaw`SELECT app_lift_ban(${r.banId as string}::uuid, ${version}, 'Mistake') AS r`,
      );
    expect((await lift(morgan.actor)).outcome).toBe('lift-needs-admin');
    const both = await Promise.all([lift(daniel.actor), lift(daniel.actor)]);
    expect(both.map((o) => o.outcome).toSorted()).toEqual(['changed', 'ended']);
    const record = await migrator.userBan.findUniqueOrThrow({ where: { id: r.banId as string } });
    expect(record).toMatchObject({
      state: 'ENDED',
      howEnded: 'LIFTED',
      endNote: 'Mistake',
      endedBy: daniel.id,
    });
  });

  it('ends a ban past its end on its own, only as the platform, and a moved version waits', async () => {
    const target = await person('customer');
    const banId = uuid();
    await migrator.$executeRaw`
      INSERT INTO user_bans (id, user_id, state, banned_by, banned_by_name, banned_by_role, source, starts_at, ends_at,
        started_how, idempotency_key, created_at)
      VALUES (${banId}::uuid, ${target.id}::uuid, 'ACTIVE', ${morgan.id}::uuid, 'Morgan', 'support', 'account',
        app_now() - interval '20 minutes', app_now() - interval '1 minute', 'now', gen_random_uuid(),
        app_now() - interval '20 minutes')`;
    await migrator.$executeRaw`UPDATE users SET banned = true WHERE id = ${target.id}::uuid`;
    await expect(
      call(
        daniel.actor,
        (ctx) => db(ctx).$queryRaw`SELECT app_expire_ban(${banId}::uuid, NULL) AS r`,
      ),
    ).rejects.toThrow(DENIED);
    const system: Actor = { kind: 'system', reason: 'test' };
    expect(
      (
        await call(
          system,
          (ctx) => db(ctx).$queryRaw`SELECT app_expire_ban(${banId}::uuid, 99) AS r`,
        )
      ).outcome,
    ).toBe('not-due');
    expect(
      await call(
        system,
        (ctx) => db(ctx).$queryRaw`SELECT app_expire_ban_if_due(${target.id}::uuid) AS r`,
      ),
    ).toMatchObject({ outcome: 'ended', how: 'EXPIRED' });
    const event = await migrator.userAccountEvent.findFirstOrThrow({
      where: { userId: target.id, kind: 'ban-expired' },
    });
    expect(event).toMatchObject({ actorKind: 'system', actorId: null });
  });
});

describe('the admin rule (A94.3)', () => {
  it('lets exactly one of two last admins ban the other', async () => {
    const others = await migrator.user.findMany({
      where: {
        role: 'admin',
        isDemo: false,
        twoFactorEnabled: true,
        deletedAt: null,
        banned: false,
      },
      select: { id: true },
    });
    await migrator.user.updateMany({
      where: { id: { in: others.map((o) => o.id) } },
      data: { twoFactorEnabled: false },
    });
    try {
      const a = await person('admin');
      const b = await person('admin');
      const results = await Promise.all([ban(a.actor, b.id), ban(b.actor, a.id)]);
      expect(results.map((r) => r.outcome).toSorted()).toEqual(['banned', 'last-admin']);
    } finally {
      await migrator.user.updateMany({
        where: { id: { in: others.map((o) => o.id) } },
        data: { twoFactorEnabled: true },
      });
    }
  });
});

const change = (actor: Actor, target: string, from: string, to: string, version: number) =>
  call(
    actor,
    (ctx) =>
      db(ctx).$queryRaw`SELECT app_change_role(${target}::uuid, ${from}, ${to}, ${version}) AS r`,
  );

describe('role changes (A97)', () => {
  it('changes a role through its own step, ends sessions, and refuses the listed cases', async () => {
    const priya = await person('customer');
    await session(priya.id);
    expect((await change(morgan.actor, priya.id, 'customer', 'support', 0)).outcome).toBe(
      'not-allowed',
    );
    expect(await change(daniel.actor, priya.id, 'customer', 'support', 0)).toMatchObject({
      outcome: 'role-changed',
      sessions: 1,
    });
    expect((await migrator.user.findUniqueOrThrow({ where: { id: priya.id } })).role).toBe(
      'support',
    );
    expect((await change(daniel.actor, daniel.id, 'admin', 'customer', 0)).outcome).toBe('self');
    const version = (await migrator.user.findUniqueOrThrow({ where: { id: mila.id } }))
      .accountVersion;
    expect(await change(daniel.actor, mila.id, 'customer', 'support', version)).toMatchObject({
      outcome: 'role-refused',
      why: 'banned',
    });
    // A request can't change a role directly (F6's guard).
    await expect(
      runAs(daniel.actor, (ctx) =>
        db(ctx).user.update({ where: { id: theo.id }, data: { role: 'admin' } }),
      ),
    ).rejects.toThrow(DENIED);
  });
});

describe('system-only steps', () => {
  it('app_ban_screen answers nothing to staff', async () => {
    const rows = await runAs(
      daniel.actor,
      (ctx) => db(ctx).$queryRaw<{ r: unknown }[]>`SELECT app_ban_screen(gen_random_uuid()) AS r`,
    );
    expect(rows[0]?.r).toBeNull();
  });

  it('refuses staff the platform steps', async () => {
    await expect(
      runAs(
        daniel.actor,
        (ctx) =>
          db(ctx)
            .$executeRaw`SELECT app_record_card_fingerprint(${mila.id}::uuid, ${'x'.repeat(40)}, 'payment')`,
      ),
    ).rejects.toThrow(DENIED);
    await expect(
      runAs(
        daniel.actor,
        (ctx) => db(ctx).$queryRaw`SELECT app_set_author_ratings(${mila.id}::uuid, true)`,
      ),
    ).rejects.toThrow(DENIED);
  });

  it('flags an account that shares a phone or a card with a banned one', async () => {
    const ezra = await person('customer', { phone: '+16175550144' });
    const hash = 'h'.repeat(43);
    await runAsSystem('test', async (ctx) => {
      await db(ctx)
        .$executeRaw`SELECT app_record_card_fingerprint(${mila.id}::uuid, ${hash}, 'seed')`;
      await db(ctx)
        .$executeRaw`SELECT app_record_card_fingerprint(${ezra.id}::uuid, ${hash}, 'seed')`;
    });
    const flags = await runAs(
      morgan.actor,
      (ctx) =>
        db(ctx).$queryRaw<{ kind: string; other_id: string }[]>`
        SELECT kind, other_id::text FROM app_user_flags(ARRAY[${ezra.id}::uuid])`,
    );
    expect(flags.map((f) => f.kind).toSorted()).toEqual(['shared-card', 'shared-phone']);
    expect(flags.every((f) => f.other_id === mila.id)).toBe(true);
    const customerSees = await runAs(
      theo.actor,
      (ctx) => db(ctx).$queryRaw<unknown[]>`SELECT * FROM app_user_flags(ARRAY[${ezra.id}::uuid])`,
    );
    expect(customerSees).toEqual([]);

    // S4: the demo admin reads the real banned account through the masking rule, with no link.
    await migrator.user.update({ where: { id: sample.id }, data: { phone: '+16175550144' } });
    const demoSees = await runAs(
      demoAdmin.actor,
      (ctx) =>
        db(ctx).$queryRaw<{ other_id: string | null; other_name: string }[]>`
        SELECT other_id::text, other_name FROM app_user_flags(ARRAY[${sample.id}::uuid])`,
    );
    const milaName = (await migrator.user.findUniqueOrThrow({ where: { id: mila.id } })).name;
    expect(demoSees.length).toBeGreaterThan(0);
    expect(demoSees.every((row) => row.other_id === null && row.other_name !== milaName)).toBe(
      true,
    );
  });
});

describe('the security gate fixes (S2, S6)', () => {
  it('refuses a role change from anyone but the table owner, with or without a context (S2)', async () => {
    const app = new PrismaClient({
      adapter: new PrismaPg({ connectionString: inject('databaseUrl') }),
    });
    try {
      const target = await person('customer');
      // The auth library's own writes run with no request context.
      await expect(
        app.$executeRaw`UPDATE users SET role = 'admin' WHERE id = ${target.id}::uuid`,
      ).rejects.toThrow(/a role changes only through its own step/);
      // The platform's context is refused too: role changes go through the definer functions.
      await expect(
        app.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.role', 'system', true)`;
          await tx.$executeRaw`UPDATE users SET role = 'admin' WHERE id = ${target.id}::uuid`;
        }),
      ).rejects.toThrow(/a role changes only through its own step/);
      expect((await migrator.user.findUniqueOrThrow({ where: { id: target.id } })).role).toBe(
        'customer',
      );
    } finally {
      await app.$disconnect();
    }
  });

  it("leaves a banned author's rating out of the courier's own summary (S6, X4.1)", async () => {
    const courier = await person('partner');
    const partner = await migrator.deliveryPartner.create({
      data: {
        userId: courier.id,
        status: 'APPROVED',
        vehicleType: 'SCOOTER',
        approvedAt: new Date(),
        welcomedAt: new Date(),
      },
      select: { id: true },
    });
    const customer = await person('customer');
    const hourAgo = new Date(Date.now() - 3_600_000);
    for (let i = 0; i < 6; i += 1) {
      const order = await migrator.order.create({
        data: {
          number: `R-${Date.now()}-${i}`,
          userId: customer.id,
          status: 'DELIVERED',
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
          deliveredAt: hourAgo,
        },
        select: { id: true },
      });
      await migrator.partnerRating.create({
        data: {
          userId: customer.id,
          partnerId: partner.id,
          orderId: order.id,
          rating: i === 0 ? 1 : 5,
          tags: [],
          authorBanned: i === 0,
          createdAt: hourAgo,
        },
      });
    }
    const summary = await runAs(
      courier.actor,
      (ctx) =>
        db(ctx).$queryRaw<{ r: { count: number; average: number | null } }[]>`
        SELECT app_my_rating_summary(app_now(), app_now() - interval '30 days') AS r`,
    );
    expect(summary[0]?.r).toMatchObject({ count: 5, average: 5 });
  });
});
