'use server';

import { userAction } from '@/server/action';
import {
  getCampaignHistory,
  getCampaignsPage,
  getCampaignVersion,
  getCampaignView,
  getPlacementsNow,
  getTimeline,
} from './directory';
import { getCampaignNotes } from './notes';
import {
  campaignHistoryInput,
  campaignIdInput,
  campaignNotesInput,
  campaignRef,
  campaignsQueryInput,
  campaignVersionInput,
  deleteDraftInput,
  saveCampaignInput,
  timelineInput,
  undoCampaignInput,
} from './schema';
import {
  deleteCampaignDraft,
  duplicateCampaign,
  endCampaignNow,
  pauseCampaign,
  resumeCampaign,
  saveCampaign,
  undoCampaign,
} from './service';

/*
 * Campaign Server Actions (contract §0.1). Each names its permission, so KITCHEN, SUPPORT,
 * customers and partners get 403, staff without two-factor TWO_FACTOR_REQUIRED, and the demo
 * admin "Read-only in the demo" on every write. The services check again, and the database
 * functions repeat it.
 */

const DEMO_READ_ONLY = 'Read-only in the demo';
const READ = { campaign: ['read'] } as const;
const UPDATE = { campaign: ['update'] } as const;

// ------------------------------------------------------------------ reads

export const campaignsListAction = userAction
  .metadata({ name: 'campaigns.list', rateLimit: 'campaign.read', permission: READ, write: false })
  .inputSchema(campaignsQueryInput)
  .action(({ parsedInput, ctx }) => getCampaignsPage(ctx.actor, parsedInput));

export const placementsNowAction = userAction
  .metadata({ name: 'campaigns.now', rateLimit: 'campaign.read', permission: READ, write: false })
  .action(({ ctx }) => getPlacementsNow(ctx.actor));

export const campaignsTimelineAction = userAction
  .metadata({
    name: 'campaigns.timeline',
    rateLimit: 'campaign.read',
    permission: READ,
    write: false,
  })
  .inputSchema(timelineInput)
  .action(({ parsedInput, ctx }) => getTimeline(ctx.actor, parsedInput));

export const campaignAction = userAction
  .metadata({ name: 'campaigns.get', rateLimit: 'campaign.read', permission: READ, write: false })
  .inputSchema(campaignIdInput)
  .action(({ parsedInput, ctx }) => getCampaignView(ctx.actor, parsedInput.campaignId));

export const campaignNotesAction = userAction
  .metadata({
    name: 'campaigns.notes',
    rateLimit: 'campaign.notes',
    permission: READ,
    write: false,
  })
  .inputSchema(campaignNotesInput)
  .action(({ parsedInput, ctx }) => getCampaignNotes(ctx.actor, parsedInput));

export const campaignHistoryAction = userAction
  .metadata({
    name: 'campaigns.history',
    rateLimit: 'campaign.read',
    permission: READ,
    write: false,
  })
  .inputSchema(campaignHistoryInput)
  .action(({ parsedInput, ctx }) => getCampaignHistory(ctx.actor, parsedInput));

export const campaignVersionAction = userAction
  .metadata({
    name: 'campaigns.version',
    rateLimit: 'campaign.read',
    permission: READ,
    write: false,
  })
  .inputSchema(campaignVersionInput)
  .action(({ parsedInput, ctx }) => getCampaignVersion(ctx.actor, parsedInput));

// ------------------------------------------------------------------ writes

export const saveCampaignAction = userAction
  .metadata({
    name: 'campaigns.save',
    rateLimit: 'campaign.write',
    permission: UPDATE,
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(saveCampaignInput)
  .action(({ parsedInput, ctx }) => saveCampaign(ctx.actor, parsedInput));

export const duplicateCampaignAction = userAction
  .metadata({
    name: 'campaigns.duplicate',
    rateLimit: 'campaign.write',
    permission: { campaign: ['create'] },
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(campaignRef)
  .action(({ parsedInput, ctx }) => duplicateCampaign(ctx.actor, parsedInput));

export const pauseCampaignAction = userAction
  .metadata({
    name: 'campaigns.pause',
    rateLimit: 'campaign.write',
    permission: UPDATE,
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(campaignRef)
  .action(({ parsedInput, ctx }) => pauseCampaign(ctx.actor, parsedInput));

export const resumeCampaignAction = userAction
  .metadata({
    name: 'campaigns.resume',
    rateLimit: 'campaign.write',
    permission: UPDATE,
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(campaignRef)
  .action(({ parsedInput, ctx }) => resumeCampaign(ctx.actor, parsedInput));

export const endCampaignAction = userAction
  .metadata({
    name: 'campaigns.end-now',
    rateLimit: 'campaign.write',
    permission: UPDATE,
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(campaignRef)
  .action(({ parsedInput, ctx }) => endCampaignNow(ctx.actor, parsedInput));

export const undoCampaignAction = userAction
  .metadata({
    name: 'campaigns.undo',
    rateLimit: 'campaign.write',
    permission: UPDATE,
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(undoCampaignInput)
  .action(({ parsedInput, ctx }) => undoCampaign(ctx.actor, parsedInput));

export const deleteCampaignDraftAction = userAction
  .metadata({
    name: 'campaigns.delete-draft',
    rateLimit: 'campaign.write',
    permission: { campaign: ['delete'] },
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(deleteDraftInput)
  .action(({ parsedInput, ctx }) => deleteCampaignDraft(ctx.actor, parsedInput));
