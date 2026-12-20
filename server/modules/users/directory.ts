import 'server-only';
import { formatPrice, plural } from '@/lib/format';
import { displayPhone } from '@/lib/phone';
import { isRole } from '@/server/auth/roles';
import type { UserActor } from '@/server/auth/session';
import { runAs } from '@/server/db/context';
import { limitKeyOf } from '@/server/limit-key';
import { getStoreStatus } from '@/server/modules/menu/service';
import { stepUpFreshUntilFor } from '@/server/modules/staff/service';
import { enforceRateLimit } from '@/server/security/rate-limit';
import { firstNameOf } from '@/server/modules/account/schema';
import * as repo from './repo';
import {
  authorize,
  classifySearch,
  isStaffRole,
  roleChoiceOf,
  roleKindOf,
  statusKindOf,
  type TargetFacts,
  usersTimings,
  type Viewer,
} from './rules';
import {
  type AccountActions,
  type BanPanel,
  type HistoryEntry,
  isEffectKind,
  isHistoryKind,
  type HistoryPage,
  type RowActions,
  type UserAccountView,
  type UserFlag,
  type UserRow,
  type UsersPage,
  type UsersQuery,
  USERS_LIMITS,
} from './schema';
import { check, loadTarget, type LoadedTarget } from './service';
import {
  clockWords,
  dateTimeWords,
  dateWords,
  dayKey,
  dayWords,
  effectWords,
  FLAG_WORDS,
  flagSentence,
  historySentence,
  lastSeenWords,
  ROLE_NAME,
  ROLE_WORDS,
  spanWords,
  staffWords,
  statusWords,
} from './text';

/*
 * Staff reads (contract §7): the list, the account page and its history, role-shaped and read
 * through the masking views. The demo admin sees real people masked; SUPPORT never sees staff.
 */

const HIDDEN = 'Hidden for demo staff';

const viewerOf = (actor: UserActor): Viewer => ({
  userId: actor.userId,
  role: actor.role,
  isDemo: actor.isDemo,
  twoFactor: !actor.isDemo,
});

function rowFacts(row: repo.AccountRow, activeAdmins: ReadonlySet<string>): TargetFacts {
  const role = isRoleText(row.role);
  return {
    id: row.id,
    role,
    firstName: firstNameOf(row.name) || row.name,
    isDemo: row.isDemo,
    deleted: false,
    activeAdmin: activeAdmins.has(row.id),
    otherActiveAdmins: [...activeAdmins].filter((id) => id !== row.id).length,
    ban:
      row.banId && row.banState && row.banCreatedAt
        ? {
            id: row.banId,
            state: row.banState,
            bannedBy: row.banBannedBy,
            createdAt: row.banCreatedAt,
          }
        : null,
    hasPartnerRow: row.partnerId !== null,
    orderInProgress: null,
    carrying: null,
  };
}

const isRoleText = (role: string): TargetFacts['role'] => (isRole(role) ? role : 'customer');

function actionsFor(actor: UserActor, facts: TargetFacts, now: Date): RowActions {
  const viewer = viewerOf(actor);
  const timings = usersTimings();
  const allowed = (action: Parameters<typeof authorize>[2]) => {
    const decision = authorize(
      viewer.isDemo ? { ...viewer, isDemo: false, twoFactor: true } : viewer,
      facts,
      action,
      now,
      timings,
    );
    return decision.ok;
  };
  const undo =
    facts.ban && facts.ban.bannedBy === actor.userId
      ? new Date(facts.ban.createdAt.getTime() + timings.undoMinutes * 60_000)
      : null;
  let line: string | null = null;
  if (facts.id === actor.userId) line = "You can't ban your own account.";
  else if (facts.isDemo) line = "Demo accounts can't be banned or changed. They reset every night.";
  else if (facts.activeAdmin && facts.otherActiveAdmins === 0) {
    line = 'Foodz needs at least one admin who can sign in. Make someone else an admin first.';
  }
  return {
    ban: allowed('ban'),
    signOut: allowed('sign-out'),
    changeRole: allowed('change-role') && actor.role === 'admin',
    lift: allowed('lift'),
    change: allowed('change'),
    cancelPending: allowed('cancel-pending'),
    undo:
      undo && undo.getTime() > now.getTime() && facts.ban
        ? { banId: facts.ban.id, until: undo.toISOString() }
        : null,
    readOnly: actor.isDemo,
    line,
  };
}

