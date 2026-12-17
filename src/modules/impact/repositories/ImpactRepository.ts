import { FieldValue } from 'firebase-admin/firestore';
import { firestore } from '../../../shared/config/firebaseConfig';
import { Order } from '../../order/model/Order';

const MAX_LINKED_PROFILES = 5;

const hasConflictingIdentity = (
  record: Record<string, unknown>,
  userId: string,
): boolean =>
  ['id', 'firebaseUid'].some(
    (field) => record[field] !== undefined && record[field] !== userId,
  );

export class ImpactRepository {
  constructor(private readonly db = firestore) {}

  async getOrdersForUser(userId: string): Promise<Order[]> {
    const orders = this.db.collection('orders');

    const [boughtSnapshot, soldSnapshot] = await Promise.all([
      orders.where('userId', '==', userId).get(),
      orders.where('sellerId', '==', userId).get(),
    ]);

    const ordersById = new Map<string, Order>();
    for (const doc of [...boughtSnapshot.docs, ...soldSnapshot.docs]) {
      ordersById.set(doc.id, { id: doc.id, ...doc.data() } as Order);
    }

    return [...ordersById.values()];
  }

  async getVisibilityForUser(userId: string): Promise<boolean> {
    const users = this.db.collection('users');
    const [canonicalDoc, linkedSnapshot] = await Promise.all([
      users.doc(userId).get(),
      users.where('id', '==', userId).limit(MAX_LINKED_PROFILES).get(),
    ]);

    const canonical =
      canonicalDoc.exists && canonicalDoc.data()
        ? (canonicalDoc.data() as Record<string, unknown>)
        : undefined;

    if (
      canonical &&
      !hasConflictingIdentity(canonical, userId) &&
      typeof canonical.impactVisibleOnProfile === 'boolean'
    ) {
      return canonical.impactVisibleOnProfile;
    }

    const linkedBooleans = linkedSnapshot.docs
      .filter((doc) => doc.id !== userId)
      .map((doc) => doc.data() as Record<string, unknown>)
      .filter((record) => !hasConflictingIdentity(record, userId))
      .map((record) => record.impactVisibleOnProfile)
      .filter((value): value is boolean => typeof value === 'boolean');

    if (linkedBooleans.length > 0) {
      // Fail closed if multiple legacy profile records disagree.
      return linkedBooleans.every(Boolean);
    }

    return true;
  }

  async setVisibilityForUser(
    userId: string,
    visibleOnProfile: boolean,
  ): Promise<boolean> {
    const users = this.db.collection('users');
    const [canonicalDoc, linkedSnapshot] = await Promise.all([
      users.doc(userId).get(),
      users.where('id', '==', userId).limit(MAX_LINKED_PROFILES).get(),
    ]);

    const updates: Promise<unknown>[] = [];

    if (canonicalDoc.exists) {
      const data = (canonicalDoc.data() ?? {}) as Record<string, unknown>;
      if (hasConflictingIdentity(data, userId)) {
        throw new Error('Conflicting profile identity');
      }
      updates.push(
        users.doc(userId).update({
          impactVisibleOnProfile: visibleOnProfile,
          updatedAt: FieldValue.serverTimestamp(),
        }),
      );
    }

    for (const doc of linkedSnapshot.docs) {
      if (doc.id === userId) {
        continue;
      }
      const data = (doc.data() ?? {}) as Record<string, unknown>;
      if (!hasConflictingIdentity(data, userId)) {
        updates.push(
          doc.ref.update({
            impactVisibleOnProfile: visibleOnProfile,
            updatedAt: FieldValue.serverTimestamp(),
          }),
        );
      }
    }

    if (updates.length === 0) {
      // Never overwrite a profile created between the lookup and this write.
      await users.doc(userId).create({
        id: userId,
        firebaseUid: userId,
        impactVisibleOnProfile: visibleOnProfile,
        updatedAt: FieldValue.serverTimestamp(),
      });
      return visibleOnProfile;
    }

    await Promise.all(updates);
    return visibleOnProfile;
  }
}
