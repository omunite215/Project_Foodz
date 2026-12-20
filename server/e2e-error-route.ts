import { isDeployedProduction } from './deployment';

type Env = Record<string, string | undefined>;

/**
 * Test-only: `E2E_ERROR_ROUTE=1` makes /e2e-error fail on purpose, so the end-to-end run can see
 * the site's 500 page (S H6). Off, the address is an ordinary 404. Never on a production
 * deployment: there the server refuses to start with it (./env.ts).
 */
export function errorRouteOn(env: Env = process.env): boolean {
  return env.E2E_ERROR_ROUTE === '1' && !isDeployedProduction(env);
}

export function errorRouteRefused(env: Env = process.env): boolean {
  return env.E2E_ERROR_ROUTE === '1' && isDeployedProduction(env);
}
