// The complete payments/{paymentIntentId} record after the success webhook.
// Buyer confirmation can write the refund fields first. Amounts are in pence.
// Flagged payments, including unconfirmed refunds, need review.
export type PaymentRecordStatus = 'paid' | 'flagged' | 'refunded';

export interface PaymentRecord {
  paymentIntentId: string;
  status: PaymentRecordStatus;
  flagReason: string | null;
  firebaseUid: string | null;
  productId: string | null;
  amount: number;
  currency: string;
  productAmount: number | null;
  shippingFee: number | null;
  shippingNetFee?: number | null;
  shippingVatAmount?: number | null;
  shippingVatRate?: number | null;
  securityFee: number | null;
  charityProceeds: number | null;
  stripeFee: number | null;
  cherryRevenue: number | null;
  stripeRefundId?: string;
  stripeRefundStatus?: string | null;
  refundedAt?: Date;
  stripeChargeId: string | null;
  stripeBalanceTransactionId: string | null;
  paidAt: Date;
  orderId: string | null;
  lastStripeEventId: string;
  firstReceivedAt: Date;
  updatedAt: Date;
}

export type PaymentRecordInput = Omit<
  PaymentRecord,
  | 'orderId'
  | 'firstReceivedAt'
  | 'updatedAt'
  | 'stripeRefundId'
  | 'stripeRefundStatus'
  | 'refundedAt'
> & { status: 'paid' | 'flagged' };
