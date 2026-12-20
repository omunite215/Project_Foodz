import { serializeJsonLd } from '@/lib/content/json-ld';

/**
 * The one place a page writes raw markup (F13 §8.7): structured data, serialised with `<`, `>`,
 * `&`, U+2028 and U+2029 escaped, from stored fields only.
 */
export function JsonLd({ data }: { data: unknown }) {
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: serializeJsonLd(data) }}
    />
  );
}
