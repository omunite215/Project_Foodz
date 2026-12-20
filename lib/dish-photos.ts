/**
 * Where each dish photo comes from, and the credit its licence or source asks for.
 *
 * Every photo is a cut-out (background removed, then squared) of the original listed here, saved
 * in `public/dishes/`. A dish whose image is not listed here shows no credit.
 */

const REFERRAL = 'utm_source=foodz&utm_medium=referral';

export type PhotoSite = 'Unsplash' | 'Flickr' | 'Wikimedia Commons';

export interface PhotoCredit {
  /** The photo's path on this site. */
  src: string;
  /** The dish it shows. */
  dish: string;
  /** The person who took or published the original. */
  author: string;
  /** The author's profile, when the source has one. */
  authorUrl: string | null;
  /** The original's title, where its licence asks for it to be credited. */
  title: string | null;
  /** The original photo's page. */
  photoUrl: string;
  site: { name: PhotoSite; url: string };
  license: { name: string; url: string };
}

const unsplash = (
  dish: string,
  slug: string,
  photoId: string,
  author: string,
  username: string,
): PhotoCredit => ({
  src: `/dishes/${slug}.webp`,
  dish,
  author,
  authorUrl: `https://unsplash.com/@${username}?${REFERRAL}`,
  title: null,
  photoUrl: `https://unsplash.com/photos/${photoId}?${REFERRAL}`,
  site: { name: 'Unsplash', url: `https://unsplash.com/?${REFERRAL}` },
  license: { name: 'Unsplash License', url: 'https://unsplash.com/license' },
});

const CC_BY_2 = { name: 'CC BY 2.0', url: 'https://creativecommons.org/licenses/by/2.0/' };
const CC0 = { name: 'CC0 1.0', url: 'https://creativecommons.org/publicdomain/zero/1.0/' };

const flickr = (
  dish: string,
  slug: string,
  title: string,
  author: string,
  userPath: string,
  photoId: string,
): PhotoCredit => ({
  src: `/dishes/${slug}.webp`,
  dish,
  author,
  authorUrl: `https://www.flickr.com/photos/${userPath}`,
  title,
  photoUrl: `https://www.flickr.com/photos/${userPath}/${photoId}`,
  site: { name: 'Flickr', url: 'https://www.flickr.com' },
  license: CC_BY_2,
});

const commons = (
  dish: string,
  slug: string,
  title: string,
  author: string,
  authorUrl: string | null,
  file: string,
): PhotoCredit => ({
  src: `/dishes/${slug}.webp`,
  dish,
  author,
  authorUrl,
  title,
  photoUrl: `https://commons.wikimedia.org/wiki/File:${file}`,
  site: { name: 'Wikimedia Commons', url: 'https://commons.wikimedia.org' },
  license: CC0,
});

/** In menu order: Korean, Vietnamese, Thai. */
export const DISH_PHOTOS: readonly PhotoCredit[] = [
  flickr(
    'Jajangmyeon',
    'jajangmyeon',
    'Jajangmyeon @ Songsan @ Paris',
    'Guilhem Vellut',
    '22539273@N00',
    '29937441982',
  ),
  commons('Gimbap', 'gimbap', 'Gimbap (pixabay)', 'changupn', null, 'Gimbap_(pixabay).jpg'),
  unsplash('Kimchi', 'kimchi', 'Wm7gvHDgEh0', 'Frames For Your Heart', 'framesforyourheart'),
  commons(
    'Kimchi Jjigae',
    'kimchi-jjigae',
    'Kimchi jjigae - San Francisco, CA',
    'Daderot',
    'https://commons.wikimedia.org/wiki/User:Daderot',
    'Kimchi_jjigae_-_San_Francisco,_CA.jpg',
  ),
  unsplash(
    'Yangnyeom Chicken',
    'yangnyeom-chicken',
    'hcOBrGaalp8',
    'Javier Esteban',
    'javiestebaan',
  ),
  unsplash('Beef Noodle Soup', 'beef-noodle-soup', 'gis4uf_-0z4', 'Paul Hanaoka', 'plhnk'),
  unsplash('Bibimbap', 'bibimbap', 'gPpbFaEkl00', 'Nikolay Smeh', 'nikolay_smeh'),
  unsplash('Bulgogi', 'bulgogi', 'TAo2VJlo6DI', 'Zhuojun Yu', 'heebase'),
  unsplash('Naengmyeon', 'naengmyeon', 'hk8XIspQq2Y', 'rawkkim', 'rawkkim'),
  unsplash('Samgyeopsal and Korean BBQ', 'samgyeopsal', 'Fk1N9XF4m40', 'Daniel', 'unsplashbydan'),
  unsplash('Tteokbokki', 'tteokbokki', 'w_2vlvTgk7E', 'Marcin Skalij', 'm_skalij'),
  flickr('Bánh Khọt', 'banh-khot', 'Pho Lan', 'kennejima', '17152247@N00', '15346231724'),
  unsplash('Hotpot', 'hotpot', 'muV_8wy4mzw', 'Cera', 'cerachiuu'),
  unsplash('Simple Noodles', 'simple-noodles', 'x7obWmL_fZg', 'Zoshua Colah', 'zoshuacolah'),
  unsplash('Phở Bò', 'pho-bo', 'LdMOXLJWfQ4', 'Sergei Mironov', 'svmironov'),
  unsplash('Chả Giò', 'cha-gio', 'snEe9nRTqyY', 'Budi Puspa Wijaya', 'budi_puspa_wijaya'),
  unsplash('Cơm Gà', 'com-ga', 'OYZ-oxbYXGo', 'Markus Winkler', 'markuswinkler'),
  unsplash(
    'Basil Pork and Fried Eggs',
    'basil-pork-and-fried-eggs',
    'jxydD_kM0-4',
    'Chris Tweten',
    'ctwtn',
  ),
  flickr(
    'Egg Stew',
    'egg-stew',
    'เรือนจรุง',
    'Wutthichai Charoenburi',
    '31667440@N04',
    '48966557331',
  ),
  unsplash('Fried Thai Rice', 'fried-thai-rice', '3RYLswyN6lY', 'Markus Winkler', 'markuswinkler'),
  unsplash('Green Curry', 'green-curry', 'LFbkWC3n2QQ', 'B R A Y D E N', 'brayhavior'),
  unsplash('Pad Thai', 'pad-thai', '1pOGkj1Ri1M', 'Ahmad Iftekhar', 'hidden_iye'),
  unsplash(
    'Panang Pork with Rice',
    'panang-pork-with-rice',
    '4ZyLEI4y3-0',
    'Zoshua Colah',
    'zoshuacolah',
  ),
];

const bySrc = new Map(DISH_PHOTOS.map((credit) => [credit.src, credit]));

/** The credit for a photo on this site, or undefined for one that is not listed. */
export function photoCredit(src: string | null | undefined): PhotoCredit | undefined {
  return src ? bySrc.get(src) : undefined;
}

/** The photo for a dish, by its slug, or null if it has none. Korean BBQ uses the samgyeopsal photo. */
export function dishPhotoPath(slug: string): string | null {
  const path = `/dishes/${slug === 'korean-bbq' ? 'samgyeopsal' : slug}.webp`;
  return bySrc.has(path) ? path : null;
}
