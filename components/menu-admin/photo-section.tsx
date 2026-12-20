'use client';

import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Camera,
  Circle,
  CircleAlert,
  ImagePlus,
  Lock,
  Star,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import { type ReactNode, useId, useRef, useState } from 'react';
import { CREDIT_SOURCES, DISH_LIMITS } from '@/server/modules/dishes/schema';
import { FormAlert } from '@/components/forms/form-alert';
import { Input } from '@/components/promotions/fields';
import type { PhotoTile, PhotoUploads } from '@/components/support/photo-tiles';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import { Spinner } from '@/components/ui/spinner';
import { announce } from '@/lib/announce';
import { counterOf } from '@/lib/admin/campaign-form';
import type { CreditValues, PhotoItem } from '@/lib/admin/menu-form';
import {
  asksLicense,
  photoAddLabel,
  REFUSED_LICENSE_CHOICES,
  SOURCE_LABELS,
  USABLE_LICENSE_CHOICES,
} from '@/lib/admin/menu-text';
import { ordinal } from '@/server/modules/promotions/words';
import { PHOTO_ACCEPT } from '@/lib/photo-uploads';
import { useMediaQuery } from '@/lib/use-media-query';
import { cn } from '@/lib/utils';
import { CoverChip, PhotoPlate } from './chips';

/*
 * Photos and credits (F12.5 design 3.9, 3.10): up to six, in order, the first the cover. A new
 * file goes up through the menu photo queue (checked, then a card); a photo with a background is
 * offered "Crop to a circle"; a removal waits for the save with its own Undo. Each photo has its
 * description for screen readers and, unless it came with the seed, its credit.
 */

const LABEL = 'block text-body-4 font-medium text-neutral-1';
const HINT = 'mt-1 text-body-5 text-neutral-3';
const SELECT =
  'mt-2 h-12 w-full appearance-none rounded-xl border border-input bg-white px-4 text-body-4 text-neutral-2 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid disabled:bg-neutral-7 disabled:text-neutral-1';

export const MENU_PHOTO_WORDS = {
  tooBig: 'Photos can be up to 8 MB.',
  couldNotUse: "This isn't a photo we can use. Upload a JPEG, PNG, WebP or AVIF.",
  stopped: "This photo didn't finish uploading. Try again.",
};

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

const describedBy = (...ids: (string | false | null | undefined)[]) =>
  ids.filter(Boolean).join(' ') || undefined;

// ------------------------------------------------------------------ the credit

