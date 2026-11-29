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
    ResponseHandler.internalServerError(res, 'Failed to register device token', err instanceof Error ? err.message : 'Unknown error');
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
    ResponseHandler.internalServerError(res, 'Failed to remove device token', err instanceof Error ? err.message : 'Unknown error');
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
    ResponseHandler.internalServerError(res, 'Failed to fetch notifications', err instanceof Error ? err.message : 'Unknown error');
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
    const marked = await notificationRepository.markRead(userId, notificationId);
    if (!marked) {
      ResponseHandler.notFound(res, 'Notification not found');
      return;
    }
    ResponseHandler.success(res, { read: true }, 'Notification marked as read');
  } catch (err) {
    ResponseHandler.internalServerError(res, 'Failed to mark notification as read', err instanceof Error ? err.message : 'Unknown error');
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
    ResponseHandler.internalServerError(res, 'Failed to mark notifications as read', err instanceof Error ? err.message : 'Unknown error');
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
    ResponseHandler.internalServerError(res, 'Failed to fetch unread notification count', err instanceof Error ? err.message : 'Unknown error');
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
      err instanceof Error ? err.message : 'Unknown error',
    );
  }
};
