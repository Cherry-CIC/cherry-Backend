import { admin } from '../../../shared/config/firebaseConfig';
import { DeviceTokenRepository } from '../repositories/DeviceTokenRepository';
import {
  CreateNotificationInput,
  NotificationRepository,
} from '../repositories/NotificationRepository';

const INVALID_TOKEN_CODES = new Set([
  'messaging/invalid-registration-token',
  'messaging/registration-token-not-registered',
]);

export interface PushNotificationResult {
  notificationId: string;
  tokenCount: number;
  sentCount: number;
  removedTokenCount: number;
}

export class PushNotificationService {
  constructor(
    private readonly deviceTokenRepository = new DeviceTokenRepository(),
    private readonly notificationRepository = new NotificationRepository(),
    private readonly messaging = admin.messaging(),
  ) {}

  async sendToUser(input: CreateNotificationInput): Promise<PushNotificationResult> {
    const notification = await this.notificationRepository.create(input);
    return this.deliverStored(notification.id, input);
  }

  async deliverStored(
    notificationId: string,
    input: CreateNotificationInput,
  ): Promise<PushNotificationResult> {
    const claimed = await this.notificationRepository.claimPushDelivery(notificationId);
    if (!claimed) {
      return {
        notificationId,
        tokenCount: 0,
        sentCount: 0,
        removedTokenCount: 0,
      };
    }

    const deviceTokens = await this.deviceTokenRepository.getByUserId(input.userId);
    let sentCount = 0;
    let removedTokenCount = 0;

    try {
      for (let index = 0; index < deviceTokens.length; index += 500) {
        const chunk = deviceTokens.slice(index, index + 500);
        const response = await this.messaging.sendEachForMulticast({
          tokens: chunk.map((device) => device.token),
          notification: {
            title: input.title,
            body: input.body,
          },
          data: {
            notificationId,
            type: input.type,
            ...(input.data ?? {}),
          },
        });

        sentCount += response.successCount;
        for (let responseIndex = 0; responseIndex < response.responses.length; responseIndex += 1) {
          const errorCode = response.responses[responseIndex].error?.code;
          if (errorCode && INVALID_TOKEN_CODES.has(errorCode)) {
            const removed = await this.deviceTokenRepository.remove(
              input.userId,
              chunk[responseIndex].token,
            );
            if (removed) removedTokenCount += 1;
          }
        }
      }
      await this.notificationRepository.completePushDelivery(notificationId);
    } catch (error) {
      await this.notificationRepository.resetPushDelivery(notificationId);
      throw error;
    }

    return {
      notificationId,
      tokenCount: deviceTokens.length,
      sentCount,
      removedTokenCount,
    };
  }
}
