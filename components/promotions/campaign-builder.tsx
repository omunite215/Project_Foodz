'use client';

import { useForm, useStore } from '@tanstack/react-form';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  CalendarRange,
  Check,
  CirclePause,
  CirclePlay,
  CircleStop,
  Copy,
  GalleryHorizontal,
  Globe,
  Info,
  Link as LinkIcon,
  Lock,
  PackageX,
  PanelTop,
  Plus,
  Rows3,
  Trash2,
} from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { gsap } from 'gsap';
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { saveCampaignAction } from '@/server/modules/campaigns/actions';
import {
  CAMPAIGN_LIMITS,
  type CampaignHistoryPage,
  type CampaignPlacement,
  type CampaignView,
  type SaveMode,
} from '@/server/modules/campaigns/schema';
import type { PickableCoupon } from '@/server/modules/coupons/schema';
import type { CampaignBanner, OpeningHours } from '@/server/modules/menu/schema';
import { AdminPage } from '@/components/admin/admin-page';
import { Banner } from '@/components/admin/banners';
import { showBoardNotice } from '@/components/admin/board-notices';
import { useStaffShell } from '@/components/admin/staff-shell-context';
import { FormAlert } from '@/components/forms/form-alert';
import { SubmitButton, useSlowPending } from '@/components/forms/submit-button';
import { DishPlate } from '@/components/dish/dish-plate';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import { callAction } from '@/lib/action-result';
import {
  type BuilderValues,
  buildSave,
  buttonHref,
  changePlacement,
  counterOf,
  EMPTY_VALUES,
  type FormProblems,
  formFieldOf,
  movedWords,
  NEW_ID,
  notesInputOf,
  othersSavedWords,
  PLACEMENT_FIELDS,
  primaryOf,
  problemsOf,
  repeatedTimes,
  sameValues,
  SITE_PAGES,
  subtitleCap,
  valuesFrom,
  wentLiveWords,
  withStartOf,
} from '@/lib/admin/campaign-form';
import { isOwnEcho, ownChangeAnswered, ownChangeSent } from '@/lib/admin/own-changes';
import { viewWithRow } from '@/lib/admin/promotions-patch';
import { campaignHref, CAMPAIGNS_PATH } from '@/lib/admin/promotions-url';
import { announce } from '@/lib/announce';
import { CUISINE_LABELS, formatPrice } from '@/lib/format';
import { isSitePath } from '@/lib/navigation';
import { channels } from '@/lib/realtime/channels';
import { useChannelEvent } from '@/lib/realtime/client';
import { previousRoute } from '@/lib/route-memory';
import { markSessionEnded, useSessionEnded } from '@/lib/session-ended';
import { parseSiteLink, SITE_LINK_WORDS } from '@/lib/site-links';
import { addStoreDays, closingTimeOn, resolveStoreTime, toStoreWall } from '@/lib/store-time';
import { Flip, flipFrom, prefersReducedMotion, useMotion } from '@/lib/motion';
import { useMediaQuery } from '@/lib/use-media-query';
import { useMinuteClock } from '@/lib/use-minute-clock';
import { useOnline } from '@/lib/use-online';
import { cn } from '@/lib/utils';
import { UndoStrip, useCampaignQuickActions } from './campaign-actions';
import { READ_ONLY_LOOK } from './read-only-look';
import { CampaignHistory, type RestoreRequest } from './campaign-history';
import { CampaignPreview } from './campaign-preview';
import {
  CAMPAIGN_STATUS_LABELS,
  CampaignStatusChip,
  CouponStatusChip,
  PartHiddenLines,
  PlacementChip,
  ShowingLine,
} from './chips';
import { type BuilderDish, DishSheet } from './dish-sheet';
import { Input, Textarea } from './fields';
import { PictureField } from './picture-field';
import { promotionKeys, signedOutError, useCampaign, useCampaignNotes } from './queries';
import { arriveAt, arrivedAt, leaveRestore, takeRestore } from './section-arrival';
import { noteServerNow } from './server-time';

/*
 * The campaign builder (F12 design 2, A104 to A108, A110): the placement first, then only that
 * placement's fields, the schedule in Boston time, the order among overlapping campaigns, and the
 * storefront's own parts as a preview beside it (tabs below xl). The header's actions act on the
 * saved campaign, never on unsaved changes. Every save is a version; the server checks it again.
 */

const CARD = 'rounded-2xl border border-neutral-6 bg-white p-5 md:p-6';
// The order list's arrows stay focusable at the ends (`aria-disabled`, design 2.10), drawn faded.
const ARROW_CLASS = READ_ONLY_LOOK.plain;
const H2 = 'text-body-3 font-semibold text-neutral-1';
const LABEL = 'block text-body-4 font-medium text-neutral-1';
const HINT = 'mt-1 text-body-5 text-neutral-3';
const SELECT =
  'mt-2 h-12 w-full rounded-xl border border-input bg-white px-3 text-body-4 text-neutral-2 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid disabled:bg-neutral-7 disabled:text-neutral-1 aria-invalid:border-destructive';
const RADIO_ROW = 'flex min-h-12 items-center gap-3 text-body-4 text-neutral-1';
const RADIO = 'size-5 shrink-0 accent-brand-strong';

const PLACEMENT_CARDS: {
  value: CampaignPlacement;
  name: string;
  line: string;
  icon: typeof PanelTop;
}[] = [
  {
    value: 'ANNOUNCEMENT_BAR',
    name: 'Announcement bar',
    line: 'One line at the top of every page. Visitors can close it.',
    icon: PanelTop,
  },
  {
    value: 'HOME_CAROUSEL',
    name: 'Home carousel',
    line: 'A banner on Home under the hero. Two or more become slides.',
    icon: GalleryHorizontal,
  },
  {
    value: 'MENU_TOP',
    name: 'Top of the menu',
    line: 'A row of dishes above the menu tabs.',
    icon: Rows3,
  },
];

const ORDER_TITLES: Record<CampaignPlacement, string> = {
  ANNOUNCEMENT_BAR: 'Order in the announcement bar',
  HOME_CAROUSEL: 'Order on Home',
  MENU_TOP: 'Order at the top of the menu',
};

const newKey = () => crypto.randomUUID();

/** "Back to campaigns" returns to the list's last address (F6's route memory). */
function backHref(): Route {
  const previous = previousRoute();
  return previous && /^\/admin\/campaigns(\?|$)/.test(previous) && isSitePath(previous)
    ? previous
    : CAMPAIGNS_PATH;
}

function Counter({ text, cap }: { text: string; cap: number }) {
  const counter = counterOf(text, cap);
  return (
    <span
      className={cn(
        'text-caption tabular-nums',
        counter.over ? 'font-medium text-destructive' : 'text-neutral-3',
      )}
    >
      {counter.words}
    </span>
  );
}

function Section({
  id,
  title,
  lead,
  children,
}: {
  id: string;
  title: string;
  lead?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className={cn(CARD, 'space-y-5')}>
      <div>
        <h2 id={id} className={H2}>
          {title}
        </h2>
        {lead ? <p className={HINT}>{lead}</p> : null}
      </div>
      {children}
    </section>
  );
}

const clockIn = (at: Date, tz: string) =>
  new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' })
    .format(at)
    .replace(' AM', ' am')
    .replace(' PM', ' pm');

/** "6:00 pm Boston time is 11:00 pm for you (London)." when this device isn't in the store's zone. */
function zoneLine(date: string, time: string, zone: string): string | null {
  if (!date || !time) return null;
  const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (!device || device === zone) return null;
  const resolved = resolveStoreTime(date, time, zone);
  if (!resolved.ok) return null;
  const city = device.split('/').at(-1)?.replace(/_/g, ' ') ?? device;
  return `${clockIn(resolved.at, zone)} Boston time is ${clockIn(resolved.at, device)} for you (${city}).`;
}

/** The storefront part's data from the form, for the preview. */
function bannerOf(
  values: BuilderValues,
  campaignId: string | null,
  dishes: readonly BuilderDish[],
  coupons: readonly PickableCoupon[],
  startsAt: string | null,
  endsAt: string | null,
): CampaignBanner | null {
  if (!values.placement) return null;
  const use = PLACEMENT_FIELDS[values.placement];
  const coupon = use.code ? coupons.find((item) => item.id === values.couponId) : undefined;
  const pictureSrc =
    values.picture?.kind === 'upload' ? values.picture.src : (values.picture?.url ?? null);
  const href = values.buttonOn ? buttonHref(values, dishes) : '';
  const fallbackEnd = new Date(Date.now() + 30 * 86_400_000).toISOString();
  const end =
    endsAt && coupon?.endsAt && coupon.endsAt < endsAt ? coupon.endsAt : (endsAt ?? fallbackEnd);
  return {
    id: campaignId ?? '00000000-0000-4000-8000-000000000000',
    placement: values.placement,
    title: values.title,
    subtitle: values.subtitle.trim() === '' ? null : values.subtitle,
    image: null,
    picture:
      use.picture && pictureSrc
        ? { src: pictureSrc, alt: values.pictureDecorative ? '' : values.pictureAlt }
        : null,
    cta: use.button && values.buttonOn && href ? { label: values.buttonLabel, href } : null,
    startsAt: startsAt ?? new Date().toISOString(),
    endsAt: end,
    coupon: coupon
      ? {
          code: coupon.code,
          description: coupon.whatWords,
          type: 'PERCENT',
          percentOff: null,
          amountOffCents: null,
          minSubtotalCents: 0,
          maxDiscountCents: null,
          cuisines: [],
          endsAt: coupon.endsAt,
        }
      : null,
    dishes: use.dishes
      ? values.dishIds.flatMap((dishId) => {
          const dish = dishes.find((item) => item.id === dishId);
          return dish && dish.isAvailable
            ? [
                {
                  id: dish.id,
                  slug: dish.slug,
                  title: dish.title,
                  cuisine: dish.cuisine,
                  priceCents: dish.priceCents,
                  image: dish.image,
                  ratingAvg: 0,
                  ratingCount: 0,
                  isSpecial: false,
                  isAvailable: true,
                  isBestSeller: false,
                  offer: null,
                },
              ]
            : [];
        })
      : [],
  };
}

