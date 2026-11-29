import { ScheduledJob } from '../models/ScheduledJob';

jest.mock('../repositories/ScheduledJobRepository', () => ({
  ScheduledJobRepository: jest.fn(),
}));

import { ScheduledJobService } from '../services/ScheduledJobService';

const job = (overrides: Partial<ScheduledJob> = {}): ScheduledJob => ({
  id: 'job-1',
  type: 'example',
  payload: { orderId: 'order-1' },
  status: 'running',
  runAt: new Date(),
  attempts: 1,
  maxAttempts: 3,
  leaseToken: 'lease-1',
  createdAt: new Date(),
  updatedAt: new Date(),
  ...overrides,
});

describe('ScheduledJobService', () => {
  it('claims and completes jobs through their registered handler', async () => {
    const repository = {
      requeueExpiredLeases: jest.fn().mockResolvedValue(0),
      claimNext: jest
        .fn()
        .mockResolvedValueOnce(job())
        .mockResolvedValueOnce(null),
      markCompleted: jest.fn().mockResolvedValue(undefined),
      markFailed: jest.fn().mockResolvedValue(undefined),
      renewLease: jest.fn().mockResolvedValue(true),
    };
    const handler = jest.fn().mockResolvedValue(undefined);
    const service = new ScheduledJobService(repository as any, { example: handler });

    await expect(service.runDueJobs()).resolves.toEqual({
      claimed: 1,
      completed: 1,
      failed: 0,
    });
    expect(handler).toHaveBeenCalledWith(
      { orderId: 'order-1' },
      expect.objectContaining({ id: 'job-1' }),
    );
    expect(repository.markCompleted).toHaveBeenCalledWith('job-1', 'lease-1');
  });

  it('marks a failed job permanently after its attempt limit is reached', async () => {
    const repository = {
      requeueExpiredLeases: jest.fn().mockResolvedValue(0),
      claimNext: jest.fn().mockResolvedValueOnce(job({ attempts: 3 })).mockResolvedValueOnce(null),
      markCompleted: jest.fn(),
      markFailed: jest.fn().mockResolvedValue(undefined),
      renewLease: jest.fn().mockResolvedValue(true),
    };
    const handler = jest.fn().mockRejectedValue(new Error('temporary failure'));
    const service = new ScheduledJobService(repository as any, { example: handler });

    await expect(service.runDueJobs()).resolves.toEqual({
      claimed: 1,
      completed: 0,
      failed: 1,
    });
    expect(repository.markFailed).toHaveBeenCalledWith(
      expect.objectContaining({ attempts: 3 }),
      'temporary failure',
      null,
    );
  });
});
