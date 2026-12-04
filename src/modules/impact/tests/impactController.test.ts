import { getMyImpact } from '../controllers/impactController';

const mockGetOrdersForUser = jest.fn();
const mockGetAllCharities = jest.fn();

jest.mock('../repositories/ImpactRepository', () => ({
  ImpactRepository: jest.fn().mockImplementation(() => ({
    getOrdersForUser: mockGetOrdersForUser,
  })),
}));

jest.mock('../../charities/repositories/CharityRepository', () => ({
  CharityRepository: jest.fn().mockImplementation(() => ({
    getAll: mockGetAllCharities,
  })),
}));

const response = () => {
  const res: any = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
};

describe('impactController', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('returns the signed-in user\'s impact with charity names', async () => {
    mockGetOrdersForUser.mockResolvedValue([
      {
        id: 'order-1',
        userId: 'user-A',
        sellerId: 'user-B',
        charityId: 'wateraid',
        productAmount: 2500,
        paymentStatus: 'succeeded',
        buyerConfirmedReceived: true,
      },
    ]);
    mockGetAllCharities.mockResolvedValue([{ id: 'wateraid', name: 'WaterAid' }]);
    const res = response();

    await getMyImpact({ user: { uid: 'user-A' } } as any, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(mockGetOrdersForUser).toHaveBeenCalledWith('user-A');
    const body = res.json.mock.calls[0][0];
    expect(body.data.currency).toBe('GBP');
    expect(body.data.bought.total).toBe(2500);
    expect(body.data.bought.byCharity[0].name).toBe('WaterAid');
  });

  it('returns 401 when nobody is signed in', async () => {
    const res = response();

    await getMyImpact({} as any, res);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(mockGetOrdersForUser).not.toHaveBeenCalled();
  });

  it('returns 500 without leaking error details', async () => {
    mockGetOrdersForUser.mockRejectedValue(new Error('secret database detail'));
    mockGetAllCharities.mockResolvedValue([]);
    const res = response();

    await getMyImpact({ user: { uid: 'user-A' } } as any, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(JSON.stringify(res.json.mock.calls[0][0])).not.toContain('secret database detail');
  });
});