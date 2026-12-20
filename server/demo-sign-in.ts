import { isDeployedProduction } from './deployment';

type Env = Record<string, string | undefined>;

/**
 * F19 D5: "Try the demo" on /sign-in, one button per side, so a visitor doesn't have to copy the
 * demo password out of `.env`. On with DEMO_SIGN_IN=1 (.env.example, so every local .env),
 * only when the demo password is there to sign in with, and never on a production deployment.
 */
export function demoSignInOn(env: Env = process.env): boolean {
  return (
    ['1', 'true'].includes(env.DEMO_SIGN_IN ?? '') &&
    (env.DEMO_PASSWORD?.length ?? 0) >= 10 &&
    !isDeployedProduction(env)
  );
}

/** The demo account behind each button. Jamie (demo.courier@) drives the demo runs: no button. */
export const DEMO_LOGINS = {
  customer: 'demo.customer@foodz.example',
  partner: 'demo.partner@foodz.example',
  admin: 'demo.admin@foodz.example',
} as const;
