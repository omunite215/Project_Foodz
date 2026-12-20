'use client';

import { useForm, useStore } from '@tanstack/react-form';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  CircleCheck,
  Copy,
  ExternalLink,
  Info,
  Lock,
  Plus,
  TriangleAlert,
  X,
} from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import type { Cuisine } from '@/server/db/enums';
import { saveDishAction } from '@/server/modules/dishes/actions';
import {
  DISH_LIMITS,
  type DishEditorView,
  type DishFormContext,
  type DishImpact,
  type DishProblem,
  type DishUndo,
  type FieldCheck,
  type SaveDishMode,
} from '@/server/modules/dishes/schema';
import { UNDO_STRIP_WORDS } from '@/server/modules/dishes/text';
import { codePoints } from '@/server/modules/promotions/text-input';
import { AdminPage } from '@/components/admin/admin-page';
import { showBoardNotice } from '@/components/admin/board-notices';
import { useStaffShell } from '@/components/admin/staff-shell-context';
import { FormAlert } from '@/components/forms/form-alert';
import { SubmitButton } from '@/components/forms/submit-button';
import { UndoStrip } from '@/components/promotions/campaign-actions';
import { Input, Textarea } from '@/components/promotions/fields';
import { READ_ONLY_LOOK } from '@/components/promotions/read-only-look';
import { undoDeadline, undoDeadlineFrom } from '@/components/promotions/server-time';
import { type PhotoTile, usePhotoUploads } from '@/components/support/photo-tiles';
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
import { counterOf } from '@/lib/admin/campaign-form';
import {
  buildSave,
  type DishValues,
  EMPTY_DISH,
  type FormProblem,
  newPhotoItem,
  problemOf,
  sameValues,
  serverProblems,
  valuesOf,
  withTitle,
} from '@/lib/admin/menu-form';
import { failureWords, parsePriceCents, priceFieldText, tagWarning } from '@/lib/admin/menu-text';
import { dishHref, dishSiteHref, MENU_CUISINES, MENU_PATH, TAG_LABELS } from '@/lib/admin/menu-url';
import { announce } from '@/lib/announce';
import { addressFromName } from '@/lib/dish-address';
import { CUISINE_LABELS, formatPrice } from '@/lib/format';
import { isSitePath } from '@/lib/navigation';
import { previousRoute } from '@/lib/route-memory';
import { markSessionEnded, useSessionEnded } from '@/lib/session-ended';
import { useOnline } from '@/lib/use-online';
import { cn } from '@/lib/utils';
import { DishStateChip, FlagLines, SoldOutChip } from './chips';
import { type DishRef, READ_ONLY_WORDS, useDishActions } from './dish-actions';
import { type DishMenuAction, DishRowMenu, dishMenuItems } from './dish-row-menu';
import { MENU_PHOTO_WORDS, PhotoSection } from './photo-section';
import { checkAddress, checkName, menuKeys, readImpact, signedOutError, useDish } from './queries';

/*
 * The dish editor (F12.5 design 3): a new dish or a saved one, its header with the state and the
 * actions on the saved dish, the form's sections as cards, and the save bar. The form keeps what
 * was typed through every refusal, conflict, offline moment and timeout; nothing is saved until
 * every field passes, and focus goes to the first problem.
 */

const CARD = 'rounded-2xl border border-neutral-6 bg-white p-5 md:p-6';
const H2 = 'text-body-3 font-semibold text-neutral-1';
const LABEL = 'block text-body-4 font-medium text-neutral-1';
const HINT = 'mt-1 text-body-5 text-neutral-3';
const TICK_ROW = 'flex min-h-12 items-center gap-3 text-body-4 text-neutral-1';
const TICK = 'size-5 shrink-0 accent-brand-strong';

const newKey = () => crypto.randomUUID();

const describedBy = (...ids: (string | false | null | undefined)[]) =>
  ids.filter(Boolean).join(' ') || undefined;

/** "Back to the menu" returns to the list's last address (F6's route memory). */
function backHref(): Route {
  const previous = previousRoute();
  return previous && /^\/admin\/menu(\?|$)/.test(previous) && isSitePath(previous)
    ? previous
    : MENU_PATH;
}

