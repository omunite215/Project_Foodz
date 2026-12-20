import { z } from 'zod';

/*
 * The content security policy has no 'unsafe-eval', and Zod checks for it on its first parse by
 * calling `Function('')`. The browser blocks that and files a CSP report from every page (F19
 * 2.4's endpoint showed two per page load), which would bury real reports and spend the report
 * limit. Jitless mode skips the check and the compiled fast path the browser couldn't use
 * anyway. The root providers call this when their module loads, before anything renders.
 */
export function skipZodEvalCheck() {
  z.config({ jitless: true });
}