/** A wall clock as an instant, or null when it isn't one (yet). */
function instantOf(date: string, time: string, fold: '' | 'first' | 'second', zone: string) {
  if (!date || !time) return null;
  const resolved = resolveStoreTime(date, time, zone, fold || undefined);
  return resolved.ok ? resolved.at.toISOString() : null;
}

interface Conflict {
  words: string;
  latest: { version: number; changes: { label: string; theirs: string; yours: string }[] } | null;
}

export interface BuilderProps {
  initial: CampaignView | null;
  dishes: BuilderDish[];
  coupons: PickableCoupon[];
  timeZone: string;
  openingHours: OpeningHours;
  view: 'campaign' | 'history';
  history: CampaignHistoryPage | null;
}

export function CampaignBuilder(props: BuilderProps) {
  const ended = useSessionEnded();
  if (props.initial) return <ExistingBuilder {...props} initial={props.initial} ended={ended} />;
  return <Builder {...props} current={null} ended={ended} onSaved={() => undefined} />;
}

function ExistingBuilder(props: BuilderProps & { initial: CampaignView; ended: boolean }) {
  const query = useCampaign(props.initial, !props.ended);
  if (signedOutError(query.error) && !props.ended) markSessionEnded();
  const current = query.data ?? props.initial;
  return (
    <Builder
      {...props}
      current={current}
      onSaved={() => void query.refetch()}
      refetch={() => query.refetch()}
    />
  );
}

