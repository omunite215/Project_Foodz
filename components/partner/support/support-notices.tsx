'use client';

import { CircleCheck, TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { announce } from '@/lib/announce';
import { channels } from '@/lib/realtime/channels';
import { useChannelEvent } from '@/lib/realtime/client';
import { PartnerNotice } from '../shell';

/*
 * F10's notices in the partner app's notice slot (design 2.9): a report Foodz support closed, and
 * a warning from a customer report. Shown on whichever screen is open, read once, kept until
 * dismissed; the words are the server's and never name the customer or a member of staff.
 */

interface SupportNotice {
  id: string;
  kind: 'closed' | 'warning';
  text: string;
}

export function SupportNoticeSlot({ userId }: { userId: string | null }) {
  const [items, setItems] = useState<SupportNotice[]>([]);
  useChannelEvent(userId ? channels.user(userId) : null, 'notification.created', (event) => {
    if (event.kind !== 'partner') return;
    if (event.type !== 'support.report-closed' && event.type !== 'support.warning') return;
    const notice: SupportNotice = {
      id: event.id,
      kind: event.type === 'support.warning' ? 'warning' : 'closed',
      text:
        event.type === 'support.warning'
          ? 'A notice from Foodz about your deliveries.'
          : event.body || event.title,
    };
    setItems((current) =>
      current.some((item) => item.id === notice.id) ? current : [...current, notice],
    );
    announce(notice.text);
  });
  if (items.length === 0) return null;
  return (
    <div className="space-y-3">
      {items.map((item) => (
        <PartnerNotice
          key={item.id}
          tone={item.kind === 'warning' ? 'warning' : 'success'}
          icon={item.kind === 'warning' ? TriangleAlert : CircleCheck}
          onDismiss={() => setItems((current) => current.filter((other) => other.id !== item.id))}
          action={
            <Button asChild variant="outline" size="kitchen" className="bg-card text-strong">
              <Link
                href={
                  item.kind === 'warning' ? '/partner/profile/notices' : '/partner/profile/reports'
                }
              >
                {item.kind === 'warning' ? 'See notice' : 'See your reports'}
              </Link>
            </Button>
          }
        >
          {item.text}
        </PartnerNotice>
      ))}
    </div>
  );
}
