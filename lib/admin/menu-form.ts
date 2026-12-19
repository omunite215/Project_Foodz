import type { Cuisine } from '@/server/db/enums';
import {
  type CreditLicense,
  type CreditSource,
  DISH_LIMITS,
  dishContentInput,
  type DishContentView,
  type DishEditorView,
  type DishProblem,
  type DishTag,
  type PhotoInput,
  type PhotoView,
  type SaveDishInput,
  type SaveDishMode,
} from '@/server/modules/dishes/schema';
import { addressFromName } from '@/lib/dish-address';
import { parsePriceCents, priceFieldText } from './menu-text';

/*
 * The dish form's values and the save they make (F12.5 design 3.3 to 3.13). The form keeps text
 * as typed; the save cleans it through the module's own schema, so a problem the browser can see
 * is named under its field before anything is sent. Photos keep their order: the first is the
 * cover.
 */

export interface CreditValues {
  source: CreditSource | '';
  author: string;
  authorUrl: string;
  originalUrl: string;
  title: string;
  license: CreditLicense | '';
}

export interface PhotoItem {
  /** Stable while the card lives. */
  key: string;
  kind: 'keep' | 'new';
  /** keep: the live photo. */
  photoId: string | null;
  /** new: the upload queue's tile, and its upload once checked. */
  tileKey: string | null;
  uploadId: string | null;
  url: string | null;
  alt: string;
  decorative: boolean;
  /** Null for a seeded photo: its stored credit can't change (send `credit: null`). */
  credit: CreditValues | null;
  /** The credit's fields are open (a new photo, an incomplete credit, or "Change credit"). */
  creditOpen: boolean;
  seeded: boolean;
  /** Marked for removal: removed at the next save, until then "Undo" puts it back. */
  removed: boolean;
  madeWords: string;
  soft: boolean;
}

export interface DishValues {
  title: string;
  slug: string;
  /** A new dish's address follows its name until it's edited by hand. */
  slugEdited: boolean;
  description: string;
  cuisine: Cuisine | '';
  price: string;
  prep: string;
  flavors: string[];
  tags: DishTag[];
  isSpecial: boolean;
  photos: PhotoItem[];
}

export const EMPTY_CREDIT: CreditValues = {
  source: '',
  author: '',
  authorUrl: '',
  originalUrl: '',
  title: '',
  license: '',
};

export const EMPTY_DISH: DishValues = {
  title: '',
  slug: '',
  slugEdited: false,
  description: '',
  cuisine: '',
  price: '',
  prep: String(DISH_LIMITS.prepDefault),
  flavors: [],
  tags: [],
  isSpecial: false,
  photos: [],
};

const creditOf = (photo: PhotoView): CreditValues | null => {
  if (photo.madeAs === 'seeded') return null;
  if (!photo.credit) return { ...EMPTY_CREDIT };
  return {
    source: photo.credit.source,
    author: photo.credit.author,
    authorUrl: photo.credit.authorUrl ?? '',
    originalUrl: photo.credit.originalUrl ?? '',
    title: photo.credit.title ?? '',
    license: photo.credit.license ?? '',
  };
};

export function photoItemOf(photo: PhotoView): PhotoItem {
  const credit = creditOf(photo);
  return {
    key: `keep-${photo.id}`,
    kind: 'keep',
    photoId: photo.id,
    tileKey: null,
    uploadId: photo.uploadId,
    url: photo.url,
    alt: photo.alt ?? '',
    decorative: photo.decorative,
    credit,
    creditOpen: credit !== null && credit.source === '',
    seeded: photo.madeAs === 'seeded',
    removed: false,
    madeWords: photo.madeWords,
    soft: photo.soft,
  };
}

/** A checked upload as a new photo card. */
export function newPhotoItem(tile: {
  key: string;
  uploadId: string;
  url: string | null;
  soft?: boolean;
  circle?: boolean;
}): PhotoItem {
  return {
    key: `new-${tile.key}`,
    kind: 'new',
    photoId: null,
    tileKey: tile.key,
    uploadId: tile.uploadId,
    url: tile.url,
    alt: '',
    decorative: true,
    credit: { ...EMPTY_CREDIT },
    creditOpen: true,
    seeded: false,
    removed: false,
    madeWords: tile.circle ? 'Cropped to a circle · added just now' : 'Cut-out · added just now',
    soft: tile.soft ?? false,
  };
}

