import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Role } from '@/server/auth/roles';
import { db } from '@/server/db/client';
import { type Actor, runAs, runAsSystem } from '@/server/db/context';
import { PrismaClient } from '@/server/db/generated/client';
import { insertAuditEntry } from '@/server/modules/audit/repo';
import { findWithdrawal } from '@/server/modules/partners/repo';
import { attemptDays, signInAttempts } from '@/server/modules/users/repo';

/*
 * F18 §21.8: the audit log at the database. Row-level security per role with the service
 * bypassed, the add policy, the fill trigger's clock, the no-change trigger, the read-only role,
 * the readers other features moved onto functions, and the cleanup's lines.
 */

let migrator: PrismaClient;
let readonly: PrismaClient;
const DENIED = /permission denied|insufficient_privilege|42501|can't be changed/i;
const tag = `f18-${uuid().slice(-8)}`;

interface Person {
  id: string;
  actor: Actor;
}

async function person(
  role: Role,
  options: { twoFactor?: boolean; demo?: boolean; sample?: boolean; banned?: boolean } = {},
): Promise<Person> {
  const id = uuid();
  await migrator.user.create({
    data: {
      id,
      name: `${role} ${id.slice(-6)}`,
      email: `${role}-${id}@test.dev`,
      role,
      isDemo: options.demo ?? false,
      isSample: options.sample ?? false,
      banned: options.banned ?? false,
      twoFactorEnabled: options.twoFactor ?? role !== 'customer',
      emailVerified: true,
    },
  });
  return { id, actor: { kind: 'user', userId: id, role, isDemo: options.demo ?? false } };
}

/** Writes one entry as the person, through the app's own writer. */
const write = (who: Person, action: string, target?: string) =>
  runAs(who.actor, (ctx) =>
    insertAuditEntry(ctx, {
      action: `${tag}.${action}`,
      targetType: 'user',
      targetId: target ?? who.id,
      ip: '203.0.113.9',
      userAgent: 'Test browser',
    }),
  );

/** The entries of this file the actor can read, by actor id. */
const visible = (actor: Actor) =>
  runAs(
    actor,
    (ctx) =>
      db(ctx).$queryRaw<{ actorId: string | null; action: string }[]>`
      SELECT actor_id::text AS "actorId", action FROM audit_logs WHERE action LIKE ${`${tag}.%`}`,
  );

let customer: Person;
let other: Person;
let partner: Person;
let kitchen: Person;
let support: Person;
let editor: Person;
let admin: Person;
let demoAdmin: Person;
let sample: Person;
let bannedAdmin: Person;
let noTwoFactorAdmin: Person;

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  const url = new URL(inject('migratorUrl'));
  url.username = 'foodz_readonly';
  url.password = 'test-readonly';
  readonly = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });

  customer = await person('customer');
  other = await person('customer');
  partner = await person('partner');
  kitchen = await person('kitchen');
  support = await person('support');
  editor = await person('content_editor');
  admin = await person('admin');
  demoAdmin = await person('admin', { demo: true, twoFactor: false });
  sample = await person('customer', { sample: true });
  bannedAdmin = await person('admin', { banned: true });
  noTwoFactorAdmin = await person('admin', { twoFactor: false });

  for (const who of [customer, other, partner, kitchen, support, editor, admin, bannedAdmin]) {
    // oxlint-disable-next-line no-await-in-loop -- one fixture at a time
    await write(who, 'own');
  }
  await write(noTwoFactorAdmin, 'own');
  // An admin's entry about the sample account: the demo admin may read it.
  await write(admin, 'about-sample', sample.id);
  await write(demoAdmin, 'own');
});

afterAll(async () => {
  await migrator.$disconnect();
  await readonly.$disconnect();
});

