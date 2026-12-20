# Massive Update coming to this project

# Stay tuned

Will transform this project into a Full Stack Web App

- Contact Page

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

- An AWS account, the AWS CLI, Node 24 and Docker.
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

### Known limits

Database connections verify the server certificate: both images carry the Amazon RDS global CA
bundle (`docker/rds/global-bundle.pem`, downloaded from `truststore.pki.rds.amazonaws.com`, sha256
`90a6f1a7978a1b1b096dca6c57511ca48d3b8cf052f8e704baf358f34ea2f21b`), and the URLs use
`sslmode=verify-full&sslrootcert=/etc/ssl/rds/global-bundle.pem` (Prisma's migration engine takes
`sslcert` and `sslaccept=strict`). AWS rotates the bundle occasionally: download it again, check the
new checksum against the source, and commit it.

Nothing has been deployed, so the Inngest start
flags and the CloudFront-to-ALB secret header are untested against a real account.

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

- **caller**: The signed-in account. A shared demo account counts per visitor (network and session), so one visitor can't use up the others.
- **account**: The account itself, demo or not: guards against guessing and per-account caps.
- **network**: The client's IPv4 address, or its IPv6 /64.
- **email**: A hash of the email address.
- **session**: The browser session.
- **site**: One counter for the whole site.
- **caller or network**: The caller when signed in, otherwise the network.
- **account and item**: The account, counted apart for each post or page it edits.
- **reserved**: Kept for a page that is not in this build yet.

<!-- rate-limits:end -->
