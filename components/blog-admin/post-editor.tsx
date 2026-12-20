'use client';

import {
  ArrowLeft,
  CircleAlert,
  CircleCheck,
  Eye,
  Lock,
  TriangleAlert,
  WifiOff,
} from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import {
  cancelScheduleAction,
  deletePostDraftAction,
  featurePostAction,
  publishPostAction,
  republishPostAction,
  restoreDeletedPostAction,
  savePostAction,
  schedulePostAction,
  unpublishPostAction,
} from '@/server/modules/blog/actions';
import { saveTagAction } from '@/server/modules/blog/tag-actions';
import {
  BLOG_LIMITS,
  type CheckAnchor,
  type CreditView,
  type EditorContext,
  POST_TAGS_MAX,
  type PostActionResult,
  type PostEditorView,
  type TagOption,
} from '@/server/modules/blog/schema';
import { AdminPage } from '@/components/admin/admin-page';
import { ActionDialog } from '@/components/board/dialogs/action-dialog';
import { TagBadge } from '@/components/blog/tag-badge';
import { FormAlert } from '@/components/forms/form-alert';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  type ActionFailure,
  type ActionOutcome,
  callAction,
  fieldError,
  withoutFieldError,
} from '@/lib/action-result';
import { announce } from '@/lib/announce';
import { postAddressFromTitle } from '@/lib/blog-address';
import { countWords, plainText, readingMinutes } from '@/lib/content/document';
import { isSitePath } from '@/lib/navigation';
import { cn } from '@/lib/utils';
import { BodyEditor } from './body-editor';
import { FeaturedChip, PostStateChip, staffWhen } from './chips';
import { CoverField, type CoverValue } from './cover-field';
import { CARD, Counter, describedBy, HINT, LABEL, Section } from './fields';

/*
 * The post editor (F13 design 4): a new post or a saved one. Everything typed is saved a moment
 * after typing stops, version-checked so two editors never overwrite each other; the checklist
 * says what publishing still needs, and the header holds the state's actions. The demo admin and
 * a deleted post get the same page, read-only.
 */

const READ_ONLY_WORDS = 'Read-only in the demo';
const AUTOSAVE_MS = 2_000;
const BLOG_PATH: Route = '/admin/blog';

interface Values {
  title: string;
  slug: string;
  excerpt: string;
  document: unknown;
  cover: CoverValue;
  coverAlt: string;
  coverDecorative: boolean;
  credit: CreditView;
  tagIds: string[];
  searchTitle: string;
  searchDescription: string;
}

type SaveState =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved'; at: string }
  | { kind: 'failed'; words: string }
  | { kind: 'offline' }
  | { kind: 'stale'; words: string };

type DialogKind = 'publish' | 'schedule' | 'unpublish' | 'delete' | null;

const EMPTY_CREDIT: CreditView = {
  source: null,
  author: '',
  authorUrl: '',
  originalUrl: '',
  title: '',
  license: null,
};

function valuesOf(view: PostEditorView | null): Values {
  if (!view) {
    return {
      title: '',
      slug: '',
      excerpt: '',
      document: { type: 'doc', content: [] },
      cover: { kind: 'none' },
      coverAlt: '',
      coverDecorative: false,
      credit: EMPTY_CREDIT,
      tagIds: [],
      searchTitle: '',
      searchDescription: '',
    };
  }
  return {
    title: view.title,
    slug: view.slug,
    excerpt: view.excerpt,
    document: view.document,
    cover:
      view.cover.kind === 'upload'
        ? {
            kind: 'upload',
            uploadId: view.cover.uploadId,
            src: view.cover.src,
            status: view.cover.status,
          }
        : view.cover,
    coverAlt: view.coverAlt,
    coverDecorative: view.coverDecorative,
    credit: view.credit,
    tagIds: view.tagIds,
    searchTitle: view.searchTitle,
    searchDescription: view.searchDescription,
  };
}

/** What a save compares: the cover's picture is the server's, so only its id counts. */
const snapshotOf = (values: Values) =>
  JSON.stringify({
    ...values,
    cover: values.cover.kind === 'upload' ? values.cover.uploadId : values.cover.kind,
  });