describe('who reads the log', () => {
  it.each([
    ['a customer', () => customer],
    ['a partner', () => partner],
    ['the kitchen', () => kitchen],
    ['support', () => support],
    ['a content editor', () => editor],
    ['a banned admin', () => bannedAdmin],
    ['an admin without two-factor', () => noTwoFactorAdmin],
  ])('%s reads only their own entries', async (_label, who) => {
    const me = who();
    const rows = await visible(me.actor);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.actorId === me.id)).toBe(true);
  });

  it('a real admin and the system read every entry', async () => {
    const all = await migrator.auditLog.count({ where: { action: { startsWith: `${tag}.` } } });
    expect(await visible(admin.actor)).toHaveLength(all);
    expect(await visible({ kind: 'system', reason: 'audit test' })).toHaveLength(all);
  });

  it('the demo admin reads demo-visible entries only', async () => {
    const rows = await visible(demoAdmin.actor);
    const actions = rows.map((row) => row.action).toSorted();
    expect(actions).toEqual([`${tag}.about-sample`, `${tag}.own`]);
    expect(rows.find((row) => row.action === `${tag}.own`)?.actorId).toBe(demoAdmin.id);
  });

  it('a signed-out session reads nothing', async () => {
    expect(await visible({ kind: 'anonymous' })).toHaveLength(0);
  });

  it('the read-only role is refused', async () => {
    await expect(readonly.$queryRawUnsafe('SELECT count(*) FROM audit_logs')).rejects.toThrow(
      DENIED,
    );
  });
});

describe('network details', () => {
  it("nobody but a real admin reaches another person's entry, so its network address", async () => {
    for (const who of [customer, partner, kitchen, support, editor, demoAdmin]) {
      // oxlint-disable-next-line no-await-in-loop -- one role at a time
      const rows = await runAs(
        who.actor,
        (ctx) =>
          db(ctx).$queryRaw<{ ip: string | null; action: string }[]>`
          SELECT ip, action FROM audit_logs
          WHERE action LIKE ${`${tag}.%`} AND actor_id IS DISTINCT FROM ${who.id}::uuid`,
      );
      // The demo admin's one other row is the entry about the sample account, by design.
      const expected = who === demoAdmin ? [`${tag}.about-sample`] : [];
      expect(rows.map((row) => row.action)).toEqual(expected);
    }
  });

  it('an unknown address is stored as NULL, and the database refuses the text "unknown"', async () => {
    await runAs(customer.actor, (ctx) =>
      insertAuditEntry(ctx, {
        action: `${tag}.unknown-ip`,
        targetType: 'user',
        targetId: customer.id,
        ip: 'unknown',
      }),
    );
    const row = await migrator.auditLog.findFirstOrThrow({
      where: { action: `${tag}.unknown-ip` },
    });
    expect(row.ip).toBeNull();
    await expect(
      runAs(
        customer.actor,
        (ctx) =>
          db(ctx).$executeRaw`
          INSERT INTO audit_logs (actor_id, actor_role, action, target_type, ip)
          VALUES (${customer.id}::uuid, 'customer', ${`${tag}.raw`}, 'user', 'unknown')`,
      ),
    ).rejects.toThrow(/audit_logs_ip_known|check constraint/i);
  });
});

describe('adding entries', () => {
  it("refuses an entry in another person's name or role", async () => {
    await expect(
      runAs(
        customer.actor,
        (ctx) =>
          db(ctx).$executeRaw`
          INSERT INTO audit_logs (actor_id, actor_role, action, target_type)
          VALUES (${other.id}::uuid, 'customer', ${`${tag}.forged`}, 'user')`,
      ),
    ).rejects.toThrow(/row-level security|permission denied/i);
    await expect(
      runAs(
        customer.actor,
        (ctx) =>
          db(ctx).$executeRaw`
          INSERT INTO audit_logs (actor_id, actor_role, action, target_type)
          VALUES (${customer.id}::uuid, 'admin', ${`${tag}.forged`}, 'user')`,
      ),
    ).rejects.toThrow(/row-level security|permission denied/i);
    await expect(
      runAs(
        { kind: 'anonymous' },
        (ctx) =>
          db(ctx).$executeRaw`
          INSERT INTO audit_logs (actor_id, actor_role, action, target_type)
          VALUES (${customer.id}::uuid, 'anonymous', ${`${tag}.forged`}, 'user')`,
      ),
    ).rejects.toThrow(/row-level security|permission denied/i);
  });

  it('a signed-out session can add its own entry without reading it back', async () => {
    await runAs({ kind: 'anonymous' }, (ctx) =>
      insertAuditEntry(ctx, { action: `${tag}.anonymous`, targetType: 'user' }),
    );
    const row = await migrator.auditLog.findFirstOrThrow({
      where: { action: `${tag}.anonymous` },
    });
    expect(row.actorRole).toBe('anonymous');
    expect(row.actorId).toBeNull();
  });

  it('replaces a back-dated time with the database clock and fills the subject and demo marks', async () => {
    const before = Date.now();
    await runAs(
      admin.actor,
      (ctx) =>
        db(ctx).$executeRaw`
        INSERT INTO audit_logs (actor_id, actor_role, action, target_type, target_id, created_at, demo_visible, is_demo)
        VALUES (${admin.id}::uuid, 'admin', ${`${tag}.backdated`}, 'user', ${sample.id}, '2020-01-01', false, true)`,
    );
    const row = await migrator.auditLog.findFirstOrThrow({
      where: { action: `${tag}.backdated` },
    });
    expect(row.createdAt.getTime()).toBeGreaterThan(before - 60_000);
    expect(row.subjectId).toBe(sample.id);
    expect(row.demoVisible).toBe(true);
    expect(row.isDemo).toBe(false);
  });

  it("marks a demo session's entry as demo", async () => {
    const row = await migrator.auditLog.findFirstOrThrow({
      where: { action: `${tag}.own`, actorId: demoAdmin.id },
    });
    expect(row.isDemo).toBe(true);
    expect(row.demoVisible).toBe(true);
  });
});

