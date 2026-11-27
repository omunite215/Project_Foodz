'use server';

import { userAction } from '@/server/action';
import { deletionWarnings } from './account';
import {
  addHelpMessage,
  askToCancel,
  getOrderHelpView,
  listMyCredits,
  quoteHelp,
  reportCourier,
  requestHelp,
  sayLate,
  withdrawHelp,
} from './help';
import {
  askToCancelInput,
  deletionWarningsInput,
  helpMessageInput,
  helpQuoteInput,
  listCreditsInput,
  orderHelpInput,
  reportCourierInput,
  requestHelpInput,
  sayLateInput,
  withdrawHelpInput,
} from './schema';

/*
 * The customer's support actions (contract §4.5). They need a signed-in account; the service
 * refuses staff with NOT_A_CUSTOMER, answers "not found" for anyone else's order or request, and
 * lets the shared demo customer practise without notes or photos. New requests are also limited
 * in the service (10 a day), worded with the store's phone.
 */

export const orderHelpAction = userAction
  .metadata({ name: 'support.order-help', rateLimit: 'help.read' })
  .inputSchema(orderHelpInput)
  .action(async ({ parsedInput, ctx }) => getOrderHelpView(ctx.actor, parsedInput.orderId));

export const quoteHelpAction = userAction
  .metadata({ name: 'support.quote', rateLimit: 'help.read' })
  .inputSchema(helpQuoteInput)
  .action(async ({ parsedInput, ctx }) => quoteHelp(ctx.actor, parsedInput));

export const requestHelpAction = userAction
  .metadata({ name: 'support.request', rateLimit: 'help.read' })
  .inputSchema(requestHelpInput)
  .action(async ({ parsedInput, ctx }) => requestHelp(ctx.actor, parsedInput));

export const addHelpMessageAction = userAction
  .metadata({ name: 'support.message', rateLimit: 'help.read' })
  .inputSchema(helpMessageInput)
  .action(async ({ parsedInput, ctx }) => addHelpMessage(ctx.actor, parsedInput));

export const withdrawHelpAction = userAction
  .metadata({ name: 'support.withdraw', rateLimit: 'help.read' })
  .inputSchema(withdrawHelpInput)
  .action(async ({ parsedInput, ctx }) => withdrawHelp(ctx.actor, parsedInput));

export const reportCourierAction = userAction
  .metadata({ name: 'support.report-courier', rateLimit: 'report.courier' })
  .inputSchema(reportCourierInput)
  .action(async ({ parsedInput, ctx }) => reportCourier(ctx.actor, parsedInput));

export const askToCancelAction = userAction
  .metadata({ name: 'support.ask-to-cancel', rateLimit: 'help.read' })
  .inputSchema(askToCancelInput)
  .action(async ({ parsedInput, ctx }) => askToCancel(ctx.actor, parsedInput));

export const sayLateAction = userAction
  .metadata({ name: 'support.say-late', rateLimit: 'help.read' })
  .inputSchema(sayLateInput)
  .action(async ({ parsedInput, ctx }) => sayLate(ctx.actor, parsedInput));

export const listMyCreditsAction = userAction
  .metadata({ name: 'support.credits', rateLimit: 'help.read' })
  .inputSchema(listCreditsInput)
  .action(async ({ ctx }) => listMyCredits(ctx.actor));

/** S8.8: the account page's delete dialog, before she confirms. */
export const deletionWarningsAction = userAction
  .metadata({ name: 'support.deletion-warnings', rateLimit: 'help.read' })
  .inputSchema(deletionWarningsInput)
  .action(async ({ ctx }) => deletionWarnings(ctx.actor));
