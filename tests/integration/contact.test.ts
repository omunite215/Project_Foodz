import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { PrismaClient } from '@/server/db/generated/client';
import { type Browser, newBrowser, nextHeaders, switchBrowser } from './support/browser';
import { type StaffMember, staffMember } from './support/staff';

/*
 * F14's contact form and staff inbox through their Server Actions: sending (replay, field rules,
 * the signed-in sender, urgent topics, the limits), who may read the inbox, taking and taking
 * over, replies with their undo window and the send step, notes, closing, reopening, spam, stale
 * versions, and the demo admin's read-only view.
 */

const mocks = vi.hoisted(() => ({
  send: vi.fn<(event: { name: string; data: Record<string, unknown> }) => Promise<unknown>>(),
  email: vi.fn<(email: Record<string, unknown>) => Promise<{ providerMessageId: string | null }>>(),
}));
vi.mock('next/headers', () => nextHeaders);
vi.mock('next/headers.js', () => nextHeaders);
vi.mock('@/server/jobs/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/jobs/client')>()),
  inngest: { send: mocks.send },
}));
vi.mock('@/server/notifications/email', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/notifications/email')>()),
  sendEmail: mocks.email,
}));
vi.mock('@/server/security/breached-passwords', () => ({
  checkPasswordBreach: async () => 'clean',
}));
vi.mock('@/server/security/turnstile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/security/turnstile')>()),
  checkTurnstile: async () => 'passed',
}));

const publicActions = await import('@/server/modules/contact/public-actions');
const actions = await import('@/server/modules/contact/actions');
const service = await import('@/server/modules/contact/service');
const { redis } = await import('@/server/redis');

const TAG = uuid().slice(-8);
const MESSAGE = 'Hello, does the bibimbap bowl come with a fried egg on top by default?';

let migrator: PrismaClient;
let support: StaffMember;
let support2: StaffMember;
let admin: StaffMember;
let demoAdmin: StaffMember;
let kitchen: StaffMember;
let editor: StaffMember;
let customer: StaffMember;
const sent: string[] = [];

/** Ends a reply's undo window now, on the database's clock. */
async function makeDue(replyId: string) {
  await migrator.$transaction([
    migrator.$executeRaw`SELECT set_config('foodz.seed_clear', 'on', true)`,
    migrator.$executeRaw`UPDATE contact_replies
      SET send_after = app_now() - interval '1 second', undo_until = app_now() - interval '1 second'
      WHERE id = ${replyId}::uuid`,
  ]);
}

function form(extra: Record<string, unknown> = {}) {
  return {
    key: uuid(),
    topic: 'feedback',
    name: 'Ana Lima',
    email: `ana-${uuid().slice(-8)}-${TAG}@example.com`,
    phone: '',
    message: MESSAGE,
    captchaToken: 'ok',
    signedIn: false,
    ...extra,
  };
}

async function clearLimits() {
  const keys = await redis.keys('rl:contact.*');
  if (keys.length) await redis.del(...keys);
}

async function submitAs(browser: Browser, input: Record<string, unknown>) {
  switchBrowser(browser);
  const result = await publicActions.submitContactAction(input as never);
  if (result?.data) {
    const row = await migrator.contactMessage.findFirst({
      where: { number: BigInt(result.data.reference) },
      select: { id: true },
    });
    if (row) sent.push(row.id);
  }
  return result;
}

/** A new message from a guest, answered with its id. */
async function newMessage(extra: Record<string, unknown> = {}) {
  const result = await submitAs(newBrowser(), form(extra));
  const reference = result?.data?.reference;
  expect(reference).toBeGreaterThanOrEqual(2008);
  const row = await migrator.contactMessage.findFirstOrThrow({
    where: { number: BigInt(reference ?? 0) },
    select: { id: true, version: true },
  });
  return row;
}