export function valuesOf(view: DishContentView): DishValues {
  return {
    title: view.title,
    slug: view.slug,
    slugEdited: true,
    description: view.description,
    cuisine: view.cuisine,
    price: priceFieldText(view.priceCents),
    prep: String(view.prepMinutes),
    flavors: [...view.flavors],
    tags: [...view.tags],
    isSpecial: view.isSpecial,
    photos: view.photos.map(photoItemOf),
  };
}

/** What the save compares, without the open/closed state of a credit. */
function comparable(values: DishValues) {
  return JSON.stringify({
    ...values,
    slugEdited: undefined,
    price: parsePriceCents(values.price) ?? values.price,
    photos: values.photos.map((photo) => ({ ...photo, creditOpen: undefined })),
  });
}

export const sameValues = (a: DishValues, b: DishValues) => comparable(a) === comparable(b);

/** The name, and with it the address while she hasn't edited it (A124.2). */
export function withTitle(values: DishValues, title: string, isNew: boolean): DishValues {
  return {
    ...values,
    title,
    ...(isNew && !values.slugEdited ? { slug: addressFromName(title) } : {}),
  };
}

// ------------------------------------------------------------------ the save

export interface FormProblem {
  /** The form field: 'title', 'slug', 'flavors.2', 'photos.1.alt', 'photos.1.credit.license' … */
  field: string;
  label: string;
  words: string;
}

const FIELD_LABELS: Record<string, string> = {
  title: 'Name',
  slug: 'Address',
  description: 'Description',
  cuisine: 'Category',
  priceCents: 'Price',
  price: 'Price',
  prepMinutes: 'Prep time',
  prep: 'Prep time',
  flavors: 'Extra flavors',
  tags: 'Dietary tags',
  isSpecial: 'Special',
  photos: 'Photos',
};

/** "Photo 2", "Extra flavor 3", "Name" for a problem's field. */
export function fieldLabel(field: string): string {
  const parts = field.replace(/^content\./, '').split('.');
  const [head, index] = parts;
  if (head === 'photos' && index !== undefined && /^\d+$/.test(index)) {
    return `Photo ${Number(index) + 1}`;
  }
  if (head === 'flavors' && index !== undefined && /^\d+$/.test(index)) {
    return `Extra flavor ${Number(index) + 1}`;
  }
  return FIELD_LABELS[head ?? ''] ?? 'Dish';
}

/** The form's own name for a server field ("priceCents" → "price"). */
export const formField = (field: string) =>
  field
    .replace(/^content\./, '')
    .replace(/^priceCents$/, 'price')
    .replace(/^prepMinutes$/, 'prep');

export const problemOf = (field: string, words: string): FormProblem => ({
  field: formField(field),
  label: fieldLabel(field),
  words,
});

/** A list field's place: "photos.2.alt" is 2. */
const placeOf = (field: string) => Number(field.split('.')[1] ?? 0) || 0;

/** One problem per field, in the form's order. */
export function orderedProblems(problems: readonly FormProblem[]): FormProblem[] {
  const order = [
    'title',
    'slug',
    'description',
    'cuisine',
    'prep',
    'isSpecial',
    'price',
    'flavors',
    'tags',
    'photos',
  ];
  const seen = new Set<string>();
  const unique = problems.filter((problem) => {
    if (seen.has(problem.field)) return false;
    seen.add(problem.field);
    return true;
  });
  const rank = (field: string) => {
    const head = field.split('.')[0] ?? '';
    const at = order.indexOf(head);
    return at === -1 ? order.length : at;
  };
  return unique.toSorted(
    (a, b) => rank(a.field) - rank(b.field) || placeOf(a.field) - placeOf(b.field),
  );
}

/** The server's problems (INVALID_INPUT's `details.problems`, NOT_READY's `missing`). */
export function serverProblems(
  problems: readonly Pick<DishProblem, 'field' | 'words'>[],
): FormProblem[] {
  return orderedProblems(problems.map((problem) => problemOf(problem.field, problem.words)));
}

