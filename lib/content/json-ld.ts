/*
 * Structured data (F13 §8.7, A151.2, J16.1): built only from stored fields and serialised so no
 * value can close the script element it sits in: `<`, `>`, `&`, U+2028 and U+2029 are written
 * as JSON escapes, which every JSON reader turns back into the same text.
 */

const UNSAFE = /[<>&\u2028\u2029]/g;

export function serializeJsonLd(value: unknown): string {
  return JSON.stringify(value).replace(
    UNSAFE,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

export interface BlogPostingFacts {
  url: string;
  headline: string;
  description: string;
  image: string | null;
  datePublished: string;
  dateModified: string;
}

/** A `BlogPosting`, with Foodz as author and publisher (never a staff name, U14). */
export function blogPostingJsonLd(facts: BlogPostingFacts) {
  const foodz = { '@type': 'Organization', name: 'Foodz' };
  return {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: facts.headline,
    description: facts.description,
    ...(facts.image ? { image: [facts.image] } : {}),
    datePublished: facts.datePublished,
    dateModified: facts.dateModified,
    author: foodz,
    publisher: foodz,
    mainEntityOfPage: { '@type': 'WebPage', '@id': facts.url },
  };
}
