'use client';

import { ImagePlus } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import {
  confirmUploadAction,
  requestUploadAction,
  uploadStatusAction,
} from '@/server/modules/uploads/actions';
import { CAMPAIGN_LIMITS } from '@/server/modules/campaigns/schema';
import { FieldError } from '@/components/ui/field';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { callAction } from '@/lib/action-result';
import type { BuilderValues } from '@/lib/admin/campaign-form';
import { counterOf } from '@/lib/admin/campaign-form';
import { putWithProgress } from '@/lib/partner/upload';
import { cn } from '@/lib/utils';

/*
 * The Home banner's picture (F12 design 2.7, U12): uploaded here (JPEG, PNG or WebP up to 8 MB,
 * re-encoded on the server with its metadata stripped) or an https address, then described for
 * screen readers or marked decorative. The thumbnail shows only once the server says it's ready.
 */

const ACCEPT = ['image/jpeg', 'image/png', 'image/webp'] as const;
const MAX_BYTES = 8 * 1024 * 1024;
const FORMAT_WORDS = 'Pictures must be JPEG, PNG or WebP, up to 8 MB.';
const STOPPED_WORDS = "The upload didn't finish. Try again.";

type Upload = { kind: 'idle' } | { kind: 'uploading'; percent: number } | { kind: 'checking' };

const isAccepted = (type: string): type is (typeof ACCEPT)[number] =>
  ACCEPT.some((accepted) => accepted === type);

