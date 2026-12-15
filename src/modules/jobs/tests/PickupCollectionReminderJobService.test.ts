const mockSendNotificationEventSafely = jest.fn();

jest.mock('../../notifications/services/NotificationEventService', () => ({
  sendNotificationEventSafely: mockSendNotificationEventSafely,
}));

jest.mock('../repositories/ScheduledJobRepository', () => ({
  ScheduledJobRepository: jest.fn(),
}));

jest.mock('../../shipping/repositories/ShipmentRepository', () => ({
  ShipmentRepository: jest.fn(),
}));

jest.mock('../../order/repositories/OrderRepository', () => ({
  OrderRepository: jest.fn(),
}));

import { PickupCollectionReminderJobService } from '../services/PickupCollectionReminderJobService';

describe('PickupCollectionReminderJobService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSendNotificationEventSafely.mockResolvedValue(undefined);
  });

  it('creates deduplicated jobs for 48-hour and 24-hour reminders', async () => {
    const scheduledJobRepository = {
      create: jest.fn().mockResolvedValue(undefined),
    };
    const service = new PickupCollectionReminderJobService(
      scheduledJobRepository as any,
    );
    const deadline = new Date(Date.now() + 72 * 60 * 60 * 1000);

    await service.schedule('order-1', 'shipment-1', deadline);

    expect(scheduledJobRepository.create).toHaveBeenCalledTimes(2);
    expect(scheduledJobRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'pickup_collection_reminder',
        payload: {
          orderId: 'order-1',
          shipmentId: 'shipment-1',
          hoursRemaining: 48,
        },
        dedupeKey: 'pickup:order-1:collection-reminder:48h',
      }),
    );
    expect(scheduledJobRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({ hoursRemaining: 24 }),
        dedupeKey: 'pickup:order-1:collection-reminder:24h',
      }),
    );
  });

  it('does not create reminders whose scheduled time has already passed', async () => {
    const scheduledJobRepository = {
      create: jest.fn().mockResolvedValue(undefined),
    };
    const service = new PickupCollectionReminderJobService(
      scheduledJobRepository as any,
    );
    const deadline = new Date(Date.now() + 12 * 60 * 60 * 1000);

    await service.schedule('order-1', 'shipment-1', deadline);

    expect(scheduledJobRepository.create).not.toHaveBeenCalled();
  });

  it('does not notify after the parcel has been collected', async () => {
    const shipmentRepository = {
      getShipmentById: jest.fn().mockResolvedValue({
        id: 'shipment-1',
        pickupStatus: 'collected',
      }),
    };
    const orderRepository = { getOrderById: jest.fn() };
    const service = new PickupCollectionReminderJobService(
      { create: jest.fn() } as any,
      shipmentRepository as any,
      orderRepository as any,
    );

    await service.handle({
      orderId: 'order-1',
      shipmentId: 'shipment-1',
      hoursRemaining: 24,
    });

    expect(orderRepository.getOrderById).not.toHaveBeenCalled();
    expect(mockSendNotificationEventSafely).not.toHaveBeenCalled();
  });

  it('sends a reminder while the parcel is awaiting collection', async () => {
    const shipmentRepository = {
      getShipmentById: jest.fn().mockResolvedValue({
        id: 'shipment-1',
        pickupStatus: 'awaiting_collection',
      }),
    };
    const orderRepository = {
      getOrderById: jest.fn().mockResolvedValue({
        id: 'order-1',
        userId: 'user-1',
        productId: 'product-1',
        productName: 'Winter Coat',
        deliveryType: 'pickup_point',
      }),
    };
    const service = new PickupCollectionReminderJobService(
      { create: jest.fn() } as any,
      shipmentRepository as any,
      orderRepository as any,
    );

    await service.handle({
      orderId: 'order-1',
      shipmentId: 'shipment-1',
      hoursRemaining: 24,
    });

    expect(mockSendNotificationEventSafely).toHaveBeenCalledWith(
      'pickup_collection_reminder',
      expect.objectContaining({
        userId: 'user-1',
        orderId: 'order-1',
        hoursRemaining: 24,
      }),
    );
  });
});
