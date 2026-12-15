import { ScheduledJobRepository } from '../repositories/ScheduledJobRepository';
import { ScheduledJob } from '../models/ScheduledJob';

export type ScheduledJobHandler = (
  payload: Record<string, unknown>,
  job: ScheduledJob,
) => Promise<void>;

export interface RunScheduledJobsResult {
  claimed: number;
  completed: number;
  failed: number;
}

const LEASE_DURATION_MS = 5 * 60 * 1000;
const MAX_JOBS_PER_RUN = 25;
const LEASE_RENEWAL_INTERVAL_MS = 60 * 1000;

export class ScheduledJobService {
  constructor(
    private readonly repository = new ScheduledJobRepository(),
    private readonly handlers: Record<string, ScheduledJobHandler> = {},
  ) {}

  async runDueJobs(): Promise<RunScheduledJobsResult> {
    const now = new Date();
    await this.repository.requeueExpiredLeases(now);
    const result: RunScheduledJobsResult = { claimed: 0, completed: 0, failed: 0 };

    for (let index = 0; index < MAX_JOBS_PER_RUN; index += 1) {
      const job = await this.repository.claimNext(new Date(), LEASE_DURATION_MS);
      if (!job) break;
      result.claimed += 1;

      const handler = this.handlers[job.type];
      if (!handler) {
        await this.repository.markFailed(job, `No handler registered for job type: ${job.type}`, null);
        result.failed += 1;
        continue;
      }

      try {
        const renewal = setInterval(() => {
          if (job.leaseToken) {
            void this.repository
              .renewLease(job.id, job.leaseToken, LEASE_DURATION_MS)
              .catch((error) => {
                console.error(`Failed to renew lease for scheduled job ${job.id}`, error);
              });
          }
        }, LEASE_RENEWAL_INTERVAL_MS);
        renewal.unref?.();
        try {
          await handler(job.payload, job);
        } finally {
          clearInterval(renewal);
        }
        if (!job.leaseToken) throw new Error('Job lease token missing');
        const completed = await this.repository.markCompleted(job.id, job.leaseToken);
        if (completed !== false) result.completed += 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const retryAt = job.attempts < job.maxAttempts
          ? new Date(Date.now() + Math.min(60 * 60 * 1000, 2 ** job.attempts * 60 * 1000))
          : null;
        await this.repository.markFailed(job, message, retryAt);
        result.failed += 1;
      }
    }

    return result;
  }
}
