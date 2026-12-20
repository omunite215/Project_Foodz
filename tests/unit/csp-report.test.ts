import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildCsp } from '@/server/security/csp';

/*
 * F19 2.4: the policy says where to report, the report route takes reports from this site's own
 * pages only, within a per-network limit, and logs a few short facts without query strings.
 */

const mocks = vi.hoisted(() => ({
  enforceRateLimit: vi.fn<(policy: string, key: string) => Promise<void>>(async () => {}),
  warn: vi.fn<(facts: Record<string, unknown>, message: string) => void>(),
}));

vi.mock('@/server/security/rate-limit', () => ({ enforceRateLimit: mocks.enforceRateLimit }));
vi.mock('@/server/logger', () => ({
  logger: { warn: mocks.warn, error: vi.fn<() => void>(), info: vi.fn<() => void>() },
}));
vi.mock('@/server/auth/session', () => ({}));

const { POST } = await import('@/app/api/csp-report/route');

const legacyReport = {
  'csp-report': {
    'document-uri': 'https://foodz.example/checkout?coupon=SECRET10#pay',
    'violated-directive': 'script-src-elem',
    'effective-directive': 'script-src-elem',
    'blocked-uri': 'https://evil.example/x.js?token=abc',
    disposition: 'enforce',
    'script-sample': 'alert(document.cookie)',
  },
};

function report(body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request('http://localhost/api/csp-report', {
      method: 'POST',
      headers: {
        'content-type': 'application/csp-report',
        'sec-fetch-site': 'same-origin',
        'x-forwarded-for': '203.0.113.7',
        ...headers,
      },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  mocks.enforceRateLimit.mockReset();
  mocks.enforceRateLimit.mockImplementation(async () => {});
  mocks.warn.mockReset();
});

describe('content security policy reports', () => {
  it('asks browsers to report to the same-origin route, and no longer allows Sentry', () => {
    const csp = buildCsp({ nonce: 'n', isDev: false, reportUri: '/api/csp-report' });
    expect(csp).toContain('report-uri /api/csp-report');
    expect(csp).not.toMatch(/sentry/i);
  });

  it('logs the directive, the blocked origin and the page path, without queries or code', async () => {
    const response = await report(legacyReport);
    expect(response.status).toBe(204);
    expect(mocks.enforceRateLimit).toHaveBeenCalledWith('csp.report', expect.any(String));
    expect(mocks.warn).toHaveBeenCalledWith(
      {
        directive: 'script-src-elem',
        blocked: 'https://evil.example',
        page: '/checkout',
        disposition: 'enforce',
      },
      'content security policy report',
    );
    const logged = JSON.stringify(mocks.warn.mock.calls);
    expect(logged).not.toMatch(/SECRET10|token=abc|document\.cookie/);
  });

  it('never logs the token of an unsubscribe link the report came from', async () => {
    // A stand-in for the signed token (a real-looking one would trip the secrets scan).
    const token = `signed.${'link'.repeat(8)}`;
    for (const page of [
      `/unsubscribe/${token}`,
      `/Unsubscribe/${token}`,
      `/api/unsubscribe/${token}`,
    ]) {
      mocks.warn.mockReset();
      const body = {
        'csp-report': {
          ...legacyReport['csp-report'],
          'document-uri': `https://foodz.example${page}`,
        },
      };
      expect((await report(body)).status).toBe(204);
      expect(mocks.warn.mock.calls[0]?.[0]).toMatchObject({
        page: expect.stringMatching(/\[token\]$/),
      });
      expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain(token);
    }
  });

  it('reads the Reporting API format too, and keywords such as inline', async () => {
    const response = await report(
      [
        {
          type: 'csp-violation',
          body: {
            documentURL: 'https://foodz.example/menu',
            effectiveDirective: 'style-src-attr',
            blockedURL: 'inline',
            disposition: 'report',
          },
        },
      ],
      { 'content-type': 'application/reports+json' },
    );
    expect(response.status).toBe(204);
    expect(mocks.warn.mock.calls[0]?.[0]).toEqual({
      directive: 'style-src-attr',
      blocked: 'inline',
      page: '/menu',
      disposition: 'report',
    });
  });

  it('refuses reports sent from another site, before they spend the limit', async () => {
    const response = await report(legacyReport, { 'sec-fetch-site': 'cross-site' });
    expect(response.status).toBe(403);
    expect(mocks.enforceRateLimit).not.toHaveBeenCalled();
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it('answers 429 past the limit, and refuses other types, bad bodies and big ones', async () => {
    const { rateLimited } = await import('@/server/errors');
    mocks.enforceRateLimit.mockRejectedValueOnce(rateLimited('slow down', 30));
    expect((await report(legacyReport)).status).toBe(429);
    expect((await report(legacyReport, { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await report('{not json')).status).toBe(400);
    expect((await report({ other: true })).status).toBe(400);
    expect((await report('x'.repeat(9000))).status).toBe(413);
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it('takes POST only', async () => {
    const response = await POST(new Request('http://localhost/api/csp-report'));
    expect(response.status).toBe(405);
  });
});
