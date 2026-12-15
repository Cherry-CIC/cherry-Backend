jest.mock('../../../shared/config/firebaseConfig', () => ({
  admin: {
    messaging: jest.fn(),
  },
}));

import { PushNotificationService } from '../services/PushNotificationService';

describe('PushNotificationService', () => {
  const createService = () => {
    const deviceTokenRepository = {
      getByUserId: jest.fn().mockResolvedValue([
        { token: 'valid-token' },
        { token: 'expired-token' },
      ]),
      remove: jest.fn().mockResolvedValue(true),
    };
    const notificationRepository = {
      create: jest.fn().mockResolvedValue({ id: 'notification-1' }),
      claimPushDelivery: jest.fn().mockResolvedValue(true),
      completePushDelivery: jest.fn().mockResolvedValue(undefined),
      resetPushDelivery: jest.fn().mockResolvedValue(undefined),
    };
    const messaging = {
      sendEachForMulticast: jest.fn().mockResolvedValue({
        successCount: 1,
        responses: [
          { success: true },
          { success: false, error: { code: 'messaging/registration-token-not-registered' } },
        ],
      }),
    };

    return {
      service: new PushNotificationService(
        deviceTokenRepository as any,
        notificationRepository as any,
        messaging as any,
      ),
      deviceTokenRepository,
      notificationRepository,
      messaging,
    };
  };

  it('persists the inbox item, sends to all tokens, and removes expired tokens', async () => {
    const { service, deviceTokenRepository, notificationRepository, messaging } = createService();

    const result = await service.sendToUser({
      userId: 'user-1',
      type: 'order',
      title: 'Order update',
      body: 'Your order has shipped',
      data: { orderId: 'order-1' },
    });

    expect(notificationRepository.create).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'user-1',
      type: 'order',
    }));
    expect(messaging.sendEachForMulticast).toHaveBeenCalledWith({
      tokens: ['valid-token', 'expired-token'],
      notification: { title: 'Order update', body: 'Your order has shipped' },
      data: { notificationId: 'notification-1', type: 'order', orderId: 'order-1' },
    });
    expect(deviceTokenRepository.remove).toHaveBeenCalledWith('user-1', 'expired-token');
    expect(notificationRepository.completePushDelivery).toHaveBeenCalledWith('notification-1');
    expect(result).toEqual({
      notificationId: 'notification-1',
      tokenCount: 2,
      sentCount: 1,
      removedTokenCount: 1,
    });
  });

  it('keeps the inbox notification when the user has no devices', async () => {
    const { service, deviceTokenRepository, notificationRepository, messaging } = createService();
    deviceTokenRepository.getByUserId.mockResolvedValue([]);

    const result = await service.sendToUser({
      userId: 'user-1',
      type: 'system',
      title: 'Welcome',
      body: 'Welcome to Cherry',
    });

    expect(notificationRepository.create).toHaveBeenCalled();
    expect(messaging.sendEachForMulticast).not.toHaveBeenCalled();
    expect(result.sentCount).toBe(0);
  });

  it('does not send a duplicate push when delivery was already claimed', async () => {
    const { service, notificationRepository, messaging } = createService();
    notificationRepository.claimPushDelivery.mockResolvedValue(false);

    const result = await service.sendToUser({
      userId: 'user-1',
      type: 'order',
      title: 'Order update',
      body: 'Your order has shipped',
      dedupeKey: 'order-1-shipped',
    });

    expect(messaging.sendEachForMulticast).not.toHaveBeenCalled();
    expect(result).toEqual({
      notificationId: 'notification-1',
      tokenCount: 0,
      sentCount: 0,
      removedTokenCount: 0,
    });
  });

  it('resets delivery state when push delivery fails', async () => {
    const { service, notificationRepository, messaging } = createService();
    messaging.sendEachForMulticast.mockRejectedValue(new Error('FCM unavailable'));

    await expect(service.sendToUser({
      userId: 'user-1',
      type: 'order',
      title: 'Order update',
      body: 'Your order has shipped',
    })).rejects.toThrow('FCM unavailable');
    expect(notificationRepository.resetPushDelivery).toHaveBeenCalledWith('notification-1');
  });
});
