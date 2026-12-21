# Foodz

Foodz is a food delivery site for one kitchen, built as a full-stack web app. Customers browse
the menu, order, pay (Stripe test mode), follow the courier on a map and rate the food. The
kitchen and support staff run the order board, the menu, refunds, coupons, campaigns, the blog,
the inbox, reviews and the site's pages from `/admin`. Couriers use the partner app at
`/partner`: going online, taking offers, delivering with a code, and seeing their earnings.

Nothing is deployed. Everything below runs on your machine.

## Stack

- Next.js 16 (App Router, `proxy.ts`), React 19, TypeScript, Tailwind CSS 4, TanStack.
- PostgreSQL 17 with PostGIS and row-level security, reached through Prisma 7 as three roles:
  the migrator (owns the tables), the app (reads and writes under RLS) and a read-only role.
- Better Auth (email and password, two-factor for staff), Cloudflare Turnstile.
- Inngest for background jobs, Redis (Valkey) for rate limits, Soketi (Pusher protocol) for live
  updates, S3-compatible storage (RustFS locally), SMTP (Mailpit locally).
- Stripe in test mode, MapLibre with OpenFreeMap tiles, Photon for address search.
- Vitest, Playwright with axe, oxlint and oxfmt, Semgrep, gitleaks, lefthook.
- AWS CDK for the deployment that isn't live yet.

## Run it locally

You need Node 26 and Docker.

```
npm install
node scripts/setup-env.mjs                 # writes .env with random local secrets
docker compose --profile app up --build    # databases, storage, mail, jobs, realtime and the app
npm run seed:demo                          # the demo: accounts, orders, story, all dated from now
```

Open http://localhost:3456. `docker compose up -d` alone starts only the services; then run
`npm run storage:setup`, `npm run db:deploy`, `npm run seed:demo` and `npm run dev`.

| Service           | Address                                     |
| ----------------- | ------------------------------------------- |
| App               | http://localhost:3456                       |
| Mailpit (emails)  | http://localhost:8025                       |
| Inngest dev UI    | http://localhost:8288                       |
| Soketi            | localhost:6001                              |
| RustFS (storage)  | http://localhost:9001 (API on 9000)         |
| Postgres / Valkey | localhost:5433 / 6380 (only from this host) |

Stripe keys are optional. Without them checkout offers cash on delivery; with test keys in `.env`,
`docker compose --profile payments up -d` forwards webhooks to the app.

The kitchen is open around the clock locally (`SEED_ALWAYS_OPEN=1` in `.env`). To use real hours,
sign in as the admin and change them in `/admin/settings`.

`npm run seed:demo` runs the base seed and every feature seed, then writes the story: unread
notices, contact messages in each state, shared reviews waiting and published, and recent audit
entries. Run it again any time; it puts the same picture back with today's dates.
`npm run demo:reset` puts the demo accounts back first (their orders, ratings, cases, store
credit, notices, notification settings, demo contact messages, favorites and profile), then
does the same. A nightly job resets the demo orders, ratings and cases on its own.

## Demo accounts

The three demo accounts share `DEMO_PASSWORD` from `.env`. "Try the demo" on `/sign-in` signs in
as any of them in one click (`DEMO_SIGN_IN=1`, local only).

| Who           | Email                         | Side       | What it can't do                                                            |
| ------------- | ----------------------------- | ---------- | --------------------------------------------------------------------------- |
| Dana Customer | `demo.customer@foodz.example` | storefront | Place orders or write comments; its orders and ratings are seeded           |
| Riley Courier | `demo.partner@foodz.example`  | partner    | Take real orders; its deliveries and earnings are practice data             |
| Demo Admin    | `demo.admin@foodz.example`    | admin      | Anything that writes: every screen is read-only, and real people are hidden |

Jamie (`demo.courier@foodz.example`) is the courier bot that drives "Run a demo delivery" on
`/admin/map`; nobody signs in as Jamie.