describe('nothing changes an entry', () => {
  const statements: [string, (id: bigint) => string][] = [
    ['UPDATE', (id) => `UPDATE audit_logs SET action = 'changed' WHERE id = ${id}`],
    ['DELETE', (id) => `DELETE FROM audit_logs WHERE id = ${id}`],
    ['TRUNCATE', () => 'TRUNCATE audit_logs'],
  ];
  it.each(statements)(
    '%s fails for the app and for the owner without the flag',
    async (_l, sql) => {
      const row = await migrator.auditLog.findFirstOrThrow({ where: { action: `${tag}.own` } });
      await expect(
        runAsSystem('tamper', (ctx) => db(ctx).$executeRawUnsafe(sql(row.id))),
      ).rejects.toThrow(DENIED);
      await expect(migrator.$executeRawUnsafe(sql(row.id))).rejects.toThrow(DENIED);
    },
  );

  it('the cleanup flag set by the app changes nothing', async () => {
    const row = await migrator.auditLog.findFirstOrThrow({ where: { action: `${tag}.own` } });
    await expect(
      runAsSystem('tamper', async (ctx) => {
        await db(ctx).$executeRaw`SELECT set_config('foodz.audit_cleanup', 'on', true)`;
        await db(ctx).$executeRawUnsafe(`DELETE FROM audit_logs WHERE id = ${row.id}`);
      }),
    ).rejects.toThrow(DENIED);
  });
});

describe('readers moved onto functions (§7.3)', () => {
  it('the withdrawal check reads the same for support and admin, and nothing for others', async () => {
    const partnerId = uuid();
    await migrator.$executeRaw`
      INSERT INTO audit_logs (actor_id, actor_role, action, target_type, target_id, data, created_at)
      VALUES (${customer.id}::uuid, 'customer', 'partner.withdrawn', 'partner', ${partnerId},
        ${JSON.stringify({ step: 'documents' })}::jsonb, timezone('UTC', now()) - interval '1 hour')`;
    const since = new Date(Date.now() - 24 * 3_600_000);
    for (const who of [support, admin]) {
      // oxlint-disable-next-line no-await-in-loop -- one role at a time
      const found = await runAs(who.actor, (ctx) => findWithdrawal(ctx, partnerId, since));
      expect(found?.data).toEqual({ step: 'documents' });
    }
    expect(await runAs(customer.actor, (ctx) => findWithdrawal(ctx, partnerId, since))).toBeNull();
    expect(await runAs(demoAdmin.actor, (ctx) => findWithdrawal(ctx, partnerId, since))).toBeNull();
  });

  it('suspended sign-in attempts read the same through the functions, inside 13 months', async () => {
    const target = await person('customer', { banned: true });
    const insert = (age: string) =>
      migrator.$executeRawUnsafe(`
      INSERT INTO audit_logs (actor_role, action, target_type, target_id, data, created_at)
      VALUES ('anonymous', 'auth.sign-in-failed', 'user', '${target.id}', '{"reason":"suspended"}',
        timezone('UTC', now()) - interval '${age}')`);
    await insert('2 hours');
    await insert('3 days');
    await insert('14 months');
    const since = new Date(Date.now() - 30 * 86_400_000);
    for (const who of [support, admin]) {
      // oxlint-disable-next-line no-await-in-loop -- one role at a time
      const attempts = await runAs(who.actor, (ctx) => signInAttempts(ctx, target.id, since));
      expect(attempts.count).toBe(2);
      // oxlint-disable-next-line no-await-in-loop -- one role at a time
      const days = await runAs(who.actor, (ctx) => attemptDays(ctx, target.id));
      expect(days.reduce((sum, day) => sum + day.count, 0)).toBe(2);
    }
    const none = await runAs(customer.actor, (ctx) => signInAttempts(ctx, target.id, since));
    expect(none.count).toBe(0);
    expect(await runAs(kitchen.actor, (ctx) => attemptDays(ctx, target.id))).toHaveLength(0);
  });
});

