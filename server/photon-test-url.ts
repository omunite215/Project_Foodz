import { isDeployedProduction } from './deployment';

type Env = Record<string, string | undefined>;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * Test-only: `PHOTON_TEST_URL` sends address searches to a stand-in on this machine that gives
 * recorded answers (tests/e2e/photon-stub.mjs), so end-to-end runs don't wait on the public
 * server, which slows down under a test run's burst of lookups. Only a plain http URL on this
 * machine is taken; anything else, and any value on a production deployment, stops the server at
 * boot (./env.ts).
 */
export function photonTestUrlProblem(env: Env = process.env): string | null {
  const raw = env.PHOTON_TEST_URL?.trim();
  if (!raw) return null;
  if (isDeployedProduction(env)) {
    return 'PHOTON_TEST_URL is for tests only and is refused on production deployments.';
  }
  const url = URL.parse(raw);
  if (!url || url.protocol !== 'http:' || !LOOPBACK_HOSTS.has(url.hostname)) {
    return 'PHOTON_TEST_URL must be an http URL on this machine (127.0.0.1, localhost or [::1]).';
  }
  return null;
}

/** The stand-in's URL when the test switch is on and valid, otherwise null. */
export function photonTestUrl(env: Env = process.env): string | null {
  const raw = env.PHOTON_TEST_URL?.trim();
  return raw && !photonTestUrlProblem(env) ? raw : null;
}

export function photonTestUrlWarning(env: Env = process.env): string | null {
  return photonTestUrl(env)
    ? 'PHOTON_TEST_URL is on: address search uses the recorded stand-in. Use it for tests only.'
    : null;
}
