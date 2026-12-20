'use client';

import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { Point, Series } from '@/server/modules/analytics/schema';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import {
  changeWords,
  type FigureKind,
  figureText,
  pointLabel,
  tickLabel,
} from '@/lib/analytics/text';
import { cn } from '@/lib/utils';

/*
 * The overview's one chart frame (F16 design 7): plain SVG, no library. The drawing is hidden
 * from assistive tech; the caption, readout and legend are text; the table holds every value,
 * visually hidden under the drawing and shown in its place by the "Table" switch, the one
 * control in each chart. The switch is remembered per chart for this browser.
 */

export interface ChartLayer {
  series: Series;
  /** The legend's and the table's name ("Sales"). */
  name: string;
  /** Bars stack in the order given; a line is solid, a dotted line is the "9 in 10" look. */
  mark: 'bar' | 'line' | 'dotted';
}

const VIEWS_KEY = 'foodz.overview.views';
const GUTTER = 52;
const RIGHT = 8;
const TOP = 10;
const BOTTOM = 26;
const MIN_POINT = 10;
const LABEL_ROOM = 44;

type View = 'chart' | 'table';

function readViews(): Record<string, View> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(VIEWS_KEY) ?? '{}');
    if (!parsed || typeof parsed !== 'object') return {};
    const views: Record<string, View> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (value === 'chart' || value === 'table') views[key] = value;
    }
    return views;
  } catch {
    return {};
  }
}

/** This page's choices, so a browser that refuses storage still switches. */
const chosen: Record<string, View> = {};
const viewListeners = new Set<() => void>();
const subscribeViews = (listener: () => void) => {
  viewListeners.add(listener);
  return () => {
    viewListeners.delete(listener);
  };
};

function useRememberedView(id: string): [View, (view: View) => void] {
  const view = useSyncExternalStore(
    subscribeViews,
    (): View => chosen[id] ?? readViews()[id] ?? 'chart',
    (): View => 'chart',
  );
  const choose = (next: View) => {
    chosen[id] = next;
    try {
      window.localStorage.setItem(VIEWS_KEY, JSON.stringify({ ...readViews(), [id]: next }));
    } catch {
      // A browser that refuses storage just opens on Chart next time.
    }
    for (const listener of viewListeners) listener();
  };
  return [view, choose];
}

/** The drawing box's size, so text stays 12 px at every width. */
function useBox<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [box, setBox] = useState({ width: 640, height: 240 });
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) setBox({ width, height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, box] as const;
}

/** A 1, 2 or 5 x 10^n step that gives about `ticks` gridlines up to `max`. */
export function niceStep(max: number, ticks: number, kind: FigureKind): number {
  const floor = kind === 'money' ? 100 : kind === 'share' ? 0.05 : 1;
  const raw = Math.max(max / ticks, floor);
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const scaled = raw / magnitude;
  const factor = scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10;
  return factor * magnitude;
}

const wholeDollars = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
});

function tickText(value: number, kind: FigureKind): string {
  if (kind === 'money') return wholeDollars.format(value / 100);
  return figureText(value, kind);
}

const valueOf = (point: Point | undefined) => point?.value ?? null;

/** One sentence that answers the chart's question: its high and its low (design 7.1). */
export function captionFor(layer: ChartLayer, empty: boolean, emptyText: string): string {
  const shown = layer.series.points.filter((point) => point.value !== null);
  if (empty || shown.length === 0) return emptyText;
  let high = shown[0];
  let low = shown[0];
  for (const point of shown) {
    if (high && (point.value ?? 0) > (high.value ?? 0)) high = point;
    if (low && (point.value ?? 0) < (low.value ?? 0)) low = point;
  }
  if (!high || !low) return emptyText;
  const kind = layer.series.kind;
  if (high === low) {
    return `${layer.name}: ${figureText(high.value, kind)} on ${pointLabel(high)}.`;
  }
  return `${layer.name} was highest on ${pointLabel(high)} (${figureText(high.value, kind)}) and lowest on ${pointLabel(low)} (${figureText(low.value, kind)}).`;
}

function linePath(
  points: readonly Point[],
  read: (point: Point) => number | null,
  x: (index: number) => number,
  y: (value: number) => number,
): string {
  let path = '';
  let open = false;
  points.forEach((point, index) => {
    const value = read(point);
    if (value === null) {
      open = false;
      return;
    }
    path += `${open ? 'L' : 'M'}${x(index).toFixed(1)},${y(value).toFixed(1)}`;
    open = true;
  });
  return path;
}

