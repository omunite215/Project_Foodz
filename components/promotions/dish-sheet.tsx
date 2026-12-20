'use client';

import { Search } from 'lucide-react';
import { useId, useState } from 'react';
import { DishPlate } from '@/components/dish/dish-plate';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { CUISINE_LABELS, formatPrice } from '@/lib/format';

/*
 * "Add dishes" (F12 design 2.6): the menu grouped by cuisine, searched as she types (the menu is
 * small, so locally). Chosen dishes are checked; at the limit the rest are disabled with the line
 * that says why. Focus starts on the title and returns to "Add dishes".
 */

export interface BuilderDish {
  id: string;
  slug: string;
  title: string;
  cuisine: keyof typeof CUISINE_LABELS;
  priceCents: number;
  image: string | null;
  isAvailable: boolean;
}

export function DishSheet({
  open,
  dishes,
  chosen,
  max,
  onClose,
}: {
  open: boolean;
  dishes: readonly BuilderDish[];
  chosen: readonly string[];
  max: number;
  /** null: cancelled; otherwise the full list of chosen ids. */
  onClose: (next: string[] | null) => void;
}) {
  const id = useId();
  const [picked, setPicked] = useState<string[]>([...chosen]);
  const [q, setQ] = useState('');
  const [lastOpen, setLastOpen] = useState(open);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) {
      setPicked([...chosen]);
      setQ('');
    }
  }
  const full = picked.length >= max;
  const added = picked.filter((dish) => !chosen.includes(dish)).length;
  const term = q.trim().toLowerCase();
  const shown = dishes.filter((dish) => !term || dish.title.toLowerCase().includes(term));
  const cuisines = [...new Set(shown.map((dish) => dish.cuisine))];

  return (
    <Sheet open={open} onOpenChange={(next) => (next ? undefined : onClose(null))}>
      <SheetContent
        className="inset-x-0 bottom-0 flex max-h-[90dvh] flex-col rounded-t-2xl bg-white p-0 md:inset-y-0 md:right-0 md:left-auto md:max-h-none md:w-[440px] md:rounded-none"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          document.getElementById(`${id}-title`)?.focus();
        }}
      >
        <div className="border-b border-neutral-6 p-5">
          <SheetTitle
            id={`${id}-title`}
            tabIndex={-1}
            className="font-heading text-title-2 text-neutral-1 focus:outline-none"
          >
            Add dishes
          </SheetTitle>
          <SheetDescription className="sr-only">
            Choose the dishes this campaign shows.
          </SheetDescription>
          <label htmlFor={`${id}-q`} className="mt-4 block text-body-5 font-medium text-neutral-2">
            Search dishes
          </label>
          <div className="relative mt-1.5">
            <Search
              className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-neutral-3"
              aria-hidden
            />
            <input
              id={`${id}-q`}
              type="search"
              autoComplete="off"
              value={q}
              onChange={(event) => setQ(event.target.value)}
              className="h-11 w-full rounded-xl border border-input bg-white pr-4 pl-10 text-body-4 text-neutral-2 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
            />
          </div>
          {full ? (
            <p className="mt-2 text-body-5 text-neutral-1">
              {picked.length} of {max} chosen. Remove one to choose another.
            </p>
          ) : null}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3">
          {cuisines.length === 0 ? (
            <p className="py-4 text-body-5 text-neutral-3">No dishes match.</p>
          ) : (
            cuisines.map((cuisine) => (
              <section key={cuisine} aria-labelledby={`${id}-${cuisine}`} className="py-2">
                <h3 id={`${id}-${cuisine}`} className="text-body-4 font-semibold text-neutral-1">
                  {CUISINE_LABELS[cuisine]}
                </h3>
                <ul className="mt-1">
                  {shown
                    .filter((dish) => dish.cuisine === cuisine)
                    .map((dish) => {
                      const checked = picked.includes(dish.id);
                      const disabled = !checked && full;
                      return (
                        <li key={dish.id}>
                          <label className="flex min-h-12 items-center gap-3 py-1 text-body-4 text-neutral-1 has-disabled:text-neutral-3">
                            <input
                              type="checkbox"
                              className="size-5 shrink-0 accent-brand-strong"
                              checked={checked}
                              disabled={disabled}
                              onChange={(event) =>
                                setPicked((current) =>
                                  event.target.checked
                                    ? [...current, dish.id]
                                    : current.filter((item) => item !== dish.id),
                                )
                              }
                            />
                            <DishPlate src={dish.image} sizes="40px" className="w-10 shrink-0" />
                            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                              {dish.title}
                            </span>
                            <span className="text-body-5 text-neutral-3 tabular-nums">
                              {formatPrice(dish.priceCents)}
                            </span>
                            {dish.isAvailable ? null : (
                              <span className="rounded-md bg-tag-6-bg px-2 py-0.5 text-caption font-medium text-neutral-1">
                                Sold out today
                              </span>
                            )}
                          </label>
                        </li>
                      );
                    })}
                </ul>
              </section>
            ))
          )}
        </div>
        <div className="flex flex-wrap gap-3 border-t border-neutral-6 p-5">
          <Button type="button" size="touch" onClick={() => onClose(picked)}>
            {added > 0 ? `Add ${added === 1 ? '1 dish' : `${added} dishes`}` : 'Done'}
          </Button>
          <Button type="button" variant="ghost" size="touch" onClick={() => onClose(null)}>
            Cancel
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
