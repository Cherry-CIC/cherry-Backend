const mockGetDeliveryOptions = jest.fn();
const mockGetPickupPoints = jest.fn();
const mockGetShipmentBySendcloudId = jest.fn();
const mockApplyTrackingEvent = jest.fn().mockResolvedValue(true);
const mockUpdateOrder = jest.fn();
const mockGetOrderById = jest.fn();
const mockGetUserById = jest.fn();
const mockGetProductById = jest.fn();
const mockGetPostageSizeById = jest.fn();
const mockSendBuyerDeliveredEmail = jest.fn();
const mockSendPushNotificationSafely = jest.fn();
const mockSchedulePickupCollectionReminders = jest.fn();

jest.mock('../services/CheckoutShippingService', () => ({
  CheckoutShippingService: jest.fn().mockImplementation(() => ({
    getDeliveryOptions: mockGetDeliveryOptions,
    getPickupPoints: mockGetPickupPoints,
  })),
}));

jest.mock('../repositories/ShipmentRepository', () => ({
  ShipmentRepository: jest.fn().mockImplementation(() => ({
    getShipmentBySendcloudId: mockGetShipmentBySendcloudId,
    applyTrackingEvent: mockApplyTrackingEvent,
    getShipmentByOrderId: jest.fn(),
    getAllShipments: jest.fn(),
  })),
}));

jest.mock('../../order/repositories/OrderRepository', () => ({
  OrderRepository: jest.fn().mockImplementation(() => ({
    updateOrder: mockUpdateOrder,
    getOrderById: mockGetOrderById,
    getAllOrders: jest.fn(),
  })),
}));

jest.mock('../../auth/repositories/UserRepository', () => ({
  UserRepository: jest.fn().mockImplementation(() => ({
    getById: mockGetUserById,
  })),
}));

jest.mock('../../notifications/services/EmailService', () => ({
  EmailService: jest.fn().mockImplementation(() => ({
    sendBuyerDeliveredEmail: mockSendBuyerDeliveredEmail,
  })),
}));

jest.mock('../../notifications/services/NotificationEventService', () => ({
  sendNotificationEventSafely: mockSendPushNotificationSafely,
}));

jest.mock('../../jobs/services/PickupCollectionReminderJobService', () => ({
  PickupCollectionReminderJobService: jest.fn().mockImplementation(() => ({
    schedule: mockSchedulePickupCollectionReminders,
  })),
}));

jest.mock('../../products/repositories/ProductRepository', () => ({
  ProductRepository: jest.fn().mockImplementation(() => ({
    getById: mockGetProductById,
  })),
}));

jest.mock('../../postage-sizes/repositories/PostageSizeRepository', () => ({
  PostageSizeRepository: jest.fn().mockImplementation(() => ({
    getById: mockGetPostageSizeById,
  })),
}));

import {
  getCheckoutShippingOptions,
  getPickupPoints,
  handleSendcloudWebhook,
} from '../controllers/shippingController';

const createResponse = () => {
  const res: any = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
};

