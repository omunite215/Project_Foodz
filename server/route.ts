import 'server-only';
import { type z, ZodError } from 'zod';
import { isStaff, type Permission } from '@/server/auth/roles';
import { getActor, getSession, requirePermission, type UserActor } from '@/server/auth/session';
import { AppError, forbidden, unauthenticated } from '@/server/errors';
import { networkOf } from '@/server/client-ip';
import { limitKeyOf } from '@/server/limit-key';
import { logger } from '@/server/logger';
import { PENDING_BAN_ROUTES } from '@/server/modules/users/rules';
import { clientIp } from '@/server/request';
import { enforceRateLimit, type RateLimitPolicy } from '@/server/security/rate-limit';
import { isSameOrigin } from '@/server/security/origin';

/*
 * The wrapper every partner REST route goes through (F6 contract §0): same-origin check on
 * writes, the session (banned accounts resolve to signed out), staff refused, the rate limit,
 * the JSON body (16 KB at most), then the handler. Errors leave as the same object Server
 * Actions answer, with Retry-After on 429; every answer is `no-store`.
 */

export const MAX_BODY_BYTES = 16 * 1024;

export interface RouteContext {
  actor: UserActor;
  /** The caller's session: the one that goes online owns the location (B9). */
  sessionId: string | null;
  body: unknown;
  /** The dynamic segments of the route (`[offerId]`), checked by the handler's own schema. */
  params: Record<string, string>;
  /** The query string, checked by the handler's own schema. */
  query: Record<string, string>;
}

/** What Next passes a route handler as its second argument (params is a promise in Next 16). */
interface HandlerContext {
  params?: Promise<Record<string, string | string[] | undefined>>;
}

async function readParams(context: HandlerContext | undefined): Promise<Record<string, string>> {
  const raw = (await context?.params) ?? {};
  return Object.fromEntries(
    Object.entries(raw).flatMap(([key, value]) =>
      typeof value === 'string' ? [[key, value]] : [],
    ),
  );
}

const NO_STORE = { 'cache-control': 'no-store' } as const;

function errorResponse(error: AppError) {
  const headers: Record<string, string> = { ...NO_STORE };
  if (error.retryAfterSeconds !== undefined)
    headers['retry-after'] = String(error.retryAfterSeconds);
  return Response.json(error.toJSON(), { status: error.status, headers });
}

const STAFF_REFUSAL = () =>
  new AppError('NOT_A_CUSTOMER', "Staff accounts can't use the partner app.", 403);

const tooLarge = () => new AppError('INVALID_INPUT', 'That request is too large.', 413);

/** Reads chunks until the end, or stops (null) once they pass the cap. */
async function collect(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  chunks: Uint8Array[],
  size: number,
): Promise<number | null> {
  const { done, value } = await reader.read();
  if (done) return size;
  const total = size + value.byteLength;
  if (total > MAX_BODY_BYTES) {
    await reader.cancel();
    return null;
  }
  chunks.push(value);
  return collect(reader, chunks, total);
}

/**
 * The JSON body, read with a cap (security gate S2): a declared length over 16 KB is refused
 * before anything is read, and a body without one stops being read once it passes the cap.
 */
async function readBody(request: Request): Promise<unknown> {
  if (request.method === 'GET' || request.method === 'HEAD') return undefined;
  if (Number(request.headers.get('content-length') ?? '0') > MAX_BODY_BYTES) throw tooLarge();
  if (!request.body) return {};
  const chunks: Uint8Array[] = [];
  if ((await collect(request.body.getReader(), chunks, 0)) === null) throw tooLarge();
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AppError('INVALID_INPUT', 'That request could not be read.', 400);
  }
}

const PARTNER_UNAVAILABLE = "You can't do that right now. Call Foodz Kitchen if you need help.";
// K3: the words for going online while a ban waits for his delivery.
const ONLINE_UNAVAILABLE = "You can't go online right now. Call Foodz Kitchen if you need help.";

