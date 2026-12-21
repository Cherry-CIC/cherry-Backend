const mockCreatePaymentIntentForUser = jest.fn();
const mockGetUserById = jest.fn();
const mockGetProductById = jest.fn();
const mockGetPostageSizeById = jest.fn();
const mockGetDeliveryOptions = jest.fn();
const mockRetrievePaymentIntent = jest.fn();
const mockCreatePendingOrder = jest.fn();
const mockAttachPaymentIntent = jest.fn();
const mockReleasePendingOrder = jest.fn();
const mockFinalizePendingOrder = jest.fn();
const mockRecordCheckoutRefund = jest.fn();
const mockGetCheckoutRefundId = jest.fn();
const mockCreateRefund = jest.fn();
const mockRetrieveRefund = jest.fn();
const mockListRefunds = jest.fn();
const mockProcessPaidOrder = jest.fn();

jest.mock('../../notifications/services/NotificationEventService', () => ({
  sendNotificationEventSafely: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../PaymentRepository', () => ({
  PaymentRepository: jest.fn().mockImplementation(() => ({
    createPaymentIntentForUser: mockCreatePaymentIntentForUser,
  })),
}));

jest.mock('../../../shared/config/checkoutConfig', () => ({
  calculateSecurityFeePence: (productAmountPence: number) =>
    Math.round(productAmountPence * 0.1),
}));

