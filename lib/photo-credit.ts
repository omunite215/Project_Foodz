/*
 * Photo credits (F12.5 §2.3, §6.4): the links a credit may hold, and the line the preview, the
 * dish page and /credits draw. The line is structured parts, never HTML, so every piece is
 * rendered as text or as a link the page builds itself. No runtime imports.
 */

export const CREDIT_SOURCES = [
  'OWN',
  'UNSPLASH',
  'PEXELS',
  'FLICKR',
  'WIKIMEDIA',
  'OTHER',
] as const;
export type CreditSource = (typeof CREDIT_SOURCES)[number];

/** The only licenses a stored photo can have (the database enum is the same list). */
export const USABLE_LICENSES = ['UNSPLASH', 'PEXELS', 'CC0_1_0', 'CC_BY_2_0', 'CC_BY_4_0'] as const;
export type UsableLicense = (typeof USABLE_LICENSES)[number];

export type CcLicense = Extract<UsableLicense, 'CC0_1_0' | 'CC_BY_2_0' | 'CC_BY_4_0'>;

export const LICENSE_NAMES = {
  CC0_1_0: 'CC0 1.0',
  CC_BY_2_0: 'CC BY 2.0',
  CC_BY_4_0: 'CC BY 4.0',
} as const satisfies Record<CcLicense, string>;

export const LICENSE_LINKS = {
  CC0_1_0: 'https://creativecommons.org/publicdomain/zero/1.0/',
  CC_BY_2_0: 'https://creativecommons.org/licenses/by/2.0/',
  CC_BY_4_0: 'https://creativecommons.org/licenses/by/4.0/',
} as const satisfies Record<CcLicense, string>;

export const CREDIT_LINK_MAX = 2048;

const REFERRAL = { utm_source: 'foodz', utm_medium: 'referral' } as const;

const SITES = {
  UNSPLASH: {
    text: 'Unsplash',
    href: 'https://unsplash.com/?utm_source=foodz&utm_medium=referral',
  },
  PEXELS: { text: 'Pexels', href: 'https://www.pexels.com/' },
} as const;

// Whitespace, control characters and invisible format characters (a right-to-left override
// can make a link read as another).
const UNSAFE = /[\s\p{Cc}\p{Cf}]/u;

/**
 * A link a credit may hold: https only, no user info, no spaces or control characters, a host
 * with a dot, at most 2048 characters. Returns the link as the browser would resolve it, or
 * null. Checked on write and again on read.
 */
export function parseCreditLink(raw: string): string | null {
  const value = raw.trim();
  if (value.length === 0 || value.length > CREDIT_LINK_MAX || UNSAFE.test(value)) return null;
  if (!/^https:\/\//i.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return null;
  const host = url.hostname;
  if (!host.includes('.') || host.startsWith('.') || host.endsWith('.')) return null;
  return url.href.length <= CREDIT_LINK_MAX ? url.href : null;
}

const isUnsplash = (host: string) => host === 'unsplash.com' || host.endsWith('.unsplash.com');

/** Unsplash asks that its links carry the app's referral (design `[BE]` 8); other hosts are left. */
export function withReferral(href: string): string {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return href;
  }
  if (!isUnsplash(url.hostname)) return href;
  for (const [key, value] of Object.entries(REFERRAL)) {
    if (!url.searchParams.has(key)) url.searchParams.append(key, value);
  }
  return url.href;
}

/** A credit as stored with its photo. */
export interface StoredCredit {
  source: CreditSource;
  author: string;
  authorUrl: string | null;
  originalUrl: string | null;
  title: string | null;
  license: UsableLicense | null;
}

/** `cropped`: a blog cover, cut to its 2:1 frame (F13 S4.2). */
export type PhotoMadeAs = 'cutout' | 'circle' | 'seeded' | 'cropped';

export interface CreditLine {
  /**
   * site: "Photo by {author} on {site}" (Unsplash, Pexels).
   * cc: "“{title}” by {author}, {license}, {made}".
   * cc-untitled: "Photo by {author}, {license}, {made}", where "Photo" is `title.text` and links
   * to the original.
   */
  form: 'site' | 'cc' | 'cc-untitled';
  author: { text: string; href: string | null };
  site: { text: 'Unsplash' | 'Pexels'; href: string } | null;
  /** Null for the site form. A link that fails its check on read leaves `href` null. */
  title: { text: string; href: string | null } | null;
  license: { text: (typeof LICENSE_NAMES)[CcLicense]; href: string } | null;
  /** "cut out from the original" · "cropped to a circle from the original"; null for the site form. */
  made: string | null;
}

const MADE_WORDS: Record<PhotoMadeAs, string> = {
  cutout: 'cut out from the original',
  circle: 'cropped to a circle from the original',
  // The photos the seed ships are cut-outs too.
  seeded: 'cut out from the original',
  cropped: 'cropped from the original',
};

const isCc = (license: UsableLicense | null): license is CcLicense =>
  license === 'CC0_1_0' || license === 'CC_BY_2_0' || license === 'CC_BY_4_0';

/**
 * The line customers read under a photo, from its stored fields only. Our own photos and photos
 * with no known source have none (U19). A stored link that fails `parseCreditLink` is dropped
 * from the line and reported through `onDropped` (the reader logs it by photo id).
 */
export function creditLineOf(
  credit: StoredCredit | null,
  madeAs: PhotoMadeAs,
  onDropped?: (field: 'authorUrl' | 'originalUrl') => void,
): CreditLine | null {
  if (!credit || credit.source === 'OWN') return null;
  const link = (field: 'authorUrl' | 'originalUrl') => {
    const raw = credit[field];
    if (raw === null) return null;
    const parsed = parseCreditLink(raw);
    if (parsed === null) onDropped?.(field);
    return parsed === null ? null : withReferral(parsed);
  };
  const authorHref = link('authorUrl');
  const originalHref = link('originalUrl');
  const author = { text: credit.author, href: authorHref };

  if (credit.source === 'UNSPLASH' || credit.source === 'PEXELS') {
    return {
      form: 'site',
      author,
      site: SITES[credit.source],
      title: null,
      license: null,
      made: null,
    };
  }
  const license = isCc(credit.license)
    ? { text: LICENSE_NAMES[credit.license], href: LICENSE_LINKS[credit.license] }
    : null;
  const made = MADE_WORDS[madeAs];
  if (credit.title) {
    return {
      form: 'cc',
      author,
      site: null,
      title: { text: credit.title, href: originalHref },
      license,
      made,
    };
  }
  return {
    form: 'cc-untitled',
    author,
    site: null,
    title: { text: 'Photo', href: originalHref },
    license,
    made,
  };
}

/** The line as plain words, for screen-reader text, the staff preview's summary and tests. */
export function creditWords(line: CreditLine): string {
  if (line.form === 'site')
    return `Photo by ${line.author.text} on ${line.site?.text ?? ''}`.trim();
  const tail = [line.license?.text, line.made].filter(Boolean).join(', ');
  const head =
    line.form === 'cc'
      ? `“${line.title?.text ?? ''}” by ${line.author.text}`
      : `Photo by ${line.author.text}`;
  return tail ? `${head}, ${tail}` : head;
}
