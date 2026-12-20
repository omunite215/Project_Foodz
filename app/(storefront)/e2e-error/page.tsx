import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { errorRouteOn } from '@/server/e2e-error-route';

export const metadata: Metadata = { robots: { index: false, follow: false } };

/**
 * Test-only (S H6): with E2E_ERROR_ROUTE=1 this page throws while it renders, so the end-to-end
 * run sees the storefront's 500 page. Without it, and always on production, it does not exist.
 */
export default function FailingPage(): never {
  if (!errorRouteOn()) notFound();
  throw new Error('This page fails on purpose (E2E_ERROR_ROUTE).');
}
