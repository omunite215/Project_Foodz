import { createHmac } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { v7 as uuid } from 'uuid';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { CHANNEL_PERIOD_MS, channelPeriod, periodChannel } from '@/lib/realtime/channels';
import { PrismaClient } from '@/server/db/generated/client';
import { nextHeaders, switchBrowser } from './support/browser';
import { staffMember } from './support/staff';

/*
 * F11 Y3.2 against the realtime server the stack runs (Soketi 1.6), with raw protocol frames so
 * nothing on the client cooperates.
 *
 * Soketi's user sign-in can't cut an altered client: subscribing to any channel cancels its
 * sign-in timeout, so a client that never signs in keeps its subscriptions and is never found by
 * "terminate this user's connections" (the first test records that). Channels are therefore
 * renewed every 30 seconds instead: the server publishes only on the current period's name and
 * authorises only the last, current and next one, so a client that can no longer authorise hears
 * nothing within 60 seconds.
 */

vi.mock('next/headers', () => nextHeaders);
vi.mock('next/headers.js', () => nextHeaders);
vi.mock('@/server/jobs/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/jobs/client')>()),
  inngest: { send: vi.fn<() => Promise<unknown>>(async () => ({ ids: [] })) },
}));
vi.mock('@/server/security/breached-passwords', () => ({
  checkPasswordBreach: async () => 'clean',
}));
vi.mock('@/server/security/turnstile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/security/turnstile')>()),
  checkTurnstile: async () => 'passed',
}));

const APP = { id: 'f11-app', key: 'f11-key', secret: 'f11-secret' };

let soketi: StartedTestContainer;
let migrator: PrismaClient;
let pusher: typeof import('@/server/realtime/pusher');

interface Frame {
  event: string;
  channel?: string;
  data?: unknown;
}

class Client {
  socketId = '';
  readonly frames: Frame[] = [];
  closed: number | null = null;
  private readonly ws: WebSocket;
  private waiters: (() => void)[] = [];

  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.addEventListener('message', (message) => {
      this.frames.push(JSON.parse(String(message.data)) as Frame);
      this.wake();
    });
    this.ws.addEventListener('close', (event) => {
      this.closed = event.code;
      this.wake();
    });
  }

  private wake() {
    const waiting = this.waiters;
    this.waiters = [];
    for (const resolve of waiting) resolve();
  }

  send(frame: Frame) {
    this.ws.send(JSON.stringify(frame));
  }

  async until(test: () => boolean, ms = 5000) {
    const deadline = Date.now() + ms;
    while (!test()) {
      const left = deadline - Date.now();
      if (left <= 0) throw new Error('timed out waiting for the realtime server');
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left);
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  count(event: string, channel?: string) {
    return this.frames.filter(
      (f) => f.event === event && (channel === undefined || f.channel === channel),
    ).length;
  }

  close() {
    this.ws.close();
  }
}

async function start(env: Record<string, string> = {}) {
  return new GenericContainer('quay.io/soketi/soketi:1.6-16-alpine')
    .withEnvironment({
      SOKETI_DEFAULT_APP_ID: APP.id,
      SOKETI_DEFAULT_APP_KEY: APP.key,
      SOKETI_DEFAULT_APP_SECRET: APP.secret,
      ...env,
    })
    .withExposedPorts(6001)
    .withWaitStrategy(Wait.forListeningPorts())
    .start();
}

async function connect(server: StartedTestContainer = soketi) {
  const url = `ws://${server.getHost()}:${server.getMappedPort(6001)}/app/${APP.key}?protocol=7&client=js&version=8.4.0`;
  const client = new Client(url);
  await client.until(() => client.count('pusher:connection_established') > 0);
  const established = client.frames.find((f) => f.event === 'pusher:connection_established');
  client.socketId = (JSON.parse(String(established?.data)) as { socket_id: string }).socket_id;
  return client;
}

const channelAuth = (socketId: string, channel: string) =>
  `${APP.key}:${createHmac('sha256', APP.secret).update(`${socketId}:${channel}`).digest('hex')}`;

async function subscribe(client: Client, channel: string) {
  client.send({
    event: 'pusher:subscribe',
    data: { channel, auth: channelAuth(client.socketId, channel) },
  });
  await client.until(() => client.count('pusher_internal:subscription_succeeded', channel) > 0);
}

