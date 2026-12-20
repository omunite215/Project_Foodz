import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Role } from '@/server/auth/roles';
import { db } from '@/server/db/client';
import { type Actor, runAs, runAsSystem } from '@/server/db/context';
import { PrismaClient } from '@/server/db/generated/client';
import { campaignIdsNow, clearCampaignsSince } from './support/campaigns';
import { addDish, hideDish, removeDishes } from './support/menu-states';

/*
 * F12's tables, views and functions against the real database (contract §21): row-level security
 * and grants for every role with the service bypassed, the definer functions' refusals, replays
 * and stale answers, the delete guard, the append-only history and the used-up note.
 */

let migrator: PrismaClient;
let readonly: PrismaClient;
const DENIED = /permission denied|insufficient_privilege|row-level security/i;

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

async function person(role: Role, options: { demo?: boolean; sample?: boolean } = {}) {
  const id = uuid();
  await migrator.user.create({
    data: {
      id,
      name: `${role} ${id.slice(-6)}`,
      email: `${role}-${id}@test.dev`,
      role,
      isDemo: options.demo ?? false,
      isSample: options.sample ?? false,
      twoFactorEnabled: role !== 'customer',
      emailVerified: true,
    },
  });
  return { id, actor: as(id, role, options.demo ?? false) } satisfies Person;
}

type Outcome = Record<string, unknown> & { outcome: string };

const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
const HOUR = 3_600_000;

const saveCampaign = (actor: Actor, payload: Record<string, unknown>) =>
  runAs(actor, async (ctx) => {
    const rows = await db(ctx).$queryRaw<
      { r: Outcome }[]
    >`SELECT app_save_campaign(${JSON.stringify(payload)}::jsonb) AS r`;
    return rows[0]?.r as Outcome;
  });

const saveCoupon = (actor: Actor, payload: Record<string, unknown>) =>
  runAs(actor, async (ctx) => {
    const rows = await db(ctx).$queryRaw<
      { r: Outcome }[]
    >`SELECT app_save_coupon(${JSON.stringify(payload)}::jsonb) AS r`;
    return rows[0]?.r as Outcome;
  });

const quick = (actor: Actor, id: string, action: string, key = uuid()) =>
  runAs(actor, async (ctx) => {
    const rows = await db(ctx).$queryRaw<
      { r: Outcome }[]
    >`SELECT app_campaign_quick(${id}::uuid, ${action}, ${key}::uuid, 10) AS r`;
    return rows[0]?.r as Outcome;
  });

function draftPayload(extra: Record<string, unknown> = {}) {
  return {
    newId: uuid(),
    key: uuid(),
    mode: 'draft',
    placement: 'HOME_CAROUSEL',
    title: 'Noodle night',
    subtitle: null,
    couponId: null,
    dishIds: [dishId],
    imageUploadId: null,
    imageUrl: null,
    imageAlt: null,
    imageDecorative: false,
    ctaLabel: null,
    ctaHref: null,
    startKind: null,
    startsAt: null,
    endsAt: null,
    order: null,
    ...extra,
  };
}

const scheduled = (extra: Record<string, unknown> = {}) =>
  draftPayload({
    mode: 'schedule',
    startKind: 'at',
    startsAt: iso(HOUR),
    endsAt: iso(5 * HOUR),
    ...extra,
  });

function couponPayload(extra: Record<string, unknown> = {}) {
  return {
    newId: uuid(),
    key: uuid(),
    code: `T${uuid().replaceAll('-', '').slice(-10).toUpperCase()}`,
    description: 'Ten percent off',
    type: 'PERCENT',
    value: 10,
    maxDiscountCents: null,
    cuisines: [],
    minSubtotalCents: 0,
    firstOrderOnly: false,
    usageLimit: null,
    perUserLimit: null,
    startKind: 'now',
    startsAt: null,
    endsAt: null,
    on: true,
    stepUp: 'entered',
    ...extra,
  };
}

