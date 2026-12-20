import { firestore, admin } from '../../../shared/config/firebaseConfig';
import { User } from '../model/User';
import { Timestamp, FieldValue, WriteBatch } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import {
  deletionBarrierId,
  RECOMMENDED_FEEDS_COLLECTION,
} from '../../products/repositories/RecommendedFeedRepository';

const DELETED_USER_MARKER = 'deleted_user';
const DELETED_EMAIL_MARKER = 'deleted@anonymous.invalid';
const REDACTED_VALUE = 'REDACTED';
const FIRESTORE_BATCH_LIMIT = 450;

const encodeUserCursor = (createdAt: Date | undefined, id: string): string =>
  Buffer.from(JSON.stringify({
    createdAt: createdAt?.getTime() ?? 0,
    id,
  })).toString('base64url');

const decodeUserCursor = (cursor: string): { createdAt: number; id: string } => {
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      createdAt?: unknown;
      id?: unknown;
    };
    if (!Number.isFinite(value.createdAt) || typeof value.id !== 'string' || !value.id) {
      throw new Error('Invalid cursor');
    }
    return { createdAt: value.createdAt as number, id: value.id };
  } catch {
    throw new Error('Invalid cursor');
  }
};

interface StorageFileLike {
  name: string;
  delete(): Promise<unknown>;
}

interface StorageBucketLike {
  getFiles(options?: { prefix?: string }): Promise<[StorageFileLike[], ...unknown[]]>;
}

const chunk = <T>(items: T[], size: number): T[][] => {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
};

export class UserRepository {
  private db = firestore;
  private collectionName = 'users';

  constructor(private readonly mediaBucket?: StorageBucketLike) {}

  async getAll(): Promise<User[]> {
    const snapshot = await this.db.collection(this.collectionName).get();
    return snapshot.docs.map((doc) => {
      const data = doc.data();
      return {
        id: doc.id,
        ...data,
        createdAt:
          data.createdAt instanceof Timestamp
            ? data.createdAt.toDate()
            : data.createdAt,
        updatedAt:
          data.updatedAt instanceof Timestamp
            ? data.updatedAt.toDate()
            : data.updatedAt,
      } as User;
    });
  }

  async getAdminPage(
    limit: number,
    cursor?: string,
  ): Promise<{ items: User[]; hasMore: boolean; nextCursor: string | null; total: number }> {
    const collection = this.db.collection(this.collectionName);
    const snapshot = await collection.get();
    const enrichedUsers = await Promise.all(
      snapshot.docs.map(async (doc) => {
        const data = doc.data();
        const firebaseUid = typeof data.id === 'string' ? data.id : doc.id;
        let createdAt = data.createdAt instanceof Timestamp ? data.createdAt.toDate() : data.createdAt;
        let authUser: admin.auth.UserRecord | undefined;
        if (firebaseUid) {
          try {
            authUser = await admin.auth().getUser(firebaseUid);
          } catch {
            authUser = undefined;
          }
        }

        if (authUser?.customClaims?.admin === true) return null;
        if (!createdAt && authUser?.metadata.creationTime) {
          createdAt = new Date(authUser.metadata.creationTime);
        }

        return {
          id: doc.id,
          ...data,
          createdAt,
          updatedAt: data.updatedAt instanceof Timestamp ? data.updatedAt.toDate() : data.updatedAt,
        } as User;
      }),
    );

    const visibleUsers = enrichedUsers.filter((user): user is User => user !== null);

    visibleUsers.sort((a, b) => {
      const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return timeB - timeA || (b.id ?? '').localeCompare(a.id ?? '');
    });

    const decodedCursor = cursor ? decodeUserCursor(cursor) : null;
    const startIndex = decodedCursor
      ? visibleUsers.findIndex((user) => {
          const createdAt = user.createdAt ? new Date(user.createdAt).getTime() : 0;
          const id = user.id ?? '';
          return createdAt < decodedCursor.createdAt ||
            (createdAt === decodedCursor.createdAt && id < decodedCursor.id);
        })
      : 0;
    if (decodedCursor && startIndex < 0) {
      return { items: [], hasMore: false, nextCursor: null, total: visibleUsers.length };
    }

    const pageStart = decodedCursor ? startIndex : 0;
    const items = visibleUsers.slice(pageStart, pageStart + limit);
    const hasMore = pageStart + items.length < visibleUsers.length;
    const lastItem = items[items.length - 1];

    return {
      items,
      hasMore,
      nextCursor: hasMore && lastItem ? encodeUserCursor(lastItem.createdAt, lastItem.id ?? '') : null,
      total: visibleUsers.length,
    };
  }

