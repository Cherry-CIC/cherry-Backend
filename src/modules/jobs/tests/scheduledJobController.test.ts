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

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});
it.each([mockGeneral, mockCleanup, mockExpiry])(
  'runs all scheduled work and signals failure when job %# fails',
  async (failing) => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    failing.mockRejectedValueOnce(new Error('runner failure'));
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await runScheduledJobs({} as any, response as any);
    for (const job of [mockGeneral, mockCleanup, mockExpiry])
      expect(job).toHaveBeenCalledTimes(1);
    expect(response.status).toHaveBeenCalledWith(500);
    expect(log).toHaveBeenCalled();
  },
);
