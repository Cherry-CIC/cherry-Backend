import {
  assertOwner,
  assertOwnedProductImages,
  ListingSafetyError,
} from '../../../shared/utils/listingSafety';
import { publicationPermitsDisplay } from '../../../shared/utils/publicListing';
import {
  validateListingCategory,
  validateListingDepartment,
} from '../validators/listingCategories';
import { parseListingEdit } from '../validators/productValidator';
import type { UpdateProductData } from '../services/ProductService';
import { firestore } from '../../../shared/config/firebaseConfig';
import { Product, ProductStatus } from '../model/Product';
import { FieldPath, Timestamp, FieldValue } from 'firebase-admin/firestore';

export interface ProductListFilters {
  userId?: string;
  categoryId?: string;
  charityId?: string;
  size?: string;
  quality?: string;
  status?: ProductStatus;
  minPrice?: number;
  maxPrice?: number;
}

export interface ProductQueryCursor {
  createdAt: Date | Timestamp;
  id: string;
}

export interface ProductQueryPage {
  items: Product[];
  hasMore: boolean;
  // Keep database precision separate from public product dates.
  cursors?: ProductQueryCursor[];
}

export class ProductRepository {
  constructor(private readonly db: FirebaseFirestore.Firestore = firestore) {}
  private collectionName = 'products';

  async getAll(): Promise<Product[]> {
    const snapshot = await this.db.collection(this.collectionName).get();
    return snapshot.docs.map((doc) => this.mapToProduct(doc.id, doc.data()));
  }

