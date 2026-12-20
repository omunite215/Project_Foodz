'use client';

import { type ReactNode, useId } from 'react';
import type { Comparison, Figure, Series } from '@/server/modules/analytics/schema';
import type { ComparisonKind } from '@/lib/analytics/compare';
import { changeWords, COMPARISON_COLUMN, figureText } from '@/lib/analytics/text';
import { cn } from '@/lib/utils';

/*
 * A figure's parts (F16 design 6): the tile, the cell and the short table. A figure from fewer
 * than 5 orders arrives as `{ suppressed: true }` for CONTENT_EDITOR and reads "Fewer than 5",
 * with no change line. No tile is ever coloured by its value.
 */

export const FEWER_THAN_FIVE = 'Fewer than 5';

const COMPARISON_NAME: Record<ComparisonKind, string> = {
  weekday: 'the same day a week before',
  week: 'the week before',
  month: 'the month before',
  period: 'the period before',
};

export interface Compared {
  /** "the week before", for change words. */
  name: string;
  /** "Week before", for a table's column. */
  column: string;
}

export function comparedOf(comparison: Comparison): Compared | null {
  if (comparison.state !== 'ok' || !comparison.kind) return null;
  return { name: COMPARISON_NAME[comparison.kind], column: COMPARISON_COLUMN[comparison.kind] };
}

export const isSuppressed = (figure: Figure | undefined): figure is { suppressed: true } =>
  figure !== undefined && 'suppressed' in figure;

/** A figure as text: its value, "Fewer than 5", or a dash. */
export function cellText(figure: Figure | undefined): string {
  if (!figure) return '–';
  if (isSuppressed(figure)) return FEWER_THAN_FIVE;
  return figureText(figure.value, figure.kind);
}

export function changeOf(figure: Figure | undefined, compared: Compared | null): string | null {
  if (!figure || isSuppressed(figure) || !compared) return null;
  return changeWords(figure.value, figure.was, figure.kind, figure.wasState, compared.name);
}

/** The tiles' grid: `xl` puts 2 in a half section and 4 in a full one (design 6.1). */
export function TileGrid({ half, children }: { half: boolean; children: ReactNode }) {
  return (
    <dl
      className={cn(
        'grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 md:grid-cols-3',
        half ? 'xl:grid-cols-2' : 'xl:grid-cols-4',
      )}
    >
      {children}
    </dl>
  );
}

export function FigureTile({
  label,
  figure,
  compared,
  sub,
}: {
  label: string;
  figure: Figure | undefined;
  compared: Compared | null;
  /** "84 card, 36 cash". */
  sub?: string | null;
}) {
  const suppressed = isSuppressed(figure);
  const change = changeOf(figure, compared);
  return (
    <div className="flex flex-col rounded-xl border border-neutral-6 bg-neutral-8 p-4">
      <dt className="text-body-5 font-medium text-neutral-2">{label}</dt>
      <dd
        className={cn(
          'mt-1 font-semibold text-neutral-1 tabular-nums',
          suppressed ? 'text-body-4' : 'text-body-2',
        )}
      >
        {cellText(figure)}
      </dd>
      {change ? <dd className="mt-1 text-body-5 text-neutral-2">{change}</dd> : null}
      {sub ? <dd className="text-body-5 text-muted-foreground">{sub}</dd> : null}
    </div>
  );
}

/** A tile whose value is words or a list ("39, 41 and 42 min"). */
export function WordsTile({ label, words, sub }: { label: string; words: string; sub?: string }) {
  return (
    <div className="flex flex-col rounded-xl border border-neutral-6 bg-neutral-8 p-4">
      <dt className="text-body-5 font-medium text-neutral-2">{label}</dt>
      <dd className="mt-1 text-body-4 font-semibold text-neutral-1 tabular-nums">{words}</dd>
      {sub ? <dd className="text-body-5 text-muted-foreground">{sub}</dd> : null}
    </div>
  );
}

export interface TableColumn<Row> {
  key: string;
  header: string;
  numeric?: boolean;
  cell: (row: Row) => ReactNode;
}

const CELL = 'px-3 py-2.5 md:px-4';

/** F9's report table look: a real table that scrolls inside its frame on narrow screens. */
export function FigureTable<Row>({
  label,
  columns,
  rows,
  rowKey,
  rowHeader,
  foot,
  emptyText,
}: {
  label: string;
  columns: TableColumn<Row>[];
  rows: Row[];
  rowKey: (row: Row) => string;
  /** The column whose cell names the row (a `th scope="row"`). */
  rowHeader: string;
  foot?: { key: string; cells: ReactNode[]; total?: boolean }[];
  emptyText: string;
}) {
  const captionId = useId();
  return (
    <section
      aria-labelledby={captionId}
      // Focusable, so the keyboard can scroll it where it is wider than the card.
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={0}
      className="mt-4 overflow-x-auto rounded-2xl border border-neutral-6 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <table className="w-full text-left text-body-5">
        <caption id={captionId} className="sr-only">
          {label}
        </caption>
        <thead className="bg-neutral-7 font-medium text-neutral-2">
          <tr>
            {columns.map((column) => (
              <th
                key={column.key}
                scope="col"
                className={cn(CELL, 'whitespace-nowrap', column.numeric && 'text-right')}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="text-neutral-1">
          {rows.length === 0 ? (
            <tr className="border-t border-neutral-6">
              <td colSpan={columns.length} className={cn(CELL, 'text-neutral-2')}>
                {emptyText}
              </td>
            </tr>
          ) : (
            rows.map((row) => (
              <tr key={rowKey(row)} className="border-t border-neutral-6">
                {columns.map((column) =>
                  column.key === rowHeader ? (
                    <th key={column.key} scope="row" className={cn(CELL, 'font-normal')}>
                      {column.cell(row)}
                    </th>
                  ) : (
                    <td
                      key={column.key}
                      className={cn(
                        CELL,
                        column.numeric && 'text-right whitespace-nowrap tabular-nums',
                      )}
                    >
                      {column.cell(row)}
                    </td>
                  ),
                )}
              </tr>
            ))
          )}
          {foot?.map((line) => (
            <tr
              key={line.key}
              className={cn(
                'border-t border-neutral-6',
                line.total && 'border-t-2 border-neutral-5 font-semibold',
              )}
            >
              {line.cells.map((cell, index) =>
                index === 0 ? (
                  <th
                    key={columns[index]?.key ?? index}
                    scope="row"
                    className={cn(CELL, 'text-left')}
                  >
                    {cell}
                  </th>
                ) : (
                  <td
                    key={columns[index]?.key ?? index}
                    className={cn(
                      CELL,
                      columns[index]?.numeric && 'text-right whitespace-nowrap tabular-nums',
                    )}
                  >
                    {cell}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export const seriesById = (series: readonly Series[], id: string) =>
  series.find((entry) => entry.id === id);