function creditInput(credit: CreditValues | null) {
  if (credit === null) return null;
  const blank =
    credit.source === '' &&
    !credit.author.trim() &&
    !credit.authorUrl.trim() &&
    !credit.originalUrl.trim() &&
    !credit.title.trim();
  if (blank) return null;
  return {
    source: credit.source,
    author: credit.source === 'OWN' ? 'Foodz' : credit.author,
    authorUrl: credit.source === 'OWN' ? null : credit.authorUrl,
    originalUrl: credit.source === 'OWN' ? null : credit.originalUrl,
    title: credit.source === 'OWN' ? null : credit.title,
    license:
      credit.source === 'UNSPLASH'
        ? 'UNSPLASH'
        : credit.source === 'PEXELS'
          ? 'PEXELS'
          : credit.source === 'OWN' || credit.license === ''
            ? null
            : credit.license,
  };
}

export function photosInput(photos: readonly PhotoItem[]) {
  return photos
    .filter((photo) => !photo.removed)
    .map((photo, index) => {
      const decorative = index === 0 ? photo.decorative : false;
      const alt = decorative ? null : photo.alt;
      const credit = creditInput(photo.credit);
      return photo.kind === 'keep'
        ? { kind: 'keep' as const, photoId: photo.photoId ?? '', alt, decorative, credit }
        : { kind: 'new' as const, uploadId: photo.uploadId ?? '', alt, decorative, credit };
    });
}

export type BuiltSave = { ok: true; input: SaveDishInput } | { ok: false; problems: FormProblem[] };

/**
 * The save for these values, or the problems the browser can name first: the module's schema,
 * a chosen category, a price for a dish whose price is the form's, and the photos' descriptions.
 */
export function buildSave(
  values: DishValues,
  {
    dishId,
    version,
    idempotencyKey,
    mode,
    priceInForm,
  }: {
    dishId: string | null;
    version: number | null;
    idempotencyKey: string;
    mode: SaveDishMode;
    priceInForm: boolean;
  },
): BuiltSave {
  const problems: FormProblem[] = [];
  const priceCents = priceInForm ? parsePriceCents(values.price) : null;
  if (priceInForm && priceCents === null) {
    problems.push(problemOf('price', 'Enter a price from $0.50 to $200.00, like 13.99.'));
  }
  const prep = /^\d{1,3}$/.test(values.prep.trim()) ? Number(values.prep.trim()) : Number.NaN;
  const kept = values.photos.filter((photo) => !photo.removed);
  kept.forEach((photo, index) => {
    if (index > 0 && !photo.alt.trim()) {
      problems.push(
        problemOf(
          `photos.${index}.alt`,
          `Describe photo ${index + 1} for people who can't see it, for example 'Japchae from above, with sesame and spring onion'.`,
        ),
      );
    }
    if (index === 0 && !photo.decorative && !photo.alt.trim()) {
      problems.push(
        problemOf(
          `photos.0.alt`,
          "Describe photo 1 for people who can't see it, or choose Decorative.",
        ),
      );
    }
    const credit = photo.credit;
    if (credit && credit.source === '' && creditInput(credit) !== null) {
      problems.push(problemOf(`photos.${index}.credit.source`, 'Choose where the photo is from.'));
    }
  });
  const content = {
    title: values.title,
    slug: values.slug,
    description: values.description,
    cuisine: values.cuisine,
    ...(priceInForm && priceCents !== null ? { priceCents } : {}),
    prepMinutes: prep,
    flavors: values.flavors,
    tags: values.tags,
    isSpecial: values.isSpecial,
    photos: photosInput(values.photos),
  };
  const parsed = dishContentInput.safeParse(content);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const path = issue.path.map(String).join('.');
      if (
        path.startsWith('photos.') &&
        path.endsWith('.credit.source') &&
        issue.code !== 'custom'
      ) {
        continue;
      }
      problems.push(problemOf(path || 'title', issue.message));
    }
  }
  if (problems.length > 0) return { ok: false, problems: orderedProblems(problems) };
  // The schema checked every field; the action parses the same input again.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const checked = content as SaveDishInput['content'] & { photos: PhotoInput[] };
  return {
    ok: true,
    input: {
      ...(dishId ? { dishId, expectedVersion: version ?? 1 } : {}),
      idempotencyKey,
      mode,
      content: checked,
    },
  };
}

/** The header's ref and the page's state for a saved dish. */
export const isLive = (view: Pick<DishEditorView, 'state'>) => view.state !== 'draft';
