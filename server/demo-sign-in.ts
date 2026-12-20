import { isDeployedProduction } from './deployment';

type Env = Record<string, string | undefined>;

/** Hosts of a site that runs on this machine (the dev server, the compose app, the test server). */
const LOCAL_SITE_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Whether the site's own address (BETTER_AUTH_URL) is this machine. */
function isLocalSite(env: Env): boolean {
  const host = env.BETTER_AUTH_URL ? URL.parse(env.BETTER_AUTH_URL)?.hostname : undefined;
  return host !== undefined && LOCAL_SITE_HOSTS.has(host);
}

/**
 * F19 D5: "Try the demo" on /sign-in, one button per side, so a visitor doesn't have to copy the
 * demo password out of `.env`. On with DEMO_SIGN_IN=1 (.env.example, so every local .env),
 * only when the demo password is there to sign in with, only for a site on this machine (a copy
 * of `.env.example` on a host the production check doesn't know stays off), and never on a
 * production deployment.
 */
export function demoSignInOn(env: Env = process.env): boolean {
  return (
    ['1', 'true'].includes(env.DEMO_SIGN_IN ?? '') &&
    (env.DEMO_PASSWORD?.length ?? 0) >= 10 &&
    isLocalSite(env) &&
    !isDeployedProduction(env)
  );
}

/** The demo account behind each button. Jamie (demo.courier@) drives the demo runs: no button. */
export const DEMO_LOGINS = {
  customer: 'demo.customer@foodz.example',
  partner: 'demo.partner@foodz.example',
  admin: 'demo.admin@foodz.example',
} as const;
