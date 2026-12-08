import { koreanMenu, SpecialOffersContent, ThaiMenu, VietnameseMenu } from '../../constants';
import { slugify } from '../../lib/dish-address';
import { DISH_PHOTOS, dishPhotoPath, type PhotoSite } from '../../lib/dish-photos';

export { slugify };

export type Cuisine = 'KOREAN' | 'THAI' | 'VIETNAMESE';

export interface SeedMenuItem {
  slug: string;
  title: string;
  description: string;
  priceCents: number;
  cuisine: Cuisine;
  images: string[];
  flavors: string[];
  prepMinutes: number;
  isSpecial: boolean;
  isAvailable: boolean;
  ratingAvg: number;
  ratingCount: number;
  /** F9 (U17): the same figures, as the baseline real ratings add to. */
  ratingBaseAvg: number;
  ratingBaseCount: number;
  soldCount: number;
}

const cents = (dollars: number) => Math.round(dollars * 100);

/**
 * Optional seasonings a customer can ask for, by cuisine. (The original list offered strawberry
 * jam and gochujang on every dish.)
 */
const FLAVORS: Record<Cuisine, string[]> = {
  KOREAN: ['Gochujang', 'Sesame oil', 'Garlic', 'Spring onion', 'Toasted sesame', 'Soy sauce'],
  THAI: ['Thai chili', 'Thai basil', 'Lime', 'Fish sauce', 'Crushed peanuts', 'Coriander'],
  VIETNAMESE: ['Fresh herbs', 'Lime', 'Sliced chili', 'Nước chấm', 'Hoisin', 'Fried shallots'],
};

/** A stable number per dish, so demo ratings and counts look varied but never change. */
function hash(value: string) {
  let h = 2166136261;
  for (const char of value) h = Math.imul(h ^ char.charCodeAt(0), 16777619);
  return h >>> 0;
}

function demoStats(slug: string, cuisine: Cuisine) {
  const h = hash(slug);
  const ratingAvg = Math.round((4.2 + (h % 8) / 10) * 10) / 10;
  const ratingCount = 40 + (h % 260);
  return {
    flavors: FLAVORS[cuisine].filter((_, index) => (h >> index) & 1).slice(0, 4),
    prepMinutes: 12 + (h % 4) * 4,
    ratingAvg,
    ratingCount,
    ratingBaseAvg: ratingAvg,
    ratingBaseCount: ratingCount,
    soldCount: 120 + (h % 1400),
  };
}

type DishContent = Pick<SeedMenuItem, 'title' | 'description' | 'priceCents'>;

/**
 * Corrections to the original menu constants, keyed by the name used there. Null leaves the
 * dish out: Ceviche, Croquetas and Nasi Lemak were listed as Vietnamese but are not, and are
 * replaced by the Vietnamese dishes below. The constants stay untouched; the storefront reads
 * the menu from the database.
 */
const CORRECTIONS: Record<string, Pick<SeedMenuItem, 'title' | 'description'> | null> = {
  'Bahn Khot': {
    title: 'Bánh Khọt',
    description:
      'Bite-sized crisp rice-flour pancakes from southern Vietnam, golden with turmeric and coconut milk and topped with shrimp. Wrap them in lettuce and herbs and dip them in nước chấm.',
  },
  'Zhanzie Noodle Soup': {
    title: 'Beef Noodle Soup',
    description:
      'Wheat noodles in a clear beef broth simmered for hours, topped with sliced braised beef, a soft-boiled egg and scallions.',
  },
  'Egg Stew': {
    title: 'Egg Stew',
    description:
      'Khai palo: boiled eggs and pork belly braised in a dark, gently sweet broth of palm sugar, soy sauce and five-spice, with garlic, coriander root and white pepper. Served with jasmine rice.',
  },
  Ceviche: null,
  Croquetas: null,
  'Nasi Lemak': null,
};

const vietnameseDishes: DishContent[] = [
  {
    title: 'Phở Bò',
    description:
      'Rice noodles in a clear beef broth simmered with star anise, cinnamon, charred onion and ginger, topped with sliced beef and beef balls. Served with bean sprouts, Thai basil, lime and chili.',
    priceCents: 1699,
  },
  {
    title: 'Chả Giò',
    description:
      'Crisp fried spring rolls filled with pork, shrimp, glass noodles, wood ear mushroom and carrot. Wrap them in lettuce and herbs and dip them in nước chấm.',
    priceCents: 999,
  },
  {
    title: 'Cơm Gà',
    description:
      'Chicken rice: turmeric rice cooked in chicken broth, topped with sliced grilled chicken and pickled carrot, with a ginger and chili dipping sauce.',
    priceCents: 1599,
  },
];