export function partnerRoute<T>(options: {
  name: string;
  rateLimit: RateLimitPolicy;
  /** Count the limit per session instead of per account (the shared demo partner's practice). */
  rateLimitBy?: 'session';
  handler: (context: RouteContext) => Promise<T>;
}) {
  return async function handle(request: Request, context?: HandlerContext): Promise<Response> {
    const started = performance.now();
    try {
      if (request.method !== 'GET' && !isSameOrigin(request)) throw forbidden();
      const actor = await getActor();
      if (actor.kind !== 'user') throw unauthenticated();
      if (isStaff(actor.role)) throw STAFF_REFUSAL();
      // F11 K3.1: a ban waiting for this courier's delivery leaves him only that delivery.
      if (actor.pendingBan && !PENDING_BAN_ROUTES.has(options.name)) {
        throw new AppError(
          'PARTNER_UNAVAILABLE',
          options.name === 'partner.availability' ? ONLINE_UNAVAILABLE : PARTNER_UNAVAILABLE,
          403,
        );
      }
      const session = await getSession();
      const sessionId = session && session.user.id === actor.userId ? session.session.id : null;
      await enforceRateLimit(
        options.rateLimit,
        options.rateLimitBy === 'session' && sessionId
          ? `session:${sessionId}`
          : await limitKeyOf(actor),
      );
      const body = await readBody(request);
      const result = await options.handler({
        actor,
        sessionId,
        body,
        params: await readParams(context),
        query: Object.fromEntries(new URL(request.url).searchParams),
      });
      return Response.json(result, { headers: NO_STORE });
    } catch (error) {
      if (error instanceof AppError) return errorResponse(error);
      if (error instanceof ZodError) {
        const fieldErrors: Record<string, string[]> = {};
        for (const issue of error.issues) {
          const key = issue.path.join('.') || 'body';
          (fieldErrors[key] ??= []).push(issue.message);
        }
        return errorResponse(
          new AppError('INVALID_INPUT', 'Check the request.', 422, { fieldErrors }),
        );
      }
      logger.error({ err: error, route: options.name }, 'route failed');
      return Response.json(
        { code: 'INTERNAL', message: 'Something went wrong. Please try again.' },
        { status: 500, headers: NO_STORE },
      );
    } finally {
      logger.info({ route: options.name, ms: Math.round(performance.now() - started) }, 'route');
    }
  };
}

/**
 * The wrapper for staff file downloads (F9 A64: the payouts CSVs). POST only, so a download that
 * writes an audit entry and spends a limit can't be triggered by a link from another site;
 * same-origin; the permission with two-factor (the demo admin may read); the rate limit; the
 * capped JSON body. The handler returns the file response; errors leave as JSON.
 */
export function staffRoute(options: {
  name: string;
  rateLimit: RateLimitPolicy;
  permission: Permission;
  handler: (context: {
    actor: UserActor;
    body: unknown;
    params: Record<string, string>;
  }) => Promise<Response>;
}) {
  return async function handle(request: Request, context?: HandlerContext): Promise<Response> {
    const started = performance.now();
    try {
      if (request.method !== 'POST') {
        return Response.json(
          { code: 'INVALID_INPUT', message: 'Use POST.' },
          { status: 405, headers: { ...NO_STORE, allow: 'POST' } },
        );
      }
      if (!isSameOrigin(request)) throw forbidden();
      const actor = await requirePermission(options.permission, { write: false });
      if (!isStaff(actor.role)) throw forbidden();
      await enforceRateLimit(options.rateLimit, await limitKeyOf(actor));
      const body = await readBody(request);
      return await options.handler({ actor, body, params: await readParams(context) });
    } catch (error) {
      if (error instanceof AppError) return errorResponse(error);
      if (error instanceof ZodError) {
        const fieldErrors: Record<string, string[]> = {};
        for (const issue of error.issues) {
          const key = issue.path.join('.') || 'body';
          (fieldErrors[key] ??= []).push(issue.message);
        }
        return errorResponse(
          new AppError('INVALID_INPUT', 'Check the request.', 422, { fieldErrors }),
        );
      }
      logger.error({ err: error, route: options.name }, 'route failed');
      return Response.json(
        { code: 'INTERNAL', message: 'Something went wrong. Please try again.' },
        { status: 500, headers: NO_STORE },
      );
    } finally {
      logger.info({ route: options.name, ms: Math.round(performance.now() - started) }, 'route');
    }
  };
}