function rowOf(
  actor: UserActor,
  row: repo.AccountRow,
  activeAdmins: ReadonlySet<string>,
  flags: Map<string, UserFlag[]>,
  match: string | undefined,
  now: Date,
  timeZone: string,
): UserRow {
  const facts = rowFacts(row, activeAdmins);
  const roleKind = roleKindOf(facts.role, row.partnerStatus);
  const statusKind = statusKindOf(row);
  const status = statusWords(
    statusKind,
    { endsAt: row.banEndsAt, orderNumber: row.banOrderNumber },
    now,
    timeZone,
  );
  const seen = lastSeenWords(row.lastSeenAt, now, timeZone);
  const staff = isStaffRole(facts.role);
  const matchLine =
    match === 'order'
      ? null
      : match === 'phone' && row.phone && !row.masked
        ? { kind: 'phone' as const, words: displayPhone(row.phone).display }
        : match === 'id'
          ? { kind: 'id' as const, words: `Account id ${row.id.slice(0, 4)}…${row.id.slice(-4)}` }
          : null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    roleKind,
    roleWords: ROLE_WORDS[roleKind],
    statusKind,
    statusWords: status.words,
    statusSpokenWords: status.spoken,
    endsAt: row.banEndsAt?.toISOString() ?? null,
    joinedAt: row.createdAt.toISOString(),
    joinedWords: dateWords(row.createdAt, timeZone),
    lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
    lastSeenWords: seen.words,
    activeNow: seen.activeNow,
    ordersCount: staff ? null : row.deliveredOrders,
    deliveriesCount: row.deliveries,
    casesHeld: staff ? row.casesHeld : null,
    flags: row.masked
      ? null
      : (flags.get(row.id) ?? [])
          // Review P9: the demo admin signs in without a code by design; never "No two-factor".
          .concat(
            staff && !row.twoFactorEnabled && !row.isDemo ? (['no-two-factor'] as UserFlag[]) : [],
          )
          .map((kind) => ({ kind, words: FLAG_WORDS[kind] })),
    match: matchLine,
    demo: row.isDemo,
    sample: row.isSample,
    you: row.id === actor.userId,
    lastAdmin: facts.activeAdmin && facts.otherActiveAdmins === 0,
    masked: row.masked,
    actions: actionsFor(actor, facts, now),
    version: row.version,
  };
}

// ------------------------------------------------------------------ the list (A86)

