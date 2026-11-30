import { describe, expect, it } from 'vitest';
import type { CouponTermsForm } from '@/server/modules/coupons/schema';
import {
  centsOf,
  checkCoupon,
  type CouponFormValues,
  couponFieldOf,
  couponValuesFrom,
  dollars,
  EMPTY_COUPON,
  guessable,
  normalisedWords,
  onlyDescriptionChanged,
  termsOf,
} from './coupon-form';

const thai: CouponFormValues = {
  ...EMPTY_COUPON,
  code: 'THAI20',
  description: '20% off Thai dishes, up to $8',
  kind: 'percent',
  percent: '20',
  upTo: '8.00',
  cuisineMode: 'chosen',
  cuisines: ['THAI'],
  perUserLimit: '1',
  usageLimit: '200',
  startKind: 'at',
  startDate: '2026-12-04',
  startTime: '18:00',
  endKind: 'at',
  endDate: '2026-12-04',
  endTime: '21:00',
};

describe('coupon money and limits', () => {
  it('reads dollars as cents', () => {
    expect(centsOf('25')).toBe(2500);
    expect(centsOf('$7.5')).toBe(750);
    expect(centsOf('1,000.00')).toBe(100_000);
    expect(centsOf('abc')).toBeNaN();
    expect(dollars(2500)).toBe('25.00');
    expect(dollars(null)).toBe('');
  });
});

describe('the coupon terms', () => {
  it('checks THAI20 and sends its Boston dates', () => {
    const result = checkCoupon(thai);
    expect(result.ok).toBe(true);
    expect(result.ok ? result.terms : null).toMatchObject({
      code: { value: 'THAI20', generated: false },
      discount: { kind: 'percent', percent: 20, maxCents: 800 },
      cuisines: ['THAI'],
      perUserLimit: 1,
      usageLimit: 200,
      starts: { kind: 'at', date: '2026-12-04', time: '18:00' },
      ends: { kind: 'at', date: '2026-12-04', time: '21:00' },
    });
  });

  it('names each problem on its field', () => {
    const result = checkCoupon({
      ...thai,
      code: 'X',
      description: '',
      percent: '60',
      upTo: '',
      cuisines: [],
      usageLimit: '0',
    });
    expect(result.ok).toBe(false);
    const fields = result.ok ? {} : result.fields;
    expect(fields).toMatchObject({
      code: 'Codes are 4 to 32 letters, digits and hyphens, starting with a letter or digit.',
      description: 'Write what customers read.',
      cuisines: 'Choose at least one cuisine.',
      upTo: 'Set an "Up to" amount for 50% or more.',
      usageLimit: 'Enter 1 or more, or leave it empty.',
    });
    expect(result.ok ? [] : result.problems.map((item) => item.field)).toEqual([
      'code',
      'description',
      'upTo',
      'cuisines',
      'usageLimit',
      // 1 per customer is more than the 0 in total.
      'perUserLimit',
    ]);
  });

  it('sets first order only to one per customer', () => {
    const terms = termsOf({ ...thai, who: 'firstOrder', perUserLimit: '' });
    expect(terms).toMatchObject({ who: 'firstOrder', perUserLimit: 1 });
  });

  it('keeps a saved start and gives a duplicate an empty code', () => {
    const form: CouponTermsForm = {
      code: 'KBBQ5',
      description: '$5 off Korean dishes over $25',
      discount: { kind: 'amount', cents: 500 },
      cuisines: ['KOREAN'],
      minSubtotalCents: 2500,
      who: 'everyone',
      usageLimit: null,
      perUserLimit: 1,
      starts: { date: '2026-12-03', time: '17:30', fold: null, abbr: 'EST', at: '' },
      ends: { date: '2027-01-03', time: '17:30', fold: null, abbr: 'EST', at: '' },
    };
    const existing = couponValuesFrom(form, 'existing');
    expect(existing).toMatchObject({
      code: 'KBBQ5',
      amount: '5.00',
      minimum: '25.00',
      startKind: 'keep',
    });
    expect(termsOf(existing)).toMatchObject({ starts: { kind: 'keep' } });
    expect(couponValuesFrom(form, 'duplicate')).toMatchObject({ code: '', startKind: 'now' });
  });

  it('knows a description-only edit, a guessable code and a normalised one', () => {
    expect(onlyDescriptionChanged(thai, { ...thai, description: 'Thai, 20% off' })).toBe(true);
    expect(onlyDescriptionChanged(thai, { ...thai, percent: '25' })).toBe(false);
    expect(guessable({ ...thai, code: 'TH20', usageLimit: '', perUserLimit: '' })).toBe(true);
    expect(guessable(thai)).toBe(false);
    expect(normalisedWords('kbbq 5')).toBe('Saved as KBBQ5');
    expect(normalisedWords('KBBQ5')).toBeNull();
    expect(couponFieldOf('discount.maxCents')).toBe('upTo');
    expect(couponFieldOf('code.value')).toBe('code');
  });
});
