/*
 * The photo tiles' upload queue (F10 design 1.8, 2.4), kept free of React so its timing can be
 * tested: each file goes up through F6's pipeline (ask for a link, PUT with progress, confirm,
 * poll the check), and a thumbnail exists only once the server says the file is ready (F6 D13).
 * `usePhotoUploads` in components/support/photo-tiles.tsx wraps it.
 */

import type { ActionOutcome } from './action-result';
import { PHOTO_WORDS } from './help-text';
import type { PutOutcome, PutRequest } from './partner/upload';

export type PhotoPurpose = 'REFUND_PHOTO' | 'REPORT_PHOTO';

export type PhotoTileState =
  | { kind: 'uploading'; percent: number; stalled: boolean }
  | { kind: 'checking' }
  | { kind: 'ready'; url: string | null; expiresAt: string | null }
  | {
      kind: 'refused';
      /** Without the "Photo 2: " prefix, which follows the tile's position. */
      message: string;
      /** `stopped`: the upload itself failed (the tile says so); `check`: the server refused it. */
      reason?: 'check' | 'stopped';
    };

export interface PhotoTile {
  /** Stable while the tile lives (not the upload id, which arrives later). */
  key: string;
  uploadId: string | null;
  state: PhotoTileState;
}

export interface PhotoQueueSnapshot {
  tiles: PhotoTile[];
  readyIds: string[];
  pendingCount: number;
  sendableCount: number;
  max: number;
  message: string | null;
}

type UploadStatus =
  | { uploadId: string; status: 'CHECKING' }
  | { uploadId: string; status: 'READY'; url: string; expiresAt: string | null }
  | { uploadId: string; status: 'REJECTED'; code: string; reason: string };

export interface PhotoQueueDeps {
  requestUpload: (input: {
    purpose: PhotoPurpose;
    contentType: (typeof ACCEPTED_PHOTO_TYPES)[number];
    sizeBytes: number;
  }) => Promise<ActionOutcome<{ uploadId: string; url: string; headers: Record<string, string> }>>;
  put: (request: PutRequest) => Promise<PutOutcome>;
  confirm: (uploadId: string) => Promise<ActionOutcome<unknown>>;
  status: (uploadId: string) => Promise<ActionOutcome<UploadStatus>>;
  announce: (message: string) => void;
}

export const ACCEPTED_PHOTO_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
] as const;
export const PHOTO_ACCEPT = ACCEPTED_PHOTO_TYPES.join(',');
export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
/** No progress for this long: "Still uploading" (design 1.8). */
export const PHOTO_STALL_MS = 30_000;
/** No progress for this long: the upload is given up on. */
export const PHOTO_GIVE_UP_MS = 120_000;
/** How often the check is asked about (F6's `POLL_MS`). */
export const PHOTO_POLL_MS = 1_500;

interface Entry {
  tile: PhotoTile;
  abort: AbortController | null;
  stallTimer: ReturnType<typeof setTimeout> | null;
  pollTimer: ReturnType<typeof setTimeout> | null;
  stallSaid: boolean;
}

export interface PhotoQueueOptions {
  purpose: PhotoPurpose;
  max?: number;
  kept?: readonly { uploadId: string }[];
  onReadyChange?: (uploadIds: string[]) => void;
}

const isAccepted = (type: string): type is (typeof ACCEPTED_PHOTO_TYPES)[number] =>
  ACCEPTED_PHOTO_TYPES.some((accepted) => accepted === type);

