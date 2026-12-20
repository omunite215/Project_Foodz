import { createEnv } from '@t3-oss/env-nextjs';
import { z } from 'zod';
import { clientIpOptInRefused, clientIpWarning } from './client-ip';
import { contactKeyDistinct, hashKeyDistinct } from './security/key-checks';
import { dispatchOverridesRefused, dispatchTimingWarning } from './modules/delivery/rules';
import { errorRouteRefused } from './e2e-error-route';
import { photonTestUrlProblem, photonTestUrlWarning } from './photon-test-url';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1')
  .default(false);

export const env = createEnv({
  server: {
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

    DATABASE_URL: z.url(),
    // Connections each server process may hold. Size it so tasks × this stays under the database's
    // max_connections (RDS sets that from the instance size).
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
    // redis:// locally, rediss:// (TLS) for ElastiCache.
    REDIS_URL: z.url({ protocol: /^rediss?$/ }),

    // Local RustFS sets the endpoint and keys; on AWS leave all three unset (task role, AWS endpoint).
    S3_ENDPOINT: z.url().optional(),
    S3_REGION: z.string().default('auto'),
    S3_ACCESS_KEY_ID: z.string().min(1).optional(),
    S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
    S3_PUBLIC_BUCKET: z.string().min(1),
    S3_PRIVATE_BUCKET: z.string().min(1),
    S3_PUBLIC_URL: z.url(),

    SMTP_URL: z.url(),
    EMAIL_FROM: z.string().min(3),

    PUSHER_APP_ID: z.string().min(1),
    PUSHER_SECRET: z.string().min(1),
    PUSHER_HOST: z.string().optional(),
    PUSHER_PORT: z.coerce.number().int().optional(),
    PUSHER_USE_TLS: bool,

    INNGEST_EVENT_KEY: z.string().optional(),
    INNGEST_SIGNING_KEY: z.string().optional(),

    BETTER_AUTH_SECRET: z.string().min(32),
    BETTER_AUTH_URL: z.url(),
    TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
    // Test-only: take the client address from X-Forwarded-For without a proxy (server/client-ip.ts).
    CLIENT_IP_FROM_HEADER: bool,
    GOOGLE_CLIENT_ID: z.string().optional(),
    GOOGLE_CLIENT_SECRET: z.string().optional(),

    TURNSTILE_SECRET_KEY: z.string().min(1),

    STRIPE_SECRET_KEY: z.string().startsWith('sk_').optional(),
    STRIPE_WEBHOOK_SECRET: z.string().startsWith('whsec_').optional(),
    // How long a card order waits for its payment (F4 B8). Local and CI may lower it to watch
    // an expiry happen.
    ORDER_PAYMENT_TTL_MINUTES: z.coerce.number().int().min(1).max(60).default(15),

    FIELD_ENCRYPTION_KEY: z
      .string()
      .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64-encoded'),
    // F6 B4: flags the same partner ID number on two applications.
    ID_NUMBER_HASH_KEY: z
      .string()
      .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64-encoded'),
    // F17: signs the one-click unsubscribe links in emails (no storage, no expiry).
    UNSUBSCRIBE_TOKEN_KEY: z
      .string()
      .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64-encoded'),
    // While rotating only: links signed with the old key keep working (verify only).
    UNSUBSCRIBE_TOKEN_KEY_PREVIOUS: z
      .string()
      .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64-encoded')
      .optional(),
    // F17: keys the bounced-address list, so it holds no address.
    EMAIL_ADDRESS_HASH_KEY: z
      .string()
      .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64-encoded'),

    // F14 §3.2: keyed hashes of a sender's network. Optional: derived from FIELD_ENCRYPTION_KEY
    // when unset; when set, it must differ from both keys above.
    CONTACT_HASH_KEY: z
      .string()
      .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64-encoded')
      .optional(),
    // F14: the Undo window before a reply's email leaves (10), and the due clocks' test knob.
    CONTACT_SEND_DELAY_SECONDS: z.coerce.number().int().min(3).max(60).default(10),
    CONTACT_DUE_SCALE: z.coerce.number().positive().max(10).default(1),

    SENTRY_DSN: z.url().optional(),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  },
  client: {
    NEXT_PUBLIC_SITE_URL: z.url(),
    NEXT_PUBLIC_PUSHER_KEY: z.string().min(1),
    NEXT_PUBLIC_PUSHER_HOST: z.string().optional(),
    NEXT_PUBLIC_PUSHER_PORT: z.coerce.number().int().optional(),
    NEXT_PUBLIC_PUSHER_USE_TLS: bool,
    NEXT_PUBLIC_PUSHER_CLUSTER: z.string().default('mt1'),
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: z.string().min(1),
    NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: z.string().startsWith('pk_').optional(),
    NEXT_PUBLIC_SENTRY_DSN: z.url().optional(),
  },
  experimental__runtimeEnv: {
    NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
    NEXT_PUBLIC_PUSHER_KEY: process.env.NEXT_PUBLIC_PUSHER_KEY,
    NEXT_PUBLIC_PUSHER_HOST: process.env.NEXT_PUBLIC_PUSHER_HOST,
    NEXT_PUBLIC_PUSHER_PORT: process.env.NEXT_PUBLIC_PUSHER_PORT,
    NEXT_PUBLIC_PUSHER_USE_TLS: process.env.NEXT_PUBLIC_PUSHER_USE_TLS,
    NEXT_PUBLIC_PUSHER_CLUSTER: process.env.NEXT_PUBLIC_PUSHER_CLUSTER,
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY,
    NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY,
    NEXT_PUBLIC_SENTRY_DSN: process.env.NEXT_PUBLIC_SENTRY_DSN,
  },
  // Docker image builds run without secrets; the values are validated when the server starts.
  skipValidation: process.env.SKIP_ENV_VALIDATION === '1',
  emptyStringAsUndefined: true,
});

// Checked when the server starts (instrumentation.ts imports this file).
if (!hashKeyDistinct(process.env)) {
  throw new Error(
    'FIELD_ENCRYPTION_KEY, ID_NUMBER_HASH_KEY, EMAIL_ADDRESS_HASH_KEY and the unsubscribe keys must all differ.',
  );
}
if (!contactKeyDistinct(process.env)) {
  throw new Error('CONTACT_HASH_KEY must differ from FIELD_ENCRYPTION_KEY and ID_NUMBER_HASH_KEY.');
}
if (clientIpOptInRefused(process.env)) {
  throw new Error('CLIENT_IP_FROM_HEADER is for tests only and is refused in production.');
}
if (dispatchOverridesRefused(process.env)) {
  throw new Error('FOODZ_TEST_TIMING is for tests only and is refused on production deployments.');
}
if (errorRouteRefused(process.env)) {
  throw new Error('E2E_ERROR_ROUTE is for tests only and is refused on production deployments.');
}
const photonProblem = photonTestUrlProblem(process.env);
if (photonProblem) throw new Error(photonProblem);
const timingWarning = dispatchTimingWarning(process.env);
if (timingWarning) console.warn(timingWarning);
const ipWarning = clientIpWarning(process.env);
if (ipWarning) console.warn(ipWarning);
const photonWarning = photonTestUrlWarning(process.env);
if (photonWarning) console.warn(photonWarning);