let daniel: Person;
let taylor: Person;
let morgan: Person;
let alex: Person;
let mila: Person;
let demoAdmin: Person;
let sample: Person;
let dishId: string;
let creditId: string;
let sampleCreditId: string;
let liveId: string;
let draftId: string;
let pausedId: string;
let publicCouponId: string;
let keptCampaigns: string[] = [];

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  const url = new URL(inject('migratorUrl'));
  url.username = 'foodz_readonly';
  url.password = 'test-readonly';
  readonly = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });
  keptCampaigns = await campaignIdsNow(migrator);
  daniel = await person('admin');
  taylor = await person('content_editor');
  morgan = await person('support');
  alex = await person('kitchen');
  mila = await person('customer');
  demoAdmin = await person('admin', { demo: true });
  sample = await person('customer', { sample: true });
  const dish = await migrator.menuItem.create({
    data: {
      slug: `promo-dish-${uuid().slice(-8)}`,
      title: 'Promo dish',
      description: 'For the promotions suite',
      cuisine: 'THAI',
      priceCents: 1200,
      // On the menu (F12.5): a campaign features only dishes that are.
      publishedAt: new Date(),
      onMenuSince: new Date(),
    },
    select: { id: true },
  });
  dishId = dish.id;
  creditId = uuid();
  sampleCreditId = uuid();
  await migrator.coupon.createMany({
    data: [
      {
        id: creditId,
        code: `CREDIT-${uuid().slice(-8).toUpperCase()}`,
        type: 'FIXED',
        value: 800,
        ownerUserId: mila.id,
        isStoreCredit: true,
      },
      {
        id: sampleCreditId,
        code: `CREDIT-${uuid().slice(-8).toUpperCase()}`,
        type: 'FIXED',
        value: 500,
        ownerUserId: sample.id,
        isStoreCredit: true,
      },
    ],
  });
  const coupon = await saveCoupon(daniel.actor, couponPayload());
  publicCouponId = String(coupon.couponId);

  const live = await saveCampaign(
    taylor.actor,
    draftPayload({ mode: 'live-now', startKind: 'now', endsAt: iso(5 * HOUR) }),
  );
  liveId = String(live.campaignId);
  const draft = await saveCampaign(taylor.actor, draftPayload({ title: 'Lunar New Year feast' }));
  draftId = String(draft.campaignId);
  const paused = await saveCampaign(taylor.actor, scheduled({ title: 'Paused soon' }));
  pausedId = String(paused.campaignId);
  const pause = await quick(taylor.actor, pausedId, 'pause');
  if (pause.outcome !== 'done') throw new Error(`pause: ${pause.outcome}`);
});

afterAll(async () => {
  await clearCampaignsSince(migrator, keptCampaigns);
  await migrator.menuItem.delete({ where: { id: dishId } });
  await migrator.$disconnect();
  await readonly.$disconnect();
});

const historyCount = (actor: Actor, table: 'campaignVersion' | 'campaignEvent' | 'couponEvent') =>
  runAs(actor, (ctx) =>
    table === 'campaignVersion'
      ? db(ctx).campaignVersion.count({
          where: { campaignId: { in: [liveId, draftId, pausedId] } },
        })
      : table === 'campaignEvent'
        ? db(ctx).campaignEvent.count({ where: { campaignId: { in: [liveId, pausedId] } } })
        : db(ctx).couponEvent.count({ where: { couponId: publicCouponId } }),
  );

const attempt = (
  actor: Actor,
  work: (ctx: Parameters<Parameters<typeof runAs>[1]>[0]) => Promise<unknown>,
) => runAs(actor, work);

const credits = (actor: Actor) =>
  runAs(
    actor,
    (ctx) => db(ctx).$queryRaw<{ coupon_id: string; masked: boolean; customer_name: string }[]>`
      SELECT coupon_id::text, masked, customer_name FROM store_credit_directory
      WHERE coupon_id = ANY (${[creditId, sampleCreditId]}::uuid[]) ORDER BY cents`,
  );

