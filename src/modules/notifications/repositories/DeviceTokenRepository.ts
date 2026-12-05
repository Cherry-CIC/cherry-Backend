import { createHash } from 'crypto';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { firestore } from '../../../shared/config/firebaseConfig';
import { DevicePlatform, DeviceToken } from '../model/DeviceToken';

export class DeviceTokenRepository {
  private readonly db = firestore;
  private readonly collectionName = 'notification_device_tokens';

  async register(userId: string, token: string, platform: DevicePlatform): Promise<DeviceToken> {
    const id = this.getDocumentId(token);
    const ref = this.db.collection(this.collectionName).doc(id);
    const existing = await ref.get();
    const now = new Date();

    await ref.set({
      userId,
      token,
      platform,
      ...(existing.exists ? {} : { createdAt: FieldValue.serverTimestamp() }),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });

    return {
      id,
      userId,
      token,
      platform,
      createdAt: this.toDate(existing.data()?.createdAt) ?? now,
      updatedAt: now,
    };
  }

  async remove(userId: string, token: string): Promise<boolean> {
    const ref = this.db.collection(this.collectionName).doc(this.getDocumentId(token));
    return this.db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists || snapshot.data()?.userId !== userId) return false;
      transaction.delete(ref);
      return true;
    });
  }

  async getByUserId(userId: string): Promise<DeviceToken[]> {
    const snapshot = await this.db
      .collection(this.collectionName)
      .where('userId', '==', userId)
      .get();

    return snapshot.docs.map((doc) => {
      const data = doc.data();
      return {
        id: doc.id,
        userId: data.userId,
        token: data.token,
        platform: data.platform,
        createdAt: this.toDate(data.createdAt) ?? new Date(0),
        updatedAt: this.toDate(data.updatedAt) ?? new Date(0),
      } as DeviceToken;
    });
  }

  private getDocumentId(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private toDate(value: unknown): Date | undefined {
    if (value instanceof Timestamp) return value.toDate();
    if (value instanceof Date) return value;
    return undefined;
  }
}
