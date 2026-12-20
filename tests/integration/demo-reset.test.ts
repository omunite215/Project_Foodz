import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { PrismaClient } from '@/server/db/generated/client';
import { seedCatalog, type Tx } from '../../prisma/seeding';
import { resetDemoAccounts, writeDemoStory } from '../../prisma/seeding/demo';

/*
 * `npm run demo:reset` (F19 D4): whatever the shared demo accounts changed (notices read or
 * gone, a notification setting, a message sent from the contact form, favorites, the name) goes
 * back to what the story seeded, and a second reset changes nothing. Rolled back at the end, so
 * the suites sharing this database never see it.
 */

let migrator: PrismaClient;
const now = new Date(Math.floor(Date.now() / 60_000) * 60_000);
const ROLLBACK = new Error('roll back the demo story');

const PEOPLE = [
  { email: 'demo.customer@foodz.example', name: 'Dana Customer', role: 'customer', isDemo: true },
  { email: 'demo.partner@foodz.example', name: 'Riley Courier', role: 'partner', isDemo: true },
  { email: 'demo.admin@foodz.example', name: 'Demo Admin', role: 'admin', isDemo: true },
  { email: 'support@foodz.example', name: 'Morgan Diaz', role: 'support', isSample: true },
  { email: 'support2@foodz.example', name: 'Noor Rahman', role: 'support', isSample: true },
  { email: 'kitchen@foodz.example', name: 'Alex Kim', role: 'kitchen', isSample: true },
  { email: 'editor@foodz.example', name: 'Taylor Brooks', role: 'content_editor', isSample: true },
  { email: 'mila.customer@foodz.example', name: 'Mila Novak', role: 'customer', isSample: true },
  { email: 'suspended.customer@foodz.example', name: 'Sam Reed', role: 'customer', isSample: true },
] as const;

async function people(tx: Tx) {
  const ids: Record<string, string> = {};
  for (const person of PEOPLE) {
    const user = await tx.user.upsert({
      where: { email: person.email },
      create: { id: uuid(), emailVerified: true, ...person },
      update: {},
      select: { id: true },
    });
    ids[person.email] = user.id;
  }
  return ids;
}

const DEMO_EMAILS = PEOPLE.filter((person) => 'isDemo' in person).map((person) => person.email);

async function snapshot(tx: Tx) {
  const demo = await tx.user.findMany({
    where: { email: { in: DEMO_EMAILS } },
    orderBy: { email: 'asc' },
    select: { id: true, email: true, name: true, phone: true },
  });
  const ids = demo.map((user) => user.id);
  const dana = demo.find((user) => user.email === 'demo.customer@foodz.example')!.id;
  return {
    accounts: demo.map(({ email, name, phone }) => ({ email, name, phone })),
    notices: await tx.notification.findMany({
      where: { userId: { in: ids } },
      orderBy: { id: 'asc' },
      select: { id: true, userId: true, type: true, title: true, readAt: true, createdAt: true },
    }),
    settings: await tx.notificationSetting.count({ where: { userId: { in: ids } } }),
    demoMessages: await tx.contactMessage.count({ where: { pool: 'DEMO' } }),
    sampleMessages: await tx.contactMessage.findMany({
      where: { isSample: true },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        status: true,
        topic: true,
        dueAt: true,
        staff: { select: { holderId: true, closedBy: true } },
      },
    }),
    favorites: (
      await tx.favorite.findMany({
        where: { userId: dana },
        select: { menuItem: { select: { slug: true } } },
      })
    )
      .map((favorite) => favorite.menuItem.slug)
      .toSorted(),
    storyAudit: await tx.auditLog.count({ where: { userAgent: 'seed:demo' } }),
  };
}

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  await migrator.$transaction((tx) => seedCatalog(tx, { now: new Date() }), { timeout: 60_000 });
});

afterAll(async () => {
  await migrator.$disconnect();
});

describe('demo:reset', () => {
  it('puts back what the demo accounts changed, and a second reset changes nothing', async () => {
    const checked = migrator.$transaction(
      async (tx) => {
        const ids = await people(tx);
        const dana = ids['demo.customer@foodz.example']!;
        const riley = ids['demo.partner@foodz.example']!;
        await resetDemoAccounts(tx);
        const story = await writeDemoStory(tx, now);
        expect(story).toMatchObject({ notices: 16, messages: 4 });
        const seeded = await snapshot(tx);
        expect(seeded.notices.filter((n) => n.userId === dana && !n.readAt)).toHaveLength(3);
        expect(seeded.notices.filter((n) => n.userId === riley && !n.readAt)).toHaveLength(2);
        expect(seeded.favorites).toEqual(['bulgogi', 'naengmyeon']);
        expect(seeded.storyAudit).toBeGreaterThanOrEqual(6);

        // What a visitor can do as Dana or Riley, and what a stale demo leaves behind.
        await tx.notification.updateMany({ where: { userId: dana }, data: { readAt: now } });
        await tx.notification.deleteMany({ where: { userId: riley, readAt: null } });
        await tx.notification.create({
          data: {
            userId: dana,
            type: 'order.delivered',
            audience: 'customer',
            category: 'orders',
            title: 'Your order was delivered',
            body: 'Enjoy your meal.',
          },
        });
        await tx.notificationSetting.create({
          data: {
            userId: dana,
            audience: 'customer',
            category: 'offers',
            channel: 'email',
            on: false,
            how: 'settings',
          },
        });
        const sent = await tx.contactMessage.create({
          data: {
            topic: 'feedback',
            name: 'Dana Customer',
            email: 'demo.customer@foodz.example',
            message: 'Trying the contact form from the demo account.',
            userId: dana,
            pool: 'DEMO',
          },
        });
        await tx.contactMessageStaff.create({ data: { messageId: sent.id } });
        await tx.favorite.deleteMany({ where: { userId: dana } });
        const other = await tx.menuItem.findFirstOrThrow({
          where: { slug: { notIn: ['bulgogi', 'naengmyeon'] } },
          select: { id: true },
        });
        await tx.favorite.create({ data: { userId: dana, menuItemId: other.id } });
        await tx.user.update({
          where: { id: dana },
          data: { name: 'Someone Else', phone: '+16175550100' },
        });
        expect(await snapshot(tx)).not.toEqual(seeded);

        const first = await resetDemoAccounts(tx);
        expect(first).toMatchObject({ settings: 1, demoMessages: 1 });
        expect(first.support).toMatchObject({ outcome: 'done' });
        await writeDemoStory(tx, now);
        expect(await snapshot(tx)).toEqual(seeded);

        const second = await resetDemoAccounts(tx);
        expect(second).toMatchObject({ settings: 0, demoMessages: 0 });
        await writeDemoStory(tx, now);
        expect(await snapshot(tx)).toEqual(seeded);
        throw ROLLBACK;
      },
      { timeout: 120_000 },
    );
    await expect(checked).rejects.toBe(ROLLBACK);
  });
});
