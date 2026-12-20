'use client';

import { CircleCheck, RefreshCw } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { type ReactNode, useId, useState } from 'react';
import { WEEKDAYS, type Weekday } from '@/server/modules/menu/schema';
import { previewStoreChangeAction } from '@/server/modules/store-settings/actions';
import type {
  SectionChange,
  StoreChangePreview,
  StoreSettingsPage,
  StoreValues,
} from '@/server/modules/store-settings/schema';
import { Banner, BannerAction } from '@/components/admin/banners';
import { AdminPage } from '@/components/admin/admin-page';
import { CheckboxRow } from '@/components/forms/choice-chips';
import { FormAlert } from '@/components/forms/form-alert';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { callAction } from '@/lib/action-result';
import { WEEKDAY_NAMES } from '@/lib/format';
import { OrdersNowCard } from './orders-now-card';
import { ReviewDialog } from './review-dialog';

/*
 * Store settings (F18 design 5): the kitchen, delivery, tax and weekly hours, each saved on its
 * own through a review. The demo admin reads every value and changes nothing. A save that meets
 * a newer version stops with the conflict banner; nothing is overwritten.
 */

type Section = SectionChange['section'];

const QUARTER_HOURS = Array.from({ length: 96 }, (_, index) => {
  const hour = Math.floor(index / 4);
  const minute = (index % 4) * 15;
  const value = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  const label = `${h12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'am' : 'pm'}`;
  return { value, label };
});

const dollars = (cents: number) => (cents / 100).toFixed(2);
const toCents = (text: string) => Math.round(Number(text) * 100);

/** Each section's draft, as text the inputs hold. */
interface Drafts {
  kitchen: { storeName: string; addressText: string; lat: string; lng: string };
  delivery: { radius: string; base: string; perKm: string };
  tax: { percent: string };
  hours: Record<Weekday, { closed: boolean; open: string; close: string }>;
}

function draftsOf(values: StoreValues): Drafts {
  const byDay = new Map(values.hours.weeklyHours.map((day) => [day.weekday, day.hours]));
  const dayDraft = (weekday: Weekday) => {
    const hours = byDay.get(weekday);
    return hours
      ? { closed: false, open: hours.open, close: hours.close }
      : { closed: true, open: '11:00', close: '22:00' };
  };
  const hours: Drafts['hours'] = {
    mon: dayDraft('mon'),
    tue: dayDraft('tue'),
    wed: dayDraft('wed'),
    thu: dayDraft('thu'),
    fri: dayDraft('fri'),
    sat: dayDraft('sat'),
    sun: dayDraft('sun'),
  };
  return {
    kitchen: {
      storeName: values.kitchen.storeName,
      addressText: values.kitchen.addressText,
      lat: String(values.kitchen.point.lat),
      lng: String(values.kitchen.point.lng),
    },
    delivery: {
      radius: String(values.delivery.deliveryRadiusKm),
      base: dollars(values.delivery.baseDeliveryFeeCents),
      perKm: dollars(values.delivery.perKmFeeCents),
    },
    tax: { percent: (values.tax.taxRateBps / 100).toString() },
    hours,
  };
}

function changeOf(section: Section, drafts: Drafts): SectionChange {
  switch (section) {
    case 'kitchen':
      return {
        section,
        values: {
          storeName: drafts.kitchen.storeName.trim(),
          addressText: drafts.kitchen.addressText.trim(),
          point: { lat: Number(drafts.kitchen.lat), lng: Number(drafts.kitchen.lng) },
        },
      };
    case 'delivery':
      return {
        section,
        values: {
          deliveryRadiusKm: Number(drafts.delivery.radius),
          baseDeliveryFeeCents: toCents(drafts.delivery.base),
          perKmFeeCents: toCents(drafts.delivery.perKm),
        },
      };
    case 'tax':
      return { section, values: { taxRateBps: Math.round(Number(drafts.tax.percent) * 100) } };
    default:
      return {
        section: 'hours',
        values: {
          weeklyHours: WEEKDAYS.map((weekday) => {
            const day = drafts.hours[weekday];
            return {
              weekday,
              hours: day.closed ? null : { open: day.open, close: day.close },
            };
          }),
        },
      };
  }
}

function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div>
      <label htmlFor={id} className="block text-body-5 font-medium text-neutral-2">
        {label}
      </label>
      <div className="mt-1.5">{children}</div>
      {hint ? (
        <p id={`${id}-hint`} className="mt-1 text-caption text-neutral-3">
          {hint}
        </p>
      ) : null}
      <FieldError id={error ? `${id}-error` : undefined}>{error}</FieldError>
    </div>
  );
}

