import type { PrismaClient } from '@/server/db/generated/client';

/**
 * A digits-only order number that no other fixture or real order holds: the next value of the
 * orders' own sequence, lifted into the range a suite uses (6_000_000, 7_000_000, ...). Suites
 * run side by side on one database, so random picks from a shared range can collide.
 */
export async function fixtureOrderNumber(migrator: PrismaClient, base: number) {
  const [row] = await migrator.$queryRaw<{ n: bigint }[]>`SELECT nextval('order_number_seq') AS n`;
  if (!row) throw new Error('order_number_seq gave no value');
  return String(base + Number(row.n));
}
