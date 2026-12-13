// Only Firestore is faked: a Map of "collection/doc id" -> data, with just
// enough of where(), get() and batch deletes for deleteAccountData.
const mockDocs = new Map<string, Record<string, unknown>>();

const mockQuery = (collection: string, filters: [string, unknown][]) => ({
  where: (field: string, _op: string, value: unknown) =>
    mockQuery(collection, [...filters, [field, value]]),
  limit: () => mockQuery(collection, filters),
  doc: (id: string) => ({
    set: async (data: Record<string, unknown>) =>
      mockDocs.set(`${collection}/${id}`, data),
  }),
  get: async () => {
    const docs = [...mockDocs.entries()]
      .filter(
        ([path, data]) =>
          path.startsWith(`${collection}/`) &&
          filters.every(([field, value]) => data[field] === value),
      )
      .map(([path, data]) => ({
        id: path.split('/')[1],
        ref: { path },
        data: () => data,
      }));
    return { docs, size: docs.length, empty: docs.length === 0 };
  },
});

jest.mock('../../../shared/config/firebaseConfig', () => ({
  firestore: {
    collection: (name: string) => mockQuery(name, []),
    batch: () => {
      const deletes: string[] = [];
      return {
        delete: (ref: { path: string }) => deletes.push(ref.path),
        commit: async () => deletes.forEach((path) => mockDocs.delete(path)),
      };
    },
  },
}));

import { deletionBarrierId } from '../../products/repositories/RecommendedFeedRepository';
import { UserRepository } from '../repositories/UserRepository';

describe('UserRepository.deleteAccountData', () => {
  // No listing photos to delete.
  const bucket = { getFiles: jest.fn(async () => [[]] as [never[]]) };

  beforeEach(() => {
    mockDocs.clear();
    mockDocs.set('users/profile-1', { id: 'user-1' });
    // 2 saved Home feed orders for user-1 (2 phones), 1 for someone else.
    mockDocs.set('recommended_feeds/user-1_feed-a', { userId: 'user-1' });
    mockDocs.set('recommended_feeds/user-1_feed-b', { userId: 'user-1' });
    mockDocs.set('recommended_feeds/user-2_feed-c', { userId: 'user-2' });
  });

  it("deletes the user's saved Home feed orders, and keeps other users'", async () => {
    await new UserRepository(bucket).deleteAccountData('user-1');

    expect(mockDocs.has('recommended_feeds/user-1_feed-a')).toBe(false);
    expect(mockDocs.has('recommended_feeds/user-1_feed-b')).toBe(false);
    expect(mockDocs.has('recommended_feeds/user-2_feed-c')).toBe(true);
    expect(mockDocs.has('users/profile-1')).toBe(false);
    const barrier = mockDocs.get(
      `recommended_feeds/${deletionBarrierId('user-1')}`,
    );
    expect(barrier).toEqual({ expiresAt: expect.anything() });
  });

  it('returns the same summary as before, with no feed count added', async () => {
    const result = await new UserRepository(bucket).deleteAccountData('user-1');

    expect(result).toEqual({
      deletedUserProfiles: 1,
      deletedUnsoldProducts: 0,
      anonymisedProducts: 0,
      anonymisedOrders: 0,
      anonymisedShipments: 0,
      deletedLikes: 0,
    });
  });
});
