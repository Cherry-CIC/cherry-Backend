import { Router } from 'express';
import {
  authMiddleware,
  optionalAuthMiddleware,
} from '../../../shared/middleware/authMiddleWare';
import { validateRequest } from '../../../shared/middleware/validateRequest';
import { userIdParamsSchema } from '../../users/validators/userProfileValidator';
import {
  getMyImpact,
  getUserImpact,
  updateMyImpactVisibility,
} from '../controllers/impactController';
import { updateImpactVisibilitySchema } from '../validators/impactValidator';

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
 *       bought and sold, plus a combined total and whether the tracker is
 *       visible on their profile. Amounts are in pence. Only orders the buyer
 *       has confirmed as received, with no dispute, are counted.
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

/**
 * @swagger
 * /api/impact/me/visibility:
 *   patch:
 *     summary: Update whether the authenticated user's impact tracker is visible on their profile
 *     tags: [Impact]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [visibleOnProfile]
 *             properties:
 *               visibleOnProfile:
 *                 type: boolean
 *     responses:
 *       200:
 *         description: Impact visibility updated
 *       400:
 *         description: Validation failed
 *       401:
 *         description: Authentication required
 *       500:
 *         description: Failed to update impact visibility
 */
router.patch(
  '/me/visibility',
  authMiddleware,
  validateRequest(updateImpactVisibilitySchema, 'body'),
  updateMyImpactVisibility,
);

/**
 * @swagger
 * /api/impact/users/{userId}:
 *   get:
 *     summary: Get a user's public charity impact
 *     description: >
 *       Returns aggregate charity impact totals for the requested user when
 *       their profile exists, neither user has blocked the other, and the user
 *       has not hidden their impact tracker. When hidden or blocked, returns
 *       visibleOnProfile: false with no totals disclosed.
 *     tags: [Impact]
 *     security:
 *       - {}
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: userId
 *         required: true
 *         schema:
 *           type: string
 *           minLength: 1
 *           maxLength: 128
 *     responses:
 *       200:
 *         description: Public impact fetched or marked hidden
 *       400:
 *         description: Invalid user identifier
 *       401:
 *         description: Invalid authentication token
 *       404:
 *         description: This profile is unavailable
 *       500:
 *         description: Failed to fetch impact
 */
router.get(
  '/users/:userId',
  optionalAuthMiddleware,
  validateRequest(userIdParamsSchema, 'params'),
  getUserImpact,
);

export default router;
