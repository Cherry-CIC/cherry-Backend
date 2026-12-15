import { Request, Response } from 'express';
import { ResponseHandler } from '../../../shared/utils/responseHandler';
import { SendcloudService } from '../services/SendcloudService';
import { ShipmentRepository } from '../repositories/ShipmentRepository';
import { OrderRepository } from '../../order/repositories/OrderRepository';
import { CheckoutShippingService } from '../services/CheckoutShippingService';
import {
  isShipmentAwaitingCustomerPickup,
  isShipmentCollectedByCustomer,
  mapSendcloudStatusToShipmentStatus,
} from '../utils/statusMapper';
import { sendcloudWebhookValidator } from '../validators/shippingValidator';
import { sendcloudConfig } from '../../../shared/config/sendcloudConfig';
import { PostcodeLookupService } from '../services/postcode/PostcodeLookupService';
import { ProductRepository } from '../../products/repositories/ProductRepository';
import { PostageSizeRepository } from '../../postage-sizes/repositories/PostageSizeRepository';
import { UserRepository } from '../../auth/repositories/UserRepository';
import { EmailService } from '../../notifications/services/EmailService';
import { Order } from '../../order/model/Order';
import { Shipment } from '../models/Shipment';
import { sendNotificationEventSafely } from '../../notifications/services/NotificationEventService';
import { PickupCollectionReminderJobService } from '../../jobs/services/PickupCollectionReminderJobService';

const checkoutShippingService = new CheckoutShippingService();
const postcodeLookupService = new PostcodeLookupService();
const userRepo = new UserRepository();
const ENFORCED_CARRIER = sendcloudConfig.enforcedCarrier;
const pickupCollectionReminderJobService = new PickupCollectionReminderJobService();

export const saveAddress = async (
  req: Request,
  res: Response,
): Promise<void> => {
  try {
    const user = (req as any).user;
    const { fullName, country, addressLine1, addressLine2, postcode, city } =
      req.body;

    const userProfile = await userRepo.getById(user.uid);
    if (!userProfile) {
      ResponseHandler.notFound(
        res,
        'User profile not found',
        'User exists in Firebase Auth but not in database',
      );
      return;
    }

    const updatedProfile = await userRepo.update(userProfile.id!, {
      address: {
        fullName,
        country,
        addressLine1,
        addressLine2: addressLine2 || '',
        postcode,
        city,
      },
    });

    ResponseHandler.success(res, updatedProfile, 'Address saved successfully');
  } catch (err) {
    ResponseHandler.internalServerError(
      res,
      'Failed to save address',
      err instanceof Error ? err.message : 'Unknown error',
    );
  }
};

export const createTestParcel = async (
  req: Request,
  res: Response,
): Promise<void> => {
  try {
    const { parcel } = req.body as { parcel: any };
    const sendcloudService = new SendcloudService();
    const sendcloudParcel = await sendcloudService.createParcel(parcel);

    ResponseHandler.success(
      res,
      { sendcloudParcel },
      'Test parcel created successfully',
    );
  } catch (err) {
    console.error('Error creating test parcel:', err);
    ResponseHandler.internalServerError(
      res,
      'Failed to create test parcel',
      err instanceof Error ? err.message : 'Unknown error',
    );
  }
};

export const getCheckoutShippingOptions = async (
  req: Request,
  res: Response,
): Promise<void> => {
  try {
    const { productId, servicePointId, country, postalCode, isReturn } =
      req.query as Record<string, string>;

    const product = await new ProductRepository().getById(productId);
    if (!product) {
      ResponseHandler.notFound(
        res,
        'Product not found',
        `Product with ID ${productId} does not exist`,
      );
      return;
    }

    if (!product.postageSize) {
      ResponseHandler.badRequest(
        res,
        'Product postage size is missing',
        'The product must have a postage size',
      );
      return;
    }

    const postageSize = await new PostageSizeRepository().getById(
      product.postageSize,
    );
    if (!postageSize) {
      ResponseHandler.badRequest(
        res,
        'Invalid product postage size',
        `Postage size ${product.postageSize} does not exist`,
      );
      return;
    }

    const shippingMethods = await checkoutShippingService.getDeliveryOptions({
      servicePointId,
      country,
      postalCode,
      weightGrams: postageSize.weight,
      isReturn:
        isReturn === undefined
          ? undefined
          : String(isReturn).toLowerCase() === 'true',
      carrier: ENFORCED_CARRIER,
    });

    ResponseHandler.success(
      res,
      { shippingMethods },
      'Shipping methods retrieved successfully',
    );
  } catch (err) {
    console.error('Error fetching checkout shipping options:', err);
    ResponseHandler.internalServerError(
      res,
      'Failed to fetch shipping methods',
      err instanceof Error ? err.message : 'Unknown error',
    );
  }
};

