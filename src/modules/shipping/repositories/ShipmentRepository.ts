import { firestore } from '../../../shared/config/firebaseConfig';
import { Order } from '../../order/model/Order';
import { Shipment } from '../models/Shipment';

/**
 * Repository for handling shipment persistence in Firestore
 */
export class ShipmentRepository {
  private collection = 'shipments';

  /**
   * Create a new shipment in Firestore
   * @param shipmentData - Shipment data without ID
   * @returns Created shipment with the order ID as its stable ID
   */
  async createShipment(shipmentData: Omit<Shipment, 'id'>): Promise<Shipment> {
    const docRef = firestore.collection(this.collection).doc(shipmentData.orderId);
    const storedShipment = {
      ...shipmentData,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    try {
      await docRef.create(storedShipment);
    } catch (error: any) {
      if (error?.code !== 6 && error?.code !== 'already-exists') {
        throw error;
      }
      const existing = await this.getShipmentByOrderId(shipmentData.orderId);
      if (existing) {
        return existing;
      }
      throw error;
    }

    return { id: docRef.id, ...storedShipment };
  }

  /**
   * Get a shipment by its ID
   * @param id - Shipment ID
   * @returns Shipment or null if not found
   */
  async getShipmentById(id: string): Promise<Shipment | null> {
    const doc = await firestore.collection(this.collection).doc(id).get();
    
    if (!doc.exists) {
      return null;
    }

    const data = doc.data();
    return this.mapToShipment(doc.id, data);
  }

  /**
   * Get a shipment by order ID
   * @param orderId - Order ID
   * @returns Shipment or null if not found
   */
  async getShipmentByOrderId(orderId: string): Promise<Shipment | null> {
    const directDoc = await firestore
      .collection(this.collection)
      .doc(orderId)
      .get();
    if (directDoc.exists) {
      return this.mapToShipment(directDoc.id, directDoc.data());
    }

    const snapshot = await firestore
      .collection(this.collection)
      .where('orderId', '==', orderId)
      .limit(1)
      .get();

    if (snapshot.empty) {
      return null;
    }

    const doc = snapshot.docs[0];
    const data = doc.data();
    return this.mapToShipment(doc.id, data);
  }

  /**
   * Get shipment by Sendcloud ID
   * @param sendcloudId - Sendcloud parcel ID
   * @returns Shipment or null if not found
   */
  async getShipmentBySendcloudId(sendcloudId: number): Promise<Shipment | null> {
    const snapshot = await firestore
      .collection(this.collection)
      .where('sendcloudId', '==', sendcloudId)
      .limit(1)
      .get();

    if (snapshot.empty) {
      return null;
    }

    const doc = snapshot.docs[0];
    const data = doc.data();
    return this.mapToShipment(doc.id, data);
  }

  // Both records describe the same courier event. Retries must not roll the
  // shipment status back or overwrite the original delivery timestamp.
  async applyTrackingEvent(
    shipment: Shipment,
    shipmentUpdates: Partial<Shipment>,
    orderUpdates: Partial<Order>,
    sendcloudTime: Date | null,
  ): Promise<boolean | 'restored'> {
    const shipmentRef = firestore.collection(this.collection).doc(shipment.id);
    const orderRef = firestore.collection('orders').doc(shipment.orderId);
    return firestore.runTransaction(async (tx) => {
      const current = await tx.get(shipmentRef);
      const lastEvent = current.get('lastTrackingEventMs') as number | undefined;
      const status = current.get('status');
      // Untimed pickup events can advance an active shipment without
      // replacing the last known carrier timestamp.
      const activePickup = shipmentUpdates.pickupStatus &&
        status !== 'cancelled' && status !== 'exception';
      if (lastEvent != null && (sendcloudTime ? sendcloudTime.getTime() < lastEvent : !activePickup)) {
        return false;
      }
      const eventDate = sendcloudTime ?? new Date();
      const deliveredAtUpdate =
        shipmentUpdates.status === 'delivered' && current.get('deliveredAt') == null
          ? { deliveredAt: eventDate }
          : {};
      const collectedAtUpdate =
        shipmentUpdates.pickupStatus === 'collected' && current.get('collectedAt') == null
          ? { collectedAt: eventDate }
          : {};
      const newerAfterException = status === 'exception' && sendcloudTime != null &&
        (lastEvent == null || sendcloudTime.getTime() > lastEvent);
      // Recheck inside the transaction: a concurrent handler may already
      // have started the window. Recovery must not start or announce it again.
      const existingWindow = shipmentUpdates.pickupStatus === 'awaiting_collection' &&
        current.get('collectionDeadlineAt') != null;
      if (existingWindow && !newerAfterException) return false;

      const correctsException = newerAfterException && shipmentUpdates.pickupStatus === 'collected';
      if (
        current.get('pickupStatus') === 'collected' && !correctsException &&
        shipmentUpdates.status !== 'exception' && shipmentUpdates.status !== 'cancelled'
      ) {
        return false;
      }
      const updates = { ...shipmentUpdates };
      if (existingWindow) delete updates.collectionDeadlineAt;
      tx.update(shipmentRef, {
        ...Object.fromEntries(Object.entries(updates).filter(([, value]) => value !== undefined)),
        ...deliveredAtUpdate,
        ...collectedAtUpdate,
        ...(sendcloudTime && { lastTrackingEventMs: sendcloudTime.getTime() }),
        updatedAt: new Date(),
      });
      tx.update(orderRef, { ...orderUpdates });
      return existingWindow ? 'restored' : true;
    });
  }

  /**
   * Update a shipment
   * @param id - Shipment ID
   * @param updates - Fields to update
   */
  async updateShipment(id: string, updates: Partial<Shipment>): Promise<void> {
    await firestore.collection(this.collection).doc(id).update({
      ...updates,
      updatedAt: new Date(),
    });
  }

  /**
   * Get all shipments (optionally filtered by status)
   * @param status - Optional status filter
   * @returns Array of shipments
   */
  async getAllShipments(status?: string): Promise<Shipment[]> {
    let query: any = firestore.collection(this.collection);

    if (status) {
      query = query.where('status', '==', status);
    }

    const snapshot = await query.orderBy('createdAt', 'desc').get();

    return snapshot.docs.map((doc: any) => {
      const data = doc.data();
      return this.mapToShipment(doc.id, data);
    });
  }

  async getAdminPage(
    limit: number,
    cursor?: string,
  ): Promise<{ items: Shipment[]; hasMore: boolean; nextCursor: string | null; total: number }> {
    const collection = firestore.collection(this.collection);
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
      items: docs.map((doc) => this.mapToShipment(doc.id, doc.data())),
      hasMore: snapshot.docs.length > limit,
      nextCursor: snapshot.docs.length > limit ? docs[docs.length - 1].id : null,
      total: countSnapshot.data().count,
    };
  }

