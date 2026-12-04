import { Router } from 'express';
import { authMiddleware } from '../../../shared/middleware/authMiddleWare';
import { getMyImpact } from '../controllers/impactController';

const router = Router();

/**
 * @swagger
 * tags:
 *   name: Impact
 *   description: How much a user has raised for charity
 */

/**
 * @swagger
 * /api/impact/me:
 *   get:
 *     summary: Get the authenticated user's charity impact
 *     description: >
 *       Returns the amount raised for each charity from items the user has
 *       bought and sold, plus a combined total. Amounts are in pence. Only
 *       orders the buyer has confirmed as received, with no dispute, are counted.
 *     tags: [Impact]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Impact fetched
 *       401:
 *         description: Authentication required
 *       500:
 *         description: Failed to fetch impact
 */
router.get('/me', authMiddleware, getMyImpact);

export default router;