'use client';

import type { ReactNode } from 'react';
import { PartnerFrame, PartnerTabBar, PlainHeader } from '@/components/partner/shell';

/*
 * The partner app's frame for its inbox and settings (F17 design 6): the plain header with a
 * way back, the page in the app's 448 px column, and the tab bar. The colours are the app's
 * theme, light or dark.
 */
export function PartnerNotificationsFrame({
  title,
  back,
  children,
}: {
  title: string;
  back: '/partner' | '/partner/notifications';
  children: ReactNode;
}) {
  return (
    <PartnerFrame
      header={<PlainHeader title={title} start={{ kind: 'back', href: back }} />}
      tabBar={<PartnerTabBar current="home" />}
      mainClassName="space-y-5"
    >
      {children}
    </PartnerFrame>
  );
}
