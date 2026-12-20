'use client';

import {
  ArrowLeft,
  CircleAlert,
  CircleCheck,
  FlaskConical,
  Images,
  Info,
  Send,
  TriangleAlert,
  UserRoundSearch,
  ChevronRight,
  ClipboardList,
  Megaphone,
} from 'lucide-react';
import Link from 'next/link';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { PartnerState } from '@/server/modules/partners/schema';
import type {
  PartnerNoticeRow,
  PartnerReportRow,
  PhotoLink,
} from '@/server/modules/support/schema';
import { DocumentViewer } from '@/components/partner-review/document-viewer';
import { Button } from '@/components/ui/button';
import {
  noticesSummary,
  replyLine,
  REPORT_WORDS,
  reportLine,
  reportsSummary,
  statusChip,
} from '@/lib/partner/report-text';
import { getReport, listNotices, listReports } from '@/lib/partner/reports';
import { channels } from '@/lib/realtime/channels';
import { useChannelEvent } from '@/lib/realtime/client';
import { cn } from '@/lib/utils';
import { CallKitchenLink } from '../delivery/pick-up-screen';
import { Doodle } from '../doodle';
import { MoneyNoticeSlot } from '../earnings/money-notices';
import { useOpenDeliveryOnAccept } from '../earnings/use-open-delivery';
import { SuspensionCover } from '../home/home-parts';
import { PinnedConnectionBanner, usePartnerSession } from '../home/partner-home';
import { OfferLayer, useOfferOpen } from '../offers/offer-layer';
import { DispatchNoticeSlot } from '../offers/offer-notices';
import { SupportNoticeSlot } from './support-notices';
import { IconDisc, PartnerFrame, PartnerNotice, PartnerTabBar, StatusHeader } from '../shell';

/*
 * "Your reports" and "Notices from Foodz" (F10 design 2.7, 2.8): his own reports with their
 * status and Foodz support's reply, and the warnings that reached him, under the rules. Never a
 * staff name, an internal note, the customer, or anything that tells who reported him.
 */

type Home = Extract<PartnerState, { screen: 'home' }>;

function Frame({
  state,
  userId,
  asOf,
  title,
  children,
}: {
  state: Home;
  userId: string;
  asOf: string;
  title: string;
  children: ReactNode;
}) {
  const { sharing, online, holding } = usePartnerSession(state, asOf);
  const offerOpen = useOfferOpen();
  useOpenDeliveryOnAccept();
  return (
    <>
      <div inert={sharing.suspended || offerOpen ? true : undefined}>
        <PartnerFrame
          header={
            <StatusHeader
              userId={userId}
              online={online || Boolean(holding)}
              name={state.partner.name}
              photoUrl={state.partner.photo?.url ?? null}
            />
          }
          pinned={<PinnedConnectionBanner pinned={sharing.pinned} />}
          tabBar={<PartnerTabBar current="profile" />}
          mainClassName="space-y-5"
        >
          <div className="space-y-3 empty:hidden">
            <MoneyNoticeSlot userId={userId} />
            <SupportNoticeSlot userId={userId} />
            <DispatchNoticeSlot />
          </div>
          <Button
            asChild
            variant="ghost"
            size="kitchen"
            className="-ml-3 min-h-12 px-3 text-strong"
          >
            <Link href="/partner/profile">
              <ArrowLeft className="size-5" aria-hidden />
              Profile
            </Link>
          </Button>
          <h1
            data-partner-h1=""
            tabIndex={-1}
            className="font-heading text-h4 text-strong outline-none"
          >
            {title}
          </h1>
          {children}
        </PartnerFrame>
      </div>
      <OfferLayer />
      {sharing.suspended ? <SuspensionCover how={sharing.suspended} /> : null}
    </>
  );
}

function LoadError({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <div className="text-center">
      <IconDisc icon={CircleAlert} tone="error" />
      <h2 className="mt-4 font-heading text-title-2 text-strong">
        Couldn&apos;t load your {what}.
      </h2>
      <Button
        type="button"
        variant="outline"
        size="kitchen"
        className="mt-4 bg-card text-strong"
        onClick={onRetry}
      >
        Try again
      </Button>
    </div>
  );
}

const PAGE = 20;
const CHIP_ICONS = { sent: Send, 'in-review': UserRoundSearch, closed: CircleCheck } as const;