describe('the lines and the cleanup (§1.6, §7.4)', () => {
  it('computes the floors in store time, month ends clamped', async () => {
    const rows = await migrator.$queryRaw<{ floor: Date; clamp: Date; network: Date }[]>`
      SELECT app_audit_floor('2027-01-12T17:00:00Z') AS floor,
             app_audit_floor('2027-03-31T16:00:00Z') AS clamp,
             app_audit_network_floor('2027-01-13T17:00:00Z') AS network`;
    expect(rows[0]?.floor.toISOString()).toBe('2025-12-12T05:00:00.000Z');
    expect(rows[0]?.clamp.toISOString()).toBe('2026-02-28T05:00:00.000Z');
    expect(rows[0]?.network.toISOString()).toBe('2026-10-15T04:00:00.000Z');
  });

  it('only the system runs the cleanup', async () => {
    await expect(
      runAs(admin.actor, (ctx) => db(ctx).$queryRaw`SELECT * FROM app_audit_retention(now(), 10)`),
    ).rejects.toThrow(DENIED);
  });

  it('removes entries past 13 months, clears network details past 90 days, and a rerun finds nothing', async () => {
    const old = `${tag}.old`;
    const aged = `${tag}.aged`;
    await migrator.$executeRawUnsafe(`
      INSERT INTO audit_logs (actor_role, action, target_type, created_at)
      VALUES ('system', '${old}', 'test', timezone('UTC', now()) - interval '14 months')`);
    await migrator.$executeRawUnsafe(`
      INSERT INTO audit_logs (actor_role, action, target_type, ip, user_agent, created_at)
      VALUES ('system', '${aged}', 'test', '198.51.100.7', 'Old browser', timezone('UTC', now()) - interval '100 days')`);
    // A caller can't move the clock forward: asking as of next year acts as of now.
    const first = await runAsSystem(
      'audit-retention test',
      (ctx) =>
        db(ctx).$queryRaw<{ removed: number; cleared: number }[]>`
        SELECT removed, cleared FROM app_audit_retention(now() + interval '1 year', 5000)`,
    );
    expect(first[0]?.removed).toBeGreaterThanOrEqual(1);
    expect(first[0]?.cleared).toBeGreaterThanOrEqual(1);
    expect(await migrator.auditLog.count({ where: { action: old } })).toBe(0);
    const cleared = await migrator.auditLog.findFirstOrThrow({ where: { action: aged } });
    expect(cleared.ip).toBeNull();
    expect(cleared.userAgent).toBeNull();
    // Entries inside the lines are untouched.
    expect(await migrator.auditLog.count({ where: { action: `${tag}.own` } })).toBeGreaterThan(0);
    const again = await runAsSystem(
      'audit-retention test',
      (ctx) =>
        db(ctx).$queryRaw<{ removed: number; cleared: number }[]>`
        SELECT removed, cleared FROM app_audit_retention(now(), 5000)`,
    );
    expect(again[0]).toEqual({ removed: 0, cleared: 0 });
  });
});
