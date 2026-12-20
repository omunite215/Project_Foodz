import type { Metadata } from 'next';
import { SitePage, sitePageMetadata } from '@/components/legal/site-page';

export function generateMetadata(): Promise<Metadata> {
  return sitePageMetadata('about');
}

/** About Foodz, as staff last published it (F15 design 8). */
export default function AboutPage() {
  return <SitePage slug="about" />;
}
