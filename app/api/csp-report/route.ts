import { logger } from '@/server/logger';
import { publicRoute } from '@/server/route';
import { enforceRateLimit } from '@/server/security/rate-limit';

/*
 * F19 2.4: where browsers report what the content security policy blocked (`report-uri` in
 * proxy.ts). Only this site's own pages report here: a browser request from another site is
 * refused. The report is logged as a few short facts (the directive, the blocked origin, the
 * page's path), never its query strings or the sample of blocked code. Nothing is stored.
 */

const MAX_BODY_BYTES = 8 * 1024;
const REPORT_TYPES = ['application/csp-report', 'application/json', 'application/reports+json'];
const FACT_LENGTH = 120;

const empty = (status: number) => new Response(null, { status });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const short = (value: unknown) =>
  typeof value === 'string' ? value.slice(0, FACT_LENGTH) : undefined;

/** An address's origin, or the keyword a browser sends instead ("inline", "eval"). */
function where(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const url = URL.parse(value);
  return url && url.origin !== 'null' ? url.origin : short(value.split(/[?#]/)[0]);
}

/** Pages whose address is itself a secret: the one-click unsubscribe link's token. */
const SECRET_PATHS = ['/unsubscribe/', '/api/unsubscribe/'];

/** The page's path, with a secret in it replaced, so no link that acts for someone is logged. */
function pathOf(value: unknown): string | undefined {
  const path = (typeof value === 'string' && URL.parse(value)?.pathname) || undefined;
  if (!path) return undefined;
  const secret = SECRET_PATHS.find((prefix) => path.toLowerCase().startsWith(prefix));
  return secret ? `${secret}[token]` : short(path);
}

/** The report inside either format: `{"csp-report": {...}}` or Reporting API `[{"body": {...}}]`. */
function reportOf(body: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (isRecord(parsed) && isRecord(parsed['csp-report'])) return parsed['csp-report'];
  const first: unknown = Array.isArray(parsed) ? parsed[0] : null;
  return isRecord(first) && isRecord(first.body) ? first.body : null;
}

export const POST = publicRoute({
  name: 'csp.report',
  methods: ['POST'],
  maxBodyBytes: MAX_BODY_BYTES,
  handler: async (request, { network, body }) => {
    const site = request.headers.get('sec-fetch-site');
    if (site && site !== 'same-origin') return empty(403);
    await enforceRateLimit('csp.report', `network:${network}`);
    const type = (request.headers.get('content-type') ?? '').toLowerCase();
    if (!REPORT_TYPES.some((allowed) => type.startsWith(allowed))) return empty(415);
    const report = reportOf(body);
    if (!report) return empty(400);
    logger.warn(
      {
        directive:
          short(report['effective-directive'] ?? report.effectiveDirective) ??
          short(report['violated-directive']),
        blocked: where(report['blocked-uri'] ?? report.blockedURL),
        page: pathOf(report['document-uri'] ?? report.documentURL),
        disposition: short(report.disposition),
      },
      'content security policy report',
    );
    return empty(204);
  },
});
