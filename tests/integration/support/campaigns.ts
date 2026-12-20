import type { PrismaClient } from '@/server/db/generated/client';

/*
 * The integration suites share one database. A suite that makes campaigns reads the ids there
 * are when it starts and removes the rest when it ends, so its live campaigns never reach the
 * storefront another suite checks.
 */

export async function campaignIdsNow(migrator: PrismaClient): Promise<string[]> {
  const rows = await migrator.campaign.findMany({ select: { id: true } });
  return rows.map((row) => row.id);
}

/** Deletes every campaign not in `kept`, published ones too (the seed's own switch). */
export async function clearCampaignsSince(migrator: PrismaClient, kept: readonly string[]) {
  await migrator.$transaction([
    migrator.$executeRaw`SELECT set_config('foodz.seed_clear', 'on', true)`,
    migrator.$executeRaw`DELETE FROM campaigns WHERE NOT (id = ANY (${[...kept]}::uuid[]))`,
  ]);
}
