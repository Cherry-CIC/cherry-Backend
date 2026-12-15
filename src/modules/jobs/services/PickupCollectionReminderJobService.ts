import { OrderRepository } from '../../order/repositories/OrderRepository';
import { sendNotificationEventSafely } from '../../notifications/services/NotificationEventService';
import { ShipmentRepository } from '../../shipping/repositories/ShipmentRepository';
import { ScheduledJobHandler } from './ScheduledJobService';
import { ScheduledJobRepository } from '../repositories/ScheduledJobRepository';
import { ScheduledJob } from '../models/ScheduledJob';

export const PICKUP_COLLECTION_REMINDER_JOB = 'pickup_collection_reminder';
export const PICKUP_REMINDER_HOURS = [48, 24] as const;

interface PickupCollectionReminderPayload {
  orderId: string;
  shipmentId: string;
  hoursRemaining: number;
}

export class PickupCollectionReminderJobService {
  constructor(
    private readonly scheduledJobRepository = new ScheduledJobRepository(),
    private readonly shipmentRepository = new ShipmentRepository(),
    private readonly orderRepository = new OrderRepository(),
  ) {}

  async schedule(
    orderId: string,
    shipmentId: string,
    collectionDeadlineAt: Date,
  ): Promise<void> {
    const now = Date.now();
    const jobs: Array<Promise<ScheduledJob>> = PICKUP_REMINDER_HOURS.map((hoursRemaining) => {
      const runAt = new Date(
        collectionDeadlineAt.getTime() - hoursRemaining * 60 * 60 * 1000,
      );
      if (runAt.getTime() <= now) return null;
      return this.scheduledJobRepository.create({
        type: PICKUP_COLLECTION_REMINDER_JOB,
        payload: { orderId, shipmentId, hoursRemaining },
        runAt,
        dedupeKey: `pickup:${orderId}:collection-reminder:${hoursRemaining}h`,
      });
    }).filter((job): job is Promise<ScheduledJob> => job !== null);

    await Promise.all(jobs);
  }

  async handle(payload: PickupCollectionReminderPayload): Promise<void> {
    const shipment = await this.shipmentRepository.getShipmentById(payload.shipmentId);
    if (!shipment || shipment.pickupStatus !== 'awaiting_collection') return;

    const order = await this.orderRepository.getOrderById(payload.orderId);
    if (!order || order.deliveryType !== 'pickup_point') return;

    await sendNotificationEventSafely('pickup_collection_reminder', {
      userId: order.userId,
      orderId: order.id,
      productId: order.productId,
      productName: order.productName,
      shipmentId: shipment.id,
      hoursRemaining: payload.hoursRemaining,
    });
  }
}

export const createScheduledJobHandlers = (): Record<string, ScheduledJobHandler> => {
  const service = new PickupCollectionReminderJobService();
  return {
    [PICKUP_COLLECTION_REMINDER_JOB]: async (payload) =>
      service.handle(payload as unknown as PickupCollectionReminderPayload),
  };
};
