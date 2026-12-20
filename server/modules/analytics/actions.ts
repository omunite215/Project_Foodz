'use server';

import { z } from 'zod';
import { userAction } from '@/server/action';
import { dishesInput, rangeInput } from './schema';
import { overviewSection, overviewToday } from './service';

/*
 * The overview's reads (F16 brief §5). Each names its section's permission, so the wrapper
 * refuses customers, partners, KITCHEN and roles without that section (403), and staff without
 * two-factor, before anything runs; the service checks again. Reads only: the demo admin may
 * run them all.
 */

export const overviewTodayAction = userAction
  .metadata({
    name: 'analytics.today',
    rateLimit: 'analytics.read',
    permission: { analytics: ['read-service'] },
    write: false,
  })
  .inputSchema(z.object({}).strict())
  .action(async ({ ctx }) => overviewToday(ctx.actor));

export const overviewSalesAction = userAction
  .metadata({
    name: 'analytics.sales',
    rateLimit: 'analytics.read',
    permission: { analytics: ['read-sales'] },
    write: false,
  })
  .inputSchema(rangeInput)
  .action(async ({ parsedInput, ctx }) => overviewSection(ctx.actor, 'sales', parsedInput));

export const overviewOrdersAction = userAction
  .metadata({
    name: 'analytics.orders',
    rateLimit: 'analytics.read',
    permission: { analytics: ['read-service'] },
    write: false,
  })
  .inputSchema(rangeInput)
  .action(async ({ parsedInput, ctx }) => overviewSection(ctx.actor, 'orders', parsedInput));

export const overviewPaymentsAction = userAction
  .metadata({
    name: 'analytics.payments',
    rateLimit: 'analytics.read',
    permission: { analytics: ['read-sales'] },
    write: false,
  })
  .inputSchema(rangeInput)
  .action(async ({ parsedInput, ctx }) => overviewSection(ctx.actor, 'payments', parsedInput));

export const overviewRefundsAction = userAction
  .metadata({
    name: 'analytics.refunds',
    rateLimit: 'analytics.read',
    permission: { analytics: ['read-service'] },
    write: false,
  })
  .inputSchema(rangeInput)
  .action(async ({ parsedInput, ctx }) => overviewSection(ctx.actor, 'refunds', parsedInput));

export const overviewCodesAction = userAction
  .metadata({
    name: 'analytics.codes',
    rateLimit: 'analytics.read',
    permission: { analytics: ['read-service'] },
    write: false,
  })
  .inputSchema(rangeInput)
  .action(async ({ parsedInput, ctx }) => overviewSection(ctx.actor, 'codes', parsedInput));

export const overviewCampaignsAction = userAction
  .metadata({
    name: 'analytics.campaigns',
    rateLimit: 'analytics.read',
    permission: { analytics: ['read-campaigns'] },
    write: false,
  })
  .inputSchema(rangeInput)
  .action(async ({ parsedInput, ctx }) => overviewSection(ctx.actor, 'campaigns', parsedInput));

export const overviewDishesAction = userAction
  .metadata({
    name: 'analytics.dishes',
    rateLimit: 'analytics.read',
    permission: { analytics: ['read-campaigns'] },
    write: false,
  })
  .inputSchema(dishesInput)
  .action(async ({ parsedInput, ctx }) => overviewSection(ctx.actor, 'dishes', parsedInput));

export const overviewDeliveryAction = userAction
  .metadata({
    name: 'analytics.delivery',
    rateLimit: 'analytics.read',
    permission: { analytics: ['read-service'] },
    write: false,
  })
  .inputSchema(rangeInput)
  .action(async ({ parsedInput, ctx }) => overviewSection(ctx.actor, 'delivery', parsedInput));

export const overviewCouriersAction = userAction
  .metadata({
    name: 'analytics.couriers',
    rateLimit: 'analytics.read',
    permission: { analytics: ['read-couriers'] },
    write: false,
  })
  .inputSchema(rangeInput)
  .action(async ({ parsedInput, ctx }) => overviewSection(ctx.actor, 'couriers', parsedInput));
