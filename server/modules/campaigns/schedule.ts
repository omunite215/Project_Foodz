import 'server-only';
import { runAsSystem } from '@/server/db/context';
import { logger } from '@/server/logger';
import { audit } from '@/server/modules/audit/service';
import { inTurn } from '@/server/modules/promotions/in-turn';
import { promotionsTimings } from '@/server/modules/promotions/timings';
import { redis } from '@/server/redis';
import { announceCampaign } from './live';
import * as repo from './repo';

/*
 * Starting and ending on time (contract §7). Each step runs one system transaction through a
 * database function that acts only for the schedule version it was given, so a moved schedule
 * leaves the old sleeper with nothing to do and a replayed event changes nothing. The storefront
 * never waits for these: it decides from the instants; the steps make the cache and the staff
 * screens follow the clock.
 */

export type StepResult = 'done' | 'stale' | 'not-due' | 'nothing';

const NOT_DUE_RETRY_MS = 5_000;

async function step(
  kind: 'start' | 'end',
  campaignId: string,
  version: number,
): Promise<StepResult> {
  const box: { outcome: repo.Outcome | null } = { outcome: null };
  await runAsSystem(`campaign ${kind}`, async (ctx) => {
    const outcome =
      kind === 'start'
        ? await repo.startCampaign(ctx, campaignId, version)
        : await repo.endCampaign(ctx, campaignId, version);
    box.outcome = outcome;
    if (outcome.outcome !== 'done') return;
    await audit(ctx, {
      action: kind === 'start' ? 'campaign.started' : 'campaign.ended',
      targetType: 'campaign',
      targetId: campaignId,
      data: {
        scheduleVersion: version,
        version: typeof outcome.version === 'number' ? outcome.version : null,
        ...(kind === 'end' && { how: 'SCHEDULED' }),
      },
    });
  });
  const outcome = box.outcome?.outcome;
  if (outcome === 'done') {
    await announceCampaign(
      {
        id: campaignId,
        kind: kind === 'start' ? 'started' : 'ended',
        version: Number(box.outcome?.version ?? 1),
      },
      { where: 'anywhere' },
    );
    return 'done';
  }
  if (outcome === 'stale' || outcome === 'not-due') return outcome;
  if (outcome === 'not-allowed') logger.error({ campaignId }, 'campaign step refused the platform');
  return 'nothing';
}

/**
 * A step, tried once more 5 seconds later when the job's clock ran ahead of the database's
 * (F11 411f6e2's lesson); the sweep covers anything left.
 */
async function stepWithRetry(
  kind: 'start' | 'end',
  campaignId: string,
  version: number,
  wait: (ms: number) => Promise<unknown> = (ms) =>
    new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<StepResult> {
  const first = await step(kind, campaignId, version);
  if (first !== 'not-due') return first;
  await wait(NOT_DUE_RETRY_MS);
  return step(kind, campaignId, version);
}

export const startStep = (
  campaignId: string,
  version: number,
  wait?: (ms: number) => Promise<unknown>,
) => stepWithRetry('start', campaignId, version, wait);

export const endStep = (
  campaignId: string,
  version: number,
  wait?: (ms: number) => Promise<unknown>,
) => stepWithRetry('end', campaignId, version, wait);

const SWEEP_KEY = 'campaigns:sweep';

/**
 * Every minute, working once per `CAMPAIGN_SWEEP_SECONDS` (a Redis gate; a Redis outage lets it
 * run): records missed starts and ends with each campaign's current version, one at a time. A
 * start missed until after the end records only the end.
 */
export async function sweepCampaigns(
  now = new Date(),
  options: { force?: boolean } = {},
): Promise<{ started: number; ended: number } | null> {
  if (!options.force) {
    const seconds = Math.max(5, promotionsTimings().sweepSeconds);
    const free = await redis
      .set(SWEEP_KEY, now.toISOString(), 'EX', Math.max(1, seconds - 5), 'NX')
      .catch(() => 'OK');
    if (free !== 'OK') return null;
  }
  const due = await runAsSystem('campaign sweep', (ctx) => repo.findDue(ctx));
  const results = await inTurn(due, async (row) => {
    try {
      return { step: row.step, result: await step(row.step, row.id, row.schedule_version) };
    } catch (error) {
      logger.error(
        { err: error, campaignId: row.id, step: row.step },
        'campaign sweep step failed',
      );
      return { step: row.step, result: 'nothing' as StepResult };
    }
  });
  const started = results.filter((r) => r.step === 'start' && r.result === 'done').length;
  const ended = results.filter((r) => r.step === 'end' && r.result === 'done').length;
  if (started + ended > 0) {
    logger.warn(
      { alert: 'campaign-sweep-caught', started, ended },
      'the campaign sweep caught missed steps',
    );
  }
  return { started, ended };
}
