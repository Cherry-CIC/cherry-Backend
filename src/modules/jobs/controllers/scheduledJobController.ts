import { firestore } from '../../../shared/config/firebaseConfig';
import { ListingCleanup } from '../../products/services/ListingCleanup';
import { Request, Response } from 'express';
import { ScheduledJobService } from '../services/ScheduledJobService';
import { ScheduledJobRepository } from '../repositories/ScheduledJobRepository';
import { createScheduledJobHandlers } from '../services/PickupCollectionReminderJobService';

const scheduledJobService = new ScheduledJobService(
  new ScheduledJobRepository(),
  createScheduledJobHandlers(),
);

export const runScheduledJobs = async (
  _req: Request,
  res: Response,
): Promise<void> => {
  try {
    const cleanup = new ListingCleanup(firestore);
    const [general, photos, reports] = await Promise.allSettled([
      scheduledJobService.runDueJobs(),
      cleanup.runDue(),
      cleanup.expireReports(),
    ]);
    if (general.status === 'rejected') throw general.reason;
    if (photos.status === 'rejected' || reports.status === 'rejected') {
      throw new Error('Listing clean-up or report expiry failed');
    }
    res.status(200).json({ success: true, data: general.value });
  } catch (error) {
    console.error('Scheduled job runner failed:', error);
    res.status(500).json({
      success: false,
      message: 'Scheduled job runner failed',
    });
  }
};
