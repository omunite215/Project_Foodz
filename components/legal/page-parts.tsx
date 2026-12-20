import Link from 'next/link';
import { ArrowDown, LifeBuoy } from 'lucide-react';
import type { PageHeading } from '@/lib/content/anchors';
import type { FaqStructure } from '@/lib/content/faq';
import { Button } from '@/components/ui/button';

/*
 * The pieces of a site page (F15 design 8.2 to 8.5), drawn on the server: plain fragment links
 * that work before scripts load, and words that come from the page's own headings as React text.
 */

const dayIn = (iso: string, timeZone: string, month: 'short' | 'long') =>
  new Date(iso).toLocaleDateString('en-US', { timeZone, month, day: 'numeric', year: 'numeric' });

/** "2027-01-04": the publish day in store time, for `time dateTime`. */
const isoDayIn = (iso: string, timeZone: string) =>
  new Date(iso).toLocaleDateString('en-CA', { timeZone });

/**
 * "Version 2 · Last updated Jan 4, 2027" (Terms, Privacy Policy) or "Last updated Jan 4, 2027"
 * (Refund Policy, FAQ); heard as "Version 2, Last updated January 4, 2027".
 */
export function VersionLine({
  version,
  publishedAt,
  timeZone,
}: {
  version: number | null;
  publishedAt: string;
  timeZone: string;
}) {
  return (
    <p className="mt-2 text-body-5 font-medium text-muted-foreground md:text-body-3">
      {version !== null ? (
        <>
          Version {version}
          <span aria-hidden="true"> · </span>
          <span className="sr-only">, </span>
        </>
      ) : null}
      Last updated{' '}
      <time dateTime={isoDayIn(publishedAt, timeZone)}>
        <span aria-hidden="true">{dayIn(publishedAt, timeZone, 'short')}</span>
        <span className="sr-only">{dayIn(publishedAt, timeZone, 'long')}</span>
      </time>
    </p>
  );
}

const TOC_LINK =
  'flex min-h-11 items-center py-2.5 text-body-4 text-brand-strong underline underline-offset-4 hover:text-brand-deep focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid';

/** "On this page" (8.3): pages with 4 or more Headings; a label, not a heading. */
export function OnThisPage({ headings }: { headings: PageHeading[] }) {
  const sections = headings.filter((heading) => heading.level === 2);
  if (sections.length < 4) return null;
  return (
    <nav
      aria-labelledby="toc-label"
      className="mt-8 rounded-xl border border-neutral-6 bg-white p-4 md:p-5"
    >
      <p id="toc-label" className="text-body-5 font-medium text-muted-foreground">
        On this page
      </p>
      <ol className="mt-2 md:columns-2 md:gap-8">
        {sections.map((heading) => (
          <li key={heading.id} className="break-inside-avoid">
            <a href={`#${heading.id}`} className={TOC_LINK}>
              {heading.text}
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

function QuestionLink({ anchor, text }: { anchor: string; text: string }) {
  return (
    <li>
      <a
        href={`#${anchor}`}
        className="flex min-h-11 items-start gap-2 py-2.5 text-body-4 text-brand-strong underline underline-offset-4 hover:text-brand-deep focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
      >
        <ArrowDown aria-hidden="true" className="mt-1 size-4 shrink-0 text-neutral-3" />
        {text}
      </a>
    </li>
  );
}

/** The FAQ's question list (8.4): every question, grouped when staff use Headings. */
export function FaqQuestionList({ faq }: { faq: FaqStructure }) {
  if (faq.questions.length === 0) return null;
  const count = plural(faq.questions.length, 'question', 'questions');
  const ungrouped = faq.questions.filter((question) => question.group === null);
  return (
    <nav
      aria-label="Questions"
      className="mt-8 rounded-xl border border-neutral-6 bg-white p-4 md:p-5"
    >
      <p className="text-body-5 font-medium text-muted-foreground">
        {faq.groups.length > 0
          ? `${count} in ${plural(faq.groups.length, 'group', 'groups')}`
          : count}
      </p>
      <ol className="mt-2 divide-y divide-neutral-6">
        {ungrouped.map((question) => (
          <QuestionLink key={question.anchor} anchor={question.anchor} text={question.text} />
        ))}
        {faq.groups.map((group, index) => {
          const questions = faq.questions.filter((question) => question.group === index);
          if (questions.length === 0) return null;
          return (
            <li key={group.anchor} className="py-2.5">
              <p className="text-body-5 font-semibold text-neutral-2">{group.text}</p>
              <ol className="divide-y divide-neutral-6">
                {questions.map((question) => (
                  <QuestionLink
                    key={question.anchor}
                    anchor={question.anchor}
                    text={question.text}
                  />
                ))}
              </ol>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** "Didn't find your answer?" (8.5): the site's, outside the editable page. */
export function MoreHelp({ signedIn }: { signedIn: boolean }) {
  return (
    <aside
      aria-labelledby="more-help"
      className="mx-auto mt-12 mb-15 flex max-w-[662px] gap-3 rounded-xl bg-tag-3-bg p-4 md:mb-20 md:p-5"
    >
      <LifeBuoy aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-tag-3" />
      <div className="min-w-0">
        <h2 id="more-help" className="text-body-3 font-semibold text-neutral-1">
          Didn&apos;t find your answer?
        </h2>
        <p className="mt-1 text-body-5 text-neutral-1 md:text-body-4">
          {signedIn
            ? "Write to us, or get help with an order you've placed."
            : "Write to us, and we'll reply by email."}
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button asChild variant="outline" size="touch" className="bg-white">
            <Link href="/contact">Contact us</Link>
          </Button>
          {signedIn ? (
            <Button asChild variant="outline" size="touch" className="bg-white">
              <Link href="/account/orders">Get help with an order</Link>
            </Button>
          ) : null}
        </div>
      </div>
    </aside>
  );
}
