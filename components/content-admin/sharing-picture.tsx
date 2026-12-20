'use client';

import { ImagePlus } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { attachSharingPictureAction } from '@/server/modules/content/actions';
import type { SiteTextView } from '@/server/modules/content/schema';
import {
  confirmUploadAction,
  requestUploadAction,
  uploadStatusAction,
} from '@/server/modules/uploads/actions';
import { Counter, describedBy, HINT, LABEL } from '@/components/blog-admin/fields';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { callAction } from '@/lib/action-result';
import { SOURCE_LABELS } from '@/lib/admin/menu-text';
import { SEARCH_LIMITS } from '@/lib/content/site-texts';
import { putWithProgress } from '@/lib/partner/upload';
import { CREDIT_SOURCES, type CreditSource } from '@/lib/photo-credit';

/*
 * The default sharing picture (F15 design 3.2, C §5.9): upload, wait for the check, then "Add
 * picture" joins it to the working copy (the server checks it is at least 1200 × 630). Its
 * description and credit are typed here and saved with the rest.
 */

const ACCEPTED = ['image/jpeg', 'image/png', 'image/webp', 'image/avif'] as const;
const acceptedType = (type: string) => ACCEPTED.find((known) => known === type);
const MAX_BYTES = 8 * 1024 * 1024;
const FORMAT_WORDS = 'Sharing pictures must be JPEG, PNG, WebP or AVIF, up to 8 MB.';
const SELECT =
  'mt-2 h-12 w-full appearance-none rounded-xl border border-input bg-white px-4 text-body-4 text-neutral-2 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid disabled:bg-neutral-7 disabled:text-neutral-1';

interface PictureValue {
  uploadId: string;
  alt: string;
  credit: { source: CreditSource; author: string } | null;
}

function pictureOf(value: unknown): PictureValue | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const fields = Object.fromEntries(Object.entries(value));
  if (typeof fields.uploadId !== 'string') return null;
  const credit =
    fields.credit !== null && typeof fields.credit === 'object'
      ? Object.fromEntries(Object.entries(fields.credit))
      : null;
  const source = CREDIT_SOURCES.find((key) => key === credit?.source);
  return {
    uploadId: fields.uploadId,
    alt: typeof fields.alt === 'string' ? fields.alt : '',
    credit:
      source && credit
        ? { source, author: typeof credit.author === 'string' ? credit.author : '' }
        : null,
  };
}

type Step = { kind: 'idle' } | { kind: 'uploading'; percent: number } | { kind: 'checking' };

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Asks about a just-uploaded picture until the background check answers. */
async function readyUrl(uploadId: string, stopped: () => boolean) {
  for (let attempt = 0; attempt < 40; attempt++) {
    // oxlint-disable-next-line no-await-in-loop
    await wait(1_500);
    if (stopped()) return null;
    // oxlint-disable-next-line no-await-in-loop
    const status = await callAction(() => uploadStatusAction({ uploadId }));
    if (!status.ok) continue;
    if (status.data.status === 'READY') return 'ready';
    if (status.data.status === 'REJECTED') return 'rejected';
  }
  return null;
}