beforeAll(async () => {
  soketi = await start();
  process.env.PUSHER_APP_ID = APP.id;
  process.env.NEXT_PUBLIC_PUSHER_KEY = APP.key;
  process.env.PUSHER_SECRET = APP.secret;
  process.env.PUSHER_HOST = soketi.getHost();
  process.env.PUSHER_PORT = String(soketi.getMappedPort(6001));
  pusher = await import('@/server/realtime/pusher');
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
}, 120_000);

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  await migrator?.$disconnect();
  await soketi?.stop();
  for (const name of [
    'PUSHER_APP_ID',
    'NEXT_PUBLIC_PUSHER_KEY',
    'PUSHER_SECRET',
    'PUSHER_HOST',
    'PUSHER_PORT',
  ]) {
    Reflect.deleteProperty(process.env, name);
  }
});

describe('why the cut renews channels (Y3.2)', () => {
  it("Soketi 1.6 drops its sign-in timeout once a socket subscribes, so sign-in can't cut it", async () => {
    const strict = await start({
      SOKETI_DEFAULT_APP_USER_AUTHENTICATION: 'true',
      SOKETI_USER_AUTHENTICATION_TIMEOUT: '1000',
    });
    try {
      const idle = await connect(strict);
      await idle.until(() => idle.closed !== null, 4000);
      expect(idle.closed).toBe(4009);

      const sly = await connect(strict);
      await subscribe(sly, 'private-ops.e1');
      await new Promise((resolve) => setTimeout(resolve, 2500));
      expect(sly.closed).toBeNull();
      sly.close();
    } finally {
      await strict.stop();
    }
  });
});

describe('renewed channels (Y3.2)', () => {
  it("publishes only on the current period's name, so an old subscription goes quiet", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const base = (channelPeriod(Date.now()) + 10) * CHANNEL_PERIOD_MS + 1000;
    vi.setSystemTime(base);
    const now = channelPeriod(base);
    const channel = `private-user-${uuid()}`;

    const banned = await connect();
    await subscribe(banned, periodChannel(channel, now));
    await subscribe(banned, periodChannel(channel, now + 1));
    const honest = await connect();
    await subscribe(honest, periodChannel(channel, now + 2));

    await pusher.publish(channel, 'session.ended', { at: new Date().toISOString() });
    await banned.until(() => banned.count('session.ended') === 1);

    // A period later the next name, which it authorised in advance, still hears.
    vi.setSystemTime(base + CHANNEL_PERIOD_MS);
    await pusher.publish(channel, 'users.changed', { id: channel, at: new Date().toISOString() });
    await banned.until(() => banned.count('users.changed') === 1);

    // Two periods on (at most 60 s after it could last authorise) it hears nothing.
    vi.setSystemTime(base + 2 * CHANNEL_PERIOD_MS);
    await pusher.publish(channel, 'users.changed', { id: channel, at: new Date().toISOString() });
    await honest.until(() => honest.count('users.changed') === 1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(banned.count('users.changed')).toBe(1);
    banned.close();
    honest.close();
  });
});

const route = () => import('@/app/api/realtime/auth/route');
const post = (body: string) =>
  new Request('http://localhost:3456/api/realtime/auth', {
    method: 'POST',
    headers: {
      origin: 'http://localhost:3456',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body,
  });
const form = (channel: string) =>
  new URLSearchParams({ socket_id: '123.456', channel_name: channel }).toString();

describe('the subscription route', () => {
  it("signs the last, current and next period's name of an allowed channel, and nothing else", async () => {
    const member = await staffMember(migrator, 'customer');
    switchBrowser(member.browser);
    const channel = `private-user-${member.userId}`;
    // The test and the route read one held clock, mid-period: a period edge between their reads
    // would move every name by one.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime((channelPeriod(Date.now()) + 1.5) * CHANNEL_PERIOD_MS);
    const now = channelPeriod(Date.now());

    for (const period of [now - 1, now, now + 1]) {
      const response = await (await route()).POST(post(form(periodChannel(channel, period))));
      expect(response.status).toBe(200);
    }
    for (const name of [
      periodChannel(channel, now + 2),
      periodChannel(channel, now - 2),
      channel,
    ]) {
      const response = await (await route()).POST(post(form(name)));
      expect(response.status).toBe(403);
    }
    const other = await (
      await route()
    ).POST(post(form(periodChannel(`private-user-${uuid()}`, now))));
    expect(other.status).toBe(403);
  });

  it('refuses a signed-out caller', async () => {
    switchBrowser({ ip: '198.51.100.9', userAgent: 'test', jar: new Map() });
    const response = await (
      await route()
    ).POST(post(form(periodChannel(`private-user-${uuid()}`, channelPeriod(Date.now())))));
    expect(response.status).toBe(401);
  });
});
