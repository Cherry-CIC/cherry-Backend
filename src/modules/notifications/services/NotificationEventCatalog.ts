import { CreateNotificationInput } from '../repositories/NotificationRepository';

export type NotificationEventName =
  | 'order_item_sold'
  | 'order_shipped'
  | 'buyer_dispute_raised'
  | 'payment_refunded'
  | 'shipment_out_for_delivery'
  | 'shipment_delivered'
  | 'shipment_exception'
  | 'pickup_ready_for_collection'
  | 'pickup_collected'
  | 'pickup_collection_reminder';

export interface NotificationEventContext {
  userId: string;
  orderId: string;
  productId?: string;
  productName?: string;
  shipmentId?: string;
  disputeId?: string;
  hoursRemaining?: number;
  collectionWindowHours?: number;
}

const productLabel = (context: NotificationEventContext): string =>
  context.productName ?? 'Your item';

export const buildNotificationInput = (
  event: NotificationEventName,
  context: NotificationEventContext,
): CreateNotificationInput => {
  const data = {
    orderId: context.orderId,
    ...(context.productId ? { productId: context.productId } : {}),
    ...(context.shipmentId ? { shipmentId: context.shipmentId } : {}),
    ...(context.disputeId ? { disputeId: context.disputeId } : {}),
    ...(context.hoursRemaining !== undefined
      ? { hoursRemaining: String(context.hoursRemaining) }
      : {}),
  };

  switch (event) {
    case 'order_item_sold':
      return {
        userId: context.userId,
        type: 'order',
        title: 'Your item has sold',
        body: `${productLabel(context)} has been purchased.`,
        data,
        dedupeKey: `order:${context.orderId}:seller-sold`,
      };
    case 'order_shipped':
      return {
        userId: context.userId,
        type: 'shipping',
        title: 'Your order is on the way',
        body: `${productLabel(context)} has been shipped.`,
        data,
        dedupeKey: `order:${context.orderId}:buyer-shipped`,
      };
    case 'buyer_dispute_raised':
      return {
        userId: context.userId,
        type: 'dispute',
        title: 'A buyer opened a dispute',
        body: `${productLabel(context)} has a new buyer dispute.`,
        data,
        dedupeKey: `dispute:${context.disputeId ?? context.orderId}:raised`,
      };
    case 'payment_refunded':
      return {
        userId: context.userId,
        type: 'refund',
        title: 'Payment refunded',
        body: 'Your payment was refunded because the order could not be completed.',
        data,
        dedupeKey: `order:${context.orderId}:refund`,
      };
    case 'shipment_out_for_delivery':
      return {
        userId: context.userId,
        type: 'shipping',
        title: 'Your order is out for delivery',
        body: `${productLabel(context)} is out for delivery today.`,
        data,
        dedupeKey: `order:${context.orderId}:shipping:out_for_delivery`,
      };
    case 'shipment_delivered':
      return {
        userId: context.userId,
        type: 'shipping',
        title: 'Your order has been delivered',
        body: `${productLabel(context)} has been delivered. Please confirm receipt in the app.`,
        data,
        dedupeKey: `order:${context.orderId}:shipping:delivered`,
      };
    case 'shipment_exception':
      return {
        userId: context.userId,
        type: 'shipping',
        title: 'Delivery issue',
        body: `There is a delivery issue with ${productLabel(context)}.`,
        data,
        dedupeKey: `order:${context.orderId}:shipping:exception`,
      };
    case 'pickup_ready_for_collection':
      return {
        userId: context.userId,
        type: 'shipping',
        title: 'Your parcel is ready for collection',
        body: `${productLabel(context)} is waiting at your pickup point. Please collect it within ${context.collectionWindowHours ?? 72} hours.`,
        data,
        dedupeKey: `order:${context.orderId}:pickup-ready`,
      };
    case 'pickup_collected':
      return {
        userId: context.userId,
        type: 'shipping',
        title: 'Your parcel has been collected',
        body: `${productLabel(context)} has been collected. Please confirm receipt or report an issue in the app.`,
        data,
        dedupeKey: `order:${context.orderId}:pickup-collected`,
      };
    case 'pickup_collection_reminder':
      return {
        userId: context.userId,
        type: 'shipping',
        title: 'Reminder: collect your parcel',
        body: `${productLabel(context)} is waiting for collection. You have ${context.hoursRemaining ?? 24} hours remaining.`,
        data,
        dedupeKey: `order:${context.orderId}:pickup-reminder:${context.hoursRemaining ?? 24}h`,
      };
  }
};
