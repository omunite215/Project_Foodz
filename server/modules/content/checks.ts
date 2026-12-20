import { headingsOf } from '@/lib/content/anchors';
import {
  countWords,
  linksOf,
  PAGE_PROFILE,
  plainText,
  storedDocumentSchema,
} from '@/lib/content/document';
import { faqProblems, faqStructure } from '@/lib/content/faq';
import { isPageSlug, ITEMS, type ItemSlug, type PageSlug } from '@/lib/content/items';
import {
  contactChecks,
  contactValues,
  searchChecks,
  searchValues,
  type SiteTextCheck,
} from '@/lib/content/site-texts';
import type { ContentCheck } from './schema';

/*
 * Publish checks (F15 C §3): stops and warnings run on the stored working copy, returned after
 * every save and run again at publish. Saves are permissive; these say what publishing needs.
 */

const length = (value: string | null) => (value ? Array.from(value).length : 0);

export interface PageFacts {
  slug: PageSlug;
  title: string;
  document: unknown;
  searchTitle: string | null;
  searchDescription: string | null;
  /** Heading ids of every page's live version, for links to a section. */
  liveAnchors: Partial<Record<PageSlug, string[]>>;
}

const PATHS: Record<string, PageSlug> = Object.fromEntries(
  Object.values(ITEMS).flatMap((item) => (isPageSlug(item.slug) ? [[item.path, item.slug]] : [])),
);

export function pageChecks(facts: PageFacts): ContentCheck[] {
  const stops: ContentCheck[] = [];
  const warnings: ContentCheck[] = [];
  const title = facts.title.trim();
  if (length(title) < 3) {
    stops.push({
      code: 'FIELD_REQUIRED',
      level: 'stop',
      field: 'title',
      words: 'The page needs a title.',
    });
  } else if (length(title) > 60) {
    stops.push({
      code: 'FIELD_TOO_LONG',
      level: 'stop',
      field: 'title',
      words: 'Keep the title to 60 characters.',
    });
  }
  const words = countWords(plainText(facts.document));
  if (words < PAGE_PROFILE.wordsToPublish) {
    stops.push({
      code: 'FIELD_REQUIRED',
      level: 'stop',
      field: 'body',
      words: `The page needs at least ${PAGE_PROFILE.wordsToPublish} words.`,
    });
  }
  if (facts.slug !== 'partner-terms') {
    if (length(facts.searchTitle) > 60) {
      stops.push({
        code: 'FIELD_TOO_LONG',
        level: 'stop',
        field: 'searchTitle',
        words: 'Keep the search title to 60 characters.',
      });
    }
    const description = length(facts.searchDescription);
    if (description === 0) {
      warnings.push({
        code: 'NO_SEARCH_DESCRIPTION',
        level: 'warning',
        field: 'searchDescription',
        words: "No search description. Search engines use Search and sharing's default.",
      });
    } else if (description < 50) {
      stops.push({
        code: 'FIELD_TOO_SHORT',
        level: 'stop',
        field: 'searchDescription',
        words: 'The search description needs at least 50 characters.',
      });
    } else if (description > 160) {
      stops.push({
        code: 'FIELD_TOO_LONG',
        level: 'stop',
        field: 'searchDescription',
        words: 'Keep the search description to 160 characters.',
      });
    }
  }
  if (facts.slug === 'faq') {
    for (const problem of faqProblems(faqStructure(facts.document))) {
      (problem.level === 'stop' ? stops : warnings).push({ ...problem, field: 'body' });
    }
  }
  // Links to a section of a page that doesn't have it (C §3.2): a warning, never a stop.
  const parsed = storedDocumentSchema.safeParse(facts.document);
  if (parsed.success) {
    const own = headingsOf(facts.document).map((heading) => heading.id);
    for (const href of linksOf(parsed.data)) {
      const hashAt = href.indexOf('#');
      if (!href.startsWith('/') || hashAt === -1) continue;
      const target = PATHS[href.slice(0, hashAt)];
      if (!target) continue;
      const anchor = href.slice(hashAt + 1);
      const ids = target === facts.slug ? own : (facts.liveAnchors[target] ?? []);
      if (!ids.includes(anchor)) {
        warnings.push({
          code: 'LINK_ANCHOR_MISSING',
          level: 'warning',
          field: 'body',
          words: `${ITEMS[target].name} has no section at #${anchor} right now. Customers land at the top of the page.`,
        });
      }
    }
  }
  return [...stops, ...warnings];
}

const fromSiteText = (check: SiteTextCheck): ContentCheck => ({
  code: check.code,
  level: check.level,
  field: check.field,
  words: check.words,
});

/** A site text's checks; a stored copy that no longer parses is one stop. */
export function siteTextChecks(slug: ItemSlug, values: unknown): ContentCheck[] {
  if (slug === 'contact-and-footer') {
    const parsed = contactValues.safeParse(values);
    if (!parsed.success) return [UNREADABLE];
    return contactChecks(parsed.data).map(fromSiteText);
  }
  if (slug === 'search-and-sharing') {
    const parsed = searchValues.safeParse(values);
    if (!parsed.success) return [UNREADABLE];
    return searchChecks(parsed.data).map(fromSiteText);
  }
  return [];
}

const UNREADABLE: ContentCheck = {
  code: 'FIELD_REQUIRED',
  level: 'stop',
  words: 'Some of these values could not be read. Fill in each field again.',
};

export const stopsOf = (checks: ContentCheck[]) => checks.filter((check) => check.level === 'stop');

export { isPageSlug };