async function view(staff: StaffMember, messageId: string) {
  switchBrowser(staff.browser);
  const result = await actions.messageViewAction({ messageId });
  if (!result?.data) throw new Error(JSON.stringify(result?.serverError));
  return result.data;
}

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  support = await staffMember(migrator, 'support', { name: 'Sam Rivera' });
  support2 = await staffMember(migrator, 'support', { name: 'Jo Chen' });
  admin = await staffMember(migrator, 'admin', { name: 'Foodz Admin' });
  demoAdmin = await staffMember(migrator, 'admin', { name: 'Demo Admin', demo: true });
  kitchen = await staffMember(migrator, 'kitchen');
  editor = await staffMember(migrator, 'content_editor');
  customer = await staffMember(migrator, 'customer', { name: 'Olivia Park' });
});

beforeEach(async () => {
  mocks.send.mockReset();
  mocks.send.mockResolvedValue({ ids: ['event'] });
  mocks.email.mockReset();
  mocks.email.mockResolvedValue({ providerMessageId: '<provider@example.com>' });
  await clearLimits();
});

afterAll(async () => {
  await migrator.$transaction([
    migrator.$executeRaw`SELECT set_config('foodz.seed_clear', 'on', true)`,
    migrator.contactMessage.deleteMany({ where: { id: { in: sent } } }),
    migrator.contactMessage.deleteMany({ where: { email: { endsWith: `${TAG}@example.com` } } }),
  ]);
  await clearLimits();
  await migrator.$disconnect();
});