export function SharingPicture({
  view,
  picture: raw,
  readOnly,
  errorOf,
  beforeAttach,
  onAttached,
  onChange,
}: {
  view: SiteTextView;
  picture: unknown;
  readOnly: boolean;
  errorOf: (field: string) => string | null;
  /** Saves what's typed first, so the version Add picture checks is current. */
  beforeAttach: () => Promise<boolean>;
  onAttached: () => Promise<void>;
  onChange: (picture: PictureValue | null) => void;
}) {
  const id = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const stoppedRef = useRef(false);
  const [step, setStep] = useState<Step>({ kind: 'idle' });
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(
    () => () => {
      stoppedRef.current = true;
      abort.current?.abort();
    },
    [],
  );

  const picture = pictureOf(raw);

  const start = async (file: File) => {
    setProblem(null);
    const contentType = acceptedType(file.type);
    if (!contentType || file.size > MAX_BYTES) {
      setProblem(FORMAT_WORDS);
      return;
    }
    setStep({ kind: 'uploading', percent: 0 });
    const asked = await callAction(() =>
      requestUploadAction({ purpose: 'SITE_IMAGE', contentType, sizeBytes: file.size }),
    );
    if (!asked.ok) {
      setStep({ kind: 'idle' });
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
      onProgress: (percent) => setStep({ kind: 'uploading', percent: Math.round(percent) }),
    });
    if (sent !== 'ok') {
      setStep({ kind: 'idle' });
      if (sent === 'failed') setProblem("The upload didn't finish. Try again.");
      return;
    }
    setStep({ kind: 'checking' });
    const confirmed = await callAction(() =>
      confirmUploadAction({ uploadId: asked.data.uploadId }),
    );
    const ready = confirmed.ok
      ? await readyUrl(asked.data.uploadId, () => stoppedRef.current)
      : null;
    if (ready !== 'ready') {
      setStep({ kind: 'idle' });
      setProblem(ready === 'rejected' ? FORMAT_WORDS : "The upload didn't finish. Try again.");
      return;
    }
    const saved = await beforeAttach();
    const attached = saved
      ? await callAction(() =>
          attachSharingPictureAction({
            expectedVersion: view.version,
            uploadId: asked.data.uploadId,
          }),
        )
      : null;
    setStep({ kind: 'idle' });
    if (!attached?.ok) {
      setProblem(attached?.error.message ?? "Your last change isn't saved yet.");
      return;
    }
    await onAttached();
  };

  const busy = step.kind !== 'idle';
  const altError = errorOf('alt');
  const creditError = errorOf('credit');
  const pictureError = problem ?? errorOf('picture');

  return (
    <div className="space-y-5 border-t border-neutral-6 pt-5" data-field="picture">
      <div>
        <p id={`${id}-label`} className={LABEL}>
          Sharing picture
        </p>
        {picture && view.picture ? (
          // oxlint-disable-next-line nextjs/no-img-element -- a stored upload's own URL, sized by its box
          <img
            src={view.picture.url}
            alt=""
            className="mt-2 aspect-[1200/630] w-full max-w-md rounded-xl border border-neutral-6 object-cover"
          />
        ) : (
          <p className={HINT}>No picture yet: links shared from the site show without one.</p>
        )}
        {readOnly ? null : (
          <div className="mt-3 flex flex-wrap gap-2">
            <input
              ref={fileRef}
              type="file"
              accept={ACCEPTED.join(',')}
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
              className="bg-white"
              disabled={busy}
              aria-describedby={describedBy(`${id}-format`, pictureError && `${id}-error`)}
              onClick={() => fileRef.current?.click()}
            >
              <ImagePlus className="size-4" aria-hidden />
              {step.kind === 'uploading'
                ? `Uploading… ${step.percent}%`
                : step.kind === 'checking'
                  ? 'Checking the picture…'
                  : picture
                    ? 'Replace picture'
                    : 'Add picture'}
            </Button>
            {picture ? (
              <Button type="button" variant="ghost" size="touch" onClick={() => onChange(null)}>
                Remove
              </Button>
            ) : null}
          </div>
        )}
        <p id={`${id}-format`} className={HINT}>
          JPEG, PNG, WebP or AVIF, at least 1200 × 630 pixels, up to 8 MB.
        </p>
        <FieldError id={`${id}-error`}>{pictureError}</FieldError>
      </div>
      {picture ? (
        <>
          <div data-field="alt">
            <div className="flex items-baseline justify-between gap-3">
              <label htmlFor={`${id}-alt`} className={LABEL}>
                Describe the picture
              </label>
              <Counter value={picture.alt} cap={SEARCH_LIMITS.alt.max} />
            </div>
            <Input
              id={`${id}-alt`}
              value={picture.alt}
              readOnly={readOnly}
              onChange={(event) => onChange({ ...picture, alt: event.target.value })}
              aria-invalid={altError ? true : undefined}
              aria-describedby={altError ? `${id}-alt-error` : undefined}
              className="mt-2 h-12"
            />
            <FieldError id={`${id}-alt-error`}>{altError}</FieldError>
          </div>
          <fieldset className="grid gap-4 md:grid-cols-2" data-field="credit">
            <legend className="mb-2 text-body-4 font-semibold text-neutral-1">Credit</legend>
            <div>
              <label htmlFor={`${id}-source`} className={LABEL}>
                Source
              </label>
              <select
                id={`${id}-source`}
                value={picture.credit?.source ?? ''}
                disabled={readOnly}
                aria-invalid={creditError ? true : undefined}
                onChange={(event) => {
                  const source = CREDIT_SOURCES.find((key) => key === event.target.value);
                  onChange({
                    ...picture,
                    credit: source ? { source, author: picture.credit?.author ?? '' } : null,
                  });
                }}
                className={SELECT}
              >
                <option value="" disabled>
                  Choose where it&apos;s from
                </option>
                {CREDIT_SOURCES.map((source) => (
                  <option key={source} value={source}>
                    {SOURCE_LABELS[source]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor={`${id}-author`} className={LABEL}>
                Photographer or owner
              </label>
              <Input
                id={`${id}-author`}
                value={picture.credit?.author ?? ''}
                readOnly={readOnly || !picture.credit}
                onChange={(event) =>
                  picture.credit
                    ? onChange({
                        ...picture,
                        credit: { ...picture.credit, author: event.target.value },
                      })
                    : undefined
                }
                className="mt-2 h-12"
              />
            </div>
            <FieldError id={`${id}-credit-error`}>{creditError}</FieldError>
          </fieldset>
        </>
      ) : null}
    </div>
  );
}