describe('shippingController', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetProductById.mockResolvedValue({
      id: 'product-1',
      postageSize: 'postage-size-1',
    });
    mockGetPostageSizeById.mockResolvedValue({
      id: 'postage-size-1',
      weight: 2000,
    });
    mockGetOrderById.mockResolvedValue(null);
    mockSendPushNotificationSafely.mockResolvedValue(undefined);
    mockSchedulePickupCollectionReminders.mockResolvedValue(undefined);
    mockGetUserById.mockResolvedValue({
      id: 'user-1',
      email: 'buyer@example.com',
      firstname: 'Buyer',
      displayName: 'Buyer Name',
    });
    mockSendBuyerDeliveredEmail.mockResolvedValue({
      sent: true,
      skipped: false,
    });
  });

  it('returns checkout shipping options', async () => {
    mockGetDeliveryOptions.mockResolvedValue([
      {
        id: 'opt_1',
        name: 'Home delivery',
        deliveryType: 'home',
      },
    ]);

    const req: any = {
      query: {
        productId: 'product-1',
        servicePointId: '12345678',
        country: 'GB',
        postalCode: 'SW1A 1AA',
      },
    };
    const res = createResponse();

    await getCheckoutShippingOptions(req, res);

    expect(mockGetDeliveryOptions).toHaveBeenCalledWith({
      servicePointId: '12345678',
      country: 'GB',
      postalCode: 'SW1A 1AA',
      weightGrams: 2000,
      isReturn: undefined,
      carrier: 'inpost_gb',
    });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        data: {
          shippingMethods: [
            expect.objectContaining({
              id: 'opt_1',
            }),
          ],
        },
      }),
    );
  });

  it('returns pickup points', async () => {
    mockGetPickupPoints.mockResolvedValue([
      {
        id: 'sp_1',
        name: 'Locker A',
      },
    ]);

    const req: any = {
      query: {
        country: 'GB',
        address: 'SW1A 1AA',
      },
    };
    const res = createResponse();

    await getPickupPoints(req, res);

    expect(mockGetPickupPoints).toHaveBeenCalledWith({
      country: 'GB',
      address: 'SW1A 1AA',
      radius: undefined,
      carrier: 'inpost_gb',
    });
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('acknowledges Sendcloud integration events without a parcel', async () => {
    const req: any = {
      body: {
        action: 'integration_updated',
        timestamp: 1793049749154,
        integration: {
          id: 562479,
          system: 'api',
        },
      },
    };
    const res = createResponse();

    await handleSendcloudWebhook(req, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ received: true });
    expect(mockApplyTrackingEvent).not.toHaveBeenCalled();
    expect(mockUpdateOrder).not.toHaveBeenCalled();
  });

  it('does not resend delivered email when it was already sent', async () => {
    mockGetShipmentBySendcloudId.mockResolvedValue({
      id: 'shipment-1',
      orderId: 'order-1',
      status: 'announced',
    });
    mockGetOrderById.mockResolvedValue({
      id: 'order-1',
      userId: 'user-1',
      email: 'buyer@example.com',
      productName: 'Winter Coat',
      buyerDeliveryEmailSentAt: new Date(),
    });

    const req: any = {
      body: {
        action: 'parcel_status_changed',
        parcel: {
          id: 123,
          status: {
            message: 'Delivered',
          },
        },
      },
    };
    const res = createResponse();

    await handleSendcloudWebhook(req, res);

    expect(mockSendBuyerDeliveredEmail).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it.each([
    ['Driver en route', 'out_for_delivery', 'shipment_out_for_delivery'],
    ['Delivered', 'delivered', 'shipment_delivered'],
    ['Delivery delayed', 'exception', 'shipment_exception'],
  ])('sends a push notification for %s', async (message, status, event) => {
    mockGetShipmentBySendcloudId.mockResolvedValue({
      id: 'shipment-1',
      orderId: 'order-1',
      status: 'announced',
    });
    mockGetOrderById.mockResolvedValue({
      id: 'order-1',
      userId: 'user-1',
      email: 'buyer@example.com',
      productName: 'Winter Coat',
    });

    await handleSendcloudWebhook({
      body: {
        action: 'parcel_status_changed',
        parcel: { id: 123, status: { message } },
      },
    } as any, createResponse());

    expect(mockSendPushNotificationSafely).toHaveBeenCalledWith(
      event,
      expect.objectContaining({
        userId: 'user-1',
        orderId: 'order-1',
        shipmentId: 'shipment-1',
      }),
    );
  });

  it('tracks pickup collection and notifies the buyer to confirm receipt', async () => {
    mockGetShipmentBySendcloudId.mockResolvedValue({
      id: 'shipment-1',
      orderId: 'order-1',
      deliveryType: 'pickup_point',
      status: 'delivered',
    });
    mockGetOrderById.mockResolvedValue({
      id: 'order-1',
      userId: 'user-1',
      email: 'buyer@example.com',
      productId: 'product-1',
      productName: 'Winter Coat',
      deliveryType: 'pickup_point',
    });

    await handleSendcloudWebhook({
      body: {
        action: 'parcel_status_changed',
        parcel: {
          id: 123,
          status: { message: 'Shipment collected by customer' },
        },
      },
    } as any, createResponse());

    expect(mockApplyTrackingEvent).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'shipment-1' }),
      expect.objectContaining({
        status: 'delivered',
        pickupStatus: 'collected',
      }),
      expect.objectContaining({ status: 'delivered' }),
      null,
    );
    expect(mockSendPushNotificationSafely).toHaveBeenCalledWith(
      'pickup_collected',
      expect.objectContaining({
        userId: 'user-1',
        orderId: 'order-1',
        shipmentId: 'shipment-1',
      }),
    );
    expect(mockSendBuyerDeliveredEmail).not.toHaveBeenCalled();
  });

  it('sends a collection-ready notification when a pickup parcel reaches the pickup point', async () => {
    mockGetShipmentBySendcloudId.mockResolvedValue({
      id: 'shipment-1',
      orderId: 'order-1',
      deliveryType: 'pickup_point',
      status: 'out_for_delivery',
    });
    mockGetOrderById.mockResolvedValue({
      id: 'order-1',
      userId: 'user-1',
      productName: 'Winter Coat',
      deliveryType: 'pickup_point',
    });

    await handleSendcloudWebhook({
      body: {
        action: 'parcel_status_changed',
        parcel: {
          id: 123,
          status: { message: 'Delivered to pickup point' },
        },
      },
    } as any, createResponse());

    expect(mockApplyTrackingEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ pickupStatus: 'awaiting_collection' }),
      expect.anything(),
      null,
    );
    expect(mockSendPushNotificationSafely).toHaveBeenCalledWith(
      'pickup_ready_for_collection',
      expect.objectContaining({ orderId: 'order-1' }),
    );
    expect(mockSchedulePickupCollectionReminders).toHaveBeenCalledWith(
      'order-1',
      'shipment-1',
      expect.any(Date),
    );
    expect(mockSendBuyerDeliveredEmail).not.toHaveBeenCalled();
  });
});