export async function getUsersPage(
  actor: UserActor,
  query: UsersQuery,
  now = new Date(),
): Promise<UsersPage> {
  const kinds = query.q ? classifySearch(query.q) : null;
  if (kinds) await enforceRateLimit('user.search', await limitKeyOf(actor));
  const { timeZone } = await getStoreStatus(now);
  const staffTab = actor.role === 'admin';
  const tab = query.tab === 'staff' && !staffTab ? 'all' : query.tab;
  const effective = { ...query, tab };
  const pageSize = USERS_LIMITS.pageSize;

  const result = await runAs(actor, async (ctx) => {
    let ids: string[] | null = null;
    const matches = new Map<string, string>();
    if (kinds) {
      const hits = await repo.searchIds(ctx, kinds);
      for (const hit of hits) matches.set(hit.user_id, hit.how);
      ids = hits.map((h) => h.user_id);
    }
    const noTwoFactor = effective.flag.includes('no-two-factor');
    const flagged = await repo.flaggedIdsAll(
      ctx,
      effective.flag.filter((flag) => flag !== 'no-two-factor'),
    );
    if (flagged) ids = ids ? ids.filter((id) => flagged.includes(id)) : flagged;
    const filter = { query: effective, staffTab, ids, noTwoFactor };
    const page = await repo.listPage(ctx, filter, (effective.page - 1) * pageSize, pageSize);
    const counts = await repo.tabCounts(ctx);
    const admins = new Set((await repo.activeAdminIds(ctx)).map((a) => a.id));
    const pageIds = page.rows.filter((r) => !r.masked).map((r) => r.id);
    const shared = await repo.sharedFlags(ctx, pageIds);
    const other = await repo.otherFlags(ctx, pageIds);
    return { page, counts, admins, shared, other, matches };
  });

  const flags = new Map<string, UserFlag[]>();
  const add = (id: string, flag: UserFlag) => {
    const list = flags.get(id) ?? [];
    if (!list.includes(flag)) list.push(flag);
    flags.set(id, list);
  };
  for (const hit of result.shared)
    add(hit.userId, hit.kind === 'shared-card' ? 'shared-card' : 'shared-phone');
  for (const hit of result.other) add(hit.userId, hit.kind);

  const rows = result.page.rows.map((row) =>
    rowOf(actor, row, result.admins, flags, result.matches.get(row.id), now, timeZone),
  );
  // An order match names the order (A86.4).
  if (kinds?.orderNumber) {
    for (const row of rows) {
      if (result.matches.get(row.id) === 'order')
        row.match = { kind: 'order', words: `Order ${kinds.orderNumber}` };
    }
  }
  const total = result.page.total;
  const tabName = {
    all: 'All accounts',
    customers: 'Customers',
    partners: 'Partners',
    staff: 'Staff',
    banned: 'Banned accounts',
  }[tab];
  const sortName = {
    joined: query.dir === 'asc' ? 'oldest first' : 'newest first',
    seen: 'by last seen',
    orders: 'by orders',
    name: 'by name',
  }[query.sort];
  return {
    asOf: now.toISOString(),
    query: effective,
    rows,
    total,
    page: effective.page,
    pageCount: Math.max(1, Math.ceil(total / pageSize)),
    pageSize,
    counts: {
      all: staffTab ? result.counts.all : result.counts.all - result.counts.staff,
      customers: result.counts.customers,
      partners: result.counts.partners,
      staff: staffTab ? result.counts.staff : null,
      banned: result.counts.banned,
    },
    captionWords: `${tabName}, ${sortName}, ${plural(total, 'account')}`,
    countWords: total === 0 ? 'No accounts' : plural(total, 'account'),
    emptyWords:
      total > 0
        ? null
        : query.q
          ? `No accounts match "${query.q}". Check the spelling, or search by email, phone or order number.`
          : tab === 'banned'
            ? 'Nobody is banned.'
            : 'No accounts match these filters.',
  };
}

// ------------------------------------------------------------------ the account page (A87)

const REPORT_CATEGORY: Record<string, string> = {
  LATE: 'Very late',
  RUDE: 'Rude or threatening',
  UNSAFE_DRIVING: 'Unsafe driving',
  FOOD_TAMPERED: 'The food looked tampered with',
  EXTRA_MONEY: 'Asked for extra money',
  OTHER: 'Something else',
};

/** "Nov 20 · Case 506 · Unsafe driving · Upheld · banned" (F10 3.23's rows). */
function reportLine(
  c: {
    number: bigint;
    sentAt: Date;
    reasons: string[];
    status: string;
    decision: { outcome: string; reportAction: string | null } | null;
  },
  timeZone: string,
): string {
  const day = c.sentAt.toLocaleDateString('en-US', { timeZone, month: 'short', day: 'numeric' });
  const category = REPORT_CATEGORY[c.reasons[0] ?? 'OTHER'] ?? 'Something else';
  const outcome = c.decision
    ? c.decision.outcome === 'upheld'
      ? c.decision.reportAction === 'banned'
        ? 'Upheld · banned'
        : 'Upheld'
      : 'Dismissed'
    : 'Open';
  return `${day} · Case ${Number(c.number)} · ${category} · ${outcome}`;
}

