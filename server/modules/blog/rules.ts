import { DOC_LIMITS } from '@/lib/content/document';
import {
  CREDIT_SOURCES,
  parseCreditLink,
  type StoredCredit,
  USABLE_LICENSES,
} from '@/lib/photo-credit';
import {
  BLOG_LIMITS,
  type CreditView,
  type PostState,
  type PublishCheck,
  type PublishChecks,
} from './schema';

/*
 * The blog's pure rules (F13 §1.2, §3.5): a post's state from its columns, and the publish
 * checks, run on every save and before every publish-family write so the checklist and the
 * refusal never disagree.
 */

export interface StateColumns {
  firstPublishedAt: Date | null;
  scheduledFor: Date | null;
  unpublishedAt: Date | null;
  deletedAt: Date | null;
}

/** deleted · unpublished · scheduled (its time ahead) · published (or due) · draft. */
export function stateOf(row: StateColumns, now: Date): PostState {
  if (row.deletedAt) return 'deleted';
  if (row.unpublishedAt) return 'unpublished';
  if (row.scheduledFor && row.scheduledFor.getTime() > now.getTime()) return 'scheduled';
  if (row.firstPublishedAt || row.scheduledFor) return 'published';
  return 'draft';
}

/** Readers see it: published (or its time came) and not unpublished or deleted. */
export const isPublic = (row: StateColumns, now: Date) => stateOf(row, now) === 'published';

/** A scheduled post whose time came: the next write makes the publication its own. */
export const isDue = (row: StateColumns, now: Date) =>
  row.firstPublishedAt === null &&
  row.scheduledFor !== null &&
  row.scheduledFor.getTime() <= now.getTime();

const length = (value: string | null) => (value ? Array.from(value).length : 0);

/** What a cover's credit still needs to be complete (A148.6, F12.5's table), or null. */
export function creditGap(credit: CreditView): string | null {
  const author = credit.author.trim();
  switch (credit.source) {
    case null:
      return 'Add a credit for the cover.';
    case 'OWN':
      return null;
    case 'UNSPLASH':
    case 'PEXELS':
      if (!author) return "Add the photographer's name to the cover's credit.";
      if (!parseCreditLink(credit.originalUrl))
        return "The cover's credit needs a link to the original.";
      return null;
    default: {
      if (!author) return "Add the author's name to the cover's credit.";
      if (!parseCreditLink(credit.originalUrl))
        return "The cover's credit needs a link to the original.";
      const license = credit.license;
      if (license !== 'CC0_1_0' && license !== 'CC_BY_2_0' && license !== 'CC_BY_4_0') {
        return "Choose the cover's license.";
      }
      if (license !== 'CC0_1_0' && !credit.title.trim()) {
        return "Add the original's title to the cover's credit (CC BY asks for it).";
      }
      return null;
    }
  }
}

export interface CheckFacts {
  title: string | null;
  slug: string | null;
  excerpt: string | null;
  words: number;
  /** Heading levels in document order. */
  headings: (2 | 3)[];
  tagCount: number;
  cover:
    | { kind: 'none' }
    | { kind: 'upload'; status: 'READY' | 'PENDING' | 'GONE' }
    | { kind: 'design-file' };
  coverAlt: string | null;
  coverDecorative: boolean;
  credit: CreditView;
  searchTitle: string | null;
  searchDescription: string | null;
  /** Another post (not deleted) with the same title, compared without case or accents. */
  titleTaken: { postId: string; title: string; state: PostState } | null;
}

const stop = (
  code: PublishCheck['code'],
  anchor: PublishCheck['anchor'],
  words: string,
  short: string,
  extra: Partial<PublishCheck> = {},
): PublishCheck => ({ code, level: 'stop', anchor, words, short, ...extra });

const warning = (
  code: PublishCheck['code'],
  anchor: PublishCheck['anchor'],
  words: string,
  short: string,
): PublishCheck => ({ code, level: 'warning', anchor, words, short });