  /**
   * Delete a shipment
   * @param id - Shipment ID
   */
  async deleteShipment(id: string): Promise<void> {
    await firestore.collection(this.collection).doc(id).delete();
  }

  /**
   * Get shipments by user ID (through order lookup)
   * @param userId - User ID
   * @returns Array of shipments
   */
  async getShipmentsByUserId(userId: string): Promise<Shipment[]> {
    // This would require getting orders first, then finding shipments
    // For now, we'll return an empty array and implement later if needed
    return [];
  }

  private toDate(value: any): Date | undefined {
    if (!value) {
      return undefined;
    }
    if (typeof value.toDate === 'function') {
      return value.toDate();
    }
    return new Date(value);
  }

  /**
   * Map Firestore data to Shipment model
   * @param id - Document ID
   * @param data - Firestore document data
   * @returns Shipment object
   */
  private mapToShipment(id: string, data: any): Shipment {
    const createdAt = (this.toDate(data.createdAt) ?? data.createdAt) as Date;
    const updatedAt = (this.toDate(data.updatedAt) ?? data.updatedAt) as Date;
    const deliveredAt = this.toDate(data.deliveredAt);
    const collectedAt = this.toDate(data.collectedAt);
    const collectionDeadlineAt = this.toDate(data.collectionDeadlineAt);

    return {
      id,
      orderId: data.orderId,
      deliveryType: data.deliveryType,
      shippingOptionId: data.shippingOptionId,
      provider: data.provider,
      checkoutIdentifier: data.checkoutIdentifier,
      pickupPoint: data.pickupPoint,
      sendcloudId: data.sendcloudId,
      trackingNumber: data.trackingNumber,
      trackingUrl: data.trackingUrl,
      carrier: data.carrier,
      status: data.status,
      ...(data.pickupStatus ? { pickupStatus: data.pickupStatus } : {}),
      labelUrl: data.labelUrl,
      parcel: data.parcel,
      createdAt,
      updatedAt,
      ...(deliveredAt ? { deliveredAt } : {}),
      ...(collectedAt ? { collectedAt } : {}),
      ...(collectionDeadlineAt ? { collectionDeadlineAt } : {}),
    };
  }
}