Local and CI databases also get sample accounts (`SEED_SAMPLE_ACCOUNTS=1`): Priya
(`second.customer@`), an unconfirmed and a suspended customer, and staff for each role (Morgan
and Noor in support, Alex in the kitchen, Taylor the editor). They are ordinary, writable
accounts with a random password printed by each seed run; the staff two-factor secrets are
printed with it. The seed refuses to add them anywhere else. The real admin is
`SEED_ADMIN_EMAIL` with `SEED_ADMIN_PASSWORD`; its two-factor secret is printed once, the first
time the seed runs. On a fresh deployment the inbox and reviews are empty on purpose; locally
`npm run seed:demo` fills them.

## Tests

- `npm run verify`: format, lint, types, architecture rules, Semgrep, secrets, unit and
  integration tests, the CDK synth, the production build and the core browser tests. Run
  single steps with `node scripts/verify.mjs <step>`.
- `npm run test:unit` and `npm run test:integration` (the integration tests need the compose
  services and run against the database in `.env`).
- `npm run e2e` runs the core Playwright projects. The feature suites (admin, support, users,
  promotions, menu, notifications, partner, hardening, blog, contact, content) run nightly in
  `.github/workflows/e2e-features.yml`, one group per job on a fresh database. Locally, after
  the base seed with `SEED_SAMPLE_ACCOUNTS=1` (its output saved to the file named in
  `E2E_SEED_OUTPUT`), `seed:board`, `seed:partners` and `seed:earnings`, run
  `node scripts/e2e-features.mjs [group ...]`. `node scripts/e2e-projects.mjs groups` lists the
  groups.

## How it fits together

```mermaid
flowchart LR
  browser[Browser] --> proxy["proxy.ts: nonce CSP, headers, redirects"]
  proxy --> pages[Pages and Server Actions]
  pages --> guard["safeAction / safeRoute: session, rate limit, input"]
  guard --> services["Services: authorize, then runAs"]
  services --> pg[("Postgres + RLS")]
  services --> redis[("Redis: rate limits")]
  services --> s3[(S3 storage)]
  services --> inngest[Inngest jobs]
  inngest --> smtp[SMTP]
  inngest --> pg
  services --> soketi[Soketi]
  soketi --> browser
  services --> stripe[Stripe]
  browser --> maps["OpenFreeMap tiles, Photon search"]
```

Decisions, one line each:

- Row-level security under every query, so a missed check in code still can't read another
  person's rows; `runAs` sets the role and user for the transaction.
- Three database roles: migrations own the tables, the app can't change the schema, and the
  read-only role sees only what reports need.
- Writes that must stay consistent (refunds, sharing, the inbox) go through definer functions
  that check versions and holders in the same statement.
- Demo accounts write to a separate pool, so a shared login never touches real data and a reset
  only deletes demo rows.
- Background work goes through Inngest with stable event ids, so a retried request doesn't send
  twice; sweeps pick up what a lost event left behind.
- Every limit is in one table (below), and the guards against guessing refuse while Redis is
  down.

## Data kept

| Data                                      | Kept for                           |
| ----------------------------------------- | ---------------------------------- |
| Courier positions and routes              | 30 days                            |
| Refund and report photos                  | 180 days after the case closes     |
| Notices and the email log                 | 90 days                            |
| Audit log                                 | 13 months; network details 90 days |
| Menu photos removed from a dish           | 30 days; unused uploads a day      |
| Blog covers and site pictures nobody uses | a day                              |
| Rejected courier applicants' files        | until their reapply date           |

## Rate limits

Every limit in `server/security/rate-limit.ts`: the requests it allows in its window, what it does
while Redis is down (most allow, so an outage doesn't take the site down; the guards against
guessing refuse), and what it counts per. `tests/unit/rate-limit-inventory.test.ts` fails when
this table and the code differ; run it with `UPDATE_RATE_LIMITS=1` to rewrite the table.

<!-- rate-limits:start -->