/** Dishes that appear in the design file but not in the original menu. */
const figmaDishes: DishContent[] = [
  {
    title: 'Bibimbap',
    description:
      'Warm rice topped with seasoned vegetables, marinated beef and a fried egg, served with gochujang to mix through at the table.',
    priceCents: 1699,
  },
  {
    title: 'Bulgogi',
    description:
      'Thin slices of beef marinated in soy, pear, garlic and sesame, seared over high heat and served with rice and lettuce wraps.',
    priceCents: 2299,
  },
  {
    title: 'Naengmyeon',
    description:
      'Chewy buckwheat noodles in an icy, tangy beef broth with cucumber, pear and a boiled egg. Best on a hot day.',
    priceCents: 1599,
  },
  {
    title: 'Samgyeopsal',
    description:
      'Thick-cut grilled pork belly with ssamjang, garlic and kimchi, ready to wrap in fresh lettuce leaves.',
    priceCents: 2499,
  },
  {
    title: 'Tteokbokki',
    description:
      'Soft rice cakes and fish cakes simmered in a sweet and spicy gochujang sauce, finished with scallions and sesame.',
    priceCents: 1299,
  },
];

/** Starts sold out, so the sold-out states can be seen and tested on a fresh install. */
const SOLD_OUT = new Set(['naengmyeon']);

const specials = new Map(SpecialOffersContent.map((offer) => [offer.title, offer]));

function dish(content: DishContent, cuisine: Cuisine, isSpecial = false): SeedMenuItem {
  const slug = slugify(content.title);
  const photo = dishPhotoPath(slug);
  return {
    ...content,
    slug,
    images: photo ? [photo] : [],
    cuisine,
    isSpecial,
    isAvailable: !SOLD_OUT.has(slug),
    ...demoStats(slug, cuisine),
  };
}

function fromConstants(
  items: { title: string; price: number; description: string }[],
  cuisine: Cuisine,
): SeedMenuItem[] {
  return items.flatMap((item) => {
    const correction = CORRECTIONS[item.title];
    if (correction === null) return [];
    const special = specials.get(item.title);
    return [
      dish(
        {
          title: correction?.title ?? item.title,
          description: correction?.description ?? item.description,
          priceCents: cents(special?.price ?? item.price),
        },
        cuisine,
        Boolean(special),
      ),
    ];
  });
}

const koreaBbq = SpecialOffersContent.find((offer) => offer.title === 'Korea BBQ');

export const menuItems: SeedMenuItem[] = [
  ...fromConstants(koreanMenu, 'KOREAN'),
  ...fromConstants(VietnameseMenu, 'VIETNAMESE'),
  ...vietnameseDishes.map((content) => dish(content, 'VIETNAMESE')),
  ...fromConstants(ThaiMenu, 'THAI'),
  ...(koreaBbq
    ? [
        dish(
          {
            title: 'Korean BBQ',
            description:
              'A grill platter of marinated short rib, pork belly and chicken with banchan, rice and dipping sauces.',
            priceCents: cents(koreaBbq.price),
          },
          'KOREAN',
          true,
        ),
      ]
    : []),
  ...figmaDishes.map((content) => dish(content, 'KOREAN')),
];

const SEED_CUISINES: readonly Cuisine[] = ['KOREAN', 'THAI', 'VIETNAMESE'];

/**
 * F12.5 (§1.8): the seed's dishes as they go in: on the menu from the seed's moment, placed by
 * name within each tab in steps of 1024, as the migration placed dishes that already existed.
 */
export function seedDishesOnMenu(now: Date) {
  const positions = new Map<string, number>();
  for (const cuisine of SEED_CUISINES) {
    menuItems
      .filter((item) => item.cuisine === cuisine)
      .toSorted((a, b) => a.title.localeCompare(b.title, 'en'))
      .forEach((item, index) => positions.set(item.slug, (index + 1) * 1024));
  }
  return menuItems.map((item) =>
    Object.assign({}, item, {
      publishedAt: now,
      onMenuSince: now,
      editedAt: now,
      position: positions.get(item.slug) ?? 0,
    }),
  );
}

const SOURCES = {
  Unsplash: 'UNSPLASH',
  Flickr: 'FLICKR',
  'Wikimedia Commons': 'WIKIMEDIA',
} as const satisfies Record<PhotoSite, string>;

const LICENSES: Record<string, 'UNSPLASH' | 'CC0_1_0' | 'CC_BY_2_0' | 'CC_BY_4_0'> = {
  'Unsplash License': 'UNSPLASH',
  'CC0 1.0': 'CC0_1_0',
  'CC BY 2.0': 'CC_BY_2_0',
  'CC BY 4.0': 'CC_BY_4_0',
};

/**
 * F12.5 (§1.8, Lead 1): each seeded photo's credit, as `menu_item_photos` stores it, from the
 * photo list the dish pages and /credits read.
 */
export function seedPhotoCredits() {
  return DISH_PHOTOS.map((photo) => {
    const license = LICENSES[photo.license.name];
    if (!license) throw new Error(`No stored license for ${photo.license.name} (${photo.src}).`);
    return {
      url: photo.src,
      source: SOURCES[photo.site.name],
      author: photo.author,
      authorUrl: photo.authorUrl,
      originalUrl: photo.photoUrl,
      title: photo.title,
      license,
    };
  });
}
