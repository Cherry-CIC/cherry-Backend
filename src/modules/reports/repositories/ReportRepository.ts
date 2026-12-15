import {
  CASES,
  ListingEvidence,
  listingDetails,
  isClosed,
  threeMonthsAfter,
} from '../services/ListingEvidence';
import { FieldPath, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { firestore } from '../../../shared/config/firebaseConfig';
import { ListingSafetyError } from '../../../shared/utils/listingSafety';
import { Report, ReportStatus, ReportTargetType } from '../model/Report';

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

function listingState(data: FirebaseFirestore.DocumentData) {
  if (data.hidden || data.moderationStatus === 'hidden') return 'hidden';
  return data.status === 'sold' || data.status === 'unlisted'
    ? data.status
    : 'live';
}

export class ReportRepository {
  constructor(
    private readonly db = firestore,
    private readonly evidence = new ListingEvidence(db),
  ) {}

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
              /^[a-zA-Z0-9_-]{3,50}$/.test(r.targetId),
          )
          .map((r) => r.targetId),
      ),
    ];
    const listings = new Map<string, { state: string; name?: string }>();
    if (ids.length) {
      const products = await this.db.getAll(
        ...ids.map((id) => this.db.collection('products').doc(id)),
        { fieldMask: ['name', 'hidden', 'moderationStatus', 'status'] },
      );
      for (const product of products) {
        const data = product.data();
        if (data)
          listings.set(product.id, {
            name: data.name,
            state: listingState(data),
          });
      }
      const missing = ids.filter((id) => !listings.has(id));
      if (missing.length) {
        const snapshots = await this.db.getAll(
          ...missing.map((id) => this.db.collection(CASES).doc(id)),
          { fieldMask: ['removedAt', 'discard', 'listing.name'] },
        );
        for (const doc of snapshots) {
          listings.set(
            doc.id,
            doc.get('removedAt')
              ? {
                  state: 'deleted',
                  name: doc.get('discard')
                    ? undefined
                    : doc.get('listing.name'),
                }
              : { state: 'unavailable' },
          );
        }
      }
    }
    return {
      reports: reports.map((report) => ({
        ...report,
        listing:
          report.targetType === 'product'
            ? listings.get(report.targetId)
            : undefined,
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
    if (!/^[a-zA-Z0-9_-]{3,50}$/.test(report.targetId))
      return { report, listing: { state: 'unavailable' } };
    const target = report.targetId;
    const [product, evidence] = await this.db.getAll(
      this.db.collection('products').doc(target),
      this.db.collection(CASES).doc(target),
    );
    const live = product.data();
    const saved = evidence.data();
    if (live) {
      return {
        report,
        listing: {
          ...listingDetails(live),
          state: listingState(live),
          imageCount: live.product_images?.length ?? 0,
        },
      };
    }
    if (!saved?.removedAt) return { report, listing: { state: 'unavailable' } };
    return {
      report,
      listing: {
        ...(saved.discard ? {} : listingDetails(saved.listing ?? {})),
        state: 'deleted',
        removedAt: saved.removedAt.toDate(),
        imageCount: saved.discard ? 0 : saved.imageCount,
        appeal: saved.appeal === true,
        pending: !!saved.sources && !saved.discard,
        purgeAt: saved.purgeAt?.toDate() ?? null,
      },
    };
  }

  async photo(id: string, index: number) {
    const report = await this.getById(id);
    if (
      report?.targetType !== 'product' ||
      !/^[a-zA-Z0-9_-]{3,50}$/.test(report.targetId) ||
      !Number.isSafeInteger(index) ||
      index < 0
    )
      return null;
    const target = report.targetId;
    const [product, evidence] = await this.db.getAll(
      this.db.collection('products').doc(target),
      this.db.collection(CASES).doc(target),
    );
    const live = product.data();
    const saved = evidence.data();
    if (live && index < live.product_images?.length)
      return this.evidence.image(target, index, live);
    if (!saved?.removedAt || saved.discard || index >= saved.imageCount)
      return null;
    return this.evidence.image(target, index);
  }

  async updateStatus(
    id: string,
    status: ReportStatus,
    adminId: string,
    note?: string,
    retainForAppeal = false,
    expected?: { updatedAt: string; deleted: boolean },
  ): Promise<Report | null> {
    const ref = this.db.collection('reports').doc(id);
    const closed = isClosed(status);
    const exists = await this.db.runTransaction(async (transaction) => {
      const doc = await transaction.get(ref);
      if (!doc.exists) return false;
      const data = doc.data()!;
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
      if (closed && (!isClosed(data.status) || data.targetType !== 'product')) {
        updates.resolvedAt = FieldValue.serverTimestamp();
        updates.resolvedBy = adminId;
      } else if (!closed) {
        updates.resolvedAt = FieldValue.delete();
        updates.resolvedBy = FieldValue.delete();
      }
      let clean: string | undefined;
      if (data.targetType === 'product') {
        const target = data.targetId;
        if (!/^[a-zA-Z0-9_-]{3,50}$/.test(target)) {
          throw new ListingSafetyError(
            400,
            'INVALID_TARGET',
            'Invalid listing identifier.',
          );
        }
        const caseRef = this.db.collection(CASES).doc(target);
        if (!closed) {
          const product = await this.requireProduct(transaction, target, true);
          transaction.update(product, {
            reportRevision: FieldValue.increment(1),
          });
          transaction.set(
            caseRef,
            { purgeAt: FieldValue.delete(), discard: FieldValue.delete() },
            { merge: true },
          );
        } else if (!isClosed(data.status)) {
          const evidence = (await transaction.get(caseRef)).data();
          if (expected && !!evidence?.removedAt !== expected.deleted)
            throw conflict;
          const product = await transaction.get(
            this.db.collection('products').doc(target),
          );
          const reports = await transaction.get(
            this.db.collection('reports').where('targetId', '==', target),
          );
          const related = reports.docs.filter(
            (r) => r.get('targetType') === 'product',
          );
          const held =
            evidence?.retentionHold ||
            product.get('retentionHold') ||
            related.some((r) => r.get('retentionHold'));
          if (!held) {
            updates.reporterId = FieldValue.delete();
            updates.message = FieldValue.delete();
          }
          if (retainForAppeal && evidence?.listing) {
            transaction.set(caseRef, { appeal: true }, { merge: true });
          }
          if (related.every((r) => r.id === id || isClosed(r.get('status')))) {
            const changes: FirebaseFirestore.DocumentData = {
              purgeAt: threeMonthsAfter(new Date()),
            };
            if (
              evidence?.removedAt &&
              !held &&
              !retainForAppeal &&
              !evidence.appeal
            ) {
              changes.discard = true;
              if (!evidence.lease) changes.mediaDue = new Date();
              clean = target;
            }
            transaction.set(caseRef, changes, { merge: true });
          }
        }
      }
      transaction.update(ref, updates);
      return { clean };
    });
    if (!exists) return null;
    if (exists.clean) await this.evidence.tryMedia(exists.clean);
    return this.getById(id);
  }

  private async requireProduct(
    transaction: FirebaseFirestore.Transaction,
    productId: string,
    allowEvidence = false,
  ): Promise<FirebaseFirestore.DocumentReference> {
    const ref = this.db.collection('products').doc(productId);
    const product = await transaction.get(ref);
    if (!product.exists && allowEvidence) {
      const evidence = this.db.collection(CASES).doc(productId);
      const saved = (await transaction.get(evidence)).data();
      if (saved?.discard && saved.lease) {
        throw new ListingSafetyError(
          409,
          'LISTING_REVIEW_REQUIRED',
          'Clean-up in progress. Please retry.',
        );
      }
      if (saved?.removedAt) return evidence;
    }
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
