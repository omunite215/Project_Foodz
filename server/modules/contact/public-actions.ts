'use server';

import { getActor } from '@/server/auth/session';
import { publicAction } from '@/server/action';
import { submitContact } from './service';
import { submitContactInput } from './schema';

/*
 * The public contact form (brief §5.1). Anyone may send: the page limit runs per address here,
 * and the service adds Turnstile, the per-network, per-address and site-wide limits.
 */
export const submitContactAction = publicAction
  .metadata({ name: 'contact.submit', rateLimit: 'contact.page' })
  .inputSchema(submitContactInput)
  .action(async ({ parsedInput, ctx }) =>
    submitContact(await getActor(), { ip: ctx.request.ip }, parsedInput),
  );
