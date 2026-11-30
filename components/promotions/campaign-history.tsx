'use client';

import {
  CalendarClock,
  CirclePause,
  CirclePlay,
  CircleStop,
  Copy,
  FilePenLine,
  FilePlus,
  ListOrdered,
  type LucideIcon,
  Radio,
  Undo2,
} from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { campaignVersionAction } from '@/server/modules/campaigns/actions';
import type {
  CampaignContentInput,
  CampaignHistoryPage,
  CampaignVersionView,
  HistoryEntry,
  HistoryKind,
} from '@/server/modules/campaigns/schema';
import { FormAlert } from '@/components/forms/form-alert';
import { Button } from '@/components/ui/button';
import { callAction } from '@/lib/action-result';
import { useMotion } from '@/lib/motion';
import { useCampaignHistory } from './queries';

/*
 * A campaign's history (F12 design 4, A110): newest first, grouped by day, 50 at a time. A save
 * can be compared with now, or restored into the form as unsaved changes; nothing here can be
 * edited or deleted.
 */

const ICONS: Record<HistoryKind, LucideIcon> = {
  created: FilePlus,
  saved: FilePenLine,
  duplicated: Copy,
  seeded: FilePlus,
  scheduled: CalendarClock,
  rescheduled: CalendarClock,
  'went-live-now': Radio,
  started: Radio,
  paused: CirclePause,
  resumed: CirclePlay,
  'ended-early': CircleStop,
  ended: CircleStop,
  'order-changed': ListOrdered,
  undone: Undo2,
};

export interface RestoreRequest {
  version: number;
  content: CampaignContentInput;
  pictureSrc: string | null;
  leftOut: string[];
  noteWords: string;
}