export function createPhotoQueue(options: PhotoQueueOptions, deps: PhotoQueueDeps) {
  const max = options.max ?? 3;
  let entries: Entry[] = (options.kept ?? []).slice(0, max).map((kept) => ({
    tile: { key: `kept-${kept.uploadId}`, uploadId: kept.uploadId, state: { kind: 'checking' } },
    abort: null,
    stallTimer: null,
    pollTimer: null,
    stallSaid: false,
  }));
  let message: string | null = null;
  let counter = 0;
  let started = false;
  let disposed = false;
  let onReadyChange = options.onReadyChange;
  const listeners = new Set<() => void>();
  let snapshot = build();
  let lastReady = snapshot.readyIds.join(',');

  function build(): PhotoQueueSnapshot {
    const tiles = entries.map((entry) => entry.tile);
    const readyIds = tiles.flatMap((tile) =>
      tile.state.kind === 'ready' && tile.uploadId ? [tile.uploadId] : [],
    );
    const pendingCount = tiles.filter(
      (tile) => tile.state.kind === 'uploading' || tile.state.kind === 'checking',
    ).length;
    return {
      tiles,
      readyIds,
      pendingCount,
      sendableCount: readyIds.length + pendingCount,
      max,
      message,
    };
  }

  function emit() {
    snapshot = build();
    const ready = snapshot.readyIds.join(',');
    if (ready !== lastReady) {
      lastReady = ready;
      onReadyChange?.(snapshot.readyIds);
    }
    for (const listener of listeners) listener();
  }

  const find = (key: string) => entries.find((entry) => entry.tile.key === key);
  const numberOf = (key: string) => entries.findIndex((entry) => entry.tile.key === key) + 1;

  function setState(key: string, state: PhotoTileState, uploadId?: string) {
    const entry = find(key);
    if (!entry) return;
    entry.tile = { ...entry.tile, state, ...(uploadId ? { uploadId } : {}) };
    emit();
  }

  function stopTimers(entry: Entry) {
    if (entry.stallTimer) clearTimeout(entry.stallTimer);
    if (entry.pollTimer) clearTimeout(entry.pollTimer);
    entry.stallTimer = null;
    entry.pollTimer = null;
  }

  function refuse(key: string, text: string, reason: 'check' | 'stopped') {
    const entry = find(key);
    if (!entry) return;
    stopTimers(entry);
    entry.abort = null;
    const number = numberOf(key);
    setState(key, { kind: 'refused', message: text, reason });
    deps.announce(PHOTO_WORDS.refusedAnnouncement(number));
  }

  /** Arms the 30-second "Still uploading" timer again after any progress. */
  function armStall(key: string) {
    const entry = find(key);
    if (!entry) return;
    if (entry.stallTimer) clearTimeout(entry.stallTimer);
    entry.stallTimer = setTimeout(() => {
      const current = find(key);
      if (!current || current.tile.state.kind !== 'uploading') return;
      setState(key, { ...current.tile.state, stalled: true });
      if (!current.stallSaid) {
        current.stallSaid = true;
        deps.announce(PHOTO_WORDS.stalledLine(numberOf(key)));
      }
    }, PHOTO_STALL_MS);
  }

  function poll(key: string, uploadId: string, wait: number) {
    const entry = find(key);
    if (!entry) return;
    entry.pollTimer = setTimeout(() => {
      void (async () => {
        const outcome = await deps.status(uploadId);
        const current = find(key);
        if (!current || disposed) return;
        current.pollTimer = null;
        if (outcome.ok) {
          const view = outcome.data;
          if (view.status === 'READY') {
            setState(key, { kind: 'ready', url: view.url, expiresAt: view.expiresAt });
            deps.announce(PHOTO_WORDS.readyAnnouncement(numberOf(key)));
            return;
          }
          if (view.status === 'REJECTED') {
            refuse(
              key,
              view.code === 'TOO_LARGE'
                ? PHOTO_WORDS.tooBig
                : view.code === 'NOT_RECEIVED'
                  ? PHOTO_WORDS.stopped
                  : PHOTO_WORDS.couldNotUse,
              view.code === 'NOT_RECEIVED' ? 'stopped' : 'check',
            );
            return;
          }
        } else if (outcome.error.code === 'NOT_FOUND') {
          refuse(key, PHOTO_WORDS.stopped, 'stopped');
          return;
        }
        poll(key, uploadId, PHOTO_POLL_MS);
      })();
    }, wait);
  }

  async function upload(
    key: string,
    file: File,
    contentType: (typeof ACCEPTED_PHOTO_TYPES)[number],
  ) {
    deps.announce(PHOTO_WORDS.uploadingAnnouncement(numberOf(key)));
    const asked = await deps.requestUpload({
      purpose: options.purpose,
      contentType,
      sizeBytes: file.size,
    });
    if (!find(key) || disposed) return;
    if (!asked.ok) {
      if (asked.error.code === 'RATE_LIMITED') {
        // The real wait is in the server's words ("Try again in 40 minutes.").
        entries = entries.filter((entry) => entry.tile.key !== key);
        message = asked.error.message;
        emit();
        deps.announce(asked.error.message);
        return;
      }
      const sizeError = asked.error.fieldErrors?.sizeBytes?.[0];
      refuse(
        key,
        sizeError ? PHOTO_WORDS.tooBig : PHOTO_WORDS.stopped,
        sizeError ? 'check' : 'stopped',
      );
      return;
    }
    const entry = find(key);
    if (!entry) return;
    const controller = new AbortController();
    entry.abort = controller;
    entry.tile = { ...entry.tile, uploadId: asked.data.uploadId };
    armStall(key);
    const put = await deps.put({
      url: asked.data.url,
      file,
      headers: asked.data.headers,
      signal: controller.signal,
      stallMs: PHOTO_GIVE_UP_MS,
      onProgress: (percent) => {
        const current = find(key);
        if (!current || current.tile.state.kind !== 'uploading') return;
        armStall(key);
        const rounded = Math.max(0, Math.min(100, Math.round(percent)));
        if (rounded !== current.tile.state.percent || current.tile.state.stalled) {
          setState(key, { kind: 'uploading', percent: rounded, stalled: false });
        }
      },
    });
    const after = find(key);
    if (!after || put === 'aborted' || disposed) return;
    after.abort = null;
    if (after.stallTimer) clearTimeout(after.stallTimer);
    after.stallTimer = null;
    if (put === 'failed') {
      refuse(key, PHOTO_WORDS.stopped, 'stopped');
      return;
    }
    const confirmed = await deps.confirm(asked.data.uploadId);
    if (!find(key) || disposed) return;
    if (!confirmed.ok) {
      refuse(key, PHOTO_WORDS.stopped, 'stopped');
      return;
    }
    setState(key, { kind: 'checking' }, asked.data.uploadId);
    poll(key, asked.data.uploadId, PHOTO_POLL_MS);
  }

  function add(files: FileList | readonly File[]) {
    const list = Array.from(files);
    if (list.length === 0) return;
    message = null;
    const room = max - entries.length;
    if (list.length > room) {
      message = PHOTO_WORDS.tooMany(max);
      deps.announce(message);
    }
    for (const file of list.slice(0, Math.max(0, room))) {
      const position = entries.length + 1;
      if (!isAccepted(file.type) || file.size === 0) {
        message = PHOTO_WORDS.numbered(position, PHOTO_WORDS.couldNotUse);
        deps.announce(PHOTO_WORDS.refusedAnnouncement(position));
        continue;
      }
      if (file.size > PHOTO_MAX_BYTES) {
        message = PHOTO_WORDS.numbered(position, PHOTO_WORDS.tooBig);
        deps.announce(PHOTO_WORDS.refusedAnnouncement(position));
        continue;
      }
      counter += 1;
      const key = `photo-${counter}`;
      entries = [
        ...entries,
        {
          tile: { key, uploadId: null, state: { kind: 'uploading', percent: 0, stalled: false } },
          abort: null,
          stallTimer: null,
          pollTimer: null,
          stallSaid: false,
        },
      ];
      const contentType = file.type;
      void upload(key, file, contentType);
    }
    emit();
  }

  function remove(key: string) {
    const entry = find(key);
    if (!entry) return;
    entry.abort?.abort();
    stopTimers(entry);
    entries = entries.filter((candidate) => candidate !== entry);
    message = null;
    emit();
  }

  function clear() {
    for (const entry of entries) {
      entry.abort?.abort();
      stopTimers(entry);
    }
    entries = [];
    message = null;
    emit();
  }

  /** A thumbnail's 5-minute link lapsed: ask for a fresh one (F6 9). */
  function refresh(key: string) {
    const entry = find(key);
    const uploadId = entry?.tile.uploadId;
    if (!entry || !uploadId || entry.tile.state.kind !== 'ready') return;
    void (async () => {
      const outcome = await deps.status(uploadId);
      if (!find(key) || disposed) return;
      if (outcome.ok && outcome.data.status === 'READY') {
        setState(key, { kind: 'ready', url: outcome.data.url, expiresAt: outcome.data.expiresAt });
      } else if (!outcome.ok && outcome.error.code === 'NOT_FOUND') {
        entries = entries.filter((candidate) => candidate.tile.key !== key);
        message = PHOTO_WORDS.expired;
        emit();
      }
    })();
  }

  /** A kept upload is asked about once: ready ones draw again, gone ones leave with one line. */
  function checkKept(key: string, uploadId: string) {
    void (async () => {
      const outcome = await deps.status(uploadId);
      if (!find(key) || disposed) return;
      if (outcome.ok && outcome.data.status === 'READY') {
        setState(key, { kind: 'ready', url: outcome.data.url, expiresAt: outcome.data.expiresAt });
      } else if (outcome.ok && outcome.data.status === 'CHECKING') {
        poll(key, uploadId, PHOTO_POLL_MS);
      } else {
        entries = entries.filter((candidate) => candidate.tile.key !== key);
        message = PHOTO_WORDS.expired;
        emit();
      }
    })();
  }

  /** Kept draft uploads are asked about once; gone ones leave quietly with one line. */
  function start() {
    disposed = false;
    if (started) return;
    started = true;
    for (const entry of entries) {
      const uploadId = entry.tile.uploadId;
      if (!uploadId || entry.tile.state.kind !== 'checking') continue;
      checkKept(entry.tile.key, uploadId);
    }
  }

  /** A draft read after the page drew (F10 S2.10): its uploads join, up to the limit. */
  function keep(kept: readonly { uploadId: string }[]) {
    const fresh = kept.filter(
      (item) => !entries.some((entry) => entry.tile.uploadId === item.uploadId),
    );
    const room = Math.max(0, max - entries.length);
    const checking: PhotoTileState = { kind: 'checking' };
    const added: Entry[] = fresh.slice(0, room).map((item) => ({
      tile: { key: `kept-${item.uploadId}`, uploadId: item.uploadId, state: checking },
      abort: null,
      stallTimer: null,
      pollTimer: null,
      stallSaid: false,
    }));
    if (added.length === 0) return;
    entries = [...entries, ...added];
    emit();
    for (const entry of added) checkKept(entry.tile.key, entry.tile.uploadId ?? '');
  }

  function dispose() {
    disposed = true;
    for (const entry of entries) {
      entry.abort?.abort();
      stopTimers(entry);
    }
  }

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setOnReadyChange(next: ((uploadIds: string[]) => void) | undefined) {
      onReadyChange = next;
    },
    add,
    remove,
    clear,
    refresh,
    start,
    keep,
    dispose,
  };
}

export type PhotoQueue = ReturnType<typeof createPhotoQueue>;
