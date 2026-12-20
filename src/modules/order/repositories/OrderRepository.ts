import { firestore } from '../../../shared/config/firebaseConfig';
import { FieldValue } from 'firebase-admin/firestore';
import { gbpToPence } from '../../../shared/utils/money';
import { FulfillmentJob } from '../model/FulfillmentJob';
import { Order } from '../model/Order';
import { reserveCharityRequest } from '../../charities/repositories/charityRequests';

const PAYMENT_RESERVATION_MS = 15 * 60 * 1000;
const FULFILLMENT_LEASE_MS = 10 * 60 * 1000;

export class PendingOrderUnavailableError extends Error {
  constructor(
    public readonly reason: 'expired' | 'unavailable' | 'not_payable',
  ) {
    super(`Pending order cannot be finalized: ${reason}`);
    this.name = 'PendingOrderUnavailableError';
  }
}

export class FulfillmentJobBusyError extends Error {
  constructor(orderId: string) {
    super(`Fulfillment job for order ${orderId} is already being processed`);
    this.name = 'FulfillmentJobBusyError';
  }
}

export class PaymentOrderMismatchError extends Error {
  constructor() {
    super('Pending order does not match verified payment');
    this.name = 'PaymentOrderMismatchError';
  }
}

const removeUndefinedValues = <T extends Record<string, unknown>>(
  value: T,
): T =>
  Object.fromEntries(
    Object.entries(value).filter(([, entryValue]) => entryValue !== undefined),
  ) as T;

export type CreatePendingOrderInput = Pick<
  Order,
  | 'userId'
  | 'sellerId'
  | 'charityId'
  | 'charityRequestId'
  | 'email'
  | 'productAmount'
  | 'shippingFee'
  | 'shippingNetFee'
  | 'shippingVatAmount'
  | 'shippingVatRate'
  | 'securityFee'
  | 'totalAmount'
  | 'currency'
  | 'productId'
  | 'productName'
  | 'deliveryType'
  | 'shippingOptionId'
  | 'shippingOptionName'
  | 'shippingCarrier'
  | 'shippingWeight'
  | 'shipping'
  | 'pickupPoint'
>;

export interface VerifiedOrderPayment {
  userId: string;
  sellerId: string;
  charityId: string;
  productId: string;
  shippingMethodId: string;
  shippingMethodName: string;
  pickupPointId: string;
  destinationCountry: string;
  destinationPostalCode: string;
  shippingCarrier: string;
  shippingWeight: number;
  productAmount: number;
  shippingFee: number;
  shippingNetFee?: number;
  shippingVatAmount?: number;
  shippingVatRate?: number;
  securityFee: number;
  totalAmount: number;
  currency: 'GBP';
}

export class OrderRepository {
  createOrderId(): string {
    return firestore.collection('orders').doc().id;
  }