describe('the contact form', () => {
  it('stores a guest message once, with a reference, a clock and no address of the sender', async () => {
    const browser = newBrowser();
    const input = form({ topic: 'catering', phone: '(617) 555-0142' });
    const first = await submitAs(browser, input);
    expect(first?.data).toMatchObject({ firstName: 'Ana', topic: 'catering', replayed: false });
    const again = await submitAs(browser, input);
    expect(again?.data).toMatchObject({ reference: first?.data?.reference, replayed: true });
    const row = await migrator.contactMessage.findFirstOrThrow({
      where: { number: BigInt(first?.data?.reference ?? 0) },
    });
    expect(row).toMatchObject({
      status: 'NEW',
      topic: 'catering',
      email: input.email,
      phoneE164: '+16175550142',
      pool: 'REAL',
      urgent: false,
    });
    expect(row.networkHash).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(row.networkHash).not.toContain(browser.ip);
    expect(row.dueAt).not.toBeNull();
  });

  it('refuses a key sent again by someone else', async () => {
    const input = form();
    await submitAs(newBrowser(), input);
    const other = await submitAs(newBrowser(), { ...input, email: `bo-${TAG}@example.com` });
    expect(other?.serverError?.code).toBe('CONFLICT');
  });

  it('answers every field problem at once, in words', async () => {
    const result = await submitAs(
      newBrowser(),
      form({ topic: 'nope', name: 'A', email: 'not-an-email', phone: '12', message: 'Too short' }),
    );
    expect(result?.serverError?.code).toBe('MESSAGE_INVALID');
    const fields = (result?.serverError as { fieldErrors?: Record<string, string[]> })?.fieldErrors;
    expect(Object.keys(fields ?? {}).toSorted()).toEqual([
      'email',
      'message',
      'name',
      'phone',
      'topic',
    ]);
    expect(fields?.message?.[0]).toBe('Tell us a bit more: at least 20 characters.');
  });

  it('keeps an order number only for order questions, cleaned', async () => {
    const order = await newMessage({ topic: 'order', orderRef: ' #s5001 ' });
    const other = await newMessage({ topic: 'feedback', orderRef: '1042' });
    const rows = await migrator.contactMessage.findMany({
      where: { id: { in: [order.id, other.id] } },
      select: { id: true, orderRef: true },
    });
    expect(rows.find((row) => row.id === order.id)?.orderRef).toBe('S5001');
    expect(rows.find((row) => row.id === other.id)?.orderRef).toBeNull();
  });

  it('puts allergy questions first, on a short clock', async () => {
    const before = Date.now();
    const { id } = await newMessage({ topic: 'allergies' });
    const row = await migrator.contactMessage.findUniqueOrThrow({ where: { id } });
    expect(row.urgent).toBe(true);
    const minutes = ((row.dueAt?.getTime() ?? 0) - before) / 60_000;
    expect(minutes).toBeGreaterThan(0);
    expect(minutes).toBeLessThanOrEqual(121);
  });

  it("uses a signed-in sender's account email, never one typed", async () => {
    const result = await submitAs(
      customer.browser,
      form({ email: 'someone-else@example.com', signedIn: true }),
    );
    expect(result?.data?.email).toBe(customer.email);
    const row = await migrator.contactMessage.findFirstOrThrow({
      where: { number: BigInt(result?.data?.reference ?? 0) },
    });
    expect(row).toMatchObject({ email: customer.email, userId: customer.userId });
  });

  it('asks a sender signed out since the page loaded to add an email', async () => {
    const result = await submitAs(newBrowser(), form({ signedIn: true }));
    expect(result?.serverError?.code).toBe('UNAUTHENTICATED');
  });

  it('limits a network to 3 messages in 10 minutes, in words with the phone', async () => {
    const browser = newBrowser();
    for (let index = 0; index < 3; index += 1) {
      expect((await submitAs(browser, form()))?.data).toBeDefined();
    }
    const limited = await submitAs(browser, form());
    expect(limited?.serverError?.code).toBe('RATE_LIMITED');
    expect(limited?.serverError?.message).toMatch(/^You've sent a lot of messages\. Try again in/);
  });

  it('spends no limit on a form with field problems', async () => {
    const browser = newBrowser();
    for (let index = 0; index < 4; index += 1) {
      const bad = await submitAs(browser, form({ message: 'short' }));
      expect(bad?.serverError?.code).toBe('MESSAGE_INVALID');
    }
    expect((await submitAs(browser, form()))?.data).toBeDefined();
  });
});

describe('who may read the inbox', () => {
  it.each([
    ['customer', () => customer],
    ['kitchen', () => kitchen],
    ['content editor', () => editor],
  ])('refuses the %s', async (_name, who) => {
    const { id } = await newMessage();
    switchBrowser(who().browser);
    expect((await actions.messagesListAction({}))?.serverError?.code).toBe('FORBIDDEN');
    expect((await actions.messageViewAction({ messageId: id }))?.serverError?.code).toBe(
      'FORBIDDEN',
    );
  });

  it('lists a new message in Open for support, found by its number or the email', async () => {
    const { id } = await newMessage({ name: 'Marisol Quintero' });
    const row = await migrator.contactMessage.findUniqueOrThrow({ where: { id } });
    switchBrowser(support.browser);
    const open = await actions.messagesListAction({ tab: 'open', q: String(row.number) });
    expect(open?.data?.rows.map((item) => item.id)).toContain(id);
    const byEmail = await actions.messagesListAction({ tab: 'open', q: row.email });
    expect(byEmail?.data?.rows.map((item) => item.id)).toEqual([id]);
    expect(byEmail?.data?.rows[0]).toMatchObject({
      senderName: 'Marisol Quintero',
      status: 'NEW',
      holder: null,
    });
  });

  it('shows the demo admin no real message, and refuses every write in words', async () => {
    const { id, version } = await newMessage();
    switchBrowser(demoAdmin.browser);
    const list = await actions.messagesListAction({ tab: 'open' });
    expect(list?.data?.readOnly).toBe(true);
    expect(list?.data?.rows.map((item) => item.id)).not.toContain(id);
    expect((await actions.messageViewAction({ messageId: id }))?.serverError?.code).toBe(
      'NOT_FOUND',
    );
    const take = await actions.takeMessageAction({ messageId: id, expectedVersion: version });
    expect(take?.serverError).toMatchObject({
      code: 'DEMO_READ_ONLY',
      message: 'Read-only in the demo',
    });
  });
});

describe('working on a message', () => {
  it('takes, refuses a second taker, hands over on take over, and releases', async () => {
    const { id, version } = await newMessage();
    switchBrowser(support.browser);
    const taken = await actions.takeMessageAction({ messageId: id, expectedVersion: version });
    expect(taken?.data?.view).toMatchObject({ status: 'OPEN', holder: { mine: true } });
    const takenVersion = taken?.data?.version ?? 0;

    switchBrowser(support2.browser);
    const second = await actions.takeMessageAction({
      messageId: id,
      expectedVersion: takenVersion,
    });
    expect(second?.serverError?.code).toBe('ALREADY_TAKEN');
    expect(second?.serverError?.message).toBe('Sam Rivera is working on this message.');

    const over = await actions.takeMessageAction({
      messageId: id,
      expectedVersion: takenVersion,
      takeOver: true,
    });
    expect(over?.data?.view.holder).toMatchObject({ name: 'Jo Chen', mine: true });

    const released = await actions.releaseMessageAction({
      messageId: id,
      expectedVersion: over?.data?.version ?? 0,
    });
    expect(released?.data?.view.holder).toBeNull();
    const history = (await view(admin, id)).history.map((line) => line.words);
    expect(history.join(' | ')).toMatch(/Jo Chen/);
  });

  it('refuses a step on a version someone else moved, naming them', async () => {
    const { id, version } = await newMessage();
    switchBrowser(support.browser);
    const closed = await actions.closeMessageAction({
      messageId: id,
      expectedVersion: version,
      outcome: 'answered',
    });
    expect(closed?.data?.view.status).toBe('CLOSED');
    switchBrowser(support2.browser);
    const stale = await actions.reopenMessageAction({ messageId: id, expectedVersion: version });
    expect(stale?.serverError?.code).toBe('STALE_VERSION');
    expect(stale?.serverError?.message).toMatch(/^Sam Rivera closed this message a moment ago\./);
  });

  it('adds notes only staff see, without moving the version', async () => {
    const { id } = await newMessage();
    const before = await view(support, id);
    switchBrowser(support.browser);
    const key = uuid();
    const note = await actions.addNoteAction({ messageId: id, key, body: '  Called her back.  ' });
    expect(note?.data?.version).toBe(before.version);
    const again = await actions.addNoteAction({ messageId: id, key, body: 'Called her back.' });
    expect(again?.data).toBeDefined();
    const notes = note?.data?.view.conversation.filter((entry) => entry.kind === 'note') ?? [];
    expect(notes.map((entry) => entry.body)).toEqual(['Called her back.']);
    const after = await view(support, id);
    expect(after.conversation.filter((entry) => entry.kind === 'note')).toHaveLength(1);
  });

  it('closes with an outcome, reopens with a fresh clock, and moves to and from Spam', async () => {
    const { id, version } = await newMessage();
    switchBrowser(support.browser);
    const closed = await actions.closeMessageAction({
      messageId: id,
      expectedVersion: version,
      outcome: 'no-answer-needed',
    });
    expect(closed?.data?.view).toMatchObject({ status: 'CLOSED', outcome: 'no-answer-needed' });
    const reply = await actions.replyMessageAction({
      messageId: id,
      expectedVersion: closed?.data?.version ?? 0,
      key: uuid(),
      body: 'Thanks for asking, it does.',
      after: 'keep',
    });
    expect(reply?.serverError?.code).toBe('MESSAGE_CLOSED');

    const reopened = await actions.reopenMessageAction({
      messageId: id,
      expectedVersion: closed?.data?.version ?? 0,
    });
    expect(reopened?.data?.view).toMatchObject({ status: 'OPEN', holder: { mine: true } });

    const spam = await actions.spamMessageAction({
      messageId: id,
      expectedVersion: reopened?.data?.version ?? 0,
    });
    expect(spam?.data?.view.status).toBe('SPAM');
    const listed = await actions.messagesListAction({ tab: 'spam' });
    expect(listed?.data?.rows.map((item) => item.id)).toContain(id);

    const back = await actions.notSpamMessageAction({
      messageId: id,
      expectedVersion: spam?.data?.version ?? 0,
    });
    expect(back?.data?.view.status).toBe('OPEN');
  });
});

describe('replies', () => {
  it('queues a reply, lets its writer undo it, and gives the words back', async () => {
    const { id, version } = await newMessage();
    switchBrowser(support.browser);
    const reply = await actions.replyMessageAction({
      messageId: id,
      expectedVersion: version,
      key: uuid(),
      body: 'Hi Ana, yes: every bibimbap comes with a fried egg unless you ask.',
      after: 'keep',
    });
    expect(reply?.data?.view.holder).toMatchObject({ mine: true });
    const replyId = reply?.data?.replyId ?? '';
    expect(mocks.send).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'contact.reply-to-send',
        data: expect.objectContaining({ replyId, messageId: id }),
      }),
    );

    switchBrowser(support2.browser);
    const notTheirs = await actions.undoReplyAction({ replyId });
    expect(notTheirs?.serverError).toBeDefined();

    switchBrowser(support.browser);
    const undone = await actions.undoReplyAction({ replyId });
    expect(undone?.data?.body).toBe(
      'Hi Ana, yes: every bibimbap comes with a fried egg unless you ask.',
    );
    expect(undone?.data?.view.conversation.filter((entry) => entry.kind === 'reply')).toEqual([]);
    expect(await service.sendReplyStep(replyId)).toBe('skipped');
    expect(mocks.email).not.toHaveBeenCalled();
  });

  it('refuses a greeting with nothing after it, and a reply from someone not holding it', async () => {
    const { id, version } = await newMessage();
    switchBrowser(support.browser);
    const greeting = await actions.replyMessageAction({
      messageId: id,
      expectedVersion: version,
      key: uuid(),
      body: 'Hi Ana,',
      after: 'keep',
    });
    expect(greeting?.serverError?.code).toBe('INVALID_INPUT');
    const taken = await actions.takeMessageAction({ messageId: id, expectedVersion: version });
    switchBrowser(support2.browser);
    const other = await actions.replyMessageAction({
      messageId: id,
      expectedVersion: taken?.data?.version ?? 0,
      key: uuid(),
      body: 'Thanks for writing in, we will check.',
      after: 'keep',
    });
    expect(other?.serverError?.code).toBe('NOT_HOLDER');
  });

  it('emails a reply once its window is over, then closes when asked to', async () => {
    const { id, version } = await newMessage();
    switchBrowser(support.browser);
    const reply = await actions.replyMessageAction({
      messageId: id,
      expectedVersion: version,
      key: uuid(),
      body: 'Hi Ana,\n\nYes, it comes with a fried egg. Ask for it without when you order.',
      after: 'close',
    });
    const replyId = reply?.data?.replyId ?? '';
    await expect(service.sendReplyStep(replyId)).rejects.toThrow('not due yet');
    await makeDue(replyId);
    expect(await service.sendReplyStep(replyId)).toBe('sent');
    expect(await service.sendReplyStep(replyId)).toBe('skipped');
    expect(mocks.email).toHaveBeenCalledTimes(1);
    const email = mocks.email.mock.calls[0]?.[0] ?? {};
    expect(email.to).toMatch(new RegExp(`${TAG}@example\\.com$`));
    expect(String(email.subject)).toMatch(/\d{4,}/);
    expect(String(email.text)).toContain('Ask for it without when you order.');
    expect(String(email.html)).not.toContain('<script');

    const after = await view(support, id);
    expect(after).toMatchObject({ status: 'CLOSED', outcome: 'answered' });
    const entry = after.conversation.find((item) => item.kind === 'reply');
    expect(entry).toMatchObject({ state: 'SENT' });
  });

  it('marks a reply failed after the last retry and lets the holder send it again', async () => {
    const { id, version } = await newMessage();
    switchBrowser(support.browser);
    const reply = await actions.replyMessageAction({
      messageId: id,
      expectedVersion: version,
      key: uuid(),
      body: 'Thanks Ana, we will add that to your next order.',
      after: 'keep',
    });
    const replyId = reply?.data?.replyId ?? '';
    await makeDue(replyId);
    mocks.email.mockRejectedValueOnce(new Error('smtp down'));
    await expect(service.sendReplyStep(replyId)).rejects.toThrow('smtp down');
    expect(await service.failReplyStep(replyId, 'send-failed')).toBe('ok');

    const failed = await view(support, id);
    expect(failed.conversation.find((item) => item.kind === 'reply')).toMatchObject({
      state: 'FAILED',
    });
    const list = await actions.messagesListAction({ tab: 'mine' });
    expect(list?.data?.rows.find((row) => row.id === id)?.replyFailed).toBe(true);

    mocks.send.mockClear();
    const retried = await actions.retryReplyAction({
      messageId: id,
      expectedVersion: failed.version,
      replyId,
    });
    expect(retried?.data).toBeDefined();
    expect(mocks.send).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'contact.reply-to-send' }),
    );
  });
});