| Limit                         | Allowed                 | Window | Redis down | Counted per       |
| ----------------------------- | ----------------------- | ------ | ---------- | ----------------- |
| `auth.sign-in.email`          | 5, then blocked 5 min   | 1 min  | refuses    | email             |
| `auth.sign-in.ip`             | 20, then blocked 5 min  | 1 min  | refuses    | network           |
| `auth.sign-up`                | 3                       | 10 min | allows     | network           |
| `auth.sign-up.any`            | 10                      | 10 min | allows     | network           |
| `auth.password-reset.email`   | 3                       | 15 min | refuses    | email             |
| `auth.password-reset.ip`      | 10                      | 15 min | refuses    | network           |
| `auth.reset-password`         | 5                       | 15 min | refuses    | network           |
| `auth.verify-email.cooldown`  | 1                       | 1 min  | allows     | account           |
| `auth.verify-email`           | 5                       | 1 h    | allows     | account           |
| `auth.change-email`           | 5                       | 1 h    | allows     | account           |
| `auth.change-password`        | 5                       | 15 min | refuses    | account           |
| `auth.two-factor`             | 10                      | 5 min  | refuses    | network           |
| `auth.default`                | 60                      | 1 min  | allows     | caller or network |
| `auth.demo-sign-in`           | 10                      | 1 min  | allows     | network           |
| `email.account-exists`        | 1                       | 1 h    | allows     | email             |
| `coupon.miss.user`            | 10, then blocked 10 min | 15 min | refuses    | account           |
| `coupon.miss.ip`              | 30, then blocked 10 min | 15 min | refuses    | network           |
| `cart.quote`                  | 120                     | 1 min  | allows     | network           |
| `favorites.write`             | 60                      | 1 min  | allows     | caller            |
| `favorites.read`              | 120                     | 1 min  | allows     | caller            |
| `order.place.user`            | 10                      | 1 h    | allows     | caller            |
| `order.place.ip`              | 30                      | 1 h    | allows     | network           |
| `payment.decline.user`        | 4, then blocked 1 h     | 1 h    | allows     | account           |
| `payment.decline.ip`          | 19, then blocked 1 h    | 1 h    | allows     | network           |
| `order.status`                | 120                     | 1 min  | allows     | caller            |
| `order.read`                  | 120                     | 1 min  | allows     | caller            |
| `order.cancel`                | 10                      | 1 h    | allows     | caller            |
| `order.pay`                   | 20                      | 10 min | allows     | caller            |
| `cards.read`                  | 60                      | 1 min  | allows     | caller            |
| `cards.write`                 | 20                      | 10 min | allows     | caller            |
| `webhook.stripe`              | 600                     | 1 min  | allows     | network           |
| `menu.check`                  | 60                      | 1 min  | allows     | network           |
| `board.read`                  | 120                     | 1 min  | allows     | caller            |
| `order.find`                  | 60                      | 1 min  | allows     | caller            |
| `order.move`                  | 120                     | 1 min  | allows     | caller            |
| `order.undo`                  | 60                      | 1 min  | allows     | caller            |
| `order.move-back`             | 30                      | 1 h    | allows     | caller            |
| `order.refuse`                | 20                      | 1 h    | allows     | caller            |
| `order.staff-cancel`          | 30                      | 1 h    | allows     | caller            |
| `order.handover`              | 30                      | 1 h    | allows     | caller            |
| `order.reorder`               | 30                      | 1 min  | allows     | caller            |
| `menu.availability`           | 60                      | 1 h    | allows     | caller            |
| `staff.step-up`               | 10                      | 10 min | refuses    | account           |
| `contact.page`                | 30                      | 10 min | allows     | network           |
| `contact.submit`              | 3                       | 10 min | allows     | network           |
| `contact.submit-day`          | 20                      | 24 h   | allows     | network           |
| `contact.submit-address`      | 5                       | 24 h   | allows     | email             |
| `contact.submit-site`         | 300                     | 1 h    | allows     | site              |
| `contact.read`                | 300                     | 1 h    | allows     | caller            |
| `contact.write`               | 300                     | 1 h    | allows     | caller            |
| `contact.reply`               | 120                     | 1 h    | allows     | caller            |
| `review.read`                 | 300                     | 1 h    | allows     | caller            |
| `review.moderate`             | 300                     | 1 h    | allows     | caller            |
| `review.report`               | 10                      | 24 h   | allows     | reserved          |
| `support.create`              | 5                       | 1 h    | allows     | reserved          |
| `delivery.otp`                | 5                       | 15 min | refuses    | account           |
| `partner.location`            | 1                       | 2 s    | allows     | caller            |
| `partner.apply`               | 5                       | 1 h    | allows     | caller            |
| `partner.application-edit`    | 20                      | 1 h    | allows     | caller            |
| `partner.withdraw`            | 5                       | 1 h    | allows     | caller            |
| `partner.availability`        | 30                      | 10 min | allows     | caller            |
| `partner.me`                  | 60                      | 1 min  | allows     | caller            |
| `partner.review-read`         | 120                     | 1 min  | allows     | caller            |
| `partner.document-link`       | 60                      | 1 min  | allows     | caller            |
| `partner.decide`              | 120                     | 1 h    | allows     | caller            |
| `partner.suspend`             | 20                      | 1 h    | allows     | caller            |
| `partner.reinstate`           | 20                      | 1 h    | allows     | caller            |
| `user.read`                   | 120                     | 1 min  | allows     | caller            |
| `user.search`                 | 300                     | 1 h    | allows     | caller            |
| `user.ban`                    | 60                      | 1 h    | allows     | caller            |
| `user.undo`                   | 30                      | 1 h    | allows     | caller            |
| `user.unban`                  | 30                      | 1 h    | allows     | caller            |
| `user.ban-change`             | 30                      | 1 h    | allows     | caller            |
| `user.sign-out-all`           | 30                      | 1 h    | allows     | caller            |
| `user.role-change`            | 10                      | 1 h    | allows     | caller            |
| `auth.ban-screen`             | 10                      | 1 min  | allows     | network           |
| `account.two-factor-password` | 5, then blocked 5 min   | 5 min  | allows     | account           |
| `account.two-factor-code`     | 5, then blocked 15 min  | 15 min | allows     | account           |
| `partner.offer-answer`        | 30                      | 1 min  | allows     | caller            |
| `partner.offer-current`       | 30                      | 1 min  | allows     | caller            |
| `partner.give-back`           | 10                      | 1 h    | allows     | caller            |
| `partner.practice-offer`      | 10                      | 1 h    | allows     | session           |
| `delivery.read`               | 120                     | 1 min  | allows     | caller            |
| `delivery.staff-offer`        | 60                      | 1 h    | allows     | caller            |
| `delivery.take-off`           | 30                      | 1 h    | allows     | caller            |
| `delivery.restart`            | 30                      | 1 h    | allows     | caller            |
| `delivery.courier-photo`      | 60                      | 1 min  | allows     | caller            |
| `partner.delivery-step`       | 30                      | 1 min  | allows     | caller            |
| `partner.problem`             | 10                      | 1 h    | allows     | account           |
| `partner.problem-route`       | 120                     | 1 h    | allows     | caller            |
| `partner.problem-urgent`      | 30                      | 1 h    | allows     | account           |
| `tracking.map`                | 120                     | 1 min  | allows     | caller            |
| `tracking.confirm`            | 60                      | 1 h    | allows     | caller            |
| `tracking.demo-run`           | 6                       | 1 h    | allows     | caller            |
| `rating.submit`               | 30                      | 1 h    | allows     | caller            |
| `rating.moderate`             | 120                     | 1 h    | allows     | caller            |
| `earnings.cash-record`        | 60                      | 1 h    | allows     | caller            |
| `earnings.adjust`             | 30                      | 1 h    | allows     | caller            |
| `earnings.payout`             | 30                      | 1 h    | allows     | caller            |
| `report.export`               | 20                      | 1 h    | allows     | caller            |
| `earnings.read`               | 60                      | 1 min  | allows     | caller            |
| `earnings.goal`               | 20                      | 10 min | allows     | caller            |
| `earnings.staff-read`         | 120                     | 1 min  | allows     | caller            |
| `help.request`                | 10                      | 24 h   | allows     | account           |
| `help.message`                | 20                      | 1 h    | allows     | account           |
| `help.read`                   | 120                     | 1 min  | allows     | caller            |
| `report.courier`              | 5                       | 24 h   | allows     | caller            |
| `partner.report`              | 10                      | 24 h   | allows     | account           |
| `partner.report-route`        | 120                     | 24 h   | allows     | caller            |
| `partner.report-urgent`       | 30                      | 24 h   | allows     | account           |
| `partner.report-read`         | 60                      | 1 min  | allows     | caller            |
| `upload.support-photo`        | 30                      | 1 h    | allows     | account           |
| `support.decide`              | 120                     | 1 h    | allows     | caller            |
| `support.read`                | 120                     | 1 min  | allows     | caller            |
| `support.route`               | 30                      | 10 min | allows     | reserved          |
| `support.photo-link`          | 120                     | 10 min | allows     | caller            |
| `realtime.auth`               | 240                     | 1 min  | allows     | caller            |
| `upload.request`              | 30                      | 10 min | allows     | caller            |
| `upload.status`               | 240                     | 1 min  | allows     | caller            |
| `geo.search`                  | 30                      | 1 min  | allows     | caller            |
| `geo.check`                   | 60                      | 1 min  | allows     | caller            |
| `geo.guest-search`            | 30                      | 1 min  | allows     | network           |
| `geo.guest-check`             | 30                      | 1 min  | allows     | network           |
| `geo.photon`                  | 60                      | 1 min  | allows     | site              |
| `address.write`               | 30                      | 10 min | allows     | caller            |
| `account.update`              | 20                      | 10 min | allows     | caller            |
| `account.devices`             | 30                      | 10 min | allows     | caller            |
| `account.export`              | 5                       | 1 h    | allows     | caller            |
| `account.delete`              | 5                       | 15 min | refuses    | caller            |
| `campaign.read`               | 120                     | 1 min  | allows     | caller            |
| `campaign.notes`              | 240                     | 1 min  | allows     | caller            |
| `campaign.write`              | 120                     | 1 h    | allows     | caller            |
| `coupon.read`                 | 120                     | 1 min  | allows     | caller            |
| `coupon.preview`              | 240                     | 1 min  | allows     | caller            |
| `coupon.uses`                 | 300                     | 1 h    | allows     | caller            |
| `coupon.create`               | 20                      | 1 h    | allows     | caller            |
| `coupon.update`               | 60                      | 1 h    | allows     | caller            |
| `coupon.switch`               | 60                      | 1 h    | allows     | caller            |
| `coupon.suggest`              | 30                      | 10 min | allows     | caller            |
| `analytics.read`              | 120                     | 1 min  | allows     | caller            |
| `notifications.read`          | 120                     | 1 min  | allows     | caller            |
| `notifications.mark`          | 120                     | 1 min  | allows     | caller            |
| `notifications.settings`      | 60                      | 1 h    | refuses    | caller            |
| `attention.read`              | 120                     | 1 min  | allows     | caller            |
| `unsubscribe.bad`             | 20                      | 10 min | refuses    | network           |
| `unsubscribe.ceiling`         | 300                     | 1 min  | allows     | network           |
| `unsubscribe.user`            | 10                      | 1 min  | allows     | account           |
| `unsubscribe.page`            | 30                      | 1 min  | allows     | account           |
| `audit.read`                  | 120                     | 1 min  | allows     | caller            |
| `audit.search`                | 60                      | 1 min  | allows     | caller            |
| `audit.export`                | 5                       | 1 h    | refuses    | reserved          |
| `settings.read`               | 120                     | 1 min  | allows     | caller            |
| `settings.preview`            | 60                      | 1 min  | allows     | caller            |
| `settings.write`              | 30                      | 1 h    | refuses    | caller            |
| `orders.pause`                | 20                      | 1 h    | allows     | caller            |
| `menu.read`                   | 120                     | 1 min  | allows     | caller            |
| `menu.field-check`            | 240                     | 1 min  | allows     | caller            |
| `menu.impact`                 | 120                     | 1 min  | allows     | caller            |
| `menu.save`                   | 120                     | 1 h    | allows     | caller            |
| `menu.price`                  | 60                      | 1 h    | allows     | caller            |
| `menu.state`                  | 60                      | 1 h    | allows     | caller            |
| `menu.delete`                 | 20                      | 1 h    | allows     | caller            |
| `menu.order`                  | 60                      | 1 h    | allows     | caller            |
| `menu.undo`                   | 120                     | 1 h    | allows     | caller            |
| `blog.read`                   | 120                     | 1 min  | allows     | caller            |
| `blog.autosave`               | 1800                    | 1 h    | allows     | caller            |
| `blog.autosave-post`          | 3                       | 6 s    | allows     | account and item  |
| `blog.create`                 | 30                      | 1 h    | allows     | account           |
| `blog.publish`                | 60                      | 1 h    | allows     | caller            |
| `blog.write`                  | 120                     | 1 h    | allows     | caller            |
| `blog.unpublish`              | 30                      | 1 h    | allows     | account           |
| `blog.delete`                 | 30                      | 1 h    | allows     | caller            |
| `blog.tag`                    | 60                      | 1 h    | allows     | caller            |
| `content.read`                | 240                     | 1 min  | allows     | caller            |
| `content.autosave`            | 1800                    | 1 h    | allows     | caller            |
| `content.autosave-item`       | 1                       | 2 s    | allows     | account and item  |
| `content.publish`             | 60                      | 1 h    | allows     | caller            |
| `content.publish-legal`       | 10                      | 1 h    | refuses    | account           |
| `content.write`               | 120                     | 1 h    | allows     | caller            |
| `search`                      | 60                      | 1 min  | allows     | network           |
| `csp.report`                  | 30                      | 1 min  | allows     | network           |
| `action.default`              | 60                      | 1 min  | allows     | caller or network |