function Builder({
  current,
  dishes,
  coupons,
  timeZone,
  openingHours,
  view,
  history,
  ended,
  onSaved,
  refetch,
}: BuilderProps & {
  current: CampaignView | null;
  ended: boolean;
  onSaved: () => void;
  refetch?: () => Promise<{ data: CampaignView | undefined }>;
}) {
  const id = useId();
  const shell = useStaffShell();
  const router = useRouter();
  const queryClient = useQueryClient();
  const online = useOnline();
  const wide = useMediaQuery('(min-width: 80rem)');
  const headingRef = useRef<HTMLHeadingElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const conflictRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLDivElement>(null);
  const addDishesRef = useRef<HTMLButtonElement>(null);

  const [campaignId, setCampaignId] = useState(current?.id ?? null);
  const [version, setVersion] = useState(current?.version ?? null);
  // The values the form opened with; later answers are applied on purpose (save, discard).
  const [initialValues] = useState<BuilderValues>(() =>
    current ? valuesFrom(current, dishes) : EMPTY_VALUES,
  );
  const [saved, setSaved] = useState<BuilderValues>(initialValues);
  const form = useForm({ defaultValues: initialValues });
  const values = useStore(form.store, (state) => state.values);
  const set = (patch: Partial<BuilderValues>) =>
    form.reset({ ...form.state.values, ...patch }, { keepDefaultValues: true });
  const replaceValues = (next: BuilderValues) => form.reset(next, { keepDefaultValues: true });

  const [problems, setProblems] = useState<FormProblems | null>(null);
  const [formAlert, setFormAlert] = useState<string | null>(null);
  const [placementNote, setPlacementNote] = useState<string | null>(null);
  const [restoreNote, setRestoreNote] = useState<{
    words: string;
    lines: string[];
    from: number;
  } | null>(null);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [compareOpen, setCompareOpen] = useState(false);
  const [othersSaved, setOthersSaved] = useState<string | null>(null);
  const [wentLive, setWentLive] = useState<string | null>(null);
  const [pending, setPending] = useState<SaveMode | null>(null);
  const slow = useSlowPending(pending !== null);
  const [dishSheet, setDishSheet] = useState(false);
  const [tab, setTab] = useState<'edit' | 'preview'>('edit');
  const [leaveTo, setLeaveTo] = useState<string | null>(null);
  const [restoreAsk, setRestoreAsk] = useState<RestoreRequest | null>(null);
  const keyRef = useRef(newKey());
  const ownSave = useRef(false);
  // Her own Resume or Undo puts it back live: that's no job's doing (design 2.13), so no banner.
  const ownLive = useRef(false);

  const save = current?.save ?? 'draft-or-publish';
  const readOnly = shell.readOnly || current?.status === 'ended' || current?.save === null;
  const isNew = current === null;
  const dirty = !sameValues(values, saved);
  const fields = problems?.fields ?? {};
  const use = values.placement ? PLACEMENT_FIELDS[values.placement] : null;
  const published = Boolean(current?.publishedAt);

  useEffect(() => {
    if (current) noteServerNow(current.serverNow);
  }, [current]);

  // A job starts or ends it while open (A117.3): the header follows; the start turns read-only.
  // Only a status change matters here; the rest of the read is taken as it is then.
  const status = current?.status;
  const lastStatus = useRef(status);
  const statusChanged = useEffectEvent((before: CampaignView['status']) => {
    if (!current) return;
    // Her own Resume or Undo accounts for the next change of status, whatever it is.
    const own = ownLive.current;
    ownLive.current = false;
    if (current.status === 'live') {
      if (!ownSave.current) {
        // The banner is for a job that starts it while it's open, not for her own Resume or Undo.
        if (!own) {
          // A job starts it at its start (and records it as its first time live); anyone else's
          // Resume, when this read saw it.
          const at =
            before === 'scheduled'
              ? (current.firstLiveAt ?? current.schedule.startsAt ?? current.serverNow)
              : current.serverNow;
          setWentLive(
            wentLiveWords(
              current.content.title,
              new Date(at),
              timeZone,
              new Date(current.serverNow),
            ),
          );
        }
        // The start turns read-only on both sides, as a save's answer would set them (decision
        // 11), so only what she typed counts as unsaved.
        const fresh = valuesFrom(current, dishes);
        replaceValues(withStartOf(form.state.values, fresh));
        setSaved((saving) => withStartOf(saving, fresh));
      }
    }
  });
  useEffect(() => {
    if (!status) return;
    const before = lastStatus.current;
    lastStatus.current = status;
    if (!before || before === status) return;
    statusChanged(before);
  }, [status]);

  // Someone else saved (A117.2): a banner; her form doesn't change.
  useChannelEvent(
    ended || !campaignId ? null : channels.campaigns,
    'campaigns.changed',
    (event) => {
      if (event.id !== campaignId) return;
      // Her own change was drawn from its answer and is being read already (staff acceptance M1).
      if (isOwnEcho(event)) return;
      const read = refetch?.();
      if (ownSave.current) return;
      if (event.kind === 'saved' && version !== null && event.version > version) {
        // Who saved, when and what, from the read it starts (design 2.x, staff acceptance S7).
        void Promise.resolve(read)
          .then((fresh) => fresh?.data)
          .catch(() => undefined)
          .then((fresh) =>
            setOthersSaved(
              othersSavedWords(
                fresh && fresh.version >= event.version ? fresh.lastChangeWords : null,
              ),
            ),
          );
      }
    },
  );

  // Leaving with unsaved changes (A104.6): links inside the app ask; the browser asks on reload.
  useEffect(() => {
    if (!dirty || readOnly) return undefined;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    const click = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey) return;
      const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(anchor instanceof HTMLAnchorElement) || anchor.target === '_blank') return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search)
        return;
      event.preventDefault();
      event.stopPropagation();
      setLeaveTo(`${url.pathname}${url.search}`);
    };
    window.addEventListener('beforeunload', beforeUnload);
    document.addEventListener('click', click, true);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      document.removeEventListener('click', click, true);
    };
  }, [dirty, readOnly]);

  // The builder's notes, 500 ms after typing stops.
  const notesInput = useMemo(
    () => notesInputOf(values, campaignId, dishes),
    [values, campaignId, dishes],
  );
  const [debouncedNotes, setDebouncedNotes] = useState(notesInput);
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedNotes(notesInput), 500);
    return () => clearTimeout(timer);
  }, [notesInput]);
  const notes = useCampaignNotes(debouncedNotes, !ended && !readOnly && view === 'campaign');

  // Opened from Campaign or History, focus goes to the panel's heading (design 4, F11 2.1); the
  // page mounts afresh for each view, so the section link leaves the note.
  useEffect(() => {
    if (!arrivedAt(view)) return;
    if (view === 'history') document.getElementById('history-title')?.focus();
    else headingRef.current?.focus();
  }, [view]);
  const noteData = notes.data ?? null;

  // The chosen placement's sections (design, Motion): the layout opens at once and each section
  // settles in over 200 ms; under reduced motion they simply appear. A form that opened with its
  // placement draws as it is.
  const openedPlacement = useRef(values.placement);
  useMotion(
    (motion) => {
      const formElement = formRef.current;
      if (!formElement || motion.reduced || !values.placement) return;
      if (values.placement === openedPlacement.current) return;
      const parts = [...formElement.querySelectorAll(':scope > section')].filter(
        (part) => part.getAttribute('aria-labelledby') !== `${id}-where`,
      );
      motion.fromTo(
        parts,
        { y: 4, opacity: 0 },
        { y: 0, opacity: 1, duration: 0.2, ease: 'power2.out', clearProps: 'transform,opacity' },
      );
    },
    { scope: formRef, dependencies: [values.placement] },
  );

  // The restore note opens as the compare panel does: 150 ms; under reduced motion it appears.
  useMotion(
    (motion) => {
      const note = restoreRef.current;
      if (!note || !restoreNote || motion.reduced) return;
      motion.from(note, { y: 4, opacity: 0, duration: 0.15, ease: 'power2.out' });
    },
    { scope: restoreRef, dependencies: [restoreNote] },
  );

  // A move in the order list (design, Motion): the two rows trade places in 200 ms; under reduced
  // motion they swap at once and the moved row gets a 600 ms wash so the eye can find it.
  const orderListRef = useRef<HTMLOListElement>(null);
  const orderMove = useRef<{ state: Flip.FlipState | null; moved: string } | null>(null);
  useLayoutEffect(() => {
    const moved = orderMove.current;
    const list = orderListRef.current;
    orderMove.current = null;
    if (!moved || !list) return;
    if (moved.state) {
      flipFrom(moved.state, { duration: 0.2, absolute: false });
      return;
    }
    const row = list.querySelector(`[data-flip-id="${moved.moved}"]`);
    if (row) {
      gsap.fromTo(
        row,
        { backgroundColor: 'var(--color-neutral-7)' },
        {
          backgroundColor: 'rgba(255,255,255,0)',
          duration: 0.6,
          ease: 'power1.out',
          clearProps: 'backgroundColor',
        },
      );
    }
    // Runs once the order a move set has drawn; the move itself waits in the ref.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [values.order]);

  // "Now" for the preview, to the minute (the preview draws its start to the minute).
  const minute = useMinuteClock();
  const startsAt =
    values.startKind === 'keep'
      ? (current?.schedule.startsAt ?? null)
      : values.startKind === 'now'
        ? new Date(minute).toISOString()
        : instantOf(values.startDate, values.startTime, values.startFold, timeZone);
  const endsAt = instantOf(values.endDate, values.endTime, values.endFold, timeZone);
  const banner = bannerOf(values, campaignId, dishes, coupons, startsAt, endsAt);

  const focusProblem = (field: string) => {
    if (!wide) setTab('edit');
    requestAnimationFrame(() => {
      const box = formRef.current?.querySelector<HTMLElement>(`[data-field="${field}"]`);
      const target = box?.matches('input,select,textarea,button')
        ? box
        : box?.querySelector<HTMLElement>('input:not([type=hidden]),select,textarea,button');
      (target ?? box)?.focus();
    });
  };

  const showProblems = (next: FormProblems) => {
    setProblems(next);
    const first = next.list[0];
    if (first) focusProblem(first.field);
  };

  const submit = async (mode: SaveMode, againVersion?: number) => {
    if (pending || readOnly) return;
    setFormAlert(null);
    if (!online) {
      setFormAlert("You're offline. Your changes stay on this page until you're back online.");
      return;
    }
    if (mode !== 'draft' && !dirty && !isNew && againVersion === undefined) return;
    const built = buildSave(values, mode, {
      campaignId,
      version: againVersion ?? version,
      idempotencyKey: keyRef.current,
      save,
      dishes,
      seen: noteData?.order?.seen ?? null,
      ...(restoreNote ? { restoredFrom: restoreNote.from } : {}),
    });
    if (!built.ok) {
      showProblems(built.problems);
      return;
    }
    setProblems(null);
    setPending(mode);
    ownSave.current = true;
    if (campaignId) ownChangeSent(campaignId);
    const outcome = await callAction(() => saveCampaignAction(built.input));
    if (campaignId) ownChangeAnswered(campaignId, outcome.ok);
    setPending(null);
    if (!outcome.ok) {
      ownSave.current = false;
      const failure = outcome.error;
      if (failure.code === 'STALE_VERSION') {
        const latest = failure.details?.latest;
        setConflict({
          words: failure.message,
          latest:
            isRecord(latest) && typeof latest.version === 'number'
              ? { version: latest.version, changes: compareWith(latest, values) }
              : null,
        });
        requestAnimationFrame(() => conflictRef.current?.focus());
        return;
      }
      if (failure.code === 'INVALID_INPUT' && failure.fieldErrors) {
        const next: Record<string, string> = {};
        for (const [field, messages] of Object.entries(failure.fieldErrors)) {
          const words = messages[0];
          if (words) next[formFieldOf(field)] ??= words;
        }
        if (Object.keys(next).length > 0) {
          showProblems(problemsOf(next));
          return;
        }
      }
      if (failure.code === 'CAMPAIGN_ALREADY_LIVE') {
        set({ startKind: 'keep' });
        showProblems(problemsOf({ start: failure.message }));
        void refetch?.();
        return;
      }
      setFormAlert(failure.message);
      return;
    }
    // The answer first (F11 review S3), then the notice; a new key for the next save.
    const answer = outcome.data.campaign;
    keyRef.current = newKey();
    const next = valuesFrom(answer, dishes);
    replaceValues(next);
    setSaved(next);
    setVersion(answer.version);
    setConflict(null);
    setCompareOpen(false);
    setRestoreNote(null);
    setPlacementNote(null);
    setOthersSaved(null);
    queryClient.setQueryData(promotionKeys.campaign(answer.id), answer);
    void queryClient.invalidateQueries({ queryKey: promotionKeys.campaigns });
    if (!campaignId) {
      setCampaignId(answer.id);
      router.replace(campaignHref(answer.id));
    } else {
      onSaved();
    }
    setTimeout(() => {
      ownSave.current = false;
    }, 3_000);
    headingRef.current?.focus();
    showBoardNotice(outcome.data.noticeWords);
  };

  const discardMine = async () => {
    const fresh = await refetch?.();
    const answer = fresh?.data ?? current;
    if (!answer) return;
    const next = valuesFrom(answer, dishes);
    replaceValues(next);
    setSaved(next);
    setVersion(answer.version);
    setConflict(null);
    setCompareOpen(false);
    headingRef.current?.focus();
  };

  // Restored in History, the Campaign view mounts afresh and takes the restore here (M2).
  const focusRestore = useRef(false);
  const applyRestore = (request: RestoreRequest) => {
    const content = request.content;
    const next: BuilderValues = {
      ...form.state.values,
      title: content.title,
      subtitle: content.subtitle ?? '',
      couponId: content.couponId ?? '',
      dishIds: content.dishIds,
      picture: content.picture
        ? content.picture.kind === 'upload'
          ? { kind: 'upload', uploadId: content.picture.uploadId, src: request.pictureSrc }
          : { kind: 'url', url: content.picture.url }
        : null,
      pictureAddress: content.picture?.kind === 'url' ? content.picture.url : '',
      pictureAlt: content.picture?.alt ?? '',
      pictureDecorative: content.picture ? content.picture.decorative : null,
      buttonOn: content.button !== null,
      buttonLabel: content.button?.label ?? 'Order now',
      ...(content.button ? { linkKind: 'path' as const, linkPath: content.button.href } : {}),
    };
    replaceValues(next);
    focusRestore.current = true;
    setRestoreNote({ words: request.noteWords, lines: request.leftOut, from: request.version });
  };
  const restore = (request: RestoreRequest) => {
    if (view === 'campaign' || !campaignId) {
      applyRestore(request);
      return;
    }
    leaveRestore(campaignId, request);
    router.replace(campaignHref(campaignId), { scroll: false });
  };
  useEffect(() => {
    const waiting = view === 'campaign' && current ? takeRestore(current.id) : null;
    // The restore waits in session storage across the navigation, read once the view has mounted.
    // oxlint-disable-next-line react/set-state-in-effect
    if (waiting) applyRestore(waiting);
    // Once, as the Campaign view mounts.
    // oxlint-disable-next-line react/exhaustive-deps, react/exhaustive-effect-dependencies
  }, []);
  // The note takes focus once it's drawn (design 4).
  useEffect(() => {
    if (!restoreNote || !focusRestore.current) return;
    focusRestore.current = false;
    restoreRef.current?.focus();
  }, [restoreNote]);

  // The last quick action's Undo, from its answer (the page's read may not carry it yet).
  const [answeredUndo, setAnsweredUndo] = useState<CampaignView['undo']>(null);
  // The header action that takes focus once the answer has drawn it: Pause gives "Resume", Resume
  // gives "Pause" (the focus table); a refused or spent Undo gives the first action in its place.
  const actionsRef = useRef<HTMLDivElement>(null);
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    const wanted = focusNext.current;
    if (!wanted) return;
    const button = actionsRef.current?.querySelector<HTMLElement>(`[data-action="${wanted}"]`);
    if (!button) return;
    focusNext.current = null;
    button.focus();
  });
  const focusFirstAction = () => {
    const first = actionsRef.current?.querySelector<HTMLElement>('button');
    if (first) first.focus();
    else headingRef.current?.focus();
  };
  const quick = useCampaignQuickActions({
    // The answer's row turns the header, its actions and the strip at once (design 3.2); the
    // page is then read again behind it.
    onChanged: (result) => {
      const row = result?.campaign;
      setAnsweredUndo(row?.undo ?? null);
      if (row) {
        queryClient.setQueryData<CampaignView>(promotionKeys.campaign(row.id), (shown) =>
          shown ? viewWithRow(shown, row, new Date()) : shown,
        );
      }
    },
    focusAfterUndo: () => headingRef.current?.focus(),
    focusAfterRefusal: () => focusFirstAction(),
    // End now confirmed: the h1 (the focus table, "Done"); the next Tab reaches the strip's Undo.
    focusAfterDone: () => headingRef.current?.focus(),
    // Her own Resume or Undo, marked before it's sent: its "went live" is hers, not a job's.
    ownLive: (on) => {
      ownLive.current = on;
    },
  });
  // "Pausing…" after 300 ms (design 3.2), on the button that was pressed.
  const [pressed, setPressed] = useState<'pause' | 'resume' | null>(null);
  const slowQuick = useSlowPending(pressed !== null && quick.pending !== null);
  const sending = (kind: 'pause' | 'resume') =>
    pressed === kind && slowQuick ? { 'aria-disabled': true as const } : {};
  const ref = current
    ? {
        id: current.id,
        title: current.content.title,
        code: coupons.find((item) => item.id === current.content.couponId)?.code ?? null,
        version: current.version,
      }
    : null;

  const primary = primaryOf(isNew ? 'new' : save, values);
  const pendingLabel = pending === 'draft' ? 'Saving…' : primary.pending;

  // ---------------------------------------------------------------- header

  const headerActions = (() => {
    if (!current || !ref) return null;
    const a = current.actions;
    const demo = shell.readOnly;
    const buttons: ReactNode[] = [];
    const disabledProps = demo ? { 'aria-disabled': true, 'aria-describedby': `${id}-demo` } : {};
    const act = (fn: () => void | Promise<void>) => () => {
      if (!demo) void fn();
    };
    const swap = async (kind: 'pause' | 'resume', next: string) => {
      if (demo || !ref || quick.pending) return;
      focusNext.current = next;
      setPressed(kind);
      const answer = await quick[kind](ref).finally(() => setPressed(null));
      if (!answer && focusNext.current === next) focusNext.current = null;
    };
    if (a.pause || (demo && (current.status === 'live' || current.status === 'scheduled'))) {
      buttons.push(
        <Button
          key="pause"
          type="button"
          variant="outline"
          size="kitchen"
          className={READ_ONLY_LOOK.outline}
          data-action="pause"
          {...disabledProps}
          {...sending('pause')}
          onClick={() => void swap('pause', 'resume')}
        >
          <CirclePause className="size-5" aria-hidden />
          {pressed === 'pause' && slowQuick ? 'Pausing…' : 'Pause'}
        </Button>,
      );
    }
    if (a.resume || (demo && current.status === 'paused')) {
      buttons.push(
        <Button
          key="resume"
          type="button"
          size="kitchen"
          className={READ_ONLY_LOOK.filled}
          data-action="resume"
          {...disabledProps}
          {...sending('resume')}
          onClick={() => void swap('resume', 'pause')}
        >
          <CirclePlay className="size-5" aria-hidden />
          {pressed === 'resume' && slowQuick ? 'Resuming…' : 'Resume'}
        </Button>,
      );
    }
    if (a.duplicate || demo) {
      buttons.push(
        <Button
          key="duplicate"
          type="button"
          variant={current.status === 'ended' ? 'default' : 'outline'}
          size="kitchen"
          className={current.status === 'ended' ? READ_ONLY_LOOK.filled : READ_ONLY_LOOK.outline}
          {...disabledProps}
          onClick={act(() => void quick.duplicate(ref))}
        >
          <Copy className="size-5" aria-hidden />
          Duplicate
        </Button>,
      );
    }
    if (a.endNow || (demo && current.status === 'live')) {
      buttons.push(
        <Button
          key="end"
          type="button"
          variant="outline"
          size="kitchen"
          className={READ_ONLY_LOOK.destructive}
          {...disabledProps}
          onClick={(event) => {
            if (!demo) quick.openEnd(ref, event.currentTarget);
          }}
        >
          <CircleStop className="size-5" aria-hidden />
          End now
        </Button>,
      );
    }
    if (a.deleteDraft || (demo && current.status === 'draft')) {
      buttons.push(
        <Button
          key="delete"
          type="button"
          variant="outline"
          size="kitchen"
          className={READ_ONLY_LOOK.destructive}
          {...disabledProps}
          onClick={(event) => {
            if (!demo) quick.openDelete(ref, event.currentTarget);
          }}
        >
          <Trash2 className="size-5" aria-hidden />
          Delete draft
        </Button>,
      );
    }
    return (
      <div
        ref={actionsRef}
        className="flex flex-col gap-2 md:flex-row md:flex-wrap xl:flex-nowrap xl:justify-end"
      >
        {buttons}
        {demo ? (
          <p id={`${id}-demo`} className="text-body-5 text-neutral-3 xl:self-center">
            Read-only in the demo
          </p>
        ) : null}
      </div>
    );
  })();

  const title = current?.content.title ?? 'New campaign';

  // ---------------------------------------------------------------- sections

  const placementSection = (
    <Section id={`${id}-where`} title="Where it shows">
      {published && current ? (
        <div className="space-y-2">
          <PlacementChip placement={current.placement} words={current.placementWords} />
          <p className="text-body-5 text-neutral-3">
            The placement can&apos;t change after it&apos;s been published. Duplicate it to use
            another placement.
          </p>
        </div>
      ) : (
        <fieldset data-field="placement" disabled={readOnly}>
          <legend className="sr-only">Placement</legend>
          <div className="grid gap-3 md:grid-cols-3">
            {PLACEMENT_CARDS.map((card) => {
              const checked = values.placement === card.value;
              return (
                <label
                  key={card.value}
                  className="relative flex min-h-[7.5rem] cursor-pointer flex-col gap-2 rounded-xl border border-neutral-5 p-4 has-[:checked]:border-2 has-[:checked]:border-brand-strong has-[:checked]:bg-brand-soft has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring has-[:focus-visible]:outline-solid"
                >
                  <input
                    type="radio"
                    name={`${id}-placement`}
                    className="sr-only"
                    checked={checked}
                    onChange={() => {
                      const moved = changePlacement(values, card.value);
                      replaceValues(moved.values);
                      setPlacementNote(moved.note);
                    }}
                  />
                  <card.icon className="size-5 text-neutral-3" aria-hidden />
                  <span className="text-body-4 font-semibold text-neutral-1">{card.name}</span>
                  <span className="text-body-5 text-neutral-3">{card.line}</span>
                  {checked ? (
                    <Check
                      className="absolute top-3 right-3 size-4 text-brand-strong"
                      aria-hidden
                    />
                  ) : null}
                </label>
              );
            })}
          </div>
          <FieldError>{fields.placement}</FieldError>
        </fieldset>
      )}
      {values.placement === 'ANNOUNCEMENT_BAR' ? (
        <p className="flex items-start gap-2 text-body-5 text-neutral-3">
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
          People who closed this bar won&apos;t see it again during their visit, even after you edit
          it.
        </p>
      ) : null}
    </Section>
  );

  // A save's problem with the start or end judged the old time: it goes once that side changes
  // (staff acceptance N3).
  const changeSide = (side: 'start' | 'end', patch: Partial<BuilderValues>) => {
    set(patch);
    if (problems?.fields[side]) {
      const rest = Object.fromEntries(
        Object.entries(problems.fields).filter(([field]) => field !== side),
      );
      setProblems(Object.keys(rest).length > 0 ? problemsOf(rest) : null);
    }
  };
  const fieldError = (field: string) =>
    fields[field] ? <FieldError id={`${id}-${field}-error`}>{fields[field]}</FieldError> : null;
  const described = (field: string, ...more: (string | false | undefined)[]) =>
    [...more, fields[field] ? `${id}-${field}-error` : ''].filter(Boolean).join(' ') || undefined;

  // The Home line names the chosen code; with "No code" there is nothing to add (N5).
  const hintCode = coupons.find((item) => item.id === values.couponId)?.code;
  const subtitleHint =
    values.placement === 'ANNOUNCEMENT_BAR'
      ? 'Phones show only this line, with the code. Say what the offer gives.'
      : values.placement === 'HOME_CAROUSEL' && values.couponId
        ? hintCode
          ? `If it doesn't name the code, the site adds "Code ${hintCode}" after it.`
          : "If it doesn't name the code, the site adds the code after it."
        : null;

  const wordsSection = (
    <Section id={`${id}-words`} title="Words">
      <div data-field="title">
        <div className="flex items-baseline justify-between gap-3">
          <label htmlFor={`${id}-title`} className={LABEL}>
            Title
          </label>
          <Counter text={values.title} cap={CAMPAIGN_LIMITS.title} />
        </div>
        <Input
          id={`${id}-title`}
          value={values.title}
          maxLength={CAMPAIGN_LIMITS.title + 40}
          readOnly={readOnly}
          aria-invalid={fields.title ? true : undefined}
          aria-describedby={described('title')}
          onChange={(event) => set({ title: event.target.value })}
          className="mt-2 h-12"
        />
        {fieldError('title')}
      </div>
      <div data-field="subtitle">
        <div className="flex items-baseline justify-between gap-3">
          <label htmlFor={`${id}-subtitle`} className={LABEL}>
            Subtitle (optional)
          </label>
          <Counter text={values.subtitle} cap={subtitleCap(values.placement)} />
        </div>
        <Textarea
          id={`${id}-subtitle`}
          rows={2}
          value={values.subtitle}
          maxLength={subtitleCap(values.placement) + 40}
          readOnly={readOnly}
          aria-invalid={fields.subtitle ? true : undefined}
          aria-describedby={described('subtitle', subtitleHint ? `${id}-subtitle-hint` : false)}
          onChange={(event) => set({ subtitle: event.target.value })}
          className="mt-2 field-sizing-content max-h-36 min-h-20"
        />
        {subtitleHint ? (
          <p id={`${id}-subtitle-hint`} className={HINT}>
            {subtitleHint}
          </p>
        ) : null}
        {fieldError('subtitle')}
      </div>
    </Section>
  );

  const chosenCoupon = coupons.find((item) => item.id === values.couponId);
  const codeStatus = noteData?.code?.status ?? chosenCoupon?.status;
  const storedCode =
    values.couponId && !chosenCoupon && noteData?.code
      ? { id: values.couponId, words: `${noteData.code.optionWords} (off)` }
      : null;
  const codeSection = use?.code ? (
    <Section id={`${id}-code`} title="Code (optional)">
      <div data-field="code">
        <label htmlFor={`${id}-code-select`} className={LABEL}>
          Code
        </label>
        <select
          id={`${id}-code-select`}
          value={values.couponId}
          disabled={readOnly}
          aria-invalid={fields.code || noteData?.code?.problemWords ? true : undefined}
          aria-describedby={described('code')}
          onChange={(event) => set({ couponId: event.target.value })}
          className={SELECT}
        >
          <option value="">No code</option>
          {storedCode ? <option value={storedCode.id}>{storedCode.words}</option> : null}
          {coupons.map((coupon) => (
            <option key={coupon.id} value={coupon.id}>
              {coupon.optionWords}
            </option>
          ))}
        </select>
        {fieldError('code')}
      </div>
      {values.couponId && (noteData?.code || chosenCoupon) ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-xl bg-neutral-7 p-4 text-body-5">
          <dt className="text-neutral-3">What it gives</dt>
          <dd className="text-neutral-1">{noteData?.code?.whatWords ?? chosenCoupon?.whatWords}</dd>
          <dt className="text-neutral-3">Who</dt>
          <dd className="text-neutral-1">{noteData?.code?.whoWords ?? chosenCoupon?.whoWords}</dd>
          <dt className="text-neutral-3">Dates</dt>
          <dd className="text-neutral-1">
            {noteData?.code?.datesWords ?? chosenCoupon?.datesWords}
          </dd>
          <dt className="self-center text-neutral-3">Status</dt>
          <dd className="text-neutral-1">
            {codeStatus ? (
              <CouponStatusChip status={codeStatus} />
            ) : (
              (noteData?.code?.statusWords ?? chosenCoupon?.statusWords)
            )}
          </dd>
        </dl>
      ) : null}
      {noteData?.code?.problemWords ? (
        <FormAlert variant="error">{noteData.code.problemWords}</FormAlert>
      ) : null}
      {(noteData?.codeWarnings ?? []).map((warning) => (
        <FormAlert key={warning} variant="warning">
          {warning}
        </FormAlert>
      ))}
      <p className="text-body-5 text-neutral-3">
        {shell.user.role === 'admin' ? (
          <>
            New codes are made in Coupons.{' '}
            <Link
              href="/admin/coupons"
              className="inline-flex h-11 items-center font-medium text-neutral-1 underline underline-offset-4"
            >
              Coupons
            </Link>
          </>
        ) : (
          'Need a new code? Ask an admin.'
        )}
      </p>
    </Section>
  ) : null;

  const dishNotes = new Map((noteData?.dishes ?? []).map((note) => [note.id, note]));
  const dishesSection = use?.dishes ? (
    <Section
      id={`${id}-dishes`}
      title={values.placement === 'MENU_TOP' ? 'Dishes' : 'Dishes (optional)'}
      lead={values.placement === 'MENU_TOP' ? "1 to 6. Sold-out dishes don't show." : 'Up to 4.'}
    >
      <div data-field="dishes" className="space-y-3">
        {values.dishIds.length > 0 ? (
          <ul className="space-y-2">
            {values.dishIds.map((dishId) => {
              const dish = dishes.find((item) => item.id === dishId);
              const note = dishNotes.get(dishId);
              return (
                <li
                  key={dishId}
                  className="flex items-start gap-3 rounded-xl border border-neutral-6 p-3"
                >
                  <DishPlate src={dish?.image ?? null} sizes="48px" className="w-12 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <p className="text-body-4 font-medium text-neutral-1 [overflow-wrap:anywhere]">
                      {dish?.title ?? 'A dish no longer on the menu'}
                    </p>
                    {dish ? (
                      <p className="text-body-5 text-neutral-3">
                        {CUISINE_LABELS[dish.cuisine]} · {formatPrice(dish.priceCents)}
                      </p>
                    ) : null}
                    {note?.goneWords || !dish ? (
                      <p className="mt-1 text-body-5 text-destructive">
                        {note?.goneWords ?? 'No longer on the menu. Remove it to save.'}
                      </p>
                    ) : null}
                    {note?.soldOutWords || (dish && !dish.isAvailable) ? (
                      <p className="mt-1 flex items-start gap-1.5 text-body-5 text-neutral-1">
                        <PackageX
                          className="mt-0.5 size-3.5 shrink-0 text-warning-strong"
                          aria-hidden
                        />
                        {note?.soldOutWords ?? "Sold out today. It won't show until it's back."}
                      </p>
                    ) : null}
                    {note?.sharedWords ? (
                      <p className="mt-1 flex items-start gap-1.5 text-body-5 text-neutral-1">
                        <Info className="mt-0.5 size-3.5 shrink-0 text-neutral-3" aria-hidden />
                        {note.sharedWords}
                      </p>
                    ) : null}
                  </div>
                  {readOnly ? null : (
                    <Button
                      type="button"
                      variant="ghost"
                      size="touch"
                      onClick={() => {
                        set({ dishIds: values.dishIds.filter((item) => item !== dishId) });
                        requestAnimationFrame(() => addDishesRef.current?.focus());
                      }}
                    >
                      Remove<span className="sr-only"> {dish?.title ?? ''}</span>
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        ) : null}
        {readOnly ? null : (
          <>
            <Button
              ref={addDishesRef}
              type="button"
              variant="outline"
              size="touch"
              aria-disabled={values.dishIds.length >= (use?.maxDishes ?? 0) || undefined}
              aria-describedby={described(
                'dishes',
                values.dishIds.length >= (use?.maxDishes ?? 0) && `${id}-dishes-full`,
              )}
              onClick={() => {
                if (values.dishIds.length < (use?.maxDishes ?? 0)) setDishSheet(true);
              }}
            >
              <Plus className="size-4" aria-hidden />
              Add dishes
            </Button>
            {values.dishIds.length >= (use?.maxDishes ?? 0) ? (
              <p id={`${id}-dishes-full`} className={HINT}>
                {values.dishIds.length} of {use?.maxDishes} chosen. Remove one to add another.
              </p>
            ) : null}
          </>
        )}
        {fieldError('dishes')}
      </div>
    </Section>
  ) : null;

  const pictureSection = use?.picture ? (
    <Section id={`${id}-picture`} title="Picture (optional)">
      <PictureField
        values={values}
        set={set}
        error={fields.picture ?? null}
        altError={fields.pictureAlt ?? null}
        readOnly={readOnly}
      />
    </Section>
  ) : null;

  const href = values.buttonOn ? buttonHref(values, dishes) : '';
  const typedProblem =
    values.linkKind === 'path' && values.linkPath.trim()
      ? (() => {
          const parsed = parseSiteLink(values.linkPath.trim());
          return parsed.ok ? null : SITE_LINK_WORDS[parsed.problem](values.linkPath.trim());
        })()
      : null;
  const [pathTouched, setPathTouched] = useState(false);
  const buttonSection = use?.button ? (
    <Section id={`${id}-button`} title="Button (optional)">
      <label className={RADIO_ROW}>
        <input
          type="checkbox"
          className={RADIO}
          checked={values.buttonOn}
          disabled={readOnly}
          onChange={(event) => set({ buttonOn: event.target.checked })}
        />
        Add a button
      </label>
      {values.buttonOn ? (
        <>
          <div data-field="buttonLabel">
            <div className="flex items-baseline justify-between gap-3">
              <label htmlFor={`${id}-button-words`} className={LABEL}>
                Button words
              </label>
              <Counter text={values.buttonLabel} cap={CAMPAIGN_LIMITS.buttonWords} />
            </div>
            <Input
              id={`${id}-button-words`}
              value={values.buttonLabel}
              maxLength={CAMPAIGN_LIMITS.buttonWords + 40}
              readOnly={readOnly}
              aria-invalid={fields.buttonLabel ? true : undefined}
              aria-describedby={described('buttonLabel')}
              onChange={(event) => set({ buttonLabel: event.target.value })}
              className="mt-2 h-12"
            />
            {fieldError('buttonLabel')}
          </div>
          <fieldset data-field="button" disabled={readOnly} aria-describedby={described('button')}>
            <legend className={LABEL}>Where it goes</legend>
            <div className="mt-1">
              {(
                [
                  ['tab', 'A menu tab'],
                  ['dish', 'A dish'],
                  ['page', 'A page on this site'],
                  ['path', 'Type a path'],
                ] as const
              ).map(([kind, words]) => (
                <div key={kind}>
                  <label className={RADIO_ROW}>
                    <input
                      type="radio"
                      name={`${id}-link`}
                      className={RADIO}
                      checked={values.linkKind === kind}
                      onChange={() => set({ linkKind: kind })}
                    />
                    {words}
                  </label>
                  {values.linkKind === kind ? (
                    <div className="pb-2 pl-8">
                      {kind === 'tab' ? (
                        <>
                          <label htmlFor={`${id}-tab`} className="sr-only">
                            Tab
                          </label>
                          <select
                            id={`${id}-tab`}
                            value={values.linkTab}
                            onChange={(event) => set({ linkTab: event.target.value })}
                            className={SELECT}
                          >
                            <option value="KOREAN">Korean</option>
                            <option value="THAI">Thai</option>
                            <option value="VIETNAMESE">Vietnamese</option>
                          </select>
                        </>
                      ) : kind === 'dish' ? (
                        <>
                          <label htmlFor={`${id}-dish`} className="sr-only">
                            Dish
                          </label>
                          <select
                            id={`${id}-dish`}
                            value={values.linkDish}
                            onChange={(event) => set({ linkDish: event.target.value })}
                            className={SELECT}
                          >
                            <option value="">Choose a dish</option>
                            {(['KOREAN', 'THAI', 'VIETNAMESE'] as const).map((cuisine) => (
                              <optgroup key={cuisine} label={CUISINE_LABELS[cuisine]}>
                                {dishes
                                  .filter((dish) => dish.cuisine === cuisine)
                                  .map((dish) => (
                                    <option key={dish.id} value={dish.id}>
                                      {dish.title}
                                      {dish.isAvailable ? '' : ' (sold out today)'}
                                    </option>
                                  ))}
                              </optgroup>
                            ))}
                          </select>
                        </>
                      ) : kind === 'page' ? (
                        <>
                          <label htmlFor={`${id}-page`} className="sr-only">
                            Page
                          </label>
                          <select
                            id={`${id}-page`}
                            value={values.linkPage}
                            onChange={(event) => set({ linkPage: event.target.value })}
                            className={SELECT}
                          >
                            {SITE_PAGES.map((page) => (
                              <option key={page.path} value={page.path}>
                                {page.label}
                              </option>
                            ))}
                          </select>
                        </>
                      ) : (
                        <>
                          <label htmlFor={`${id}-path`} className="sr-only">
                            Path
                          </label>
                          <Input
                            id={`${id}-path`}
                            value={values.linkPath}
                            maxLength={240}
                            aria-invalid={
                              (pathTouched && typedProblem) || fields.button ? true : undefined
                            }
                            aria-describedby={`${id}-path-hint${pathTouched && typedProblem ? ` ${id}-path-error` : ''}`}
                            onChange={(event) => set({ linkPath: event.target.value })}
                            onBlur={() => setPathTouched(true)}
                            className="mt-2 h-12 text-body-4"
                          />
                          <p id={`${id}-path-hint`} className={HINT}>
                            Starts with a single /, like /menu?cuisine=thai.
                          </p>
                          {pathTouched && typedProblem && !fields.button ? (
                            <FieldError id={`${id}-path-error`}>{typedProblem}</FieldError>
                          ) : null}
                        </>
                      )}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
            {fieldError('button')}
          </fieldset>
          {href && !typedProblem ? (
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-body-5 text-neutral-3">
              <LinkIcon className="size-3.5" aria-hidden />
              Goes to {href}
              {isSitePath(href) ? (
                <a
                  href={href}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-11 items-center font-medium text-neutral-1 underline underline-offset-4"
                >
                  Check the page
                </a>
              ) : null}
            </p>
          ) : null}
        </>
      ) : null}
    </Section>
  ) : null;

  // ---------------------------------------------------------------- schedule

  const schedule = current?.schedule;
  const closing = values.startDate ? closingTimeOn(values.startDate, openingHours, timeZone) : null;
  const presetFrom = values.startKind === 'keep' && schedule?.start ? schedule.start : null;
  const baseDate = presetFrom?.date ?? values.startDate;
  const baseTime = presetFrom?.time ?? values.startTime;
  const preset = (days: number) => {
    if (!baseDate || !baseTime) return;
    const moved = addStoreDays(baseDate, baseTime, days, timeZone);
    if (!moved.ok) return;
    const wall = toStoreWall(moved.at, timeZone);
    changeSide('end', { endDate: wall.date, endTime: wall.time, endFold: '' });
  };
  const closedWords =
    values.startDate && !closing
      ? `Foodz is closed on ${new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(`${values.startDate}T12:00:00Z`))}.`
      : null;
  const problem = noteData?.scheduleProblem ?? null;
  // Which side's time happens twice is read here, from the form itself (M3, S6).
  const repeated = readOnly ? [] : repeatedTimes(values, timeZone);
  const zoneWords =
    values.startKind === 'at' ? zoneLine(values.startDate, values.startTime, timeZone) : null;
  const dateInput = (
    which: 'start' | 'end',
    part: 'Date' | 'Time',
    value: string,
    onChange: (value: string) => void,
  ) => (
    <div>
      <label
        htmlFor={`${id}-${which}-${part}`}
        className="block text-body-5 font-medium text-neutral-2"
      >
        {which === 'start' ? 'Start' : 'End'} {part.toLowerCase()} (Boston time)
      </label>
      <Input
        id={`${id}-${which}-${part}`}
        type={part === 'Date' ? 'date' : 'time'}
        step={part === 'Time' ? 60 : undefined}
        value={value}
        readOnly={readOnly}
        aria-invalid={fields[which] ? true : undefined}
        aria-describedby={described(which)}
        onChange={(event) => onChange(event.target.value)}
        className="mt-1.5 h-12"
      />
    </div>
  );

  const scheduleSection = (
    <Section id={`${id}-schedule`} title="Schedule" lead="Times are Boston time.">
      <fieldset data-field="start" disabled={readOnly}>
        <legend className={LABEL}>Start</legend>
        {values.startKind === 'keep' && schedule ? (
          <div className="mt-2">
            <p className="flex items-center gap-2 text-body-4 text-neutral-1">
              <Lock className="size-4 text-neutral-3" aria-hidden />
              {schedule.summaryWords.split(' → ')[0]
                ? `Started ${schedule.summaryWords.split(' → ')[0]}`
                : 'Started'}
            </p>
            {schedule.startLockedWords ? <p className={HINT}>{schedule.startLockedWords}</p> : null}
          </div>
        ) : (
          <>
            <div className="mt-1">
              <label className={RADIO_ROW}>
                <input
                  type="radio"
                  name={`${id}-start`}
                  className={RADIO}
                  checked={values.startKind === 'now'}
                  onChange={() => set({ startKind: 'now' })}
                />
                Now
              </label>
              <label className={RADIO_ROW}>
                <input
                  type="radio"
                  name={`${id}-start`}
                  className={RADIO}
                  checked={values.startKind === 'at'}
                  onChange={() => set({ startKind: 'at' })}
                />
                At a date and time
              </label>
            </div>
            {values.startKind === 'at' ? (
              <div className="mt-2 grid max-w-md grid-cols-2 gap-3">
                {dateInput('start', 'Date', values.startDate, (value) =>
                  changeSide('start', { startDate: value, startFold: '' }),
                )}
                {dateInput('start', 'Time', values.startTime, (value) =>
                  changeSide('start', { startTime: value, startFold: '' }),
                )}
              </div>
            ) : null}
          </>
        )}
        {fieldError('start')}
      </fieldset>
      <fieldset data-field="end" disabled={readOnly}>
        <legend className={LABEL}>End</legend>
        <div className="mt-2 grid max-w-md grid-cols-2 gap-3">
          {dateInput('end', 'Date', values.endDate, (value) =>
            changeSide('end', { endDate: value, endFold: '' }),
          )}
          {dateInput('end', 'Time', values.endTime, (value) =>
            changeSide('end', { endTime: value, endFold: '' }),
          )}
        </div>
        {readOnly ? null : (
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="touch"
              aria-disabled={!closing || undefined}
              aria-describedby={closedWords ? `${id}-closed` : undefined}
              onClick={() => {
                if (closing) {
                  changeSide('end', { endDate: closing.date, endTime: closing.time, endFold: '' });
                }
              }}
            >
              At closing time
            </Button>
            <Button type="button" variant="outline" size="touch" onClick={() => preset(7)}>
              In 7 days
            </Button>
            <Button type="button" variant="outline" size="touch" onClick={() => preset(30)}>
              In 30 days
            </Button>
          </div>
        )}
        {closedWords ? (
          <p id={`${id}-closed`} className={HINT}>
            {closedWords}
          </p>
        ) : null}
        {values.startKind === 'keep' ? (
          <p className={HINT}>To end it now, use End now at the top.</p>
        ) : null}
        {fieldError('end')}
      </fieldset>
      {repeated.map((twice) => {
        const field = twice.side === 'start' ? 'startFold' : 'endFold';
        return (
          <fieldset key={twice.side} data-field={twice.side}>
            <legend className="text-body-4 font-medium text-neutral-1">{twice.legend}</legend>
            <div className="mt-1">
              {twice.choices.map((choice) => (
                <label key={choice.fold} className={RADIO_ROW}>
                  <input
                    type="radio"
                    name={`${id}-${twice.side}-fold`}
                    className={RADIO}
                    checked={values[field] === choice.fold}
                    onChange={() => set({ [field]: choice.fold })}
                  />
                  {choice.words}
                </label>
              ))}
            </div>
          </fieldset>
        );
      })}
      {problem && problem.code !== 'TIME_AMBIGUOUS' ? (
        <FormAlert variant="error">{problem.words}</FormAlert>
      ) : null}
      <p className="flex items-start gap-2 rounded-xl bg-neutral-7 p-4 text-body-4 text-neutral-1">
        <CalendarRange className="mt-0.5 size-4 shrink-0 text-neutral-3" aria-hidden />
        {noteData?.summaryWords ??
          schedule?.summaryWords ??
          'No schedule yet. A draft doesn’t need one.'}
      </p>
      {zoneWords ? (
        <p className="flex gap-2 text-body-5 text-neutral-3">
          <Globe className="mt-0.5 size-4 shrink-0" aria-hidden />
          {zoneWords}
        </p>
      ) : null}
    </Section>
  );

  // ---------------------------------------------------------------- order

  const orderItems = noteData?.order?.items ?? [];
  const orderIds =
    values.order ?? orderItems.map((item) => (item.isThis && !campaignId ? NEW_ID : item.id));
  const orderSection =
    noteData?.order && values.placement && orderItems.length > 1 ? (
      <Section
        id={`${id}-order`}
        title={ORDER_TITLES[values.placement]}
        lead={noteData.order.leadWords}
      >
        <ol ref={orderListRef} className="space-y-2">
          {orderIds.map((itemId, index) => {
            const item = orderItems.find(
              (entry) => entry.id === itemId || (itemId === NEW_ID && entry.isThis),
            );
            if (!item) return null;
            const isThis = item.isThis;
            const move = (by: number) => {
              const next = [...orderIds];
              const to = index + by;
              if (to < 0 || to >= next.length) return;
              [next[index], next[to]] = [next[to] ?? '', next[index] ?? ''];
              const rows = orderListRef.current?.querySelectorAll('[data-flip-id]');
              orderMove.current = {
                state: rows && !prefersReducedMotion() ? Flip.getState(rows) : null,
                moved: itemId,
              };
              set({ order: next });
              announce(movedWords(item.title || 'This campaign', to + 1, next.length));
            };
            return (
              <li
                key={item.id || NEW_ID}
                data-flip-id={itemId}
                className={cn(
                  'flex items-center gap-3 rounded-xl p-3',
                  isThis ? 'border-2 border-brand-strong' : 'border border-neutral-6',
                )}
              >
                <span className="w-6 text-body-4 font-semibold text-neutral-1 tabular-nums">
                  {index + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-body-4 text-neutral-1 [overflow-wrap:anywhere]">
                    {isThis ? (
                      <>
                        {values.title || 'This campaign'}
                        <span className="inline-flex h-6 items-center rounded-md bg-neutral-7 px-2 text-caption font-medium">
                          This campaign
                        </span>
                      </>
                    ) : (
                      <Link
                        href={campaignHref(item.id)}
                        className="underline-offset-4 hover:underline"
                      >
                        {item.title}
                      </Link>
                    )}
                  </p>
                  <p className="text-body-5 text-neutral-3">{item.metaWords}</p>
                </div>
                {isThis && !readOnly ? (
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="icon-touch"
                      aria-label={`Move ${values.title || 'this campaign'} up`}
                      aria-disabled={index === 0 || undefined}
                      className={ARROW_CLASS}
                      onClick={() => move(-1)}
                    >
                      <ArrowUp className="size-5" aria-hidden />
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon-touch"
                      aria-label={`Move ${values.title || 'this campaign'} down`}
                      aria-disabled={index === orderIds.length - 1 || undefined}
                      className={ARROW_CLASS}
                      onClick={() => move(1)}
                    >
                      <ArrowDown className="size-5" aria-hidden />
                    </Button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ol>
        {(noteData.overlaps ?? []).map((line) => (
          <FormAlert key={line} variant="info">
            {line}
          </FormAlert>
        ))}
      </Section>
    ) : null;

  // ---------------------------------------------------------------- the save bar

  const saveBar =
    readOnly || view === 'history' ? null : (
      <div className="sticky bottom-0 z-20 -mx-4 mt-8 flex flex-wrap items-center gap-3 border-t border-neutral-6 bg-white px-4 py-3 shadow-raised lg:-mx-6 lg:px-6">
        <p className="hidden text-body-5 text-neutral-3 md:block" aria-live="off">
          {slow
            ? pendingLabel
            : dirty
              ? 'Unsaved changes'
              : version
                ? `All changes saved · v${version}`
                : ''}
          {save === 'save-live' ? ' · Saving changes the site at once.' : ''}
        </p>
        <div
          className={cn(
            'ml-auto grid w-full gap-2 md:flex md:w-auto',
            isNew || save === 'draft-or-publish' ? 'grid-cols-2' : 'grid-cols-1',
          )}
        >
          {isNew || save === 'draft-or-publish' ? (
            <SubmitButton
              type="button"
              variant="outline"
              size="kitchen"
              pending={pending === 'draft'}
              pendingLabel="Saving…"
              onClick={() => void submit('draft')}
            >
              Save draft
            </SubmitButton>
          ) : null}
          <SubmitButton
            type="button"
            size="kitchen"
            pending={pending !== null && pending !== 'draft'}
            pendingLabel={primary.pending}
            blocked={!isNew && !dirty && !conflict}
            aria-describedby={!isNew && !dirty && !conflict ? `${id}-nothing` : undefined}
            onClick={() => void submit(primary.mode, conflict?.latest?.version)}
          >
            {conflict ? 'Save again' : primary.label}
          </SubmitButton>
        </div>
        {!isNew && !dirty && !conflict ? (
          <p
            id={`${id}-nothing`}
            className="w-full text-body-5 text-neutral-3 md:w-auto md:text-right"
          >
            No changes to save.
          </p>
        ) : null}
      </div>
    );

  // ---------------------------------------------------------------- the frame

  const formBlock = (
    <form
      ref={formRef}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit(primary.mode);
      }}
      className="space-y-6"
    >
      {problems && problems.list.length > 0 ? (
        <div ref={summaryRef}>
          <FormAlert variant="error">
            <h2 className="text-body-4 font-semibold">
              {problems.list.length === 1
                ? 'Fix 1 thing to save'
                : `Fix ${problems.list.length} things to save`}
            </h2>
            <ul className="mt-1 space-y-1">
              {problems.list.map((item) => (
                <li key={item.field}>
                  <a
                    href={`#${id}-${item.field}`}
                    className="underline underline-offset-4"
                    onClick={(event) => {
                      event.preventDefault();
                      focusProblem(item.field);
                    }}
                  >
                    {item.label}: {item.words}
                  </a>
                </li>
              ))}
            </ul>
          </FormAlert>
        </div>
      ) : null}
      {formAlert ? <FormAlert variant="error">{formAlert}</FormAlert> : null}
      {restoreNote ? (
        <div ref={restoreRef} tabIndex={-1} className="outline-none">
          <FormAlert variant="info">
            {restoreNote.words}
            {restoreNote.lines.map((line) => (
              <span key={line} className="block">
                {line}
              </span>
            ))}
          </FormAlert>
        </div>
      ) : null}
      {placementNote ? <FormAlert variant="info">{placementNote}</FormAlert> : null}
      {placementSection}
      {values.placement ? (
        <>
          {wordsSection}
          {codeSection}
          {dishesSection}
          {pictureSection}
          {buttonSection}
          {scheduleSection}
          {orderSection}
        </>
      ) : (
        <p className="text-body-4 text-neutral-3">Choose where it shows to start.</p>
      )}
    </form>
  );

  const previewLines = [
    ...(noteData?.slideWords ? [noteData.slideWords] : []),
    ...(noteData?.barNoteWords ? [noteData.barNoteWords] : []),
  ];
  const preview = (
    <CampaignPreview
      placement={values.placement}
      banner={banner}
      startsAt={startsAt}
      endsAt={endsAt}
      timeZone={timeZone}
      lines={previewLines}
    />
  );

  const conflictAlert = conflict ? (
    <div ref={conflictRef} tabIndex={-1} className="outline-none">
      <FormAlert
        variant="error"
        action={
          <>
            <Button
              type="button"
              variant="outline"
              size="touch"
              className="bg-white"
              aria-expanded={compareOpen}
              aria-controls={`${id}-compare`}
              onClick={() => setCompareOpen((open) => !open)}
            >
              Compare
            </Button>
            <Button type="button" variant="ghost" size="touch" onClick={() => void discardMine()}>
              Discard mine and load theirs
            </Button>
          </>
        }
      >
        {conflict.words}
      </FormAlert>
      {compareOpen ? (
        <dl id={`${id}-compare`} className="mt-3 space-y-3 rounded-xl bg-neutral-7 p-4 text-body-5">
          {(conflict.latest?.changes ?? []).length === 0 ? (
            <p>No differences from now.</p>
          ) : (
            conflict.latest?.changes.map((change) => (
              <div key={change.label}>
                <dt className="font-medium text-neutral-1">{change.label}</dt>
                <dd className="text-neutral-2 [overflow-wrap:anywhere]">Theirs: {change.theirs}</dd>
                <dd className="text-neutral-2 [overflow-wrap:anywhere]">Yours: {change.yours}</dd>
              </div>
            ))
          )}
        </dl>
      ) : null}
    </div>
  ) : null;

  return (
    <AdminPage title="Campaigns" titleAs="p">
      <div className="mx-auto w-full max-w-[1440px] px-4 pb-28 lg:px-6">
        <div className="pt-6">
          <Button asChild variant="ghost" size="touch" className="-ml-3 text-neutral-1">
            <Link href={backHref()}>
              <ArrowLeft className="size-5" aria-hidden />
              Back to campaigns
            </Link>
          </Button>
        </div>
        <header className="mt-4 flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <h1
                ref={headingRef}
                tabIndex={-1}
                className="font-heading text-title-1 text-neutral-2 outline-none [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring focus-visible:outline-solid xl:text-h4"
              >
                {title}
              </h1>
              {current ? (
                <>
                  {/* Read with its words on the next row, as one phrase. */}
                  <span aria-hidden className="contents">
                    <CampaignStatusChip status={current.status} />
                  </span>
                  <PlacementChip placement={current.placement} words={current.placementWords} />
                </>
              ) : null}
            </div>
            {current ? (
              <>
                <div className="mt-2 text-body-5 text-neutral-1">
                  <p>
                    {current.statusWords !== CAMPAIGN_STATUS_LABELS[current.status] ? (
                      <span aria-hidden>{current.statusWords}</span>
                    ) : null}
                    <span className="sr-only">{current.statusSpoken}</span>
                  </p>
                  <ShowingLine showing={current.showing} className="mt-1" />
                  <PartHiddenLines parts={current.partHidden} className="mt-1" />
                </div>
                <p className="mt-1 text-body-5 text-neutral-3">{current.versionLineWords}</p>
                {current.status === 'ended' ? (
                  <p className="mt-2 flex items-center gap-2 text-body-5 text-neutral-3">
                    <Info className="size-4" aria-hidden />
                    It has ended. Duplicate it to run it again.
                  </p>
                ) : null}
              </>
            ) : null}
          </div>
          {headerActions}
        </header>
        {current && ref ? (
          <UndoStrip
            undo={current.undo ?? answeredUndo}
            words={
              (current.undo ?? answeredUndo)?.step === 'end'
                ? 'Ended just now.'
                : 'Paused just now.'
            }
            buttonLabel={(current.undo ?? answeredUndo)?.step === 'end' ? 'Undo end' : 'Undo pause'}
            onUndo={(eventId) => quick.undo(ref, eventId)}
            onGone={focusFirstAction}
          />
        ) : null}
        {othersSaved || wentLive ? (
          <div className="mt-4 space-y-2">
            {othersSaved ? (
              <Banner variant="info" icon={Info}>
                {othersSaved}
              </Banner>
            ) : null}
            {wentLive ? (
              <Banner variant="info" icon={Info}>
                {wentLive}
              </Banner>
            ) : null}
          </div>
        ) : null}
        {current ? (
          <nav
            aria-label="Campaign sections"
            className="mt-6 flex gap-1 overflow-x-auto border-b border-neutral-6"
          >
            {(['campaign', 'history'] as const).map((section) => {
              const isCurrent = section === view;
              return (
                <Link
                  key={section}
                  href={campaignHref(current.id, section)}
                  scroll={false}
                  prefetch={false}
                  aria-current={isCurrent ? 'page' : undefined}
                  onClick={() => {
                    if (!isCurrent) arriveAt(section);
                  }}
                  className={cn(
                    'relative inline-flex h-12 shrink-0 items-center px-3 text-body-5 font-medium text-neutral-3 hover:text-neutral-1 focus-visible:-outline-offset-2',
                    isCurrent &&
                      'text-neutral-1 after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-brand-strong',
                  )}
                >
                  {section === 'campaign' ? 'Campaign' : 'History'}
                </Link>
              );
            })}
          </nav>
        ) : null}
        {view === 'history' && current ? (
          <div className="mt-6">
            <CampaignHistory
              campaignId={current.id}
              initial={history}
              enabled={!ended}
              dirty={dirty}
              onRestore={(request) => {
                if (dirty) setRestoreAsk(request);
                else restore(request);
              }}
            />
          </div>
        ) : (
          <div className="mt-6 space-y-6">
            {conflictAlert}
            {wide ? (
              <div className="grid grid-cols-[minmax(0,1fr)_560px] items-start gap-8">
                {formBlock}
                <div className="sticky top-[4.5rem] max-h-[calc(100dvh-4.5rem-5.5rem)] overflow-y-auto">
                  {preview}
                </div>
              </div>
            ) : (
              <div>
                <div
                  role="tablist"
                  aria-label="Builder"
                  className="grid grid-cols-2 border-b border-neutral-6"
                >
                  {(['edit', 'preview'] as const).map((item) => (
                    <button
                      key={item}
                      type="button"
                      role="tab"
                      id={`${id}-tab-${item}`}
                      aria-selected={tab === item}
                      aria-controls={`${id}-panel-${item}`}
                      tabIndex={tab === item ? 0 : -1}
                      onClick={() => setTab(item)}
                      onKeyDown={(event) => {
                        if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
                          const next = item === 'edit' ? 'preview' : 'edit';
                          setTab(next);
                          document.getElementById(`${id}-tab-${next}`)?.focus();
                        }
                      }}
                      className={cn(
                        'relative h-12 text-body-4 font-medium focus-visible:-outline-offset-2',
                        tab === item
                          ? 'text-neutral-1 after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-brand-strong'
                          : 'text-neutral-3',
                      )}
                    >
                      {item === 'edit' ? 'Edit' : 'Preview'}
                    </button>
                  ))}
                </div>
                <div
                  role="tabpanel"
                  id={`${id}-panel-edit`}
                  aria-labelledby={`${id}-tab-edit`}
                  hidden={tab !== 'edit'}
                  className="pt-6"
                >
                  {formBlock}
                </div>
                <div
                  role="tabpanel"
                  id={`${id}-panel-preview`}
                  aria-labelledby={`${id}-tab-preview`}
                  hidden={tab !== 'preview'}
                  className="pt-6"
                >
                  {tab === 'preview' ? preview : null}
                </div>
              </div>
            )}
          </div>
        )}
        {saveBar}
      </div>
      {quick.dialogs}
      {use?.dishes ? (
        <DishSheet
          open={dishSheet}
          dishes={dishes}
          chosen={values.dishIds}
          max={use.maxDishes}
          onClose={(next) => {
            setDishSheet(false);
            if (next) set({ dishIds: next.slice(0, use.maxDishes) });
            requestAnimationFrame(() => addDishesRef.current?.focus());
          }}
        />
      ) : null}
      <AlertDialog
        open={leaveTo !== null}
        onOpenChange={(open) => (open ? undefined : setLeaveTo(null))}
      >
        <AlertDialogContent>
          <AlertDialogTitle>Leave without saving?</AlertDialogTitle>
          <AlertDialogDescription>
            {isNew
              ? 'Your changes to this new campaign will be lost.'
              : `Your changes to ${current?.content.title ?? 'this campaign'} will be lost.`}
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel variant="default">Stay</AlertDialogCancel>
            <Button
              type="button"
              variant="outline"
              size="touch"
              onClick={() => {
                const to = leaveTo;
                setSaved(values);
                setLeaveTo(null);
                if (to && isSitePath(to)) router.push(to);
              }}
            >
              Leave
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        open={restoreAsk !== null}
        onOpenChange={(open) => (open ? undefined : setRestoreAsk(null))}
      >
        <AlertDialogContent>
          <AlertDialogTitle>
            Replace your unsaved changes with v{restoreAsk?.version}&apos;s words and dishes?
          </AlertDialogTitle>
          <AlertDialogDescription className="sr-only">
            Restoring fills the form with that version as unsaved changes.
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep my changes</AlertDialogCancel>
            <Button
              type="button"
              size="touch"
              onClick={() => {
                const request = restoreAsk;
                setRestoreAsk(null);
                if (request) restore(request);
              }}
            >
              Replace
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AdminPage>
  );
}

const quoted = (value: unknown) => (typeof value === 'string' && value ? `'${value}'` : 'None');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Theirs and yours per changed field, from the refusal's latest content. */
function compareWith(latest: Record<string, unknown>, mine: BuilderValues) {
  const changes: { label: string; theirs: string; yours: string }[] = [];
  if (typeof latest.title === 'string' && latest.title !== mine.title) {
    changes.push({ label: 'Title', theirs: quoted(latest.title), yours: quoted(mine.title) });
  }
  const theirSubtitle = typeof latest.subtitle === 'string' ? latest.subtitle : '';
  if (theirSubtitle !== mine.subtitle) {
    changes.push({
      label: 'Subtitle',
      theirs: quoted(theirSubtitle),
      yours: quoted(mine.subtitle),
    });
  }
  const theirDishes = Array.isArray(latest.dishIds) ? latest.dishIds.join(',') : '';
  if (theirDishes !== mine.dishIds.join(',')) {
    changes.push({
      label: 'Dishes',
      theirs: `${Array.isArray(latest.dishIds) ? latest.dishIds.length : 0} dishes`,
      yours: `${mine.dishIds.length} dishes`,
    });
  }
  const theirCode = typeof latest.couponId === 'string' ? latest.couponId : '';
  if (theirCode !== mine.couponId) {
    changes.push({
      label: 'Code',
      theirs: theirCode ? 'A code' : 'No code',
      yours: mine.couponId ? 'A code' : 'No code',
    });
  }
  return changes;
}