  async createPendingOrder(
    orderId: string,
    input: CreatePendingOrderInput,
  ): Promise<Order> {
    const orderRef = firestore.collection('orders').doc(orderId);
    const productRef = firestore.collection('products').doc(input.productId);
    const pendingOrdersQuery = firestore
      .collection('orders')
      .where('productId', '==', input.productId)
      .where('status', '==', 'pending_payment');

    return firestore.runTransaction(async (transaction) => {
      const [orderDoc, pendingOrders, productDoc] = await Promise.all([
        transaction.get(orderRef),
        transaction.get(pendingOrdersQuery),
        transaction.get(productRef),
      ]);

      if (orderDoc.exists) {
        throw new Error('Order already exists');
      }
      if (!productDoc.exists) {
        throw new Error('Product not found');
      }

      const productData = productDoc.data()!;
      const quantity =
        typeof productData.number === 'number' ? productData.number : 0;
      if (quantity <= 0 || productData.status !== 'active') {
        throw new Error('Product is not available');
      }

      if (
        typeof productData.price !== 'number' ||
        gbpToPence(productData.price) !== input.productAmount
      ) {
        throw new Error('Product price changed');
      }

      // Resolve the beneficiary in the stock transaction, before any expired
      // reservations are written. Ordinary checkout performs no extra reads.
      const approvedCharity = input.charityRequestId
        ? await reserveCharityRequest(
            transaction,
            input.charityRequestId,
            input,
            productData,
            orderId,
          )
        : undefined;
      const now = new Date();
      let activeReservations = 0;
      pendingOrders.docs.forEach((pendingOrder) => {
        const pendingData = pendingOrder.data();
        const expiresAt = this.toDate(pendingData.paymentExpiresAt);
        if (expiresAt && expiresAt.getTime() > now.getTime()) {
          activeReservations += 1;
        } else {
          transaction.update(pendingOrder.ref, {
            status: 'expired',
            reservationActive: false,
            updatedAt: now,
          });
        }
      });

      if (quantity - activeReservations <= 0) {
        throw new Error('Product is out of stock');
      }

      const paymentExpiresAt = new Date(now.getTime() + PAYMENT_RESERVATION_MS);
      const orderData = removeUndefinedValues({
        ...input,
        ...approvedCharity,
        paymentStatus: 'pending' as const,
        status: 'pending_payment' as const,
        shipmentStatus: 'pending' as const,
        paymentExpiresAt,
        reservationActive: true,
        createdAt: now,
        updatedAt: now,
      });

      transaction.set(orderRef, orderData);
      transaction.update(productRef, {
        checkoutReservationVersion: FieldValue.increment(1),
      });

      return {
        id: orderRef.id,
        ...orderData,
      } as Order;
    });
  }

  async attachPaymentIntent(
    orderId: string,
    paymentIntentId: string,
  ): Promise<void> {
    const orderRef = firestore.collection('orders').doc(orderId);
    await firestore.runTransaction(async (transaction) => {
      const orderDoc = await transaction.get(orderRef);
      if (!orderDoc.exists) {
        throw new Error('Pending order not found');
      }

      const orderData = orderDoc.data()!;
      if (
        orderData.paymentIntentId &&
        orderData.paymentIntentId !== paymentIntentId
      ) {
        throw new Error('Pending order is already linked to another payment');
      }
      if (
        orderData.status !== 'pending_payment' &&
        orderData.paymentIntentId !== paymentIntentId
      ) {
        throw new Error('Pending order is no longer payable');
      }

      transaction.update(orderRef, {
        paymentIntentId,
        updatedAt: new Date(),
      });
    });
  }

  async releasePendingOrder(
    orderId: string,
    paymentIntentId?: string,
    cancelled = false,
  ): Promise<void> {
    const orderRef = firestore.collection('orders').doc(orderId);
    await firestore.runTransaction(async (transaction) => {
      const orderDoc = await transaction.get(orderRef);
      if (!orderDoc.exists) {
        throw new Error('Pending order not found');
      }
      if (orderDoc.data()!.status !== 'pending_payment') {
        return;
      }

      const orderData = orderDoc.data()!;
      if (
        paymentIntentId &&
        orderData.paymentIntentId !== paymentIntentId
      ) {
        throw new Error('PaymentIntent does not match pending order');
      }
      const productRef = firestore
        .collection('products')
        .doc(orderData.productId);
      const productDoc = await transaction.get(productRef);

      transaction.update(orderRef, {
        status: cancelled ? 'cancelled' : 'failed',
        paymentStatus: cancelled ? 'cancelled' : 'failed',
        reservationActive: false,
        updatedAt: new Date(),
      });
      if (productDoc.exists) {
        transaction.update(productRef, {
          checkoutReservationVersion: FieldValue.increment(1),
        });
      }
    });
  }

