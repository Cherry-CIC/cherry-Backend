import { getStorage } from 'firebase-admin/storage';
import {
  photoPath,
  isModerationHidden,
  ListingSafetyError,
} from '../../../shared/utils/listingSafety';
import { FieldPath, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { firestore } from '../../../shared/config/firebaseConfig';
import {
  isClosed,
  threeMonthsAfter,
  Report,
  ReportStatus,
  ReportTargetType,
} from '../model/Report';

export interface CreateReportInput {
  reporterId: string;
  targetType: ReportTargetType;
  targetId: string;
  reason: string;
  message?: string;
}

export interface ListReportsInput {
  status?: ReportStatus;
  targetType?: ReportTargetType;
  limit: number;
  cursor?: string;
}

export interface ReportPage {
  reports: Report[];
  nextCursor: string | null;
  hasMore: boolean;
}

const validImage = /^image\/(jpeg|png|webp|heic|heif|gif|avif)$/i;

function listingDetails(data: FirebaseFirestore.DocumentData) {
  return Object.fromEntries(
    [
      'userId',
      'name',
      'description',
      'price',
      'categoryId',
      'charityId',
      'quality',
      'size',
    ]
      .filter((key) => data[key] !== undefined)
      .map((key) => [key, data[key]]),
  );
}

function listingState(data: FirebaseFirestore.DocumentData) {
  if (isModerationHidden(data)) return 'hidden';
  return data.status === 'sold' || data.status === 'unlisted'
    ? data.status
    : 'live';
}

export class ReportRepository {
  constructor(private readonly db = firestore) {}

  async create(input: CreateReportInput): Promise<Report> {
    const ref = this.db.collection('reports').doc();
    const now = new Date();
    const report = {
      reporterId: input.reporterId,
      targetType: input.targetType,
      targetId: input.targetId,
      reason: input.reason,
      ...(input.message ? { message: input.message } : {}),
      status: 'open' as ReportStatus,
      createdAt: now,
      updatedAt: now,
    };
    if (input.targetType === 'product') {
      await this.db.runTransaction(async (transaction) => {
        const productRef = await this.requireProduct(
          transaction,
          input.targetId,
        );
        // Share a write with deletion as well as the product existence read.
        // This prevents a report committing against a concurrently removed listing.
        transaction.update(productRef, {
          reportRevision: FieldValue.increment(1),
        });
        transaction.create(ref, report);
      });
    } else {
      await ref.set(report);
    }
    return { id: ref.id, ...report };
  }

  async list(input: ListReportsInput): Promise<ReportPage> {
    let query: FirebaseFirestore.Query = this.db.collection('reports');
    if (input.status) query = query.where('status', '==', input.status);
    if (input.targetType) {
      query = query.where('targetType', '==', input.targetType);
    }
    query = query
      .orderBy('createdAt', 'desc')
      .orderBy(FieldPath.documentId(), 'desc');
    if (input.cursor) {
      const cursor = await this.db
        .collection('reports')
        .doc(input.cursor)
        .get();
      if (!cursor.exists) throw new Error('cursor_not_found');
      query = query.startAfter(cursor);
    }
    const snapshot = await query.limit(input.limit + 1).get();
    const docs = snapshot.docs.slice(0, input.limit);
    const reports = docs.map((doc) => this.map(doc.id, doc.data()));
    const ids = [
      ...new Set(
        reports
          .filter(
            (r) =>
              r.targetType === 'product' &&
              r.resolution !== 'removed_by_seller' &&
              /^[a-zA-Z0-9_-]{3,50}$/.test(r.targetId),
          )
          .map((r) => r.targetId),
      ),
    ];
    const listings = new Map<string, { state: string; name?: string }>();
    if (ids.length) {
      const products = await this.db.getAll(
        ...ids.map((id) => this.db.collection('products').doc(id)),
        {
          fieldMask: [
            'name',
            'hidden',
            'moderationStatus',
            'status',
            'isHidden',
            'moderationHidden',
            'hiddenAt',
            'deleted',
            'isDeleted',
            'removed',
            'isRemoved',
            'deletedAt',
            'removedAt',
          ],
        },
      );
      for (const product of products) {
        const data = product.data();
        if (data)
          listings.set(product.id, {
            name: data.name,
            state: listingState(data),
          });
      }
    }
    return {
      reports: reports.map((report) => ({
        ...report,
        listing:
          report.targetType !== 'product'
            ? undefined
            : report.resolution === 'removed_by_seller'
              ? { state: 'deleted' }
              : (listings.get(report.targetId) ?? { state: 'unavailable' }),
      })),
      nextCursor:
        snapshot.docs.length > input.limit ? docs[docs.length - 1].id : null,
      hasMore: snapshot.docs.length > input.limit,
    };
  }

  async getById(id: string): Promise<Report | null> {
    const doc = await this.db.collection('reports').doc(id).get();
    return doc.exists ? this.map(doc.id, doc.data()!) : null;
  }

  async detail(id: string) {
    const report = await this.getById(id);
    if (!report) return null;
    if (report.targetType !== 'product') return { report, listing: null };
    if (report.resolution === 'removed_by_seller')
      return {
        report,
        listing: { state: 'deleted', removedAt: report.resolvedAt },
      };
    if (!/^[a-zA-Z0-9_-]{3,50}$/.test(report.targetId))
      return { report, listing: { state: 'unavailable' } };
    const live = (
      await this.db.collection('products').doc(report.targetId).get()
    ).data();
    return {
      report,
      listing: live
        ? {
            ...listingDetails(live),
            state: listingState(live),
            imageCount: live.product_images?.length ?? 0,
          }
        : { state: 'unavailable' },
    };
  }

  async photo(id: string, index: number) {
    const report = await this.getById(id);
    if (
      report?.targetType !== 'product' ||
      report.resolution === 'removed_by_seller' ||
      !/^[a-zA-Z0-9_-]{3,50}$/.test(report.targetId) ||
      !Number.isSafeInteger(index) ||
      index < 0
    )
      return null;
    const live = (
      await this.db.collection('products').doc(report.targetId).get()
    ).data();
    if (!live?.product_images?.[index] || !live.userId) return null;
    const bucket = getStorage().bucket();
    const path = photoPath(
      live.product_images[index],
      live.userId,
      bucket.name,
    );
    if (!path) return null;
    try {
      const file = bucket.file(path);
      const [meta] = await file.getMetadata();
      // Stored size only bounds the response when the object is unencoded.
      const size = Number(meta.size);
      if (
        (meta.contentEncoding != null &&
          meta.contentEncoding.trim().toLowerCase() !== 'identity') ||
        !meta.generation ||
        !Number.isSafeInteger(size) ||
        size <= 0 ||
        !validImage.test(meta.contentType ?? '') ||
        size > 10 * 1024 * 1024
      )
        return null;
      const [bytes] = await bucket
        .file(path, { generation: meta.generation })
        .download({ decompress: false });
      return { bytes, type: meta.contentType! };
    } catch (error) {
      if ((error as { code?: number })?.code === 404) return null;
      throw error;
    }
  }

  async updateStatus(
    id: string,
    status: ReportStatus,
    adminId: string,
    note?: string,
    expected?: { updatedAt: string },
  ): Promise<Report | null> {
    const ref = this.db.collection('reports').doc(id);
    const closed = isClosed(status);
    const exists = await this.db.runTransaction(async (transaction) => {
      const doc = await transaction.get(ref);
      if (!doc.exists) return false;
      const data = doc.data()!;
      if (data.resolution === 'removed_by_seller') {
        throw new ListingSafetyError(
          409,
          'REPORT_CLOSED',
          'The seller removed this listing.',
        );
      }
      const conflict = new ListingSafetyError(
        409,
        'REPORT_CHANGED',
        'Refresh this report before saving.',
      );
      if (
        expected &&
        this.toDate(data.updatedAt).toISOString() !== expected.updatedAt
      )
        throw conflict;
      const updates: Record<string, unknown> = {
        status,
        updatedAt: FieldValue.serverTimestamp(),
        ...(note !== undefined
          ? { adminNote: note || FieldValue.delete() }
          : {}),
      };
      if (closed && (status !== data.status || data.targetType !== 'product')) {
        if (data.targetType === 'product') {
          const resolvedAt = new Date();
          updates.resolvedAt = resolvedAt;
          if (!isClosed(data.status))
            updates.purgeAt = threeMonthsAfter(resolvedAt);
        } else {
          updates.resolvedAt = FieldValue.serverTimestamp();
        }
        updates.resolvedBy = adminId;
      } else if (!closed) {
        updates.resolvedAt = FieldValue.delete();
        updates.resolvedBy = FieldValue.delete();
      }
      if (data.targetType === 'product') {
        if (!closed) {
          const product = await this.requireProduct(transaction, data.targetId);
          transaction.update(product, {
            reportRevision: FieldValue.increment(1),
          });
          updates.purgeAt = FieldValue.delete();
        } else if (!isClosed(data.status)) {
          const listing = await transaction.get(
            this.db.collection('products').doc(data.targetId),
          );
          if (!data.retentionHold && !listing.get('retentionHold')) {
            updates.reporterId = FieldValue.delete();
            updates.message = FieldValue.delete();
          }
        }
      }
      transaction.update(ref, updates);
      return true;
    });
    if (!exists) return null;
    return this.getById(id);
  }

  private async requireProduct(
    transaction: FirebaseFirestore.Transaction,
    productId: string,
  ): Promise<FirebaseFirestore.DocumentReference> {
    const ref = this.db.collection('products').doc(productId);
    const product = await transaction.get(ref);
    if (!product.exists) {
      throw new ListingSafetyError(
        404,
        'LISTING_NOT_FOUND',
        'This listing is no longer available.',
      );
    }
    return ref;
  }

  private map(id: string, data: FirebaseFirestore.DocumentData): Report {
    return {
      id,
      ...data,
      ...(data.purgeAt ? { purgeAt: this.toDate(data.purgeAt) } : {}),
      createdAt: this.toDate(data.createdAt),
      updatedAt: this.toDate(data.updatedAt),
      ...(data.resolvedAt ? { resolvedAt: this.toDate(data.resolvedAt) } : {}),
    } as Report;
  }

  private toDate(value: unknown): Date {
    if (value instanceof Timestamp) return value.toDate();
    const date = new Date(value as string | number | Date);
    return Number.isNaN(date.getTime()) ? new Date(0) : date;
  }
}