/** P68: his own photos, through fresh 5-minute links, in F6's viewer. */
function ReportPhotos({ reportId, count }: { reportId: string; count: number }) {
  const [ready, setReady] = useState<PhotoLink[]>([]);
  const [index, setIndex] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const open = async () => {
    if (opening) return;
    setOpening(true);
    const detail = await getReport(reportId);
    setOpening(false);
    if (!detail) {
      setProblem(REPORT_WORDS.photosFailed);
      return;
    }
    const usable = detail.photos.filter((photo) => photo.status === 'ready' && photo.url);
    setReady(usable);
    if (usable.length === 0) {
      setProblem(REPORT_WORDS.photosChecking);
      return;
    }
    setProblem(null);
    setIndex(0);
  };
  const current = index === null ? null : (ready[index] ?? null);
  return (
    <div className="mt-2">
      <Button
        ref={trigger}
        type="button"
        variant="outline"
        size="kitchen"
        className="bg-card text-strong"
        aria-busy={opening || undefined}
        onClick={() => void open()}
      >
        <Images className="size-5" aria-hidden />
        {REPORT_WORDS.seePhotos(count)}
      </Button>
      <output className="mt-1 block text-body-5 text-muted-foreground empty:hidden">
        {problem ?? ''}
      </output>
      {current?.url && index !== null ? (
        <DocumentViewer
          open
          title={`Your photo ${index + 1} of ${ready.length}`}
          alt={`Your photo ${index + 1}`}
          link={{ url: current.url, expiresAt: current.expiresAt }}
          onFreshLink={async () => {
            const detail = await getReport(reportId);
            const fresh = detail?.photos.find((photo) => photo.uploadId === current.uploadId);
            return fresh?.url ? { url: fresh.url, expiresAt: fresh.expiresAt } : null;
          }}
          onClose={() => {
            setIndex(null);
            // The viewer leaves the page with its state, so focus goes back by hand (F5).
            requestAnimationFrame(() => trigger.current?.focus());
          }}
          gallery={
            ready.length > 1
              ? {
                  onPrevious: index > 0 ? () => setIndex(index - 1) : null,
                  onNext: index < ready.length - 1 ? () => setIndex(index + 1) : null,
                }
              : undefined
          }
        />
      ) : null}
    </div>
  );
}