function Counter({ value, cap }: { value: string; cap: number }) {
  const counter = counterOf(value, cap);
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

/** A live check's line under its field: "/menu/japchae is free." or the refusal with its link. */
function CheckLine({ id, check }: { id: string; check: FieldCheck | null }) {
  if (!check) return null;
  if (check.ok) {
    return check.words ? (
      <p id={id} className="mt-1 flex gap-1.5 text-body-5 text-neutral-1">
        <CircleCheck className="mt-0.5 size-4 shrink-0 text-brand-strong" aria-hidden />
        {check.words}
      </p>
    ) : null;
  }
  const { problem } = check;
  return (
    <p id={id} className="mt-1 text-body-5 font-medium text-destructive">
      {problem.words}{' '}
      {problem.link ? (
        <Link
          href={dishHref(problem.link.dishId)}
          className="inline-flex min-h-11 items-center text-neutral-1 underline underline-offset-4"
        >
          Open {problem.link.title}
        </Link>
      ) : null}
    </p>
  );
}

/** Name and address are checked 500 ms after typing stops (design 3.3). */
function useFieldCheck(
  value: string,
  dishId: string | null,
  read: typeof checkName,
  enabled: boolean,
  minLength: number,
) {
  const [check, setCheck] = useState<{ value: string; result: FieldCheck } | null>(null);
  useEffect(() => {
    if (!enabled || codePoints(value.trim()) < minLength) return undefined;
    const controller = new AbortController();
    const run = async () => {
      const outcome = await read(value.trim(), dishId, controller.signal);
      if (outcome.ok) setCheck({ value, result: outcome.data });
    };
    const timer = setTimeout(() => void run(), 500);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [value, dishId, read, enabled, minLength]);
  return check && check.value === value ? check.result : null;
}

const problemsOfCheck = (check: FieldCheck | null): DishProblem | null =>
  check && !check.ok ? check.problem : null;

// ------------------------------------------------------------------ the editor

export interface DishEditorProps {
  initial: DishEditorView | null;
  context: DishFormContext;
}

export function DishEditor({ initial, context }: DishEditorProps) {
  return initial ? (
    <SavedEditor initial={initial} context={context} />
  ) : (
    <Editor current={null} context={context} />
  );
}

function SavedEditor({ initial, context }: { initial: DishEditorView; context: DishFormContext }) {
  const ended = useSessionEnded();
  const dish = useDish(initial, !ended);
  if (signedOutError(dish.error) && !ended) markSessionEnded();
  return <Editor current={dish.data ?? initial} context={context} refetch={() => dish.refetch()} />;
}

function Editor({
  current,
  context,
  refetch,
}: {
  current: DishEditorView | null;
  context: DishFormContext;
  refetch?: () => Promise<{ data?: DishEditorView }>;
}) {
  const id = useId();
  const shell = useStaffShell();
  const router = useRouter();
  const queryClient = useQueryClient();
  const online = useOnline();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const conflictRef = useRef<HTMLDivElement>(null);
  const firstActionRef = useRef<HTMLButtonElement>(null);

  const isNew = current === null;
  const admin = shell.user.role === 'admin';
  const readOnly = shell.readOnly || context.readOnly || (current?.actions.readOnly ?? false);
  const [dishId, setDishId] = useState(current?.id ?? null);
  const [version, setVersion] = useState(current?.version ?? null);
  const [initialValues] = useState<DishValues>(() => (current ? valuesOf(current) : EMPTY_DISH));
  const [saved, setSaved] = useState<DishValues>(initialValues);
  const form = useForm({ defaultValues: initialValues });
  const values = useStore(form.store, (state) => state.values);
  const [problems, setProblems] = useState<FormProblem[] | null>(null);
  /** A field's problem goes once she changes that field; the rest stay until the next save. */
  const settle = (keys: readonly string[]) =>
    setProblems((list) => {
      if (!list) return list;
      const left = list.filter(
        (problem) =>
          !keys.some((key) => problem.field === key || problem.field.startsWith(`${key}.`)),
      );
      return left.length === list.length ? list : left;
    });
  const set = (patch: Partial<DishValues>) => {
    settle(Object.keys(patch));
    form.reset({ ...form.state.values, ...patch }, { keepDefaultValues: true });
  };
  const replaceValues = (next: DishValues) => form.reset(next, { keepDefaultValues: true });
  const [problemsFor, setProblemsFor] = useState<'save' | 'put-on'>('save');
  const [formAlert, setFormAlert] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{ words: string; version: number | null } | null>(null);
  const [pending, setPending] = useState<SaveDishMode | null>(null);
  const [leaveTo, setLeaveTo] = useState<string | null>(null);
  const [answeredUndo, setAnsweredUndo] = useState<DishUndo | null>(null);
  const [categoryImpact, setCategoryImpact] = useState<DishImpact | null>(null);
  const [specialError, setSpecialError] = useState<string | null>(null);
  const [newFlavor, setNewFlavor] = useState('');
  const [flavorError, setFlavorError] = useState<string | null>(null);
  const [copyFrom, setCopyFrom] = useState('');
  const [copyNote, setCopyNote] = useState<string | null>(null);
  const [waitedLong, setWaitedLong] = useState(false);
  const keyRef = useRef(newKey());
  const ownChange = useRef(false);

  const priceInForm = isNew || current?.state === 'draft' || !current?.priceLocked;
  const dirty = !sameValues(values, saved);
  const fields: Record<string, string> = Object.fromEntries(
    (problems ?? []).map((problem) => [problem.field, problem.words]),
  );
  const title = current?.title ?? (values.title.trim() || 'New dish');

  // ---------------------------------------------------------------- uploads
  const uploads = usePhotoUploads({
    purpose: 'MENU_IMAGE',
    max: DISH_LIMITS.photosMax * 2,
    maxBytes: 8 * 1024 * 1024,
    words: MENU_PHOTO_WORDS,
  });
  // A checked cut-out joins the photos as a card; a cropped circle waits for "Use the circle".
  // Only new tiles matter here; the photos already placed are read as they are.
  const placeReadyTiles = useEffectEvent((tiles: readonly PhotoTile[]) => {
    const placed = new Set(
      values.photos.flatMap((photo) => (photo.tileKey ? [photo.tileKey] : [])),
    );
    const fresh = tiles.filter(
      (tile) =>
        tile.state.kind === 'ready' &&
        !tile.state.croppedFrom &&
        tile.uploadId &&
        !placed.has(tile.key),
    );
    if (fresh.length === 0) return;
    set({
      photos: [
        ...form.state.values.photos,
        ...fresh.map((tile) =>
          newPhotoItem({
            key: tile.key,
            uploadId: tile.uploadId ?? '',
            url: tile.state.kind === 'ready' ? tile.state.url : null,
            soft: tile.state.kind === 'ready' ? tile.state.soft : false,
          }),
        ),
      ],
    });
  });
  useEffect(() => {
    // The upload queue is a store outside React: a tile turning ready is only seen here.
    // oxlint-disable-next-line react/set-state-in-effect
    placeReadyTiles(uploads.tiles);
  }, [uploads.tiles]);
  const useCircle = (tile: PhotoTile) => {
    if (tile.state.kind !== 'ready' || !tile.uploadId) return;
    set({
      photos: [
        ...form.state.values.photos,
        newPhotoItem({
          key: tile.key,
          uploadId: tile.uploadId,
          url: tile.state.url,
          soft: tile.state.soft,
          circle: true,
        }),
      ],
    });
    announce('The circle is added to the photos.');
  };
  const waitingPhotos = uploads.pendingCount;
  // Nothing waiting: the next wait starts its 30 s again.
  if (waitingPhotos === 0 && waitedLong) setWaitedLong(false);
  useEffect(() => {
    if (waitingPhotos === 0) return undefined;
    const timer = setTimeout(() => setWaitedLong(true), 30_000);
    return () => clearTimeout(timer);
  }, [waitingPhotos]);

  // ---------------------------------------------------------------- live checks
  const slugEditable = isNew || current?.state === 'draft';
  const nameCheck = useFieldCheck(
    values.title,
    dishId,
    checkName,
    !readOnly && values.title !== saved.title,
    DISH_LIMITS.nameMin,
  );
  const addressCheck = useFieldCheck(
    values.slug,
    dishId,
    checkAddress,
    !readOnly && slugEditable && values.slug !== saved.slug,
    DISH_LIMITS.slugMin,
  );

  // ---------------------------------------------------------------- a fresh read of the dish
  // After her own action (hide, put back, a price change) the header follows and the saved
  // version moves with it; a form with nothing typed takes the fresh values too.
  // Only a new read matters; whether she has typed is read as it is then.
  const lastSeen = useRef(current);
  const takeFreshRead = useEffectEvent((fresh: DishEditorView) => {
    if (!ownChange.current) return;
    ownChange.current = false;
    setVersion(fresh.version);
    if (!dirty) {
      const next = valuesOf(fresh);
      replaceValues(next);
      setSaved(next);
    }
  });
  useEffect(() => {
    if (!current || current === lastSeen.current) return;
    lastSeen.current = current;
    takeFreshRead(current);
  }, [current]);

  // ---------------------------------------------------------------- leaving (A123.5)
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

  // ---------------------------------------------------------------- the header's actions
  const ref: DishRef | null = current
    ? {
        id: current.id,
        title: current.title,
        slug: current.slug,
        cuisine: current.cuisine,
        state: current.state,
        version: version ?? current.version,
        priceCents: current.priceCents,
        soldOut: current.soldOut !== null,
      }
    : null;
  const focusHeading = () => requestAnimationFrame(() => headingRef.current?.focus());
  const actions = useDishActions({
    onPage: true,
    dirty,
    onChanged: (change) => {
      ownChange.current = true;
      setAnsweredUndo(change.undo);
      void queryClient.invalidateQueries({ queryKey: menuKeys.dish(change.dishId) });
      void refetch?.();
    },
    focusAfter: focusHeading,
  });
  const act = (kind: DishMenuAction, opener: HTMLElement | null) => {
    if (!ref || readOnly) return;
    if (kind === 'back-on') void actions.backOn(ref);
    else if (kind === 'duplicate') void actions.duplicate(ref);
    else actions.open(kind, ref, opener);
  };

  // ---------------------------------------------------------------- saving
  const focusProblem = (field: string) => {
    requestAnimationFrame(() => {
      const box = formRef.current?.querySelector<HTMLElement>(
        `[data-field="${CSS.escape(field)}"]`,
      );
      const target = box?.matches('input,select,textarea,button')
        ? box
        : box?.querySelector<HTMLElement>('input:not([type=hidden]),select,textarea,button');
      (target ?? box)?.focus();
    });
  };
  const showProblems = (next: FormProblem[], forMode: 'save' | 'put-on') => {
    setProblems(next);
    setProblemsFor(forMode);
    const first = next[0];
    if (first) focusProblem(first.field);
  };

  const submit = async (mode: SaveDishMode, againVersion?: number) => {
    if (pending || readOnly) return;
    setFormAlert(null);
    if (!online) {
      setFormAlert("You're offline. Your changes stay on this page until you're back online.");
      return;
    }
    const built = buildSave(values, {
      dishId,
      version: againVersion ?? version,
      idempotencyKey: keyRef.current,
      mode,
      priceInForm,
    });
    if (!built.ok) {
      showProblems(built.problems, mode === 'put-on' ? 'put-on' : 'save');
      return;
    }
    setProblems(null);
    setPending(mode);
    const sentAt = Date.now();
    const outcome = await callAction(() => saveDishAction(built.input));
    setPending(null);
    if (!outcome.ok) {
      const failure = outcome.error;
      const details = failure.details ?? {};
      if (failure.code === 'STALE_VERSION') {
        const latest = details.latest;
        setConflict({
          words: failureWords(failure, failure.message),
          version:
            latest &&
            typeof latest === 'object' &&
            'version' in latest &&
            typeof latest.version === 'number'
              ? latest.version
              : null,
        });
        requestAnimationFrame(() => conflictRef.current?.focus());
        return;
      }
      if (failure.code === 'INVALID_INPUT' || failure.code === 'NOT_READY') {
        const listed = Array.isArray(details.problems)
          ? details.problems
          : Array.isArray(details.missing)
            ? details.missing
            : [];
        const fromServer = serverProblems(
          listed.flatMap((item: unknown) =>
            item &&
            typeof item === 'object' &&
            'field' in item &&
            'words' in item &&
            typeof item.field === 'string' &&
            typeof item.words === 'string'
              ? [{ field: item.field, words: item.words }]
              : [],
          ),
        );
        const fromFields = Object.entries(failure.fieldErrors ?? {}).flatMap(([field, words]) =>
          words[0] ? [problemOf(field, words[0])] : [],
        );
        const next = fromServer.length > 0 ? fromServer : serverProblems(fromFields);
        if (next.length > 0) {
          showProblems(next, failure.code === 'NOT_READY' || mode === 'put-on' ? 'put-on' : 'save');
          return;
        }
      }
      if (failure.code === 'PRICE_NOT_ALLOWED' || failure.code === 'FIELD_NOT_ALLOWED') {
        setFormAlert(failureWords(failure, failure.message));
        return;
      }
      setFormAlert(failureWords(failure, failure.message));
      return;
    }
    // The answer first (design 3.13), then the notice; a new key for the next save.
    const result = outcome.data;
    keyRef.current = newKey();
    const next = valuesOf(result.view);
    replaceValues(next);
    setSaved(next);
    setVersion(result.version);
    setConflict(null);
    uploads.clear();
    queryClient.setQueryData(menuKeys.dish(result.dishId), result.view);
    void queryClient.invalidateQueries({ queryKey: menuKeys.all });
    if (result.undo) {
      undoDeadlineFrom(result.undo, sentAt);
      setAnsweredUndo(result.undo);
    }
    if (!dishId) {
      setDishId(result.dishId);
      router.replace(dishHref(result.dishId));
    }
    focusHeading();
    const undoRef = result.undo;
    showBoardNotice(
      result.notice,
      undoRef && ref
        ? {
            until: undoDeadline(undoRef.until),
            action: {
              label: 'Undo',
              name: undoRef.label,
              pendingLabel: 'Undoing…',
              onSelect: () => actions.undo({ ...ref, version: result.version }, undoRef.eventId),
            },
          }
        : {},
    );
  };

  const discardMine = async () => {
    const fresh = await refetch?.();
    const answer = fresh?.data ?? current;
    if (!answer) return;
    const next = valuesOf(answer);
    replaceValues(next);
    setSaved(next);
    setVersion(answer.version);
    setConflict(null);
    focusHeading();
  };

  // ---------------------------------------------------------------- category notes
  const changeCategory = (cuisine: Cuisine) => {
    set({ cuisine });
    setCategoryImpact(null);
    if (!current || current.state !== 'on' || cuisine === current.cuisine) return;
    const savedId = current.id;
    const read = async () => {
      const outcome = await readImpact(savedId, { kind: 'category', to: cuisine });
      if (outcome.ok) setCategoryImpact(outcome.data);
    };
    void read();
  };

  // ---------------------------------------------------------------- the sections
  const fieldError = (field: string) => fields[field] ?? null;

  const nameError = fieldError('title');
  const nameSection = (
    <Section id={`${id}-name`} title="Name and address">
      <div data-field="title">
        <div className="flex items-baseline justify-between gap-3">
          <label htmlFor={`${id}-title`} className={LABEL}>
            Name
          </label>
          <Counter value={values.title} cap={DISH_LIMITS.nameMax} />
        </div>
        <Input
          id={`${id}-title`}
          value={values.title}
          readOnly={readOnly}
          autoComplete="off"
          onChange={(event) => {
            settle(['title', 'slug']);
            replaceValues(withTitle(values, event.target.value, isNew));
          }}
          aria-invalid={nameError || problemsOfCheck(nameCheck) ? true : undefined}
          aria-describedby={describedBy(
            nameError && `${id}-title-error`,
            nameCheck && `${id}-title-check`,
          )}
          className="mt-2 h-12"
        />
        <FieldError id={`${id}-title-error`}>{nameError}</FieldError>
        {nameError ? null : <CheckLine id={`${id}-title-check`} check={nameCheck} />}
      </div>
      <div data-field="slug">
        <div className="flex items-baseline justify-between gap-3">
          <label htmlFor={`${id}-slug`} className={LABEL}>
            Address<span className="sr-only">, after /menu/</span>
          </label>
          <Counter value={values.slug} cap={DISH_LIMITS.slugMax} />
        </div>
        <div className="mt-2 flex h-12 items-stretch">
          <span
            aria-hidden
            className="flex items-center rounded-l-xl border border-r-0 border-input bg-neutral-7 px-3 text-body-4 text-neutral-3"
          >
            /menu/
          </span>
          <Input
            id={`${id}-slug`}
            value={values.slug}
            readOnly={readOnly || !slugEditable}
            autoCapitalize="none"
            spellCheck={false}
            inputMode="url"
            autoComplete="off"
            onChange={(event) => set({ slug: event.target.value.toLowerCase(), slugEdited: true })}
            aria-invalid={fieldError('slug') || problemsOfCheck(addressCheck) ? true : undefined}
            aria-describedby={describedBy(
              `${id}-slug-hint`,
              fieldError('slug') && `${id}-slug-error`,
              addressCheck && `${id}-slug-check`,
            )}
            className="h-12 min-w-0 flex-1 rounded-l-none"
          />
        </div>
        <p id={`${id}-slug-hint`} className={HINT}>
          {slugEditable
            ? 'Customers see it in links. Lowercase letters, numbers and hyphens.'
            : 'Customers see it in links. It stays the same once a dish has been on the menu.'}
        </p>
        <FieldError id={`${id}-slug-error`}>{fieldError('slug')}</FieldError>
        {fieldError('slug') ? null : <CheckLine id={`${id}-slug-check`} check={addressCheck} />}
        {isNew &&
        values.slugEdited &&
        !readOnly &&
        values.slug !== addressFromName(values.title) ? (
          <button
            type="button"
            onClick={() => set({ slug: addressFromName(values.title), slugEdited: false })}
            className="inline-flex min-h-11 items-center text-body-5 font-medium text-neutral-1 underline underline-offset-4"
          >
            Match the name
          </button>
        ) : null}
      </div>
      {current && current.oldSlugs.length > 0 ? (
        <div className="rounded-xl bg-neutral-7 p-4">
          <p className="text-body-5 font-medium text-neutral-1">
            Old addresses that still lead here
          </p>
          <ul className="mt-1 text-body-5 text-neutral-1 [overflow-wrap:anywhere]">
            {current.oldSlugs.map((old) => (
              <li key={old.slug}>/menu/{old.slug}</li>
            ))}
          </ul>
          <p className="mt-1 text-body-5 text-neutral-3">
            They keep working and send people to /menu/{current.slug}. No other dish can use them.
          </p>
        </div>
      ) : null}
    </Section>
  );

  const descriptionSection = (
    <Section id={`${id}-description`} title="Description">
      <div data-field="description">
        <div className="flex items-baseline justify-between gap-3">
          <label htmlFor={`${id}-desc`} className={LABEL}>
            Description
          </label>
          <Counter value={values.description} cap={DISH_LIMITS.descriptionMax} />
        </div>
        <Textarea
          id={`${id}-desc`}
          value={values.description}
          readOnly={readOnly}
          rows={4}
          maxLength={DISH_LIMITS.descriptionMax + 40}
          onChange={(event) => set({ description: event.target.value })}
          aria-invalid={fieldError('description') ? true : undefined}
          aria-describedby={describedBy(
            `${id}-desc-hint`,
            fieldError('description') && `${id}-desc-error`,
          )}
          className="mt-2 min-h-28 field-sizing-content max-h-56"
        />
        <p id={`${id}-desc-hint`} className={HINT}>
          Name the main ingredients. Customers with allergies read this. One paragraph: line breaks
          become spaces.
        </p>
        <FieldError id={`${id}-desc-error`}>{fieldError('description')}</FieldError>
      </div>
    </Section>
  );

  const specials = context.specials;
  const wasSpecial = current?.isSpecial ?? false;
  const categorySection = (
    <Section id={`${id}-category`} title="Category, prep time and Special">
      <fieldset
        data-field="cuisine"
        aria-describedby={describedBy(
          `${id}-cuisine-hint`,
          fieldError('cuisine') && `${id}-cuisine-error`,
        )}
      >
        <legend className={LABEL}>Category</legend>
        <div className="mt-2 grid grid-cols-3 gap-2">
          {MENU_CUISINES.map((cuisine) => (
            <label
              key={cuisine}
              className={cn(
                'relative flex h-12 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-neutral-5 px-2 text-body-4 font-medium text-neutral-1 has-[:checked]:border-2 has-[:checked]:border-brand-strong has-[:checked]:bg-brand-soft has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring has-[:focus-visible]:outline-solid',
                readOnly && 'cursor-default',
              )}
            >
              <input
                type="radio"
                name={`${id}-cuisine`}
                value={cuisine}
                checked={values.cuisine === cuisine}
                disabled={readOnly}
                onChange={() => changeCategory(cuisine)}
                className="sr-only"
              />
              {values.cuisine === cuisine ? (
                <Check className="size-4 text-brand-strong" aria-hidden />
              ) : null}
              {CUISINE_LABELS[cuisine]}
            </label>
          ))}
        </div>
        <p id={`${id}-cuisine-hint`} className={HINT}>
          The menu&apos;s three tabs. New tabs aren&apos;t available yet.
        </p>
        <FieldError id={`${id}-cuisine-error`}>{fieldError('cuisine')}</FieldError>
        {categoryImpact && categoryImpact.lines.length > 0 ? (
          <FormAlert variant="info" className="mt-3">
            <ul className="space-y-1">
              {categoryImpact.lines.map((line) => (
                <li key={line.words}>{line.words}</li>
              ))}
            </ul>
          </FormAlert>
        ) : null}
      </fieldset>
      <div data-field="prep">
        <label htmlFor={`${id}-prep`} className={LABEL}>
          Prep time<span className="sr-only">, in minutes</span>
        </label>
        <div className="mt-2 flex items-center gap-2">
          <Input
            id={`${id}-prep`}
            value={values.prep}
            readOnly={readOnly}
            inputMode="numeric"
            autoComplete="off"
            onChange={(event) => set({ prep: event.target.value })}
            aria-invalid={fieldError('prep') ? true : undefined}
            aria-describedby={describedBy(
              `${id}-prep-hint`,
              fieldError('prep') && `${id}-prep-error`,
            )}
            className="h-12 w-28 tabular-nums"
          />
          <span aria-hidden className="text-body-4 text-neutral-3">
            min
          </span>
        </div>
        <p id={`${id}-prep-hint`} className={HINT}>
          Used for the arrival time customers see and the kitchen&apos;s ready-by time. Orders
          already placed keep theirs.
        </p>
        <FieldError id={`${id}-prep-error`}>{fieldError('prep')}</FieldError>
      </div>
      <div data-field="isSpecial">
        <label className={TICK_ROW}>
          <input
            type="checkbox"
            checked={values.isSpecial}
            disabled={readOnly}
            aria-describedby={describedBy(specialError && `${id}-special-error`)}
            onChange={(event) => {
              const on = event.target.checked;
              if (on && !wasSpecial && specials.count >= DISH_LIMITS.specialsMax) {
                setSpecialError(
                  `${DISH_LIMITS.specialsMax} dishes are already specials. Take one off first.`,
                );
                return;
              }
              setSpecialError(null);
              set({ isSpecial: on });
            }}
            className={TICK}
          />
          Show in Today&apos;s special offers on Home
        </label>
        <FieldError id={`${id}-special-error`}>
          {specialError ?? fieldError('isSpecial')}
        </FieldError>
        {values.isSpecial && values.photos.filter((photo) => !photo.removed).length === 0 ? (
          <p className="mt-1 flex gap-2 text-body-5 text-neutral-1">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning-strong" aria-hidden />
            Home&apos;s featured card shows the cover. {title} has no photo.
          </p>
        ) : null}
        {!values.isSpecial && wasSpecial && specials.count <= 1 ? (
          <p className="mt-1 flex gap-2 text-body-5 text-neutral-1">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning-strong" aria-hidden />
            No dish is a special now. Home&apos;s Today&apos;s special offers section will be empty.
          </p>
        ) : null}
      </div>
    </Section>
  );

  const priceSection = (
    <Section id={`${id}-price`} title="Price">
      {priceInForm ? (
        <div data-field="price">
          <label htmlFor={`${id}-price-input`} className={LABEL}>
            Price
          </label>
          <div className="mt-2 flex h-12 w-48 items-stretch">
            <span
              aria-hidden
              className="flex items-center rounded-l-xl border border-r-0 border-input bg-neutral-7 px-3 text-body-4 text-neutral-3"
            >
              $
            </span>
            <Input
              id={`${id}-price-input`}
              value={values.price}
              readOnly={readOnly}
              inputMode="decimal"
              autoComplete="off"
              onChange={(event) => set({ price: event.target.value })}
              onBlur={() => {
                const cents = parsePriceCents(values.price);
                if (cents !== null) set({ price: priceFieldText(cents) });
              }}
              aria-invalid={fieldError('price') ? true : undefined}
              aria-describedby={describedBy(
                `${id}-price-hint`,
                fieldError('price') && `${id}-price-error`,
              )}
              className="h-12 rounded-l-none tabular-nums"
            />
          </div>
          <p id={`${id}-price-hint`} className={HINT}>
            Before tax
          </p>
          <FieldError id={`${id}-price-error`}>{fieldError('price')}</FieldError>
        </div>
      ) : current ? (
        <div>
          <div className="flex flex-wrap items-center gap-3 rounded-xl bg-neutral-7 px-4 py-3">
            <Lock className="size-4 text-neutral-3" aria-hidden />
            <span className="text-body-3 font-semibold text-neutral-1 tabular-nums">
              {formatPrice(current.priceCents)}
            </span>
            <span className="text-body-5 text-neutral-3">Before tax</span>
            {current.actions.changePrice && !readOnly ? (
              <Button
                type="button"
                variant="outline"
                size="touch"
                className="ml-auto bg-white"
                onClick={(event) => act('price', event.currentTarget)}
              >
                Change price…
              </Button>
            ) : null}
          </div>
          <p className={HINT}>
            {readOnly
              ? READ_ONLY_WORDS
              : (current.priceLockedWords ??
                'A price change applies when you confirm it, after you see what happens to carts and unpaid orders. Cuts ask for your code.')}
          </p>
        </div>
      ) : null}
    </Section>
  );

  const usual = values.cuisine ? context.usualFlavors[values.cuisine] : [];
  const usualLeft = usual.filter(
    (flavor) => !values.flavors.some((item) => item.toLowerCase() === flavor.toLowerCase()),
  );
  const addFlavor = (raw: string) => {
    const flavor = raw.trim();
    if (codePoints(flavor) < DISH_LIMITS.flavorMin || codePoints(flavor) > DISH_LIMITS.flavorMax) {
      setFlavorError('Each extra flavor needs 2 to 40 characters.');
      return false;
    }
    if (values.flavors.some((item) => item.toLowerCase() === flavor.toLowerCase())) {
      setFlavorError(`${flavor} is already on the list.`);
      return false;
    }
    if (values.flavors.length >= DISH_LIMITS.flavorsMax) {
      setFlavorError('A dish can have up to 8 extra flavors.');
      return false;
    }
    setFlavorError(null);
    set({ flavors: [...values.flavors, flavor] });
    announce(`${flavor} added.`);
    return true;
  };
  const moveFlavor = (index: number, by: -1 | 1) => {
    const next = [...values.flavors];
    const [item] = next.splice(index, 1);
    if (item === undefined) return;
    next.splice(index + by, 0, item);
    set({ flavors: next });
    announce(`${item} moved to ${index + by + 1} of ${next.length}.`);
  };
  const flavorsSection = (
    <Section
      id={`${id}-flavors`}
      title="Extra flavors (optional)"
      lead="Free extras. Customers can pick up to 5."
    >
      {values.flavors.length > 0 ? (
        <ol className="space-y-2" data-field="flavors">
          {values.flavors.map((flavor, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- the text is being edited, so the place is the identity
            <li key={index} className="flex items-start gap-2" data-field={`flavors.${index}`}>
              <div className="min-w-0 flex-1">
                <Input
                  value={flavor}
                  readOnly={readOnly}
                  aria-label={`Extra flavor ${index + 1}`}
                  aria-invalid={fieldError(`flavors.${index}`) ? true : undefined}
                  onChange={(event) =>
                    set({
                      flavors: values.flavors.map((item, at) =>
                        at === index ? event.target.value : item,
                      ),
                    })
                  }
                  className="h-12"
                />
                <FieldError>{fieldError(`flavors.${index}`)}</FieldError>
              </div>
              {readOnly ? null : (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-touch"
                    aria-label={`Move ${flavor || `extra flavor ${index + 1}`} up`}
                    aria-disabled={index === 0 || undefined}
                    className={READ_ONLY_LOOK.plain}
                    onClick={() => {
                      if (index > 0) moveFlavor(index, -1);
                    }}
                  >
                    <ArrowUp className="size-5" aria-hidden />
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-touch"
                    aria-label={`Move ${flavor || `extra flavor ${index + 1}`} down`}
                    aria-disabled={index === values.flavors.length - 1 || undefined}
                    className={READ_ONLY_LOOK.plain}
                    onClick={() => {
                      if (index < values.flavors.length - 1) moveFlavor(index, 1);
                    }}
                  >
                    <ArrowDown className="size-5" aria-hidden />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-touch"
                    aria-label={`Remove ${flavor || `extra flavor ${index + 1}`}`}
                    onClick={() => {
                      set({ flavors: values.flavors.filter((_, at) => at !== index) });
                      announce(`${flavor} removed.`);
                    }}
                  >
                    <X className="size-5" aria-hidden />
                  </Button>
                </>
              )}
            </li>
          ))}
        </ol>
      ) : null}
      {readOnly ? null : values.flavors.length >= DISH_LIMITS.flavorsMax ? (
        <p className="text-body-5 text-neutral-3">A dish can have up to 8 extra flavors.</p>
      ) : (
        <div>
          <label htmlFor={`${id}-new-flavor`} className={LABEL}>
            Add an extra flavor
          </label>
          <div className="mt-2 flex flex-wrap items-start gap-2">
            <Input
              id={`${id}-new-flavor`}
              value={newFlavor}
              onChange={(event) => {
                setNewFlavor(event.target.value);
                setFlavorError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  if (addFlavor(newFlavor)) setNewFlavor('');
                }
              }}
              aria-invalid={flavorError ? true : undefined}
              aria-describedby={describedBy(flavorError && `${id}-flavor-error`)}
              className="h-12 min-w-0 flex-1"
            />
            <Button
              type="button"
              variant="outline"
              size="touch"
              className="h-12"
              onClick={() => {
                if (addFlavor(newFlavor)) setNewFlavor('');
              }}
            >
              <Plus className="size-4" aria-hidden />
              Add
            </Button>
          </div>
          <FieldError id={`${id}-flavor-error`}>{flavorError}</FieldError>
        </div>
      )}
      {!readOnly &&
      values.cuisine &&
      usualLeft.length > 0 &&
      values.flavors.length < DISH_LIMITS.flavorsMax ? (
        <div>
          <p className="text-body-5 text-neutral-1">
            Usual for {CUISINE_LABELS[values.cuisine]} dishes:
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {usualLeft.map((flavor) => (
              <Button
                key={flavor}
                type="button"
                variant="outline"
                className="h-11 rounded-full px-4"
                aria-label={`Add ${flavor}`}
                onClick={() => addFlavor(flavor)}
              >
                <Plus className="size-3.5" aria-hidden />
                {flavor}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
      {!readOnly && context.flavorSources.length > 0 ? (
        <div>
          <label htmlFor={`${id}-copy`} className={LABEL}>
            Copy from another dish
          </label>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <select
              id={`${id}-copy`}
              value={copyFrom}
              onChange={(event) => setCopyFrom(event.target.value)}
              className="h-11 min-w-0 flex-1 appearance-none rounded-xl border border-input bg-white px-4 text-body-4 text-neutral-2 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid md:max-w-80"
            >
              <option value="">Choose a dish</option>
              {context.flavorSources
                .filter((source) => source.id !== dishId)
                .map((source) => (
                  <option key={source.id} value={source.id}>
                    {source.title} · {source.flavors.length} extras
                  </option>
                ))}
            </select>
            <Button
              type="button"
              variant="outline"
              size="touch"
              onClick={() => {
                const source = context.flavorSources.find((item) => item.id === copyFrom);
                if (!source) return;
                const have = new Set(values.flavors.map((item) => item.toLowerCase()));
                const fresh = source.flavors.filter((item) => !have.has(item.toLowerCase()));
                const room = DISH_LIMITS.flavorsMax - values.flavors.length;
                const added = fresh.slice(0, room);
                const left = fresh.slice(room);
                set({ flavors: [...values.flavors, ...added] });
                const words = [
                  added.length > 0
                    ? `Added ${new Intl.ListFormat('en-US').format(added)} from ${source.title}.`
                    : `${source.title} has no extras this dish doesn't have.`,
                  left.length > 0
                    ? `Only 8 fit, so ${new Intl.ListFormat('en-US').format(left)} ${left.length === 1 ? "wasn't" : "weren't"} added.`
                    : '',
                ]
                  .filter(Boolean)
                  .join(' ');
                setCopyNote(words);
                announce(words);
              }}
            >
              Copy
            </Button>
          </div>
          {copyNote ? <p className="mt-1 text-body-5 text-neutral-1">{copyNote}</p> : null}
        </div>
      ) : null}
      <p className="flex gap-2 text-body-5 text-neutral-3">
        <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
        Extras are free. Paid options (sizes, an extra egg) aren&apos;t available yet.
      </p>
    </Section>
  );

  const vegan = values.tags.includes('VEGAN');
  const warning = tagWarning(values.description, {
    vegetarian: values.tags.includes('VEGETARIAN'),
    vegan,
  });
  const toggleTag = (tag: 'VEGETARIAN' | 'VEGAN' | 'SPICY', on: boolean) => {
    let next = on ? [...values.tags, tag] : values.tags.filter((item) => item !== tag);
    if (tag === 'VEGAN' && on && !next.includes('VEGETARIAN')) next = [...next, 'VEGETARIAN'];
    set({
      tags: (['VEGETARIAN', 'VEGAN', 'SPICY'] as const).filter((item) => next.includes(item)),
    });
  };
  const tagsSection = (
    <Section
      id={`${id}-tags`}
      title="Dietary tags (optional)"
      lead="Only tick what's true for the dish as the kitchen makes it. The FAQ says we can't guarantee any dish is free of nuts, gluten, soy or shellfish."
    >
      <fieldset>
        <legend className="sr-only">Dietary tags</legend>
        {(['VEGETARIAN', 'VEGAN', 'SPICY'] as const).map((tag) => {
          const locked = tag === 'VEGETARIAN' && vegan;
          return (
            <div key={tag}>
              <label className={TICK_ROW}>
                <input
                  type="checkbox"
                  checked={values.tags.includes(tag)}
                  disabled={readOnly}
                  aria-disabled={locked || undefined}
                  aria-describedby={
                    locked ? `${id}-veg-locked` : tag === 'VEGAN' ? `${id}-vegan-hint` : undefined
                  }
                  onChange={(event) => {
                    if (locked) return;
                    toggleTag(tag, event.target.checked);
                  }}
                  className={TICK}
                />
                {TAG_LABELS[tag]}
              </label>
              {locked ? (
                <p id={`${id}-veg-locked`} className="-mt-2 ml-8 text-body-5 text-neutral-3">
                  Ticked because Vegan is ticked.
                </p>
              ) : null}
              {tag === 'VEGAN' ? (
                <p id={`${id}-vegan-hint`} className="-mt-2 ml-8 text-body-5 text-neutral-3">
                  Vegan dishes are vegetarian too, so this ticks Vegetarian.
                </p>
              ) : null}
            </div>
          );
        })}
      </fieldset>
      {warning ? <FormAlert variant="warning">{warning}</FormAlert> : null}
      <p className="text-body-5 text-neutral-3">
        Customers see tags as chips on the dish page and as one line on menu cards.
      </p>
    </Section>
  );

  const photosSection = (
    <Section
      id={`${id}-photos`}
      title="Photos (optional)"
      lead="Up to 6. The first is the cover: it's on the menu card, in the cart, on Home and in campaign banners."
    >
      <div data-field="photos">
        <PhotoSection
          photos={values.photos}
          uploads={uploads}
          readOnly={readOnly}
          readOnlyWords={readOnly ? READ_ONLY_WORDS : null}
          errors={fields}
          onChange={(photos) => set({ photos })}
          onUseCircle={useCircle}
        />
      </div>
    </Section>
  );

  // ---------------------------------------------------------------- the save bar
  const modes: SaveDishMode[] = isNew ? ['draft', 'put-on'] : (current?.saveModes ?? ['save']);
  const twoButtons = modes.includes('draft');
  const primaryMode: SaveDishMode = twoButtons ? 'put-on' : 'save';
  const nothing = !isNew && !dirty && !conflict;
  const primaryBlocked = (primaryMode === 'save' && nothing) || (waitingPhotos > 0 && !waitedLong);
  const primaryLabel = conflict
    ? 'Save again'
    : waitingPhotos > 0 && !waitedLong
      ? `Waiting for ${waitingPhotos === 1 ? '1 photo' : `${waitingPhotos} photos`}…`
      : primaryMode === 'put-on'
        ? 'Save and put on the menu'
        : current?.state === 'on'
          ? 'Save changes (on the menu now)'
          : 'Save changes';
  const saveBar = readOnly ? null : (
    <div className="sticky bottom-0 z-20 -mx-4 mt-8 flex flex-wrap items-center gap-3 border-t border-neutral-6 bg-white px-4 py-3 shadow-raised lg:-mx-6 lg:px-6">
      <p className="hidden text-body-5 text-neutral-3 md:block">
        {pending
          ? 'Saving…'
          : dirty
            ? 'Unsaved changes'
            : version
              ? `All changes saved · v${version}`
              : ''}
        {current?.state === 'on'
          ? ' · Saving changes the site at once.'
          : current?.state === 'hidden'
            ? " · It's hidden, so customers see changes when it's put back."
            : ''}
      </p>
      <div className="ml-auto grid w-full grid-cols-1 gap-2 md:flex md:w-auto">
        {twoButtons ? (
          <SubmitButton
            type="button"
            variant="outline"
            size="kitchen"
            pending={pending === 'draft'}
            pendingLabel="Saving…"
            blocked={nothing || (waitingPhotos > 0 && !waitedLong)}
            aria-describedby={nothing ? `${id}-nothing` : undefined}
            onClick={() => void submit('draft', conflict?.version ?? undefined)}
          >
            Save draft
          </SubmitButton>
        ) : null}
        {waitedLong && waitingPhotos > 0 ? (
          <Button
            type="button"
            variant="outline"
            size="kitchen"
            onClick={() => void submit(primaryMode, conflict?.version ?? undefined)}
          >
            Save without it
          </Button>
        ) : null}
        <SubmitButton
          type="button"
          size="kitchen"
          pending={pending !== null && pending !== 'draft'}
          pendingLabel={primaryMode === 'put-on' ? 'Putting it on the menu…' : 'Saving…'}
          blocked={primaryBlocked}
          aria-describedby={primaryMode === 'save' && nothing ? `${id}-nothing` : undefined}
          onClick={() => void submit(primaryMode, conflict?.version ?? undefined)}
        >
          {primaryLabel}
        </SubmitButton>
      </div>
      {nothing ? (
        <p
          id={`${id}-nothing`}
          className="w-full text-body-5 text-neutral-3 md:w-auto md:text-right"
        >
          No changes to save.
        </p>
      ) : null}
    </div>
  );

  // ---------------------------------------------------------------- the header
  // The row menu's items in the page's order; "Put on the menu" is the save bar's job here.
  type HeaderAction = ReturnType<typeof dishMenuItems>['main'][number] & { primary?: boolean };
  const ORDER: DishMenuAction[] = [
    'put-back',
    'hide',
    'sold-out',
    'back-on',
    'price',
    'duplicate',
    'delete',
  ];
  const headerActions: HeaderAction[] = [];
  if (current) {
    const items = dishMenuItems(current.state, current.soldOut !== null, current.actions, admin);
    const all: HeaderAction[] = [...items.main, ...items.danger];
    if (current.actions.duplicate || readOnly)
      all.push({ kind: 'duplicate', label: 'Duplicate', icon: Copy });
    for (const kind of ORDER) {
      const item = all.find((entry) => entry.kind === kind);
      if (!item) continue;
      headerActions.push({
        ...item,
        danger: item.danger || kind === 'sold-out',
        primary: kind === 'put-back',
      });
    }
  }
  const [firstAction, ...moreActions] = headerActions;
  const actionButton = (item: HeaderAction, index: number, className?: string) => (
    <Button
      key={item.kind}
      ref={index === 0 ? firstActionRef : undefined}
      type="button"
      variant={item.primary ? 'default' : 'outline'}
      size="kitchen"
      aria-disabled={readOnly || undefined}
      onClick={(event) => act(item.kind, event.currentTarget)}
      className={cn(
        item.danger
          ? READ_ONLY_LOOK.destructive
          : item.primary
            ? READ_ONLY_LOOK.filled
            : READ_ONLY_LOOK.outline,
        className,
      )}
    >
      <item.icon className="size-5" aria-hidden />
      {item.label}
    </Button>
  );
  // The chip says the state; the line under it says only what the chip can't (since when, by whom).
  const CHIP_WORDS = { on: 'On the menu', hidden: 'Hidden', draft: 'Draft' } as const;
  const stateLine = current
    ? (current.hidden?.words ??
      (current.stateWords === CHIP_WORDS[current.state] ? null : current.stateWords))
    : null;
  const header = (
    <header className="mt-4 space-y-4">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="font-heading text-title-1 text-neutral-2 outline-none [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring focus-visible:outline-solid xl:text-h4"
          >
            {current ? current.title : 'New dish'}
          </h1>
          {current ? (
            <span className="flex flex-wrap gap-2">
              <DishStateChip state={current.state} />
              {current.soldOut ? <SoldOutChip /> : null}
            </span>
          ) : null}
        </div>
        {current ? (
          <>
            <div className="mt-2 space-y-1 text-body-5 text-neutral-1">
              {stateLine ? <p className="[overflow-wrap:anywhere]">{stateLine}</p> : null}
              {current.soldOut ? (
                <p className="[overflow-wrap:anywhere]">{current.soldOut.words}</p>
              ) : null}
              {current.soldOutNote ? <p>{current.soldOutNote}</p> : null}
            </div>
            <FlagLines
              flags={current.flags.filter((flag) => flag.kind !== 'oldSoldOut')}
              className="mt-2"
            />
            <p className="mt-1 text-body-5 text-neutral-3 [overflow-wrap:anywhere]">
              {current.headerLine}
            </p>
          </>
        ) : null}
      </div>
      {current && headerActions.length > 0 ? (
        <div className="space-y-2">
          <div className="hidden flex-wrap gap-2 md:flex">
            {headerActions.map((item, index) => actionButton(item, index))}
            {current.actions.viewOnSite ? (
              <Button asChild variant="ghost" size="kitchen">
                <Link href={dishSiteHref(current.slug)} target="_blank">
                  <ExternalLink className="size-5" aria-hidden />
                  View on the site<span className="sr-only"> (opens in a new tab)</span>
                </Link>
              </Button>
            ) : null}
          </div>
          <div className="grid gap-2 md:hidden">
            {firstAction ? actionButton(firstAction, 0, 'w-full') : null}
            {moreActions.length > 0 || current.actions.viewOnSite ? (
              <DishRowMenu
                id={current.id}
                title={current.title}
                slug={current.slug}
                state={current.state}
                soldOut={current.soldOut !== null}
                actions={current.actions}
                admin={admin}
                label="More actions"
                exclude={firstAction?.kind}
                className="w-full"
                onAction={act}
              />
            ) : null}
          </div>
          {readOnly ? <p className="text-body-5 text-neutral-3">{READ_ONLY_WORDS}</p> : null}
        </div>
      ) : null}
    </header>
  );

  const undoShown = current?.undo ?? answeredUndo;

  return (
    <AdminPage title="Menu" titleAs="p">
      <div className="mx-auto w-full max-w-[1440px] px-4 pb-28 lg:px-6">
        <div className="pt-6">
          <Button asChild variant="ghost" size="touch" className="-ml-3 text-neutral-1">
            <Link href={backHref()}>
              <ArrowLeft className="size-5" aria-hidden />
              Back to the menu
            </Link>
          </Button>
        </div>
        {header}
        {ref && undoShown ? (
          <UndoStrip
            undo={{ eventId: undoShown.eventId, until: undoShown.until }}
            words={UNDO_STRIP_WORDS[undoShown.step]}
            buttonLabel="Undo"
            name={undoShown.label}
            onUndo={(eventId) => actions.undo(ref, eventId)}
            onGone={() => firstActionRef.current?.focus() ?? headingRef.current?.focus()}
          />
        ) : null}
        <div className="mt-6 max-w-3xl space-y-6">
          {conflict ? (
            <div ref={conflictRef} tabIndex={-1} className="outline-none">
              <FormAlert
                variant="error"
                action={
                  <Button
                    type="button"
                    variant="ghost"
                    size="touch"
                    onClick={() => void discardMine()}
                  >
                    Discard mine and load theirs
                  </Button>
                }
              >
                {conflict.words}
              </FormAlert>
            </div>
          ) : null}
          <form
            ref={formRef}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void submit(primaryMode);
            }}
            className="space-y-6"
          >
            {problems && problems.length > 0 ? (
              <div ref={summaryRef}>
                <FormAlert variant="error">
                  <h2 className="text-body-4 font-semibold">
                    {problemsFor === 'put-on'
                      ? `Fix ${problems.length === 1 ? '1 thing' : `${problems.length} things`} to put ${title} on the menu`
                      : `Fix ${problems.length === 1 ? '1 thing' : `${problems.length} things`} to save`}
                  </h2>
                  <ul className="mt-1 space-y-1">
                    {problems.map((item) => (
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
            {nameSection}
            {descriptionSection}
            {categorySection}
            {priceSection}
            {flavorsSection}
            {tagsSection}
            {photosSection}
            {formAlert ? (
              <FormAlert variant="error" role="alert">
                {formAlert}
              </FormAlert>
            ) : null}
          </form>
        </div>
        {saveBar}
      </div>
      {actions.dialogs}
      <AlertDialog
        open={leaveTo !== null}
        onOpenChange={(open) => (open ? undefined : setLeaveTo(null))}
      >
        <AlertDialogContent>
          <AlertDialogTitle>Leave without saving?</AlertDialogTitle>
          <AlertDialogDescription>
            {isNew
              ? 'Your changes to this new dish will be lost.'
              : `Your changes to ${current?.title ?? 'this dish'} will be lost.`}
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
    </AdminPage>
  );
}
