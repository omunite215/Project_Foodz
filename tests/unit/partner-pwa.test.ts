import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import nextConfig from '../../next.config';

/*
 * The installable partner app (F6 design 2.6, security S9): the start page must sit inside the
 * manifest's scope, or browsers drop the scope and open the whole site in the app; and the worker
 * must be allowed to control that scope, start page included.
 */

const root = path.join(import.meta.dirname, '..', '..');
const manifest: {
  start_url: string;
  scope: string;
  icons: { src: string; purpose: string }[];
} = JSON.parse(readFileSync(path.join(root, 'public/partner/manifest.webmanifest'), 'utf8'));

describe('the partner app manifest and worker', () => {
  it('keeps the start page inside the scope', () => {
    expect(manifest.scope).toBe('/partner');
    expect(manifest.start_url.startsWith(manifest.scope)).toBe(true);
  });

  it('points at icons that exist, one of them maskable', () => {
    for (const icon of manifest.icons) {
      expect(existsSync(path.join(root, 'public', icon.src))).toBe(true);
    }
    expect(manifest.icons.some((icon) => icon.purpose === 'maskable')).toBe(true);
  });

  it('lets the worker under /partner/ control /partner itself', async () => {
    const rules = (await nextConfig.headers?.()) ?? [];
    const worker = rules.find((rule) => rule.source === '/partner/sw.js');
    expect(worker?.headers).toContainEqual({ key: 'Service-Worker-Allowed', value: '/partner' });
  });
});

/** Loads the worker's script into a stand-in for its global scope. */
function loadWorker(href: string) {
  const handlers = new Map<string, (event: unknown) => void>();
  const opened: string[] = [];
  let skipped = 0;
  const self = {
    location: new URL(href),
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      handlers.set(type, handler);
    },
    skipWaiting: () => {
      skipped += 1;
    },
  };
  const caches = {
    open: async (name: string) => {
      opened.push(name);
      return { addAll: async () => {} };
    },
  };
  const source = readFileSync(path.join(root, 'public/partner/sw.js'), 'utf8');
  runInNewContext(source, { self, caches, URL, fetch });
  return { handlers, opened, skipped: () => skipped };
}

describe('the partner app worker (F19 H6)', () => {
  it("names its cache after the build it was registered with, or 'dev'", async () => {
    for (const [href, name] of [
      ['https://foodz.example/partner/sw.js?v=4f2a9c1', 'partner-4f2a9c1'],
      ['https://foodz.example/partner/sw.js', 'partner-dev'],
      ['https://foodz.example/partner/sw.js?v=%3Cscript%3E', 'partner-dev'],
    ] as const) {
      const worker = loadWorker(href);
      const waits: Promise<unknown>[] = [];
      worker.handlers.get('install')?.({ waitUntil: (p: Promise<unknown>) => waits.push(p) });
      await Promise.all(waits);
      expect(worker.opened).toEqual([name]);
    }
  });

  it('takes over only when a page of this site asks', () => {
    const worker = loadWorker('https://foodz.example/partner/sw.js?v=1');
    const message = worker.handlers.get('message');
    const data = { type: 'SKIP_WAITING' };
    message?.({ data, source: null });
    message?.({ data, source: { type: 'window', url: 'https://evil.example/partner' } });
    message?.({ data, source: { type: 'worker', url: 'https://foodz.example/partner/x.js' } });
    expect(worker.skipped()).toBe(0);
    message?.({ data, source: { type: 'window', url: 'https://foodz.example/partner' } });
    expect(worker.skipped()).toBe(1);
  });
});