const startStep = (actor: Actor, version: number) =>
  runAs(actor, async (ctx) => {
    const rows = await db(ctx).$queryRaw<
      { r: Outcome }[]
    >`SELECT app_campaign_start(${pausedId}::uuid, ${version}) AS r`;
    return rows[0]?.r as Outcome;
  });

// ------------------------------------------------------------------ reading

const campaignIdsSeenBy = (actor: Actor) =>
  runAs(actor, async (ctx) =>
    (
      await db(ctx).campaign.findMany({
        where: { id: { in: [liveId, draftId, pausedId] } },
        select: { id: true },
      })
    ).map((row) => row.id),
  );

describe('campaigns under row-level security', () => {
  it('shows a visitor, a customer and the kitchen only the live campaign', async () => {
    for (const actor of [{ kind: 'anonymous' } as const, mila.actor, alex.actor]) {
      expect(await campaignIdsSeenBy(actor)).toEqual([liveId]);
    }
  });

  it('shows staff who handle campaigns or codes every campaign', async () => {
    for (const actor of [taylor.actor, daniel.actor, morgan.actor, demoAdmin.actor]) {
      expect((await campaignIdsSeenBy(actor)).toSorted()).toEqual(
        [liveId, draftId, pausedId].toSorted(),
      );
    }
  });

  it('gives the analytics role only live campaigns and nothing of the history', async () => {
    const rows = await readonly.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM campaigns WHERE id = ANY (${[liveId, draftId, pausedId]}::uuid[])`;
    expect(rows.map((row) => row.id)).toEqual([liveId]);
    for (const table of [
      'campaign_versions',
      'campaign_events',
      'coupon_events',
      'coupon_use_directory',
      'store_credit_directory',
    ]) {
      await expect(readonly.$queryRawUnsafe(`SELECT 1 FROM ${table} LIMIT 1`)).rejects.toThrow(
        DENIED,
      );
    }
  });
});

describe('the history tables', () => {
  it('lets campaign staff read campaign history and nobody else', async () => {
    for (const actor of [taylor.actor, daniel.actor, demoAdmin.actor]) {
      expect(await historyCount(actor, 'campaignVersion')).toBeGreaterThanOrEqual(3);
      expect(await historyCount(actor, 'campaignEvent')).toBeGreaterThanOrEqual(2);
    }
    for (const actor of [morgan.actor, alex.actor, mila.actor, { kind: 'anonymous' } as const]) {
      expect(await historyCount(actor, 'campaignVersion')).toBe(0);
      expect(await historyCount(actor, 'campaignEvent')).toBe(0);
    }
  });

  it('lets coupon staff read coupon history and nobody else', async () => {
    for (const actor of [daniel.actor, morgan.actor, demoAdmin.actor]) {
      expect(await historyCount(actor, 'couponEvent')).toBe(1);
    }
    for (const actor of [taylor.actor, alex.actor, mila.actor]) {
      expect(await historyCount(actor, 'couponEvent')).toBe(0);
    }
  });

  it('refuses every change to a history row, for every writer', async () => {
    await expect(
      migrator.$executeRaw`UPDATE campaign_versions SET title = 'rewritten' WHERE campaign_id = ${liveId}::uuid`,
    ).rejects.toThrow(DENIED);
    await expect(
      migrator.$executeRaw`UPDATE campaign_events SET actor_name = 'x' WHERE campaign_id = ${pausedId}::uuid`,
    ).rejects.toThrow(DENIED);
    await expect(
      migrator.$executeRaw`UPDATE coupon_events SET actor_name = 'x' WHERE coupon_id = ${publicCouponId}::uuid`,
    ).rejects.toThrow(DENIED);
  });
});

describe('what the app role may write', () => {
  it('never writes campaigns, their dishes or the history directly', async () => {
    for (const actor of [daniel.actor, taylor.actor]) {
      await expect(
        attempt(actor, (ctx) =>
          db(ctx).campaign.updateMany({ where: { id: liveId }, data: { title: 'x' } }),
        ),
      ).rejects.toThrow(DENIED);
      await expect(
        attempt(
          actor,
          (ctx) => db(ctx).$executeRaw`DELETE FROM campaigns WHERE id = ${draftId}::uuid`,
        ),
      ).rejects.toThrow(DENIED);
      await expect(
        attempt(
          actor,
          (ctx) =>
            db(ctx)
              .$executeRaw`INSERT INTO "_CampaignToMenuItem" ("A", "B") VALUES (${draftId}::uuid, ${dishId}::uuid)`,
        ),
      ).rejects.toThrow(DENIED);
      await expect(
        attempt(
          actor,
          (ctx) =>
            db(ctx).$executeRaw`DELETE FROM campaign_versions WHERE campaign_id = ${liveId}::uuid`,
        ),
      ).rejects.toThrow(DENIED);
      await expect(
        attempt(
          actor,
          (ctx) =>
            db(ctx)
              .$executeRaw`DELETE FROM coupon_events WHERE coupon_id = ${publicCouponId}::uuid`,
        ),
      ).rejects.toThrow(DENIED);
    }
  });

  it('never inserts, deletes or edits a coupon; only the platform counts its uses', async () => {
    for (const actor of [daniel.actor, morgan.actor]) {
      await expect(
        attempt(actor, (ctx) =>
          db(ctx).coupon.create({
            data: { code: `X${uuid().slice(-6).toUpperCase()}`, type: 'FIXED', value: 500 },
          }),
        ),
      ).rejects.toThrow(DENIED);
      await expect(
        attempt(
          actor,
          (ctx) =>
            db(ctx).$executeRaw`UPDATE coupons SET value = 90 WHERE id = ${publicCouponId}::uuid`,
        ),
      ).rejects.toThrow(DENIED);
      await expect(
        attempt(
          actor,
          (ctx) => db(ctx).$executeRaw`DELETE FROM coupons WHERE id = ${publicCouponId}::uuid`,
        ),
      ).rejects.toThrow(DENIED);
    }
    await expect(
      runAsSystem(
        'test',
        (ctx) =>
          db(ctx).$executeRaw`UPDATE coupons SET value = 90 WHERE id = ${publicCouponId}::uuid`,
      ),
    ).rejects.toThrow(DENIED);
    // A staff member's use-count write is filtered out by the policy: nothing changes.
    const staffCount = await runAs(daniel.actor, (ctx) =>
      db(ctx).coupon.updateMany({
        where: { id: publicCouponId },
        data: { usedCount: { increment: 1 } },
      }),
    );
    expect(staffCount.count).toBe(0);
    const counted = await runAsSystem('test', (ctx) =>
      db(ctx).coupon.updateMany({
        where: { id: publicCouponId },
        data: { usedCount: { increment: 1 } },
      }),
    );
    expect(counted.count).toBe(1);
    await runAsSystem('test', (ctx) =>
      db(ctx).coupon.updateMany({
        where: { id: publicCouponId },
        data: { usedCount: { decrement: 1 } },
      }),
    );
  });
});

// ------------------------------------------------------------------ the views

describe('coupon_use_directory and store_credit_directory', () => {
  it('lists store credit to admin and support, never with its code', async () => {
    for (const actor of [daniel.actor, morgan.actor]) {
      expect((await credits(actor)).map((row) => row.coupon_id)).toEqual([
        sampleCreditId,
        creditId,
      ]);
    }
    const columns = await migrator.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns WHERE table_name = 'store_credit_directory'`;
    expect(columns.map((row) => row.column_name)).not.toContain('code');
    expect(columns.map((row) => row.column_name)).toContain('last4');
  });

  it('shows the demo admin only sample and demo people’s credit', async () => {
    expect((await credits(demoAdmin.actor)).map((row) => row.coupon_id)).toEqual([sampleCreditId]);
  });

  it('shows nothing to the kitchen, a content editor or a customer', async () => {
    for (const actor of [alex.actor, taylor.actor, mila.actor]) {
      expect(await credits(actor)).toEqual([]);
      const uses = await runAs(
        actor,
        (ctx) => db(ctx).$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM coupon_use_directory`,
      );
      expect(uses[0]?.n).toBe(0);
    }
  });
});

// ------------------------------------------------------------------ the definer functions

describe('app_save_campaign', () => {
  it('refuses support, the kitchen and customers, and the demo admin', async () => {
    for (const actor of [morgan.actor, alex.actor, mila.actor]) {
      expect((await saveCampaign(actor, draftPayload())).outcome).toBe('not-allowed');
    }
    expect((await saveCampaign(demoAdmin.actor, draftPayload())).outcome).toBe('demo');
  });

  it('answers a repeated key with the first result and writes one version', async () => {
    const payload = draftPayload({ title: 'Twice pressed' });
    const first = await saveCampaign(taylor.actor, payload);
    const again = await saveCampaign(taylor.actor, { ...payload, newId: uuid() });
    expect(first.outcome).toBe('done');
    expect(again).toMatchObject({ outcome: 'replayed', campaignId: first.campaignId });
    const versions = await migrator.campaignVersion.count({
      where: { campaignId: String(first.campaignId) },
    });
    expect(versions).toBe(1);
  });

  it('answers a stale version and refuses a personal or store-credit code', async () => {
    const stale = await saveCampaign(taylor.actor, {
      ...draftPayload(),
      campaignId: draftId,
      expectedVersion: 99,
    });
    expect(stale).toMatchObject({ outcome: 'stale', version: 1 });
    const credit = await saveCampaign(daniel.actor, draftPayload({ couponId: creditId }));
    expect(credit.outcome).toBe('invalid');
    expect(credit.problems).toContainEqual({ field: 'code', code: 'COUPON_NOT_PUBLIC' });
  });

  it('refuses a button leaving the site and fields the placement does not use', async () => {
    const outcome = await saveCampaign(
      taylor.actor,
      draftPayload({
        placement: 'ANNOUNCEMENT_BAR',
        ctaLabel: 'Go',
        ctaHref: '//evil.example',
      }),
    );
    expect(outcome.outcome).toBe('invalid');
    expect(outcome.problems).toEqual(
      expect.arrayContaining([
        { field: 'dishes', code: 'PLACEMENT_FIELD_NOT_ALLOWED' },
        { field: 'button', code: 'PLACEMENT_FIELD_NOT_ALLOWED' },
        { field: 'button', code: 'CAMPAIGN_LINK_NOT_SITE_PATH' },
      ]),
    );
  });

  it('refuses another staff member’s upload', async () => {
    const upload = await migrator.upload.create({
      data: {
        key: `banners/${uuid()}.webp`,
        bucket: 'PUBLIC',
        purpose: 'BANNER',
        status: 'READY',
        ownerId: daniel.id,
        contentType: 'image/webp',
        sizeBytes: 1000,
      },
      select: { id: true },
    });
    const outcome = await saveCampaign(
      taylor.actor,
      draftPayload({ imageUploadId: upload.id, imageAlt: 'Noodles', imageDecorative: false }),
    );
    expect(outcome.problems).toContainEqual({ field: 'picture', code: 'IMAGE_LINK_INVALID' });
    const own = await saveCampaign(
      daniel.actor,
      draftPayload({ imageUploadId: upload.id, imageAlt: 'Noodles', imageDecorative: false }),
    );
    expect(own.outcome).toBe('done');
  });
});

describe('app_save_campaign history fields (S4)', () => {
  it('takes the version kind only as created, saved or duplicated', async () => {
    const seeded = await saveCampaign(taylor.actor, draftPayload({ kind: 'seeded' }));
    expect(seeded.outcome).toBe('invalid-history');
    const duplicated = await saveCampaign(taylor.actor, draftPayload({ kind: 'duplicated' }));
    expect(duplicated.outcome).toBe('invalid-history');
    expect(
      await migrator.campaignVersion.count({ where: { kind: 'seeded', actorId: taylor.id } }),
    ).toBe(0);
  });

  it('names only a version of this campaign as restored, and only a campaign as duplicated', async () => {
    const made = await saveCampaign(taylor.actor, draftPayload({ title: 'Restore me' }));
    expect(made.outcome).toBe('done');
    const campaignId = String(made.campaignId);
    const missing = await saveCampaign(
      taylor.actor,
      draftPayload({
        campaignId,
        expectedVersion: 1,
        title: 'Restore me again',
        kind: 'saved',
        restoredFrom: 9,
      }),
    );
    expect(missing.outcome).toBe('not-found');
    const restored = await saveCampaign(
      taylor.actor,
      draftPayload({
        campaignId,
        expectedVersion: 1,
        title: 'Restore me again',
        kind: 'saved',
        restoredFrom: 1,
      }),
    );
    expect(restored.outcome).toBe('done');

    const nowhere = await saveCampaign(
      taylor.actor,
      draftPayload({ kind: 'duplicated', duplicatedFrom: uuid() }),
    );
    expect(nowhere.outcome).toBe('not-found');
    const copy = await saveCampaign(
      taylor.actor,
      draftPayload({ kind: 'duplicated', duplicatedFrom: campaignId }),
    );
    expect(copy.outcome).toBe('done');
  });
});

describe('pictures on this site (S6)', () => {
  it('refuses a site path that is not an image file under the image folders', async () => {
    const picture = { imageAlt: 'Noodles', imageDecorative: false };
    const api = await saveCampaign(
      taylor.actor,
      draftPayload({ ...picture, imageUrl: '/api/auth/get-session' }),
    );
    expect(api).toMatchObject({
      outcome: 'invalid',
      problems: [{ field: 'picture', code: 'IMAGE_LINK_INVALID' }],
    });
    const image = await saveCampaign(
      taylor.actor,
      draftPayload({ ...picture, imageUrl: '/images/x.webp' }),
    );
    expect(image.outcome).toBe('done');
    await expect(
      migrator.$executeRaw`UPDATE campaigns SET image_url = '/api/health' WHERE id = ${String(image.campaignId)}::uuid`,
    ).rejects.toThrow(/campaigns_image_url/);
  });
});

describe('app_staff_names (S3)', () => {
  it('names staff only, never a customer', async () => {
    const rows = await runAs(
      taylor.actor,
      (ctx) =>
        db(ctx).$queryRaw<{ id: string }[]>`
        SELECT id::text AS id FROM app_staff_names(${[mila.id, daniel.id]}::uuid[])`,
    );
    expect(rows.map((row) => row.id)).toEqual([daniel.id]);
  });
});

describe('deleting campaigns', () => {
  it('deletes a draft and refuses a scheduled or ever-live campaign', async () => {
    const draft = await saveCampaign(taylor.actor, draftPayload({ title: 'To delete' }));
    const id = String(draft.campaignId);
    const del = (target: string, version: number) =>
      runAs(taylor.actor, async (ctx) => {
        const rows = await db(ctx).$queryRaw<
          { r: Outcome }[]
        >`SELECT app_delete_campaign_draft(${target}::uuid, ${version}) AS r`;
        return rows[0]?.r as Outcome;
      });
    expect((await del(id, 1)).outcome).toBe('done');
    expect((await del(pausedId, 2)).outcome).toBe('not-draft');
    expect((await del(liveId, 1)).outcome).toBe('was-live');
  });

  it('keeps a published campaign even from the owner, unless the seed is clearing', async () => {
    await expect(
      migrator.$executeRaw`DELETE FROM campaigns WHERE id = ${liveId}::uuid`,
    ).rejects.toThrow(DENIED);
  });
});

describe('the start and end steps', () => {
  it('run only as the platform, and only for the schedule version they were given', async () => {
    expect((await startStep(daniel.actor, 2)).outcome).toBe('not-allowed');
    expect((await startStep({ kind: 'system', reason: 'test' }, 1)).outcome).toBe('stale');
    // Paused, so nothing to start even with the right version.
    expect((await startStep({ kind: 'system', reason: 'test' }, 2)).outcome).toBe('nothing');
  });
});

describe('app_save_coupon', () => {
  it('refuses everyone but a real admin', async () => {
    for (const actor of [morgan.actor, taylor.actor, alex.actor, mila.actor]) {
      expect((await saveCoupon(actor, couponPayload())).outcome).toBe('not-allowed');
    }
    expect((await saveCoupon(demoAdmin.actor, couponPayload())).outcome).toBe('demo');
  });

  it('refuses any write to store credit', async () => {
    const outcome = await saveCoupon(daniel.actor, {
      ...couponPayload(),
      couponId: creditId,
      expectedVersion: 1,
    });
    expect(outcome.outcome).toBe('store-credit');
  });

  it('answers 20 parallel presses with one coupon', async () => {
    const payload = couponPayload();
    const answers = await Promise.all(
      Array.from({ length: 20 }, () => saveCoupon(daniel.actor, payload)),
    );
    expect(answers.filter((a) => a.outcome === 'done')).toHaveLength(1);
    expect(answers.filter((a) => a.outcome === 'replayed')).toHaveLength(19);
    expect(await migrator.coupon.count({ where: { code: payload.code } })).toBe(1);
  });

  it('stops the 21st coupon an admin creates in an hour, counted in the database', async () => {
    const robin = await person('admin');
    for (let i = 0; i < 20; i++) {
      expect((await saveCoupon(robin.actor, couponPayload())).outcome).toBe('done');
    }
    const stopped = await saveCoupon(robin.actor, couponPayload());
    expect(stopped.outcome).toBe('rate-limited');
    expect(typeof stopped.retryAt).toBe('string');
  });

  it('locks the code and type once used, and the total below the uses', async () => {
    const made = await saveCoupon(daniel.actor, couponPayload({ usageLimit: 10 }));
    const id = String(made.couponId);
    await migrator.coupon.update({ where: { id }, data: { usedCount: 3 } });
    const base = await migrator.coupon.findUniqueOrThrow({ where: { id } });
    const update = (extra: Record<string, unknown>) =>
      saveCoupon(daniel.actor, {
        ...couponPayload({ code: base.code, usageLimit: 10 }),
        couponId: id,
        expectedVersion: base.version,
        startKind: 'keep',
        ...extra,
      });
    expect(await update({ code: `${base.code}X` })).toMatchObject({ outcome: 'locked', uses: 3 });
    expect(await update({ type: 'FIXED', value: 500 })).toMatchObject({ outcome: 'locked' });
    expect(await update({ usageLimit: 2 })).toMatchObject({ outcome: 'below-uses', uses: 3 });
    expect((await update({ usageLimit: 3 })).outcome).toBe('done');
  });
});

describe('the used-up note', () => {
  it('records a public code reaching its limit once per crossing', async () => {
    const made = await saveCoupon(daniel.actor, couponPayload({ usageLimit: 2 }));
    const id = String(made.couponId);
    const take = (by: number) =>
      runAsSystem('test', (ctx) =>
        db(ctx).coupon.updateMany({ where: { id }, data: { usedCount: { increment: by } } }),
      );
    await take(1);
    await take(1);
    await take(1);
    const notes = () => migrator.couponEvent.count({ where: { couponId: id, kind: 'used-up' } });
    expect(await notes()).toBe(1);
    await runAsSystem('test', (ctx) =>
      db(ctx).coupon.updateMany({ where: { id }, data: { usedCount: 1 } }),
    );
    await take(1);
    expect(await notes()).toBe(2);
    const audited = await migrator.auditLog.count({
      where: { action: 'coupon.used-up', targetId: id },
    });
    expect(audited).toBe(2);
  });
});

// ------------------------------------------------------------------ F12.5 §18.9

const button = (href: string) => ({ ctaLabel: 'Order now', ctaHref: href });
const problemsOf = (out: Outcome) => (out.problems ?? []) as { field: string; code: string }[];

describe("app_write_campaign's dishes and dish buttons (F12.5 §18.9)", () => {
  const tag = uuid().slice(-6);
  const made: string[] = [];
  let onMenu: string;
  let hidden: string;
  let draft: string;
  const oldSlug = `old-link-${tag}`;

  beforeAll(async () => {
    onMenu = await addDish(migrator, { slug: `on-link-${tag}`, title: 'Link Bowl', state: 'on' });
    hidden = await addDish(migrator, {
      slug: `hidden-link-${tag}`,
      title: 'Hidden Bowl',
      state: 'hidden',
    });
    draft = await addDish(migrator, {
      slug: `draft-link-${tag}`,
      title: 'Draft Bowl',
      state: 'draft',
    });
    made.push(onMenu, hidden, draft);
    await migrator.menuItemOldSlug.create({
      data: { slug: oldSlug, menuItemId: onMenu, replacedAt: new Date() },
    });
  });

  afterAll(async () => {
    await clearCampaignsSince(migrator, keptCampaigns);
    await removeDishes(migrator, made);
  });

  it('takes a button to the current or an old address of a dish on the menu or hidden', async () => {
    for (const href of [`/menu/on-link-${tag}`, `/menu/${oldSlug}`, `/menu/hidden-link-${tag}`]) {
      const out = await saveCampaign(taylor.actor, draftPayload(button(href)));
      expect([href, out.outcome]).toEqual([href, 'done']);
    }
  });

  it("refuses a button to a draft's address, like an unknown one", async () => {
    const out = await saveCampaign(taylor.actor, draftPayload(button(`/menu/draft-link-${tag}`)));
    expect(out.outcome).toBe('invalid');
    expect(problemsOf(out)).toEqual([{ field: 'button', code: 'DISH_NOT_FOUND' }]);
  });

  it('features anew only dishes on the menu, and keeps a featured dish hidden since', async () => {
    for (const id of [hidden, draft]) {
      const out = await saveCampaign(taylor.actor, draftPayload({ dishIds: [id] }));
      expect(problemsOf(out)).toEqual([{ field: 'dishes', code: 'DISH_NOT_FOUND' }]);
    }
    const kept = await addDish(migrator, {
      slug: `kept-link-${tag}`,
      title: 'Kept Bowl',
      state: 'on',
    });
    made.push(kept);
    const first = await saveCampaign(taylor.actor, draftPayload({ dishIds: [kept] }));
    expect(first.outcome).toBe('done');
    await hideDish(migrator, kept);
    const again = await saveCampaign(
      taylor.actor,
      draftPayload({
        campaignId: first.campaignId,
        expectedVersion: 1,
        title: 'Noodle night, renamed',
        dishIds: [kept],
      }),
    );
    expect(again.outcome).toBe('done');
    const adding = await saveCampaign(
      taylor.actor,
      draftPayload({
        campaignId: first.campaignId,
        expectedVersion: 2,
        dishIds: [kept, hidden],
      }),
    );
    expect(problemsOf(adding)).toEqual([{ field: 'dishes', code: 'DISH_NOT_FOUND' }]);
  });
});