- **caller**: The signed-in account. A shared demo account counts per visitor network (IPv4 address or IPv6 /64), so one visitor can't use up the others, and signing in again brings no fresh count.
- **account**: The account itself, demo or not: guards against guessing and per-account caps.
- **network**: The client's IPv4 address, or its IPv6 /64.
- **email**: A hash of the email address.
- **session**: The browser session.
- **site**: One counter for the whole site.
- **caller or network**: The caller when signed in, otherwise the network.
- **account and item**: The account, counted apart for each post or page it edits.
- **reserved**: Kept for a page that is not in this build yet.

<!-- rate-limits:end -->

## Deploying to AWS

Nothing here is deployed and no AWS account is needed to work on the project. The repository is
ready for one: `infra/` is an AWS CDK app (TypeScript, its own `package.json` and lockfile), and
CI proves it builds with `cdk synth` and cdk-nag (AwsSolutions) with no credentials.

What it creates: a VPC (no NAT gateway), an ECS Fargate web service behind an ALB and CloudFront,
RDS PostgreSQL 17 with PostGIS, ElastiCache Valkey (TLS and AUTH), two S3 buckets (public media is
served through CloudFront at `/media`; the private bucket is reached by signed links), Secrets
Manager, CloudWatch Logs, an ECR repository, and a one-off ECS task for migrations. Soketi
(realtime) and Inngest (jobs) run on Fargate by default, or use Pusher Channels and Inngest Cloud
with `realtime=pusher` and `jobs=inngest-cloud`. The app reaches S3 through the task role, so no
storage keys exist on AWS.