export function PictureField({
  values,
  set,
  error,
  altError,
  readOnly,
}: {
  values: BuilderValues;
  set: (patch: Partial<BuilderValues>) => void;
  error: string | null;
  altError: string | null;
  readOnly: boolean;
}) {
  const id = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const [upload, setUpload] = useState<Upload>({ kind: 'idle' });
  const [problem, setProblem] = useState<string | null>(null);
  const [addressOpen, setAddressOpen] = useState(values.picture?.kind === 'url');
  useEffect(() => () => abort.current?.abort(), []);

  const start = async (file: File) => {
    setProblem(null);
    const contentType = file.type;
    if (!isAccepted(contentType) || file.size > MAX_BYTES) {
      setProblem(FORMAT_WORDS);
      return;
    }
    setUpload({ kind: 'uploading', percent: 0 });
    const asked = await callAction(() =>
      requestUploadAction({ purpose: 'BANNER', contentType, sizeBytes: file.size }),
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
    if (!confirmed.ok) {
      setUpload({ kind: 'idle' });
      setProblem(STOPPED_WORDS);
      return;
    }
    // The check is asked about one at a time, every 1.5 s, until it answers (F6's pipeline).
    for (let attempt = 0; attempt < 40; attempt++) {
      // oxlint-disable-next-line no-await-in-loop
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      if (controller.signal.aborted) return;
      // oxlint-disable-next-line no-await-in-loop
      const status = await callAction(() => uploadStatusAction({ uploadId: asked.data.uploadId }));
      if (!status.ok) continue;
      if (status.data.status === 'READY') {
        setUpload({ kind: 'idle' });
        set({
          picture: { kind: 'upload', uploadId: asked.data.uploadId, src: status.data.url },
          pictureAddress: '',
        });
        return;
      }
      if (status.data.status === 'REJECTED') {
        setUpload({ kind: 'idle' });
        setProblem(FORMAT_WORDS);
        return;
      }
    }
    setUpload({ kind: 'idle' });
    setProblem(STOPPED_WORDS);
  };

  const src =
    values.picture?.kind === 'upload' ? values.picture.src : (values.picture?.url ?? null);
  const shown = error ?? problem;
  const alt = counterOf(values.pictureAlt, CAMPAIGN_LIMITS.pictureAlt);

  return (
    <div className="space-y-4">
      {values.picture && src ? (
        <div className="grid grid-cols-[160px_1fr] items-start gap-4">
          {/* The uploaded or typed picture, as the banner will draw it. */}
          {/* oxlint-disable-next-line nextjs/no-img-element */}
          <img
            src={src}
            alt=""
            referrerPolicy="no-referrer"
            className="aspect-video w-full rounded-lg bg-neutral-7 object-cover"
          />
          {readOnly ? null : (
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                size="touch"
                onClick={() => fileRef.current?.click()}
              >
                Replace
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="touch"
                onClick={() =>
                  set({
                    picture: null,
                    pictureAddress: '',
                    pictureAlt: '',
                    pictureDecorative: null,
                  })
                }
              >
                Remove
              </Button>
            </div>
          )}
        </div>
      ) : upload.kind !== 'idle' ? (
        <div className="rounded-xl border border-dashed border-neutral-4 bg-neutral-8 p-6">
          {upload.kind === 'uploading' ? (
            <>
              <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-neutral-6">
                <div className="h-full bg-brand-strong" style={{ width: `${upload.percent}%` }} />
              </div>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-body-5 text-neutral-1">Uploading… {upload.percent}%</p>
                <Button
                  type="button"
                  variant="ghost"
                  size="touch"
                  onClick={() => {
                    abort.current?.abort();
                    setUpload({ kind: 'idle' });
                  }}
                >
                  Cancel upload
                </Button>
              </div>
            </>
          ) : (
            <p className="flex items-center gap-2 text-body-5 text-neutral-1">
              <Spinner className="size-4 motion-reduce:animate-none" />
              Getting it ready…
            </p>
          )}
        </div>
      ) : readOnly ? (
        <p className="text-body-4 text-neutral-1">No picture</p>
      ) : (
        <div
          className="rounded-xl border border-dashed border-neutral-4 bg-neutral-8 p-6 text-center"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            const file = event.dataTransfer.files[0];
            if (file) void start(file);
          }}
        >
          <ImagePlus className="mx-auto size-6 text-neutral-3" aria-hidden />
          <Button
            type="button"
            variant="outline"
            size="touch"
            className="mt-3 bg-white"
            aria-describedby={`${id}-formats`}
            onClick={() => fileRef.current?.click()}
          >
            Upload a picture
          </Button>
          <p id={`${id}-formats`} className="mt-2 text-body-5 text-neutral-3">
            JPEG, PNG or WebP, up to 8 MB.
          </p>
          <button
            type="button"
            onClick={() => setAddressOpen(true)}
            className="mt-1 inline-flex h-11 items-center text-body-5 font-medium text-neutral-1 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
          >
            Use an https address instead
          </button>
        </div>
      )}
      <input
        ref={fileRef}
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
      {addressOpen && !readOnly && values.picture?.kind !== 'upload' ? (
        <div>
          <label htmlFor={`${id}-url`} className="block text-body-4 font-medium text-neutral-1">
            Picture address
          </label>
          <Input
            id={`${id}-url`}
            type="url"
            inputMode="url"
            value={values.pictureAddress}
            aria-describedby={`${id}-url-hint${shown ? ` ${id}-error` : ''}`}
            aria-invalid={shown ? true : undefined}
            onChange={(event) => set({ pictureAddress: event.target.value })}
            onBlur={() => {
              const url = values.pictureAddress.trim();
              set({ picture: url ? { kind: 'url', url } : null });
            }}
            className="mt-2 h-12"
          />
          <p id={`${id}-url-hint`} className="mt-1 text-body-5 text-neutral-3">
            Must start with https://.
          </p>
        </div>
      ) : null}
      <FieldError id={`${id}-error`} data-field="picture">
        {shown}
      </FieldError>
      {values.picture ? (
        <fieldset
          data-field="pictureAlt"
          aria-describedby={altError ? `${id}-alt-error` : undefined}
          className="space-y-2"
        >
          <legend className="text-body-4 font-medium text-neutral-1">For screen readers</legend>
          <label className="flex min-h-12 items-center gap-3 text-body-4 text-neutral-1">
            <input
              type="radio"
              name={`${id}-describe`}
              className="size-5 accent-brand-strong"
              checked={values.pictureDecorative === false}
              disabled={readOnly}
              onChange={() => set({ pictureDecorative: false })}
            />
            Describe the picture
          </label>
          {values.pictureDecorative === false ? (
            <div className="pl-8">
              <div className="flex items-baseline justify-between gap-3">
                <label htmlFor={`${id}-alt`} className="text-body-5 font-medium text-neutral-2">
                  Description
                </label>
                <span
                  className={cn(
                    'text-caption tabular-nums',
                    alt.over ? 'font-medium text-destructive' : 'text-neutral-3',
                  )}
                >
                  {alt.words}
                </span>
              </div>
              <Input
                id={`${id}-alt`}
                value={values.pictureAlt}
                maxLength={CAMPAIGN_LIMITS.pictureAlt + 40}
                readOnly={readOnly}
                aria-invalid={altError ? true : undefined}
                aria-describedby={`${id}-alt-hint${altError ? ` ${id}-alt-error` : ''}`}
                onChange={(event) => set({ pictureAlt: event.target.value })}
                className="mt-1 h-12"
              />
              <p id={`${id}-alt-hint`} className="mt-1 text-body-5 text-neutral-3">
                Say what&apos;s in it, like &quot;A table of Korean barbecue dishes&quot;.
              </p>
            </div>
          ) : null}
          <label className="flex min-h-12 items-center gap-3 text-body-4 text-neutral-1">
            <input
              type="radio"
              name={`${id}-describe`}
              className="size-5 accent-brand-strong"
              checked={values.pictureDecorative === true}
              disabled={readOnly}
              onChange={() => set({ pictureDecorative: true })}
            />
            It&apos;s decorative (no description)
          </label>
          <FieldError id={`${id}-alt-error`}>{altError}</FieldError>
        </fieldset>
      ) : null}
    </div>
  );
}
