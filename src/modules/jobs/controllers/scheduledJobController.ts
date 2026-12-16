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
  const cleanup = new ListingCleanup(firestore);
  const [general, photos, reports] = await Promise.allSettled([
    scheduledJobService.runDueJobs(),
    cleanup.runDue(),
    cleanup.expireReports(),
  ]);
  const passes = { general, listingCleanup: photos, reportExpiry: reports };
  const failedPasses: string[] = [];
  for (const [name, result] of Object.entries(passes)) {
    if (result.status === 'rejected') {
      failedPasses.push(name);
      console.error('Scheduled job pass failed', name, result.reason);
    }
  }

  const data = general.status === 'fulfilled' ? general.value : null;
  if (failedPasses.length) {
    res.status(500).json({
      success: false,
      message: 'Scheduled job runner failed',
      failedPasses,
      data,
    });
    return;
  }
  res.status(200).json({ success: true, data });
};