  async getById(id: string): Promise<User | null> {
    const querySnap = await this.db
      .collection(this.collectionName)
      .where("id", "==", id)
      .limit(1)
      .get();

    if (querySnap.empty) {
      return null;
    }

    const doc = querySnap.docs[0];
    const data = doc.data()!;

    return {
      id: doc.id,
      ...data,
      createdAt:
        data.createdAt instanceof Timestamp
          ? data.createdAt.toDate()
          : data.createdAt,
      updatedAt:
        data.updatedAt instanceof Timestamp
          ? data.updatedAt.toDate()
          : data.updatedAt,
    } as User;
  }

  async getByFirebaseUid(firebaseUid: string): Promise<User | null> {
    const snapshot = await this.db
      .collection(this.collectionName)
      .where('id', '==', firebaseUid)
      .get();

    if (snapshot.empty) {
      return null;
    }

    const doc = snapshot.docs[0];
    const data = doc.data();

    return {
      id: doc.id,
      ...data,
      createdAt:
        data.createdAt instanceof Timestamp
          ? data.createdAt.toDate()
          : data.createdAt,
      updatedAt:
        data.updatedAt instanceof Timestamp
          ? data.updatedAt.toDate()
          : data.updatedAt,
    } as User;
  }

  async getByEmail(email: string): Promise<User | null> {
    const snapshot = await this.db
      .collection(this.collectionName)
      .where('email', '==', email)
      .get();

    if (snapshot.empty) {
      return null;
    }

    const doc = snapshot.docs[0];
    const data = doc.data();

    return {
      id: doc.id,
      ...data,
      createdAt:
        data.createdAt instanceof Timestamp
          ? data.createdAt.toDate()
          : data.createdAt,
      updatedAt:
        data.updatedAt instanceof Timestamp
          ? data.updatedAt.toDate()
          : data.updatedAt,
    } as User;
  }

