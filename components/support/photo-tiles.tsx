'use client';

import { CircleAlert, Clock, ImagePlus, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import {
  confirmUploadAction,
  cropMenuPhotoAction,
  menuPhotoStatusAction,
  requestUploadAction,
  uploadStatusAction,
} from '@/server/modules/uploads/actions';
import { Spinner } from '@/components/ui/spinner';
import { callAction } from '@/lib/action-result';
import { announce } from '@/lib/announce';
import { PHOTO_WORDS } from '@/lib/help-text';
import { useMotion } from '@/lib/motion';
import {
  createPhotoQueue,
  PHOTO_ACCEPT,
  type PhotoPurpose,
  type PhotoQueue,
  type PhotoQueueOptions,
  type PhotoTile,
  type PhotoTileState,
} from '@/lib/photo-uploads';
import { putWithProgress } from '@/lib/partner/upload';
import { useMediaQuery } from '@/lib/use-media-query';
import { cn } from '@/lib/utils';

/*
 * Photos for help requests, replies and couriers' reports (F10 design 1.8, 2.4): up to three
 * square tiles and one "Add photos" button on F6's upload pipeline. A thumbnail is drawn only
 * once the server has checked the file (F6 D13). The form owns the hook (it sends the ready ids
 * and words its button from the pending count); the component draws it.
 */

export type { PhotoPurpose, PhotoTile, PhotoTileState };

/** A draft's upload to draw again (S2.10): asked once whether it is still there. */
export interface KeptUpload {
  uploadId: string;
}

export interface PhotoUploads {
  tiles: PhotoTile[];
  /** Upload ids the server has checked, in tile order: what the form sends. */
  readyIds: string[];
  /** Tiles still uploading or being checked. */
  pendingCount: number;
  /** Every tile that will be sent once ready (uploading, checking, ready). */
  sendableCount: number;
  max: number;
  /** A message under the tiles that isn't about one tile ("You can add up to 3 photos here."). */
  message: string | null;
  add: (files: FileList | File[]) => void;
  remove: (key: string) => void;
  clear: () => void;
  /** A thumbnail's link lapsed: ask for a fresh one. */
  refresh: (key: string) => void;
  /** Menu photos: "Crop to a circle" for a photo with a background (F12.5 A130.3). */
  crop: (key: string) => void;
  /** A draft read after the page drew (S2.10): its uploads join and draw again. */
  keep: (kept: KeptUpload[]) => void;
}

export interface UsePhotoUploadsOptions {
  purpose: PhotoPurpose;
  /** At most this many on this send (G2.1: 3). */
  max?: number;
  /** Ready uploads kept with a draft. */
  kept?: KeptUpload[];
  /** Called whenever the ready ids change (to keep them with a draft). */
  onReadyChange?: (uploadIds: string[]) => void;
  /** The purpose's own size limit (menu photos: 8 MB). */
  maxBytes?: number;
  /** The purpose's own words for refusals found in the browser. */
  words?: PhotoQueueOptions['words'];
}

const deps = {
  requestUpload: (input: Parameters<typeof requestUploadAction>[0]) =>
    callAction(() => requestUploadAction(input)),
  put: putWithProgress,
  confirm: (uploadId: string) => callAction(() => confirmUploadAction({ uploadId })),
  status: (uploadId: string) => callAction(() => uploadStatusAction({ uploadId })),
  announce: (message: string) => announce(message),
};

/**
 * Menu photos (F12.5 §6.1) poll their own status, which also answers a photo with a background
 * and its private preview, show the server's refusal words, and can be cropped to a circle.
 */
const menuDeps = {
  ...deps,
  status: (uploadId: string) => callAction(() => menuPhotoStatusAction({ uploadId })),
  crop: (uploadId: string) => callAction(() => cropMenuPhotoAction({ uploadId })),
};

export function usePhotoUploads(options: UsePhotoUploadsOptions): PhotoUploads {
  const [queue] = useState<PhotoQueue>(() =>
    createPhotoQueue(
      {
        purpose: options.purpose,
        max: options.max,
        kept: options.kept,
        maxBytes: options.maxBytes,
        words: options.words,
        serverWords: options.purpose === 'MENU_IMAGE',
      },
      // The status shape is checked by the queue; the action's type is the same union.
      options.purpose === 'MENU_IMAGE' ? menuDeps : deps,
    ),
  );
  const onReadyChange = options.onReadyChange;
  useEffect(() => {
    queue.setOnReadyChange(onReadyChange);
  }, [queue, onReadyChange]);
  useEffect(() => {
    queue.start();
    return () => queue.dispose();
  }, [queue]);
  const snapshot = useSyncExternalStore(queue.subscribe, queue.getSnapshot, queue.getSnapshot);
  return {
    ...snapshot,
    add: (files) => queue.add(files),
    remove: (key) => queue.remove(key),
    clear: () => queue.clear(),
    refresh: (key) => queue.refresh(key),
    crop: (key) => queue.crop(key),
    keep: (kept) => queue.keep(kept),
  };
}

export interface PhotoTilesProps {
  uploads: PhotoUploads;
  /** `storefront` draws F5's light palette; `partner` F6's semantic tokens (light and dark). */
  tone: 'storefront' | 'partner';
  /** "Add photos (optional)". */
  title: string;
  /** "A photo of the dish or of the label on the bag helps us decide faster." */
  hint: string;
  headingLevel?: 'h2' | 'h3';
  /** Blocks adding (offline, sending). */
  disabled?: boolean;
  className?: string;
}

interface TileMessage {
  key: string;
  icon: 'alert' | 'clock';
  text: string;
}

const TONES = {
  storefront: {
    title: 'text-body-3 font-semibold text-neutral-1',
    hint: 'text-body-5 text-neutral-3',
    tile: 'border-neutral-6 bg-neutral-7',
    refused: 'border-destructive bg-tag-4-bg',
    refusedIcon: 'text-destructive',
    text: 'text-neutral-1',
    bar: 'bg-brand-strong',
    track: 'bg-neutral-6',
    add: 'border-neutral-6 bg-white text-neutral-1 hover:bg-neutral-7',
    drop: 'border-neutral-4',
    dropOver: 'border-brand-strong bg-neutral-8',
    message: 'text-neutral-1',
    muted: 'text-neutral-3',
  },
  partner: {
    title: 'text-body-4 font-medium text-strong',
    hint: 'text-body-5 text-muted-foreground',
    tile: 'border-border bg-muted',
    refused: 'border-danger-mark bg-danger-soft',
    refusedIcon: 'text-danger-mark',
    text: 'text-strong',
    bar: 'bg-primary',
    track: 'bg-muted',
    add: 'border-border bg-card text-strong hover:bg-muted',
    drop: 'border-input',
    dropOver: 'border-primary bg-muted',
    message: 'text-strong',
    muted: 'text-muted-foreground',
  },
} as const;

export function PhotoTiles({
  uploads,
  tone,
  title,
  hint,
  headingLevel = 'h2',
  disabled = false,
  className,
}: PhotoTilesProps) {
  const id = useId();
  const titleId = `${id}-title`;
  const hintId = `${id}-hint`;
  const classes = TONES[tone];
  const Heading = headingLevel;
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const desktop = useMediaQuery('(hover: hover) and (pointer: fine)');
  const [over, setOver] = useState(false);
  const { tiles, max } = uploads;
  const full = tiles.length >= max;
  const lastCount = useRef(tiles.length);

  // A new tile grows in (design Motion: scale 0.96 → 1, opacity; reduced: opacity only).
  useMotion(
    (motion) => {
      if (tiles.length > lastCount.current) {
        motion.fromTo(
          '[data-tile]:last-child',
          { scale: 0.96, opacity: 0 },
          { scale: 1, opacity: 1, duration: motion.reduced ? 0.12 : 0.2, ease: 'power2.out' },
        );
      }
      lastCount.current = tiles.length;
    },
    { scope: listRef, dependencies: [tiles.length] },
  );

  const messages = tiles.flatMap((tile, index): TileMessage[] => {
    const number = index + 1;
    if (tile.state.kind === 'refused') {
      return [
        { key: tile.key, icon: 'alert', text: PHOTO_WORDS.numbered(number, tile.state.message) },
      ];
    }
    if (tile.state.kind === 'uploading' && tile.state.stalled) {
      return [{ key: tile.key, icon: 'clock', text: PHOTO_WORDS.stalledLine(number) }];
    }
    return [];
  });

  const removeAt = (key: string, index: number) => {
    uploads.remove(key);
    // Focus goes to the next tile's remove button, else to "Add photos" (1.8).
    requestAnimationFrame(() => {
      const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>('[data-remove]');
      const next = buttons?.[index] ?? buttons?.[index - 1];
      if (next) next.focus();
      else inputRef.current?.focus();
    });
  };

  const addButton = full ? (
    <p className={cn('mt-3 text-body-5', classes.muted)}>{PHOTO_WORDS.full(max)}</p>
  ) : (
    <label
      className={cn(
        'mt-3 inline-flex h-11 min-w-11 cursor-pointer items-center gap-2 rounded-lg border px-4 text-button-1 font-medium has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring has-[:focus-visible]:outline-solid',
        classes.add,
        disabled && 'cursor-not-allowed opacity-60',
      )}
    >
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={PHOTO_ACCEPT}
        disabled={disabled}
        aria-label={PHOTO_WORDS.addLabel(tiles.length, max)}
        aria-describedby={hintId}
        className="sr-only"
        onChange={(event) => {
          if (event.target.files) uploads.add(event.target.files);
          event.target.value = '';
        }}
      />
      <ImagePlus className="size-4" aria-hidden />
      {PHOTO_WORDS.add}
    </label>
  );

  const body = (
    <>
      {tiles.length > 0 ? (
        <ul ref={listRef} className="mt-3 grid grid-cols-3 gap-3 md:grid-cols-[repeat(3,7rem)]">
          {tiles.map((tile, index) => (
            <TileItem
              key={tile.key}
              tile={tile}
              number={index + 1}
              classes={classes}
              describedBy={
                messages.some((message) => message.key === tile.key)
                  ? `${id}-msg-${tile.key}`
                  : undefined
              }
              onRemove={() => removeAt(tile.key, index)}
              onBroken={() => uploads.refresh(tile.key)}
            />
          ))}
        </ul>
      ) : (
        <ul ref={listRef} className="sr-only" />
      )}
      {addButton}
      {desktop && !full ? (
        <p className={cn('mt-2 text-body-5', classes.muted)}>{PHOTO_WORDS.drop}</p>
      ) : null}
    </>
  );

  return (
    <section aria-labelledby={titleId} className={cn('min-w-0', className)}>
      <Heading id={titleId} className={classes.title}>
        {title}
      </Heading>
      <p id={hintId} className={cn('mt-1', classes.hint)}>
        {hint}
      </p>
      {desktop ? (
        <div
          className={cn(
            'mt-3 rounded-2xl border-2 border-dashed p-4',
            over ? classes.dropOver : classes.drop,
          )}
          onDragOver={(event) => {
            if (disabled || full) return;
            event.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(event) => {
            if (disabled || full) return;
            event.preventDefault();
            setOver(false);
            uploads.add(event.dataTransfer.files);
          }}
        >
          {body}
        </div>
      ) : (
        body
      )}
      {messages.length > 0 || uploads.message ? (
        <ul className={cn('mt-2 space-y-1 text-body-5', classes.message)}>
          {messages.map((message) => (
            <li key={message.key} id={`${id}-msg-${message.key}`} className="flex gap-2">
              {message.icon === 'alert' ? (
                <CircleAlert
                  className={cn('mt-0.5 size-4 shrink-0', classes.refusedIcon)}
                  aria-hidden
                />
              ) : (
                <Clock className={cn('mt-0.5 size-4 shrink-0', classes.muted)} aria-hidden />
              )}
              {message.text}
            </li>
          ))}
          {uploads.message ? (
            <li className="flex gap-2">
              <CircleAlert
                className={cn('mt-0.5 size-4 shrink-0', classes.refusedIcon)}
                aria-hidden
              />
              {uploads.message}
            </li>
          ) : null}
        </ul>
      ) : null}
    </section>
  );
}

function TileItem({
  tile,
  number,
  classes,
  describedBy,
  onRemove,
  onBroken,
}: {
  tile: PhotoTile;
  number: number;
  classes: (typeof TONES)[keyof typeof TONES];
  describedBy: string | undefined;
  onRemove: () => void;
  onBroken: () => void;
}) {
  const { state } = tile;
  return (
    <li
      data-tile
      className={cn(
        'relative aspect-square overflow-hidden rounded-xl border',
        state.kind === 'refused' ? classes.refused : classes.tile,
      )}
      aria-describedby={describedBy}
    >
      {state.kind === 'ready' && state.url ? (
        // A 5-minute private link to the checked image; never through the optimizer.
        // oxlint-disable-next-line nextjs/no-img-element
        <img
          src={state.url}
          alt={PHOTO_WORDS.yours(number)}
          referrerPolicy="no-referrer"
          className="size-full object-cover"
          onError={onBroken}
        />
      ) : null}
      {state.kind === 'uploading' ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center p-2">
          <span className={cn('text-center text-caption font-medium tabular-nums', classes.text)}>
            {state.stalled ? 'Still uploading' : PHOTO_WORDS.uploading(state.percent)}
          </span>
          <progress
            value={state.percent}
            max={100}
            aria-label={PHOTO_WORDS.uploadingName(number)}
            className={cn(
              'absolute inset-x-0 bottom-0 block h-1.5 w-full appearance-none overflow-hidden [&::-webkit-progress-value]:transition-[width] [&::-webkit-progress-value]:duration-150',
              classes.track,
              classes.bar === 'bg-primary'
                ? '[&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-primary'
                : '[&::-moz-progress-bar]:bg-brand-strong [&::-webkit-progress-bar]:bg-neutral-6 [&::-webkit-progress-value]:bg-brand-strong',
            )}
          />
        </div>
      ) : null}
      {state.kind === 'checking' ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 p-2">
          <Spinner className={cn('size-5 motion-reduce:animate-none', classes.text)} />
          <span className={cn('text-caption font-medium', classes.text)}>Checking…</span>
        </div>
      ) : null}
      {state.kind === 'refused' ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 p-2 text-center">
          <CircleAlert className={cn('size-5', classes.refusedIcon)} aria-hidden />
          <span className={cn('text-caption font-medium', classes.text)}>
            Couldn&apos;t be used
          </span>
        </div>
      ) : null}
      <button
        type="button"
        data-remove
        onClick={onRemove}
        aria-label={PHOTO_WORDS.remove(number)}
        className="absolute top-0 right-0 flex size-11 items-center justify-center rounded-tr-xl focus-visible:-outline-offset-2"
      >
        <span className="flex size-7 items-center justify-center rounded-full bg-white/90 text-neutral-1 shadow-card">
          <X className="size-4" aria-hidden />
        </span>
      </button>
    </li>
  );
}