export const getPickupPoints = async (
  req: Request,
  res: Response,
): Promise<void> => {
  try {
    const { country, address, radius } = req.query as Record<string, string>;

    const pickupPoints = await checkoutShippingService.getPickupPoints({
      country,
      address,
      radius: radius ? Number(radius) : undefined,
      carrier: ENFORCED_CARRIER,
    });

    ResponseHandler.success(
      res,
      { pickupPoints },
      'Pickup points retrieved successfully',
    );
  } catch (err) {
    console.error('Error fetching pickup points:', err);
    ResponseHandler.internalServerError(
      res,
      'Failed to fetch pickup points',
      err instanceof Error ? err.message : 'Unknown error',
    );
  }
};

// Sendcloud uses Unix timestamps. Older integration payloads can use ISO dates.
const webhookTime = (value: unknown): Date | null => {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const numeric = Number(value);
  const time = Number.isFinite(numeric)
    ? new Date(numeric < 1e11 ? numeric * 1000 : numeric)
    : new Date(value);
  return time.getTime() > 0 ? time : null;
};

export const handleSendcloudWebhook = async (
  req: Request,
  res: Response,
): Promise<void> => {
  try {
    const { error, value } = sendcloudWebhookValidator.validate(req.body, {
      abortEarly: true,
      stripUnknown: true,
    });

    if (error) {
      ResponseHandler.badRequest(
        res,
        'Invalid webhook payload',
        error.details[0].message,
      );
      return;
    }

    const { action, parcel, timestamp } = value;

    if (action === 'parcel_status_changed' && !parcel) {
      ResponseHandler.badRequest(
        res,
        'Invalid webhook payload',
        'Parcel is required for parcel status events',
      );
      return;
    }

    console.log('Sendcloud webhook received:', {
      action,
      parcelId: parcel?.id,
      timestamp,
    });

    if (action === 'parcel_status_changed' && parcel) {
      const shipmentRepo = new ShipmentRepository();
      const shipment = await shipmentRepo.getShipmentBySendcloudId(parcel.id);

      if (shipment) {
        const carrierStatus = mapSendcloudStatusToShipmentStatus(parcel.status?.message);

        const orderRepo = new OrderRepository();
        const order = await orderRepo.getOrderById(shipment.orderId);
        const reportedTime = webhookTime(timestamp);
        const isPickupOrder = order?.deliveryType === 'pickup_point' || shipment.deliveryType === 'pickup_point';
        const isCollected = isPickupOrder && isShipmentCollectedByCustomer(parcel.status?.message);
        const isPickupReady = isPickupOrder && (
          carrierStatus === 'delivered' || isShipmentAwaitingCustomerPickup(parcel.status?.message)
        ) && !isCollected;
        // Delivery to a pickup point is not receipt by the buyer.
        const status = isPickupReady ? 'en_route' : carrierStatus;
        const pickupStatus = isCollected ? 'collected' : isPickupReady ? 'awaiting_collection' : undefined;
        // A timestamp predating the shipment cannot be its arrival or pickup.
        // Receipt time can anchor a deadline but cannot order carrier events.
        const now = new Date();
        const eventTime = pickupStatus && (
          !reportedTime || reportedTime < shipment.createdAt || reportedTime > now
        ) ? null : reportedTime;
        const eventDate = eventTime ?? now;
        const collectionDeadlineAt = isPickupReady && !shipment.collectionDeadlineAt
          ? new Date(eventDate.getTime() + sendcloudConfig.pickupCollectionWindowHours * 60 * 60 * 1000)
          : undefined;
        const orderUpdates: Partial<Order> = {
          shipmentStatus: status,
          shipmentId: shipment.id,
          status:
            status === 'delivered'
              ? 'delivered'
              : status === 'cancelled'
                ? 'cancelled'
                : status === 'exception'
                  ? 'failed'
                  : status === 'pending' || status === 'announced'
                    ? 'shipment_created'
                    : 'shipped',
        };

        const updated = await shipmentRepo.applyTrackingEvent(
          shipment,
          {
            status,
            pickupStatus,
            collectionDeadlineAt,
            trackingNumber: parcel.tracking_number,
            trackingUrl: parcel.tracking_url,
          },
          orderUpdates,
          eventTime,
        );

        if (updated === true && order) {
          if (isPickupOrder && isCollected) {
            await sendNotificationEventSafely('pickup_collected', {
              userId: order.userId,
              orderId: order.id,
              productId: order.productId,
              productName: order.productName,
              shipmentId: shipment.id,
            });
          } else if (isPickupReady && !isCollected) {
            await sendNotificationEventSafely('pickup_ready_for_collection', {
              userId: order.userId,
              orderId: order.id,
              productId: order.productId,
              productName: order.productName,
              shipmentId: shipment.id,
              collectionWindowHours: sendcloudConfig.pickupCollectionWindowHours,
            });
            if (updated && collectionDeadlineAt) {
              await pickupCollectionReminderJobService.schedule(
                order.id,
                shipment.id,
                collectionDeadlineAt,
              );
            }
          } else if (['out_for_delivery', 'delivered', 'exception'].includes(status)) {
            const eventByStatus: Partial<Record<Shipment['status'], 'shipment_out_for_delivery' | 'shipment_delivered' | 'shipment_exception'>> = {
              out_for_delivery: 'shipment_out_for_delivery',
              delivered: 'shipment_delivered',
              exception: 'shipment_exception',
            };
            const event = eventByStatus[status];
            if (event) {
              await sendNotificationEventSafely(event, {
                userId: order.userId,
                orderId: order.id,
                productId: order.productId,
                productName: order.productName,
                shipmentId: shipment.id,
              });
            }
          }
        }

        if (
          updated && status === 'delivered' && !isPickupOrder &&
          order &&
          !order.buyerDeliveryEmailSentAt
        ) {
          try {
            const buyer = await userRepo.getById(order.userId);
            const result = await new EmailService().sendBuyerDeliveredEmail({
              to: order.email,
              buyerName: buyer?.firstname || buyer?.displayName,
              productName: order.productName,
              orderId: order.id,
            });

            if (result.sent) {
              await orderRepo.updateOrder(shipment.orderId, {
                buyerDeliveryEmailSentAt: new Date(),
              });
            }
          } catch (err) {
            console.error('Failed to send buyer delivered email:', err);
          }
        }

        if (updated) {
          console.log(`Updated shipment ${shipment.id} to status: ${status}`, { pickupStatus });
        }
      }
    }

    res.status(200).json({ received: true });
  } catch (err) {
    console.error('Webhook error:', err);
    res.status(500).json({ error: 'Webhook processing failed' });
  }
};

export const validatePostcode = async (
  req: Request,
  res: Response,
): Promise<void> => {
  try {
    const { postcode } = req.query as { postcode: string };
    const result = await postcodeLookupService.validatePostcode(postcode);

    if (!result) {
      ResponseHandler.badRequest(
        res,
        'Invalid postcode',
        'Postcode could not be validated',
      );
      return;
    }

    ResponseHandler.success(
      res,
      { postcode: result },
      'Postcode validated successfully',
    );
  } catch (err) {
    console.error('Error validating postcode:', err);
    ResponseHandler.internalServerError(
      res,
      'Failed to validate postcode',
      err instanceof Error ? err.message : 'Unknown error',
    );
  }
};