const FIELD_OF_ANCHOR: Record<CheckAnchor, string> = {
  title: 'title',
  address: 'slug',
  excerpt: 'excerpt',
  body: 'document',
  tags: 'tags',
  cover: 'cover',
  'cover:description': 'cover.alt',
  'cover:credit': 'cover.credit',
  'search:title': 'searchTitle',
  'search:description': 'searchDescription',
};

function focusField(field: string) {
  const box = document.querySelector<HTMLElement>(`[data-field="${field}"]`);
  if (!box) return;
  box.scrollIntoView({ block: 'center', behavior: 'smooth' });
  const target = box.querySelector<HTMLElement>(
    'input:not([type=file]):not([aria-hidden]), textarea, select, [contenteditable=true], button',
  );
  target?.focus({ preventScroll: true });
}

function editHref(id: string): Route {
  const href = `/admin/blog/${id}`;
  return isSitePath(href) ? href : BLOG_PATH;
}

function previewHref(id: string): Route {
  const href = `/admin/blog/${id}/preview`;
  return isSitePath(href) ? href : BLOG_PATH;
}

/** Tomorrow at 9:00 in the store's zone, as the schedule dialog's starting values. */
function tomorrowAt9(timeZone: string, now: Date) {
  const next = new Date(now.getTime() + 24 * 3_600_000);
  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(next);
  return { date, time: '09:00' };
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

export function PostEditor({
  initial,
  context,
  demo,
}: {
  initial: PostEditorView | null;
  context: EditorContext;
  /** The demo admin on a new post: the form, read-only. */
  demo: boolean;
}) {
  const id = useId();
  const [newId] = useState(() => crypto.randomUUID());
  const [values, setValues] = useState<Values>(() => valuesOf(initial));
  const [view, setView] = useState<PostEditorView | null>(initial);
  const [failure, setFailure] = useState<ActionFailure | null>(null);
  const [save, setSave] = useState<SaveState>({ kind: 'idle' });
  const [autoAddress, setAutoAddress] = useState(
    () =>
      !initial?.everPublished &&
      (!initial?.slug || initial.slug === postAddressFromTitle(initial.title)),
  );
  const [tags, setTags] = useState<TagOption[]>(context.tags);
  const [newTag, setNewTag] = useState('');
  const [tagProblem, setTagProblem] = useState<string | null>(null);
  const [tagPending, setTagPending] = useState(false);
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [schedule, setSchedule] = useState(() =>
    tomorrowAt9(initial?.timeZone ?? 'America/New_York', new Date()),
  );
  const [reason, setReason] = useState('');

  const [savedSnapshot, setSavedSnapshot] = useState(() => snapshotOf(valuesOf(initial)));
  const savedRef = useRef(savedSnapshot);
  const valuesRef = useRef(values);
  const viewRef = useRef(view);
  const inflight = useRef<Promise<PostEditorView | null> | null>(null);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const readOnly = demo || (view?.readOnly ?? false);
  const stale = save.kind === 'stale';
  const snapshot = snapshotOf(values);
  const dirty = snapshot !== savedSnapshot;

  useEffect(() => {
    valuesRef.current = values;
  }, [values]);
  useEffect(() => {
    viewRef.current = view;
  }, [view]);
  useEffect(
    () => () => {
      if (retryTimer.current) clearTimeout(retryTimer.current);
    },
    [],
  );

  const saveNow = async (): Promise<PostEditorView | null> => {
    if (inflight.current) await inflight.current;
    const current = valuesRef.current;
    const sent = snapshotOf(current);
    if (sent === savedRef.current) return viewRef.current;
    const base = viewRef.current;
    const run = (async () => {
      setSave({ kind: 'saving' });
      const outcome = await callAction(() =>
        savePostAction({
          ...(base ? { postId: base.id, expectedVersion: base.version } : {}),
          newId,
          key: crypto.randomUUID(),
          title: current.title,
          slug: current.slug,
          excerpt: current.excerpt,
          document: current.document,
          cover: {
            kind: current.cover.kind,
            uploadId: current.cover.kind === 'upload' ? current.cover.uploadId : null,
            alt: current.coverDecorative ? '' : current.coverAlt,
            decorative: current.coverDecorative,
            credit: current.credit,
          },
          tagIds: current.tagIds,
          searchTitle: current.searchTitle,
          searchDescription: current.searchDescription,
        }),
      );
      if (outcome.ok) {
        const next = outcome.data.view;
        savedRef.current = sent;
        setSavedSnapshot(sent);
        viewRef.current = next;
        setView(next);
        setFailure(null);
        setSave({ kind: 'saved', at: next.editedAt });
        if (outcome.data.created) {
          window.history.replaceState(null, '', editHref(outcome.data.postId));
        }
        return next;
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
          Math.max(2, error.retryAfterSeconds ?? 3) * 1_000,
        );
      } else {
        setFailure(error);
        setSave({ kind: 'failed', words: error.message });
      }
      return null;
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

  // Back online: what waited saves.
  const flushOnline = useEffectEvent(() => {
    if (save.kind === 'offline') void saveNow();
  });
  useEffect(() => {
    window.addEventListener('online', flushOnline);
    return () => window.removeEventListener('online', flushOnline);
  }, []);

  // Leaving with a change not saved yet asks first (the browser's own prompt).
  useEffect(() => {
    if (readOnly || (!dirty && save.kind !== 'saving')) return undefined;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, readOnly, save.kind]);

  const set = (patch: Partial<Values>, fields: string[] = Object.keys(patch)) => {
    setValues((previous) => ({ ...previous, ...patch }));
    setFailure((previous) =>
      fields.reduce((left, field) => withoutFieldError(left, field), previous),
    );
  };
  const errorOf = (field: string) => fieldError(failure, field) ?? null;

  const words = countWords(plainText(values.document));
  const documentProblem =
    failure && ['DOCUMENT_INVALID', 'DOCUMENT_TOO_LONG', 'LINK_NOT_ALLOWED'].includes(failure.code)
      ? failure.message
      : null;
  const slugLocked = view?.everPublished ?? false;

  // ---------------------------------------------------------------- the state's actions

  const step = async (
    run: (current: PostEditorView) => Promise<ActionOutcome<PostActionResult>>,
  ) => {
    setPending(true);
    setDialogError(null);
    const saved = (await saveNow()) ?? viewRef.current;
    if (!saved) {
      setPending(false);
      setDialogError('Save the post first: give it a title.');
      return;
    }
    const outcome = await run(saved);
    setPending(false);
    if (!outcome.ok) {
      setDialogError(outcome.error.fieldErrors?.time?.[0] ?? outcome.error.message);
      return;
    }
    viewRef.current = outcome.data.view;
    setView(outcome.data.view);
    setDialog(null);
    setNotice(outcome.data.notice);
    announce(outcome.data.notice);
  };

  const state = view?.state ?? 'draft';
  const canPublish = !readOnly && (view?.canPublish ?? !demo);
  const stops = view?.checks.stops ?? [];
  const warnings = view?.checks.warnings ?? [];

  const addTag = async () => {
    const name = newTag.trim();
    if (!name) return;
    setTagPending(true);
    setTagProblem(null);
    const outcome = await callAction(() => saveTagAction({ name, color: (tags.length % 8) + 1 }));
    setTagPending(false);
    if (!outcome.ok) {
      setTagProblem(outcome.error.fieldErrors?.name?.[0] ?? outcome.error.message);
      return;
    }
    const tag = outcome.data.tag;
    setTags((previous) => [...previous, tag].toSorted((a, b) => a.name.localeCompare(b.name)));
    setNewTag('');
    if (values.tagIds.length < POST_TAGS_MAX) set({ tagIds: [...values.tagIds, tag.id] }, ['tags']);
  };

  // ---------------------------------------------------------------- header

  const title = values.title.trim() || (view ? 'Untitled post' : 'New post');
  const headerActions = readOnly ? (
    state === 'deleted' && !demo && view?.canDelete ? (
      <Button
        type="button"
        size="touch"
        disabled={pending}
        onClick={() =>
          void step((current) => callAction(() => restoreDeletedPostAction({ postId: current.id })))
        }
      >
        Restore
      </Button>
    ) : null
  ) : (
    <>
      {state === 'draft' && canPublish ? (
        <>
          <Button type="button" size="touch" onClick={() => setDialog('publish')}>
            Publish
          </Button>
          <Button
            type="button"
            variant="outline"
            size="touch"
            className="bg-white"
            onClick={() => setDialog('schedule')}
          >
            Schedule
          </Button>
        </>
      ) : null}
      {state === 'scheduled' && canPublish ? (
        <>
          <Button type="button" size="touch" onClick={() => setDialog('publish')}>
            Publish now
          </Button>
          <Button
            type="button"
            variant="outline"
            size="touch"
            className="bg-white"
            disabled={pending}
            onClick={() =>
              void step((current) =>
                callAction(() =>
                  cancelScheduleAction({ postId: current.id, expectedVersion: current.version }),
                ),
              )
            }
          >
            Cancel the schedule
          </Button>
        </>
      ) : null}
      {state === 'published' && canPublish ? (
        <>
          <Button
            type="button"
            variant="outline"
            size="touch"
            className="bg-white"
            disabled={pending}
            onClick={() =>
              void step((current) =>
                callAction(() => featurePostAction({ postId: current.id, on: !current.featured })),
              )
            }
          >
            {view?.featured ? 'Stop featuring' : 'Feature on the blog'}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="touch"
            className="bg-white"
            onClick={() => setDialog('unpublish')}
          >
            Unpublish
          </Button>
        </>
      ) : null}
      {state === 'unpublished' && canPublish ? (
        <Button type="button" size="touch" onClick={() => setDialog('publish')}>
          Publish again
        </Button>
      ) : null}
      {view && (state === 'draft' || state === 'scheduled') && view.canDelete ? (
        <Button
          type="button"
          variant="ghost"
          size="touch"
          className="text-destructive"
          onClick={() => setDialog('delete')}
        >
          Delete
        </Button>
      ) : null}
    </>
  );

  // ---------------------------------------------------------------- checklist

  const checklist = (
    <aside aria-labelledby={`${id}-checks`} className={cn(CARD, 'space-y-4')}>
      <h2 id={`${id}-checks`} className="text-body-3 font-semibold text-neutral-1">
        Before publishing
      </h2>
      {!view ? (
        <p className={HINT}>The checklist shows once the post is saved: start with its title.</p>
      ) : stops.length === 0 ? (
        <p className="flex gap-2 text-body-4 text-neutral-1">
          <CircleCheck className="mt-0.5 size-5 shrink-0 text-brand-strong" aria-hidden />
          {view.checks.ready}
        </p>
      ) : (
        <p className="text-body-4 text-neutral-2">{view.checks.summary}</p>
      )}
      {stops.length > 0 ? (
        <ul className="space-y-2">
          {stops.map((check) => (
            <li key={check.code} className="flex gap-2 text-body-5 text-neutral-2">
              <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
              <button
                type="button"
                className="text-left underline underline-offset-4 hover:text-neutral-1"
                onClick={() => focusField(FIELD_OF_ANCHOR[check.anchor])}
              >
                {check.words}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {warnings.length > 0 ? (
        <ul className="space-y-2 border-t border-neutral-6 pt-3">
          {warnings.map((check) => (
            <li key={check.code} className="flex gap-2 text-body-5 text-neutral-2">
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-neutral-3" aria-hidden />
              <button
                type="button"
                className="text-left underline underline-offset-4 hover:text-neutral-1"
                onClick={() => focusField(FIELD_OF_ANCHOR[check.anchor])}
              >
                {check.words}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </aside>
  );

  // ---------------------------------------------------------------- the form

  const titleError = errorOf('title');
  const slugError = errorOf('slug');
  const excerptError = errorOf('excerpt');
  const searchTitleError = errorOf('searchTitle');
  const searchDescriptionError = errorOf('searchDescription');
  const tagsError = errorOf('tagIds') ?? errorOf('tags');

  return (
    <AdminPage title="Blog" titleAs="p">
      <div className="mx-auto w-full max-w-[1440px] px-4 pb-20 lg:px-6">
        <div className="pt-6">
          <Button asChild variant="ghost" size="touch" className="-ml-3 text-neutral-1">
            <Link href={BLOG_PATH}>
              <ArrowLeft className="size-5" aria-hidden />
              Back to the blog
            </Link>
          </Button>
        </div>
        <header className="mt-2 flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <PostStateChip state={state} />
              {view?.featured ? <FeaturedChip /> : null}
            </div>
            <h1 className="font-heading text-title-2 break-words text-neutral-1">{title}</h1>
            <p className="text-body-5 text-neutral-3" aria-live="polite">
              <SaveLine state={save} readOnly={readOnly} />
              {view?.state === 'scheduled' && view.scheduledFor
                ? ` · Goes live ${staffWhen(view.scheduledFor)}`
                : ''}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {view ? (
              <Button asChild variant="outline" size="touch" className="bg-white">
                <Link href={previewHref(view.id)} target="_blank" rel="noopener">
                  <Eye className="size-4" aria-hidden />
                  Preview
                  <span className="sr-only"> (opens in a new tab)</span>
                </Link>
              </Button>
            ) : null}
            {headerActions}
          </div>
        </header>

        <div className="mt-6 space-y-4">
          {demo || (view?.readOnly && !view.deletedAt) ? (
            <FormAlert variant="info" icon={Lock}>
              {READ_ONLY_WORDS}. You can look around; nothing here is saved.
            </FormAlert>
          ) : null}
          {view?.deletedAt ? (
            <FormAlert variant="warning">
              This draft is deleted. {view.canDelete ? 'Restore it to edit it.' : ''}
            </FormAlert>
          ) : null}
          {view?.state === 'unpublished' && view.unpublishedReason ? (
            <FormAlert variant="info">Unpublished: {view.unpublishedReason}</FormAlert>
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
            <Section id={`${id}-basics`} title="Title and address">
              <div data-field="title">
                <div className="flex items-baseline justify-between gap-3">
                  <label htmlFor={`${id}-title`} className={LABEL}>
                    Title
                  </label>
                  <Counter value={values.title} cap={BLOG_LIMITS.titlePublishMax} />
                </div>
                <Input
                  id={`${id}-title`}
                  value={values.title}
                  readOnly={readOnly}
                  onChange={(event) => {
                    const next = event.target.value;
                    set(
                      autoAddress
                        ? { title: next, slug: postAddressFromTitle(next) }
                        : { title: next },
                      ['title', 'slug'],
                    );
                  }}
                  aria-invalid={titleError ? true : undefined}
                  aria-describedby={describedBy(titleError && `${id}-title-error`)}
                  className="mt-2 h-12 text-body-3"
                />
                <FieldError id={`${id}-title-error`}>{titleError}</FieldError>
              </div>
              <div data-field="slug">
                <label htmlFor={`${id}-slug`} className={LABEL}>
                  Address
                </label>
                <div className="mt-2 flex items-center rounded-xl border border-input bg-white focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring focus-within:outline-solid">
                  <span className="pl-4 text-body-4 text-neutral-3" aria-hidden>
                    /blog/
                  </span>
                  <input
                    id={`${id}-slug`}
                    value={values.slug}
                    readOnly={readOnly || slugLocked}
                    spellCheck={false}
                    autoCapitalize="none"
                    onChange={(event) => {
                      setAutoAddress(false);
                      set({ slug: event.target.value });
                    }}
                    aria-invalid={slugError ? true : undefined}
                    aria-describedby={describedBy(
                      `${id}-slug-hint`,
                      slugError && `${id}-slug-error`,
                    )}
                    className="h-12 min-w-0 flex-1 rounded-r-xl bg-transparent pr-4 text-body-4 text-neutral-2 outline-none read-only:text-neutral-3"
                  />
                </div>
                <p id={`${id}-slug-hint`} className={HINT}>
                  {slugLocked
                    ? 'A published post keeps its address, so links to it keep working.'
                    : 'Lowercase letters, numbers and hyphens. It follows the title until you change it.'}
                </p>
                <FieldError id={`${id}-slug-error`}>{slugError}</FieldError>
              </div>
            </Section>

            <Section
              id={`${id}-excerpt-title`}
              title="Excerpt"
              lead="The lines under the title on the blog's cards: 50 to 200 characters."
            >
              <div data-field="excerpt">
                <div className="flex items-baseline justify-between gap-3">
                  <label htmlFor={`${id}-excerpt`} className={LABEL}>
                    Excerpt
                  </label>
                  <Counter value={values.excerpt} cap={BLOG_LIMITS.excerptPublishMax} />
                </div>
                <Textarea
                  id={`${id}-excerpt`}
                  value={values.excerpt}
                  readOnly={readOnly}
                  rows={3}
                  onChange={(event) => set({ excerpt: event.target.value })}
                  aria-invalid={excerptError ? true : undefined}
                  aria-describedby={describedBy(excerptError && `${id}-excerpt-error`)}
                  className="mt-2"
                />
                <FieldError id={`${id}-excerpt-error`}>{excerptError}</FieldError>
              </div>
            </Section>

            <section aria-labelledby={`${id}-body`} className={cn(CARD, 'space-y-3')}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 id={`${id}-body`} className="text-body-3 font-semibold text-neutral-1">
                  Body
                </h2>
                <p id={`${id}-words`} className="text-caption text-neutral-3 tabular-nums">
                  {words.toLocaleString('en-US')} {words === 1 ? 'word' : 'words'} ·{' '}
                  {readingMinutes(words)} min read
                </p>
              </div>
              <div data-field="document">
                <BodyEditor
                  initial={values.document}
                  editable={!readOnly}
                  labelledBy={`${id}-body`}
                  describedBy={describedBy(`${id}-words`, documentProblem && `${id}-body-error`)}
                  invalid={Boolean(documentProblem)}
                  onChange={(document) => set({ document }, ['document'])}
                />
                <FieldError id={`${id}-body-error`}>{documentProblem}</FieldError>
              </div>
            </section>

            <Section
              id={`${id}-cover`}
              title="Cover"
              lead="Shown on the blog's cards and at the top of the post."
            >
              <CoverField
                cover={values.cover}
                alt={values.coverAlt}
                decorative={values.coverDecorative}
                credit={values.credit}
                readOnly={readOnly}
                errorOf={errorOf}
                onChange={(patch) => set(patch, ['cover', 'cover.alt', 'cover.credit'])}
              />
            </Section>

            <Section
              id={`${id}-tags`}
              title="Tags"
              lead={`Up to ${POST_TAGS_MAX}. Readers can browse the blog by tag.`}
            >
              <fieldset
                data-field="tags"
                aria-describedby={describedBy(tagsError && `${id}-tags-error`)}
              >
                <legend className="sr-only">Tags</legend>
                {tags.length === 0 ? (
                  <p className={HINT}>No tags yet.</p>
                ) : (
                  <ul className="flex flex-wrap gap-2">
                    {tags.map((tag) => {
                      const checked = values.tagIds.includes(tag.id);
                      const full = !checked && values.tagIds.length >= POST_TAGS_MAX;
                      return (
                        <li key={tag.id}>
                          <label
                            className={cn(
                              'flex min-h-11 cursor-pointer items-center gap-2 rounded-full border px-3 text-body-5',
                              checked
                                ? 'border-neutral-1 bg-neutral-7'
                                : 'border-neutral-6 bg-white',
                              (readOnly || full) && 'cursor-not-allowed opacity-60',
                            )}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={readOnly || full}
                              onChange={() =>
                                set(
                                  {
                                    tagIds: checked
                                      ? values.tagIds.filter((tagId) => tagId !== tag.id)
                                      : [...values.tagIds, tag.id],
                                  },
                                  ['tags', 'tagIds'],
                                )
                              }
                              className="size-4 accent-brand-strong"
                            />
                            <TagBadge name={tag.name} color={tag.color} />
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                )}
                <FieldError id={`${id}-tags-error`}>{tagsError}</FieldError>
              </fieldset>
              {context.canCreateTag && !readOnly ? (
                <div className="flex flex-wrap items-end gap-3">
                  <div className="min-w-0 flex-1">
                    <label htmlFor={`${id}-new-tag`} className={LABEL}>
                      New tag
                    </label>
                    <Input
                      id={`${id}-new-tag`}
                      value={newTag}
                      maxLength={BLOG_LIMITS.tagName * 2}
                      onChange={(event) => {
                        setNewTag(event.target.value);
                        setTagProblem(null);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          void addTag();
                        }
                      }}
                      aria-invalid={tagProblem ? true : undefined}
                      aria-describedby={describedBy(tagProblem && `${id}-new-tag-error`)}
                      className="mt-2 h-12"
                    />
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="touch"
                    disabled={tagPending || newTag.trim() === ''}
                    onClick={() => void addTag()}
                  >
                    Add tag
                  </Button>
                  <FieldError id={`${id}-new-tag-error`} className="w-full">
                    {tagProblem}
                  </FieldError>
                </div>
              ) : null}
            </Section>

            <Section
              id={`${id}-search`}
              title="Search results"
              lead="How the post shows in search engines. Leave the title empty to use the post's."
            >
              <div data-field="searchTitle">
                <div className="flex items-baseline justify-between gap-3">
                  <label htmlFor={`${id}-search-title`} className={LABEL}>
                    Search title (optional)
                  </label>
                  <Counter value={values.searchTitle} cap={BLOG_LIMITS.searchTitlePublish} />
                </div>
                <Input
                  id={`${id}-search-title`}
                  value={values.searchTitle}
                  readOnly={readOnly}
                  onChange={(event) => set({ searchTitle: event.target.value })}
                  aria-invalid={searchTitleError ? true : undefined}
                  aria-describedby={describedBy(searchTitleError && `${id}-search-title-error`)}
                  className="mt-2 h-12"
                />
                <FieldError id={`${id}-search-title-error`}>{searchTitleError}</FieldError>
              </div>
              <div data-field="searchDescription">
                <div className="flex items-baseline justify-between gap-3">
                  <label htmlFor={`${id}-search-description`} className={LABEL}>
                    Search description
                  </label>
                  <Counter
                    value={values.searchDescription}
                    cap={BLOG_LIMITS.searchDescriptionMax}
                  />
                </div>
                <Textarea
                  id={`${id}-search-description`}
                  value={values.searchDescription}
                  readOnly={readOnly}
                  rows={3}
                  onChange={(event) => set({ searchDescription: event.target.value })}
                  aria-invalid={searchDescriptionError ? true : undefined}
                  aria-describedby={describedBy(
                    `${id}-search-description-hint`,
                    searchDescriptionError && `${id}-search-description-error`,
                  )}
                  className="mt-2"
                />
                <p id={`${id}-search-description-hint`} className={HINT}>
                  50 to 160 characters. Without one, search engines pick lines from the post.
                </p>
                <FieldError id={`${id}-search-description-error`}>
                  {searchDescriptionError}
                </FieldError>
              </div>
            </Section>
          </div>
          <div className="lg:sticky lg:top-20">{checklist}</div>
        </div>
      </div>

      <ActionDialog
        open={dialog === 'publish'}
        title={state === 'unpublished' ? `Publish ${title} again?` : `Publish ${title}?`}
        description="The post shows on the blog at once."
        pending={pending}
        safeLabel="Cancel"
        actionLabel={state === 'unpublished' ? 'Publish again' : 'Publish'}
        pendingLabel="Publishing…"
        blocked={stops.length > 0}
        blockedReason={stops.length > 0 ? view?.checks.summary : null}
        footerNote="Readers see it at the next page load."
        onClose={() => {
          setDialog(null);
          setDialogError(null);
        }}
        onSubmit={() =>
          void step((current) =>
            callAction(() =>
              current.state === 'unpublished'
                ? republishPostAction({ postId: current.id, expectedVersion: current.version })
                : publishPostAction({ postId: current.id, expectedVersion: current.version }),
            ),
          )
        }
      >
        <p className="text-body-4 text-neutral-2">
          {stops.length > 0
            ? 'Fix what the checklist asks first.'
            : (view?.checks.ready ?? 'Ready to publish.')}
        </p>
        {dialogError ? <FieldError>{dialogError}</FieldError> : null}
      </ActionDialog>

      <ActionDialog
        open={dialog === 'schedule'}
        title={`Schedule ${title}`}
        description="Pick when the post goes live."
        pending={pending}
        safeLabel="Cancel"
        actionLabel="Schedule"
        pendingLabel="Scheduling…"
        blocked={stops.length > 0}
        blockedReason={stops.length > 0 ? view?.checks.summary : null}
        footerNote={`Times are the store's (${view?.timeZone ?? 'America/New_York'}).`}
        onClose={() => {
          setDialog(null);
          setDialogError(null);
        }}
        onSubmit={() =>
          void step((current) =>
            callAction(() =>
              schedulePostAction({
                postId: current.id,
                expectedVersion: current.version,
                date: schedule.date,
                time: schedule.time,
              }),
            ),
          )
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor={`${id}-date`} className={LABEL}>
              Date
            </label>
            <Input
              id={`${id}-date`}
              type="date"
              value={schedule.date}
              onChange={(event) => setSchedule({ ...schedule, date: event.target.value })}
              className="mt-2 h-12"
            />
          </div>
          <div>
            <label htmlFor={`${id}-time`} className={LABEL}>
              Time
            </label>
            <Input
              id={`${id}-time`}
              type="time"
              value={schedule.time}
              aria-invalid={dialogError ? true : undefined}
              aria-describedby={describedBy(dialogError && `${id}-schedule-error`)}
              onChange={(event) => setSchedule({ ...schedule, time: event.target.value })}
              className="mt-2 h-12"
            />
          </div>
        </div>
        <FieldError id={`${id}-schedule-error`}>{dialogError}</FieldError>
      </ActionDialog>

      <ActionDialog
        open={dialog === 'unpublish'}
        title={`Unpublish ${title}?`}
        description="The post leaves the blog at once."
        pending={pending}
        safeLabel="Keep it published"
        actionLabel="Unpublish"
        pendingLabel="Unpublishing…"
        danger
        footerNote="Links to it show “not found” until it's published again."
        onClose={() => {
          setDialog(null);
          setDialogError(null);
        }}
        onSubmit={() =>
          void step((current) =>
            callAction(() =>
              unpublishPostAction({
                postId: current.id,
                expectedVersion: current.version,
                ...(reason.trim() ? { reason } : {}),
              }),
            ),
          )
        }
      >
        <div>
          <div className="flex items-baseline justify-between gap-3">
            <label htmlFor={`${id}-reason`} className={LABEL}>
              Reason (optional, staff only)
            </label>
            <Counter value={reason} cap={BLOG_LIMITS.unpublishReason} />
          </div>
          <Textarea
            id={`${id}-reason`}
            value={reason}
            rows={3}
            onChange={(event) => setReason(event.target.value)}
            className="mt-2"
          />
        </div>
        {dialogError ? <FieldError>{dialogError}</FieldError> : null}
      </ActionDialog>

      <ActionDialog
        open={dialog === 'delete'}
        title={`Delete ${title}?`}
        description="The draft moves to Recently deleted."
        pending={pending}
        safeLabel="Keep it"
        actionLabel="Delete"
        pendingLabel="Deleting…"
        danger
        footerNote="You can restore it from Recently deleted."
        onClose={() => {
          setDialog(null);
          setDialogError(null);
        }}
        onSubmit={() =>
          void step((current) =>
            callAction(() =>
              deletePostDraftAction({ postId: current.id, expectedVersion: current.version }),
            ),
          )
        }
      >
        <p className="text-body-4 text-neutral-2">
          It never went public, so nothing on the blog changes.
        </p>
        {dialogError ? <FieldError>{dialogError}</FieldError> : null}
      </ActionDialog>
    </AdminPage>
  );
}
