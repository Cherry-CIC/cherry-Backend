import { Request, Response } from 'express';
import { ResponseHandler } from '../../../shared/utils/responseHandler';
import { EmailService } from '../services/EmailService';
import { DeviceTokenRepository } from '../repositories/DeviceTokenRepository';
import { NotificationRepository } from '../repositories/NotificationRepository';

const deviceTokenRepository = new DeviceTokenRepository();
const notificationRepository = new NotificationRepository();

const authenticatedUserId = (req: Request): string | undefined =>
  (req as Request & { user?: { uid?: string } }).user?.uid;

export const registerDeviceToken = async (req: Request, res: Response): Promise<void> => {
  const userId = authenticatedUserId(req);
  if (!userId) {
    ResponseHandler.unauthorized(res, 'Authentication required');
    return;
  }

  try {
    const { token, platform } = req.body as {
      token: string;
      platform: 'android' | 'ios' | 'web';
    };
    await deviceTokenRepository.register(userId, token, platform);
    ResponseHandler.success(res, { registered: true }, 'Device token registered');
  } catch (err) {
    console.error('Failed to register device token:', err);
    ResponseHandler.internalServerError(res, 'Failed to register device token');
  }
};

export const removeDeviceToken = async (req: Request, res: Response): Promise<void> => {
  const userId = authenticatedUserId(req);
  if (!userId) {
    ResponseHandler.unauthorized(res, 'Authentication required');
    return;
  }

  try {
    const { token } = req.body as { token: string };
    const removed = await deviceTokenRepository.remove(userId, token);
    ResponseHandler.success(res, { removed }, 'Device token removed');
  } catch (err) {
    console.error('Failed to remove device token:', err);
    ResponseHandler.internalServerError(res, 'Failed to remove device token');
  }
};

export const listNotifications = async (req: Request, res: Response): Promise<void> => {
  const userId = authenticatedUserId(req);
  if (!userId) {
    ResponseHandler.unauthorized(res, 'Authentication required');
    return;
  }
  try {
    const limit = Number(req.query.limit ?? 20);
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
    const result = await notificationRepository.listForUser(userId, limit, cursor);
    ResponseHandler.paginated(res, { notifications: result.notifications }, {
      limit,
      nextCursor: result.nextCursor,
      hasMore: result.hasMore,
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'cursor_not_found') {
      ResponseHandler.badRequest(res, 'Invalid cursor');
      return;
    }
    console.error('Failed to fetch notifications:', err);
    ResponseHandler.internalServerError(res, 'Failed to fetch notifications');
  }
};

export const markNotificationRead = async (req: Request, res: Response): Promise<void> => {
  const userId = authenticatedUserId(req);
  if (!userId) {
    ResponseHandler.unauthorized(res, 'Authentication required');
    return;
  }
  try {
    const notificationId = req.params.id;
    if (typeof notificationId !== 'string' || !notificationId.trim()) {
      ResponseHandler.badRequest(res, 'A notification ID is required');
      return;
    }
    const marked = await notificationRepository.markRead(userId, notificationId);
    if (!marked) {
      ResponseHandler.notFound(res, 'Notification not found');
      return;
    }
    ResponseHandler.success(res, { read: true }, 'Notification marked as read');
  } catch (err) {
    console.error('Failed to mark notification as read:', err);
    ResponseHandler.internalServerError(res, 'Failed to mark notification as read');
  }
};

export const markAllNotificationsRead = async (req: Request, res: Response): Promise<void> => {
  const userId = authenticatedUserId(req);
  if (!userId) {
    ResponseHandler.unauthorized(res, 'Authentication required');
    return;
  }
  try {
    const count = await notificationRepository.markAllRead(userId);
    ResponseHandler.success(res, { updated: count }, 'Notifications marked as read');
  } catch (err) {
    console.error('Failed to mark notifications as read:', err);
    ResponseHandler.internalServerError(res, 'Failed to mark notifications as read');
  }
};

export const getUnreadNotificationCount = async (req: Request, res: Response): Promise<void> => {
  const userId = authenticatedUserId(req);
  if (!userId) {
    ResponseHandler.unauthorized(res, 'Authentication required');
    return;
  }
  try {
    const count = await notificationRepository.unreadCount(userId);
    ResponseHandler.success(res, { count }, 'Unread notification count fetched');
  } catch (err) {
    console.error('Failed to fetch unread notification count:', err);
    ResponseHandler.internalServerError(res, 'Failed to fetch unread notification count');
  }
};

export const sendTestResendEmail = async (
  req: Request,
  res: Response,
): Promise<void> => {
  try {
    const { to } = req.body as { to: string };
    const emailService = new EmailService();
    const result = await emailService.sendTestEmail({ to });

    ResponseHandler.success(
      res,
      result,
      result.sent ? 'Test email sent successfully' : 'Test email skipped',
    );
  } catch (err) {
    console.error('Failed to send Resend test email:', err);
    ResponseHandler.internalServerError(
      res,
      'Failed to send Resend test email',
    );
  }
};