### Prerequisites

- An AWS account, the AWS CLI, Node 26 and Docker.
- A Cloudflare Turnstile site (public key and secret).
- SES: a verified sending identity, out of the sandbox, and SMTP credentials for it.
- Optional: a domain and an ACM certificate for it in `us-east-1` (needed for TLS 1.2 minimum and
  a stable address; without them the site uses the `*.cloudfront.net` name).

### Bootstrap (once per account and region)

```
cd infra && npm ci
npx cdk bootstrap aws://<account>/<region>
```

### Secrets to create

The stack generates the random ones (auth secret, database role passwords, cache token, the
CloudFront-to-ALB header). Create these yourself before the first deploy:

| Secret name      | JSON keys                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `foodz/app`      | `SMTP_URL`, `FIELD_ENCRYPTION_KEY`, `ID_NUMBER_HASH_KEY`, `UNSUBSCRIBE_TOKEN_KEY`, `EMAIL_ADDRESS_HASH_KEY` (four different 32-byte keys, base64: `openssl rand -base64 32`; to rotate the unsubscribe key, keep the old one as `UNSUBSCRIBE_TOKEN_KEY_PREVIOUS` for 12 months and deploy with `-c unsubscribeKeyRotation=true`), `TURNSTILE_SECRET_KEY`, `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`, `DEMO_PASSWORD` |
| `foodz/stripe`   | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (only with `stripe=true`)                                                                                                                                                                                                                                                                                                                                               |
| `foodz/realtime` | `PUSHER_SECRET` (only with `realtime=pusher`)                                                                                                                                                                                                                                                                                                                                                                        |
| `foodz/inngest`  | `INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY` (only with `jobs=inngest-cloud`)                                                                                                                                                                                                                                                                                                                                          |

