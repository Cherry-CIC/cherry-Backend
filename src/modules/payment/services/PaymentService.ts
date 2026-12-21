import type Stripe from 'stripe';
import { PaymentRepository } from '../PaymentRepository';
import { UserRepository } from '../../auth/repositories/UserRepository';
import { stripe } from '../../../shared/config/stripeConfig';
import { ProductRepository } from '../../products/repositories/ProductRepository';
import { PostageSizeRepository } from '../../postage-sizes/repositories/PostageSizeRepository';
import { CheckoutShippingService } from '../../shipping/services/CheckoutShippingService';
import { sendcloudConfig } from '../../../shared/config/sendcloudConfig';
import { gbpToPence } from '../../../shared/utils/money';
import { calculateSecurityFeePence } from '../../../shared/config/checkoutConfig';
import {
  OrderRepository,
  PaymentOrderMismatchError,
  PendingOrderUnavailableError,
} from '../../order/repositories/OrderRepository';
import { Order } from '../../order/model/Order';
import { OrderFulfillmentService } from '../../order/services/OrderFulfillmentService';
import { sendNotificationEventSafely } from '../../notifications/services/NotificationEventService';

const refundIntentId = (refund: Stripe.Refund) =>
  typeof refund.payment_intent === 'string'
    ? refund.payment_intent
    : refund.payment_intent?.id;

export interface CreatePaymentSelection {
  productId: string;
  shippingMethodId: string;
  pickupPointId: string;
  country: string;
  postalCode: string;
  shipping: Order['shipping'];
  pickupPoint: Order['pickupPoint'];
}

export interface VerifiedCheckoutPayment {
  paymentIntentId: string;
  firebaseUid: string;
  orderId: string;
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
  shippingNetFee: number;
  shippingVatAmount: number;
  shippingVatRate: number;
  securityFee: number;
  totalAmount: number;
  currency: 'GBP';
}

export class PaymentService {
  private paymentRepo = new PaymentRepository();
  private userRepo = new UserRepository();
  private productRepo = new ProductRepository();
  private postageSizeRepo = new PostageSizeRepository();
  private shippingService = new CheckoutShippingService();
  private orderRepo = new OrderRepository();
  private orderFulfillmentService = new OrderFulfillmentService();

  async createPaymentIntentForUserByUid(
    firebaseUid: string,
    orderId: string,
    selection: CreatePaymentSelection,
  ) {
    const user = await this.userRepo.getById(firebaseUid);
    if (!user) {
      throw new Error('User not found');
    }

    const product = await this.productRepo.getById(selection.productId);
    if (!product) {
      throw new Error('Product not found');
    }

    if (product.number <= 0) {
      throw new Error('Product is out of stock');
    }
    if (!product.userId || !product.charityId || !user.email) {
      throw new Error('Checkout product or customer details are incomplete');
    }

    if (
      selection.pickupPoint.id !== selection.pickupPointId ||
      selection.pickupPoint.country !== selection.country ||
      selection.shipping.address.country !== selection.country ||
      this.normalizePostalCode(selection.pickupPoint.postalCode) !==
        this.normalizePostalCode(selection.postalCode) ||
      this.normalizePostalCode(selection.shipping.address.postal_code) !==
        this.normalizePostalCode(selection.postalCode)
    ) {
      throw new Error('Checkout delivery details do not match the selection');
    }

    if (!product.postageSize) {
      throw new Error('Product postage size is missing');
    }

    const postageSize = await this.postageSizeRepo.getById(product.postageSize);
    if (!postageSize) {
      throw new Error('Postage size not found');
    }

    const shippingMethods = await this.shippingService.getDeliveryOptions({
      servicePointId: selection.pickupPointId,
      country: selection.country,
      postalCode: selection.postalCode,
      weightGrams: postageSize.weight,
      carrier: sendcloudConfig.enforcedCarrier,
    });
    const shippingMethod = shippingMethods.find(
      (method) => method.id === selection.shippingMethodId,
    );

    if (!shippingMethod || shippingMethod.pricePence === null) {
      throw new Error('Selected shipping method is unavailable');
    }

    if (shippingMethod.currency !== 'GBP') {
      throw new Error('Selected shipping method must be priced in GBP');
    }

    const productAmount = gbpToPence(product.price);
    const shippingFee = shippingMethod.pricePence;
    const shippingNetFee = shippingMethod.netPricePence ?? shippingFee;
    const shippingVatAmount = shippingMethod.vatAmountPence ?? 0;
    const shippingVatRate = shippingMethod.vatRate ?? 0;
    const securityFee = calculateSecurityFeePence(productAmount);
    const totalAmount = productAmount + shippingFee + securityFee;

    const order = await this.orderRepo.createPendingOrder(orderId, {
      userId: firebaseUid,
      sellerId: product.userId,
      charityId: product.charityId,
      email: user.email,
      productAmount,
      shippingFee,
      shippingNetFee,
      shippingVatAmount,
      shippingVatRate,
      securityFee,
      totalAmount,
      currency: 'GBP',
      productId: selection.productId,
      productName: product.name,
      deliveryType: 'pickup_point',
      shippingOptionId: shippingMethod.id,
      shippingOptionName: shippingMethod.name,
      shippingCarrier: sendcloudConfig.enforcedCarrier,
      shippingWeight: postageSize.weight,
      shipping: selection.shipping,
      pickupPoint: selection.pickupPoint,
    });

    const metadata = {
      firebaseUid,
      orderId,
      sellerId: product.userId,
      charityId: product.charityId,
      productId: selection.productId,
      shippingMethodId: shippingMethod.id,
      shippingMethodName: shippingMethod.name,
      pickupPointId: selection.pickupPointId,
      destinationCountry: selection.country,
      destinationPostalCode: selection.postalCode,
      shippingCarrier: sendcloudConfig.enforcedCarrier,
      shippingWeight: String(postageSize.weight),
      productAmount: String(productAmount),
      shippingFee: String(shippingFee),
      shippingNetFee: String(shippingNetFee),
      shippingVatAmount: String(shippingVatAmount),
      shippingVatRate: String(shippingVatRate),
      securityFee: String(securityFee),
      totalAmount: String(totalAmount),
    };

    let payment;
    try {
      payment = await this.paymentRepo.createPaymentIntentForUser(
        user.email,
        totalAmount,
        metadata,
      );
      await this.orderRepo.attachPaymentIntent(orderId, payment.paymentIntentId);
    } catch (err) {
      try {
        await this.orderRepo.releasePendingOrder(orderId);
      } catch (releaseError) {
        const reason =
          releaseError instanceof Error ? releaseError.message : String(releaseError);
        throw new Error(
          `Payment setup failed and the pending order could not be released: ${reason}`,
        );
      }
      throw err;
    }

    return {
      ...payment,
      orderId,
      productAmount,
      shippingFee,
      shippingNetFee,
      shippingVatAmount,
      shippingVatRate,
      securityFee,
      totalAmount,
      currency: 'GBP',
    };
  }

