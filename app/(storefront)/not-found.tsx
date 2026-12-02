import type { Metadata } from 'next';
import { PageNotFound } from '@/components/states/page-not-found';

export const metadata: Metadata = { title: 'Page not found' };

/** A storefront page that isn't there, inside the storefront's own frame (bar included). */
export default function StorefrontNotFound() {
  return <PageNotFound />;
}