  async finalizePendingOrder(
    orderId: string,
    paymentIntentId: string,
    payment: VerifiedOrderPayment,
  ): Promise<Order> {
    const orderRef = firestore.collection('orders').doc(orderId);
    const fulfillmentJobRef = firestore
      .collection('order_fulfillment_jobs')
      .doc(orderId);
    const paymentLockRef = firestore
      .collection('order_payment_intents')
      .doc(paymentIntentId);

    const result = await firestore.runTransaction(async (transaction) => {
      const [orderDoc, paymentLock, fulfillmentJobDoc] = await Promise.all([
        transaction.get(orderRef),
        transaction.get(paymentLockRef),
        transaction.get(fulfillmentJobRef),
      ]);

      if (!orderDoc.exists) {
        throw new Error('Pending order not found');
      }

      const orderData = orderDoc.data()!;
      if (orderData.userId !== payment.userId) {
        throw new Error('Order does not belong to the authenticated user');
      }
      if (paymentLock.exists && paymentLock.data()!.orderId === orderId) {
        if (orderData.paymentIntentId !== paymentIntentId) {
          throw new Error('Order is linked to a different payment');
        }
        if (!this.orderMatchesPayment(orderData, payment)) {
          throw new Error('Paid order does not match verified payment');
        }
        if (!fulfillmentJobDoc.exists) {
          transaction.create(
            fulfillmentJobRef,
            this.createFulfillmentJobData(orderId, new Date(), orderData),
          );
        }
        return this.mapToOrder(orderId, orderData);
      }
      if (paymentLock.exists) {
        throw new Error('PaymentIntent has already been used');
      }
      if (
        orderData.paymentIntentId &&
        orderData.paymentIntentId !== paymentIntentId
      ) {
        throw new Error('PaymentIntent does not match pending order');
      }
      if (orderData.status !== 'pending_payment') {
        if (['expired', 'failed', 'cancelled'].includes(orderData.status)) {
          throw new PendingOrderUnavailableError('not_payable');
        }
        throw new Error('Pending order is no longer payable');
      }
      if (fulfillmentJobDoc.exists) {
        throw new Error('Fulfillment job already exists for unpaid order');
      }

      const productRef = firestore
        .collection('products')
        .doc(orderData.productId);
      const productDoc = await transaction.get(productRef);
      if (!this.orderMatchesPayment(orderData, payment)) {
        const now = new Date();
        transaction.update(orderRef, {
          paymentIntentId,
          status: 'failed',
          paymentStatus: 'failed',
          reservationActive: false,
          updatedAt: now,
        });
        if (productDoc.exists) {
          transaction.update(productRef, {
            checkoutReservationVersion: FieldValue.increment(1),
          });
        }
        return 'mismatch' as const;
      }
      const paymentExpiresAt = this.toDate(orderData.paymentExpiresAt);
      if (!paymentExpiresAt || paymentExpiresAt.getTime() <= Date.now()) {
        transaction.update(orderRef, {
          paymentIntentId,
          status: 'expired',
          reservationActive: false,
          updatedAt: new Date(),
        });
        if (productDoc.exists) {
          transaction.update(productRef, {
            checkoutReservationVersion: FieldValue.increment(1),
          });
        }
        return 'expired' as const;
      }

      if (!productDoc.exists || orderData.reservationActive !== true) {
        transaction.update(orderRef, {
          paymentIntentId,
          status: 'failed',
          paymentStatus: 'failed',
          reservationActive: false,
          updatedAt: new Date(),
        });
        return 'unavailable' as const;
      }

      const productData = productDoc.data()!;
      const quantity =
        typeof productData.number === 'number' ? productData.number : 0;
      if (quantity <= 0) {
        transaction.update(orderRef, {
          paymentIntentId,
          status: 'failed',
          paymentStatus: 'failed',
          reservationActive: false,
          updatedAt: new Date(),
        });
        transaction.update(productRef, {
          checkoutReservationVersion: FieldValue.increment(1),
        });
        return 'unavailable' as const;
      }

      const now = new Date();
      transaction.update(orderRef, {
        paymentIntentId,
        paymentStatus: 'succeeded',
        status: 'paid',
        reservationActive: false,
        paidAt: now,
        updatedAt: now,
      });
      transaction.update(productRef, {
        number: quantity - 1,
        status:
          quantity - 1 <= 0
            ? 'sold'
            : typeof productData.status === 'string'
              ? productData.status
              : 'active',
        checkoutReservationVersion: FieldValue.increment(1),
        updatedAt: now,
      });
      transaction.set(paymentLockRef, {
        orderId,
        userId: payment.userId,
        createdAt: now,
      });
      transaction.create(
        fulfillmentJobRef,
        this.createFulfillmentJobData(orderId, now),
      );

      return {
        id: orderId,
        ...orderData,
        paymentIntentId,
        paymentStatus: 'succeeded',
        status: 'paid',
        reservationActive: false,
        paidAt: now,
        updatedAt: now,
      } as Order;
    });

    if (result === 'expired') {
      throw new PendingOrderUnavailableError('expired');
    }
    if (result === 'unavailable') {
      throw new PendingOrderUnavailableError('unavailable');
    }
    if (result === 'mismatch') {
      throw new PaymentOrderMismatchError();
    }
    return result;
  }

