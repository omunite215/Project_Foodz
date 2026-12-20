# syntax=docker/dockerfile:1.7

FROM node:26-alpine AS base
ENV NEXT_TELEMETRY_DISABLED=1
# Alpine's security fixes can land before the node image is rebuilt with them (OpenSSL on 1 Dec
# 2026, BusyBox on 2 Dec), so every package in the base takes its latest fix at build time.
RUN apk add --no-cache libc6-compat && apk upgrade --no-cache
WORKDIR /app

# ---------------------------------------------------------------- dependencies
FROM base AS deps
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
RUN npm ci --no-audit --no-fund

# ---------------------------------------------------------------- build
FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# NEXT_PUBLIC_* values are compiled into the browser bundle, so they are build arguments (the
# deploy workflow passes them; local builds leave them empty and use the runtime values).
ARG NEXT_PUBLIC_SITE_URL
ARG NEXT_PUBLIC_PUSHER_KEY
ARG NEXT_PUBLIC_PUSHER_HOST
ARG NEXT_PUBLIC_PUSHER_PORT
ARG NEXT_PUBLIC_PUSHER_USE_TLS
ARG NEXT_PUBLIC_PUSHER_CLUSTER
ARG NEXT_PUBLIC_TURNSTILE_SITE_KEY
ARG NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
ARG NEXT_PUBLIC_SENTRY_DSN
# Names the partner app's service worker cache per deploy (next.config.ts); empty means 'dev'.
ARG FOODZ_BUILD_ID
# Secrets are not available at build time; they are validated when the server starts.
ENV SKIP_ENV_VALIDATION=1
# Only arguments that were given reach the build: an empty one would be compiled in as "" and
# the app would refuse to start; left out, the server reads the runtime value instead.
RUN for name in $(env | sed -n 's/^\(NEXT_PUBLIC_[A-Z_]*\)=$/\1/p'); do unset "$name"; done; \
    npx prisma generate && npx next build

# ---------------------------------------------------------------- migrations (one-shot job)
FROM base AS migrate
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/server/db/generated ./server/db/generated
COPY package.json prisma.config.ts ./
COPY prisma ./prisma
# The seed builds the menu from the original constants, with each dish's photo from the credit
# list and the dish address helpers, counts the blog posts' words with the stored-document
# reader, and asks whether this is production before it opens the kitchen around the clock
# (tests/unit/migrate-image.test.ts checks the seed reaches nothing this stage leaves out).
COPY constants ./constants
COPY lib/dish-address.ts lib/dish-photos.ts lib/site-links.ts ./lib/
COPY lib/content/document.ts ./lib/content/
COPY server/deployment.ts ./server/
COPY scripts/storage-setup.mjs ./scripts/
# Amazon RDS CA bundle: database URLs on AWS use sslmode=verify-full against it.
COPY docker/rds/global-bundle.pem /etc/ssl/rds/global-bundle.pem
USER node
# Prepare the roles when an admin URL is given (RDS), apply migrations, seed (idempotent:
# existing rows are left alone), prepare storage buckets (skipped without S3_ENDPOINT, as on AWS
# where the infrastructure creates the buckets).
CMD ["sh", "-c", "node node_modules/tsx/dist/cli.mjs prisma/bootstrap.ts && node node_modules/prisma/build/index.js migrate deploy && node node_modules/tsx/dist/cli.mjs prisma/seed.ts && node scripts/storage-setup.mjs"]

# ---------------------------------------------------------------- runtime
FROM base AS runner
ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0

# The runtime never installs packages; removing npm, yarn and corepack drops their dependencies
# (and any vulnerabilities in them) from the image.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg \
    && addgroup -S -g 1001 nodejs && adduser -S -u 1001 -G nodejs nextjs

COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/public ./public
# Amazon RDS CA bundle: database URLs on AWS use sslmode=verify-full against it.
COPY docker/rds/global-bundle.pem /etc/ssl/rds/global-bundle.pem

USER nextjs
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
