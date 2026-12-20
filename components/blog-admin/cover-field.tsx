'use client';

import { ImagePlus, Lock } from 'lucide-react';
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import {
  confirmUploadAction,
  requestUploadAction,
  uploadStatusAction,
} from '@/server/modules/uploads/actions';
import {
  BLOG_LIMITS,
  type CreditLicenseInput,
  type CreditView,
} from '@/server/modules/blog/schema';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { callAction } from '@/lib/action-result';
import { asksLicense, SOURCE_LABELS } from '@/lib/admin/menu-text';
import { putWithProgress } from '@/lib/partner/upload';
import { CREDIT_SOURCES } from '@/lib/photo-credit';
import { cn } from '@/lib/utils';
import { Counter } from './fields';

/*
 * The cover (F13 design 4.4): a JPEG, PNG or WebP up to 8 MB, re-encoded on the server with its
 * metadata stripped. It joins the post as soon as the upload is confirmed and shows once the
 * check says it's ready; publishing waits for that. Then its description (or decorative) and its
 * credit, which the post page prints under it.
 */

export type CoverValue =
  | { kind: 'none' }
  | { kind: 'upload'; uploadId: string; src: string | null; status: 'READY' | 'PENDING' | 'GONE' }
  | { kind: 'design-file'; src: string };

const ACCEPT = ['image/jpeg', 'image/png', 'image/webp'] as const;
const MAX_BYTES = 8 * 1024 * 1024;
const FORMAT_WORDS = 'Covers must be JPEG, PNG or WebP, up to 8 MB.';
const STOPPED_WORDS = "The upload didn't finish. Try again.";
const LABEL = 'block text-body-4 font-medium text-neutral-1';
const HINT = 'mt-1 text-body-5 text-neutral-3';
const SELECT =
  'mt-2 h-12 w-full appearance-none rounded-xl border border-input bg-white px-4 text-body-4 text-neutral-2 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid disabled:bg-neutral-7 disabled:text-neutral-1';

const USABLE_CHOICES: readonly { value: CreditLicenseInput; label: string }[] = [
  { value: 'CC0_1_0', label: 'CC0 1.0 (public domain)' },
  { value: 'CC_BY_2_0', label: 'CC BY 2.0' },
  { value: 'CC_BY_4_0', label: 'CC BY 4.0' },
];
const REFUSED_CHOICES: readonly { value: CreditLicenseInput; label: string }[] = [
  { value: 'CC_BY_SA', label: 'CC BY-SA' },
  { value: 'CC_BY_NC_ND', label: 'CC BY-NC or CC BY-ND' },
  { value: 'NOT_ALLOWED', label: "All rights reserved, or I don't know" },
];
const LICENSE_CHOICES = [...USABLE_CHOICES, ...REFUSED_CHOICES];

type Upload = { kind: 'idle' } | { kind: 'uploading'; percent: number } | { kind: 'checking' };

const isAccepted = (type: string): type is (typeof ACCEPT)[number] =>
  ACCEPT.some((accepted) => accepted === type);

const describedBy = (...ids: (string | false | null | undefined)[]) =>
  ids.filter(Boolean).join(' ') || undefined;

