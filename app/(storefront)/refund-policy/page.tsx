import type { Metadata } from 'next';
import { SitePage, sitePageMetadata } from '@/components/legal/site-page';

export function generateMetadata(): Promise<Metadata> {
  return sitePageMetadata('refund-policy');
}

/** The Refund Policy, as staff last published it (F15 design 8). */
export default function RefundPolicyPage() {
  return <SitePage slug="refund-policy" />;
}