  async create(
    user: Omit<User, 'createdAt' | 'updatedAt'>,
  ): Promise<User> {
    // Filter out undefined values to prevent Firestore errors
    const cleanUser = Object.fromEntries(
      Object.entries(user).filter(([, value]) => value !== undefined),
    );

    const docRef = await this.db.collection(this.collectionName).add({
      ...cleanUser,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });

    return {
      id: docRef.id,
      ...user,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  }

  async update(
    id: string,
    user: Partial<Omit<User, 'id' | 'createdAt' | 'updatedAt'>>,
  ): Promise<User | null> {
    const docRef = this.db.collection(this.collectionName).doc(id);
    const doc = await docRef.get();

    if (!doc.exists) {
      return null;
    }

    await docRef.update({
      ...user,
      updatedAt: FieldValue.serverTimestamp(),
    });

    return this.getById(id);
  }

  async delete(id: string): Promise<boolean> {
    const docRef = this.db.collection(this.collectionName).doc(id);
    const doc = await docRef.get();

    if (!doc.exists) {
      return false;
    }

    await docRef.delete();
    return true;
  }

  async deleteAccountData(firebaseUid: string): Promise<{
    deletedUserProfiles: number;
    deletedUnsoldProducts: number;
    anonymisedProducts: number;
    anonymisedOrders: number;
    anonymisedShipments: number;
    deletedLikes: number;
  }> {
    const userProfilesSnapshot = await this.db
      .collection(this.collectionName)
      .where('id', '==', firebaseUid)
      .get();

    const productsSnapshot = await this.db
      .collection('products')
      .where('userId', '==', firebaseUid)
      .get();

    const ordersSnapshot = await this.db
      .collection('orders')
      .where('userId', '==', firebaseUid)
      .get();

    const likesSnapshot = await this.db
      .collection('user_likes')
      .where('userId', '==', firebaseUid)
      .get();

    const charityLikesSnapshot = await this.db
      .collection('charity_likes')
      .where('userId', '==', firebaseUid)
      .get();

    // Stop in-flight requests from recreating a feed after this query.
    // The barrier covers the remaining lifetime of already issued ID tokens.
    const feeds = this.db.collection(RECOMMENDED_FEEDS_COLLECTION);
    await feeds.doc(deletionBarrierId(firebaseUid)).set({
      expiresAt: Timestamp.fromMillis(Date.now() + 60 * 60 * 1000),
    });
    const recommendedFeedsSnapshot = await feeds
      .where('userId', '==', firebaseUid)
      .get();

    const requests = this.db.collection('charity_requests');
    const [asBuyer, asSeller] = await Promise.all([
      requests.where('buyerId', '==', firebaseUid).get(),
      requests.where('sellerId', '==', firebaseUid).get(),
    ]);

    const orderIds = ordersSnapshot.docs.map((doc) => doc.id);
    const soldProductDocs: FirebaseFirestore.QueryDocumentSnapshot[] = [];
    const unsoldProductDocs: FirebaseFirestore.QueryDocumentSnapshot[] = [];

    for (const productDoc of productsSnapshot.docs) {
      const relatedOrders = await this.db
        .collection('orders')
        .where('productId', '==', productDoc.id)
        .limit(1)
        .get();

      if (relatedOrders.empty) {
        unsoldProductDocs.push(productDoc);
      } else {
        soldProductDocs.push(productDoc);
      }
    }

    const shipmentSnapshots = await Promise.all(
      orderIds.map((orderId) =>
        this.db.collection('shipments').where('orderId', '==', orderId).get(),
      ),
    );

    const shipmentDocs = shipmentSnapshots.flatMap((snapshot) => snapshot.docs);

    const uniqueShipmentDocs = Array.from(
      new Map(shipmentDocs.map((doc) => [doc.id, doc])).values(),
    );

    const likeProductAdjustments = new Map<string, number>();
    likesSnapshot.docs.forEach((doc) => {
      const productId = doc.data().productId;
      if (typeof productId === 'string' && productId.length > 0) {
        likeProductAdjustments.set(
          productId,
          (likeProductAdjustments.get(productId) || 0) + 1,
        );
      }
    });

    const likeCharityAdjustments = new Map<string, number>();
    charityLikesSnapshot.docs.forEach((doc) => {
      const charityId = doc.data().charityId;
      if (typeof charityId === 'string' && charityId.length > 0) {
        likeCharityAdjustments.set(
          charityId,
          (likeCharityAdjustments.get(charityId) || 0) + 1,
        );
      }
    });

    const deleteDocRefs = [
      ...userProfilesSnapshot.docs.map((doc) => doc.ref),
      ...unsoldProductDocs.map((doc) => doc.ref),
      ...likesSnapshot.docs.map((doc) => doc.ref),
      ...charityLikesSnapshot.docs.map((doc) => doc.ref),
      ...recommendedFeedsSnapshot.docs.map((doc) => doc.ref),
      this.db.collection('charity_request_preferences').doc(firebaseUid),
      ...asBuyer.docs.map((doc) => doc.ref),
      ...asSeller.docs.map((doc) => doc.ref),
    ];

    for (const refs of chunk(deleteDocRefs, FIRESTORE_BATCH_LIMIT)) {
      const batch: WriteBatch = this.db.batch();
      refs.forEach((ref) => {
        batch.delete(ref);
      });
      await batch.commit();
    }

    for (const [productId, decrementBy] of likeProductAdjustments.entries()) {
      const productRef = this.db.collection('products').doc(productId);
      await this.db.runTransaction(async (transaction) => {
        const productDoc = await transaction.get(productRef);
        if (!productDoc.exists) {
          return;
        }

        const data = productDoc.data() || {};
        const currentLikes =
          typeof data.likes === 'number' && data.likes >= 0 ? data.likes : 0;
        transaction.update(productRef, {
          likes: Math.max(0, currentLikes - decrementBy),
          updatedAt: FieldValue.serverTimestamp(),
        });
      });
    }

    for (const [charityId, decrementBy] of likeCharityAdjustments.entries()) {
      const charityRef = this.db.collection('charities').doc(charityId);
      await this.db.runTransaction(async (transaction) => {
        const charityDoc = await transaction.get(charityRef);
        if (!charityDoc.exists) return;

        const data = charityDoc.data() || {};
        const currentLikes =
          typeof data.likes === 'number' && data.likes >= 0 ? data.likes : 0;
        transaction.update(charityRef, {
          likes: Math.max(0, currentLikes - decrementBy),
          updatedAt: FieldValue.serverTimestamp(),
        });
      });
    }

    for (const doc of soldProductDocs) {
      await doc.ref.update({
        userId: DELETED_USER_MARKER,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    for (const doc of ordersSnapshot.docs) {
      const data = doc.data();
      const shipping = data.shipping || {};
      const address = shipping.address || {};

      await doc.ref.update({
        userId: DELETED_USER_MARKER,
        email: DELETED_EMAIL_MARKER,
        shipping: {
          ...shipping,
          name: REDACTED_VALUE,
          telephone: null,
          address: {
            ...address,
            line1: REDACTED_VALUE,
            line2: null,
            house_number: null,
            city: REDACTED_VALUE,
            state: null,
            postal_code: REDACTED_VALUE,
            country:
              typeof address.country === 'string' && address.country.length > 0
                ? address.country
                : 'GB',
          },
        },
      });
    }

    for (const doc of uniqueShipmentDocs) {
      const data = doc.data();
      const parcel = data.parcel || {};

      await doc.ref.update({
        parcel: {
          ...parcel,
          name: REDACTED_VALUE,
          address: REDACTED_VALUE,
          address_2: null,
          city: REDACTED_VALUE,
          email: null,
          telephone: null,
        },
        updatedAt: new Date(),
      });
    }

    await this.deleteUserProductMedia(firebaseUid);

    return {
      deletedUserProfiles: userProfilesSnapshot.size,
      deletedUnsoldProducts: unsoldProductDocs.length,
      anonymisedProducts: soldProductDocs.length,
      anonymisedOrders: ordersSnapshot.size,
      anonymisedShipments: uniqueShipmentDocs.length,
      deletedLikes: likesSnapshot.size + charityLikesSnapshot.size,
    };
  }

  /** Removes listing uploads, including orphaned files with no Firestore document. */
  private async deleteUserProductMedia(firebaseUid: string): Promise<void> {
    try {
      const bucket = this.mediaBucket ?? getStorage().bucket();
      const prefixes = [`products/${firebaseUid}/`];

      for (const prefix of prefixes) {
        const [files] = await bucket.getFiles({ prefix });
        const results = await Promise.allSettled(files.map((file) => file.delete()));
        const failedFiles = files.filter((_, index) => results[index].status === 'rejected');

        if (failedFiles.length > 0) {
          console.error('Account product media cleanup failed', {
            firebaseUid,
            prefix,
            failedFiles: failedFiles.map((file) => file.name),
            totalFiles: files.length,
          });
        }
      }
    } catch (error) {
      console.error('Account product media listing failed', {
        firebaseUid,
        error,
      });
    }
  }
}
