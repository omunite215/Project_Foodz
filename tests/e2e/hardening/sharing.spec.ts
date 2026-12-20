import { expect, test } from '@playwright/test';

/*
 * F19 D9: the home page, the blog and a tag page share one picture in link previews. The seed
 * sets a default (prisma/seeding/sharing-picture.ts) where storage is configured; a page that
 * sets its own sharing details must still pass the picture on.
 */

const PICTURE = /<meta property="og:image" content="([^"]+)"/;

test('the home page, the blog and a tag page share one picture', async ({ request }) => {
  const pictureOf = async (path: string) => {
    const response = await request.get(path);
    expect(response.status()).toBe(200);
    return PICTURE.exec(await response.text())?.[1] ?? null;
  };
  const home = await pictureOf('/');
  test.skip(home === null, 'No sharing picture: the seed ran without storage.');
  expect(await pictureOf('/blog')).toBe(home);
  expect(await pictureOf('/blog/tag/thai')).toBe(home);
  const picture = await request.get(home!);
  expect(picture.status()).toBe(200);
  expect(picture.headers()['content-type']).toBe('image/jpeg');
});
