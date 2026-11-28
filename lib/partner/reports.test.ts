import { afterEach, describe, expect, it, vi } from 'vitest';
import { getReport } from './reports';

const row = {
  id: '0190a000-0000-7000-8000-000000000507',
  kind: 'food-not-ready',
  kindWords: 'Waited too long for the food',
  at: '2026-11-21T01:00:00.000Z',
  orderNumber: 'S3007',
  status: 'sent',
  statusWords: 'Sent',
  note: 'Waited 25 minutes.',
  photoCount: 1,
  reply: null,
  practice: false,
};

afterEach(() => vi.unstubAllGlobals());

describe('his own report photos (P68)', () => {
  it('reads one report with its 5-minute photo links', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json({
        ...row,
        photos: [
          {
            uploadId: 'u1',
            status: 'ready',
            url: 'https://files.example/u1',
            expiresAt: '2026-11-21T01:05:00.000Z',
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const detail = await getReport(row.id);
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/v1/partner/reports/${row.id}`,
      expect.objectContaining({ method: 'GET', cache: 'no-store' }),
    );
    expect(detail?.photos[0]?.url).toBe('https://files.example/u1');
  });

  it("gives nothing back for a report that isn't his", async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async () =>
        Response.json({ code: 'NOT_FOUND', message: 'Not found' }, { status: 404 }),
      ),
    );
    expect(await getReport(row.id)).toBeNull();
  });
});
