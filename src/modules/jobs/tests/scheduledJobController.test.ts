const mockGeneral = jest.fn();
const mockCleanup = jest.fn();
const mockExpiry = jest.fn();

jest.mock('../../../shared/config/firebaseConfig', () => ({ firestore: {} }));
jest.mock('../services/ScheduledJobService', () => ({
  ScheduledJobService: jest.fn(() => ({ runDueJobs: mockGeneral })),
}));
jest.mock('../repositories/ScheduledJobRepository', () => ({
  ScheduledJobRepository: jest.fn(),
}));
jest.mock('../services/PickupCollectionReminderJobService', () => ({
  createScheduledJobHandlers: jest.fn(),
}));
jest.mock('../../products/services/ListingCleanup', () => ({
  ListingCleanup: jest.fn(() => ({
    runDue: mockCleanup,
    expireReports: mockExpiry,
  })),
}));
import { runScheduledJobs } from '../controllers/scheduledJobController';

const counts = { claimed: 3, completed: 2, failed: 1 };
const jobs = {
  general: mockGeneral,
  listingCleanup: mockCleanup,
  reportExpiry: mockExpiry,
};

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

it.each([
  { failed: [] },
  { failed: ['general'] },
  { failed: ['listingCleanup'] },
  { failed: ['reportExpiry'] },
  { failed: ['listingCleanup', 'reportExpiry'] },
  { failed: ['general', 'listingCleanup', 'reportExpiry'] },
])(
  'acknowledges completed work when failed passes are $failed',
  async ({ failed }) => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockGeneral.mockResolvedValue(counts);
    for (const [name, job] of Object.entries(jobs)) {
      if (failed.includes(name))
        job.mockRejectedValueOnce(new Error('private'));
    }
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await runScheduledJobs({} as any, response as any);
    for (const job of Object.values(jobs)) expect(job).toHaveBeenCalledTimes(1);
    expect(response.status).toHaveBeenCalledWith(failed.length ? 500 : 200);
    expect(response.json).toHaveBeenCalledWith(
      failed.length
        ? {
            success: false,
            message: 'Scheduled job runner failed',
            failedPasses: failed,
            data: failed.includes('general') ? null : counts,
          }
        : { success: true, data: counts },
    );
    expect(log).toHaveBeenCalledTimes(failed.length);
  },
);
