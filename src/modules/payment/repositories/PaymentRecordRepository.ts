import { firestore } from '../../../shared/config/firebaseConfig';
import { PaymentRecordInput } from '../model/PaymentRecord';

export interface RecordPaymentResult {
  orderId: string | null;
  keptExistingPaid: boolean;
  refund?: { status: 'refunded' | 'flagged'; flagReason: string | null };
}

export class PaymentRecordRepository {
  // Keyed by PaymentIntent ID and run in one transaction, so Stripe retries are safe.
  async recordPayment(input: PaymentRecordInput): Promise<RecordPaymentResult> {
    const paymentRef = firestore
      .collection('payments')
      .doc(input.paymentIntentId);
    // Written by OrderRepository when the order is created
    const lockRef = firestore
      .collection('order_payment_intents')
      .doc(input.paymentIntentId);

    return firestore.runTransaction(async (transaction) => {
      const [paymentDoc, lockDoc] = await Promise.all([
        transaction.get(paymentRef),
        transaction.get(lockRef),
      ]);

      const existing = paymentDoc.exists ? paymentDoc.data()! : null;
      const lockedOrderId =
        lockDoc.exists && typeof lockDoc.data()!.orderId === 'string'
          ? (lockDoc.data()!.orderId as string)
          : null;
      const orderId =
        lockedOrderId ??
        (typeof existing?.orderId === 'string' ? existing.orderId : null);

      // Never downgrade a verified payment to flagged
      if (existing?.status === 'paid' && input.status === 'flagged') {
        return { orderId, keptExistingPaid: true };
      }

      const stripeChargeId =
        input.stripeChargeId ?? existing?.stripeChargeId ?? null;
      const stripeBalanceTransactionId =
        input.stripeBalanceTransactionId ??
        existing?.stripeBalanceTransactionId ??
        null;
      const stripeFee = input.stripeFee ?? existing?.stripeFee ?? null;
      // Buyer confirmation can refund an order before this webhook arrives.
      // Only add original charge details from a valid, matching payment.
      if (existing?.stripeRefundId || existing?.status === 'refunded') {
        const refund: RecordPaymentResult['refund'] = {
          status: existing.status === 'refunded' ? 'refunded' : 'flagged',
          flagReason: existing.flagReason ?? null,
        };
        if (
          input.status === 'paid' &&
          input.amount === existing.amount &&
          input.currency === existing.currency
        ) {
          if (
            stripeFee !== null &&
            stripeFee !== existing.stripeFee &&
            orderId &&
            orderId === existing.orderId
          ) {
            const orderRef = firestore.collection('orders').doc(orderId);
            const order = (await transaction.get(orderRef)).data();
            if (
              order?.paymentIntentId === input.paymentIntentId &&
              order.stripeFee !== stripeFee
            ) {
              transaction.update(orderRef, { stripeFee });
            }
          }
          transaction.update(paymentRef, {
            ...input,
            ...refund,
            charityProceeds: 0,
            cherryRevenue: null,
            stripeChargeId,
            stripeBalanceTransactionId,
            stripeFee,
            updatedAt: new Date(),
          });
        }
        return { orderId: existing.orderId, keptExistingPaid: false, refund };
      }

      const cherryRevenue =
        stripeFee === null || input.securityFee === null
          ? (existing?.cherryRevenue ?? null)
          : input.securityFee - stripeFee;
      const orderRef = orderId
        ? firestore.collection('orders').doc(orderId)
        : null;
      const orderDoc = orderRef ? await transaction.get(orderRef) : null;

      const now = new Date();
      transaction.set(paymentRef, {
        ...input,
        stripeChargeId,
        stripeBalanceTransactionId,
        stripeFee,
        cherryRevenue,
        orderId,
        firstReceivedAt: existing?.firstReceivedAt ?? now,
        updatedAt: now,
      });

      if (input.status === 'paid' && orderRef && orderDoc?.exists) {
        transaction.update(orderRef, {
          charityProceeds: input.charityProceeds,
          stripeFee,
          cherryRevenue,
        });
      }

      return { orderId, keptExistingPaid: false };
    });
  }
}
