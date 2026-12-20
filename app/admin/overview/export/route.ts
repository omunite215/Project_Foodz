import { exportOverviewFile } from '@/server/modules/analytics/service';
import { overviewSlot } from '@/server/modules/analytics/slot';
import { fileResponse, staffRoute } from '@/server/route';

/** F16 A231: one overview file for a range, as CSV. ADMIN and SUPPORT (each its own files). */
export const POST = staffRoute({
  name: 'admin.overview-export',
  rateLimit: 'report.export',
  permission: { analytics: ['export'] },
  handler: async ({ actor, body }) =>
    fileResponse({
      ...(await overviewSlot(actor, () => exportOverviewFile(actor, body))),
      contentType: 'text/csv; charset=utf-8',
    }),
});
