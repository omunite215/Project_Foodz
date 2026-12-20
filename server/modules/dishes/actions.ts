'use server';

import { userAction } from '@/server/action';
import {
  checkDishAddress,
  checkDishName,
  getDishEditor,
  getDishesPage,
  getDishFormContext,
  getDishHistory,
  getMenuOrder,
  getPhotoRestore,
} from './directory';
import { getDishImpact } from './impact';
import {
  changeDishPriceInput,
  checkDishAddressInput,
  checkDishNameInput,
  deleteDishInput,
  dishesQueryInput,
  dishFormContextInput,
  dishHistoryInput,
  dishIdInput,
  dishImpactInput,
  dishRef,
  hideDishInput,
  menuOrderInput,
  photoRestoreInput,
  putDishBackInput,
  saveDishInput,
  saveMenuOrderInput,
  setDishSoldOutInput,
  undoDishInput,
} from './schema';
import {
  changeDishPrice,
  deleteDish,
  duplicateDish,
  hideDish,
  putDishBack,
  putDishOnMenu,
  saveDish,
  saveMenuOrder,
  setDishSoldOut,
  undoDish,
} from './service';

/*
 * The menu admin's Server Actions (F12.5 §0.1, §11, §12). Each names its permission, so KITCHEN,
 * SUPPORT, customers and partners get 403, staff without two-factor TWO_FACTOR_REQUIRED, and the
 * demo admin "Read-only in the demo" on every write. The services check again, and the database
 * functions repeat it.
 */

const DEMO_READ_ONLY = 'Read-only in the demo';
const READ = { menu: ['read'] } as const;
const UPDATE = { menu: ['update'] } as const;

// ------------------------------------------------------------------ reads (§5)

export const dishesListAction = userAction
  .metadata({ name: 'menu.dishes', rateLimit: 'menu.read', permission: READ, write: false })
  .inputSchema(dishesQueryInput)
  .action(({ parsedInput, ctx }) => getDishesPage(ctx.actor, parsedInput));

export const dishFormContextAction = userAction
  .metadata({ name: 'menu.form-context', rateLimit: 'menu.read', permission: READ, write: false })
  .inputSchema(dishFormContextInput)
  .action(({ ctx }) => getDishFormContext(ctx.actor));

export const dishAction = userAction
  .metadata({ name: 'menu.dish', rateLimit: 'menu.read', permission: READ, write: false })
  .inputSchema(dishIdInput)
  .action(({ parsedInput, ctx }) => getDishEditor(ctx.actor, parsedInput.dishId));

export const dishHistoryAction = userAction
  .metadata({ name: 'menu.history', rateLimit: 'menu.read', permission: READ, write: false })
  .inputSchema(dishHistoryInput)
  .action(({ parsedInput, ctx }) => getDishHistory(ctx.actor, parsedInput));

export const dishPhotoRestoreAction = userAction
  .metadata({
    name: 'menu.photo-restore',
    rateLimit: 'menu.read',
    permission: READ,
    write: false,
  })
  .inputSchema(photoRestoreInput)
  .action(({ parsedInput, ctx }) => getPhotoRestore(ctx.actor, parsedInput));

export const menuOrderAction = userAction
  .metadata({ name: 'menu.order', rateLimit: 'menu.read', permission: READ, write: false })
  .inputSchema(menuOrderInput)
  .action(({ parsedInput, ctx }) => getMenuOrder(ctx.actor, parsedInput.cuisine));

export const dishImpactAction = userAction
  .metadata({ name: 'menu.impact', rateLimit: 'menu.impact', permission: READ, write: false })
  .inputSchema(dishImpactInput)
  .action(({ parsedInput, ctx }) => getDishImpact(ctx.actor, parsedInput));

export const checkDishNameAction = userAction
  .metadata({
    name: 'menu.check-name',
    rateLimit: 'menu.field-check',
    permission: READ,
    write: false,
  })
  .inputSchema(checkDishNameInput)
  .action(({ parsedInput, ctx }) => checkDishName(ctx.actor, parsedInput));

export const checkDishAddressAction = userAction
  .metadata({
    name: 'menu.check-address',
    rateLimit: 'menu.field-check',
    permission: READ,
    write: false,
  })
  .inputSchema(checkDishAddressInput)
  .action(({ parsedInput, ctx }) => checkDishAddress(ctx.actor, parsedInput));

// ------------------------------------------------------------------ writes (§4)

export const saveDishAction = userAction
  .metadata({
    name: 'menu.save',
    rateLimit: 'menu.save',
    permission: UPDATE,
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(saveDishInput)
  .action(({ parsedInput, ctx }) => saveDish(ctx.actor, parsedInput));

export const duplicateDishAction = userAction
  .metadata({
    name: 'menu.duplicate',
    rateLimit: 'menu.save',
    permission: { menu: ['create'] },
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(dishRef)
  .action(({ parsedInput, ctx }) => duplicateDish(ctx.actor, parsedInput));

/** CONTENT_EDITOR reaches the service, which answers PRICE_NOT_ALLOWED with its words (§2.4). */
export const changeDishPriceAction = userAction
  .metadata({
    name: 'menu.price',
    rateLimit: 'menu.price',
    permission: UPDATE,
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(changeDishPriceInput)
  .action(({ parsedInput, ctx }) => changeDishPrice(ctx.actor, parsedInput));

export const putDishOnMenuAction = userAction
  .metadata({
    name: 'menu.put-on',
    rateLimit: 'menu.state',
    permission: UPDATE,
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(dishRef)
  .action(({ parsedInput, ctx }) => putDishOnMenu(ctx.actor, parsedInput));

export const hideDishAction = userAction
  .metadata({
    name: 'menu.hide',
    rateLimit: 'menu.state',
    permission: UPDATE,
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(hideDishInput)
  .action(({ parsedInput, ctx }) => hideDish(ctx.actor, parsedInput));

export const putDishBackAction = userAction
  .metadata({
    name: 'menu.put-back',
    rateLimit: 'menu.state',
    permission: UPDATE,
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(putDishBackInput)
  .action(({ parsedInput, ctx }) => putDishBack(ctx.actor, parsedInput));

export const deleteDishAction = userAction
  .metadata({
    name: 'menu.delete',
    rateLimit: 'menu.delete',
    permission: { menu: ['delete'] },
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(deleteDishInput)
  .action(({ parsedInput, ctx }) => deleteDish(ctx.actor, parsedInput));

export const saveMenuOrderAction = userAction
  .metadata({
    name: 'menu.save-order',
    rateLimit: 'menu.order',
    permission: UPDATE,
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(saveMenuOrderInput)
  .action(({ parsedInput, ctx }) => saveMenuOrder(ctx.actor, parsedInput));

/** The board's own limit and key (§4.8): sold out from here and the sheet share one bucket. */
export const setDishSoldOutAction = userAction
  .metadata({
    name: 'menu.sold-out',
    rateLimit: 'menu.availability',
    permission: { menu: ['read', 'update-availability'] },
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(setDishSoldOutInput)
  .action(({ parsedInput, ctx }) => setDishSoldOut(ctx.actor, parsedInput));

export const undoDishAction = userAction
  .metadata({
    name: 'menu.undo',
    rateLimit: 'menu.undo',
    permission: UPDATE,
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(undoDishInput)
  .action(({ parsedInput, ctx }) => undoDish(ctx.actor, parsedInput));
