import {
  getMyImpact,
  getUserImpact,
  updateMyImpactVisibility,
} from '../controllers/impactController';

const mockGetOrdersForUser = jest.fn();
const mockGetVisibilityForUser = jest.fn();
const mockSetVisibilityForUser = jest.fn();
const mockGetAllCharities = jest.fn();
const mockGetByFirebaseUid = jest.fn();
const mockIsBlocked = jest.fn();

jest.mock('../repositories/ImpactRepository', () => ({
  ImpactRepository: jest.fn().mockImplementation(() => ({
    getOrdersForUser: mockGetOrdersForUser,
    getVisibilityForUser: mockGetVisibilityForUser,
    setVisibilityForUser: mockSetVisibilityForUser,
  })),
}));

jest.mock('../../charities/repositories/CharityRepository', () => ({
  CharityRepository: jest.fn().mockImplementation(() => ({
    getAll: mockGetAllCharities,
  })),
}));

jest.mock('../../users/repositories/UserProfileRepository', () => ({
  UserProfileRepository: jest.fn().mockImplementation(() => ({
    getByFirebaseUid: mockGetByFirebaseUid,
  })),
}));

jest.mock('../../blocks/repositories/UserBlockRepository', () => ({
  UserBlockRepository: jest.fn().mockImplementation(() => ({
    isBlocked: mockIsBlocked,
  })),
}));

const response = () => {
  const res: any = {};
  res.setHeader = jest.fn();
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
};

describe('impactController', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockGetVisibilityForUser.mockResolvedValue(true);
    mockIsBlocked.mockResolvedValue(false);
  });

  describe('getMyImpact', () => {
    it("returns the signed-in user's impact with charity names and visibility", async () => {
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
      mockGetAllCharities.mockResolvedValue([
        { id: 'wateraid', name: 'WaterAid' },
      ]);
      mockGetVisibilityForUser.mockResolvedValue(false);
      const res = response();

      await getMyImpact({ user: { uid: 'user-A' } } as any, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(mockGetOrdersForUser).toHaveBeenCalledWith('user-A');
      const body = res.json.mock.calls[0][0];
      expect(body.data.currency).toBe('GBP');
      expect(body.data.visibleOnProfile).toBe(false);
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
      expect(JSON.stringify(res.json.mock.calls[0][0])).not.toContain(
        'secret database detail',
      );
    });
  });

  describe('updateMyImpactVisibility', () => {
    it('saves and returns the updated visibility flag', async () => {
      mockSetVisibilityForUser.mockResolvedValue(false);
      const res = response();

      await updateMyImpactVisibility(
        {
          user: { uid: 'user-A' },
          body: { visibleOnProfile: false },
        } as any,
        res,
      );

      expect(res.status).toHaveBeenCalledWith(200);
      expect(mockSetVisibilityForUser).toHaveBeenCalledWith('user-A', false);
      expect(res.json.mock.calls[0][0].data).toEqual({
        visibleOnProfile: false,
      });
    });

    it('returns 400 when visibleOnProfile is not a boolean', async () => {
      const res = response();

      await updateMyImpactVisibility(
        {
          user: { uid: 'user-A' },
          body: { visibleOnProfile: 'false' },
        } as any,
        res,
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(mockSetVisibilityForUser).not.toHaveBeenCalled();
    });

    it('returns 401 when unauthenticated', async () => {
      const res = response();

      await updateMyImpactVisibility(
        { body: { visibleOnProfile: false } } as any,
        res,
      );

      expect(res.status).toHaveBeenCalledWith(401);
      expect(mockSetVisibilityForUser).not.toHaveBeenCalled();
    });
  });

  describe('getUserImpact', () => {
    it('returns public impact totals when the target profile exists and is visible', async () => {
      mockGetByFirebaseUid.mockResolvedValue({
        id: 'seller-B',
        username: 'Alex',
        profileImageUrl: null,
      });
      mockGetVisibilityForUser.mockResolvedValue(true);
      mockGetOrdersForUser.mockResolvedValue([
        {
          id: 'order-2',
          userId: 'buyer-X',
          sellerId: 'seller-B',
          charityId: 'wwf',
          productAmount: 1800,
          paymentStatus: 'succeeded',
          buyerConfirmedReceived: true,
        },
      ]);
      mockGetAllCharities.mockResolvedValue([{ id: 'wwf', name: 'WWF' }]);
      const res = response();

      await getUserImpact({ params: { userId: 'seller-B' } } as any, res);

      expect(res.status).toHaveBeenCalledWith(200);
      const body = res.json.mock.calls[0][0];
      expect(body.data.visibleOnProfile).toBe(true);
      expect(body.data.sold.total).toBe(1800);
      expect(body.data.sold.byCharity[0].name).toBe('WWF');
    });

    it('withholds all totals when the user has hidden their impact tracker', async () => {
      mockGetByFirebaseUid.mockResolvedValue({
        id: 'seller-B',
        username: 'Alex',
        profileImageUrl: null,
      });
      mockGetVisibilityForUser.mockResolvedValue(false);
      const res = response();

      await getUserImpact(
        { user: { uid: 'viewer-A' }, params: { userId: 'seller-B' } } as any,
        res,
      );

      expect(res.status).toHaveBeenCalledWith(200);
      expect(mockGetOrdersForUser).not.toHaveBeenCalled();
      expect(res.json.mock.calls[0][0].data).toEqual({
        visibleOnProfile: false,
      });
    });

    it('withholds all totals when either user has blocked the other', async () => {
      mockGetByFirebaseUid.mockResolvedValue({
        id: 'seller-B',
        username: 'Alex',
        profileImageUrl: null,
      });
      mockIsBlocked.mockImplementation(
        async (blocker: string, blocked: string) =>
          blocker === 'seller-B' && blocked === 'viewer-A',
      );
      const res = response();

      await getUserImpact(
        { user: { uid: 'viewer-A' }, params: { userId: 'seller-B' } } as any,
        res,
      );

      expect(res.status).toHaveBeenCalledWith(200);
      expect(mockGetOrdersForUser).not.toHaveBeenCalled();
      expect(res.json.mock.calls[0][0].data).toEqual({
        visibleOnProfile: false,
      });
    });

    it('returns 404 when the requested user profile does not exist', async () => {
      mockGetByFirebaseUid.mockResolvedValue(null);
      const res = response();

      await getUserImpact({ params: { userId: 'missing-user' } } as any, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(mockGetOrdersForUser).not.toHaveBeenCalled();
    });

    it('returns 400 for invalid user identifiers such as deleted_user', async () => {
      const res = response();

      await getUserImpact({ params: { userId: 'deleted_user' } } as any, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(mockGetByFirebaseUid).not.toHaveBeenCalled();
    });
  });
});
