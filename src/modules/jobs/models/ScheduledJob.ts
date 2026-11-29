export type ScheduledJobStatus = 'pending' | 'running' | 'completed' | 'failed';

export interface ScheduledJob {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  status: ScheduledJobStatus;
  runAt: Date;
  attempts: number;
  maxAttempts: number;
  dedupeKey?: string;
  leaseExpiresAt?: Date;
  lastError?: string;
  createdAt: Date;
  updatedAt: Date;
  completedAt?: Date;
}

export interface CreateScheduledJobInput {
  type: string;
  payload?: Record<string, unknown>;
  runAt: Date;
  maxAttempts?: number;
  dedupeKey?: string;
}
