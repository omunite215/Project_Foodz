import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionOutcome } from './action-result';
import {
  createPhotoQueue,
  PHOTO_POLL_MS,
  PHOTO_STALL_MS,
  type PhotoQueueDeps,
} from './photo-uploads';
import type { PutRequest } from './partner/upload';

const ok = <T>(data: T): ActionOutcome<T> => ({ ok: true, data });
const photo = (name = 'dish.jpg', type = 'image/jpeg', size = 1000) =>
  new File([new Uint8Array(size)], name, { type });

function deps(overrides: Partial<PhotoQueueDeps> = {}) {
  const said: string[] = [];
  let n = 0;
  const base: PhotoQueueDeps = {
    requestUpload: vi.fn<PhotoQueueDeps['requestUpload']>(async () => {
      n += 1;
      return ok({ uploadId: `u${n}`, url: 'https://storage/put', headers: {} });
    }),
    put: vi.fn<PhotoQueueDeps['put']>(async (request: PutRequest) => {
      request.onProgress(100);
      return 'ok' as const;
    }),
    confirm: vi.fn<PhotoQueueDeps['confirm']>(async () => ok({})),
    status: vi.fn<PhotoQueueDeps['status']>(async (uploadId: string) =>
      ok({
        uploadId,
        status: 'READY' as const,
        url: `https://storage/${uploadId}`,
        expiresAt: null,
      }),
    ),
    announce: (message: string) => said.push(message),
    ...overrides,
  };
  return { deps: base, said };
}

const flush = async () => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

