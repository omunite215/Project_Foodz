'use client';

import {
  ArrowLeft,
  CircleAlert,
  CircleCheck,
  ExternalLink,
  History,
  Lock,
  TriangleAlert,
  WifiOff,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import {
  autosaveItemAction,
  contentHistoryAction,
  contentItemAction,
  discardChangesAction,
  publishItemAction,
  restoreVersionAction,
} from '@/server/modules/content/actions';
import type {
  ContentCheck,
  ContentWriteResult,
  ItemView,
  VersionView,
} from '@/server/modules/content/schema';
import { AdminPage } from '@/components/admin/admin-page';
import { ActionDialog } from '@/components/board/dialogs/action-dialog';
import { type StepUpMethod, StepUpField } from '@/components/board/dialogs/step-up-field';
import { BodyEditor } from '@/components/blog-admin/body-editor';
import { staffWhen } from '@/components/blog-admin/chips';
import { CARD, Counter, describedBy, HINT, LABEL, Section } from '@/components/blog-admin/fields';
import { FormAlert } from '@/components/forms/form-alert';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { type ActionFailure, callAction, fieldError } from '@/lib/action-result';
import { announce } from '@/lib/announce';
import { countWords, plainText } from '@/lib/content/document';
import { itemState } from '@/lib/content/items';
import { CONTACT_LIMITS, SEARCH_LIMITS } from '@/lib/content/site-texts';
import { cn } from '@/lib/utils';
import { ItemStateChip } from './content-list';
import { SharingPicture } from './sharing-picture';

/*
 * One item's editor (F15 design 2 and 3): a page's title, body and search words, or a site
 * text's fields. Everything typed is saved a moment after typing stops, version-checked so two
 * editors never overwrite each other; nothing reaches customers until Publish. Legal pages ask an
 * admin for an authenticator code. The demo admin sees what customers see, read-only.
 */

const AUTOSAVE_MS = 1_500;
const PAGE_LINKS = { partnerPages: true, anchors: 'strict' } as const;

type SaveState =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved'; at: string }
  | { kind: 'failed'; words: string }
  | { kind: 'offline' }
  | { kind: 'stale'; words: string };

type Dialog = { kind: 'publish' } | { kind: 'discard' } | { kind: 'restore'; version: number };

interface Draft {
  title: string;
  document: unknown;
  searchTitle: string;
  searchDescription: string;
  values: Record<string, unknown>;
}

function draftOf(view: ItemView): Draft {
  if (view.kind === 'PAGE') {
    return {
      title: view.title,
      document: view.document,
      searchTitle: view.searchTitle ?? '',
      searchDescription: view.searchDescription ?? '',
      values: {},
    };
  }
  return { title: '', document: null, searchTitle: '', searchDescription: '', values: view.values };
}

const text = (values: Record<string, unknown>, key: string) => {
  const value = values[key];
  return typeof value === 'string' ? value : '';
};

/** What the server stores for this draft: pages and site texts send different fields. */
function payloadOf(view: ItemView, draft: Draft) {
  if (view.kind === 'PAGE') {
    return {
      title: draft.title,
      document: draft.document,
      ...(view.searchAllowed
        ? {
            searchTitle: draft.searchTitle.trim() ? draft.searchTitle : null,
            searchDescription: draft.searchDescription.trim() ? draft.searchDescription : null,
          }
        : {}),
    };
  }
  if (view.slug === 'contact-and-footer') {
    return {
      values: {
        phone: text(draft.values, 'phone'),
        email: text(draft.values, 'email'),
        contactLine: text(draft.values, 'contactLine'),
        hoursNote: text(draft.values, 'hoursNote') || null,
        footerLine: text(draft.values, 'footerLine'),
      },
    };
  }
  return {
    values: {
      homeTitle: text(draft.values, 'homeTitle'),
      description: text(draft.values, 'description'),
      picture: draft.values.picture ?? null,
    },
  };
}

function SaveLine({ state, readOnly }: { state: SaveState; readOnly: boolean }) {
  if (readOnly) {
    return (
      <span className="inline-flex items-center gap-1.5">
        <Lock className="size-4" aria-hidden />
        Read-only
      </span>
    );
  }
  switch (state.kind) {
    case 'saving':
      return <span>Saving…</span>;
    case 'saved':
      return (
        <span className="inline-flex items-center gap-1.5">
          <CircleCheck className="size-4 text-brand-strong" aria-hidden />
          Saved {staffWhen(state.at)}
        </span>
      );
    case 'offline':
      return (
        <span className="inline-flex items-center gap-1.5 font-medium text-neutral-1">
          <WifiOff className="size-4" aria-hidden />
          Offline. Your changes save when you&apos;re back.
        </span>
      );
    case 'failed':
    case 'stale':
      return (
        <span className="inline-flex items-center gap-1.5 font-medium text-destructive">
          <CircleAlert className="size-4" aria-hidden />
          Not saved
        </span>
      );
    default:
      return <span>Changes save as you type.</span>;
  }
}

function focusField(field: string | undefined) {
  if (!field) return;
  const box = document.querySelector<HTMLElement>(`[data-field="${field}"]`);
  if (!box) return;
  box.scrollIntoView({ block: 'center', behavior: 'smooth' });
  box
    .querySelector<HTMLElement>('input:not([type=file]), textarea, [contenteditable=true], button')
    ?.focus({ preventScroll: true });
}

function ChecksList({ checks, hasChanges }: { checks: ContentCheck[]; hasChanges: boolean }) {
  const stops = checks.filter((check) => check.level === 'stop');
  const warnings = checks.filter((check) => check.level === 'warning');
  return (
    <aside aria-labelledby="checks-title" className={cn(CARD, 'space-y-3')}>
      <h2 id="checks-title" className="text-body-3 font-semibold text-neutral-1">
        Before publishing
      </h2>
      {stops.length === 0 ? (
        <p className="flex gap-2 text-body-4 text-neutral-1">
          <CircleCheck className="mt-0.5 size-5 shrink-0 text-brand-strong" aria-hidden />
          {hasChanges ? 'Ready to publish.' : 'This matches what customers see.'}
        </p>
      ) : (
        <ul className="space-y-2">
          {stops.map((check) => (
            <li
              key={`${check.code}-${check.words}`}
              className="flex gap-2 text-body-5 text-neutral-2"
            >
              <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
              <button
                type="button"
                className="text-left underline underline-offset-4 hover:text-neutral-1"
                onClick={() => focusField(check.field)}
              >
                {check.words}
              </button>
            </li>
          ))}
        </ul>
      )}
      {warnings.length > 0 ? (
        <ul className="space-y-2 border-t border-neutral-6 pt-3">
          {warnings.map((check) => (
            <li
              key={`${check.code}-${check.words}`}
              className="flex gap-2 text-body-5 text-neutral-2"
            >
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-neutral-3" aria-hidden />
              {check.words}
            </li>
          ))}
        </ul>
      ) : null}
    </aside>
  );
}

const HOW_WORDS: Record<string, string> = {
  CHANGES: 'Published',
  RESTORED: 'Restored',
  SEED: 'Came with the site',
  MIGRATION: 'Came with the site',
};

function HistoryList({
  versions,
  readOnly,
  onRestore,
}: {
  versions: VersionView[];
  readOnly: boolean;
  onRestore: (version: number) => void;
}) {
  return (
    <Section id="history-title" title="History" lead="Every published version, newest first.">
      {versions.length === 0 ? (
        <p className={HINT}>Nothing has been published yet.</p>
      ) : (
        <ol className="divide-y divide-neutral-6">
          {versions.map((entry) => (
            <li key={entry.version} className="flex flex-wrap items-center gap-3 py-3">
              <History className="size-4 shrink-0 text-neutral-3" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-body-4 font-medium text-neutral-1">
                  Version {entry.version}
                  {entry.live ? ' · live now' : ''}
                </p>
                <p className="text-body-5 text-neutral-3">
                  {HOW_WORDS[entry.how] ?? 'Published'}
                  {entry.restoredFrom ? ` from version ${entry.restoredFrom}` : ''} ·{' '}
                  {staffWhen(entry.publishedAt)}
                  {entry.publishedBy ? ` · ${entry.publishedBy}` : ''}
                </p>
              </div>
              {!entry.live && !readOnly ? (
                <Button
                  type="button"
                  variant="outline"
                  size="touch"
                  className="bg-white"
                  onClick={() => onRestore(entry.version)}
                >
                  Restore
                  <span className="sr-only"> version {entry.version}</span>
                </Button>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </Section>
  );
}

function TextField({
  id,
  field,
  label,
  hint,
  value,
  cap,
  multiline,
  readOnly,
  error,
  type = 'text',
  onChange,
}: {
  id: string;
  field: string;
  label: string;
  hint?: string;
  value: string;
  cap?: number;
  multiline?: boolean;
  readOnly: boolean;
  error: string | null;
  type?: 'text' | 'email' | 'tel';
  onChange: (value: string) => void;
}) {
  const inputId = `${id}-${field}`;
  const props = {
    id: inputId,
    value,
    readOnly,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': describedBy(hint && `${inputId}-hint`, error && `${inputId}-error`),
  };
  return (
    <div data-field={field}>
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={inputId} className={LABEL}>
          {label}
        </label>
        {cap ? <Counter value={value} cap={cap} /> : null}
      </div>
      {multiline ? (
        <Textarea
          {...props}
          rows={3}
          onChange={(event) => onChange(event.target.value)}
          className="mt-2"
        />
      ) : (
        <Input
          {...props}
          type={type}
          onChange={(event) => onChange(event.target.value)}
          className="mt-2 h-12"
        />
      )}
      {hint ? (
        <p id={`${inputId}-hint`} className={HINT}>
          {hint}
        </p>
      ) : null}
      <FieldError id={`${inputId}-error`}>{error}</FieldError>
    </div>
  );
}

export function ItemEditor({ initial, history }: { initial: ItemView; history: VersionView[] }) {
  const id = useId();
  const [view, setView] = useState(initial);
  const [draft, setDraft] = useState<Draft>(() => draftOf(initial));
  const [versions, setVersions] = useState(history);
  const [editorKey, setEditorKey] = useState(0);
  const [save, setSave] = useState<SaveState>({ kind: 'idle' });
  const [failure, setFailure] = useState<ActionFailure | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [stepUp, setStepUp] = useState<{ method: StepUpMethod; code: string }>({
    method: 'totp',
    code: '',
  });
  const [codeError, setCodeError] = useState<string | null>(null);
  const [publishKey, setPublishKey] = useState(() => crypto.randomUUID());
  const codeRef = useRef<HTMLInputElement>(null);

  const snapshot = JSON.stringify(payloadOf(view, draft));
  const [savedSnapshot, setSavedSnapshot] = useState(snapshot);
  const savedRef = useRef(savedSnapshot);
  const draftRef = useRef(draft);
  const viewRef = useRef(view);
  const inflight = useRef<Promise<boolean> | null>(null);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const readOnly = view.readOnly;
  const stale = save.kind === 'stale';
  const dirty = snapshot !== savedSnapshot;

  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);
  useEffect(() => {
    viewRef.current = view;
  }, [view]);
  useEffect(
    () => () => {
      if (retryTimer.current) clearTimeout(retryTimer.current);
    },
    [],
  );

  const applyResult = (result: ContentWriteResult) => {
    const next = { ...viewRef.current, version: result.version, hasChanges: result.hasChanges };
    next.checks = result.checks;
    viewRef.current = next;
    setView(next);
  };

  /** Saves what's typed; true when the server holds it. */
  const saveNow = async (): Promise<boolean> => {
    if (inflight.current) await inflight.current;
    const current = viewRef.current;
    const sent = JSON.stringify(payloadOf(current, draftRef.current));
    if (sent === savedRef.current) return true;
    const run = (async () => {
      setSave({ kind: 'saving' });
      const outcome = await callAction(() =>
        autosaveItemAction({
          slug: current.slug,
          expectedVersion: current.version,
          ...payloadOf(current, draftRef.current),
        }),
      );
      if (outcome.ok) {
        savedRef.current = sent;
        setSavedSnapshot(sent);
        applyResult(outcome.data);
        setFailure(null);
        setSave({ kind: 'saved', at: new Date().toISOString() });
        return true;
      }
      const error = outcome.error;
      if (error.code === 'OFFLINE' || error.code === 'TIMEOUT') {
        setSave({ kind: 'offline' });
      } else if (error.code === 'STALE_VERSION') {
        setSave({ kind: 'stale', words: error.message });
      } else if (error.code === 'RATE_LIMITED') {
        setSave({ kind: 'saving' });
        retryTimer.current = setTimeout(
          () => void saveNow(),
          Math.max(2, error.retryAfterSeconds ?? 2) * 1_000,
        );
      } else {
        setFailure(error);
        setSave({ kind: 'failed', words: error.message });
      }
      return false;
    })();
    inflight.current = run;
    try {
      return await run;
    } finally {
      inflight.current = null;
    }
  };

  const autosave = useEffectEvent(() => {
    void saveNow();
  });
  useEffect(() => {
    if (readOnly || stale || snapshot === savedSnapshot) return undefined;
    const timer = setTimeout(autosave, AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [snapshot, savedSnapshot, readOnly, stale]);

  const flushOnline = useEffectEvent(() => {
    if (save.kind === 'offline') void saveNow();
  });
  useEffect(() => {
    window.addEventListener('online', flushOnline);
    return () => window.removeEventListener('online', flushOnline);
  }, []);

  useEffect(() => {
    if (readOnly || (!dirty && save.kind !== 'saving')) return undefined;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, readOnly, save.kind]);

  /** After a discard, a restore or a picture: the server's copy replaces the form. */
  const reload = async () => {
    const [item, list] = await Promise.all([
      callAction(() => contentItemAction({ slug: viewRef.current.slug })),
      callAction(() => contentHistoryAction({ slug: viewRef.current.slug })),
    ]);
    if (item.ok) {
      const next = draftOf(item.data);
      const sent = JSON.stringify(payloadOf(item.data, next));
      viewRef.current = item.data;
      draftRef.current = next;
      savedRef.current = sent;
      setView(item.data);
      setDraft(next);
      setSavedSnapshot(sent);
      setEditorKey((key) => key + 1);
      setSave({ kind: 'idle' });
      setFailure(null);
    }
    if (list.ok) setVersions(list.data);
  };

  const done = (words: string) => {
    setDialog(null);
    setNotice(words);
    announce(words);
  };

  const publish = async () => {
    setPending(true);
    setDialogError(null);
    setCodeError(null);
    const saved = await saveNow();
    if (!saved) {
      setPending(false);
      setDialogError(
        'Your last change isn\u2019t saved yet. Fix what\u2019s marked, then publish.',
      );
      return;
    }
    const current = viewRef.current;
    const code = stepUp.code.trim();
    const outcome = await callAction(() =>
      publishItemAction({
        slug: current.slug,
        expectedVersion: current.version,
        expectedLiveVersion: current.liveVersion,
        idempotencyKey: publishKey,
        ...(current.needsCode && code ? { stepUp: { method: stepUp.method, code } } : {}),
      }),
    );
    setPending(false);
    if (!outcome.ok) {
      const error = outcome.error;
      if (error.code === 'STEP_UP_REQUIRED' || error.code === 'STEP_UP_INVALID') {
        setCodeError(error.fieldErrors?.stepUp?.[0] ?? error.message);
        requestAnimationFrame(() => codeRef.current?.focus());
        return;
      }
      setPublishKey(crypto.randomUUID());
      setDialogError(error.message);
      return;
    }
    setPublishKey(crypto.randomUUID());
    setStepUp((previous) => ({ ...previous, code: '' }));
    applyResult(outcome.data);
    const published = outcome.data.published;
    if (published) {
      const next = { ...viewRef.current, liveVersion: published.version };
      next.publishedAt = new Date().toISOString();
      viewRef.current = next;
      setView(next);
    }
    const list = await callAction(() => contentHistoryAction({ slug: current.slug }));
    if (list.ok) setVersions(list.data);
    done(`Published version ${published?.version ?? ''}. Customers see it at their next visit.`);
  };

  const discard = async () => {
    setPending(true);
    setDialogError(null);
    const outcome = await callAction(() =>
      discardChangesAction({ slug: view.slug, expectedVersion: viewRef.current.version }),
    );
    setPending(false);
    if (!outcome.ok) {
      setDialogError(outcome.error.message);
      return;
    }
    await reload();
    done('Changes discarded. This is what customers see.');
  };

  const restore = async (version: number) => {
    setPending(true);
    setDialogError(null);
    const saved = await saveNow();
    const outcome = saved
      ? await callAction(() =>
          restoreVersionAction({
            slug: view.slug,
            expectedVersion: viewRef.current.version,
            version,
          }),
        )
      : null;
    setPending(false);
    if (!outcome?.ok) {
      setDialogError(outcome?.error.message ?? 'Your last change isn\u2019t saved yet.');
      return;
    }
    await reload();
    done(`Version ${version} is back in the editor. Publish it when it reads right.`);
  };

  // ---------------------------------------------------------------- the form

  const set = (patch: Partial<Draft>) => setDraft((previous) => ({ ...previous, ...patch }));
  const setValue = (key: string, value: unknown) =>
    setDraft((previous) => ({ ...previous, values: { ...previous.values, [key]: value } }));
  const checkOf = (field: string) =>
    fieldError(failure, field) ??
    view.checks.find((check) => check.field === field && check.level === 'stop')?.words ??
    null;
  const documentProblem =
    failure && ['DOCUMENT_INVALID', 'DOCUMENT_TOO_LONG', 'LINK_NOT_ALLOWED'].includes(failure.code)
      ? failure.message
      : null;
  const state = itemState(
    { hasLive: view.liveVersion !== null, hasChanges: view.hasChanges },
    { isDemo: false },
  );
  const stops = view.checks.filter((check) => check.level === 'stop');

  let form;
  if (view.kind === 'PAGE') {
    const words = countWords(plainText(draft.document));
    form = (
      <>
        <Section id={`${id}-page`} title="Page">
          <TextField
            id={id}
            field="title"
            label="Title"
            value={draft.title}
            cap={60}
            readOnly={readOnly}
            error={checkOf('title')}
            onChange={(title) => set({ title })}
          />
          <div data-field="body">
            <div className="flex items-baseline justify-between gap-3">
              <p id={`${id}-body-label`} className={LABEL}>
                Page
              </p>
              <span className="text-caption text-neutral-3 tabular-nums">
                {words.toLocaleString('en-US')} words
              </span>
            </div>
            <p id={`${id}-body-hint`} className={HINT}>
              {view.slug === 'faq'
                ? 'Each Subheading is a question; everything under it is its answer. Headings group questions.'
                : 'Headings make the "On this page" list. Link a section with #its-heading.'}
            </p>
            <div className="mt-2">
              <BodyEditor
                key={editorKey}
                initial={draft.document}
                editable={!readOnly}
                labelledBy={`${id}-body-label`}
                describedBy={describedBy(`${id}-body-hint`, documentProblem && `${id}-body-error`)}
                invalid={Boolean(documentProblem)}
                linkOptions={PAGE_LINKS}
                onChange={(document) => set({ document })}
              />
            </div>
            <FieldError id={`${id}-body-error`}>{documentProblem}</FieldError>
          </div>
        </Section>
        {view.searchAllowed ? (
          <Section
            id={`${id}-search`}
            title="Search engines"
            lead="Optional. Left empty, search engines show the title and the site's description."
          >
            <TextField
              id={id}
              field="searchTitle"
              label="Search title"
              value={draft.searchTitle}
              cap={60}
              readOnly={readOnly}
              error={checkOf('searchTitle')}
              onChange={(searchTitle) => set({ searchTitle })}
            />
            <TextField
              id={id}
              field="searchDescription"
              label="Search description"
              hint="50 to 160 characters."
              value={draft.searchDescription}
              cap={160}
              multiline
              readOnly={readOnly}
              error={checkOf('searchDescription')}
              onChange={(searchDescription) => set({ searchDescription })}
            />
          </Section>
        ) : null}
      </>
    );
  } else if (view.slug === 'contact-and-footer') {
    form = (
      <Section
        id={`${id}-contact`}
        title="Contact and footer"
        lead="Shown on the contact page and in every page's footer."
      >
        <div className="grid gap-5 md:grid-cols-2">
          <TextField
            id={id}
            field="phone"
            type="tel"
            label="Phone"
            hint="A US number, like (617) 555-0142."
            value={text(draft.values, 'phone')}
            readOnly={readOnly}
            error={checkOf('phone')}
            onChange={(value) => setValue('phone', value)}
          />
          <TextField
            id={id}
            field="email"
            type="email"
            label="Email"
            value={text(draft.values, 'email')}
            readOnly={readOnly}
            error={checkOf('email')}
            onChange={(value) => setValue('email', value)}
          />
        </div>
        <TextField
          id={id}
          field="contactLine"
          label="Contact page line"
          value={text(draft.values, 'contactLine')}
          cap={CONTACT_LIMITS.contactLine.max}
          multiline
          readOnly={readOnly}
          error={checkOf('contactLine')}
          onChange={(value) => setValue('contactLine', value)}
        />
        <TextField
          id={id}
          field="hoursNote"
          label="Hours note (optional)"
          hint="Under the opening hours, like a holiday closing."
          value={text(draft.values, 'hoursNote')}
          cap={CONTACT_LIMITS.hoursNote.max}
          readOnly={readOnly}
          error={checkOf('hoursNote')}
          onChange={(value) => setValue('hoursNote', value)}
        />
        <TextField
          id={id}
          field="footerLine"
          label="Footer line"
          value={text(draft.values, 'footerLine')}
          cap={CONTACT_LIMITS.footerLine.max}
          readOnly={readOnly}
          error={checkOf('footerLine')}
          onChange={(value) => setValue('footerLine', value)}
        />
      </Section>
    );
  } else {
    form = (
      <Section
        id={`${id}-sharing`}
        title="Search and sharing"
        lead="The home page's title and description, and the picture links show when shared."
      >
        <TextField
          id={id}
          field="homeTitle"
          label="Home page title"
          value={text(draft.values, 'homeTitle')}
          cap={SEARCH_LIMITS.homeTitle.max}
          readOnly={readOnly}
          error={checkOf('homeTitle')}
          onChange={(value) => setValue('homeTitle', value)}
        />
        <TextField
          id={id}
          field="description"
          label="Description"
          hint="50 to 160 characters. Pages without their own description use it too."
          value={text(draft.values, 'description')}
          cap={SEARCH_LIMITS.description.max}
          multiline
          readOnly={readOnly}
          error={checkOf('description')}
          onChange={(value) => setValue('description', value)}
        />
        <SharingPicture
          view={view}
          picture={draft.values.picture}
          readOnly={readOnly}
          errorOf={checkOf}
          beforeAttach={saveNow}
          onAttached={reload}
          onChange={(picture) => setValue('picture', picture)}
        />
      </Section>
    );
  }

  const canPublish = view.canPublish && !readOnly;
  const publishBlocked = stops.length > 0 || (!view.hasChanges && view.liveVersion !== null);

  return (
    <AdminPage title="Site content" titleAs="p">
      <div className="mx-auto w-full max-w-[1440px] px-4 pb-20 lg:px-6">
        <div className="pt-6">
          <Button asChild variant="ghost" size="touch" className="-ml-3 text-neutral-1">
            <Link href="/admin/content">
              <ArrowLeft className="size-5" aria-hidden />
              Back to site content
            </Link>
          </Button>
        </div>
        <header className="mt-2 flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0 space-y-2">
            <ItemStateChip state={state} />
            <h1 className="font-heading text-title-2 break-words text-neutral-1">{view.name}</h1>
            <p className="text-body-5 text-neutral-3" aria-live="polite">
              <SaveLine state={save} readOnly={readOnly} />
              {view.liveVersion !== null ? ` · Version ${view.liveVersion} is live` : ''}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {view.liveVersion !== null ? (
              <Button asChild variant="outline" size="touch" className="bg-white">
                <a href={view.path} target="_blank" rel="noopener">
                  <ExternalLink className="size-4" aria-hidden />
                  View live
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
              </Button>
            ) : null}
            {!readOnly && view.hasChanges && view.liveVersion !== null ? (
              <Button
                type="button"
                variant="outline"
                size="touch"
                className="bg-white"
                onClick={() => {
                  setDialogError(null);
                  setDialog({ kind: 'discard' });
                }}
              >
                Discard changes
              </Button>
            ) : null}
            {canPublish ? (
              <Button
                type="button"
                size="touch"
                disabled={publishBlocked}
                onClick={() => {
                  setDialogError(null);
                  setCodeError(null);
                  setDialog({ kind: 'publish' });
                }}
              >
                Publish
              </Button>
            ) : null}
          </div>
        </header>

        <div className="mt-6 space-y-4">
          {readOnly ? (
            <FormAlert variant="info" icon={Lock}>
              Read-only in the demo. This is what customers see; changes waiting to be published
              stay hidden.
            </FormAlert>
          ) : null}
          {!readOnly && !view.canPublish ? (
            <FormAlert variant="info" icon={Lock}>
              Only an admin publishes this page. Your changes are saved for them to publish.
            </FormAlert>
          ) : null}
          {notice ? <FormAlert variant="success">{notice}</FormAlert> : null}
          {save.kind === 'stale' ? (
            <FormAlert
              variant="error"
              role="alert"
              action={
                <Button
                  type="button"
                  variant="ghost"
                  size="touch"
                  onClick={() => window.location.reload()}
                >
                  Reload
                </Button>
              }
            >
              {save.words}
            </FormAlert>
          ) : null}
          {save.kind === 'failed' && !documentProblem && !failure?.fieldErrors ? (
            <FormAlert variant="error" role="alert">
              {save.words}
            </FormAlert>
          ) : null}
        </div>

        <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start">
          <div className="max-w-3xl space-y-6">
            {form}
            <HistoryList
              versions={versions}
              readOnly={readOnly}
              onRestore={(version) => {
                setDialogError(null);
                setDialog({ kind: 'restore', version });
              }}
            />
          </div>
          {readOnly ? null : <ChecksList checks={view.checks} hasChanges={view.hasChanges} />}
        </div>
      </div>

      {dialog?.kind === 'publish' ? (
        <ActionDialog
          open
          title={`Publish ${view.name}?`}
          description="Customers see the new version at their next visit."
          pending={pending}
          safeLabel="Not now"
          actionLabel="Publish"
          pendingLabel="Publishing…"
          onClose={() => setDialog(null)}
          onSubmit={() => void publish()}
        >
          <p className="text-body-4 text-neutral-1">
            {view.liveVersion === null
              ? 'This becomes version 1.'
              : `This becomes version ${view.liveVersion + 1}; version ${view.liveVersion} stays in the history.`}
            {view.legal ? ' Signed-in customers see the new version at their next visit.' : ''}
          </p>
          {view.needsCode ? (
            <StepUpField
              method={stepUp.method}
              value={stepUp.code}
              error={codeError}
              disabled={false}
              inputRef={codeRef}
              hint="We ask for a code before a legal page changes, at most every 10 minutes."
              onChange={(code) => {
                setStepUp((previous) => ({ ...previous, code }));
                setCodeError(null);
              }}
              onSwap={() =>
                setStepUp((previous) => ({
                  method: previous.method === 'totp' ? 'backup' : 'totp',
                  code: '',
                }))
              }
            />
          ) : null}
          {dialogError ? (
            <FormAlert variant="error" role="alert">
              {dialogError}
            </FormAlert>
          ) : null}
        </ActionDialog>
      ) : null}
      {dialog?.kind === 'discard' ? (
        <ActionDialog
          open
          danger
          title="Discard your changes?"
          description="The editor goes back to what customers see."
          pending={pending}
          safeLabel="Keep editing"
          actionLabel="Discard changes"
          pendingLabel="Discarding…"
          onClose={() => setDialog(null)}
          onSubmit={() => void discard()}
        >
          <p className="text-body-4 text-neutral-1">
            Everything since version {view.liveVersion} was published goes. This can&apos;t be
            undone.
          </p>
          {dialogError ? (
            <FormAlert variant="error" role="alert">
              {dialogError}
            </FormAlert>
          ) : null}
        </ActionDialog>
      ) : null}
      {dialog?.kind === 'restore' ? (
        <ActionDialog
          open
          title={`Restore version ${dialog.version}?`}
          description="It replaces what's in the editor; nothing is published yet."
          pending={pending}
          safeLabel="Cancel"
          actionLabel="Restore"
          pendingLabel="Restoring…"
          onClose={() => setDialog(null)}
          onSubmit={() => void restore(dialog.version)}
        >
          <p className="text-body-4 text-neutral-1">
            Version {dialog.version} replaces what&apos;s in the editor. Customers keep seeing
            version {view.liveVersion} until you publish.
          </p>
          {dialogError ? (
            <FormAlert variant="error" role="alert">
              {dialogError}
            </FormAlert>
          ) : null}
        </ActionDialog>
      ) : null}
    </AdminPage>
  );
}