const ORDER_STATUS: Record<string, string> = {
  PENDING_PAYMENT: 'Waiting for payment',
  PLACED: 'New',
  ACCEPTED: 'Accepted',
  PREPARING: 'Preparing',
  READY: 'Ready',
  PICKED_UP: 'On its way',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};

function effectLines(
  rows: repo.EffectDirectoryRow[],
  first: string,
  masked: boolean,
  timeZone: string,
) {
  const lines: BanPanel['effects'] = [];
  for (const row of rows) {
    const kind = row.kind;
    if (!isEffectKind(kind)) continue;
    const refundCents = typeof row.detail.refundCents === 'number' ? row.detail.refundCents : null;
    const words = effectWords({
      kind,
      state: row.state,
      detail: row.detail,
      masked,
      live: {
        orderNumber: row.orderNumber ?? undefined,
        refundCents,
        refunded: row.orderPaymentStatus === 'REFUNDED',
        courierFirst: row.courierName ? firstNameOf(row.courierName) : null,
        nextCourierFirst: row.nextCourierName ? firstNameOf(row.nextCourierName) : null,
        personFirst: first,
        caseNumbers: row.caseNumbers ?? [],
      },
    });
    if (!words) continue;
    const at = row.settledAt ?? (words.state === 'pending' ? null : row.plannedAt);
    lines.push({
      id: row.id,
      kind,
      state: words.state,
      words: words.words,
      at: at ? clockWords(at, timeZone) : null,
      link: null,
    });
  }
  return lines;
}

async function banPanel(
  actor: UserActor,
  target: LoadedTarget,
  now: Date,
  timeZone: string,
): Promise<BanPanel | null> {
  const banId = target.row.banId;
  if (!banId) return null;
  const loaded = await runAs(actor, async (ctx) => {
    const ban = await repo.banPanelRow(ctx, banId);
    if (!ban) return null;
    return {
      ban,
      effects: await repo.banEffects(ctx, banId),
      attempts: await repo.signInAttempts(ctx, target.row.id, ban.startsAt ?? ban.createdAt),
    };
  });
  if (!loaded) return null;
  const { ban, effects, attempts } = loaded;
  const first = target.firstName;
  const masked = ban.masked;
  const by = masked ? 'Foodz staff' : staffWords(ban.bannedByName, ban.bannedByRole);
  const pending = ban.state === 'PENDING';
  const since = dateTimeWords(pending ? ban.createdAt : (ban.startsAt ?? ban.createdAt), timeZone);
  const sinceWords = ban.backfilled
    ? `Banned before ${dateWords(now, timeZone)} (record from before this page existed)`
    : pending
      ? `Set ${since.words} by ${by}`
      : `Banned since ${since.words} by ${by}`;
  const endsWords = ban.endsAt
    ? `Ends ${dateTimeWords(ban.endsAt, timeZone).words} (in ${spanWords(ban.endsAt.getTime() - now.getTime())})`
    : 'No end date';
  const timings = usersTimings();
  const undoUntil =
    ban.bannedBy === actor.userId
      ? new Date(ban.createdAt.getTime() + timings.undoMinutes * 60_000)
      : null;
  const orderNumber = target.row.banOrderNumber ?? '';
  const cap = ban.pendingCapAt ? clockWords(ban.pendingCapAt, timeZone) : '';
  const lines: string[] = [];
  if (!pending && actor.role === 'support' && !(undoUntil && undoUntil > now))
    lines.push('Only an admin can lift a ban.');
  if (pending && ban.bannedBy !== actor.userId && actor.role !== 'admin') {
    lines.push('Only the person who set this ban, or an admin, can cancel it.');
  }
  return {
    banId,
    kind: pending ? 'pending' : 'banned',
    backfilled: ban.backfilled,
    sinceWords,
    sinceSpoken: since.spoken,
    startsAt: ban.startsAt?.toISOString() ?? null,
    endsAt: ban.endsAt?.toISOString() ?? null,
    endsWords,
    reason: masked ? null : ban.reason,
    note: masked ? null : ban.staffNote,
    hidden: masked,
    source:
      ban.sourceCaseId && ban.sourceCaseNumber
        ? { caseId: ban.sourceCaseId, number: ban.sourceCaseNumber }
        : null,
    attempts: {
      count: attempts.count,
      lastAt: attempts.lastAt?.toISOString() ?? null,
      words:
        attempts.count === 0 || !attempts.lastAt
          ? 'No sign-in attempts since the ban.'
          : `Sign-in attempts since the ban: ${attempts.count} · last at ${clockWords(attempts.lastAt, timeZone)}`,
    },
    pending:
      pending && target.row.banOrderId && ban.pendingCapAt
        ? {
            orderId: target.row.banOrderId,
            number: orderNumber,
            capAt: ban.pendingCapAt.toISOString(),
            capWords: cap,
            lines: [
              'No new offers',
              "Can't go online again",
              `Starts when order ${orderNumber} ends, or at ${cap}`,
            ],
          }
        : null,
    effects: ban.backfilled ? [] : effectLines(effects, first, masked, timeZone),
    undo: undoUntil && undoUntil > now ? { until: undoUntil.toISOString() } : null,
    lines,
  };
}