jest.mock('../../auth/repositories/UserRepository', () => ({
  UserRepository: jest.fn().mockImplementation(() => ({
    getById: mockGetUserById,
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

jest.mock('../../shipping/services/CheckoutShippingService', () => ({
  CheckoutShippingService: jest.fn().mockImplementation(() => ({
    getDeliveryOptions: mockGetDeliveryOptions,
  })),
}));

jest.mock('../../../shared/config/stripeConfig', () => ({
  stripe: {
    paymentIntents: {
      retrieve: mockRetrievePaymentIntent,
    },
    refunds: {
      create: mockCreateRefund,
      retrieve: mockRetrieveRefund,
      list: mockListRefunds,
    },
  },
}));

jest.mock('../../order/repositories/OrderRepository', () => ({
  OrderRepository: jest.fn().mockImplementation(() => ({
    createPendingOrder: mockCreatePendingOrder,
    attachPaymentIntent: mockAttachPaymentIntent,
    releasePendingOrder: mockReleasePendingOrder,
    finalizePendingOrder: mockFinalizePendingOrder,
    getCheckoutRefundId: mockGetCheckoutRefundId,
    recordCheckoutRefund: mockRecordCheckoutRefund,
  })),
  PendingOrderUnavailableError: class PendingOrderUnavailableError extends Error {
    constructor(public readonly reason: string) {
      super(reason);
    }
  },
  PaymentOrderMismatchError: class PaymentOrderMismatchError extends Error {},
  FulfillmentJobBusyError: class FulfillmentJobBusyError extends Error {},
}));

jest.mock('../../../shared/config/sendcloudConfig', () => ({
  sendcloudConfig: {
    enforcedCarrier: 'inpost_gb',
  },
}));

jest.mock('../../order/services/OrderFulfillmentService', () => ({
  OrderFulfillmentService: jest.fn().mockImplementation(() => ({
    processPaidOrder: mockProcessPaidOrder,
  })),
}));

import { sendNotificationEventSafely } from '../../notifications/services/NotificationEventService';
import type Stripe from 'stripe';
import { PaymentService } from '../services/PaymentService';
import { PendingOrderUnavailableError } from '../../order/repositories/OrderRepository';

describe('PaymentService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetUserById.mockResolvedValue({
      id: 'user-1',
      email: 'buyer@example.com',
    });
    mockGetProductById.mockResolvedValue({
      id: 'product-1',
      price: 25,
      number: 1,
      postageSize: 'postage-size-1',
      userId: 'seller-1',
      charityId: 'charity-1',
    });
    mockGetPostageSizeById.mockResolvedValue({
      id: 'postage-size-1',
      weight: 2000,
    });
    mockGetDeliveryOptions.mockResolvedValue([
      {
        id: '3747',
        name: 'InPost locker',
        pricePence: 399,
        currency: 'GBP',
      },
    ]);
    mockCreatePaymentIntentForUser.mockResolvedValue({
      paymentIntentId: 'pi_123',
      clientSecret: 'secret',
    });
    mockCreatePendingOrder.mockResolvedValue({ id: 'order-1' });
    mockAttachPaymentIntent.mockResolvedValue(undefined);
    mockReleasePendingOrder.mockResolvedValue(undefined);
    mockFinalizePendingOrder.mockResolvedValue(undefined);
    mockGetCheckoutRefundId.mockResolvedValue(undefined);
    mockRecordCheckoutRefund.mockResolvedValue({ status: 'refunded' });
    mockProcessPaidOrder.mockResolvedValue({ completed: true });
  });

  it('calculates the total from trusted product and shipping data', async () => {
    const service = new PaymentService();

    const result = await service.createPaymentIntentForUserByUid(
      'user-1',
      'allocated-order-id',
      {
        productId: 'product-1',
        shippingMethodId: '3747',
        pickupPointId: '13127548',
        country: 'GB',
        postalCode: 'SE18 4QH',
        shipping: {
          address: {
            line1: '1 Example Street',
            city: 'London',
            postal_code: 'SE18 4QH',
            country: 'GB',
          },
          name: 'Customer',
          telephone: '07123456789',
        },
        pickupPoint: {
          id: '13127548',
          name: 'Locker',
          addressLine1: '2 Example Street',
          city: 'London',
          postalCode: 'SE18 4QH',
          country: 'GB',
          carrier: 'inpost_gb',
        },
      },
    );

    expect(mockCreatePaymentIntentForUser).toHaveBeenCalledWith(
      'buyer@example.com',
      3149,
      expect.objectContaining({
        firebaseUid: 'user-1',
        orderId: 'allocated-order-id',
        sellerId: 'seller-1',
        charityId: 'charity-1',
        productId: 'product-1',
        productAmount: '2500',
        shippingFee: '399',
        securityFee: '250',
        totalAmount: '3149',
      }),
    );
    expect(mockCreatePendingOrder).toHaveBeenCalledWith(
      'allocated-order-id',
      expect.objectContaining({
        userId: 'user-1',
        sellerId: 'seller-1',
        charityId: 'charity-1',
        productAmount: 2500,
        totalAmount: 3149,
      }),
    );
    expect(result).toEqual(
      expect.objectContaining({
        productAmount: 2500,
        shippingFee: 399,
        securityFee: 250,
        totalAmount: 3149,
        currency: 'GBP',
        orderId: 'allocated-order-id',
      }),
    );
  });

  it('verifies a succeeded PaymentIntent and parses trusted metadata', async () => {
    mockRetrievePaymentIntent.mockResolvedValue({
      id: 'pi_123',
      status: 'succeeded',
      currency: 'gbp',
      amount: 3149,
      metadata: {
        firebaseUid: 'user-1',
        orderId: 'order-1',
        sellerId: 'seller-1',
        charityId: 'charity-1',
        productId: 'product-1',
        shippingMethodId: '3747',
        shippingMethodName: 'InPost locker',
        pickupPointId: '13127548',
        destinationCountry: 'GB',
        destinationPostalCode: 'SE18 4QH',
        shippingCarrier: 'inpost_gb',
        shippingWeight: '2000',
        productAmount: '2500',
        shippingFee: '399',
        securityFee: '250',
        totalAmount: '3149',
      },
    });

    const service = new PaymentService();
    const result = await service.verifySucceededPaymentIntentForUser(
      'user-1',
      'pi_123',
    );

    expect(result).toEqual(
      expect.objectContaining({
        productId: 'product-1',
        shippingMethodId: '3747',
        shippingWeight: 2000,
        totalAmount: 3149,
      }),
    );
  });

  it('finalizes an order from a succeeded webhook', async () => {
    const succeededIntent = {
      id: 'pi_123',
      status: 'succeeded',
      currency: 'gbp',
      amount: 3149,
      metadata: {
        firebaseUid: 'user-1',
        orderId: 'order-1',
        sellerId: 'seller-1',
        charityId: 'charity-1',
        productId: 'product-1',
        shippingMethodId: '3747',
        shippingMethodName: 'InPost locker',
        pickupPointId: '13127548',
        destinationCountry: 'GB',
        destinationPostalCode: 'SE18 4QH',
        shippingCarrier: 'inpost_gb',
        shippingWeight: '2000',
        productAmount: '2500',
        shippingFee: '399',
        securityFee: '250',
        totalAmount: '3149',
      },
    };
    mockRetrievePaymentIntent.mockResolvedValue(succeededIntent);

    await new PaymentService().handleSucceededPaymentIntent('pi_123');

    expect(mockFinalizePendingOrder).toHaveBeenCalledWith(
      'order-1',
      'pi_123',
      expect.objectContaining({
        userId: 'user-1',
        totalAmount: 3149,
        pickupPointId: '13127548',
      }),
    );
    expect(mockProcessPaidOrder).toHaveBeenCalledWith('order-1');
  });

  it('releases the reserved stock after a canceled PaymentIntent', async () => {
    await new PaymentService().handleCanceledPaymentIntent(
      'pi_123',
      'order-1',
    );

    expect(mockReleasePendingOrder).toHaveBeenCalledWith(
      'order-1',
      'pi_123',
      true,
    );
  });

  const refund = {
    id: 're_1',
    payment_intent: 'pi_123',
    amount: 3149,
    currency: 'gbp',
    status: 'succeeded',
  };

  it('refunds a succeeded payment when its reservation is no longer usable', async () => {
    mockCreateRefund.mockResolvedValue(refund);
    mockRetrievePaymentIntent.mockResolvedValue({
      id: 'pi_123',
      status: 'succeeded',
      currency: 'gbp',
      amount: 3149,
      metadata: {
        firebaseUid: 'user-1',
        orderId: 'order-1',
        sellerId: 'seller-1',
        charityId: 'charity-1',
        productId: 'product-1',
        shippingMethodId: '3747',
        shippingMethodName: 'InPost locker',
        pickupPointId: '13127548',
        destinationCountry: 'GB',
        destinationPostalCode: 'SE18 4QH',
        shippingCarrier: 'inpost_gb',
        shippingWeight: '2000',
        productAmount: '2500',
        shippingFee: '399',
        securityFee: '250',
        totalAmount: '3149',
      },
    });
    mockFinalizePendingOrder.mockRejectedValue(
      new PendingOrderUnavailableError('expired'),
    );

    await new PaymentService().handleSucceededPaymentIntent('pi_123');

    const { stripe } = jest.requireMock('../../../shared/config/stripeConfig');
    expect(stripe.refunds.create).toHaveBeenCalledWith(
      { payment_intent: 'pi_123' },
      { idempotencyKey: 'late-checkout-refund-pi_123' },
    );
    expect(mockRecordCheckoutRefund).toHaveBeenCalledWith(
      'order-1',
      'pi_123',
      refund,
    );
    expect(mockProcessPaidOrder).not.toHaveBeenCalled();
  });

  const payment = {
    orderId: 'order-1',
    paymentIntentId: 'pi_123',
    totalAmount: 3149,
  };

  it('retrieves a previous refund on retry without requesting a second one', async () => {
    mockGetCheckoutRefundId.mockResolvedValue('re_1');
    mockRetrieveRefund.mockResolvedValue(refund);

    await expect(
      new PaymentService().refundUnavailablePayment(payment),
    ).resolves.toBe('refunded');

    expect(mockRetrieveRefund).toHaveBeenCalledWith('re_1');
    expect(mockCreateRefund).not.toHaveBeenCalled();
    expect(mockListRefunds).not.toHaveBeenCalled();
    expect(sendNotificationEventSafely).not.toHaveBeenCalled();
  });

  const alreadyRefunded = Object.assign(new Error('already refunded'), {
    code: 'charge_already_refunded',
  });

  it('recovers a full refund after the original database write was lost', async () => {
    const service = new PaymentService();
    mockCreateRefund
      .mockResolvedValueOnce(refund)
      .mockRejectedValueOnce(alreadyRefunded);
    mockRecordCheckoutRefund.mockRejectedValueOnce(new Error('write failed'));
    mockListRefunds.mockResolvedValueOnce({ data: [refund], has_more: false });

    await expect(service.refundUnavailablePayment(payment)).rejects.toThrow(
      'write failed',
    );
    expect(mockListRefunds).not.toHaveBeenCalled();
    await expect(service.refundUnavailablePayment(payment)).resolves.toBe(
      'refunded',
    );
    expect(mockListRefunds).toHaveBeenCalledWith({
      payment_intent: 'pi_123',
      limit: 2,
    });
    expect(mockRecordCheckoutRefund).toHaveBeenLastCalledWith(
      'order-1',
      'pi_123',
      refund,
    );
  });

  it.each([
    { data: [] },
    { data: [refund, { ...refund, id: 're_2' }] },
    { data: [refund], has_more: true },
    { data: [{ ...refund, status: 'failed' }] },
    { data: [{ ...refund, status: 'canceled' }] },
    { data: [{ ...refund, amount: 1 }] },
    { data: [{ ...refund, currency: 'eur' }] },
    { data: [{ ...refund, payment_intent: 'pi_other' }] },
  ])('rejects ambiguous or invalid refund history %j', async (history) => {
    mockCreateRefund.mockRejectedValueOnce(alreadyRefunded);
    mockListRefunds.mockResolvedValueOnce({ has_more: false, ...history });
    await expect(
      new PaymentService().refundUnavailablePayment(payment),
    ).rejects.toThrow(/already refunded|Expected a full refund/);
    expect(mockRecordCheckoutRefund).not.toHaveBeenCalled();
    expect(sendNotificationEventSafely).not.toHaveBeenCalled();
  });

  it('rejects a different refund ID on retrieval', async () => {
    mockGetCheckoutRefundId.mockResolvedValueOnce('re_other');
    mockRetrieveRefund.mockResolvedValueOnce(refund);
    await expect(
      new PaymentService().refundUnavailablePayment(payment),
    ).rejects.toThrow('Expected a full refund');
    expect(mockRecordCheckoutRefund).not.toHaveBeenCalled();
  });

  it('propagates other Stripe errors without looking up refunds', async () => {
    mockCreateRefund.mockRejectedValueOnce(new Error('network error'));
    await expect(
      new PaymentService().refundUnavailablePayment(payment),
    ).rejects.toThrow('network error');
    expect(mockListRefunds).not.toHaveBeenCalled();
    expect(mockRecordCheckoutRefund).not.toHaveBeenCalled();
  });

  it('notifies once on confirmation and never issues a refund from an update', async () => {
    const service = new PaymentService();
    const notification = { orderId: 'order-1', userId: 'user-1' };
    mockRecordCheckoutRefund.mockResolvedValueOnce({
      status: 'refunded',
      notification,
    });
    const update = {
      ...refund,
      payment_intent: { id: 'pi_123' },
    } as Stripe.Refund;
    await service.handleCheckoutRefundUpdate(update);
    await service.handleCheckoutRefundUpdate(update);
    expect(mockRecordCheckoutRefund).toHaveBeenCalledWith(
      undefined,
      'pi_123',
      update,
    );
    expect(sendNotificationEventSafely).toHaveBeenCalledTimes(1);
    expect(sendNotificationEventSafely).toHaveBeenCalledWith(
      'payment_refunded',
      notification,
    );
    expect(mockCreateRefund).not.toHaveBeenCalled();
    expect(mockRetrieveRefund).not.toHaveBeenCalled();
  });

  it.each([
    { amount: 100 },
    { currency: 'eur' },
    { payment_intent: 'pi_other' },
  ])(
    'refuses to record a partial or mismatched refund %j',
    async (overrides) => {
      mockCreateRefund.mockResolvedValue({ ...refund, ...overrides });

      await expect(
        new PaymentService().refundUnavailablePayment(payment),
      ).rejects.toThrow('Expected a full refund');
      expect(mockRecordCheckoutRefund).not.toHaveBeenCalled();
    },
  );
});
