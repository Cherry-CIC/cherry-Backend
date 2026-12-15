import { Router } from 'express';
import { authMiddleware } from '../../../shared/middleware/authMiddleWare';
import { validateRequest } from '../../../shared/middleware/validateRequest';
import {
  getUnreadNotificationCount,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  registerDeviceToken,
  removeDeviceToken,
  sendTestResendEmail,
} from '../controllers/notificationController';
import {
  notificationListQuerySchema,
  registerDeviceTokenSchema,
  removeDeviceTokenSchema,
  testResendEmailSchema,
} from '../validators/notificationValidator';

const router = Router();

/**
 * @swagger
 * /api/notifications:
 *   get:
 *     summary: List the authenticated user's notifications
 *     tags: [Notifications]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 50, default: 20 }
 *       - in: query
 *         name: cursor
 *         schema: { type: string }
 *     responses:
 *       200: { description: Paginated notifications }
 *       401: { description: Unauthorized }
 *
 * /api/notifications/unread-count:
 *   get:
 *     summary: Get the unread notification count
 *     tags: [Notifications]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200: { description: Unread count }
 *
 * /api/notifications/read-all:
 *   post:
 *     summary: Mark all notifications as read
 *     tags: [Notifications]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200: { description: Notifications marked as read }
 *
 * /api/notifications/{id}/read:
 *   post:
 *     summary: Mark one notification as read
 *     tags: [Notifications]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Notification marked as read }
 *       404: { description: Notification not found }
 */
router.get(
  '/',
  authMiddleware,
  validateRequest(notificationListQuerySchema, 'query'),
  listNotifications,
);
router.get('/unread-count', authMiddleware, getUnreadNotificationCount);
router.post('/read-all', authMiddleware, markAllNotificationsRead);
router.post('/:id/read', authMiddleware, markNotificationRead);

/**
 * @swagger
 * /api/notifications/devices:
 *   post:
 *     summary: Register an FCM device token
 *     tags: [Notifications]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [token, platform]
 *             properties:
 *               token:
 *                 type: string
 *               platform:
 *                 type: string
 *                 enum: [android, ios, web]
 *     responses:
 *       200:
 *         description: Device token registered
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *   delete:
 *     summary: Remove an FCM device token
 *     tags: [Notifications]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [token]
 *             properties:
 *               token:
 *                 type: string
 *     responses:
 *       200:
 *         description: Device token removed
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 */
router.post(
  '/devices',
  authMiddleware,
  validateRequest(registerDeviceTokenSchema),
  registerDeviceToken,
);

router.delete(
  '/devices',
  authMiddleware,
  validateRequest(removeDeviceTokenSchema),
  removeDeviceToken,
);

/**
 * @swagger
 * tags:
 *   name: Notifications
 *   description: Internal notification testing
 */

/**
 * @swagger
 * /api/notifications/test-resend:
 *   post:
 *     summary: "[TEST ONLY] Send a Resend test email"
 *     tags: [Notifications]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - to
 *             properties:
 *               to:
 *                 type: string
 *                 format: email
 *                 example: "delivered@resend.dev"
 *     responses:
 *       200:
 *         description: Test email sent or skipped
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *       500:
 *         description: Resend send failed
 */
router.post(
  '/test-resend',
  authMiddleware,
  validateRequest(testResendEmailSchema),
  sendTestResendEmail,
);

export default router;