export function OverviewChart({
  id,
  title,
  layers,
  earlier,
  includesToday,
  empty,
  emptyText,
}: {
  /** Names the chart in the address-free store of Chart/Table choices ("sales"). */
  id: string;
  /** "Sales per day". */
  title: string;
  layers: ChartLayer[];
  /** The earlier period's name for the first layer ("Week before: sales"), or none. */
  earlier: string | null;
  includesToday: boolean;
  empty: boolean;
  emptyText: string;
}) {
  const uid = useId();
  const titleId = `${uid}-title`;
  const captionId = `${uid}-caption`;
  const [view, setView] = useRememberedView(id);
  const [boxRef, box] = useBox<HTMLDivElement>();
  const first = layers[0];
  const points = first?.series.points ?? [];
  const kind = first?.series.kind ?? 'count';
  const lastComplete = Math.max(0, points.length - (includesToday ? 2 : 1));
  const [selected, setSelected] = useState<number | null>(null);
  const shownIndex = Math.min(selected ?? lastComplete, Math.max(0, points.length - 1));

  const caption = first ? captionFor(first, empty, emptyText) : emptyText;
  const bars = layers.filter((layer) => layer.mark === 'bar');
  const lines = layers.filter((layer) => layer.mark !== 'bar');
  const showEarlier = earlier !== null && first !== undefined;

  // Scale: the tallest stack, line or earlier value, at zero upwards.
  let max = 0;
  points.forEach((_, index) => {
    const stack = bars.reduce((sum, layer) => sum + (valueOf(layer.series.points[index]) ?? 0), 0);
    max = Math.max(max, stack);
    for (const layer of lines) max = Math.max(max, valueOf(layer.series.points[index]) ?? 0);
    if (showEarlier) max = Math.max(max, first.series.points[index]?.was ?? 0);
  });
  const ticks = box.width >= 600 ? 4 : 3;
  const step = niceStep(max, ticks, kind);
  const top = Math.max(step, Math.ceil(max / step) * step);
  const tickValues = Array.from({ length: Math.round(top / step) + 1 }, (_, index) => index * step);

  const plotWidth = Math.max(box.width - GUTTER - RIGHT, points.length * MIN_POINT);
  const scrolls = GUTTER + plotWidth + RIGHT > box.width + 1;
  const width = GUTTER + plotWidth + RIGHT;
  const plotHeight = Math.max(40, box.height - TOP - BOTTOM);
  const band = points.length > 0 ? plotWidth / points.length : plotWidth;
  const barWidth = Math.max(2, Math.min(40, band * 0.6));
  const x = (index: number) => GUTTER + band * index + band / 2;
  const y = (value: number) => TOP + plotHeight - (value / top) * plotHeight;
  const labelEvery = band >= LABEL_ROOM ? 1 : Math.ceil(LABEL_ROOM / band);
  const isToday = (index: number) => includesToday && index === points.length - 1;

  const readout = (() => {
    const point = points[shownIndex];
    if (!point || empty) return '';
    const parts = [isToday(shownIndex) ? `${pointLabel(point)} (today so far)` : pointLabel(point)];
    for (const layer of layers) {
      const value = valueOf(layer.series.points[shownIndex]);
      parts.push(
        `${layer.name} ${value === null ? 'not shown' : figureText(value, layer.series.kind)}`,
      );
    }
    if (showEarlier && point.was !== null) parts.push(`${earlier} ${figureText(point.was, kind)}`);
    return parts.join(' · ');
  })();

  const table = (
    <table
      className="w-full text-left text-body-5"
      aria-labelledby={view === 'chart' ? captionId : undefined}
    >
      {view === 'table' ? (
        <caption className="px-3 py-2.5 text-left text-body-5 text-foreground md:px-4">
          {caption}
        </caption>
      ) : null}
      <thead className="bg-neutral-7 font-medium text-neutral-2">
        <tr>
          <th scope="col" className="px-3 py-2.5 md:px-4">
            Day
          </th>
          {layers.map((layer) => (
            <th key={layer.series.id} scope="col" className="px-3 py-2.5 text-right md:px-4">
              {layer.name}
            </th>
          ))}
          {showEarlier ? (
            <>
              <th scope="col" className="px-3 py-2.5 text-right md:px-4">
                {earlier}
              </th>
              <th scope="col" className="px-3 py-2.5 md:px-4">
                Change
              </th>
            </>
          ) : null}
        </tr>
      </thead>
      <tbody>
        {empty ? (
          <tr className="border-t border-neutral-6">
            <td colSpan={layers.length + (showEarlier ? 3 : 1)} className="px-3 py-2.5 md:px-4">
              {emptyText}
            </td>
          </tr>
        ) : (
          points.map((point, index) => (
            <tr key={point.from} className="border-t border-neutral-6">
              <th scope="row" className="px-3 py-2.5 font-normal whitespace-nowrap md:px-4">
                {pointLabel(point)}
                {isToday(index) ? ' (today so far)' : ''}
              </th>
              {layers.map((layer) => (
                <td
                  key={layer.series.id}
                  className="px-3 py-2.5 text-right whitespace-nowrap tabular-nums md:px-4"
                >
                  {figureText(valueOf(layer.series.points[index]), layer.series.kind)}
                </td>
              ))}
              {showEarlier ? (
                <>
                  <td className="px-3 py-2.5 text-right whitespace-nowrap tabular-nums md:px-4">
                    {figureText(point.was, kind)}
                  </td>
                  <td className="px-3 py-2.5 text-neutral-2 md:px-4">
                    {changeWords(point.value, point.was, kind, 'ok') ?? '–'}
                  </td>
                </>
              ) : null}
            </tr>
          ))
        )}
      </tbody>
    </table>
  );

  return (
    <figure aria-labelledby={titleId} className="mt-4 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={titleId} className="text-body-4 font-semibold text-neutral-1">
          {title}
        </h3>
        {empty ? null : (
          <ToggleGroup
            type="single"
            variant="outline"
            aria-label={`Show ${title.toLowerCase()} as`}
            value={view}
            onValueChange={(next) => {
              if (next === 'chart' || next === 'table') setView(next);
            }}
            className="print:hidden"
          >
            <ToggleGroupItem value="chart" className="h-11 px-3 text-body-5">
              Chart
            </ToggleGroupItem>
            <ToggleGroupItem value="table" className="h-11 px-3 text-body-5">
              Table
            </ToggleGroupItem>
          </ToggleGroup>
        )}
      </div>
      {view === 'chart' || empty ? (
        <>
          <p id={captionId} className="mt-1 text-body-5 text-foreground">
            {caption}
          </p>
          <div
            className={cn('relative mt-3', scrolls && 'overflow-x-auto')}
            {...(scrolls
              ? {
                  tabIndex: 0,
                  role: 'region',
                  'aria-label': `${title} chart, scrolls sideways. The table has every value.`,
                }
              : {})}
          >
            <div ref={boxRef} className="h-[200px] w-full md:h-[240px]">
              <svg
                aria-hidden
                focusable="false"
                width={width}
                height={box.height}
                viewBox={`0 0 ${width} ${box.height}`}
                className="block overflow-visible"
                onPointerMove={(event) => {
                  const bounds = event.currentTarget.getBoundingClientRect();
                  const index = Math.floor((event.clientX - bounds.left - GUTTER) / band);
                  if (index >= 0 && index < points.length) setSelected(index);
                }}
              >
                <defs>
                  <pattern
                    id={`${uid}-hatch`}
                    width="6"
                    height="6"
                    patternUnits="userSpaceOnUse"
                    patternTransform="rotate(45)"
                  >
                    <rect width="6" height="6" className="fill-card" />
                    <line x1="0" y1="0" x2="0" y2="6" strokeWidth="3" className="stroke-primary" />
                  </pattern>
                </defs>
                {tickValues.map((value) => (
                  <g key={value}>
                    <line
                      x1={GUTTER}
                      x2={GUTTER + plotWidth}
                      y1={y(value)}
                      y2={y(value)}
                      className="stroke-border"
                      strokeWidth="1"
                    />
                    <text
                      x={GUTTER - 6}
                      y={y(value)}
                      dy="0.32em"
                      textAnchor="end"
                      className="fill-muted-foreground text-caption tabular-nums"
                    >
                      {tickText(value, kind)}
                    </text>
                  </g>
                ))}
                {empty ? null : (
                  <>
                    <rect
                      x={GUTTER + band * shownIndex}
                      y={TOP}
                      width={band}
                      height={plotHeight}
                      className="fill-neutral-7"
                    />
                    {points.map((point, index) => {
                      let base = 0;
                      return bars.map((layer, layerIndex) => {
                        const value = valueOf(layer.series.points[index]);
                        if (value === null) return null;
                        const height = Math.max(2, (value / top) * plotHeight);
                        const barTop = y(base) - height;
                        base += value;
                        const today = isToday(index);
                        return (
                          <rect
                            key={`${point.from}-${layer.series.id}`}
                            x={x(index) - barWidth / 2}
                            y={barTop}
                            width={barWidth}
                            height={height}
                            rx={1.5}
                            fill={layerIndex > 0 && !today ? `url(#${uid}-hatch)` : undefined}
                            strokeWidth={today ? 1.5 : 0}
                            className={cn(
                              today
                                ? 'fill-card stroke-primary'
                                : layerIndex === 0 && 'fill-primary',
                            )}
                          />
                        );
                      });
                    })}
                    {showEarlier ? (
                      <path
                        d={linePath(points, (point) => point.was, x, y)}
                        fill="none"
                        strokeWidth="1.5"
                        strokeDasharray="5 4"
                        className="stroke-muted-foreground"
                      />
                    ) : null}
                    {lines.map((layer, lineIndex) => {
                      const strong = bars.length > 0 || lineIndex > 0;
                      return (
                        <g key={layer.series.id}>
                          <path
                            d={linePath(layer.series.points, (point) => point.value, x, y)}
                            fill="none"
                            strokeWidth="2"
                            strokeDasharray={layer.mark === 'dotted' ? '2 3' : undefined}
                            strokeLinecap="round"
                            className={strong ? 'stroke-neutral-1' : 'stroke-primary'}
                          />
                          {layer.series.points.map((point, index) =>
                            point.value === null ? null : layer.mark === 'dotted' ? (
                              <rect
                                key={point.from}
                                x={x(index) - 3}
                                y={y(point.value) - 3}
                                width="6"
                                height="6"
                                className="fill-neutral-1"
                              />
                            ) : (
                              <circle
                                key={point.from}
                                cx={x(index)}
                                cy={y(point.value)}
                                r={index === shownIndex ? 4.5 : 3}
                                strokeWidth="1.5"
                                className={cn(
                                  'stroke-card',
                                  strong ? 'fill-neutral-1' : 'fill-primary',
                                )}
                              />
                            ),
                          )}
                        </g>
                      );
                    })}
                  </>
                )}
                {points.map((point, index) =>
                  index === 0 || index === points.length - 1 || index % labelEvery === 0 ? (
                    <text
                      key={point.from}
                      x={x(index)}
                      y={TOP + plotHeight + 17}
                      textAnchor={
                        points.length > 1 && index === 0
                          ? 'start'
                          : points.length > 1 && index === points.length - 1
                            ? 'end'
                            : 'middle'
                      }
                      className="fill-muted-foreground text-caption"
                    >
                      {isToday(index) ? 'Today' : tickLabel(point)}
                    </text>
                  ) : null,
                )}
              </svg>
            </div>
            {empty ? (
              <p className="absolute inset-x-0 top-1/2 -translate-y-1/2 px-4 text-center text-body-5 text-foreground">
                {emptyText}
              </p>
            ) : null}
          </div>
          {empty ? null : (
            <>
              <p aria-hidden className="mt-2 min-h-[42px] text-body-5 text-foreground tabular-nums">
                {readout}
              </p>
              <ul
                aria-hidden
                className="flex flex-wrap gap-x-4 gap-y-1 text-body-5 text-foreground"
              >
                {layers.map((layer, index) => (
                  <li key={layer.series.id} className="inline-flex items-center gap-2">
                    <LegendSample
                      mark={layer.mark}
                      hatched={layer.mark === 'bar' && index > 0}
                      strong={layer.mark !== 'bar' && (bars.length > 0 || index > bars.length)}
                      hatchId={`${uid}-hatch`}
                    />
                    {layer.name}
                  </li>
                ))}
                {showEarlier ? (
                  <li className="inline-flex items-center gap-2">
                    <svg width="24" height="12" aria-hidden focusable="false">
                      <line
                        x1="0"
                        x2="24"
                        y1="6"
                        y2="6"
                        strokeWidth="1.5"
                        strokeDasharray="5 4"
                        className="stroke-muted-foreground"
                      />
                    </svg>
                    {earlier}
                  </li>
                ) : null}
              </ul>
            </>
          )}
          <div className="sr-only">{table}</div>
        </>
      ) : (
        <div className="mt-3 overflow-x-auto rounded-2xl border border-neutral-6">{table}</div>
      )}
    </figure>
  );
}

function LegendSample({
  mark,
  hatched,
  strong,
  hatchId,
}: {
  mark: ChartLayer['mark'];
  hatched: boolean;
  strong: boolean;
  hatchId: string;
}) {
  return (
    <svg width="24" height="12" aria-hidden focusable="false">
      {mark === 'bar' ? (
        <rect
          x="4"
          y="0"
          width="16"
          height="12"
          rx="1.5"
          fill={hatched ? `url(#${hatchId})` : undefined}
          className={hatched ? 'stroke-primary' : 'fill-primary'}
        />
      ) : (
        <line
          x1="0"
          x2="24"
          y1="6"
          y2="6"
          strokeWidth="2"
          strokeDasharray={mark === 'dotted' ? '2 3' : undefined}
          className={strong ? 'stroke-neutral-1' : 'stroke-primary'}
        />
      )}
    </svg>
  );
}
