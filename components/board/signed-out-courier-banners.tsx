'use client';

import { PhoneCall } from 'lucide-react';
import type { BoardCard } from '@/server/modules/board/schema';
import { Banner, BannerAction } from '@/components/admin/banners';
import { signedOutBannerText } from '@/lib/board/ban-text';

/*
 * F11 4.1.1 (A91.5): a courier signed out mid-delivery can't enter the code. One banner per such
 * order in F8 3.9's stack, read once when it appears, with "Open order"; it leaves when the order
 * is delivered or cancelled. Support and admin only (the kitchen's cards never carry the flag).
 */

type Flagged = Extract<BoardCard, { view: 'full' }> & {
  banFlag: { kind: 'courier-signed-out'; courierName: string; phone: string | null };
};

export const signedOutCards = (cards: readonly BoardCard[]): Flagged[] =>
  cards.filter(
    (card): card is Flagged => card.view === 'full' && card.banFlag?.kind === 'courier-signed-out',
  );

export function SignedOutCourierBanners({
  cards,
  onOpen,
}: {
  cards: readonly BoardCard[];
  onOpen: (orderId: string) => void;
}) {
  return (
    <>
      {signedOutCards(cards).map((card) => (
        <Banner
          key={`signed-out-${card.id}`}
          variant="error"
          icon={PhoneCall}
          data-banner="courier-signed-out"
          action={<BannerAction onClick={() => onOpen(card.id)}>Open order</BannerAction>}
        >
          {signedOutBannerText(card.number, card.banFlag.courierName, card.banFlag.phone)}
        </Banner>
      ))}
    </>
  );
}
