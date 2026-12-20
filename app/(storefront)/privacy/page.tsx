import type { Metadata } from 'next';
import { SitePage, sitePageMetadata } from '@/components/legal/site-page';

export function generateMetadata(): Promise<Metadata> {
  return sitePageMetadata('privacy');
}

/** The Privacy Policy, as staff last published it (F15 design 8). */
export default function PrivacyPage() {
  return <SitePage slug="privacy" />;
}
