// Only Firestore is faked: a Map of "collection/doc id" -> data, with just
// enough of doc(), set() and get() for saving and reading a feed order.
import { Timestamp } from 'firebase-admin/firestore';

const mockDocs = new Map<string, Record<string, unknown>>();

jest.mock('../../../shared/config/firebaseConfig', () => ({
  firestore: {
    collection: (name: string) => ({
      doc: (id: string) => ({
        set: async (data: Record<string, unknown>) => {
          mockDocs.set(`${name}/${id}`, data);
        },
        get: async () => ({ data: () => mockDocs.get(`${name}/${id}`) }),
      }),
    }),
  },
}));

import { RecommendedFeedRepository } from '../repositories/RecommendedFeedRepository';

const savedAt = new Date('2026-11-29T12:00:00Z');
const expiresAt = new Date('2026-11-29T13:00:00Z');
const feedId = '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed';

describe('RecommendedFeedRepository', () => {
  beforeEach(() => mockDocs.clear());

  it('saves one doc per user and feed, with the times as Timestamps', async () => {
    const repo = new RecommendedFeedRepository();

    await repo.save('user-1', feedId, {
      ids: ['p1', 'p2'],
      savedAt,
      expiresAt,
    });

    expect([...mockDocs.keys()]).toEqual([
      `recommended_feeds/user-1_${feedId}`,
    ]);
    expect(mockDocs.get(`recommended_feeds/user-1_${feedId}`)).toEqual({
      userId: 'user-1',
      ids: ['p1', 'p2'],
      savedAt: Timestamp.fromDate(savedAt),
      expiresAt: Timestamp.fromDate(expiresAt),
    });
  });

  it('reads the order back, but only for the user who saved it', async () => {
    const repo = new RecommendedFeedRepository();
    await repo.save('user-1', feedId, {
      ids: ['p1', 'p2'],
      savedAt,
      expiresAt,
    });

    expect(await repo.get('user-1', feedId)).toEqual({
      ids: ['p1', 'p2'],
      savedAt,
    });
    // The same feed id, but another user: nothing.
    expect(await repo.get('user-2', feedId)).toBeNull();
  });

  it('returns nothing for a missing doc, or one without a proper savedAt', async () => {
    const repo = new RecommendedFeedRepository();
    mockDocs.set(`recommended_feeds/user-1_${feedId}`, {
      userId: 'user-1',
      ids: ['p1'],
      savedAt: 'not a time',
    });

    expect(await repo.get('user-1', feedId)).toBeNull();
    expect(await repo.get('user-1', 'another-feed')).toBeNull();
  });
});
