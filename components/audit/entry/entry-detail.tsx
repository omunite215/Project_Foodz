import Link from 'next/link';
import type { ReactNode } from 'react';
import type { AuditEntryDto } from '@/server/modules/audit/shape';

/*
 * One audit entry (F18 design 3.1-3.5): when, who, what, about, the catalog's facts and, for a
 * real admin, the network details. The drawer on the list and the entry's own page draw the same
 * component. Every value is text; nothing here edits, hides or annotates an entry.
 */

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 border-t border-neutral-6 py-3 first:border-t-0 first:pt-0 sm:grid-cols-[8.5rem_1fr] sm:gap-4">
      <dt className="text-body-5 font-medium text-neutral-3">{label}</dt>
      <dd className="min-w-0 text-body-4 text-neutral-1 [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

const NETWORK_WORDS = {
  expired: 'No longer kept (we keep them for 90 days).',
  unknown: 'Not known (the request didn\u2019t say where it came from).',
} as const;

export function EntryDetail({ entry }: { entry: AuditEntryDto }) {
  return (
    <div className="space-y-6">
      <p className="font-heading text-title-3 text-neutral-1 [overflow-wrap:anywhere]">
        {entry.sentence}
      </p>
      <dl>
        <Row label="When">
          <span className="block tabular-nums">{entry.when}</span>
          <span className="block text-body-5 text-neutral-3 tabular-nums">{entry.whenUtc}</span>
        </Row>
        <Row label="Who">
          {entry.who.href ? (
            <Link
              href={entry.who.href}
              className="font-medium underline underline-offset-4 hover:text-neutral-2"
            >
              {entry.who.words}
            </Link>
          ) : (
            entry.who.words
          )}
          {entry.who.role ? <span className="text-neutral-3"> · {entry.who.role}</span> : null}
        </Row>
        <Row label="What">
          <span className="block">{entry.category ?? 'Not in a category'}</span>
          <code className="mt-1 inline-block rounded-md bg-neutral-7 px-1.5 py-0.5 text-body-5 text-neutral-2">
            {entry.action}
          </code>
        </Row>
        {entry.about ? (
          <Row label="About">
            {entry.about.href ? (
              <Link
                href={entry.about.href}
                className="font-medium underline underline-offset-4 hover:text-neutral-2"
              >
                {entry.about.words}
              </Link>
            ) : (
              entry.about.words
            )}
          </Row>
        ) : null}
        <Row label="Entry number">
          <span className="tabular-nums">{entry.id}</span>
        </Row>
      </dl>

      <section aria-labelledby={`facts-${entry.id}`}>
        <h3 id={`facts-${entry.id}`} className="text-body-3 font-semibold text-neutral-1">
          Details
        </h3>
        {'raw' in entry.facts ? (
          <pre className="mt-2 overflow-x-auto rounded-xl bg-neutral-7 p-3 text-body-5 whitespace-pre-wrap text-neutral-2 [overflow-wrap:anywhere]">
            {entry.facts.raw}
          </pre>
        ) : entry.facts.length === 0 ? (
          <p className="mt-2 text-body-4 text-neutral-3">This entry keeps no other details.</p>
        ) : (
          <dl className="mt-2">
            {entry.facts.map((fact) => (
              <Row key={fact.label} label={fact.label}>
                {fact.value}
              </Row>
            ))}
          </dl>
        )}
      </section>

      {entry.network === null ? null : (
        <section aria-labelledby={`network-${entry.id}`}>
          <h3 id={`network-${entry.id}`} className="text-body-3 font-semibold text-neutral-1">
            Network details
          </h3>
          {typeof entry.network === 'string' ? (
            <p className="mt-2 text-body-4 text-neutral-2">{NETWORK_WORDS[entry.network]}</p>
          ) : (
            <dl className="mt-2">
              <Row label="Address">
                <span className="tabular-nums">{entry.network.ip}</span>
              </Row>
              <Row label="Device">
                <span className="block">{entry.network.device}</span>
                {entry.network.deviceRaw ? (
                  <span className="mt-1 block text-body-5 text-neutral-3">
                    {entry.network.deviceRaw}
                  </span>
                ) : null}
              </Row>
            </dl>
          )}
        </section>
      )}
    </div>
  );
}