`SMTP_URL` looks like `smtps://<user>:<password>@email-smtp.<region>.amazonaws.com:465`, with the
user and password URL-encoded. Create them with `aws secretsmanager create-secret --name foodz/app
--secret-string file://...`, and never commit the file.

### First deploy

The settings are CDK context values (`-c name=value`); `infra/lib/config.ts` lists them.
`turnstileSiteKey` and `pusherKey` are always required.

```
cd infra
export CDK_DEFAULT_ACCOUNT=<account> CDK_DEFAULT_REGION=<region>
AWS_REGION=<region> IMAGE_TAG=$(git rev-parse HEAD) TURNSTILE_SITE_KEY=... PUSHER_KEY=... \
  FIRST_DEPLOY=true bash deploy.sh
```

`FIRST_DEPLOY=true` creates the infrastructure with no web tasks, pushes the images, runs the
migration task, then starts the web tasks. Later deploys leave it out.

To deploy from GitHub instead: create an IAM role that trusts this repository through GitHub OIDC,
set the repository variables `AWS_DEPLOY_ROLE_ARN`, `AWS_REGION`, `TURNSTILE_SITE_KEY` and
`PUSHER_KEY` (and optionally `DOMAIN_NAME`, `CERTIFICATE_ARN`, `REALTIME`, `JOBS`, `PUSHER_APP_ID`,
`PUSHER_CLUSTER`, `EMAIL_FROM`, `STRIPE`, `STRIPE_PUBLISHABLE_KEY`, `SITE_URL`), then run the
"Deploy to AWS" workflow by hand. It never runs on a push, and does nothing while
`AWS_DEPLOY_ROLE_ARN` is unset. Point your DNS name at the `DistributionDomain` stack output.