  async markPaymentRefunded(
    orderId: string,
    paymentIntentId: string,
  ): Promise<void> {
    const orderRef = firestore.collection('orders').doc(orderId);
    await firestore.runTransaction(async (transaction) => {
      const orderDoc = await transaction.get(orderRef);
      if (!orderDoc.exists) {
        throw new Error('Order not found while recording refund');
      }

      const orderData = orderDoc.data()!;
      if (orderData.paymentIntentId !== paymentIntentId) {
        throw new Error('Refund does not match order payment');
      }
      if (orderData.paymentStatus === 'refunded') {
        return;
      }
      if (!['expired', 'failed', 'cancelled'].includes(orderData.status)) {
        throw new Error('Only unavailable orders can be marked refunded');
      }

      transaction.update(orderRef, {
        paymentStatus: 'refunded',
        refundedAt: new Date(),
        updatedAt: new Date(),
      });
    });
  }

  private orderMatchesPayment(
    order: Record<string, any>,
    payment: VerifiedOrderPayment,
  ): boolean {
    const orderShippingNetFee = order.shippingNetFee ?? order.shippingFee;
    const orderShippingVatAmount = order.shippingVatAmount ?? 0;
    const orderShippingVatRate = order.shippingVatRate ?? 0;
    const paymentShippingNetFee = payment.shippingNetFee ?? payment.shippingFee;
    const paymentShippingVatAmount = payment.shippingVatAmount ?? 0;
    const paymentShippingVatRate = payment.shippingVatRate ?? 0;
    return (
      order.sellerId === payment.sellerId &&
      order.charityId === payment.charityId &&
      order.productId === payment.productId &&
      order.productAmount === payment.productAmount &&
      order.shippingFee === payment.shippingFee &&
      orderShippingNetFee === paymentShippingNetFee &&
      orderShippingVatAmount === paymentShippingVatAmount &&
      orderShippingVatRate === paymentShippingVatRate &&
      order.securityFee === payment.securityFee &&
      order.totalAmount === payment.totalAmount &&
      order.currency === payment.currency &&
      order.shippingOptionId === payment.shippingMethodId &&
      order.shippingOptionName === payment.shippingMethodName &&
      order.shippingWeight === payment.shippingWeight &&
      order.shippingCarrier === payment.shippingCarrier &&
      order.pickupPoint?.id === payment.pickupPointId &&
      String(order.shipping?.address?.country ?? '').toUpperCase() ===
        payment.destinationCountry.toUpperCase() &&
      this.normalizePostalCode(order.shipping?.address?.postal_code ?? '') ===
        this.normalizePostalCode(payment.destinationPostalCode)
    );
  }

  private normalizePostalCode(postalCode: string): string {
    return postalCode.replace(/\s/g, '').toUpperCase();
  }

  async getFulfillmentJob(orderId: string): Promise<FulfillmentJob | null> {
    const jobDoc = await firestore
      .collection('order_fulfillment_jobs')
      .doc(orderId)
      .get();
    if (!jobDoc.exists) {
      return null;
    }
    return {
      orderId,
      ...jobDoc.data(),
    } as FulfillmentJob;
  }