function CreditFields({
  index,
  credit,
  readOnly,
  errors,
  onChange,
}: {
  index: number;
  credit: CreditValues;
  readOnly: boolean;
  errors: Record<string, string>;
  onChange: (next: CreditValues) => void;
}) {
  const id = useId();
  const at = `photos.${index}.credit`;
  const own = credit.source === 'OWN';
  const err = (field: string) => errors[`${at}.${field}`] ?? null;
  const set = (patch: Partial<CreditValues>) => onChange({ ...credit, ...patch });
  const text = (
    field: 'author' | 'authorUrl' | 'originalUrl' | 'title',
    label: string,
    hint: string | null,
    cap: number | null,
    type: 'text' | 'url' = 'text',
  ) => {
    const error = err(field);
    return (
      <div data-field={`${at}.${field}`}>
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
          onChange={(event) => set({ [field]: event.target.value })}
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
  const sourceError = err('source');
  const licenseError = err('license');
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <div data-field={`${at}.source`}>
        <label htmlFor={`${id}-source`} className={LABEL}>
          Source
        </label>
        <select
          id={`${id}-source`}
          value={credit.source}
          disabled={readOnly}
          onChange={(event) => {
            const source = CREDIT_SOURCES.find((key) => key === event.target.value);
            if (source) {
              set({ source, license: asksLicense(source) ? credit.license : '' });
            }
          }}
          aria-invalid={sourceError ? true : undefined}
          aria-describedby={describedBy(sourceError && `${id}-source-error`)}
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
        <FieldError id={`${id}-source-error`}>{sourceError}</FieldError>
      </div>
      {credit.source === '' ? null : (
        <>
          {text('author', 'Author', null, DISH_LIMITS.creditAuthorMax)}
          {own ? null : (
            <>
              {text(
                'authorUrl',
                "Author's page (optional)",
                "Links the author's name. Starts with https://.",
                null,
                'url',
              )}
              {text(
                'originalUrl',
                'Link to the original',
                'The page where you found the photo.',
                null,
                'url',
              )}
            </>
          )}
          {asksLicense(credit.source)
            ? text(
                'title',
                'Title of the original',
                'CC BY photos credit the original’s title.',
                DISH_LIMITS.creditTitleMax,
              )
            : null}
          {asksLicense(credit.source) ? (
            <div data-field={`${at}.license`}>
              <label htmlFor={`${id}-license`} className={LABEL}>
                License
              </label>
              <select
                id={`${id}-license`}
                value={credit.license}
                disabled={readOnly}
                onChange={(event) => {
                  const all = [...USABLE_LICENSE_CHOICES, ...REFUSED_LICENSE_CHOICES];
                  const choice = all.find((item) => item.value === event.target.value);
                  if (choice) set({ license: choice.value });
                }}
                aria-invalid={licenseError ? true : undefined}
                aria-describedby={describedBy(licenseError && `${id}-license-error`)}
                className={SELECT}
              >
                <option value="" disabled>
                  Choose the license
                </option>
                <optgroup label="Can be used">
                  {USABLE_LICENSE_CHOICES.map((choice) => (
                    <option key={choice.value} value={choice.value}>
                      {choice.label}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Can't be used">
                  {REFUSED_LICENSE_CHOICES.map((choice) => (
                    <option key={choice.value} value={choice.value}>
                      {choice.label}
                    </option>
                  ))}
                </optgroup>
              </select>
              <FieldError id={`${id}-license-error`}>{licenseError}</FieldError>
            </div>
          ) : credit.source === 'UNSPLASH' || credit.source === 'PEXELS' ? (
            <p className="flex items-center gap-1.5 self-end pb-3 text-body-4 text-neutral-1">
              <Lock className="size-3.5 text-neutral-3" aria-hidden />
              {credit.source === 'UNSPLASH' ? 'Unsplash License' : 'Pexels License'}
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

/** "Photo by Jane Doe on Unsplash": the words customers read, worked out from the fields. */
function creditSummary(credit: CreditValues): string {
  if (credit.source === 'OWN') return 'Our own photo. Customers see no credit line for it.';
  if (credit.source === 'UNSPLASH' || credit.source === 'PEXELS') {
    return `Photo by ${credit.author} on ${SOURCE_LABELS[credit.source]}`;
  }
  const license = USABLE_LICENSE_CHOICES.find((choice) => choice.value === credit.license);
  const tail = license ? `, ${license.label.replace(' (public domain)', '')}` : '';
  return credit.title
    ? `“${credit.title}” by ${credit.author}${tail}`
    : `Photo by ${credit.author}${tail}`;
}

// ------------------------------------------------------------------ one photo

function PhotoCard({
  photo,
  index,
  count,
  readOnly,
  errors,
  onChange,
  onMove,
  onCover,
  onRemove,
  onKeep,
}: {
  photo: PhotoItem;
  index: number;
  count: number;
  readOnly: boolean;
  errors: Record<string, string>;
  onChange: (next: PhotoItem) => void;
  onMove: (by: -1 | 1, button: HTMLElement) => void;
  onCover: () => void;
  onRemove: () => void;
  onKeep: () => void;
}) {
  const id = useId();
  const number = index + 1;
  const altError = errors[`photos.${index}.alt`] ?? null;
  const creditId = `${id}-credit`;
  if (photo.removed) {
    return (
      <li
        data-photo={photo.key}
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-neutral-4 px-4 py-3"
      >
        <p className="text-body-5 text-neutral-1">This photo will be removed when you save.</p>
        <Button type="button" variant="outline" size="touch" data-keep onClick={onKeep}>
          Undo<span className="sr-only"> removing the photo</span>
        </Button>
      </li>
    );
  }
  const altField = (
    <div data-field={`photos.${index}.alt`}>
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={`${id}-alt`} className={LABEL}>
          {index === 0 ? 'Description' : `Describe photo ${number}`}
        </label>
        <Counter value={photo.alt} cap={DISH_LIMITS.altMax} />
      </div>
      <Input
        id={`${id}-alt`}
        value={photo.alt}
        readOnly={readOnly}
        onChange={(event) => onChange({ ...photo, alt: event.target.value })}
        aria-invalid={altError ? true : undefined}
        aria-describedby={describedBy(`${id}-alt-hint`, altError && `${id}-alt-error`)}
        className="mt-2 h-12"
      />
      <p id={`${id}-alt-hint`} className={HINT}>
        {index === 0
          ? "For example 'Japchae from above, with sesame and spring onion'."
          : "For people who can't see it, for example 'Japchae from above, with sesame and spring onion'."}
      </p>
      <FieldError id={`${id}-alt-error`}>{altError}</FieldError>
    </div>
  );
  return (
    <li data-photo={photo.key} className="rounded-2xl border border-neutral-6 bg-white p-4 md:p-5">
      <div className="flex items-start gap-4">
        <PhotoPlate src={photo.url} className="size-24 md:size-28" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-body-4 font-semibold text-neutral-1">Photo {number}</h3>
            {index === 0 ? <CoverChip /> : null}
          </div>
          <p className="text-body-5 text-neutral-3 [overflow-wrap:anywhere]">{photo.madeWords}</p>
          {readOnly ? null : (
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                size="icon-touch"
                aria-label={`Move photo ${number} up`}
                aria-disabled={index === 0 || undefined}
                data-move="up"
                onClick={(event) => {
                  if (index > 0) onMove(-1, event.currentTarget);
                }}
                className="aria-disabled:opacity-50"
              >
                <ArrowUp className="size-5" aria-hidden />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="icon-touch"
                aria-label={`Move photo ${number} down`}
                aria-disabled={index === count - 1 || undefined}
                data-move="down"
                onClick={(event) => {
                  if (index < count - 1) onMove(1, event.currentTarget);
                }}
                className="aria-disabled:opacity-50"
              >
                <ArrowDown className="size-5" aria-hidden />
              </Button>
              {index > 0 ? (
                <Button type="button" variant="outline" size="touch" onClick={onCover}>
                  <Star className="size-4" aria-hidden />
                  Make cover
                </Button>
              ) : null}
              <Button type="button" variant="ghost" size="touch" onClick={onRemove}>
                <Trash2 className="size-4" aria-hidden />
                Remove<span className="sr-only"> photo {number}</span>
              </Button>
            </div>
          )}
        </div>
      </div>
      <div className="mt-4 space-y-5">
        {index === 0 ? (
          <fieldset>
            <legend className={LABEL}>For screen readers</legend>
            <div className="mt-1">
              {(
                [
                  { value: true, label: 'Decorative: the dish name is next to it' },
                  { value: false, label: 'Describe the photo' },
                ] as const
              ).map((choice) => (
                <label
                  key={String(choice.value)}
                  className="flex min-h-12 items-center gap-3 text-body-4 text-neutral-1"
                >
                  <input
                    type="radio"
                    name={`${id}-decorative`}
                    checked={photo.decorative === choice.value}
                    disabled={readOnly}
                    onChange={() => onChange({ ...photo, decorative: choice.value })}
                    className="size-5 shrink-0 accent-brand-strong"
                  />
                  {choice.label}
                </label>
              ))}
            </div>
            {photo.decorative ? null : altField}
          </fieldset>
        ) : (
          altField
        )}
        {photo.seeded ? (
          <FormAlert variant="info">
            {photo.madeWords === 'From the original design file'
              ? 'From the original design file. Its source is unknown, so replace it before launch.'
              : 'This photo came with the seed and keeps its credit.'}
          </FormAlert>
        ) : photo.credit ? (
          <fieldset>
            <legend className={LABEL}>Credit</legend>
            {photo.creditOpen || (!readOnly && photo.credit.source === '') ? (
              <div id={creditId} className="mt-3">
                <CreditFields
                  index={index}
                  credit={photo.credit}
                  readOnly={readOnly}
                  errors={errors}
                  onChange={(credit) => onChange({ ...photo, credit })}
                />
              </div>
            ) : (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-body-4 text-neutral-1 [overflow-wrap:anywhere]">
                  {photo.credit.source === '' ? 'No credit yet.' : creditSummary(photo.credit)}
                </p>
                {readOnly ? null : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="touch"
                    aria-expanded={false}
                    aria-controls={creditId}
                    onClick={() => onChange({ ...photo, creditOpen: true })}
                  >
                    Change credit
                  </Button>
                )}
              </div>
            )}
          </fieldset>
        ) : null}
        {photo.soft ? (
          <p className="flex gap-2 text-body-5 text-neutral-1">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning-strong" aria-hidden />
            It may look soft on large screens.
          </p>
        ) : null}
      </div>
    </li>
  );
}

// ------------------------------------------------------------------ an upload on its way

function UploadRow({
  tile,
  onRemove,
  onCrop,
  onUse,
}: {
  tile: PhotoTile;
  onRemove: () => void;
  onCrop: () => void;
  onUse: () => void;
}) {
  const { state } = tile;
  let body: ReactNode = null;
  let tone = 'border-neutral-6 bg-white';
  if (state.kind === 'uploading') {
    body = (
      <>
        <span aria-hidden className="size-24 shrink-0 rounded-full bg-neutral-7" />
        <div className="min-w-0 flex-1 space-y-2">
          <p className="text-body-4 text-neutral-1">
            {state.stalled ? 'Still uploading' : `Uploading ${state.percent}%`}
          </p>
          <progress
            value={state.percent}
            max={100}
            aria-label="Uploading the photo"
            className="block h-1.5 w-full appearance-none overflow-hidden rounded-full bg-neutral-6 [&::-moz-progress-bar]:bg-brand-strong [&::-webkit-progress-bar]:bg-neutral-6 [&::-webkit-progress-value]:bg-brand-strong"
          />
        </div>
        <Button type="button" variant="ghost" size="touch" onClick={onRemove}>
          Cancel upload
        </Button>
      </>
    );
  } else if (state.kind === 'checking' || state.kind === 'cropping') {
    body = (
      <>
        <span aria-hidden className="size-24 shrink-0 rounded-full bg-neutral-7" />
        <p className="flex flex-1 items-center gap-2 text-body-4 text-neutral-1">
          <Spinner className="size-4 motion-reduce:animate-none" />
          {state.kind === 'checking' ? 'Checking…' : 'Cropping…'}
        </p>
      </>
    );
  } else if (state.kind === 'refused') {
    tone = 'border-destructive bg-tag-4-bg';
    body = (
      <>
        <p className="flex flex-1 gap-2 text-body-4 text-neutral-1">
          <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
          {state.message}
        </p>
        <Button type="button" variant="ghost" size="touch" onClick={onRemove}>
          Dismiss
        </Button>
      </>
    );
  } else if (state.kind === 'background') {
    tone = 'border-warning-strong bg-tag-6-bg';
    body = (
      <>
        {/* oxlint-disable-next-line nextjs/no-img-element */}
        <img
          src={state.previewUrl}
          alt=""
          referrerPolicy="no-referrer"
          className="size-24 shrink-0 rounded-xl object-cover"
        />
        <div className="min-w-0 flex-1 space-y-3">
          <p className="text-body-4 text-neutral-1">{state.words}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="touch" onClick={onCrop}>
              <Circle className="size-4" aria-hidden />
              Crop to a circle
            </Button>
            <Button type="button" variant="ghost" size="touch" onClick={onRemove}>
              Remove
            </Button>
          </div>
        </div>
      </>
    );
  } else if (state.kind === 'ready' && state.croppedFrom) {
    body = (
      <>
        <div aria-hidden className="flex shrink-0 items-center gap-2">
          {/* oxlint-disable-next-line nextjs/no-img-element */}
          <img
            src={state.croppedFrom}
            alt=""
            referrerPolicy="no-referrer"
            className="size-16 rounded-xl object-cover"
          />
          <ArrowRight className="size-4 text-neutral-3" />
          <PhotoPlate src={state.url} className="size-28" />
        </div>
        <div className="min-w-0 flex-1 space-y-3">
          <p className="text-body-5 text-neutral-1">
            We cropped the largest circle from the middle. If it&apos;s off center, remove it and
            crop the photo yourself before uploading.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="touch" onClick={onUse}>
              Use the circle
            </Button>
            <Button type="button" variant="ghost" size="touch" onClick={onRemove}>
              Remove
            </Button>
          </div>
        </div>
      </>
    );
  }
  if (!body) return null;
  return (
    <li className={cn('flex flex-wrap items-center gap-4 rounded-2xl border p-4', tone)}>{body}</li>
  );
}

// ------------------------------------------------------------------ the section

export function PhotoSection({
  photos,
  uploads,
  readOnly,
  readOnlyWords,
  errors,
  onChange,
  onUseCircle,
}: {
  photos: PhotoItem[];
  uploads: PhotoUploads;
  readOnly: boolean;
  readOnlyWords: string | null;
  errors: Record<string, string>;
  onChange: (next: PhotoItem[]) => void;
  onUseCircle: (tile: PhotoTile) => void;
}) {
  const id = useId();
  const listRef = useRef<HTMLOListElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const desktop = useMediaQuery('(hover: hover) and (pointer: fine)');
  const [over, setOver] = useState(false);
  const [cut, setCut] = useState<string | null>(null);
  const shown = photos.filter((photo) => !photo.removed);
  const placed = new Set(photos.flatMap((photo) => (photo.tileKey ? [photo.tileKey] : [])));
  const waiting = uploads.tiles.filter((tile) => !placed.has(tile.key));
  const holding = waiting.filter((tile) => tile.state.kind !== 'refused').length;
  const room = Math.max(0, DISH_LIMITS.photosMax - shown.length - holding);
  const full = room === 0;
  const error = errors.photos ?? null;

  const add = (files: FileList | File[]) => {
    const list = Array.from(files);
    if (list.length === 0) return;
    setCut(null);
    if (list.length > room) {
      const words =
        room === 1
          ? 'You can add 1 more photo, so the first 1 was added.'
          : `You can add ${room} more photos, so the first ${room} were added.`;
      setCut(words);
      announce(words);
    }
    uploads.add(list.slice(0, room));
  };

  const update = (index: number, next: PhotoItem) =>
    onChange(photos.map((photo, at) => (at === index ? next : photo)));

  const move = (from: number, to: number, button: HTMLElement) => {
    const next = [...photos];
    const [item] = next.splice(from, 1);
    if (!item) return;
    next.splice(to, 0, item);
    onChange(next);
    const live = next.filter((photo) => !photo.removed);
    const place = live.indexOf(item) + 1;
    announce(
      place === 1
        ? `Photo ${from + 1} is now the cover.`
        : `Photo ${from + 1} moved to ${ordinal(place)} of ${live.length}.`,
    );
    // Focus stays on the button pressed, now on its new card.
    const which = button.dataset.move;
    requestAnimationFrame(() => {
      const card = listRef.current?.querySelector(`[data-photo="${CSS.escape(item.key)}"]`);
      const again = card?.querySelector<HTMLElement>(`[data-move="${which}"]`);
      if (again && again.getAttribute('aria-disabled') !== 'true') again.focus();
      else card?.querySelector<HTMLElement>('[data-move]:not([aria-disabled="true"])')?.focus();
    });
  };

  return (
    <div className="space-y-4">
      {readOnly ? (
        readOnlyWords ? (
          <p className="text-body-5 text-neutral-3">{readOnlyWords}</p>
        ) : null
      ) : full ? (
        <p className="text-body-5 text-neutral-3">Dishes can have up to 6 photos.</p>
      ) : (
        <div
          className={cn(
            desktop && 'rounded-2xl border-2 border-dashed p-4',
            desktop && (over ? 'border-brand-strong bg-neutral-8' : 'border-neutral-4'),
          )}
          onDragOver={(event) => {
            if (!desktop) return;
            event.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(event) => {
            if (!desktop) return;
            event.preventDefault();
            setOver(false);
            add(event.dataTransfer.files);
          }}
        >
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-lg border border-input bg-white px-4 text-button-1 font-medium text-neutral-1 hover:bg-neutral-7 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring has-[:focus-visible]:outline-solid">
              <input
                ref={inputRef}
                type="file"
                multiple
                accept={PHOTO_ACCEPT}
                aria-label={photoAddLabel(shown.length + holding, DISH_LIMITS.photosMax)}
                aria-describedby={`${id}-rules`}
                className="sr-only"
                onChange={(event) => {
                  if (event.target.files) add(event.target.files);
                  event.target.value = '';
                }}
              />
              <ImagePlus className="size-4" aria-hidden />
              Add photos
            </label>
            {desktop ? (
              <p className="text-body-5 text-neutral-3">or drop photos here</p>
            ) : (
              <label className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-lg border border-input bg-white px-4 text-button-1 font-medium text-neutral-1 hover:bg-neutral-7 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring has-[:focus-visible]:outline-solid">
                <input
                  type="file"
                  accept={PHOTO_ACCEPT}
                  capture="environment"
                  aria-describedby={`${id}-rules`}
                  className="sr-only"
                  onChange={(event) => {
                    if (event.target.files) add(event.target.files);
                    event.target.value = '';
                  }}
                />
                <Camera className="size-4" aria-hidden />
                Take a photo
              </label>
            )}
          </div>
          <p id={`${id}-rules`} className="mt-2 text-body-5 text-neutral-3">
            JPEG, PNG, WebP or AVIF, up to 8 MB, at least 600 px on the short side. Cut-outs with a
            transparent background sit on our plate as they are.
          </p>
        </div>
      )}
      {cut ? <p className="text-body-5 text-neutral-1">{cut}</p> : null}
      {uploads.message ? (
        <p className="flex gap-2 text-body-5 text-neutral-1">
          <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
          {uploads.message}
        </p>
      ) : null}
      <FieldError>{error}</FieldError>
      {photos.length === 0 && waiting.length === 0 ? (
        <div className="flex items-center gap-4">
          <PhotoPlate src={null} className="size-24" />
          <p className="text-body-5 text-neutral-1">No photo yet. Customers see an empty plate.</p>
        </div>
      ) : (
        <ol ref={listRef} className="space-y-3">
          {photos.map((photo, index) => {
            const liveIndex = photos.slice(0, index).filter((item) => !item.removed).length;
            return (
              <PhotoCard
                key={photo.key}
                photo={photo}
                index={liveIndex}
                count={shown.length}
                readOnly={readOnly}
                errors={errors}
                onChange={(next) => update(index, next)}
                onMove={(by, button) => {
                  // Moves step over removed rows: they keep no place.
                  let to = index + by;
                  while (photos[to]?.removed) to += by;
                  if (to < 0 || to >= photos.length) return;
                  move(index, to, button);
                }}
                onCover={() => {
                  const next = [photo, ...photos.filter((item) => item !== photo)];
                  onChange(next);
                  announce(`Photo ${liveIndex + 1} is now the cover.`);
                  requestAnimationFrame(() => {
                    const card = listRef.current?.querySelector(
                      `[data-photo="${CSS.escape(photo.key)}"]`,
                    );
                    card?.querySelector<HTMLElement>('[data-move="down"]')?.focus();
                  });
                }}
                onRemove={() => {
                  if (photo.kind === 'new') {
                    onChange(photos.filter((item) => item !== photo));
                    if (photo.tileKey) uploads.remove(photo.tileKey);
                    requestAnimationFrame(() => inputRef.current?.focus());
                    announce(`Photo ${liveIndex + 1} removed.`);
                    return;
                  }
                  update(index, { ...photo, removed: true });
                  announce('This photo will be removed when you save.');
                  requestAnimationFrame(() =>
                    listRef.current
                      ?.querySelector(`[data-photo="${CSS.escape(photo.key)}"] [data-keep]`)
                      ?.closest('li')
                      ?.querySelector<HTMLElement>('button')
                      ?.focus(),
                  );
                }}
                onKeep={() => update(index, { ...photo, removed: false })}
              />
            );
          })}
          {waiting.map((tile) => (
            <UploadRow
              key={tile.key}
              tile={tile}
              onRemove={() => uploads.remove(tile.key)}
              onCrop={() => uploads.crop(tile.key)}
              onUse={() => onUseCircle(tile)}
            />
          ))}
        </ol>
      )}
    </div>
  );
}
