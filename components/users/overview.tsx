import {
  ArrowUpRight,
  Bike,
  CreditCard,
  Flag,
  IdCard,
  Info,
  type LucideIcon,
  Phone,
  RectangleHorizontal,
  ShieldOff,
} from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { UserAccountView, UserFlag } from '@/server/modules/users/schema';
import { formatPrice, plural } from '@/lib/format';
import {
  accountHref,
  caseHref,
  orderHref,
  partnerHref,
  partnerReportsHref,
} from '@/lib/admin/users-url';
import { cn } from '@/lib/utils';

/*
 * The account page's Overview (F11 design 2.5 to 2.8): everything a ban decision needs on one
 * screen. Lists a demo admin can't read say so; counts stay. Flags are sentences that never
 * block anything (A98.4).
 */

const HIDDEN = 'Hidden for demo staff';
const LINK =
  'inline-flex min-h-11 items-center font-medium text-neutral-1 underline-offset-4 hover:underline [overflow-wrap:anywhere]';

export function Card({ title, id, children }: { title: string; id: string; children: ReactNode }) {
  return (
    <section
      aria-labelledby={id}
      className="rounded-2xl border border-neutral-6 bg-white p-5 md:p-6"
    >
      <h2 id={id} className="text-body-3 font-semibold text-neutral-1">
        {title}
      </h2>
      <div className="mt-4 space-y-4">{children}</div>
    </section>
  );
}