export async function getUserAccount(
  actor: UserActor,
  userId: string,
  now = new Date(),
): Promise<UserAccountView> {
  const target = await loadTarget(actor, userId);
  check(actor, target, 'read', now);
  const { timeZone } = await getStoreStatus(now);
  const { row, role, firstName } = target;
  const staff = isStaffRole(role);
  const masked = row.masked;

  const loaded = await runAs(actor, async (ctx) => {
    const counts = await repo.accountCounts(ctx, userId);
    const orders = staff ? null : await repo.customerOrders(ctx, userId);
    const open = staff ? [] : await repo.openOrders(ctx, userId);
    const courier = row.partnerId ? await repo.courierFacts(ctx, userId) : null;
    const partnerNow = row.partnerId ? await repo.partnerNow(ctx, row.partnerId) : null;
    const reports = row.partnerId
      ? await repo.partnerReports(ctx, row.partnerId, new Date(now.getTime() - 30 * 86_400_000))
      : null;
    const shared = masked ? [] : await repo.sharedFlags(ctx, [userId]);
    const other = masked ? [] : await repo.otherFlags(ctx, [userId]);
    const admins = new Set((await repo.activeAdminIds(ctx)).map((a) => a.id));
    return { counts, orders, open, courier, partnerNow, reports, shared, other, admins };
  });

  const status = statusKindOf(row);
  const statusText = statusWords(
    status,
    { endsAt: row.banEndsAt, orderNumber: row.banOrderNumber },
    now,
    timeZone,
  );
  const roleKind = roleKindOf(role, row.partnerStatus);
  const seen = lastSeenWords(row.lastSeenAt, now, timeZone);
  const kind: UserAccountView['kind'] = staff
    ? 'staff'
    : role === 'partner'
      ? 'partner'
      : row.partnerStatus === 'APPLIED'
        ? 'applicant'
        : 'customer';
  const banned = status === 'banned';
  const devices = loaded.counts.devicesToday;

  const facts: TargetFacts = {
    ...target.facts,
    carrying: loaded.courier?.carrying?.number ?? null,
  };
  const viewer = viewerOf(actor);
  const decide = (action: Parameters<typeof authorize>[2]) =>
    authorize(
      viewer.isDemo ? { ...viewer, isDemo: false, twoFactor: true } : viewer,
      facts,
      action,
      now,
      usersTimings(),
    );
  const rowActions = actionsFor(actor, { ...facts, carrying: null }, now);
  const roleDecision = decide('change-role');
  const current = roleChoiceOf(role);
  const actions: AccountActions = {
    ban: rowActions.ban,
    lift: rowActions.lift,
    change: rowActions.change,
    cancelPending: rowActions.cancelPending,
    undo: rowActions.undo !== null,
    readOnly: actor.isDemo,
    signOut: rowActions.signOut
      ? {
          devicesToday: devices,
          online: loaded.courier?.online ?? false,
          carrying: loaded.courier?.carrying
            ? { orderNumber: loaded.courier.carrying.number }
            : null,
        }
      : null,
    changeRole:
      actor.role === 'admin' &&
      current &&
      (roleDecision.ok || roleDecision.why === 'order-in-progress')
        ? { current, blocked: roleDecision.ok ? null : roleDecision.words }
        : null,
    lines: rowActions.line ? [rowActions.line] : [],
  };

  const flagMap: UserAccountView['flags'] = masked
    ? null
    : [
        ...loaded.shared.map((hit) => {
          const flagKind =
            hit.kind === 'shared-card' ? ('shared-card' as const) : ('shared-phone' as const);
          const hiddenStaff = hit.otherIsStaff && actor.role !== 'admin';
          return {
            kind: flagKind,
            sentence: flagSentence(
              flagKind,
              { name: hit.otherName, bannedAt: hit.otherBannedAt, hiddenStaff },
              timeZone,
            ),
            links:
              hiddenStaff || !hit.otherId ? [] : [{ userId: hit.otherId, words: hit.otherName }],
          };
        }),
        ...loaded.other.map((hit) => ({
          kind: hit.kind,
          sentence: `${FLAG_WORDS[hit.kind]}.`,
          links: [],
        })),
        ...(staff && !row.twoFactorEnabled && !row.isDemo
          ? [
              {
                kind: 'no-two-factor' as const,
                sentence: "No two-factor sign-in: staff tools stay closed until it's set up.",
                links: [],
              },
            ]
          : []),
      ];

  const ordersOverview = loaded.orders
    ? {
        delivered: row.deliveredOrders,
        paid90dCents: masked ? null : loaded.orders.paid90dCents,
        open: masked
          ? []
          : loaded.open.map((o) => ({
              orderId: o.orderId,
              number: o.number,
              words: `${o.status === 'PICKED_UP' && o.courierName ? `On its way with ${firstNameOf(o.courierName)}` : (ORDER_STATUS[o.status] ?? o.status)} · ${o.paymentMethod === 'CARD' ? 'card' : 'cash'} ${formatPrice(o.totalCents)}`,
            })),
        last10: masked
          ? []
          : loaded.orders.last.map((o) => ({
              orderId: o.orderId,
              number: o.number,
              words: `${o.number} · ${ORDER_STATUS[o.status] ?? o.status} · ${dateWords(o.at, timeZone)} · ${formatPrice(o.totalCents)}`,
            })),
      }
    : null;

  const carrying = loaded.courier?.carrying ?? null;
  const offer = loaded.courier?.offers[0] ?? null;
  const held = loaded.courier?.beforePickup[0] ?? null;
  const partnerOnline = loaded.partnerNow?.online ?? false;
  const deliveries =
    row.partnerId && loaded.courier
      ? {
          partnerId: row.partnerId,
          statusWords:
            row.partnerStatus === 'SUSPENDED'
              ? 'Suspended'
              : row.partnerStatus === 'APPLIED'
                ? 'To review'
                : 'Approved',
          onlineWords: partnerOnline
            ? 'Online now'
            : loaded.partnerNow?.offlineReason === 'banned' && loaded.partnerNow.offlineAt
              ? `Taken offline · ${clockWords(loaded.partnerNow.offlineAt, timeZone)}`
              : loaded.partnerNow?.lastSeenAt
                ? `Offline · last seen ${clockWords(loaded.partnerNow.lastSeenAt, timeZone)}`
                : 'Offline',
          doingWords: carrying
            ? `Carrying order ${carrying.number}${carrying.pickedUpAt ? ` · picked up ${clockWords(carrying.pickedUpAt, timeZone)}` : ''}`
            : offer
              ? `Offer for order ${offer.number} on screen`
              : held
                ? `Has order ${held.number} · not picked up yet`
                : null,
          doingOrderId: carrying?.orderId ?? offer?.orderId ?? held?.orderId ?? null,
          balance: masked
            ? null
            : loaded.courier.holdingCents > 0
              ? {
                  state: 'partnerOwes' as const,
                  words: `${firstName} holds ${formatPrice(loaded.courier.holdingCents)} in cash for Foodz`,
                }
              : loaded.courier.balanceCents > 0
                ? {
                    state: 'foodzOwes' as const,
                    words: `Foodz owes ${firstName} ${formatPrice(loaded.courier.balanceCents)}`,
                  }
                : { state: 'square' as const, words: 'All square' },
          deliveries: row.deliveries ?? 0,
          rating:
            loaded.reports?.partner && loaded.reports.partner.ratingCount > 0
              ? {
                  average: Math.round(loaded.reports.partner.ratingAvg * 10) / 10,
                  count: loaded.reports.partner.ratingCount,
                }
              : null,
          reports: {
            upheld30d: loaded.reports?.upheld30d ?? 0,
            aboutWords: `About ${firstName}: ${plural(loaded.reports?.upheld30d ?? 0, 'upheld report')} in 30 days`,
            last: masked
              ? []
              : (loaded.reports?.lastAbout ?? []).map((c) => ({
                  caseId: c.id,
                  words: reportLine(c, timeZone),
                })),
            from: loaded.reports?.from ?? 0,
            fromWords: `From ${firstName}: ${loaded.reports?.from ?? 0}`,
          },
        }
      : null;

  const stepUpRequired = actor.isDemo ? false : !(await stepUpFreshUntilFor(actor, now));
  return {
    id: row.id,
    kind,
    titleWords:
      kind === 'staff'
        ? 'Staff account'
        : kind === 'customer'
          ? 'Customer account'
          : 'Partner account',
    masked,
    demo: row.isDemo,
    sample: row.isSample,
    you: row.id === actor.userId,
    version: row.version,
    asOf: now.toISOString(),
    header: {
      name: row.name,
      email: row.email,
      emailConfirmed: row.emailVerified,
      phoneWords: masked || !row.phone ? null : displayPhone(row.phone).display,
      roleKind,
      roleWords: ROLE_WORDS[roleKind],
      statusKind: status,
      statusWords: statusText.words,
      joinedWords: `Joined ${dateWords(row.createdAt, timeZone)}`,
      lastSeenWords: seen.words,
      activeNow: seen.activeNow,
      devicesToday: devices,
      devicesWords:
        devices === 0 ? 'Not signed in anywhere' : `${plural(devices, 'device')} active today`,
      twoFactor: staff && !row.isDemo ? row.twoFactorEnabled : null,
    },
    ban: await banPanel(actor, target, now, timeZone),
    overview: {
      orders: ordersOverview,
      support: staff
        ? null
        : {
            requests30d: loaded.orders?.requests.d30 ?? 0,
            requests90d: loaded.orders?.requests.d90 ?? 0,
            creditCents: masked ? null : loaded.counts.creditCents,
            creditUnusable: banned,
            cases: masked
              ? []
              : loaded.counts.casesFiled.map((c) => ({
                  caseId: c.caseId,
                  number: c.number,
                  words: `Case ${c.number}`,
                })),
          },
      ratings: staff
        ? null
        : {
            given: loaded.counts.ratings,
            averageGiven: loaded.counts.ratingsAverage,
            favorites: loaded.counts.favorites,
            setAside: banned,
          },
      deliveries,
      staff: staff
        ? {
            roleWords: banned ? `${ROLE_NAME[role]} (kept during the ban)` : ROLE_NAME[role],
            roleKept: banned,
            twoFactorWords: row.isDemo
              ? ''
              : row.twoFactorEnabled
                ? 'On'
                : "Off: staff tools stay closed until it's set up",
            cases: loaded.counts.casesHeld,
          }
        : null,
    },
    flags: flagMap && flagMap.length > 0 ? flagMap : masked ? null : [],
    actions,
    stepUpRequired,
  };
}

