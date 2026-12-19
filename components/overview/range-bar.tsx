'use client';

import { CalendarRange, ChevronDown } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { FieldError } from '@/components/ui/field';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import type { OverviewQuery } from '@/lib/analytics/address';
import {
  comparisonOf,
  PRESETS,
  type PresetOrCustom,
  presetOf,
  presetRange,
} from '@/lib/analytics/compare';
import { daysIn, type IsoDate, isIsoDate, MAX_RANGE_DAYS } from '@/lib/analytics/sections';
import {
  comparisonLine,
  longRange,
  PRESET_WORDS,
  shortRange,
  spokenRange,
} from '@/lib/analytics/text';
import { useMediaQuery } from '@/lib/use-media-query';
import { cn } from '@/lib/utils';

/*
 * The range bar (F16 design 5): one Dates button naming the range, opening a dialog from `md`
 * and a bottom sheet below, with the presets, custom dates and the comparison. The comparison
 * line sits under it. The range lives in the address, so a link opens the same figures.
 */

const RADIO_ROW =
  'flex min-h-12 cursor-pointer items-center gap-3 rounded-lg px-3 text-body-4 text-neutral-1 has-[:checked]:bg-brand-soft has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring has-[:focus-visible]:outline-solid';

const FIELD =
  'h-12 w-full rounded-lg border border-input bg-white px-3 text-body-4 text-neutral-1 outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive';

export function rangeButtonWords(query: OverviewQuery, today: IsoDate, long: boolean): string {
  const preset = presetOf(query, today);
  const dates = long ? longRange(query.from, query.to) : shortRange(query.from, query.to);
  return preset === 'custom' ? dates : `${PRESET_WORDS[preset]} · ${dates}`;
}

export function RangeBar({
  query,
  today,
  onChange,
}: {
  query: OverviewQuery;
  today: IsoDate;
  onChange: (next: OverviewQuery) => void;
}) {
  const wide = useMediaQuery('(min-width: 768px)', true);
  const [open, setOpen] = useState(false);
  const comparison = query.compare === 'none' ? null : comparisonOf(query);
  const body = open ? (
    <RangeForm
      key={`${query.from}-${query.to}-${query.compare}`}
      query={query}
      today={today}
      onDone={(next) => {
        setOpen(false);
        if (next) onChange(next);
      }}
    />
  ) : null;
  return (
    <div className="space-y-2">
      <Button
        type="button"
        variant="outline"
        size="touch"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className="w-full justify-between border-input bg-white text-neutral-1 md:w-auto md:min-w-80"
      >
        <span className="inline-flex min-w-0 items-center gap-2">
          <CalendarRange className="size-4 shrink-0" aria-hidden />
          <span className="truncate tabular-nums">{rangeButtonWords(query, today, wide)}</span>
          <span className="sr-only">: change dates</span>
        </span>
        <ChevronDown className="size-4 shrink-0" aria-hidden />
      </Button>
      <p className="text-body-5 text-neutral-3">
        {comparisonLine(comparison ? { from: comparison.from, to: comparison.to } : null)}
      </p>
      {wide ? (
        <Dialog open={open} onOpenChange={setOpen}>
          {open ? (
            <DialogContent aria-describedby={undefined} className="bg-white p-6 sm:max-w-md">
              <DialogTitle className="font-heading text-title-2 text-neutral-1">Dates</DialogTitle>
              {body}
            </DialogContent>
          ) : null}
        </Dialog>
      ) : (
        <Sheet open={open} onOpenChange={setOpen}>
          {open ? (
            <SheetContent
              aria-describedby={undefined}
              className="inset-x-0 bottom-0 max-h-[90dvh] overflow-y-auto rounded-t-2xl bg-white px-4 pt-6 pb-[max(1rem,env(safe-area-inset-bottom))] motion-safe:data-[state=closed]:slide-out-to-bottom motion-safe:data-[state=open]:slide-in-from-bottom"
            >
              <SheetTitle className="font-heading text-title-1 text-neutral-1">Dates</SheetTitle>
              {body}
            </SheetContent>
          ) : null}
        </Sheet>
      )}
    </div>
  );
}

interface DateErrors {
  from?: string;
  to?: string;
}

