import { Request, Response } from 'express';
import { ScheduledJobService } from '../services/ScheduledJobService';

const scheduledJobService = new ScheduledJobService();

export const runScheduledJobs = async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await scheduledJobService.runDueJobs();
    res.status(200).json({ success: true, data: result });
  } catch (error) {
    console.error('Scheduled job runner failed:', error);
    res.status(500).json({
      success: false,
      message: 'Scheduled job runner failed',
    });
  }
};
