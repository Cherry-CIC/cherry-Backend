import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { createHash } from 'crypto';
import { firestore } from '../../../shared/config/firebaseConfig';
import {
  CreateScheduledJobInput,
  ScheduledJob,
  ScheduledJobStatus,
} from '../models/ScheduledJob';

const DEFAULT_MAX_ATTEMPTS = 3;

export class ScheduledJobRepository {
  constructor(private readonly db = firestore) {}

  async create(input: CreateScheduledJobInput): Promise<ScheduledJob> {
    const now = new Date();
    const ref = input.dedupeKey
      ? this.db.collection('scheduledJobs').doc(
          createHash('sha256').update(input.dedupeKey).digest('hex'),
        )
      : this.db.collection('scheduledJobs').doc();
    const job = {
      type: input.type,
      payload: input.payload ?? {},
      status: 'pending' as const,
      runAt: input.runAt,
      attempts: 0,
      maxAttempts: input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
      ...(input.dedupeKey ? { dedupeKey: input.dedupeKey } : {}),
      createdAt: now,
      updatedAt: now,
    };

    if (input.dedupeKey) {
      try {
        await ref.create(job);
      } catch (error: any) {
        if (error?.code !== 6 && error?.code !== 'already-exists') throw error;
      }
    } else {
      await ref.create(job);
    }

    const snapshot = await ref.get();
    return this.map(snapshot.id, snapshot.data()!);
  }

  async requeueExpiredLeases(now: Date): Promise<number> {
    const snapshot = await this.db
      .collection('scheduledJobs')
      .where('status', '==', 'running')
      .where('leaseExpiresAt', '<=', now)
      .limit(100)
      .get();
    if (snapshot.empty) return 0;

    const batch = this.db.batch();
    snapshot.docs.forEach((doc) => {
      batch.update(doc.ref, {
        status: 'pending',
        leaseExpiresAt: FieldValue.delete(),
        updatedAt: now,
      });
    });
    await batch.commit();
    return snapshot.size;
  }

  async claimNext(
    now: Date,
    leaseDurationMs: number,
  ): Promise<ScheduledJob | null> {
    const snapshot = await this.db
      .collection('scheduledJobs')
      .where('status', '==', 'pending')
      .where('runAt', '<=', now)
      .orderBy('runAt', 'asc')
      .limit(10)
      .get();

    for (const candidate of snapshot.docs) {
      const claimed = await this.db.runTransaction(async (transaction) => {
        const current = await transaction.get(candidate.ref);
        const data = current.data();
        if (!current.exists || data?.status !== 'pending') return null;

        const leaseExpiresAt = new Date(now.getTime() + leaseDurationMs);
        transaction.update(candidate.ref, {
          status: 'running',
          attempts: Number(data.attempts ?? 0) + 1,
          leaseExpiresAt,
          updatedAt: now,
        });
        return this.map(candidate.id, {
          ...data,
          status: 'running',
          attempts: Number(data.attempts ?? 0) + 1,
          leaseExpiresAt,
          updatedAt: now,
        });
      });
      if (claimed) return claimed;
    }

    return null;
  }

  async markCompleted(id: string, completedAt = new Date()): Promise<void> {
    await this.db.collection('scheduledJobs').doc(id).update({
      status: 'completed',
      completedAt,
      leaseExpiresAt: FieldValue.delete(),
      updatedAt: completedAt,
    });
  }

  async markFailed(
    job: ScheduledJob,
    error: string,
    retryAt: Date | null,
  ): Promise<void> {
    const status: ScheduledJobStatus = retryAt ? 'pending' : 'failed';
    await this.db.collection('scheduledJobs').doc(job.id).update({
      status,
      lastError: error,
      ...(retryAt ? { runAt: retryAt } : {}),
      leaseExpiresAt: FieldValue.delete(),
      updatedAt: new Date(),
    });
  }

  private map(id: string, data: FirebaseFirestore.DocumentData): ScheduledJob {
    return {
      id,
      type: data.type,
      payload: data.payload ?? {},
      status: data.status,
      runAt: this.toDate(data.runAt),
      attempts: Number(data.attempts ?? 0),
      maxAttempts: Number(data.maxAttempts ?? DEFAULT_MAX_ATTEMPTS),
      ...(data.dedupeKey ? { dedupeKey: data.dedupeKey } : {}),
      ...(data.leaseExpiresAt
        ? { leaseExpiresAt: this.toDate(data.leaseExpiresAt) }
        : {}),
      ...(data.lastError ? { lastError: data.lastError } : {}),
      createdAt: this.toDate(data.createdAt),
      updatedAt: this.toDate(data.updatedAt),
      ...(data.completedAt ? { completedAt: this.toDate(data.completedAt) } : {}),
    };
  }

  private toDate(value: unknown): Date {
    if (value instanceof Timestamp) return value.toDate();
    if (value && typeof (value as { toDate?: unknown }).toDate === 'function') {
      return (value as { toDate: () => Date }).toDate();
    }
    return new Date(value as string | number | Date);
  }
}