/** A GET's input, as JSON in `?input=`: 4 KB at most once decoded. */
export const MAX_QUERY_INPUT = 4 * 1024;

/**
 * A request made from another site: the browser says so (`Sec-Fetch-Site`), or names a foreign
 * origin. A page the user opened from the address bar (`none`) is their own.
 */
function fromAnotherSite(request: Request) {
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return true;
  return request.headers.get('origin') !== null && !isSameOrigin(request);
}

/** `?input=` as JSON; nothing else may sit in the query. */
function readQueryInput(request: Request): unknown {
  const search = new URL(request.url).searchParams;
  for (const key of search.keys()) {
    if (key !== 'input') throw new AppError('INVALID_INPUT', 'Check the request.', 400);
  }
  const raw = search.get('input');
  if (raw === null || raw === '') return {};
  if (raw.length > MAX_QUERY_INPUT) throw tooLarge();
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new AppError('INVALID_INPUT', 'That request could not be read.', 400);
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The wrapper for the staff screens' reads (F12 staff acceptance M1): a route handler, so a read
 * never waits in the page's Server Action queue and never holds a write up behind it. The checks
 * are the read action's own: the permission with two-factor (the demo admin may read), staff
 * only, a courier waiting on a ban refused, the same rate limit under the same key. GET takes its
 * input as JSON in `?input=`; POST, for reads whose input is large or names a customer, takes it
 * as the capped body and must come from the site. Path segments join the input, and the module's
 * own schema checks the whole. Requests from other sites are refused; every answer is `no-store`.
 */
export function staffReadRoute<Schema extends z.ZodType, T>(options: {
  name: string;
  rateLimit: RateLimitPolicy;
  permission: Permission;
  method?: 'GET' | 'POST';
  input?: Schema;
  handler: (context: { actor: UserActor; input: z.output<Schema> }) => Promise<T>;
}) {
  const method = options.method ?? 'GET';
  return async function handle(request: Request, context?: HandlerContext): Promise<Response> {
    const started = performance.now();
    try {
      if (request.method !== method) {
        return Response.json(
          { code: 'INVALID_INPUT', message: `Use ${method}.` },
          { status: 405, headers: { ...NO_STORE, allow: method } },
        );
      }
      if (method === 'POST' ? !isSameOrigin(request) : fromAnotherSite(request)) throw forbidden();
      const actor = await requirePermission(options.permission, { write: false });
      if (actor.kind !== 'user' || actor.pendingBan) throw unauthenticated();
      if (!isStaff(actor.role)) throw forbidden();
      await enforceRateLimit(options.rateLimit, await limitKeyOf(actor));
      const raw = method === 'POST' ? await readBody(request) : readQueryInput(request);
      const params = await readParams(context);
      if (!isRecord(raw)) throw new AppError('INVALID_INPUT', 'Check the request.', 422);
      const merged = { ...raw, ...params };
      const input = options.input ? options.input.parse(merged) : undefined;
      if (!options.input && Object.keys(merged).length > 0) {
        throw new AppError('INVALID_INPUT', 'Check the request.', 422);
      }
      // The schema's output when there is one; none takes nothing.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const result = await options.handler({ actor, input: input as z.output<Schema> });
      return Response.json(result, { headers: NO_STORE });
    } catch (error) {
      if (error instanceof AppError) return errorResponse(error);
      if (error instanceof ZodError) {
        const fieldErrors: Record<string, string[]> = {};
        for (const issue of error.issues) {
          const key = issue.path.join('.') || 'body';
          (fieldErrors[key] ??= []).push(issue.message);
        }
        return errorResponse(
          new AppError('INVALID_INPUT', 'Check the request.', 422, { fieldErrors }),
        );
      }
      logger.error({ err: error, route: options.name }, 'route failed');
      return Response.json(
        { code: 'INTERNAL', message: 'Something went wrong. Please try again.' },
        { status: 500, headers: NO_STORE },
      );
    } finally {
      logger.info({ route: options.name, ms: Math.round(performance.now() - started) }, 'route');
    }
  };
}

/** A text file as a streamed, never-cached download. */
export function fileResponse(file: {
  fileName: string;
  body: string;
  contentType: string;
}): Response {
  const bytes = new TextEncoder().encode(file.body);
  const chunk = 64 * 1024;
  let offset = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.subarray(offset, offset + chunk));
      offset += chunk;
    },
  });
  return new Response(stream, {
    headers: {
      ...NO_STORE,
      'content-type': file.contentType,
      'content-disposition': `attachment; filename="${file.fileName}"`,
      'x-content-type-options': 'nosniff',
    },
  });
}

