import type { Metadata } from 'next';
import { SitePage, sitePageMetadata } from '@/components/legal/site-page';

export function generateMetadata(): Promise<Metadata> {
  return sitePageMetadata('terms');
}

/** The Terms and Conditions, as staff last published it (F15 design 8). */
export default function TermsPage() {
  return <SitePage slug="terms" />;
}
