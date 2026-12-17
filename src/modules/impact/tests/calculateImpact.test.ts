import { Order } from '../../order/model/Order';
import {
  amountRaised,
  calculateImpact,
  countsTowardsImpact,
} from '../services/calculateImpact';

// Makes a pretend order for testing. Every order needs lots of fields,
// so we fill in sensible defaults and only change the ones a test cares about.
const makeOrder = (changes: Partial<Order>): Order => ({
  id: 'order-1',
  userId: 'buyer-1',
  sellerId: 'seller-1',
  charityId: 'wateraid',
  email: 'test@example.com',
  productAmount: 1000,
  shippingFee: 399,
  securityFee: 250,
  totalAmount: 1649,
  currency: 'GBP',
  productId: 'product-1',
  productName: 'Test jumper',
  deliveryType: 'pickup_point',
  shippingOptionId: 'option-1',
  shippingOptionName: 'InPost locker',
  shippingCarrier: 'inpost_gb',
  shippingWeight: 500,
  shipping: {
    address: { line1: '1 Test Street', city: 'London', postal_code: 'E1 1AA', country: 'GB' },
    name: 'Test Buyer',
    telephone: '00000000000',
  },
  pickupPoint: {
    id: 'point-1',
    name: 'Test locker',
    addressLine1: '1 Test Street',
    city: 'London',
    postalCode: 'E1 1AA',
    country: 'GB',
  },
  paymentStatus: 'succeeded',
  status: 'delivered',
  buyerConfirmedReceived: true,
  shipmentStatus: 'pending',
  createdAt: new Date('2026-11-01'),
  ...changes,
});

describe('calculateImpact', () => {
  it('works out bought, sold and total amounts for each charity', () => {
    const orders = [
      makeOrder({ id: '1', userId: 'A', sellerId: 'B', charityId: 'wateraid', productAmount: 2500 }),
      makeOrder({ id: '2', userId: 'A', sellerId: 'C', charityId: 'wwf', productAmount: 1000 }),
      makeOrder({ id: '3', userId: 'D', sellerId: 'A', charityId: 'wateraid', productAmount: 1200 }),
      makeOrder({ id: '4', userId: 'A', sellerId: 'B', charityId: 'wwf', productAmount: 800, paymentStatus: 'refunded' }),
    ];

    const result = calculateImpact(orders, 'A');

    expect(result.bought).toEqual({
      total: 3500,
      byCharity: [
        { charityId: 'wateraid', amount: 2500 },
        { charityId: 'wwf', amount: 1000 },
      ],
    });
    expect(result.sold).toEqual({
      total: 1200,
      byCharity: [{ charityId: 'wateraid', amount: 1200 }],
    });
    expect(result.total).toEqual({
      total: 4700,
      byCharity: [
        { charityId: 'wateraid', amount: 3700 },
        { charityId: 'wwf', amount: 1000 },
      ],
    });
  });

  it('gives zero for a user with no orders', () => {
    const result = calculateImpact([], 'A');

    expect(result.total).toEqual({ total: 0, byCharity: [] });
    expect(result.bought).toEqual({ total: 0, byCharity: [] });
    expect(result.sold).toEqual({ total: 0, byCharity: [] });
  });

  it('ignores orders that belong to other people', () => {
    const orders = [makeOrder({ userId: 'X', sellerId: 'Y', productAmount: 5000 })];

    expect(calculateImpact(orders, 'A').total.total).toBe(0);
  });

  it('counts a self-purchase order only once in the combined total', () => {
    const selfOrder = makeOrder({
      id: 'self-order-1',
      userId: 'A',
      sellerId: 'A',
      charityId: 'wateraid',
      productAmount: 1000,
    });

    const result = calculateImpact([selfOrder, selfOrder], 'A');

    expect(result.bought).toEqual({
      total: 1000,
      byCharity: [{ charityId: 'wateraid', amount: 1000 }],
    });
    expect(result.sold).toEqual({
      total: 1000,
      byCharity: [{ charityId: 'wateraid', amount: 1000 }],
    });
    expect(result.total).toEqual({
      total: 1000,
      byCharity: [{ charityId: 'wateraid', amount: 1000 }],
    });
  });

  it('skips orders with invalid amounts or missing charityId without producing NaN', () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const orders = [
      makeOrder({ id: 'valid-1', userId: 'A', sellerId: 'B', charityId: 'wateraid', productAmount: 1500 }),
      makeOrder({
        id: 'bad-amount',
        userId: 'A',
        sellerId: 'B',
        charityId: 'wateraid',
        productAmount: undefined as unknown as number,
      }),
      makeOrder({
        id: 'negative-amount',
        userId: 'A',
        sellerId: 'B',
        charityId: 'wateraid',
        productAmount: -500,
      }),
      makeOrder({
        id: 'missing-charity',
        userId: 'A',
        sellerId: 'B',
        charityId: '   ',
        productAmount: 2000,
      }),
    ];

    const result = calculateImpact(orders, 'A');

    expect(result.total).toEqual({
      total: 1500,
      byCharity: [{ charityId: 'wateraid', amount: 1500 }],
    });
    expect(warnSpy).toHaveBeenCalledWith('Skipping order with invalid impact fields', {
      orderId: 'bad-amount',
    });
    expect(warnSpy).toHaveBeenCalledWith('Skipping order with invalid impact fields', {
      orderId: 'missing-charity',
    });
    warnSpy.mockRestore();
  });
});

describe('countsTowardsImpact', () => {
  it('counts paid orders the buyer has confirmed receiving', () => {
    expect(countsTowardsImpact(makeOrder({}))).toBe(true);
  });

  it('does not count orders the buyer has not confirmed yet', () => {
    expect(countsTowardsImpact(makeOrder({ buyerConfirmedReceived: false }))).toBe(false);
    expect(countsTowardsImpact(makeOrder({ buyerConfirmedReceived: undefined, status: 'shipped' }))).toBe(false);
  });

  it('does not count disputed orders, including resolved disputes without outcome metadata', () => {
    expect(countsTowardsImpact(makeOrder({ buyerDisputeStatus: 'raised' }))).toBe(false);
    expect(countsTowardsImpact(makeOrder({ buyerDisputeStatus: 'in_progress' }))).toBe(false);
    expect(countsTowardsImpact(makeOrder({ buyerDisputeStatus: 'resolved' }))).toBe(false);
  });

  it('does not count refunded or failed payments', () => {
    expect(countsTowardsImpact(makeOrder({ paymentStatus: 'refunded' }))).toBe(false);
    expect(countsTowardsImpact(makeOrder({ paymentStatus: 'failed' }))).toBe(false);
  });
});

describe('amountRaised', () => {
  it('uses charityProceeds when it is recorded', () => {
    expect(amountRaised(makeOrder({ productAmount: 1000, charityProceeds: 1000 }))).toBe(1000);
  });

  it('falls back to productAmount on older orders without charityProceeds', () => {
    expect(amountRaised(makeOrder({ productAmount: 1500 }))).toBe(1500);
  });
});