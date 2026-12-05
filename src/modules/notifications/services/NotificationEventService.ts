import { PushNotificationService } from './PushNotificationService';
import {
  buildNotificationInput,
  NotificationEventContext,
  NotificationEventName,
} from './NotificationEventCatalog';

let pushNotificationService: PushNotificationService | undefined;

export const sendNotificationEventSafely = async (
  event: NotificationEventName,
  context: NotificationEventContext,
): Promise<void> => {
  try {
    pushNotificationService ??= new PushNotificationService();
    const input = buildNotificationInput(event, context);
    await pushNotificationService.sendToUser(input);
  } catch (error) {
    console.error(`Push notification event ${event} failed for user ${context.userId}:`, error);
  }
};