  async claimFulfillmentJob(orderId: string): Promise<'claimed' | 'completed'> {
    const jobRef = firestore
      .collection('order_fulfillment_jobs')
      .doc(orderId);
    return firestore.runTransaction(async (transaction) => {
      const jobDoc = await transaction.get(jobRef);
      if (!jobDoc.exists) {
        throw new Error(`Fulfillment job for order ${orderId} was not found`);
      }

      const job = jobDoc.data()!;
      if (job.status === 'completed') {
        return 'completed';
      }

      const now = new Date();
      const leaseUntil = this.toDate(job.leaseUntil);
      if (job.status === 'processing' && leaseUntil && leaseUntil > now) {
        throw new FulfillmentJobBusyError(orderId);
      }

      transaction.update(jobRef, {
        status: 'processing',
        attempts: (typeof job.attempts === 'number' ? job.attempts : 0) + 1,
        leaseUntil: new Date(now.getTime() + FULFILLMENT_LEASE_MS),
        updatedAt: now,
      });
      return 'claimed';
    });
  }

  async updateFulfillmentJob(
    orderId: string,
    updates: Partial<FulfillmentJob>,
  ): Promise<void> {
    await firestore
      .collection('order_fulfillment_jobs')
      .doc(orderId)
      .update({
        ...updates,
        updatedAt: new Date(),
      });
  }

  async retryFulfillmentJob(orderId: string, error: unknown): Promise<void> {
    await firestore
      .collection('order_fulfillment_jobs')
      .doc(orderId)
      .update({
        status: 'pending',
        leaseUntil: FieldValue.delete(),
        lastError: error instanceof Error ? error.message : String(error),
        updatedAt: new Date(),
      });
  }

  async completeFulfillmentJob(orderId: string): Promise<void> {
    await firestore
      .collection('order_fulfillment_jobs')
      .doc(orderId)
      .update({
        status: 'completed',
        leaseUntil: FieldValue.delete(),
        lastError: null,
        updatedAt: new Date(),
      });
  }

  async getOrderById(id: string): Promise<Order | null> {
    const doc = await firestore.collection('orders').doc(id).get();
    if (!doc.exists) {
      return null;
    }
    return this.mapToOrder(doc.id, doc.data()!);
  }

  async updateOrder(id: string, updates: Partial<Order>): Promise<void> {
    await firestore
      .collection('orders')
      .doc(id)
      .update(removeUndefinedValues(updates as Record<string, unknown>));
  }

  async getAllOrders(): Promise<Order[]> {
    const snapshot = await firestore.collection('orders').get();
    return snapshot.docs.map((doc) => this.mapToOrder(doc.id, doc.data()));
  }

  async getAdminPage(
    limit: number,
    cursor?: string,
  ): Promise<{ items: Order[]; hasMore: boolean; nextCursor: string | null; total: number }> {
    const collection = firestore.collection('orders');
    let query: FirebaseFirestore.Query = collection
      .orderBy('createdAt', 'desc')
      .limit(limit + 1);
    if (cursor) {
      const cursorDoc = await collection.doc(cursor).get();
      if (!cursorDoc.exists) throw new Error('Invalid cursor');
      query = query.startAfter(cursorDoc);
    }
    const [snapshot, countSnapshot] = await Promise.all([
      query.get(),
      collection.count().get(),
    ]);
    const docs = snapshot.docs.slice(0, limit);
    return {
      items: docs.map((doc) => this.mapToOrder(doc.id, doc.data())),
      hasMore: snapshot.docs.length > limit,
      nextCursor: snapshot.docs.length > limit ? docs[docs.length - 1].id : null,
      total: countSnapshot.data().count,
    };
  }

  async getOrdersByUserId(userId: string): Promise<Order[]> {
    const snapshot = await firestore
      .collection('orders')
      .where('userId', '==', userId)
      .get();

    const orders = snapshot.docs.map((doc) =>
      this.mapToOrder(doc.id, doc.data()),
    );

    return orders.sort((a, b) => {
      const aTime = new Date(a.createdAt).getTime();
      const bTime = new Date(b.createdAt).getTime();
      return bTime - aTime;
    });
  }