function dateErrors(from: string, to: string, today: IsoDate): DateErrors {
  const errors: DateErrors = {};
  if (!isIsoDate(from)) errors.from = 'Enter a start date.';
  else if (from > today) errors.from = 'Choose today or earlier.';
  if (!isIsoDate(to)) errors.to = 'Enter an end date.';
  else if (to > today) errors.to = 'Choose today or earlier.';
  else if (isIsoDate(from) && to < from) errors.to = 'Choose an end on or after the start.';
  else if (isIsoDate(from) && daysIn(from, to) > MAX_RANGE_DAYS) {
    errors.to = `Choose ${MAX_RANGE_DAYS} days or fewer.`;
  }
  return errors;
}

function RangeForm({
  query,
  today,
  onDone,
}: {
  query: OverviewQuery;
  today: IsoDate;
  onDone: (next: OverviewQuery | null) => void;
}) {
  const id = useId();
  const [choice, setChoice] = useState<PresetOrCustom>(presetOf(query, today));
  const [from, setFrom] = useState<string>(query.from);
  const [to, setTo] = useState<string>(query.to);
  const [compare, setCompare] = useState(query.compare);
  const [errors, setErrors] = useState<DateErrors>({});
  const fromRef = useRef<HTMLInputElement>(null);
  const toRef = useRef<HTMLInputElement>(null);
  const options: PresetOrCustom[] = [...PRESETS, 'custom'];

  return (
    <form
      noValidate
      className="mt-2 space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (choice !== 'custom') {
          onDone({ ...presetRange(choice, today), compare });
          return;
        }
        const found = dateErrors(from, to, today);
        setErrors(found);
        if (found.from) fromRef.current?.focus();
        else if (found.to) toRef.current?.focus();
        else onDone({ from, to, compare });
      }}
    >
      <fieldset className="min-w-0">
        <legend className="mb-1 text-body-5 font-medium text-neutral-2">Range</legend>
        <div className="space-y-1">
          {options.map((preset) => (
            <label key={preset} className={RADIO_ROW}>
              <input
                type="radio"
                name={`${id}-range`}
                value={preset}
                checked={choice === preset}
                onChange={() => setChoice(preset)}
                className="size-5 shrink-0 accent-brand-strong outline-none"
              />
              <span className="min-w-0">
                {PRESET_WORDS[preset]}
                {preset === 'custom' ? null : (
                  <span className="block text-body-5 text-muted-foreground">
                    {spokenRange(presetRange(preset, today).from, presetRange(preset, today).to)}
                  </span>
                )}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {choice === 'custom' ? (
        <div className="grid grid-cols-1 gap-3 px-3 min-[22rem]:grid-cols-2">
          {(
            [
              ['from', 'From', from, setFrom, fromRef],
              ['to', 'To', to, setTo, toRef],
            ] as const
          ).map(([key, label, value, set, ref]) => {
            const error = errors[key];
            return (
              <div key={key} className="min-w-0">
                <label
                  htmlFor={`${id}-${key}`}
                  className="block text-body-5 font-medium text-neutral-2"
                >
                  {label}
                </label>
                <input
                  ref={ref}
                  id={`${id}-${key}`}
                  type="date"
                  value={value}
                  max={today}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? `${id}-${key}-error` : undefined}
                  onChange={(event) => set(event.target.value)}
                  className={cn(FIELD, 'mt-1.5')}
                />
                <FieldError id={error ? `${id}-${key}-error` : undefined}>{error}</FieldError>
              </div>
            );
          })}
        </div>
      ) : null}
      <fieldset className="min-w-0">
        <legend className="mb-1 text-body-5 font-medium text-neutral-2">Compare with</legend>
        <div className="space-y-1">
          {(
            [
              ['previous', 'The period before'],
              ['none', 'Nothing'],
            ] as const
          ).map(([value, label]) => (
            <label key={value} className={RADIO_ROW}>
              <input
                type="radio"
                name={`${id}-compare`}
                value={value}
                checked={compare === value}
                onChange={() => setCompare(value)}
                className="size-5 shrink-0 accent-brand-strong outline-none"
              />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" size="touch" onClick={() => onDone(null)}>
          Cancel
        </Button>
        <Button type="submit" size="touch">
          Show figures
        </Button>
      </div>
    </form>
  );
}