export function CoverField({
  cover,
  alt,
  decorative,
  credit,
  readOnly,
  errorOf,
  onChange,
}: {
  cover: CoverValue;
  alt: string;
  decorative: boolean;
  credit: CreditView;
  readOnly: boolean;
  errorOf: (field: string) => string | null;
  onChange: (patch: {
    cover?: CoverValue;
    coverAlt?: string;
    coverDecorative?: boolean;
    credit?: CreditView;
  }) => void;
}) {
  const id = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const [upload, setUpload] = useState<Upload>({ kind: 'idle' });
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  // A cover still being checked when the editor opens is asked about until it answers.
  const pendingId = cover.kind === 'upload' && cover.status === 'PENDING' ? cover.uploadId : null;
  const report = useEffectEvent(onChange);
  const refuse = useEffectEvent(() => setProblem(FORMAT_WORDS));
  useEffect(() => {
    if (!pendingId) return undefined;
    let stopped = false;
    const ask = async () => {
      for (let attempt = 0; attempt < 40; attempt++) {
        // oxlint-disable-next-line no-await-in-loop
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        if (stopped) return;
        // oxlint-disable-next-line no-await-in-loop
        const status = await callAction(() => uploadStatusAction({ uploadId: pendingId }));
        if (stopped || !status.ok) continue;
        if (status.data.status === 'READY') {
          report({
            cover: { kind: 'upload', uploadId: pendingId, src: status.data.url, status: 'READY' },
          });
          return;
        }
        if (status.data.status === 'REJECTED') {
          refuse();
          report({ cover: { kind: 'none' } });
          return;
        }
      }
    };
    void ask();
    return () => {
      stopped = true;
    };
  }, [pendingId]);

  const start = async (file: File) => {
    setProblem(null);
    const contentType = file.type;
    if (!isAccepted(contentType) || file.size > MAX_BYTES) {
      setProblem(FORMAT_WORDS);
      return;
    }
    setUpload({ kind: 'uploading', percent: 0 });
    const asked = await callAction(() =>
      requestUploadAction({ purpose: 'BLOG_COVER', contentType, sizeBytes: file.size }),
    );
    if (!asked.ok) {
      setUpload({ kind: 'idle' });
      setProblem(asked.error.code === 'INVALID_INPUT' ? FORMAT_WORDS : asked.error.message);
      return;
    }
    const controller = new AbortController();
    abort.current = controller;
    const sent = await putWithProgress({
      url: asked.data.url,
      file,
      headers: asked.data.headers,
      signal: controller.signal,
      onProgress: (percent) => setUpload({ kind: 'uploading', percent: Math.round(percent) }),
    });
    if (sent !== 'ok') {
      setUpload({ kind: 'idle' });
      if (sent === 'failed') setProblem(STOPPED_WORDS);
      return;
    }
    setUpload({ kind: 'checking' });
    const confirmed = await callAction(() =>
      confirmUploadAction({ uploadId: asked.data.uploadId }),
    );
    setUpload({ kind: 'idle' });
    if (!confirmed.ok) {
      setProblem(STOPPED_WORDS);
      return;
    }
    onChange({
      cover: { kind: 'upload', uploadId: asked.data.uploadId, src: null, status: 'PENDING' },
    });
  };

  const src = cover.kind === 'none' ? null : cover.src;
  const checking = cover.kind === 'upload' && cover.status === 'PENDING';
  const gone = cover.kind === 'upload' && cover.status === 'GONE';
  const coverError = errorOf('cover') ?? problem;
  const altError = errorOf('cover.alt');
  const own = credit.source === 'OWN';
  const setCredit = (patch: Partial<CreditView>) => onChange({ credit: { ...credit, ...patch } });
  const busy = upload.kind !== 'idle';

  const creditText = (
    field: 'author' | 'authorUrl' | 'originalUrl' | 'title',
    label: string,
    hint: string | null,
    cap: number | null,
    type: 'text' | 'url' = 'text',
  ) => {
    const error = errorOf(`cover.credit.${field}`);
    return (
      <div data-field={`cover.credit.${field}`}>
        <div className="flex items-baseline justify-between gap-3">
          <label htmlFor={`${id}-${field}`} className={LABEL}>
            {label}
          </label>
          {cap ? <Counter value={credit[field]} cap={cap} /> : null}
        </div>
        <Input
          id={`${id}-${field}`}
          type={type}
          value={field === 'author' && own ? 'Foodz' : credit[field]}
          readOnly={readOnly || (field === 'author' && own)}
          spellCheck={type === 'url' ? false : undefined}
          autoCapitalize={type === 'url' ? 'none' : undefined}
          onChange={(event) => setCredit({ [field]: event.target.value })}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(
            hint && `${id}-${field}-hint`,
            error && `${id}-${field}-error`,
          )}
          className="mt-2 h-12"
        />
        {hint ? (
          <p id={`${id}-${field}-hint`} className={HINT}>
            {hint}
          </p>
        ) : null}
        <FieldError id={`${id}-${field}-error`}>{error}</FieldError>
      </div>
    );
  };

  return (
    <div className="space-y-5">
      <div data-field="cover" className="space-y-3">
        {cover.kind === 'none' ? (
          <div className="flex aspect-[2/1] w-full max-w-xl flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-neutral-5 bg-neutral-7 text-center">
            <ImagePlus className="size-8 text-neutral-3" aria-hidden />
            <p className="text-body-4 text-neutral-3">No cover yet</p>
          </div>
        ) : (
          <div className="relative aspect-[2/1] w-full max-w-xl overflow-hidden rounded-xl bg-neutral-7">
            {src && !checking ? (
              // The cover as the post page crops it; the file comes from the storage host.
              // oxlint-disable-next-line nextjs/no-img-element
              <img
                src={src}
                alt=""
                referrerPolicy="no-referrer"
                className="size-full object-cover"
              />
            ) : (
              <div className="flex size-full items-center justify-center gap-2 text-body-4 text-neutral-3">
                {checking ? <Spinner className="size-5" aria-hidden /> : null}
                {checking ? 'Checking the picture…' : 'The picture is gone. Upload another.'}
              </div>
            )}
          </div>
        )}
        {cover.kind === 'design-file' ? (
          <p className={HINT}>
            This cover came with the site. Upload one of your own to credit it properly.
          </p>
        ) : null}
        {gone ? (
          <p className="text-body-5 font-medium text-destructive">
            This cover can&apos;t be shown any more. Upload another.
          </p>
        ) : null}
        {readOnly ? null : (
          <div className="flex flex-wrap items-center gap-3">
            <input
              ref={fileRef}
              id={`${id}-file`}
              type="file"
              accept={ACCEPT.join(',')}
              className="sr-only"
              tabIndex={-1}
              aria-hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void start(file);
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="touch"
              disabled={busy}
              aria-describedby={describedBy(`${id}-format`, coverError && `${id}-cover-error`)}
              onClick={() => fileRef.current?.click()}
            >
              {busy ? (
                <Spinner className="size-4" aria-hidden />
              ) : (
                <ImagePlus className="size-4" aria-hidden />
              )}
              {upload.kind === 'uploading'
                ? `Uploading… ${upload.percent}%`
                : upload.kind === 'checking'
                  ? 'Checking…'
                  : cover.kind === 'none'
                    ? 'Upload a cover'
                    : 'Replace the cover'}
            </Button>
            {cover.kind !== 'none' && !busy ? (
              <Button
                type="button"
                variant="ghost"
                size="touch"
                onClick={() => onChange({ cover: { kind: 'none' } })}
              >
                Remove
              </Button>
            ) : null}
          </div>
        )}
        <p id={`${id}-format`} className={HINT}>
          JPEG, PNG or WebP, up to 8 MB. Wide pictures work best; the page crops to 2:1.
        </p>
        <FieldError id={`${id}-cover-error`}>{coverError}</FieldError>
      </div>

      {cover.kind === 'none' ? null : (
        <>
          <div data-field="cover.alt">
            <label className="flex min-h-12 items-center gap-3 text-body-4 text-neutral-1">
              <input
                type="checkbox"
                checked={decorative}
                disabled={readOnly}
                onChange={(event) =>
                  onChange({
                    coverDecorative: event.target.checked,
                    ...(event.target.checked ? { coverAlt: '' } : {}),
                  })
                }
                className="size-5 shrink-0 accent-brand-strong"
              />
              Decorative: it adds nothing the title doesn&apos;t say
            </label>
            {decorative ? null : (
              <div className="mt-2">
                <div className="flex items-baseline justify-between gap-3">
                  <label htmlFor={`${id}-alt`} className={LABEL}>
                    Describe the cover
                  </label>
                  <Counter value={alt} cap={BLOG_LIMITS.coverAlt} />
                </div>
                <Input
                  id={`${id}-alt`}
                  value={alt}
                  readOnly={readOnly}
                  onChange={(event) => onChange({ coverAlt: event.target.value })}
                  aria-invalid={altError ? true : undefined}
                  aria-describedby={describedBy(`${id}-alt-hint`, altError && `${id}-alt-error`)}
                  className="mt-2 h-12"
                />
                <p id={`${id}-alt-hint`} className={HINT}>
                  For people who can&apos;t see it: &quot;A bowl of kimchi stew on a wooden
                  table&quot;.
                </p>
                <FieldError id={`${id}-alt-error`}>{altError}</FieldError>
              </div>
            )}
          </div>

          <fieldset className="space-y-4" data-field="cover.credit">
            <legend className="text-body-4 font-semibold text-neutral-1">Credit</legend>
            <div className="grid gap-4 md:grid-cols-2">
              <div data-field="cover.credit.source">
                <label htmlFor={`${id}-source`} className={LABEL}>
                  Source
                </label>
                <select
                  id={`${id}-source`}
                  value={credit.source ?? ''}
                  disabled={readOnly}
                  onChange={(event) => {
                    const source = CREDIT_SOURCES.find((key) => key === event.target.value) ?? null;
                    setCredit({
                      source,
                      license: source && asksLicense(source) ? credit.license : null,
                    });
                  }}
                  aria-invalid={errorOf('cover.credit.source') ? true : undefined}
                  className={SELECT}
                >
                  <option value="" disabled>
                    Choose where it&apos;s from
                  </option>
                  {Object.entries(SOURCE_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
                <FieldError>{errorOf('cover.credit.source')}</FieldError>
              </div>
              {credit.source === null ? null : (
                <>
                  {creditText('author', 'Author', null, BLOG_LIMITS.creditAuthor)}
                  {own ? null : (
                    <>
                      {creditText(
                        'authorUrl',
                        "Author's page (optional)",
                        "Links the author's name. Starts with https://.",
                        null,
                        'url',
                      )}
                      {creditText(
                        'originalUrl',
                        'Link to the original',
                        'The page where you found the picture.',
                        null,
                        'url',
                      )}
                    </>
                  )}
                  {asksLicense(credit.source)
                    ? creditText(
                        'title',
                        'Title of the original',
                        'CC BY pictures credit the original’s title.',
                        BLOG_LIMITS.creditTitle,
                      )
                    : null}
                  {asksLicense(credit.source) ? (
                    <div data-field="cover.credit.license">
                      <label htmlFor={`${id}-license`} className={LABEL}>
                        License
                      </label>
                      <select
                        id={`${id}-license`}
                        value={credit.license ?? ''}
                        disabled={readOnly}
                        onChange={(event) => {
                          const choice = LICENSE_CHOICES.find(
                            (item) => item.value === event.target.value,
                          );
                          if (choice) setCredit({ license: choice.value });
                        }}
                        aria-invalid={errorOf('cover.credit.license') ? true : undefined}
                        aria-describedby={describedBy(
                          errorOf('cover.credit.license') && `${id}-license-error`,
                        )}
                        className={SELECT}
                      >
                        <option value="" disabled>
                          Choose the license
                        </option>
                        <optgroup label="Can be used">
                          {USABLE_CHOICES.map((choice) => (
                            <option key={choice.value} value={choice.value}>
                              {choice.label}
                            </option>
                          ))}
                        </optgroup>
                        <optgroup label="Can't be used">
                          {REFUSED_CHOICES.map((choice) => (
                            <option key={choice.value} value={choice.value}>
                              {choice.label}
                            </option>
                          ))}
                        </optgroup>
                      </select>
                      <FieldError id={`${id}-license-error`}>
                        {errorOf('cover.credit.license')}
                      </FieldError>
                    </div>
                  ) : credit.source === 'UNSPLASH' || credit.source === 'PEXELS' ? (
                    <p
                      className={cn(
                        'flex items-center gap-1.5 self-end pb-3 text-body-4 text-neutral-1',
                      )}
                    >
                      <Lock className="size-3.5 text-neutral-3" aria-hidden />
                      {credit.source === 'UNSPLASH' ? 'Unsplash License' : 'Pexels License'}
                    </p>
                  ) : null}
                </>
              )}
            </div>
          </fieldset>
        </>
      )}
    </div>
  );
}