// ------------------------------------------------------------------ public routes (F17 §5.4)

/** What every public route answers with: never cached, never indexed, no referrer onwards. */
export const PUBLIC_HEADERS = {
  'cache-control': 'no-store',
  'x-robots-tag': 'noindex',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
} as const;

export interface PublicRouteContext {
  /** The caller's network (an IPv6 /64 counts as one), for the route's own limits. */
  network: string;
  params: Record<string, string>;
  /** The body as text, read with the cap; empty for GET. */
  body: string;
}

const plainAnswer = (status: number, text: string, extra: Record<string, string> = {}) =>
  new Response(text, {
    status,
    headers: { ...PUBLIC_HEADERS, 'content-type': 'text/plain; charset=utf-8', ...extra },
  });

/** The body as text, or null once it passes the cap (a missing length is no excuse). */
async function readCappedText(request: Request, maxBytes: number): Promise<string | null> {
  if (Number(request.headers.get('content-length') ?? '0') > maxBytes) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- a stream is read one chunk at a time
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      // oxlint-disable-next-line no-await-in-loop -- stops the stream, then leaves the loop
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * The twin of `publicAction` for routes that serve signed-out people or machines (RFC 8058
 * one-click, webhooks): no session and no cookie read, other methods refused with 405, the body
 * capped (413), and every answer `no-store`, `noindex` and `no-referrer`. No same-origin check:
 * these are cross-site by design and never act on a session. Errors answer a fixed body.
 */
export function publicRoute(options: {
  name: string;
  methods: readonly ('GET' | 'POST')[];
  maxBodyBytes: number;
  handler: (request: Request, context: PublicRouteContext) => Promise<Response>;
}) {
  return async function handle(request: Request, context?: HandlerContext): Promise<Response> {
    const method = options.methods.find((allowed) => allowed === request.method);
    if (!method) {
      return plainAnswer(405, 'Method not allowed.', { allow: options.methods.join(', ') });
    }
    try {
      const body = method === 'GET' ? '' : await readCappedText(request, options.maxBodyBytes);
      if (body === null) return plainAnswer(413, 'Too large.');
      const response = await options.handler(request, {
        network: networkOf(clientIp(request.headers)),
        params: await readParams(context),
        body,
      });
      for (const [name, value] of Object.entries(PUBLIC_HEADERS)) response.headers.set(name, value);
      return response;
    } catch (error) {
      if (error instanceof AppError) {
        const extra: Record<string, string> =
          error.retryAfterSeconds === undefined
            ? {}
            : { 'retry-after': String(error.retryAfterSeconds) };
        return plainAnswer(
          error.status,
          error.status === 429 ? 'Too many requests.' : 'Refused.',
          extra,
        );
      }
      logger.error({ err: error, route: options.name }, 'public route failed');
      return plainAnswer(500, 'Something went wrong.');
    }
  };
}
