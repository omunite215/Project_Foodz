'use server';

import { userAction } from '@/server/action';
import { getCasePage } from './case-page';
import { getCasePhotoLinks, getPartnerReports, getSupportBadge, getSupportQueue } from './queue';
import {
  addCaseNoteInput,
  answerOrderHelpInput,
  askAdminInput,
  askCustomerInput,
  assignCaseInput,
  caseIdInput,
  closeIncidentInput,
  creditInsteadInput,
  decideCourierReportInput,
  decideRefundInput,
  openRefundDialogInput,
  partnerReportsStaffInput,
  refundFromOrderInput,
  releaseCaseInput,
  removeCreditInput,
  replyCaseInput,
  retryAutoRefundInput,
  retryRefundInput,
  supportQueueInput,
  takeCaseInput,
} from './schema';
import {
  addCaseNote,
  answerOrderHelp,
  askAdmin,
  askCustomer,
  assignCase,
  closeIncident,
  creditInstead,
  decideCourierReport,
  decideRefund,
  openRefundDialog,
  refundFromOrder,
  releaseCase,
  removeCredit,
  replyCase,
  retryAutoRefund,
  retryRefund,
  takeCase,
} from './service';
import { z } from 'zod';

/*
 * Staff support actions (contract §7.5). Each names its permission, so customers, partners,
 * KITCHEN and CONTENT_EDITOR get 403, staff without two-factor TWO_FACTOR_REQUIRED, and the demo
 * admin "Read-only in the demo" on every write. The services check again, and the database
 * functions repeat the role, demo and money rules.
 */

const DEMO_READ_ONLY = 'Read-only in the demo';
const READ = { support: ['read-case'] } as const;

// ------------------------------------------------------------------ reads

export const supportQueueAction = userAction
  .metadata({ name: 'support.queue', rateLimit: 'support.read', permission: READ, write: false })
  .inputSchema(supportQueueInput)
  .action(async ({ parsedInput, ctx }) => getSupportQueue(ctx.actor, parsedInput));

export const supportBadgeAction = userAction
  .metadata({ name: 'support.badge', rateLimit: 'support.read', permission: READ, write: false })
  .inputSchema(z.object({}).strict())
  .action(async ({ ctx }) => getSupportBadge(ctx.actor));

export const caseAction = userAction
  .metadata({ name: 'support.case', rateLimit: 'support.read', permission: READ, write: false })
  .inputSchema(caseIdInput)
  .action(async ({ parsedInput, ctx }) => getCasePage(ctx.actor, parsedInput));

export const casePhotoLinksAction = userAction
  .metadata({
    name: 'support.photo-links',
    rateLimit: 'support.photo-link',
    permission: READ,
    write: false,
  })
  .inputSchema(caseIdInput)
  .action(async ({ parsedInput, ctx }) => getCasePhotoLinks(ctx.actor, parsedInput));

export const partnerReportsAction = userAction
  .metadata({
    name: 'support.partner-reports',
    rateLimit: 'support.read',
    permission: READ,
    write: false,
  })
  .inputSchema(partnerReportsStaffInput)
  .action(async ({ parsedInput, ctx }) => getPartnerReports(ctx.actor, parsedInput));

export const openRefundDialogAction = userAction
  .metadata({
    name: 'support.refund-dialog',
    rateLimit: 'support.read',
    permission: { support: ['decide-refund'] },
    write: false,
  })
  .inputSchema(openRefundDialogInput)
  .action(async ({ parsedInput, ctx }) => openRefundDialog(ctx.actor, parsedInput));

// ------------------------------------------------------------------ writes

const write = (name: string, permission: Record<string, readonly string[]>) => ({
  name,
  rateLimit: 'support.decide' as const,
  permission,
  demoMessage: DEMO_READ_ONLY,
});

export const takeCaseAction = userAction
  .metadata(write('support.take', READ))
  .inputSchema(takeCaseInput)
  .action(async ({ parsedInput, ctx }) => takeCase(ctx.actor, parsedInput));