`NEXT_PUBLIC_*` values are compiled into the browser bundle, so the image is built with the final
site address; the script reads it from the stack when no domain is set.

### Before the first real deploy

- SES: the sending identity verified, with SPF, DKIM and DMARC records on the domain.
- Postgres: `\ddp` shows no default privilege that grants `foodz_readonly` new tables.
- RDS `max_connections` covers `DATABASE_POOL_MAX` times the web tasks, plus the jobs and the
  migration task.
- CloudFront and ALB access logs are off to save cost; turn them on if you need them.

### Settings

`.env.example` documents every setting, `node scripts/setup-env.mjs` fills it for local use, and
`infra/lib/config.ts` lists the CDK context values. `infra/test/stack.test.ts` checks the
stack passes what the app needs. The ones worth knowing:

| Setting                                                   | What it does                                                                                            |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_SITE_URL`                                    | The site's address, compiled into the browser bundle.                                                   |
| `DATABASE_URL`, `DATABASE_MIGRATOR_URL`                   | The app role (under RLS) and the migrator role (owns the tables).                                       |
| `FIELD_ENCRYPTION_KEY`, `ID_NUMBER_HASH_KEY`              | Encrypt courier ID numbers, and spot the same number on two applications without storing it comparably. |
| `CONTACT_HASH_KEY`                                        | Hashes a contact-form sender's network for the daily limit; derived from the field key when empty.      |
| `CONTACT_SEND_DELAY_SECONDS`                              | How long a staff reply waits, with Undo, before it is emailed (3 to 60, default 10).                    |
| `UNSUBSCRIBE_TOKEN_KEY`, `UNSUBSCRIBE_TOKEN_KEY_PREVIOUS` | Sign the unsubscribe links; after a rotation the previous key keeps old links working.                  |
| `EMAIL_ADDRESS_HASH_KEY`                                  | Keys the bounced-address list, so it never stores an address.                                           |
| `S3_PUBLIC_BUCKET`, `S3_PRIVATE_BUCKET`, `S3_PUBLIC_URL`  | Storage: public images, private files behind signed links, and the public address of the first.         |
| `DEMO_PASSWORD`, `DEMO_SIGN_IN`                           | The demo accounts' password, and "Try the demo" on `/sign-in` (refused on a production deployment).     |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`                 | The real admin account the seed creates.                                                                |
| `SEED_SAMPLE_ACCOUNTS`, `SEED_ALWAYS_OPEN`                | Sample accounts and an always-open kitchen, for local and CI databases only (the seed refuses others).  |

