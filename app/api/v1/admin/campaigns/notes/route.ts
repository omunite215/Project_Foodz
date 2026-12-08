import { getCampaignNotes } from '@/server/modules/campaigns/notes';
import { campaignNotesInput } from '@/server/modules/campaigns/schema';
import { staffReadRoute } from '@/server/route';

/** F12 §6.5: the builder's notes for its unsaved form (POST: the form is the input). */
export const POST = staffReadRoute({
  name: 'campaigns.notes',
  rateLimit: 'campaign.notes',
  permission: { campaign: ['read'] },
  method: 'POST',
  input: campaignNotesInput,
  handler: ({ actor, input }) => getCampaignNotes(actor, input),
});