function ComparePanel({ id, view }: { id: string; view: CampaignVersionView }) {
  const ref = useRef<HTMLDivElement>(null);
  useMotion(
    (motion) => {
      if (!ref.current || motion.reduced) return;
      motion.from(ref.current, { y: 4, opacity: 0, duration: 0.15, ease: 'power2.out' });
    },
    { scope: ref },
  );
  return (
    <div ref={ref} id={id} className="mt-3 rounded-xl bg-neutral-7 p-4">
      {view.compare.length === 0 ? (
        <p className="text-body-5 text-neutral-1">No differences from now.</p>
      ) : (
        <dl className="grid gap-x-4 gap-y-3 text-body-5 xl:grid-cols-[140px_1fr_1fr]">
          <div className="sr-only xl:not-sr-only xl:contents">
            <dt className="font-medium text-neutral-3">Field</dt>
            <dd className="font-medium text-neutral-3">v{view.version}</dd>
            <dd className="font-medium text-neutral-3">Now</dd>
          </div>
          {view.compare.map((row) => (
            <div key={row.field} className="contents">
              <dt className="font-medium text-neutral-1">{row.label}</dt>
              <dd className="text-neutral-2 [overflow-wrap:anywhere]">
                <span className="xl:hidden">v{view.version}: </span>
                {row.then}
              </dd>
              <dd className="text-neutral-2 [overflow-wrap:anywhere]">
                <span className="xl:hidden">Now: </span>
                {row.now}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

function Entry({
  entry,
  campaignId,
  onRestore,
}: {
  entry: HistoryEntry;
  campaignId: string;
  onRestore: (request: RestoreRequest) => void;
}) {
  const id = useId();
  const Icon = ICONS[entry.kind] ?? FilePenLine;
  const [compare, setCompare] = useState<CampaignVersionView | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const version = entry.version;
  const withButtons =
    version !== null &&
    !entry.current &&
    (entry.kind === 'saved' ||
      entry.kind === 'created' ||
      entry.kind === 'seeded' ||
      entry.kind === 'duplicated');

  const load = async () => {
    if (compare || version === null) return compare;
    setLoading(true);
    const outcome = await callAction(() => campaignVersionAction({ campaignId, version }));
    setLoading(false);
    if (!outcome.ok) {
      setError(outcome.error.message);
      return null;
    }
    setCompare(outcome.data);
    return outcome.data;
  };

  return (
    <li className="relative flex gap-3 py-3">
      <span
        aria-hidden
        className="relative z-10 flex size-6 shrink-0 items-center justify-center rounded-full bg-neutral-7"
      >
        <Icon className="size-3.5 text-neutral-3" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-body-4 text-neutral-1 [overflow-wrap:anywhere]">
          {entry.current && version !== null ? `${entry.sentence} · current` : entry.sentence}
        </p>
        {entry.details.map((detail) => (
          <p key={detail} className="mt-0.5 text-body-5 text-neutral-2 [overflow-wrap:anywhere]">
            {detail}
          </p>
        ))}
        {withButtons ? (
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="touch"
              className="bg-white"
              aria-expanded={open}
              aria-controls={`${id}-compare`}
              onClick={() => {
                if (open) {
                  setOpen(false);
                  return;
                }
                void (async () => {
                  if (await load()) setOpen(true);
                })();
              }}
            >
              {loading && !compare ? 'Loading…' : 'Compare with now'}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="touch"
              className="bg-white"
              onClick={() =>
                void (async () => {
                  const view = await load();
                  if (!view || version === null) return;
                  onRestore({
                    version,
                    content: view.restorable.content,
                    pictureSrc: view.content.picture?.src ?? null,
                    leftOut: view.restorable.leftOut,
                    noteWords: view.restorable.noteWords,
                  });
                })()
              }
            >
              Restore this version
            </Button>
          </div>
        ) : null}
        {error ? (
          <FormAlert variant="error" className="mt-2">
            {error}
          </FormAlert>
        ) : null}
        {open && compare ? <ComparePanel id={`${id}-compare`} view={compare} /> : null}
      </div>
      <span className="shrink-0 text-body-5 text-neutral-3 tabular-nums">{entry.timeWords}</span>
    </li>
  );
}

export function CampaignHistory({
  campaignId,
  initial,
  enabled,
  onRestore,
}: {
  campaignId: string;
  initial: CampaignHistoryPage | null;
  enabled: boolean;
  dirty: boolean;
  onRestore: (request: RestoreRequest) => void;
}) {
  const history = useCampaignHistory(campaignId, initial, enabled);
  const entries = history.data?.pages.flatMap((page) => page.entries) ?? [];
  const days: { day: string; entries: HistoryEntry[] }[] = [];
  for (const entry of entries) {
    const last = days.at(-1);
    if (last && last.day === entry.dayWords) last.entries.push(entry);
    else days.push({ day: entry.dayWords, entries: [entry] });
  }
  return (
    <section aria-labelledby="history-title" className="max-w-[760px]">
      <h2
        id="history-title"
        tabIndex={-1}
        className="text-body-2 font-semibold text-neutral-1 outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring focus-visible:outline-solid"
      >
        History
      </h2>
      {history.isError && entries.length === 0 ? (
        <FormAlert
          variant="error"
          className="mt-4"
          action={
            <Button
              type="button"
              variant="outline"
              size="touch"
              className="bg-white"
              onClick={() => void history.refetch()}
            >
              Try again
            </Button>
          }
        >
          We couldn&apos;t load the history. Try again.
        </FormAlert>
      ) : history.isPending ? (
        <p className="mt-4 text-body-5 text-neutral-3">Loading…</p>
      ) : days.length === 0 ? (
        <p className="mt-4 text-body-5 text-neutral-3">Nothing has changed yet.</p>
      ) : (
        days.map((day) => (
          <div key={day.day}>
            <h3 className="mt-6 text-body-5 font-semibold text-neutral-3">{day.day}</h3>
            <ol className="mt-1">
              {day.entries.map((entry) => (
                <Entry key={entry.id} entry={entry} campaignId={campaignId} onRestore={onRestore} />
              ))}
            </ol>
          </div>
        ))
      )}
      {history.hasNextPage ? (
        <Button
          type="button"
          variant="outline"
          size="touch"
          className="mt-4 bg-white"
          aria-disabled={history.isFetchingNextPage || undefined}
          onClick={() => {
            if (!history.isFetchingNextPage) void history.fetchNextPage();
          }}
        >
          {history.isFetchingNextPage ? 'Loading…' : 'Show older entries'}
        </Button>
      ) : null}
    </section>
  );
}
