import 'server-only';
import type { InngestFunction } from 'inngest';
import { accountEmail } from './functions/account-email';
import { auditRetention } from './functions/audit';
import { campaignSchedule, campaignSweep } from './functions/campaigns';
import { demoNightlyReset, earningsReconcile, ratingReminder } from './functions/earnings';
import { contactReplySend, contactReplySweep } from './functions/inbox';
import { cancelUnpaidForHiddenDishJob } from './functions/menu';
import { cropMenuPhotoJob, menuPhotoCleanup } from './functions/menu-photos';
import {
  deliveryEta,
  deliveryLocationsRetention,
  deliveryNoAnswer,
  demoDeliveryRun,
} from './functions/tracking';
import {
  dispatchOrder,
  dispatchWake,
  expireOfferJob,
  withdrawOnOffline,
} from './functions/dispatch';
import { notificationEmail } from './functions/notification-email';
import { notificationsPurge } from './functions/notifications-purge';
import { orderEmail } from './functions/order-email';
import { orderExpiry } from './functions/order-expiry';
import { orderRefund } from './functions/order-refund';
import { orderRefundSweep } from './functions/order-refund-sweep';
import { orderStepNotice } from './functions/order-step-notice';
import { orderSweep } from './functions/order-sweep';
import { partnerAutoOffline } from './functions/partner-auto-offline';
import { partnerEmail } from './functions/partner-email';
import { partnerFilesCleanup } from './functions/partner-files-cleanup';
import { partnerSessionEndedJob } from './functions/partner-session-ended';
import { processUploadJob } from './functions/process-upload';
import {
  courierWarningRelease,
  creditLeftover,
  demoSupportBot,
  helpNoReply,
  refundCase,
  supportEmail,
  supportNightlyJob,
  supportOrphanUploads,
  supportPhotoRetention,
} from './functions/support';
import {
  banEffects,
  banEndEffects,
  banExpiry,
  banPendingCap,
  banPendingStart,
  banSweep,
  userEmail,
  userSessionsEndedJob,
} from './functions/users';

/** Every background function the app serves at /api/inngest. */
export const functions: InngestFunction.Any[] = [
  accountEmail,
  auditRetention,
  campaignSchedule,
  campaignSweep,
  contactReplySend,
  contactReplySweep,
  notificationEmail,
  notificationsPurge,
  processUploadJob,
  cropMenuPhotoJob,
  menuPhotoCleanup,
  cancelUnpaidForHiddenDishJob,
  orderEmail,
  orderExpiry,
  orderRefund,
  orderRefundSweep,
  orderSweep,
  orderStepNotice,
  partnerEmail,
  partnerAutoOffline,
  partnerFilesCleanup,
  partnerSessionEndedJob,
  dispatchOrder,
  expireOfferJob,
  dispatchWake,
  withdrawOnOffline,
  deliveryEta,
  deliveryNoAnswer,
  deliveryLocationsRetention,
  demoDeliveryRun,
  ratingReminder,
  earningsReconcile,
  demoNightlyReset,
  refundCase,
  helpNoReply,
  courierWarningRelease,
  creditLeftover,
  supportEmail,
  demoSupportBot,
  supportPhotoRetention,
  supportOrphanUploads,
  supportNightlyJob,
  banEffects,
  banPendingStart,
  banPendingCap,
  banExpiry,
  banEndEffects,
  banSweep,
  userSessionsEndedJob,
  userEmail,
];
