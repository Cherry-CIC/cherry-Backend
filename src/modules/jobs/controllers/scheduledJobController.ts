import { firestore } from '../../../shared/config/firebaseConfig';
import { ListingEvidence } from '../../reports/services/ListingEvidence';
import { Request, Response } from 'express';
import { ScheduledJobService } from '../services/ScheduledJobService';
import { ScheduledJobRepository } from '../repositories/ScheduledJobRepository';
import { createScheduledJobHandlers } from '../services/PickupCollectionReminderJobService';

const scheduledJobService = new ScheduledJobService(
  new ScheduledJobRepository(),
  createScheduledJobHandlers(),
);

export const runScheduledJobs = async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await scheduledJobService.runDueJobs();
    await new ListingEvidence(firestore).runDue().catch(() => {
      console.error('Report retention run failed');
    });
    res.status(200).json({ success: true, data: result });
  } catch (error) {
    console.error('Scheduled job runner failed:', error);
    res.status(500).json({
      success: false,
      message: 'Scheduled job runner failed',
    });
  }
};