export const releaseCaseAction = userAction
  .metadata(write('support.release', READ))
  .inputSchema(releaseCaseInput)
  .action(async ({ parsedInput, ctx }) => releaseCase(ctx.actor, parsedInput));

export const assignCaseAction = userAction
  .metadata(write('support.assign', { support: ['assign'] }))
  .inputSchema(assignCaseInput)
  .action(async ({ parsedInput, ctx }) => assignCase(ctx.actor, parsedInput));

export const askAdminAction = userAction
  .metadata(write('support.ask-admin', READ))
  .inputSchema(askAdminInput)
  .action(async ({ parsedInput, ctx }) => askAdmin(ctx.actor, parsedInput));

export const askCustomerAction = userAction
  .metadata(write('support.ask-customer', { support: ['decide-refund'] }))
  .inputSchema(askCustomerInput)
  .action(async ({ parsedInput, ctx }) => askCustomer(ctx.actor, parsedInput));

export const replyCaseAction = userAction
  .metadata(write('support.reply', READ))
  .inputSchema(replyCaseInput)
  .action(async ({ parsedInput, ctx }) => replyCase(ctx.actor, parsedInput));

export const addCaseNoteAction = userAction
  .metadata(write('support.note', READ))
  .inputSchema(addCaseNoteInput)
  .action(async ({ parsedInput, ctx }) => addCaseNote(ctx.actor, parsedInput));

export const decideRefundAction = userAction
  .metadata(write('support.decide-refund', { support: ['decide-refund'] }))
  .inputSchema(decideRefundInput)
  .action(async ({ parsedInput, ctx }) => decideRefund(ctx.actor, parsedInput));

export const retryRefundAction = userAction
  .metadata(write('support.retry-refund', { support: ['decide-refund'], order: ['refund'] }))
  .inputSchema(retryRefundInput)
  .action(async ({ parsedInput, ctx }) => retryRefund(ctx.actor, parsedInput));

export const creditInsteadAction = userAction
  .metadata(write('support.credit-instead', { support: ['decide-refund'], order: ['refund'] }))
  .inputSchema(creditInsteadInput)
  .action(async ({ parsedInput, ctx }) => creditInstead(ctx.actor, parsedInput));

export const removeCreditAction = userAction
  .metadata(write('support.remove-credit', { support: ['remove-credit'] }))
  .inputSchema(removeCreditInput)
  .action(async ({ parsedInput, ctx }) => removeCredit(ctx.actor, parsedInput));

export const answerOrderHelpAction = userAction
  .metadata(write('support.answer-order-help', { support: ['read-case'], order: ['cancel'] }))
  .inputSchema(answerOrderHelpInput)
  .action(async ({ parsedInput, ctx }) => answerOrderHelp(ctx.actor, parsedInput));

export const decideCourierReportAction = userAction
  .metadata(write('support.decide-report', { support: ['resolve-report'] }))
  .inputSchema(decideCourierReportInput)
  .action(async ({ parsedInput, ctx }) => decideCourierReport(ctx.actor, parsedInput));

export const closeIncidentAction = userAction
  .metadata(write('support.close-incident', { support: ['resolve-report'] }))
  .inputSchema(closeIncidentInput)
  .action(async ({ parsedInput, ctx }) => closeIncident(ctx.actor, parsedInput));

export const refundFromOrderAction = userAction
  .metadata(write('support.refund-from-order', { support: ['decide-refund'], order: ['refund'] }))
  .inputSchema(refundFromOrderInput)
  .action(async ({ parsedInput, ctx }) => refundFromOrder(ctx.actor, parsedInput));

export const retryAutoRefundAction = userAction
  .metadata(write('support.retry-auto-refund', { order: ['refund'] }))
  .inputSchema(retryAutoRefundInput)
  .action(async ({ parsedInput, ctx }) => retryAutoRefund(ctx.actor, parsedInput));