const sendsFor = (replyId: string) =>
  mocks.send.mock.calls.flatMap(([event]) => (event.data.replyId === replyId ? [event] : []));

describe('a lost send', () => {
  it('queues a reply again a minute after its time, under its first event id', async () => {
    const { id, version } = await newMessage();
    mocks.send.mockRejectedValueOnce(new Error('jobs unreachable'));
    switchBrowser(support.browser);
    const reply = await actions.replyMessageAction({
      messageId: id,
      expectedVersion: version,
      key: uuid(),
      body: 'Thanks Ana, the bibimbap comes with a fried egg.',
      after: 'keep',
    });
    const replyId = reply?.data?.replyId ?? '';
    const sendAfter = reply?.data?.sendAfter ?? '';
    expect(replyId).not.toBe('');
    mocks.send.mockClear();

    await service.sweepQueuedReplies();
    expect(sendsFor(replyId)).toEqual([]);
    await service.sweepQueuedReplies(new Date(Date.parse(sendAfter) + 61_000));
    expect(sendsFor(replyId)).toEqual([
      expect.objectContaining({
        name: 'contact.reply-to-send',
        id: `reply-${replyId}-${sendAfter}`,
        data: expect.objectContaining({ replyId, messageId: id, sendAfter }),
      }),
    ]);

    await makeDue(replyId);
    expect(await service.sendReplyStep(replyId)).toBe('sent');
    mocks.send.mockClear();
    await service.sweepQueuedReplies(new Date(Date.now() + 3_600_000));
    expect(sendsFor(replyId)).toEqual([]);
  });
});

describe('the tables', () => {
  it('lets the app role read through policies only, and write through the functions only', async () => {
    const grants = await migrator.$queryRaw<{ privilege_type: string; table_name: string }[]>`
      SELECT privilege_type, table_name FROM information_schema.role_table_grants
      WHERE grantee = 'foodz_app' AND table_name IN
        ('contact_messages', 'contact_replies', 'contact_notes', 'contact_events', 'contact_message_staff')`;
    expect(new Set(grants.map((grant) => grant.privilege_type))).toEqual(new Set(['SELECT']));
    const readonly = await migrator.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) AS count FROM information_schema.role_table_grants
      WHERE grantee = 'foodz_readonly' AND table_name LIKE 'contact_%'`;
    expect(Number(readonly[0]?.count)).toBe(0);
  });

  it('keeps history lines from being changed', async () => {
    const { id } = await newMessage();
    await expect(
      migrator.$executeRaw`UPDATE contact_events SET kind = 'x' WHERE message_id = ${id}::uuid`,
    ).rejects.toThrow('append-only');
  });
});
