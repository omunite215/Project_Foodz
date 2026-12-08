import { describe, expect, it } from 'vitest';
import nextConfig from '../../next.config';

// F5 A1.9, threat T22: staff pages are never indexed and never kept by the browser.
describe('/admin response headers', () => {
  it('are noindex and no-store for every staff page', async () => {
    const rules = (await nextConfig.headers?.()) ?? [];
    const admin = rules.find((rule) => rule.source === '/admin/:path*');
    expect(admin?.headers).toEqual(
      expect.arrayContaining([
        { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
        { key: 'Cache-Control', value: 'no-store' },
      ]),
    );
  });
});

// F12 staff acceptance M1: the staff screens' reads are route handlers under /api/v1/admin.
describe('/api/v1/admin response headers', () => {
  it('are noindex and no-store like the pages they feed', async () => {
    const rules = (await nextConfig.headers?.()) ?? [];
    const reads = rules.find((rule) => rule.source === '/api/v1/admin/:path*');
    expect(reads?.headers).toEqual(
      expect.arrayContaining([
        { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
        { key: 'Cache-Control', value: 'no-store' },
      ]),
    );
  });
});