/** The checklist (§3.5). Stops block publishing; warnings are worth a look. */
export function publishChecks(facts: CheckFacts): PublishChecks {
  const stops: PublishCheck[] = [];
  const warnings: PublishCheck[] = [];

  const titleLength = length(facts.title);
  if (titleLength === 0) stops.push(stop('TITLE_REQUIRED', 'title', 'Add a title.', 'add a title'));
  else if (titleLength < BLOG_LIMITS.titlePublishMin) {
    stops.push(
      stop(
        'TITLE_LENGTH',
        'title',
        'Use at least 5 characters in the title.',
        'lengthen the title',
      ),
    );
  } else if (titleLength > BLOG_LIMITS.titlePublishMax) {
    stops.push(
      stop('TITLE_LENGTH', 'title', 'Keep the title to 80 characters.', 'shorten the title'),
    );
  }
  if (facts.titleTaken) {
    stops.push(
      stop(
        'TITLE_TAKEN',
        'title',
        `${facts.titleTaken.title} is already a post (${facts.titleTaken.state}). Open it, or change the title.`,
        'change the title',
        { linkTo: { postId: facts.titleTaken.postId, title: facts.titleTaken.title } },
      ),
    );
  }
  if (!facts.slug) {
    stops.push(stop('ADDRESS_REQUIRED', 'address', 'Add an address.', 'add an address'));
  }
  const excerptLength = length(facts.excerpt);
  if (excerptLength < BLOG_LIMITS.excerptPublishMin) {
    stops.push(
      stop(
        'EXCERPT_LENGTH',
        'excerpt',
        'Write an excerpt of at least 50 characters.',
        'write an excerpt',
      ),
    );
  } else if (excerptLength > BLOG_LIMITS.excerptPublishMax) {
    stops.push(
      stop(
        'EXCERPT_LENGTH',
        'excerpt',
        'Keep the excerpt to 200 characters.',
        'shorten the excerpt',
      ),
    );
  }
  if (facts.words < DOC_LIMITS.wordsToPublish) {
    stops.push(
      stop(
        'TOO_FEW_WORDS',
        'body',
        `Write at least 100 words. The post has ${facts.words.toLocaleString('en-US')}.`,
        'write at least 100 words',
      ),
    );
  }
  if (facts.tagCount < 1)
    stops.push(stop('TAG_REQUIRED', 'tags', 'Add at least one tag.', 'add a tag'));

  if (facts.cover.kind === 'none') {
    stops.push(stop('COVER_REQUIRED', 'cover', 'Add a cover.', 'add a cover'));
  } else {
    if (!facts.coverDecorative && !facts.coverAlt) {
      stops.push(
        stop(
          'COVER_DESCRIPTION_REQUIRED',
          'cover:description',
          'Describe the cover, or mark it decorative.',
          'describe the cover',
        ),
      );
    }
    if (facts.cover.kind === 'upload') {
      const gap = creditGap(facts.credit);
      if (gap)
        stops.push(
          stop('PICTURE_CREDIT_REQUIRED', 'cover:credit', gap, 'complete the cover credit'),
        );
      if (facts.cover.status === 'PENDING') {
        stops.push(
          stop(
            'PICTURE_NOT_READY',
            'cover',
            'The cover is still being checked.',
            'wait for the cover check',
          ),
        );
      } else if (facts.cover.status === 'GONE') {
        stops.push(
          stop(
            'COVER_REQUIRED',
            'cover',
            "That picture isn't available any more. Upload it again.",
            'upload the cover again',
          ),
        );
      }
    } else {
      warnings.push(
        warning(
          'DESIGN_FILE_COVER',
          'cover',
          'Cover from the original design file. Its source is unknown, so replace it before launch.',
          'replace the design-file cover',
        ),
      );
    }
  }

  if (length(facts.searchTitle) > BLOG_LIMITS.searchTitlePublish) {
    stops.push(
      stop(
        'FIELD_TOO_LONG',
        'search:title',
        'Keep the search title to 60 characters.',
        'shorten the search title',
      ),
    );
  }
  const description = length(facts.searchDescription);
  if (description === 0) {
    warnings.push(
      warning(
        'NO_SEARCH_DESCRIPTION',
        'search:description',
        'No search description. Search engines use the excerpt.',
        'add a search description',
      ),
    );
  } else if (
    description < BLOG_LIMITS.searchDescriptionMin ||
    description > BLOG_LIMITS.searchDescriptionMax
  ) {
    stops.push(
      stop(
        'SEARCH_DESCRIPTION_LENGTH',
        'search:description',
        'Search descriptions need 50 to 160 characters. Leave it empty to use the excerpt.',
        'fix the search description',
      ),
    );
  }

  let seenHeading = false;
  for (const level of facts.headings) {
    if (level === 2) seenHeading = true;
    else if (!seenHeading) {
      warnings.push(
        warning(
          'HEADING_SKIPPED',
          'body',
          'A subheading has no heading above it.',
          'add a heading',
        ),
      );
      break;
    }
  }

  return {
    stops,
    warnings,
    summary: stops.length
      ? `Not ready to publish: ${stops.map((check) => check.short).join(' · ')}.`
      : null,
    ready: stops.length
      ? null
      : warnings.length === 0
        ? 'Ready to publish.'
        : `Ready to publish. ${warnings.length === 1 ? '1 thing is' : `${warnings.length} things are`} worth a look.`,
  };
}

/** Heading levels in document order, read leniently. */
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function headingLevels(document: unknown): (2 | 3)[] {
  const content = isObject(document) ? document.content : undefined;
  if (!Array.isArray(content)) return [];
  return content.flatMap((node: unknown): (2 | 3)[] => {
    if (!isObject(node) || node.type !== 'heading') return [];
    return [isObject(node.attrs) && node.attrs.level === 3 ? 3 : 2];
  });
}

/** State names as the list and the chips say them. */
export const STATE_LABELS: Record<PostState, string> = {
  draft: 'Draft',
  scheduled: 'Scheduled',
  published: 'Published',
  unpublished: 'Unpublished',
  deleted: 'Recently deleted',
};

/** A credit as `creditLineOf` reads it, or null when there is none yet. */
export function storedCreditOf(credit: {
  source: string | null;
  author: string | null;
  authorUrl: string | null;
  originalUrl: string | null;
  title: string | null;
  license: string | null;
}): StoredCredit | null {
  const source = CREDIT_SOURCES.find((known) => known === credit.source);
  if (!source || !credit.author) return null;
  return {
    source,
    author: credit.author,
    authorUrl: credit.authorUrl,
    originalUrl: credit.originalUrl,
    title: credit.title,
    license: USABLE_LICENSES.find((known) => known === credit.license) ?? null,
  };
}