  async verifySucceededPaymentIntentForUser(
    firebaseUid: string,
    paymentIntentId: string,
  ): Promise<VerifiedCheckoutPayment> {
    const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId);

    if (paymentIntent.status !== 'succeeded') {
      throw new Error('Payment has not succeeded');
    }

    if (paymentIntent.currency.toLowerCase() !== 'gbp') {
      throw new Error('Payment currency must be GBP');
    }

    const metadata = paymentIntent.metadata;
    if (metadata.firebaseUid !== firebaseUid) {
      throw new Error('Payment does not belong to the authenticated user');
    }

    if (!metadata.orderId || !metadata.sellerId || !metadata.charityId) {
      throw new Error('Payment order metadata is incomplete');
    }

    const productAmount = this.parseMetadataInteger(metadata.productAmount, 'productAmount');
    const shippingFee = this.parseMetadataInteger(metadata.shippingFee, 'shippingFee');
    const shippingNetFee = this.parseMetadataInteger(
      metadata.shippingNetFee ?? metadata.shippingFee,
      'shippingNetFee',
    );
    const shippingVatAmount = this.parseMetadataInteger(
      metadata.shippingVatAmount ?? '0',
      'shippingVatAmount',
    );
    const shippingVatRate = Number(metadata.shippingVatRate ?? '0');
    if (!Number.isFinite(shippingVatRate) || shippingVatRate < 0) {
      throw new Error('Payment metadata shippingVatRate is invalid');
    }
    const securityFee = this.parseMetadataInteger(metadata.securityFee, 'securityFee');
    const totalAmount = this.parseMetadataInteger(metadata.totalAmount, 'totalAmount');
    const shippingWeight = this.parseMetadataInteger(metadata.shippingWeight, 'shippingWeight');

    if (productAmount + shippingFee + securityFee !== totalAmount) {
      throw new Error('Payment pricing metadata is inconsistent');
    }
    if (shippingNetFee + shippingVatAmount !== shippingFee) {
      throw new Error('Payment shipping VAT metadata is inconsistent');
    }

    if (paymentIntent.amount !== totalAmount) {
      throw new Error('Payment amount does not match order amount');
    }

    if (
      !metadata.productId ||
      !metadata.shippingMethodId ||
      !metadata.shippingMethodName ||
      !metadata.pickupPointId ||
      !metadata.destinationCountry ||
      !metadata.destinationPostalCode ||
      !metadata.shippingCarrier
    ) {
      throw new Error('Payment checkout metadata is incomplete');
    }