  async getAdminPage(
    limit: number,
    cursor?: string,
  ): Promise<{ items: Product[]; hasMore: boolean; nextCursor: string | null; total: number }> {
    const collection = this.db.collection(this.collectionName);
    let query: FirebaseFirestore.Query = collection
      .orderBy('updatedAt', 'desc')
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
      items: docs.map((doc) => this.mapToProduct(doc.id, doc.data())),
      hasMore: snapshot.docs.length > limit,
      nextCursor: snapshot.docs.length > limit ? docs[docs.length - 1].id : null,
      total: countSnapshot.data().count,
    };
  }

  async getById(id: string, publicOnly = false): Promise<Product | null> {
    const doc = await this.db.collection(this.collectionName).doc(id).get();
    if (!doc.exists) {
      return null;
    }
    const data = doc.data()!;
    if (publicOnly && !publicationPermitsDisplay(data)) return null;
    return this.mapToProduct(doc.id, data);
  }

  async create(product: Product): Promise<Product> {
    const ref = this.db.collection(this.collectionName).doc();
    const stored = {
      ...product,
      hasSales: false,
      hasBeenEdited: false,
    };
    await this.db.runTransaction(async (tx) => {
      const deleting = await tx.get(
        this.db.collection('account_deletions').doc(product.userId),
      );
      if (deleting.exists)
        throw new ListingSafetyError(
          409,
          'ACCOUNT_DELETION_PENDING',
          'Account deletion is in progress.',
        );
      tx.create(ref, {
        ...stored,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    });
    return {
      ...stored,
      id: ref.id,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  }

  private async getCategoryName(
    tx: FirebaseFirestore.Transaction,
    categoryId: string,
  ): Promise<string> {
    const category =
      typeof categoryId === 'string' && categoryId.trim() && !categoryId.includes('/')
        ? await tx.get(this.db.collection('categories').doc(categoryId))
        : undefined;
    const name = category?.exists ? category.data()?.name : undefined;
    if (typeof name !== 'string' || !name.trim())
      throw new ListingSafetyError(
        400,
        'LISTING_INVALID_CATEGORY',
        'Choose an existing category.',
      );
    return name;
  }

  async update(
    id: string,
    input: UpdateProductData,
    uid: string,
  ): Promise<Product> {
    const edit = parseListingEdit(input);
    if (edit.product_images) {
      assertOwnedProductImages(edit.product_images, uid);
    }
    const ref = this.db.collection(this.collectionName).doc(id);
    return this.db.runTransaction(async (tx) => {
      const doc = await tx.get(ref);
      if (!doc.exists)
        throw new ListingSafetyError(
          404,
          'LISTING_NOT_FOUND',
          'Listing not found.',
        );
      const data = doc.data()!;
      assertOwner(data, uid);
      if (
        !['active', 'unlisted'].includes(data.status) ||
        !Number.isSafeInteger(data.number) ||
        data.number <= 0
      ) {
        throw new ListingSafetyError(
          409,
          'LISTING_NOT_EDITABLE',
          'This listing cannot be edited in its current state.',
        );
      }
      const orders = await tx.get(
        this.db.collection('orders').where('productId', '==', id),
      );
      if (orders.docs.some((order) => this.isActiveReservation(order.data())))
        throw new ListingSafetyError(
          409,
          'LISTING_PAYMENT_PENDING',
          'A payment is in progress for this listing.',
        );
      if (
        data.hasSales === true ||
        orders.docs.some((order) => order.data().paymentStatus === 'succeeded')
      )
        throw new ListingSafetyError(
          409,
          'LISTING_HAS_SALES',
          'Listings with a purchase history cannot be edited.',
        );
      // Firestore may retry with a newer description. Apply defaults to this attempt only.
      const { categoryConfirmation, ...changes } = edit;
      const moved = !!changes.categoryId && changes.categoryId !== data.categoryId;
      if (moved && data.subcategoryId && !changes.subcategoryId) {
        throw new ListingSafetyError(
          400,
          'LISTING_INVALID_CATEGORY',
          'Choose an item type in the new category.',
        );
      }
      if (
        changes.categoryId || changes.subcategoryId ||
        data.subcategoryId || categoryConfirmation
      ) {
        // Inspect the merged state here, after the transaction checks. A
        // sparse edit must neither clear a restriction nor force a new popup.
        if (changes.subcategoryId && data.description === undefined) {
          changes.description ??= '';
        }
        const item = { ...data, ...changes } as Product;
        validateListingCategory(
          await this.getCategoryName(tx, item.categoryId),
          item,
          categoryConfirmation,
          moved || item.subcategoryId !== data.subcategoryId,
        );
      }
      const updates = {
        ...changes,
        hasBeenEdited: true,
        updatedAt: new Date(),
      };
      tx.update(ref, updates);
      return this.mapToProduct(id, { ...data, ...updates });
    });
  }

  async changeAvailability(
    id: string,
    uid: string,
    status: 'active' | 'unlisted' | 'delete',
  ): Promise<Product | null> {
    const ref = this.db.collection(this.collectionName).doc(id);
    const result = await this.db.runTransaction(async (tx): Promise<Product | null> => {
      const doc = await tx.get(ref);
      if (!doc.exists)
        throw new ListingSafetyError(
          404,
          'LISTING_NOT_FOUND',
          'Listing not found.',
        );
      const data = doc.data()!;
      assertOwner(data, uid);
      const orders = await tx.get(
        this.db.collection('orders').where('productId', '==', id),
      );
      if (orders.docs.some((order) => this.isActiveReservation(order.data())))
        throw new ListingSafetyError(
          409,
          'LISTING_PAYMENT_PENDING',
          'A payment is in progress for this listing.',
        );
      if (
        status === 'delete' &&
        (data.hasSales === true ||
          orders.docs.some(
            (order) => order.data().paymentStatus === 'succeeded',
          ))
      )
        throw new ListingSafetyError(
          409,
          'LISTING_HAS_SALES',
          'Purchased listings must be retained.',
        );
      if (status !== 'delete' && (data.status === 'sold' || data.number <= 0))
        throw new ListingSafetyError(
          409,
          'LISTING_NOT_AVAILABLE',
          'This listing has no available stock.',
        );
      if (status === 'delete') {
        const reports = await tx.get(
          this.db.collection('reports').where('targetId', '==', id),
        );
        if (
          data.hidden === true ||
          data.moderationStatus === 'hidden' ||
          data.retentionHold === true ||
          reports.docs.some(
            (report) =>
              report.get('targetType') === 'product' &&
              !['resolved', 'rejected'].includes(report.get('status')),
          )
        )
          throw new ListingSafetyError(
            409,
            'LISTING_REVIEW_REQUIRED',
            'This listing needs to be reviewed before it can be deleted.',
          );
        tx.delete(ref);
        return null;
      }
      if (data.status === status) return this.mapToProduct(id, data);
      if (status === 'active') {
        const name = await this.getCategoryName(tx, data.categoryId);
        if (data.subcategoryId) {
          validateListingCategory(name, data as Product, undefined, false);
        } else {
          // Older listings still need the department check, but have no item type to validate.
          validateListingDepartment(name);
        }
      }
      const updates = {
        status,
        updatedAt: new Date(),
      };
      tx.update(ref, updates);
      return this.mapToProduct(id, { ...data, ...updates });
    });
    if (status === 'delete') await this.deleteLikesByProductId(id);
    return result;
  }

  private async deleteLikesByProductId(productId: string): Promise<void> {
    while (true) {
      const snapshot = await this.db
        .collection('user_likes')
        .where('productId', '==', productId)
        .limit(450)
        .get();
      if (snapshot.empty) return;
      const batch = this.db.batch();
      snapshot.docs.forEach((like) => batch.delete(like.ref));
      await batch.commit();
      if (snapshot.size < 450) return;
    }
  }

  async getProductsByCategory(categoryId: string): Promise<Product[]> {
    const snapshot = await this.db
      .collection(this.collectionName)
      .where('categoryId', '==', categoryId)
      .get();

    return snapshot.docs.map((doc) => this.mapToProduct(doc.id, doc.data()));
  }

  async getByUserId(userId: string): Promise<Product[]> {
    const snapshot = await this.db
      .collection(this.collectionName)
      .where('userId', '==', userId)
      .get();

    return snapshot.docs.map((doc) => this.mapToProduct(doc.id, doc.data()));
  }

  async getProductsByCharity(charityId: string): Promise<Product[]> {
    const snapshot = await this.db
      .collection(this.collectionName)
      .where('charityId', '==', charityId)
      .get();

    return snapshot.docs.map((doc) => this.mapToProduct(doc.id, doc.data()));
  }

  async getPageByFilters(
    filters: ProductListFilters = {},
    limit: number,
    cursor?: ProductQueryCursor,
    publicOnly = false,
  ): Promise<ProductQueryPage> {
    let query: FirebaseFirestore.Query = this.db.collection(
      this.collectionName,
    );

    if (filters.userId) {
      query = query.where('userId', '==', filters.userId);
    }

    if (filters.categoryId) {
      query = query.where('categoryId', '==', filters.categoryId);
    }

    if (filters.charityId) {
      query = query.where('charityId', '==', filters.charityId);
    }

    if (filters.size) {
      query = query.where('size', '==', filters.size);
    }

    if (filters.quality) {
      query = query.where('quality', '==', filters.quality);
    }

    if (filters.status) {
      query = query.where('status', '==', filters.status);
    }

    if (typeof filters.minPrice === 'number') {
      query = query.where('price', '>=', filters.minPrice);
    }

    if (typeof filters.maxPrice === 'number') {
      query = query.where('price', '<=', filters.maxPrice);
    }

    query = query
      .orderBy('createdAt', 'desc')
      .orderBy(FieldPath.documentId(), 'desc');

    if (cursor) {
      query = query.startAfter(cursor.createdAt, cursor.id);
    }

    const snapshot = await query.limit(limit + 1).get();
    const docs = snapshot.docs.slice(0, limit);

    return {
      items: docs.map((doc) => {
        const data = doc.data();
        // Preserve the scan position even when a whole batch is unpublished.
        // Check the raw status before legacy stock normalisation can change it.
        const product = this.mapToProduct(doc.id, data);
        if (publicOnly && !publicationPermitsDisplay(data)) {
          product.status = 'unlisted';
        }
        return product;
      }),
      hasMore: snapshot.docs.length > limit,
      cursors: docs.map((doc) => ({
        id: doc.id,
        createdAt: doc.data().createdAt,
      })),
    };
  }
  /**
   * Adjust the likes count by a signed delta.
   * Guarantees the likes never go below zero.
   */
  async adjustLikes(id: string, delta: number): Promise<Product | null> {
    const docRef = this.db.collection(this.collectionName).doc(id);
    const doc = await docRef.get();

    if (!doc.exists) {
      return null;
    }

    const data = doc.data() as Product;
    const currentLikes = typeof data.likes === 'number' ? data.likes : 0;
    const newLikes = Math.max(0, currentLikes + delta);

    await docRef.update({
      likes: newLikes,
      updatedAt: FieldValue.serverTimestamp(),
    });

    return this.getById(id);
  }

  private mapToProduct(
    id: string,
    data: FirebaseFirestore.DocumentData,
  ): Product {
    return {
      id,
      ...data,
      status: this.resolveProductStatus(data),
      createdAt:
        data.createdAt instanceof Timestamp
          ? data.createdAt.toDate()
          : data.createdAt,
      updatedAt:
        data.updatedAt instanceof Timestamp
          ? data.updatedAt.toDate()
          : data.updatedAt,
    } as Product;
  }

  private resolveProductStatus(
    data: FirebaseFirestore.DocumentData,
  ): ProductStatus {
    if (['active', 'unlisted', 'sold'].includes(data.status)) {
      return data.status;
    }

    return typeof data.number === 'number' && data.number > 0
      ? 'active'
      : 'sold';
  }

  private isActiveReservation(
    data: FirebaseFirestore.DocumentData,
  ): boolean {
    if (data.status !== 'pending_payment' || data.reservationActive !== true) {
      return false;
    }
    const expiresAt =
      typeof data.paymentExpiresAt?.toDate === 'function'
        ? data.paymentExpiresAt.toDate()
        : new Date(data.paymentExpiresAt);
    return !Number.isNaN(expiresAt.getTime()) && expiresAt.getTime() > Date.now();
  }
}