  private paidOrders(userId: string) {
    return firestore
      .collection('orders')
      .where('userId', '==', userId)
      .where('paymentStatus', '==', 'succeeded');
  }

  // Purchases have equal weight. Sample in Firestore document ID order
  // so the feed needs no date index and includes legacy undated orders.
  async getPurchasedProductIds(
    userId: string,
  ): Promise<{ ids: string[]; hasMore: boolean }> {
    const max = 50;
    const snapshot = await this.paidOrders(userId)
      .select('productId')
      .limit(max + 1)
      .get();

    const productIds = snapshot.docs
      .slice(0, max)
      .map((doc) => doc.get('productId'))
      .filter(
        (productId): productId is string =>
          typeof productId === 'string' &&
          !!productId &&
          !productId.includes('/'),
      );
    return { ids: [...new Set(productIds)], hasMore: snapshot.size > max };
  }

  // For longer histories, check only the listings about to be shown.
  async hasPurchasedProduct(
    userId: string,
    productId: string,
  ): Promise<boolean> {
    const snapshot = await this.paidOrders(userId)
      .where('productId', '==', productId)
      .select()
      .limit(1)
      .get();
    return !snapshot.empty;
  }

  async getOrdersBySellerId(sellerId: string): Promise<Order[]> {
    const snapshot = await firestore
      .collection('orders')
      .where('sellerId', '==', sellerId)
      .get();

    const orders = snapshot.docs.map((doc) =>
      this.mapToOrder(doc.id, doc.data()),
    );

    return orders.sort((a, b) => {
      const aTime = new Date(a.createdAt).getTime();
      const bTime = new Date(b.createdAt).getTime();
      return bTime - aTime;
    });
  }

  async getOrdersByDateRange(startDate: Date, endDate: Date): Promise<Order[]> {
    const snapshot = await firestore
      .collection('orders')
      .where('createdAt', '>=', startDate)
      .where('createdAt', '<=', endDate)
      .orderBy('createdAt', 'desc')
      .get();

    return snapshot.docs.map((doc) => this.mapToOrder(doc.id, doc.data()));
  }

  private createFulfillmentJobData(
    orderId: string,
    now = new Date(),
    orderData?: FirebaseFirestore.DocumentData,
  ) {
    return {
      orderId,
      status: 'pending' as const,
      attempts: 0,
      shipmentCompleted: Boolean(orderData?.shipmentId),
      sellerNotificationCompleted: Boolean(orderData?.sellerSoldEmailSentAt),
      buyerNotificationCompleted: Boolean(
        orderData?.buyerShipmentStartedEmailSentAt,
      ),
      sellerEmailStatus: orderData?.sellerSoldEmailSentAt ? 'sent' : 'pending',
      labelAttachmentStatus: 'pending',
      labelAttachmentError: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  private mapToOrder(id: string, data: FirebaseFirestore.DocumentData): Order {
    return {
      id,
      ...data,
      createdAt: this.toDate(data.createdAt) ?? new Date(data.createdAt),
      paymentExpiresAt: this.toDate(data.paymentExpiresAt),
      paidAt: this.toDate(data.paidAt),
      buyerConfirmedReceivedAt: this.toDate(data.buyerConfirmedReceivedAt),
      sellerSoldEmailSentAt: this.toDate(data.sellerSoldEmailSentAt),
      buyerShipmentStartedEmailSentAt: this.toDate(
        data.buyerShipmentStartedEmailSentAt,
      ),
      buyerDeliveryEmailSentAt: this.toDate(data.buyerDeliveryEmailSentAt),
      buyerDisputedAt: this.toDate(data.buyerDisputedAt),
    } as Order;
  }

  private toDate(value: unknown): Date | undefined {
    if (!value) {
      return undefined;
    }

    if (typeof (value as { toDate?: unknown }).toDate === 'function') {
      return (value as { toDate: () => Date }).toDate();
    }

    const date = new Date(value as string | number | Date);
    return Number.isNaN(date.getTime()) ? undefined : date;
  }
}
