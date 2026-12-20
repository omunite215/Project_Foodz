/** The site's sharing picture as it is read (F15 C §8.3). */
export interface SharingPicture {
  url: string;
  alt: string;
  width: number;
  height: number;
}

/**
 * The sharing picture as metadata images, or nothing when none is set. A page that sets its own
 * `openGraph` replaces the layout's whole, picture included, so pages pass this on (F19 D9).
 */
export const sharingImages = (picture: SharingPicture | null | undefined) =>
  picture
    ? [{ url: picture.url, alt: picture.alt, width: picture.width, height: picture.height }]
    : undefined;
