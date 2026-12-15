import { Router } from 'express';
import { runScheduledJobs } from '../controllers/scheduledJobController';
import { jobRunnerMiddleware } from '../middleware/jobRunnerMiddleware';

const router = Router();

/**
 * @swagger
 * /api/internal/scheduled-jobs/run:
 *   post:
 *     summary: Run due scheduled jobs
 *     tags: [Internal]
 *     parameters:
 *       - in: header
 *         name: X-Job-Runner-Token
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Scheduled jobs processed }
 *       401: { description: Invalid runner token }
 */
router.post('/run', jobRunnerMiddleware, runScheduledJobs);

export default router;
