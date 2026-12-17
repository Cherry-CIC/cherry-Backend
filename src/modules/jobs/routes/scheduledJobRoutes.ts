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
 *       500:
 *         description: >-
 *           failedPasses names each failed pass (general, listingCleanup or
 *           reportExpiry). data contains the general job counts when available
 *           and is null if the general pass failed.
 */
router.post('/run', jobRunnerMiddleware, runScheduledJobs);

export default router;
