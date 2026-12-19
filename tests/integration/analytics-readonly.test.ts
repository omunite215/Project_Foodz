import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { PrismaClient } from '@/server/db/generated/client';

/*
 * F16 §16.5 (brief §4, 120100): `foodz_readonly` connects and knows who is asking, and reads
 * nothing else. Every table, view and definer function is enumerated from the catalogue, so a
 * later migration that grants it something, or forgets `REVOKE … FROM PUBLIC` on a definer
 * function, fails here.
 */

const DENIED = /permission denied|42501/i;

let migrator: PrismaClient;
let readonly: PrismaClient;

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

beforeAll(() => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  readonly = new PrismaClient({
    adapter: new PrismaPg({
      connectionString: inject('databaseUrl').replace(
        'foodz_app:test-app',
        'foodz_readonly:test-readonly',
      ),
    }),
  });
});

afterAll(async () => {
  await migrator.$executeRawUnsafe('DROP TABLE IF EXISTS analytics_probe');
  await Promise.all([migrator.$disconnect(), readonly.$disconnect()]);
});

describe('foodz_readonly after the curated migration', () => {
  it('connects and runs only the three who-is-asking functions', async () => {
    const rows = await readonly.$queryRaw<{ role: string | null; demo: boolean }[]>`
      SELECT app_role() AS role, app_is_demo() AS demo`;
    expect(rows).toHaveLength(1);
    await expect(readonly.$queryRaw`SELECT app_user_id()`).resolves.toBeDefined();
  });

  it.each([
    'users',
    'orders',
    'order_items',
    'refund_payments',
    'coupons',
    'coupon_redemptions',
    'coupon_use_directory',
    'deliveries',
    'audit_logs',
    'analytics_order_facts',
  ])('is refused on %s', async (table) => {
    await expect(
      readonly.$queryRawUnsafe(`SELECT 1 FROM ${quoted(table)} LIMIT 1`),
    ).rejects.toThrow(DENIED);
  });

  it('is refused on every table and view in public', async () => {
    const relations = await migrator.$queryRaw<{ name: string }[]>`
      SELECT c.relname AS name
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v', 'm', 'p', 'f')
        AND c.relname NOT IN ('spatial_ref_sys', 'geography_columns', 'geometry_columns')
      ORDER BY 1`;
    expect(relations.length).toBeGreaterThan(40);
    const readable = await migrator.$queryRaw<{ name: string }[]>`
      SELECT c.relname AS name
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v', 'm', 'p', 'f')
        AND c.relname NOT IN ('spatial_ref_sys', 'geography_columns', 'geometry_columns')
        AND (has_table_privilege('foodz_readonly', c.oid, 'SELECT')
          OR has_any_column_privilege('foodz_readonly', c.oid, 'SELECT'))`;
    expect(readable.map((row) => row.name)).toEqual([]);
    // And for real, on a few of them, through the connection itself.
    for (const { name } of relations.slice(0, 8)) {
      await expect(
        readonly.$queryRawUnsafe(`SELECT 1 FROM ${quoted(name)} LIMIT 1`),
      ).rejects.toThrow(DENIED);
    }
  });

  it('is refused on a table created after the migrations', async () => {
    await migrator.$executeRawUnsafe(
      'CREATE TABLE IF NOT EXISTS analytics_probe (id int PRIMARY KEY, secret text)',
    );
    await migrator.$executeRawUnsafe(
      "INSERT INTO analytics_probe VALUES (1, 'x') ON CONFLICT DO NOTHING",
    );
    await expect(readonly.$queryRawUnsafe('SELECT * FROM analytics_probe')).rejects.toThrow(DENIED);
  });

  it('runs no SECURITY DEFINER function in public', async () => {
    const runnable = await migrator.$queryRaw<{ sig: string }[]>`
      SELECT p.oid::regprocedure::text AS sig
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.prosecdef
        AND has_function_privilege('foodz_readonly', p.oid, 'EXECUTE')`;
    expect(runnable.map((row) => row.sig)).toEqual([]);
    await expect(readonly.$queryRaw`SELECT app_shown_to_demo(gen_random_uuid())`).rejects.toThrow(
      DENIED,
    );
    await expect(readonly.$queryRaw`SELECT app_store_zone()`).rejects.toThrow(DENIED);
  });

  it('writes nothing and takes no number from a sequence', async () => {
    await expect(
      readonly.$executeRawUnsafe("UPDATE users SET name = 'x' WHERE false"),
    ).rejects.toThrow(DENIED);
    await expect(readonly.$executeRawUnsafe('DELETE FROM orders WHERE false')).rejects.toThrow(
      DENIED,
    );
    await expect(
      readonly.$executeRawUnsafe("INSERT INTO audit_logs (action) VALUES ('x')"),
    ).rejects.toThrow(DENIED);
    await expect(readonly.$queryRawUnsafe("SELECT nextval('order_number_seq')")).rejects.toThrow(
      DENIED,
    );
  });

  it('keeps the app its definer functions', async () => {
    const lost = await migrator.$queryRaw<{ sig: string }[]>`
      SELECT p.oid::regprocedure::text AS sig
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.prosecdef
        AND p.proname IN ('app_shown_to_demo', 'app_store_zone', 'app_user_is_demo', 'app_can_see_order')
        AND NOT has_function_privilege('foodz_app', p.oid, 'EXECUTE')`;
    expect(lost).toEqual([]);
  });
});
