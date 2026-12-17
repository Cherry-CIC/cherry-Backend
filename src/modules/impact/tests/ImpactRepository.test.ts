const mockWhere = jest.fn();
const mockDoc = jest.fn();

jest.mock('../../../shared/config/firebaseConfig', () => ({
  firestore: {
    collection: jest.fn(() => ({
      where: mockWhere,
      doc: mockDoc,
    })),
  },
}));

import { ImpactRepository } from '../repositories/ImpactRepository';

const fakeDoc = (
  id: string,
  data: object,
  update = jest.fn().mockResolvedValue(undefined),
) => ({
  id,
  exists: true,
  data: () => data,
  ref: { update },
});

describe('ImpactRepository', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('gets orders the user bought and sold', async () => {
    mockWhere.mockImplementation((field: string) => ({
      get: jest.fn().mockResolvedValue({
        docs:
          field === 'userId'
            ? [fakeDoc('bought-1', { userId: 'user-A' })]
            : [fakeDoc('sold-1', { sellerId: 'user-A' })],
      }),
    }));

    const orders = await new ImpactRepository().getOrdersForUser('user-A');

    expect(mockWhere).toHaveBeenCalledWith('userId', '==', 'user-A');
    expect(mockWhere).toHaveBeenCalledWith('sellerId', '==', 'user-A');
    expect(orders.map((o) => o.id).sort()).toEqual(['bought-1', 'sold-1']);
  });

  it('does not count the same order twice', async () => {
    mockWhere.mockImplementation(() => ({
      get: jest.fn().mockResolvedValue({
        docs: [fakeDoc('same-order', { userId: 'user-A', sellerId: 'user-A' })],
      }),
    }));

    const orders = await new ImpactRepository().getOrdersForUser('user-A');

    expect(orders).toHaveLength(1);
  });

  it('defaults visibility to true when not yet configured on user profile', async () => {
    mockDoc.mockReturnValue({
      get: jest.fn().mockResolvedValue({ exists: false, data: () => undefined }),
    });
    mockWhere.mockReturnValue({
      limit: jest.fn().mockReturnValue({
        get: jest.fn().mockResolvedValue({ docs: [] }),
      }),
    });

    const visible = await new ImpactRepository().getVisibilityForUser('user-A');

    expect(visible).toBe(true);
  });

  it('reads stored false visibility from canonical or legacy user profile', async () => {
    mockDoc.mockReturnValue({
      get: jest.fn().mockResolvedValue({
        exists: true,
        data: () => ({ id: 'user-A', impactVisibleOnProfile: false }),
      }),
    });
    mockWhere.mockReturnValue({
      limit: jest.fn().mockReturnValue({
        get: jest.fn().mockResolvedValue({ docs: [] }),
      }),
    });

    await expect(
      new ImpactRepository().getVisibilityForUser('user-A'),
    ).resolves.toBe(false);
  });

  it('updates existing canonical user profile visibility', async () => {
    const mockUpdate = jest.fn().mockResolvedValue(undefined);
    mockDoc.mockReturnValue({
      get: jest.fn().mockResolvedValue({
        exists: true,
        data: () => ({ id: 'user-A' }),
      }),
      update: mockUpdate,
    });
    mockWhere.mockReturnValue({
      limit: jest.fn().mockReturnValue({
        get: jest.fn().mockResolvedValue({ docs: [] }),
      }),
    });

    const saved = await new ImpactRepository().setVisibilityForUser(
      'user-A',
      false,
    );

    expect(saved).toBe(false);
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ impactVisibleOnProfile: false }),
    );
  });

  it.each(['id', 'firebaseUid'])(
    'rejects a conflicting canonical %s without writing any profile',
    async (field) => {
      const profile = fakeDoc('user-A', { [field]: 'user-B' });
      const ref = {
        get: jest.fn().mockResolvedValue(profile),
        update: jest.fn(),
        set: jest.fn(),
        create: jest.fn(),
      };
      mockDoc.mockReturnValue(ref);
      mockWhere.mockReturnValue({
        limit: jest.fn().mockReturnValue({
          get: jest.fn().mockResolvedValue({ docs: [] }),
        }),
      });

      await expect(
        new ImpactRepository().setVisibilityForUser('user-A', false),
      ).rejects.toThrow('Conflicting profile identity');
      expect(ref.update).not.toHaveBeenCalled();
      expect(ref.set).not.toHaveBeenCalled();
      expect(ref.create).not.toHaveBeenCalled();
    },
  );

  it('creates a canonical user profile record with id when none exists yet', async () => {
    const mockCreate = jest.fn().mockResolvedValue(undefined);
    mockDoc.mockReturnValue({
      get: jest.fn().mockResolvedValue({ exists: false, data: () => undefined }),
      create: mockCreate,
    });
    mockWhere.mockReturnValue({
      limit: jest.fn().mockReturnValue({
        get: jest.fn().mockResolvedValue({ docs: [] }),
      }),
    });

    await new ImpactRepository().setVisibilityForUser('user-A', false);

    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'user-A',
        firebaseUid: 'user-A',
        impactVisibleOnProfile: false,
      }),
    );
  });
});