export function ReportsScreen({
  state,
  userId,
  asOf,
  initial,
  timeZone,
}: {
  state: Home;
  userId: string;
  asOf: string;
  initial: PartnerReportRow[] | null;
  timeZone: string;
}) {
  const [rows, setRows] = useState(initial);
  const [shown, setShown] = useState(PAGE);
  const [openNotes, setOpenNotes] = useState<Set<string>>(new Set());
  const reload = async () => {
    const answer = await listReports();
    if (answer) setRows(answer.rows);
  };
  useChannelEvent(channels.partner(state.partner.id), 'report.changed', () => void reload());

  // Arriving with #report-<id> scrolls to that report and focuses it (design 2.7).
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (!id) return;
    const element = document.getElementById(id);
    if (element) requestAnimationFrame(() => element.focus());
  }, []);

  const practice = rows?.some((row) => row.practice) ?? false;
  return (
    <Frame state={state} userId={userId} asOf={asOf} title="Your reports">
      {practice ? (
        <PartnerNotice tone="muted" icon={FlaskConical}>
          {REPORT_WORDS.practiceReports}
        </PartnerNotice>
      ) : null}
      <p className="-mt-3 text-body-5 text-muted-foreground">{REPORT_WORDS.intro}</p>
      {rows === null ? (
        <LoadError what="reports" onRetry={() => void reload()} />
      ) : rows.length === 0 ? (
        <div className="text-center">
          <Doodle name="meditating" className="mx-auto w-40 max-[359px]:w-30" />
          <h2 className="mt-4 font-heading text-h4 text-strong">No reports yet</h2>
          <p className="mt-2 text-body-4 text-muted-foreground">{REPORT_WORDS.emptyReports}</p>
          <Button asChild variant="outline" size="kitchen" className="mt-4 bg-card text-strong">
            <Link href="/partner">Go to Home</Link>
          </Button>
        </div>
      ) : (
        <>
          <ul className="space-y-3">
            {rows.slice(0, shown).map((row) => {
              const chip = statusChip(row.status);
              const Icon = CHIP_ICONS[row.status];
              const expanded = openNotes.has(row.id);
              return (
                <li
                  key={row.id}
                  id={`report-${row.id}`}
                  tabIndex={-1}
                  className="scroll-mt-20 rounded-2xl border border-border bg-card p-4 outline-none focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h2 className="text-body-4 font-semibold text-strong">{row.kindWords}</h2>
                      <p className="mt-0.5 text-body-5 text-muted-foreground tabular-nums">
                        {reportLine(row.at, row.orderNumber, timeZone)}
                      </p>
                    </div>
                    <span
                      aria-label={chip.name}
                      className={cn(
                        'inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2.5 text-body-5 font-medium whitespace-nowrap text-strong',
                        row.status === 'closed' ? 'bg-success-soft' : 'bg-muted',
                      )}
                    >
                      <Icon
                        className={cn('size-3.5', row.status === 'closed' && 'text-success-mark')}
                        aria-hidden
                      />
                      {chip.label}
                    </span>
                  </div>
                  {row.note ? (
                    <>
                      <p
                        className={cn(
                          'mt-2 text-body-4 whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]',
                          !expanded && 'line-clamp-3',
                        )}
                      >
                        {row.note}
                      </p>
                      {row.note.length > 160 && !expanded ? (
                        <button
                          type="button"
                          className="inline-flex h-12 items-center text-button-2 font-medium text-strong underline underline-offset-4"
                          onClick={() => setOpenNotes((current) => new Set([...current, row.id]))}
                        >
                          Show all
                        </button>
                      ) : null}
                    </>
                  ) : null}
                  {row.photoCount > 0 && !row.practice ? (
                    <ReportPhotos reportId={row.id} count={row.photoCount} />
                  ) : null}
                  {row.reply ? (
                    <div className="mt-3 rounded-xl bg-muted p-3">
                      <p className="text-body-5 font-medium text-strong">
                        {replyLine(row.reply.at, timeZone)}
                      </p>
                      <p className="mt-1 text-body-4 whitespace-pre-wrap text-strong [overflow-wrap:anywhere]">
                        {row.reply.text}
                      </p>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {rows.length > shown ? (
            <Button
              type="button"
              variant="outline"
              size="kitchen"
              className="w-full bg-card text-strong"
              onClick={() => setShown((count) => count + PAGE)}
            >
              Show more reports
            </Button>
          ) : null}
        </>
      )}
    </Frame>
  );
}

export function NoticesScreen({
  state,
  userId,
  asOf,
  initial,
  kitchenPhone,
}: {
  state: Home;
  userId: string;
  asOf: string;
  initial: PartnerNoticeRow[] | null;
  kitchenPhone: string | null;
}) {
  const [rows, setRows] = useState(initial);
  const reload = async () => {
    const answer = await listNotices();
    if (answer) setRows(answer.rows);
  };
  useChannelEvent(channels.partner(state.partner.id), 'report.changed', () => void reload());
  const practice = rows?.some((row) => row.practice) ?? false;
  return (
    <Frame state={state} userId={userId} asOf={asOf} title="Notices from Foodz">
      {practice ? (
        <PartnerNotice tone="muted" icon={FlaskConical}>
          {REPORT_WORDS.practiceNotice}
        </PartnerNotice>
      ) : null}
      <PartnerNotice
        tone="muted"
        icon={Info}
        action={kitchenPhone ? <CallKitchenLink phone={kitchenPhone} /> : undefined}
      >
        <p>Repeated warnings can lead to a suspension.</p>
        <p className="mt-1">If you think this is unfair, call Foodz Kitchen.</p>
      </PartnerNotice>
      {rows === null ? (
        <LoadError what="notices" onRetry={() => void reload()} />
      ) : rows.length === 0 ? (
        <p className="text-body-4 text-muted-foreground">No notices from Foodz.</p>
      ) : (
        <ul className="space-y-3">
          {rows.map((row) => (
            <li key={row.id} className="rounded-2xl bg-warning-soft p-4">
              <div className="flex gap-3">
                <TriangleAlert className="size-5 shrink-0 text-warning-mark" aria-hidden />
                <div className="min-w-0">
                  <h2 className="text-body-4 font-semibold text-strong">
                    Warning · {row.weekOfWords}
                  </h2>
                  <p className="mt-1 text-body-4 text-strong">{row.kindWords}</p>
                </div>
              </div>
              <div className="mt-3 rounded-xl bg-card p-3">
                <p className="text-body-4 whitespace-pre-wrap text-strong [overflow-wrap:anywhere]">
                  {row.message}
                </p>
                <p className="mt-1 text-body-5 text-muted-foreground">Foodz support</p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Frame>
  );
}

/** The Profile card's two F10 rows (design 2.7): "Your reports" and "Notices from Foodz". */
export function ProfileSupportRows() {
  const [reports, setReports] = useState<PartnerReportRow[] | null>(null);
  const [notices, setNotices] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    void listReports().then((answer) => {
      if (live && answer) setReports(answer.rows);
      return answer;
    });
    void listNotices().then((answer) => {
      if (live && answer) setNotices(answer.rows.length);
      return answer;
    });
    return () => {
      live = false;
    };
  }, []);
  return (
    <>
      <SupportRow
        href="/partner/profile/reports"
        icon={ClipboardList}
        label="Your reports"
        line={reportsSummary(reports)}
      />
      <SupportRow
        href="/partner/profile/notices"
        icon={Megaphone}
        label="Notices from Foodz"
        line={noticesSummary(notices)}
      />
    </>
  );
}

function SupportRow({
  href,
  icon: Icon,
  label,
  line,
}: {
  href: '/partner/profile/reports' | '/partner/profile/notices';
  icon: typeof ClipboardList;
  label: string;
  line: string;
}) {
  return (
    <Link
      href={href}
      className="group flex min-h-16 w-full items-center gap-3 px-4 py-3 text-left hover:bg-muted focus-visible:-outline-offset-2"
    >
      <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block text-body-4 text-strong">{label}</span>
        <span className="mt-0.5 block text-body-5 text-muted-foreground tabular-nums group-hover:text-foreground">
          {line}
        </span>
      </span>
      <ChevronRight className="size-5 shrink-0 text-muted-foreground" aria-hidden />
    </Link>
  );
}
