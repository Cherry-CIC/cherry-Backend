const mockWhere = jest.fn();

jest.mock('../../../shared/config/firebaseConfig', () => ({
  firestore: {
    collection: jest.fn(() => ({ where: mockWhere })),
  },
}));

import { ImpactRepository } from '../repositories/ImpactRepository';

const fakeDoc = (id: string, data: object) => ({ id, data: () => data });

describe('ImpactRepository', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('gets orders the user bought and sold', async () => {
    mockWhere.mockImplementation((field: string) => ({
      get: jest.fn().mockResolvedValue({
        docs: field === 'userId'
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
});