const describedBy = (id: string, hint: boolean, error: string | undefined) =>
  [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined;

function SectionCard({
  id,
  title,
  description,
  readOnly,
  pending,
  error,
  onReview,
  children,
}: {
  id: string;
  title: string;
  description: string;
  readOnly: boolean;
  pending: boolean;
  error: string | null;
  onReview: () => void;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={`${id}-title`}
      className="rounded-2xl border border-neutral-6 bg-white p-5"
    >
      <h2 id={`${id}-title`} className="font-heading text-title-3 text-neutral-1">
        {title}
      </h2>
      <p className="mt-1 text-body-5 text-neutral-3">{description}</p>
      <form
        className="mt-4"
        onSubmit={(event) => {
          event.preventDefault();
          onReview();
        }}
      >
        <fieldset disabled={readOnly} className="space-y-4">
          <legend className="sr-only">{title}</legend>
          {children}
        </fieldset>
        {error ? (
          <FormAlert variant="error" className="mt-4">
            {error}
          </FormAlert>
        ) : null}
        {readOnly ? null : (
          <div className="mt-5 flex justify-end">
            <Button
              type="submit"
              variant="outline"
              size="touch"
              className="bg-white"
              disabled={pending}
            >
              {pending ? 'Checking…' : 'Review changes'}
            </Button>
          </div>
        )}
      </form>
    </section>
  );
}

export function SettingsScreen({ initial }: { initial: StoreSettingsPage }) {
  const router = useRouter();
  const id = useId();
  const [drafts, setDrafts] = useState(() => draftsOf(initial.values));
  const [seenVersion, setSeenVersion] = useState(initial.version);
  const [reviewing, setReviewing] = useState<{
    change: SectionChange;
    preview: StoreChangePreview;
  } | null>(null);
  const [pending, setPending] = useState<Section | null>(null);
  const [errors, setErrors] = useState<Partial<Record<Section, string>>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<string | null>(null);
  const [stale, setStale] = useState(false);

  // A new saved version (after a save, or "Load the latest"): take its values once. Other
  // re-reads (a pause, a session check) keep what the person is typing.
  if (initial.version !== seenVersion) {
    setSeenVersion(initial.version);
    setDrafts(draftsOf(initial.values));
  }

  const readOnly = initial.readOnly;
  const set = <S extends keyof Drafts>(section: S, patch: Partial<Drafts[S]>) =>
    setDrafts((current) => ({ ...current, [section]: { ...current[section], ...patch } }));

  const review = async (section: Section) => {
    const change = changeOf(section, drafts);
    setPending(section);
    setErrors((current) => ({ ...current, [section]: undefined }));
    setFieldErrors({});
    setSaved(null);
    const outcome = await callAction(() =>
      previewStoreChangeAction({ change, baseVersion: initial.version }),
    );
    setPending(null);
    if (outcome.ok) {
      setReviewing({ change, preview: outcome.data });
      return;
    }
    if (outcome.error.code === 'STALE_VERSION') {
      setStale(true);
      return;
    }
    const flat: Record<string, string> = {};
    for (const [key, messages] of Object.entries(outcome.error.fieldErrors ?? {})) {
      const last = key.split('.').pop() ?? key;
      if (messages[0]) flat[last] = messages[0];
    }
    setFieldErrors(flat);
    setErrors((current) => ({
      ...current,
      [section]:
        Object.keys(flat).length > 0 ? 'Check the highlighted fields.' : outcome.error.message,
    }));
  };

  const fe = (key: string) => fieldErrors[key];

  return (
    <AdminPage
      title="Store settings"
      banners={
        stale ? (
          <Banner
            variant="warning"
            icon={RefreshCw}
            action={
              <BannerAction
                onClick={() => {
                  setStale(false);
                  setReviewing(null);
                  router.refresh();
                }}
              >
                Load the latest
              </BannerAction>
            }
          >
            Someone saved the store settings after you opened this page. Load the latest, then make
            your change again.
          </Banner>
        ) : saved ? (
          <Banner variant="success" icon={CircleCheck} onDismiss={() => setSaved(null)}>
            {saved}
          </Banner>
        ) : null
      }
    >
      <div className="mx-auto w-full max-w-4xl space-y-5 px-4 pt-4 pb-10 lg:px-6">
        <OrdersNowCard
          ordersNow={initial.ordersNow}
          canPause={initial.canPause}
          pauseOptions={initial.pauseOptions}
          untilClosingWords={initial.untilClosingWords}
          onChanged={() => router.refresh()}
        />

        {readOnly ? (
          <FormAlert variant="info">
            You can see every setting. Changes are read-only in the demo.
          </FormAlert>
        ) : null}

        <SectionCard
          id={`${id}-kitchen`}
          title="Kitchen"
          description="The name and address on receipts, emails and the contact page; the point we measure deliveries from."
          readOnly={readOnly}
          pending={pending === 'kitchen'}
          error={errors.kitchen ?? null}
          onReview={() => void review('kitchen')}
        >
          <Field id={`${id}-name`} label="Kitchen name" error={fe('storeName')}>
            <Input
              id={`${id}-name`}
              value={drafts.kitchen.storeName}
              maxLength={60}
              aria-invalid={fe('storeName') ? true : undefined}
              aria-describedby={describedBy(`${id}-name`, false, fe('storeName'))}
              onChange={(event) => set('kitchen', { storeName: event.target.value })}
              className="h-11 rounded-xl"
            />
          </Field>
          <Field id={`${id}-address`} label="Address" error={fe('addressText')}>
            <Input
              id={`${id}-address`}
              value={drafts.kitchen.addressText}
              maxLength={200}
              aria-invalid={fe('addressText') ? true : undefined}
              aria-describedby={describedBy(`${id}-address`, false, fe('addressText'))}
              onChange={(event) => set('kitchen', { addressText: event.target.value })}
              className="h-11 rounded-xl"
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              id={`${id}-lat`}
              label="Latitude"
              hint="The kitchen's point on the map."
              error={fe('lat')}
            >
              <Input
                id={`${id}-lat`}
                inputMode="decimal"
                value={drafts.kitchen.lat}
                aria-invalid={fe('lat') ? true : undefined}
                aria-describedby={describedBy(`${id}-lat`, true, fe('lat'))}
                onChange={(event) => set('kitchen', { lat: event.target.value })}
                className="h-11 rounded-xl tabular-nums"
              />
            </Field>
            <Field
              id={`${id}-lng`}
              label="Longitude"
              hint="A move of more than 1 km asks for a check."
              error={fe('lng')}
            >
              <Input
                id={`${id}-lng`}
                inputMode="decimal"
                value={drafts.kitchen.lng}
                aria-invalid={fe('lng') ? true : undefined}
                aria-describedby={describedBy(`${id}-lng`, true, fe('lng'))}
                onChange={(event) => set('kitchen', { lng: event.target.value })}
                className="h-11 rounded-xl tabular-nums"
              />
            </Field>
          </div>
        </SectionCard>

        <SectionCard
          id={`${id}-delivery`}
          title="Delivery"
          description="How far we deliver and what delivery costs. New quotes use the new values at once."
          readOnly={readOnly}
          pending={pending === 'delivery'}
          error={errors.delivery ?? null}
          onReview={() => void review('delivery')}
        >
          <div className="grid gap-4 sm:grid-cols-3">
            <Field
              id={`${id}-radius`}
              label="Delivery area (km)"
              hint="1 to 25 km, in steps of 0.5."
              error={fe('deliveryRadiusKm')}
            >
              <Input
                id={`${id}-radius`}
                type="number"
                min={1}
                max={25}
                step={0.5}
                value={drafts.delivery.radius}
                aria-invalid={fe('deliveryRadiusKm') ? true : undefined}
                aria-describedby={describedBy(`${id}-radius`, true, fe('deliveryRadiusKm'))}
                onChange={(event) => set('delivery', { radius: event.target.value })}
                className="h-11 rounded-xl tabular-nums"
              />
            </Field>
            <Field
              id={`${id}-base`}
              label="Base fee ($)"
              hint="$0.00 to $15.00."
              error={fe('baseDeliveryFeeCents')}
            >
              <Input
                id={`${id}-base`}
                type="number"
                min={0}
                max={15}
                step={0.01}
                value={drafts.delivery.base}
                aria-invalid={fe('baseDeliveryFeeCents') ? true : undefined}
                aria-describedby={describedBy(`${id}-base`, true, fe('baseDeliveryFeeCents'))}
                onChange={(event) => set('delivery', { base: event.target.value })}
                className="h-11 rounded-xl tabular-nums"
              />
            </Field>
            <Field
              id={`${id}-perkm`}
              label="Fee per km ($)"
              hint="$0.00 to $3.00."
              error={fe('perKmFeeCents')}
            >
              <Input
                id={`${id}-perkm`}
                type="number"
                min={0}
                max={3}
                step={0.01}
                value={drafts.delivery.perKm}
                aria-invalid={fe('perKmFeeCents') ? true : undefined}
                aria-describedby={describedBy(`${id}-perkm`, true, fe('perKmFeeCents'))}
                onChange={(event) => set('delivery', { perKm: event.target.value })}
                className="h-11 rounded-xl tabular-nums"
              />
            </Field>
          </div>
        </SectionCard>

        <SectionCard
          id={`${id}-tax`}
          title="Tax"
          description="The sales tax added at checkout. Orders already placed keep the rate they were placed with."
          readOnly={readOnly}
          pending={pending === 'tax'}
          error={errors.tax ?? null}
          onReview={() => void review('tax')}
        >
          <div className="sm:max-w-xs">
            <Field
              id={`${id}-taxrate`}
              label="Tax rate (%)"
              hint="0% to 15%."
              error={fe('taxRateBps')}
            >
              <Input
                id={`${id}-taxrate`}
                type="number"
                min={0}
                max={15}
                step={0.01}
                value={drafts.tax.percent}
                aria-invalid={fe('taxRateBps') ? true : undefined}
                aria-describedby={describedBy(`${id}-taxrate`, true, fe('taxRateBps'))}
                onChange={(event) => set('tax', { percent: event.target.value })}
                className="h-11 rounded-xl tabular-nums"
              />
            </Field>
          </div>
        </SectionCard>

        <SectionCard
          id={`${id}-hours`}
          title="Opening hours"
          description={`Every day in store time (${initial.timeZone.replace('_', ' ')}). A close earlier than the open runs past midnight.`}
          readOnly={readOnly}
          pending={pending === 'hours'}
          error={errors.hours ?? null}
          onReview={() => void review('hours')}
        >
          <ul className="divide-y divide-neutral-6">
            {WEEKDAYS.map((weekday) => {
              const day = drafts.hours[weekday];
              const name = WEEKDAY_NAMES[weekday];
              const setDay = (patch: Partial<typeof day>) =>
                setDrafts((current) => ({
                  ...current,
                  hours: { ...current.hours, [weekday]: { ...current.hours[weekday], ...patch } },
                }));
              return (
                <li key={weekday}>
                  <fieldset
                    aria-labelledby={`${id}-${weekday}-name`}
                    className="m-0 grid min-w-0 gap-3 border-0 p-0 py-3 sm:grid-cols-[8rem_7rem_1fr] sm:items-center"
                  >
                    <span
                      id={`${id}-${weekday}-name`}
                      className="text-body-4 font-medium text-neutral-1"
                    >
                      {name}
                    </span>
                    <CheckboxRow
                      id={`${id}-${weekday}-closed`}
                      label="Closed"
                      checked={day.closed}
                      disabled={readOnly}
                      onChange={(closed) => setDay({ closed })}
                    />
                    {day.closed ? (
                      <span className="text-body-5 text-neutral-3">Closed all day</span>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <label className="sr-only" htmlFor={`${id}-${weekday}-open`}>
                          {name} opens
                        </label>
                        <select
                          id={`${id}-${weekday}-open`}
                          value={day.open}
                          onChange={(event) => setDay({ open: event.target.value })}
                          className="h-11 rounded-xl border border-input bg-white px-3 text-body-4 text-neutral-2 tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid disabled:bg-neutral-7"
                        >
                          {QUARTER_HOURS.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                        <span aria-hidden className="text-body-5 text-neutral-3">
                          to
                        </span>
                        <label className="sr-only" htmlFor={`${id}-${weekday}-close`}>
                          {name} closes
                        </label>
                        <select
                          id={`${id}-${weekday}-close`}
                          value={day.close}
                          onChange={(event) => setDay({ close: event.target.value })}
                          className="h-11 rounded-xl border border-input bg-white px-3 text-body-4 text-neutral-2 tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid disabled:bg-neutral-7"
                        >
                          {QUARTER_HOURS.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </fieldset>
                </li>
              );
            })}
          </ul>
        </SectionCard>

        <p className="text-body-5 text-neutral-3">
          Version {initial.version}. Every save is in the audit log.
        </p>
      </div>

      {reviewing ? (
        <ReviewDialog
          change={reviewing.change}
          preview={reviewing.preview}
          baseVersion={initial.version}
          onClose={() => setReviewing(null)}
          onStale={() => {
            setReviewing(null);
            setStale(true);
          }}
          onSaved={(answer) => {
            setReviewing(null);
            setSaved(answer.words);
            router.refresh();
          }}
        />
      ) : null}
    </AdminPage>
  );
}