### Migrations

Each deploy builds a `<tag>-migrate` image and runs the `foodz-migrate` task (`prisma/bootstrap.ts`
creates the extensions and the three database roles as the RDS admin, then `prisma migrate deploy`,
then the seed). Web tasks roll over before it runs, so write migrations that the running version
can live with (expand, then contract). A failed migration fails the deploy; logs are in
`/foodz/migrate`.

### Rough monthly cost (us-east-1, on-demand, idle traffic)

| Item                                                                       | USD/month        |
| -------------------------------------------------------------------------- | ---------------- |
| Fargate: web (0.5 vCPU, 1 GB), Soketi and Inngest (0.25 vCPU, 0.5 GB each) | 35               |
| Application Load Balancer                                                  | 18               |
| RDS PostgreSQL t4g.micro, single AZ, 20 GB gp3, backups                    | 16               |
| ElastiCache Valkey cache.t4g.micro                                         | 12               |
| Public IPv4 addresses (4 tasks, 2 for the ALB)                             | 20               |
| Secrets Manager (about 20 secrets)                                         | 8                |
| CloudFront, S3, CloudWatch Logs, Cloud Map, ECR                            | 5 to 10          |
| Total                                                                      | about 115 to 120 |

Using Pusher Channels and Inngest Cloud removes two Fargate tasks and their addresses (about 25
less, plus their plans). There is no NAT gateway, WAF or VPC endpoint, which would add 32, 6 and
7 or more per month each. Estimates only; check the AWS pricing calculator.

### Database certificates and untested parts

Database connections verify the server certificate: both images carry the Amazon RDS global CA
bundle (`docker/rds/global-bundle.pem`, downloaded from `truststore.pki.rds.amazonaws.com`, sha256
`90a6f1a7978a1b1b096dca6c57511ca48d3b8cf052f8e704baf358f34ea2f21b`), and the URLs use
`sslmode=verify-full&sslrootcert=/etc/ssl/rds/global-bundle.pem` (Prisma's migration engine takes
`sslcert` and `sslaccept=strict`). AWS rotates the bundle occasionally: download it again, check the
new checksum against the source, and commit it.

Nothing has been deployed, so the Inngest start flags and the CloudFront-to-ALB secret header are
untested against a real account.

## Known limits

- Nothing is deployed, and there is no public demo.
- Payments are Stripe test mode only; there are no real payouts to couriers.
- One kitchen, one city, English only.

## Credits and license

Photos, illustrations and fonts are credited in [ATTRIBUTIONS.md](ATTRIBUTIONS.md) and keep
their own licenses. The code is under the MIT license ([LICENSE](LICENSE)). To report a security
problem, see [SECURITY.md](SECURITY.md).
