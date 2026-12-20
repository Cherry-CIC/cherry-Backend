import { FieldPath, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { createHash } from 'crypto';
import { firestore } from '../../../shared/config/firebaseConfig';
import { Notification, NotificationType } from '../model/Notification';

export interface CreateNotificationInput {
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  data?: Record<string, string>;
  dedupeKey?: string;
}

export type PushDeliveryStatus = 'pending' | 'sending' | 'sent';

export class NotificationRepository {
  constructor(private readonly db = firestore) {}

  async create(
    input: CreateNotificationInput,
    tx?: FirebaseFirestore.Transaction,
  ): Promise<Notification> {
    const { dedupeKey, ...notificationInput } = input;
    const ref = dedupeKey
      ? this.db.collection('notifications').doc(
          createHash('sha256').update(`${input.userId}:${dedupeKey}`).digest('hex'),
        )
      : this.db.collection('notifications').doc();
    const createdAt = new Date();
    const document = {
      ...notificationInput,
      readAt: null,
      createdAt,
      pushDeliveryStatus: 'pending' as PushDeliveryStatus,
    };
    if (tx) {
      // The originating action and its inbox entry must commit together.
      tx.create(ref, document);
    } else if (dedupeKey) {
      try {
        await ref.create(document);
      } catch (error: any) {
        if (error?.code !== 6 && error?.code !== 'already-exists') throw error;
        const existing = await ref.get();
        if (!existing.exists) throw error;
        return this.map(ref.id, existing.data()!);
      }
    } else {
      await ref.set(document);
    }
    return { id: ref.id, ...notificationInput, createdAt };
  }

  async listForUser(userId: string, limit: number, cursor?: string): Promise<{
    notifications: Notification[];
    nextCursor: string | null;
    hasMore: boolean;
  }> {
    let query: FirebaseFirestore.Query = this.db
      .collection('notifications')
      .where('userId', '==', userId)
      .orderBy('createdAt', 'desc')
      .orderBy(FieldPath.documentId(), 'desc');

    if (cursor) {
      const cursorDoc = await this.db.collection('notifications').doc(cursor).get();
      if (!cursorDoc.exists) throw new Error('cursor_not_found');
      query = query.startAfter(cursorDoc);
    }

    const snapshot = await query.limit(limit + 1).get();
    const docs = snapshot.docs.slice(0, limit);
    return {
      notifications: docs.map((doc) => this.map(doc.id, doc.data())),
      nextCursor: snapshot.docs.length > limit ? docs[docs.length - 1].id : null,
      hasMore: snapshot.docs.length > limit,
    };
  }

  async markRead(userId: string, notificationId: string): Promise<boolean> {
    const ref = this.db.collection('notifications').doc(notificationId);
    const snapshot = await ref.get();
    if (!snapshot.exists || snapshot.data()?.userId !== userId) return false;
    await ref.update({ readAt: FieldValue.serverTimestamp() });
    return true;
  }

  async markAllRead(userId: string): Promise<number> {
    const snapshot = await this.db.collection('notifications')
      .where('userId', '==', userId)
      .where('readAt', '==', null)
      .get();
    if (snapshot.empty) return 0;
    for (let index = 0; index < snapshot.docs.length; index += 450) {
      const batch = this.db.batch();
      snapshot.docs.slice(index, index + 450).forEach((doc) => {
        batch.update(doc.ref, { readAt: FieldValue.serverTimestamp() });
      });
      await batch.commit();
    }
    return snapshot.size;
  }

  async unreadCount(userId: string): Promise<number> {
    const snapshot = await this.db.collection('notifications')
      .where('userId', '==', userId)
      .where('readAt', '==', null)
      .count()
      .get();
    return snapshot.data().count;
  }

  async claimPushDelivery(notificationId: string): Promise<boolean> {
    const ref = this.db.collection('notifications').doc(notificationId);
    return this.db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) return false;
      const data = snapshot.data() ?? {};
      if (data.pushDeliveryStatus === 'sent') return false;

      const claimedAt = data.pushDeliveryClaimedAt?.toDate?.() as Date | undefined;
      const claimIsFresh = claimedAt && Date.now() - claimedAt.getTime() < 5 * 60 * 1000;
      if (data.pushDeliveryStatus === 'sending' && claimIsFresh) return false;

      transaction.update(ref, {
        pushDeliveryStatus: 'sending',
        pushDeliveryClaimedAt: FieldValue.serverTimestamp(),
      });
      return true;
    });
  }

  async completePushDelivery(notificationId: string): Promise<void> {
    await this.db.collection('notifications').doc(notificationId).update({
      pushDeliveryStatus: 'sent',
      pushDeliveryClaimedAt: FieldValue.delete(),
    });
  }

  async resetPushDelivery(notificationId: string): Promise<void> {
    await this.db.collection('notifications').doc(notificationId).update({
      pushDeliveryStatus: 'pending',
      pushDeliveryClaimedAt: FieldValue.delete(),
    });
  }

  private map(id: string, data: FirebaseFirestore.DocumentData): Notification {
    return {
      id,
      userId: data.userId,
      type: data.type,
      title: data.title,
      body: data.body,
      ...(data.data ? { data: data.data } : {}),
      ...(data.readAt ? { readAt: this.toDate(data.readAt) } : {}),
      createdAt: this.toDate(data.createdAt),
    };
  }

  private toDate(value: unknown): Date {
    if (value instanceof Timestamp) return value.toDate();
    const date = new Date(value as string | number | Date);
    return Number.isNaN(date.getTime()) ? new Date(0) : date;
  }
}
