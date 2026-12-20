'use server';

import { userAction } from '@/server/action';
import { auditEntriesInput, auditEntryInput, auditPeopleInput, auditSearchInput } from './schema';
import { auditEntries, auditEntry, auditPeople, auditRetention, resolveAuditSearch } from './reads';

/*
 * F18 §0.1: the audit log's Server Actions, ADMIN only (the demo admin reads demo-visible rows,
 * masked). KITCHEN, SUPPORT and CONTENT_EDITOR get 403 and staff without two-factor
 * TWO_FACTOR_REQUIRED before anything is read; the services and row-level security check again.
 * Searches and names travel in the POST body, never in an address.
 */

export const auditEntriesAction = userAction
  .metadata({
    name: 'audit.entries',
    rateLimit: 'audit.read',
    permission: { audit: ['read'] },
    write: false,
  })
  .inputSchema(auditEntriesInput)
  .action(({ ctx, parsedInput }) => auditEntries(ctx.actor, parsedInput));

export const auditEntryAction = userAction
  .metadata({
    name: 'audit.entry',
    rateLimit: 'audit.read',
    permission: { audit: ['read'] },
    write: false,
  })
  .inputSchema(auditEntryInput)
  .action(({ ctx, parsedInput }) => auditEntry(ctx.actor, parsedInput));

export const resolveAuditSearchAction = userAction
  .metadata({
    name: 'audit.search',
    rateLimit: 'audit.search',
    permission: { audit: ['read'] },
    write: false,
  })
  .inputSchema(auditSearchInput)
  .action(({ ctx, parsedInput }) => resolveAuditSearch(ctx.actor, parsedInput));

export const auditPeopleAction = userAction
  .metadata({
    name: 'audit.people',
    rateLimit: 'audit.search',
    permission: { audit: ['read'] },
    write: false,
  })
  .inputSchema(auditPeopleInput)
  .action(({ ctx, parsedInput }) => auditPeople(ctx.actor, parsedInput));

export const auditRetentionAction = userAction
  .metadata({
    name: 'audit.retention',
    rateLimit: 'audit.read',
    permission: { audit: ['read'] },
    write: false,
  })
  .action(({ ctx }) => auditRetention(ctx.actor));