function Tiles({ tiles }: { tiles: { label: string; value: string }[] }) {
  return (
    <dl className="grid grid-cols-2 gap-3 md:grid-cols-3">
      {tiles.map((tile) => (
        <div key={tile.label} className="rounded-xl border border-neutral-6 bg-neutral-8 p-4">
          <dt className="text-body-5 text-neutral-3">{tile.label}</dt>
          <dd className="mt-1 text-body-2 font-semibold text-neutral-1 tabular-nums">
            {tile.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

const muted = (text: string) => <p className="text-body-5 text-neutral-3">{text}</p>;

function OrdersSection({ view, at }: { view: UserAccountView; at: string }) {
  const orders = view.overview.orders;
  if (!orders) return null;
  const masked = view.masked;
  return (
    <Card title="Orders" id={`orders-${at}`}>
      <Tiles
        tiles={[
          { label: 'Delivered', value: String(orders.delivered) },
          {
            label: 'Paid, 90 days',
            value: orders.paid90dCents === null ? '—' : formatPrice(orders.paid90dCents),
          },
          { label: 'Open now', value: masked ? '—' : String(orders.open.length) },
        ]}
      />
      <div>
        <h3 className="text-body-4 font-semibold text-neutral-1">Open now</h3>
        <div className="mt-2">
          {masked ? (
            muted(HIDDEN)
          ) : orders.open.length === 0 ? (
            muted('No orders in progress.')
          ) : (
            <ul className="space-y-2">
              {orders.open.map((order) => (
                <li
                  key={order.orderId}
                  className="flex flex-wrap items-baseline justify-between gap-2 rounded-xl border border-neutral-6 p-3"
                >
                  <Link href={orderHref(order.orderId)} className={cn(LINK, 'text-body-4')}>
                    Order {order.number}
                  </Link>
                  <span className="text-body-5 text-neutral-3 tabular-nums">{order.words}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <div>
        <h3 className="text-body-4 font-semibold text-neutral-1">Last 10 orders</h3>
        <div className="mt-2">
          {masked ? (
            muted(HIDDEN)
          ) : orders.last10.length === 0 ? (
            muted('No orders yet.')
          ) : (
            <ul className="divide-y divide-neutral-6 text-body-5">
              {orders.last10.map((order) => (
                <li key={order.orderId}>
                  <Link
                    href={orderHref(order.orderId)}
                    className={cn(LINK, 'font-normal tabular-nums')}
                  >
                    {order.words}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Card>
  );
}

function SupportSection({ view, at }: { view: UserAccountView; at: string }) {
  const support = view.overview.support;
  if (!support) return null;
  return (
    <Card title="Support" id={`support-${at}`}>
      <Tiles
        tiles={[
          { label: 'Requests, 30 days', value: String(support.requests30d) },
          { label: 'Requests, 90 days', value: String(support.requests90d) },
          {
            label: 'Store credit',
            value: support.creditCents === null ? '—' : formatPrice(support.creditCents),
          },
        ]}
      />
      {support.creditUnusable && support.creditCents ? (
        <p className="text-body-5 text-neutral-1">It can&apos;t be used during the ban.</p>
      ) : null}
      <div>
        <h3 className="text-body-4 font-semibold text-neutral-1">Requests and reports</h3>
        <div className="mt-2">
          {view.masked ? (
            muted(HIDDEN)
          ) : support.cases.length === 0 ? (
            muted('No requests or reports.')
          ) : (
            <ul className="flex flex-wrap gap-x-4 text-body-4">
              {support.cases.map((item) => (
                <li key={item.caseId}>
                  <Link href={caseHref(item.caseId)} className={LINK}>
                    {item.words}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Card>
  );
}

function RatingsSection({ view, at }: { view: UserAccountView; at: string }) {
  const ratings = view.overview.ratings;
  if (!ratings) return null;
  const given =
    ratings.given === 0
      ? '0'
      : `${ratings.given}${ratings.averageGiven !== null ? ` · average ${ratings.averageGiven.toFixed(1)}` : ''}`;
  return (
    <Card title="Ratings and favorites" id={`ratings-${at}`}>
      <dl className="grid grid-cols-2 gap-4 text-body-4">
        <div>
          <dt className="text-body-5 text-neutral-3">Ratings given</dt>
          <dd className="mt-1 font-medium text-neutral-1 tabular-nums">{given}</dd>
          {ratings.setAside && ratings.given > 0 ? (
            <dd className="mt-1 text-body-5 text-neutral-1">Not counted during the ban.</dd>
          ) : null}
        </div>
        <div>
          <dt className="text-body-5 text-neutral-3">Favorites</dt>
          <dd className="mt-1 font-medium text-neutral-1 tabular-nums">{ratings.favorites}</dd>
        </div>
      </dl>
    </Card>
  );
}

function DeliveriesSection({ view, at }: { view: UserAccountView; at: string }) {
  const d = view.overview.deliveries;
  if (!d) return null;
  const applicant = view.kind === 'applicant';
  const online = d.onlineWords.startsWith('Online');
  return (
    <Card title="Deliveries" id={`deliveries-${at}`}>
      <div className="flex flex-wrap items-center gap-3">
        <span className="inline-flex h-7 items-center gap-1.5 rounded-md bg-neutral-7 px-2.5 text-body-5 font-medium text-neutral-1">
          <Bike className="size-3.5 text-neutral-3" aria-hidden />
          {d.statusWords}
        </span>
        <Link href={partnerHref(d.partnerId)} className={cn(LINK, 'gap-1 text-body-4')}>
          {applicant ? 'Open application' : 'Open partner page'}
          <ArrowUpRight className="size-4" aria-hidden />
        </Link>
      </div>
      {applicant ? null : (
        <>
          <p className="flex items-start gap-2 text-body-4 text-neutral-1">
            <span
              aria-hidden
              className={cn(
                'mt-[7px] size-2 shrink-0 rounded-full',
                online ? 'bg-brand-strong' : 'bg-neutral-4',
              )}
            />
            {d.onlineWords}
          </p>
          {d.doingWords ? (
            <p className="flex items-start gap-2 text-body-4 text-neutral-1">
              <Bike className="mt-0.5 size-4 shrink-0 text-neutral-3" aria-hidden />
              {d.doingOrderId ? (
                <Link href={orderHref(d.doingOrderId)} className={cn(LINK, 'min-h-6 font-normal')}>
                  {d.doingWords}
                </Link>
              ) : (
                d.doingWords
              )}
            </p>
          ) : null}
          {d.balance ? (
            <p
              className={cn(
                'rounded-xl p-3 text-body-4 text-neutral-1',
                d.balance.state === 'partnerOwes'
                  ? 'border-l-4 border-l-warning-strong bg-tag-6-bg'
                  : 'bg-neutral-7',
              )}
            >
              {d.balance.words}
            </p>
          ) : view.masked ? (
            muted(HIDDEN)
          ) : null}
          <Tiles
            tiles={[
              { label: 'Deliveries', value: d.deliveries.toLocaleString('en-US') },
              {
                label: 'Rating',
                value: d.rating
                  ? `${d.rating.average.toFixed(1)} · ${d.rating.count}`
                  : 'No ratings yet',
              },
            ]}
          />
          <div>
            <h3 className="text-body-4 font-semibold text-neutral-1">Reports</h3>
            <p className="mt-2 text-body-4 text-neutral-1">{d.reports.aboutWords}</p>
            {view.masked ? (
              muted(HIDDEN)
            ) : d.reports.last.length > 0 ? (
              <ul className="mt-1 text-body-5">
                {d.reports.last.map((report) => (
                  <li key={report.caseId}>
                    <Link href={caseHref(report.caseId)} className={cn(LINK, 'font-normal')}>
                      {report.words}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="mt-1 text-body-4 text-neutral-1">{d.reports.fromWords}</p>
            <Link href={partnerReportsHref(d.partnerId)} className={cn(LINK, 'gap-1 text-body-4')}>
              See all reports
              <ArrowUpRight className="size-4" aria-hidden />
            </Link>
          </div>
        </>
      )}
    </Card>
  );
}

function StaffSection({ view, at }: { view: UserAccountView; at: string }) {
  const staff = view.overview.staff;
  if (!staff) return null;
  return (
    <Card title="Staff access" id={`staff-${at}`}>
      <dl className="grid gap-4 text-body-4 md:grid-cols-2">
        <div>
          <dt className="text-body-5 text-neutral-3">Role</dt>
          <dd className="mt-1 font-medium text-neutral-1">{staff.roleWords}</dd>
        </div>
        {staff.twoFactorWords ? (
          <div>
            <dt className="text-body-5 text-neutral-3">Two-factor</dt>
            <dd className="mt-1 font-medium text-neutral-1">{staff.twoFactorWords}</dd>
          </div>
        ) : null}
        <div>
          <dt className="text-body-5 text-neutral-3">Cases held</dt>
          <dd className="mt-1 font-medium text-neutral-1 tabular-nums">{staff.cases.length}</dd>
        </div>
      </dl>
      {staff.cases.length === 0 ? (
        muted('No cases held.')
      ) : (
        <ul className="flex flex-wrap gap-x-4 text-body-4">
          {staff.cases.map((item) => (
            <li key={item.caseId}>
              <Link href={caseHref(item.caseId)} className={LINK}>
                Case {item.number}
              </Link>
            </li>
          ))}
        </ul>
      )}
      <p className="flex items-start gap-2 text-body-5 text-neutral-3">
        <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
        Staff accounts can&apos;t order food.
      </p>
    </Card>
  );
}

const FLAG_ICONS: Record<UserFlag, LucideIcon> = {
  'shared-phone': Phone,
  'shared-card': CreditCard,
  'frequent-requests': Flag,
  'upheld-reports': Flag,
  'plate-used': RectangleHorizontal,
  'id-used': IdCard,
  'no-two-factor': ShieldOff,
};

/** A sentence with the other account's name as a link (design 2.8). */
function Sentence({ flag }: { flag: NonNullable<UserAccountView['flags']>[number] }) {
  const link = flag.links[0];
  if (!link) return <>{flag.sentence}</>;
  const at = flag.sentence.indexOf(link.words);
  if (at < 0) return <>{flag.sentence}</>;
  return (
    <>
      {flag.sentence.slice(0, at)}
      <Link
        href={accountHref(link.userId)}
        className="font-medium text-neutral-1 underline underline-offset-4"
      >
        {link.words}
      </Link>
      {flag.sentence.slice(at + link.words.length)}
    </>
  );
}

function FlagsSection({ view, at }: { view: UserAccountView; at: string }) {
  const flags = view.flags;
  if (!flags || flags.length === 0) return null;
  return (
    <Card title="Flags" id={`flags-${at}`}>
      <ul className="space-y-2">
        {flags.map((flag) => {
          const Icon = FLAG_ICONS[flag.kind];
          return (
            <li
              key={`${flag.kind}-${flag.sentence}`}
              className="flex gap-3 rounded-xl border-l-4 border-l-warning-strong bg-tag-6-bg p-3"
            >
              <span
                aria-hidden
                className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-white"
              >
                <Icon className="size-4 text-warning-strong" />
              </span>
              <p className="text-body-4 text-neutral-1 [overflow-wrap:anywhere]">
                <Sentence flag={flag} />
              </p>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** Overview: two columns at xl, one 760 px column below, in the design's orders (2.1). */
export function AccountOverview({ view }: { view: UserAccountView }) {
  const staff = view.kind === 'staff';
  const partner = view.kind === 'partner' || view.kind === 'applicant';
  const orders = view.overview.orders;
  const noFood =
    partner &&
    orders !== null &&
    orders.delivered === 0 &&
    orders.open.length === 0 &&
    orders.last10.length === 0;
  const food = (at: string) =>
    noFood ? (
      <Card title="Orders" id={`orders-${at}`}>
        {muted('No food orders.')}
      </Card>
    ) : (
      <>
        <OrdersSection view={view} at={at} />
        <SupportSection view={view} at={at} />
      </>
    );
  // Each layout reads in its own order, so each is drawn once; the other is display: none.
  if (staff) {
    return (
      <>
        <div className="mx-auto max-w-[760px] space-y-6 xl:hidden">
          <StaffSection view={view} at="one" />
          <FlagsSection view={view} at="one" />
        </div>
        <div className="hidden xl:grid xl:grid-cols-[minmax(0,1fr)_360px] xl:items-start xl:gap-8">
          <div className="space-y-6">
            <StaffSection view={view} at="two" />
          </div>
          <div className="space-y-6">
            <FlagsSection view={view} at="two" />
          </div>
        </div>
      </>
    );
  }
  return (
    <>
      <div className="mx-auto max-w-[760px] space-y-6 xl:hidden">
        {partner ? <DeliveriesSection view={view} at="one" /> : null}
        <FlagsSection view={view} at="one" />
        {food('one')}
        <RatingsSection view={view} at="one" />
      </div>
      <div className="hidden xl:grid xl:grid-cols-[minmax(0,1fr)_360px] xl:items-start xl:gap-8">
        <div className="space-y-6">
          {partner ? <DeliveriesSection view={view} at="two" /> : null}
          {food('two')}
        </div>
        <div className="space-y-6">
          <FlagsSection view={view} at="two" />
          <RatingsSection view={view} at="two" />
        </div>
      </div>
    </>
  );
}

export const devicesLine = (count: number) =>
  count === 0 ? 'Not signed in anywhere' : `${plural(count, 'device')} active today`;
