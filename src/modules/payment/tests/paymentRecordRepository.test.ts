import { createFakeFirestore } from './helpers/fakeFirestore';

const fake = createFakeFirestore();

jest.mock('../../../shared/config/firebaseConfig', () => ({
  get firestore() {
    return fake.firestore;
  },
}));

import { PaymentRecordRepository } from '../repositories/PaymentRecordRepository';
import { PaymentRecordInput } from '../model/PaymentRecord';
import { OrderRepository } from '../../order/repositories/OrderRepository';

const paidInput = (
  overrides: Partial<PaymentRecordInput> = {},
): PaymentRecordInput => ({
  paymentIntentId: 'pi_123',
  status: 'paid',
  flagReason: null,
  firebaseUid: 'buyer-1',
  productId: 'product-1',
  amount: 3149,
  currency: 'gbp',
  productAmount: 2500,
  shippingFee: 399,
  securityFee: 250,
  charityProceeds: 2500,
  stripeFee: 95,
  cherryRevenue: 155,
  stripeChargeId: 'ch_123',
  stripeBalanceTransactionId: 'txn_123',
  paidAt: new Date('2026-10-05T10:00:00Z'),
  lastStripeEventId: 'evt_1',
  ...overrides,
});

describe('PaymentRecordRepository.recordPayment', () => {
  const repo = new PaymentRecordRepository();
  const orders = new OrderRepository();
  const refund = { id: 're_1', amount: 3149, currency: 'gbp', status: 'succeeded' };

  beforeEach(() => fake.store.clear());

  it('does not restore charity proceeds when payment success arrives after a refund', async () => {
    fake.store.set('orders/order-1', {
      status: 'expired',
      paymentIntentId: 'pi_123',
    });
    await orders.recordCheckoutRefund('order-1', 'pi_123', refund);
    expect(fake.store.get('payments/pi_123')).toMatchObject({
      stripeRefundId: 're_1',
      orderId: 'order-1',
      status: 'refunded',
      charityProceeds: 0,
    });

    await repo.recordPayment(paidInput());
    await expect(
      repo.recordPayment(paidInput({ lastStripeEventId: 'evt_2' })),
    ).resolves.toMatchObject({
      orderId: 'order-1',
      refund: { status: 'refunded', flagReason: null },
    });

    expect(fake.store.get('payments/pi_123')).toMatchObject({
      status: 'refunded',
      orderId: 'order-1',
      charityProceeds: 0,
      cherryRevenue: null,
      stripeRefundId: 're_1',
      stripeChargeId: 'ch_123',
      stripeFee: 95,
      amount: 3149,
    });
    expect(fake.store.get('orders/order-1')).toMatchObject({
      stripeFee: 95,
      charityProceeds: 0,
      cherryRevenue: null,
    });
    expect(fake.store.has('order_payment_intents/pi_123')).toBe(false);
  });

  it('corrects an unlinked paid record and preserves the refund on later invalid events', async () => {
    fake.store.set('orders/order-1', {
      status: 'failed',
      paymentIntentId: 'pi_123',
    });
    await repo.recordPayment(paidInput());
    await orders.recordCheckoutRefund('order-1', 'pi_123', refund);
    const saved = fake.store.get('payments/pi_123')!;
    expect(saved).toMatchObject({
      status: 'refunded',
      orderId: 'order-1',
      charityProceeds: 0,
      stripeFee: 95,
      amount: 3149,
    });
    expect(fake.store.get('orders/order-1')).toMatchObject({
      paymentStatus: 'refunded',
      refundedAt: saved.refundedAt,
      stripeFee: 95,
      charityProceeds: 0,
    });
    await repo.recordPayment(
      paidInput({ status: 'flagged', amount: 1, productAmount: null }),
    );
    await orders.recordCheckoutRefund('order-1', 'pi_123', refund);
    expect(fake.store.get('payments/pi_123')).toEqual(saved);
  });

  it.each(['pending', 'requires_action', 'failed', 'canceled', null])(
    'excludes a %s refund from proceeds without claiming completion',
    async (status) => {
      fake.store.set('orders/order-1', {
        status: 'expired',
        paymentIntentId: 'pi_123',
      });
      const pending = { ...refund, status };
      await expect(
        orders.recordCheckoutRefund('order-1', 'pi_123', pending),
      ).resolves.toEqual({
        status: status === 'failed' || status === 'canceled' ? 'failed' : 'pending',
      });
      await repo.recordPayment(paidInput());
      expect(fake.store.get('payments/pi_123')).toMatchObject({
        status: 'flagged',
        charityProceeds: 0,
      });
      expect(fake.store.get('orders/order-1')!.paymentStatus).not.toBe(
        'refunded',
      );
      expect(fake.store.get('payments/pi_123')!.refundedAt).toBeUndefined();
    },
  );

  it('keeps the latest outcome across delayed and repeated refund responses', async () => {
    fake.store.set('orders/order-1', {
      status: 'expired',
      paymentIntentId: 'pi_123',
    });
    await expect(
      orders.recordCheckoutRefund('order-1', 'pi_123', {
        ...refund,
        status: 'pending',
      }),
    ).resolves.toEqual({ status: 'pending' });
    const update = (status: string) =>
      orders.recordCheckoutRefund(undefined, 'pi_123', { ...refund, status });
    await expect(update('succeeded')).resolves.toMatchObject({
      status: 'refunded',
      notification: { orderId: 'order-1' },
    });
    await expect(update('succeeded')).resolves.toEqual({ status: 'refunded' });
    await expect(update('pending')).resolves.toEqual({ status: 'refunded' });
    await expect(update('failed')).resolves.toEqual({ status: 'failed' });
    await expect(update('succeeded')).resolves.toEqual({ status: 'failed' });
    await repo.recordPayment(paidInput());
    expect(fake.store.get('payments/pi_123')).toMatchObject({
      status: 'flagged',
      stripeRefundStatus: 'failed',
      charityProceeds: 0,
    });
    expect(fake.store.get('orders/order-1')!.paymentStatus).not.toBe(
      'refunded',
    );
  });

  it('ignores updates without an exact recorded checkout refund', async () => {
    await expect(
      orders.recordCheckoutRefund(undefined, 'pi_123', refund),
    ).resolves.toEqual({ status: 'ignored' });
    expect(fake.store.size).toBe(0);
    fake.store.set('orders/order-1', {
      status: 'expired',
      paymentIntentId: 'pi_123',
    });
    await orders.recordCheckoutRefund('order-1', 'pi_123', refund);
    const saved = new Map(fake.store);
    for (const change of [
      { id: 're_other' },
      { amount: 100 },
      { currency: 'usd' },
    ]) {
      await expect(
        orders.recordCheckoutRefund(undefined, 'pi_123', {
          ...refund,
          status: 'failed',
          ...change,
        }),
      ).resolves.toEqual({ status: 'ignored' });
    }
    expect(fake.store).toEqual(saved);
  });

  it('does not copy the Stripe fee to an unrelated order', async () => {
    fake.store.set('orders/order-1', {
      status: 'expired',
      paymentIntentId: 'pi_123',
    });
    await orders.recordCheckoutRefund('order-1', 'pi_123', refund);
    fake.store.set('orders/order-1', { paymentIntentId: 'pi_other' });
    await repo.recordPayment(paidInput());
    expect(fake.store.get('orders/order-1')).toEqual({
      paymentIntentId: 'pi_other',
    });
  });

  it('never overwrites another order or refunds a completed sale', async () => {
    const order = {
      status: 'paid',
      paymentIntentId: 'pi_123',
      charityProceeds: 2500,
    };
    fake.store.set('orders/order-1', order);
    await expect(
      orders.recordCheckoutRefund('order-1', 'pi_123', refund),
    ).rejects.toThrow();
    expect(fake.store.has('payments/pi_123')).toBe(false);
    expect(fake.store.get('orders/order-1')).toEqual(order);
    fake.store.set('orders/order-1', { ...order, status: 'expired' });
    fake.store.set('payments/pi_123', { orderId: 'order-2' });
    await expect(
      orders.recordCheckoutRefund('order-1', 'pi_123', refund),
    ).rejects.toThrow();
    expect(fake.store.get('payments/pi_123')).toEqual({ orderId: 'order-2' });
    expect(fake.store.get('orders/order-1')!.charityProceeds).toBe(2500);
  });

  it('stores a paid payment with no order yet', async () => {
    const result = await repo.recordPayment(paidInput());

    expect(result).toEqual({ orderId: null, keptExistingPaid: false });
    expect(fake.store.get('payments/pi_123')).toMatchObject({
      status: 'paid',
      orderId: null,
      stripeChargeId: 'ch_123',
      stripeBalanceTransactionId: 'txn_123',
    });
  });

  it('links the audit record to an order that already exists', async () => {
    fake.store.set('order_payment_intents/pi_123', { orderId: 'order-1' });
    fake.store.set('orders/order-1', { status: 'shipment_created' });

    const result = await repo.recordPayment(paidInput());

    expect(result.orderId).toBe('order-1');
    expect(fake.store.get('payments/pi_123')!.orderId).toBe('order-1');
    expect(fake.store.get('orders/order-1')).toEqual({
      status: 'shipment_created',
      charityProceeds: 2500,
      stripeFee: 95,
      cherryRevenue: 155,
    });
  });

  it('is safe when Stripe retries the same event', async () => {
    await repo.recordPayment(paidInput());
    const first = fake.store.get('payments/pi_123')!;

    await repo.recordPayment(paidInput());

    expect(fake.store.get('payments/pi_123')).toMatchObject({
      status: 'paid',
      firstReceivedAt: first.firstReceivedAt,
    });
    expect(fake.store.size).toBe(1);
  });

  it('keeps saved Stripe IDs when a retry arrives without them', async () => {
    fake.store.set('order_payment_intents/pi_123', { orderId: 'order-1' });
    fake.store.set('orders/order-1', { status: 'paid' });
    await repo.recordPayment(paidInput());

    await repo.recordPayment(
      paidInput({
        stripeChargeId: null,
        stripeBalanceTransactionId: null,
        lastStripeEventId: 'evt_2',
      }),
    );

    expect(fake.store.get('payments/pi_123')).toMatchObject({
      stripeChargeId: 'ch_123',
      stripeBalanceTransactionId: 'txn_123',
    });
    expect(fake.store.get('orders/order-1')).toEqual({
      status: 'paid',
      charityProceeds: 2500,
      stripeFee: 95,
      cherryRevenue: 155,
    });
  });

  it('never downgrades a paid payment to flagged', async () => {
    await repo.recordPayment(paidInput());

    const result = await repo.recordPayment(
      paidInput({
        status: 'flagged',
        flagReason: 'Payment amount does not match order amount',
        lastStripeEventId: 'evt_2',
      }),
    );

    expect(result.keptExistingPaid).toBe(true);
    expect(fake.store.get('payments/pi_123')).toMatchObject({
      status: 'paid',
      flagReason: null,
      lastStripeEventId: 'evt_1',
    });
  });

  it('does not touch the order for a flagged payment', async () => {
    fake.store.set('order_payment_intents/pi_123', { orderId: 'order-1' });
    fake.store.set('orders/order-1', { status: 'paid' });

    await repo.recordPayment(
      paidInput({
        status: 'flagged',
        flagReason: 'Payment currency must be GBP',
      }),
    );

    expect(fake.store.get('payments/pi_123')!.status).toBe('flagged');
    expect(fake.store.get('orders/order-1')).toEqual({ status: 'paid' });
  });

  it('skips the order update when the lock points at a missing order', async () => {
    fake.store.set('order_payment_intents/pi_123', { orderId: 'gone' });

    await expect(repo.recordPayment(paidInput())).resolves.toMatchObject({
      orderId: 'gone',
    });
    expect(fake.store.has('orders/gone')).toBe(false);
  });
});