    return {
      paymentIntentId: paymentIntent.id,
      firebaseUid,
      orderId: metadata.orderId,
      sellerId: metadata.sellerId,
      charityId: metadata.charityId,
      productId: metadata.productId,
      shippingMethodId: metadata.shippingMethodId,
      shippingMethodName: metadata.shippingMethodName,
      pickupPointId: metadata.pickupPointId,
      destinationCountry: metadata.destinationCountry,
      destinationPostalCode: metadata.destinationPostalCode,
      shippingCarrier: metadata.shippingCarrier,
      shippingWeight,
      productAmount,
      shippingFee,
      shippingNetFee,
      shippingVatAmount,
      shippingVatRate,
      securityFee,
      totalAmount,
      currency: 'GBP',
    };
  }

  async handleSucceededPaymentIntent(paymentIntentId: string): Promise<void> {
    const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId);
    const firebaseUid = paymentIntent.metadata.firebaseUid;
    if (!firebaseUid) {
      throw new Error('Payment is missing its customer metadata');
    }

    const verifiedPayment = await this.verifySucceededPaymentIntentForUser(
      firebaseUid,
      paymentIntentId,
    );

    try {
      await this.orderRepo.finalizePendingOrder(
        verifiedPayment.orderId,
        paymentIntentId,
        this.toVerifiedOrderPayment(verifiedPayment),
      );
    } catch (error) {
      if (
        !(error instanceof PendingOrderUnavailableError) &&
        !(error instanceof PaymentOrderMismatchError)
      ) {
        throw error;
      }

      const result = await this.refundUnavailablePayment(verifiedPayment);
      if (result === 'pending') {
        // Leave the webhook retryable. Never report an unconfirmed refund as paid.
        throw new Error('Checkout refund has not been confirmed');
      }
      return;
    }

    await this.orderFulfillmentService.processPaidOrder(
      verifiedPayment.orderId,
    );
  }

  async refundUnavailablePayment(
    payment: Pick<
      VerifiedCheckoutPayment,
      'orderId' | 'paymentIntentId' | 'totalAmount'
    >,
  ) {
    const { orderId, paymentIntentId } = payment;
    // A repeated create can return the original pending response. On retries
    // check the same refund with Stripe instead of issuing a second request.
    const savedId = await this.orderRepo.getCheckoutRefundId(
      paymentIntentId,
      orderId,
    );
    let refund: Stripe.Refund;
    if (savedId) {
      refund = await stripe.refunds.retrieve(savedId);
    } else {
      try {
        refund = await stripe.refunds.create(
          { payment_intent: paymentIntentId },
          { idempotencyKey: `late-checkout-refund-${paymentIntentId}` },
        );
      } catch (error) {
        // Stripe may have refunded the payment before a failed database write.
        // Once the idempotency key expires, only recover an unambiguous refund.
        if ((error as { code?: string })?.code !== 'charge_already_refunded')
          throw error;
        const { data, has_more } = await stripe.refunds.list({
          payment_intent: paymentIntentId,
          limit: 2,
        });
        if (
          has_more ||
          data.length !== 1 ||
          data[0].status === 'failed' ||
          data[0].status === 'canceled'
        ) {
          throw error;
        }
        refund = data[0];
      }
    }
    if (
      !refund.id ||
      (savedId && refund.id !== savedId) ||
      refundIntentId(refund) !== paymentIntentId ||
      refund.amount !== payment.totalAmount ||
      refund.currency !== 'gbp'
    ) {
      throw new Error('Expected a full refund for the verified payment');
    }
    return this.applyCheckoutRefund(orderId, paymentIntentId, refund);
  }

  async handleCheckoutRefundUpdate(refund: Stripe.Refund): Promise<void> {
    const paymentIntentId = refundIntentId(refund);
    if (!paymentIntentId) return;
    await this.applyCheckoutRefund(undefined, paymentIntentId, refund);
  }

  private async applyCheckoutRefund(
    orderId: string | undefined,
    paymentIntentId: string,
    refund: Stripe.Refund,
  ) {
    const { status, notification } = await this.orderRepo.recordCheckoutRefund(
      orderId,
      paymentIntentId,
      refund,
    );
    if (notification) {
      await sendNotificationEventSafely('payment_refunded', notification);
    }
    return status;
  }

  async handleCanceledPaymentIntent(
    paymentIntentId: string,
    orderId: string | undefined,
  ): Promise<void> {
    if (!orderId) {
      throw new Error('Canceled PaymentIntent is missing its order metadata');
    }
    await this.orderRepo.releasePendingOrder(orderId, paymentIntentId, true);
  }

  private parseMetadataInteger(value: string | undefined, field: string): number {
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 0) {
      throw new Error(`Payment metadata ${field} is invalid`);
    }
    return parsed;
  }

  private normalizePostalCode(postalCode: string): string {
    return postalCode.replace(/\s/g, '').toUpperCase();
  }

  private toVerifiedOrderPayment(payment: VerifiedCheckoutPayment) {
    return {
      userId: payment.firebaseUid,
      sellerId: payment.sellerId,
      charityId: payment.charityId,
      productId: payment.productId,
      shippingMethodId: payment.shippingMethodId,
      shippingMethodName: payment.shippingMethodName,
      pickupPointId: payment.pickupPointId,
      destinationCountry: payment.destinationCountry,
      destinationPostalCode: payment.destinationPostalCode,
      shippingCarrier: payment.shippingCarrier,
      shippingWeight: payment.shippingWeight,
      productAmount: payment.productAmount,
      shippingFee: payment.shippingFee,
      shippingNetFee: payment.shippingNetFee,
      shippingVatAmount: payment.shippingVatAmount,
      shippingVatRate: payment.shippingVatRate,
      securityFee: payment.securityFee,
      totalAmount: payment.totalAmount,
      currency: payment.currency,
    };
  }
}
