import { rowsFor } from '@/lib/notifications/categories';
import { surfaceSchema } from './schema';

/**
 * The settings form without scripts (F17 §5.2): one checkbox per switch of the surface, named
 * `<category>.<channel>`, unchecked meaning off. Anything else in the form is ignored.
 */
export function settingsFromForm(form: FormData, role: string) {
  const surface = surfaceSchema.parse(form.get('surface'));
  const rows = rowsFor(surface, role).flatMap((row) =>
    (['app', 'email'] as const)
      .filter((channel) => row[channel] === 'switch')
      .map((channel) => ({
        category: row.category,
        channel,
        on: form.get(`${row.category}.${channel}`) !== null,
      })),
  );
  return { surface, rows };
}