// ------------------------------------------------------------------ history (A87.6)

export async function getUserHistory(
  actor: UserActor,
  input: { userId: string; cursor?: string },
  now = new Date(),
): Promise<HistoryPage> {
  const target = await loadTarget(actor, input.userId);
  check(actor, target, 'read', now);
  const { timeZone } = await getStoreStatus(now);
  const loaded = await runAs(actor, async (ctx) => ({
    events: await repo.historyRows(ctx, input.userId),
    attempts: await repo.attemptDays(ctx, input.userId),
  }));
  const first = target.firstName;
  const entries: HistoryEntry[] = [];
  for (const event of loaded.events) {
    const kind = event.kind;
    if (!isHistoryKind(kind)) continue;
    const { sentence, details } = historySentence(
      {
        kind,
        actorName: event.actorKind === 'system' ? 'Foodz' : event.actorName,
        actorRole: event.actorKind === 'system' ? 'system' : event.actorRole,
        at: event.at,
        data: { ...event.data, ...(event.caseNumber !== null && { caseNumber: event.caseNumber }) },
        oldEndsAt: event.oldEndsAt,
        newEndsAt: event.newEndsAt,
        oldText: event.oldText,
        newText: event.newText,
        note: event.note,
        firstName: first,
        orderNumber: event.orderNumber,
        masked: event.masked,
      },
      timeZone,
    );
    entries.push({
      id: event.id,
      at: event.at.toISOString(),
      dayKey: dayKey(event.at, timeZone),
      dayWords: dayWords(event.at, timeZone),
      timeWords: clockWords(event.at, timeZone),
      kind,
      sentence,
      details,
      hidden: event.masked,
    });
  }
  for (const day of loaded.attempts) {
    const { sentence } = historySentence(
      {
        kind: 'sign-in-attempts',
        actorName: null,
        actorRole: null,
        at: day.lastAt,
        data: {},
        oldEndsAt: null,
        newEndsAt: null,
        oldText: null,
        newText: null,
        note: null,
        firstName: first,
        attempts: { count: day.count, lastAt: day.lastAt },
        masked: false,
      },
      timeZone,
    );
    entries.push({
      id: `attempts-${day.day}`,
      at: day.lastAt.toISOString(),
      dayKey: day.day,
      dayWords: dayWords(day.lastAt, timeZone),
      timeWords: clockWords(day.lastAt, timeZone),
      kind: 'sign-in-attempts',
      sentence,
      details: [],
      hidden: false,
    });
  }
  entries.sort((a, b) => (a.at === b.at ? (a.id < b.id ? 1 : -1) : a.at < b.at ? 1 : -1));
  const offset = Math.max(0, Number.parseInt(input.cursor ?? '0', 10) || 0);
  const size = USERS_LIMITS.historyPageSize;
  const page = entries.slice(offset, offset + size);
  return {
    entries: page,
    nextCursor: offset + size < entries.length ? String(offset + size) : null,
  };
}

export { HIDDEN as HIDDEN_FOR_DEMO };
