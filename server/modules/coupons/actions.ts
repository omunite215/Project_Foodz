'use server';

import { userAction } from '@/server/action';
import { getStoreCredit } from './credits';
import {
  getCouponHistory,
  getCouponsPage,
  getCouponView,
  getPickableCoupons,
  previewCouponChange,
  previewCustomerWords,
  previewSwitchOff,
} from './directory';
import {
  couponHistoryInput,
  couponIdInput,
  couponsQueryInput,
  couponUsesInput,
  createCouponInput,
  deleteCouponInput,
  previewCouponChangeInput,
  previewCustomerWordsInput,
  previewSwitchOffInput,
  storeCreditListInput,
  switchCouponInput,
  undoCouponSwitchInput,
  updateCouponInput,
} from './schema';
import {
  createCoupon,
  deleteCoupon,
  suggestCouponCode,
  switchCoupon,
  undoCouponSwitch,
  updateCoupon,
} from './service';
import { getCouponFigures, getCouponUses } from './uses';

/*
 * Coupon Server Actions (contract §0.1). KITCHEN and CONTENT_EDITOR get 403 (CONTENT_EDITOR only
 * reaches the picker), staff without two-factor TWO_FACTOR_REQUIRED, the demo admin "Read-only in
 * the demo" on every write. The services and the database functions check again.
 */

const DEMO_READ_ONLY = 'Read-only in the demo';
const READ = { coupon: ['read'] } as const;
const USES = { coupon: ['read-uses'] } as const;
const UPDATE = { coupon: ['update'] } as const;

// ------------------------------------------------------------------ reads

export const couponsListAction = userAction
  .metadata({ name: 'coupons.list', rateLimit: 'coupon.read', permission: READ, write: false })
  .inputSchema(couponsQueryInput)
  .action(({ parsedInput, ctx }) => getCouponsPage(ctx.actor, parsedInput));

export const couponAction = userAction
  .metadata({ name: 'coupons.get', rateLimit: 'coupon.read', permission: READ, write: false })
  .inputSchema(couponIdInput)
  .action(({ parsedInput, ctx }) => getCouponView(ctx.actor, parsedInput.couponId));

export const couponHistoryAction = userAction
  .metadata({ name: 'coupons.history', rateLimit: 'coupon.read', permission: READ, write: false })
  .inputSchema(couponHistoryInput)
  .action(({ parsedInput, ctx }) => getCouponHistory(ctx.actor, parsedInput));

export const storeCreditListAction = userAction
  .metadata({
    name: 'coupons.store-credit',
    rateLimit: 'coupon.read',
    permission: READ,
    write: false,
  })
  .inputSchema(storeCreditListInput)
  .action(({ parsedInput, ctx }) => getStoreCredit(ctx.actor, parsedInput));

export const couponUsesAction = userAction
  .metadata({ name: 'coupons.uses', rateLimit: 'coupon.uses', permission: USES, write: false })
  .inputSchema(couponUsesInput)
  .action(({ parsedInput, ctx }) => getCouponUses(ctx.actor, parsedInput));

export const couponFiguresAction = userAction
  .metadata({ name: 'coupons.figures', rateLimit: 'coupon.uses', permission: USES, write: false })
  .inputSchema(couponIdInput)
  .action(({ parsedInput, ctx }) => getCouponFigures(ctx.actor, parsedInput));

export const pickableCouponsAction = userAction
  .metadata({
    name: 'coupons.pickable',
    rateLimit: 'campaign.read',
    permission: { coupon: ['pick'] },
    write: false,
  })
  .action(({ ctx }) => getPickableCoupons(ctx.actor));

export const previewCustomerWordsAction = userAction
  .metadata({
    name: 'coupons.preview-words',
    rateLimit: 'coupon.preview',
    permission: READ,
    write: false,
  })
  .inputSchema(previewCustomerWordsInput)
  .action(({ parsedInput, ctx }) => previewCustomerWords(ctx.actor, parsedInput));

export const previewCouponChangeAction = userAction
  .metadata({
    name: 'coupons.preview-change',
    rateLimit: 'coupon.read',
    permission: UPDATE,
    write: false,
  })
  .inputSchema(previewCouponChangeInput)
  .action(({ parsedInput, ctx }) => previewCouponChange(ctx.actor, parsedInput));

export const previewSwitchOffAction = userAction
  .metadata({
    name: 'coupons.preview-switch-off',
    rateLimit: 'coupon.read',
    permission: UPDATE,
    write: false,
  })
  .inputSchema(previewSwitchOffInput)
  .action(({ parsedInput, ctx }) => previewSwitchOff(ctx.actor, parsedInput));

export const suggestCouponCodeAction = userAction
  .metadata({
    name: 'coupons.suggest',
    rateLimit: 'coupon.suggest',
    permission: { coupon: ['create'] },
    write: false,
  })
  .action(({ ctx }) => suggestCouponCode(ctx.actor));

// ------------------------------------------------------------------ writes

export const createCouponAction = userAction
  .metadata({
    name: 'coupons.create',
    rateLimit: 'coupon.create',
    permission: { coupon: ['create'] },
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(createCouponInput)
  .action(({ parsedInput, ctx }) => createCoupon(ctx.actor, parsedInput));

export const updateCouponAction = userAction
  .metadata({
    name: 'coupons.update',
    rateLimit: 'coupon.update',
    permission: UPDATE,
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(updateCouponInput)
  .action(({ parsedInput, ctx }) => updateCoupon(ctx.actor, parsedInput));

export const switchCouponAction = userAction
  .metadata({
    name: 'coupons.switch',
    rateLimit: 'coupon.switch',
    permission: UPDATE,
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(switchCouponInput)
  .action(({ parsedInput, ctx }) => switchCoupon(ctx.actor, parsedInput));

export const undoCouponSwitchAction = userAction
  .metadata({
    name: 'coupons.undo-switch',
    rateLimit: 'coupon.switch',
    permission: UPDATE,
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(undoCouponSwitchInput)
  .action(({ parsedInput, ctx }) => undoCouponSwitch(ctx.actor, parsedInput));

export const deleteCouponAction = userAction
  .metadata({
    name: 'coupons.delete',
    rateLimit: 'coupon.update',
    permission: { coupon: ['delete'] },
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(deleteCouponInput)
  .action(({ parsedInput, ctx }) => deleteCoupon(ctx.actor, parsedInput));