describe('the photo queue (F10 design 1.8)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('draws a thumbnail only once the server has checked the photo', async () => {
    const { deps: d, said } = deps();
    const queue = createPhotoQueue({ purpose: 'REFUND_PHOTO' }, d);
    queue.add([photo()]);
    expect(queue.getSnapshot().tiles[0]?.state.kind).toBe('uploading');
    await flush();
    expect(queue.getSnapshot().tiles[0]?.state.kind).toBe('checking');
    expect(queue.getSnapshot().pendingCount).toBe(1);
    await vi.advanceTimersByTimeAsync(PHOTO_POLL_MS);
    const tile = queue.getSnapshot().tiles[0];
    expect(tile?.state).toMatchObject({ kind: 'ready', url: 'https://storage/u1' });
    expect(queue.getSnapshot().readyIds).toEqual(['u1']);
    expect(said).toEqual(['Uploading photo 1.', 'Photo 1 uploaded.']);
  });

  it('refuses a file the check turns down, with the type words', async () => {
    const { deps: d, said } = deps({
      status: vi.fn<PhotoQueueDeps['status']>(async (uploadId: string) =>
        ok({ uploadId, status: 'REJECTED' as const, code: 'UNREADABLE', reason: 'x' }),
      ),
    });
    const queue = createPhotoQueue({ purpose: 'REFUND_PHOTO' }, d);
    queue.add([photo()]);
    await flush();
    await vi.advanceTimersByTimeAsync(PHOTO_POLL_MS);
    expect(queue.getSnapshot().tiles[0]?.state).toMatchObject({ kind: 'refused', reason: 'check' });
    expect(queue.getSnapshot().readyIds).toEqual([]);
    expect(said.at(-1)).toBe("Photo 1 couldn't be used.");
  });

  it('says "Still uploading" once after 30 seconds without progress', async () => {
    const { deps: d, said } = deps({
      put: vi.fn<PhotoQueueDeps['put']>(() => new Promise<'ok'>(() => undefined)),
    });
    const queue = createPhotoQueue({ purpose: 'REPORT_PHOTO' }, d);
    queue.add([photo()]);
    await flush();
    await vi.advanceTimersByTimeAsync(PHOTO_STALL_MS);
    expect(queue.getSnapshot().tiles[0]?.state).toMatchObject({ kind: 'uploading', stalled: true });
    expect(said.filter((line) => line.includes('Still uploading'))).toHaveLength(1);
  });

  it('keeps to three photos and says so', () => {
    const { deps: d } = deps();
    const queue = createPhotoQueue({ purpose: 'REFUND_PHOTO' }, d);
    queue.add([photo('a.jpg'), photo('b.jpg'), photo('c.jpg'), photo('d.jpg')]);
    expect(queue.getSnapshot().tiles).toHaveLength(3);
    expect(queue.getSnapshot().message).toBe('You can add up to 3 photos here.');
  });

  it('refuses a wrong type or a big file before uploading, without a tile', () => {
    const { deps: d } = deps();
    const queue = createPhotoQueue({ purpose: 'REFUND_PHOTO' }, d);
    queue.add([photo('a.gif', 'image/gif')]);
    expect(queue.getSnapshot().tiles).toHaveLength(0);
    expect(queue.getSnapshot().message).toBe(
      "Photo 1: This photo couldn't be used. Try a JPEG, PNG or WebP photo.",
    );
    queue.add([photo('b.jpg', 'image/jpeg', 11 * 1024 * 1024)]);
    expect(queue.getSnapshot().message).toBe('Photo 1: Photos can be up to 10 MB.');
    expect(d.requestUpload).not.toHaveBeenCalled();
  });

  it('cancels an upload in progress when its tile is removed', async () => {
    let signal: AbortSignal | null = null;
    const { deps: d } = deps({
      put: vi.fn<PhotoQueueDeps['put']>((request: PutRequest) => {
        signal = request.signal;
        return new Promise<'aborted'>(() => undefined);
      }),
    });
    const queue = createPhotoQueue({ purpose: 'REFUND_PHOTO' }, d);
    queue.add([photo()]);
    await flush();
    const key = queue.getSnapshot().tiles[0]?.key ?? '';
    queue.remove(key);
    expect(queue.getSnapshot().tiles).toHaveLength(0);
    expect((signal as AbortSignal | null)?.aborted).toBe(true);
  });

  it('shows the rate limit with the real wait and keeps no tile', async () => {
    const { deps: d } = deps({
      requestUpload: vi.fn<PhotoQueueDeps['requestUpload']>(async () => ({
        ok: false as const,
        error: {
          code: 'RATE_LIMITED',
          message: "You've added a lot of photos. Try again in 40 minutes.",
        },
      })),
    });
    const queue = createPhotoQueue({ purpose: 'REFUND_PHOTO' }, d);
    queue.add([photo()]);
    await flush();
    expect(queue.getSnapshot().tiles).toHaveLength(0);
    expect(queue.getSnapshot().message).toContain('40 minutes');
  });

  it('asks once about a kept draft upload and drops one that has gone', async () => {
    const { deps: d } = deps({
      status: vi.fn<PhotoQueueDeps['status']>(async () => ({
        ok: false as const,
        error: { code: 'NOT_FOUND', message: 'gone' },
      })),
    });
    const queue = createPhotoQueue({ purpose: 'REFUND_PHOTO', kept: [{ uploadId: 'old' }] }, d);
    expect(queue.getSnapshot().tiles).toHaveLength(1);
    queue.start();
    await flush();
    expect(queue.getSnapshot().tiles).toHaveLength(0);
    expect(queue.getSnapshot().message).toContain('has gone');
  });

  it("adopts a draft's uploads read after the page drew, and redraws the ready ones", async () => {
    const { deps: d } = deps();
    const queue = createPhotoQueue({ purpose: 'REFUND_PHOTO' }, d);
    queue.start();
    queue.keep([{ uploadId: 'kept-1' }, { uploadId: 'kept-2' }]);
    expect(queue.getSnapshot().tiles.map((tile) => tile.state.kind)).toEqual([
      'checking',
      'checking',
    ]);
    await flush();
    expect(queue.getSnapshot().readyIds).toEqual(['kept-1', 'kept-2']);
    // The same draft read again adds nothing twice.
    queue.keep([{ uploadId: 'kept-1' }]);
    expect(queue.getSnapshot().tiles).toHaveLength(2);
  });
});
