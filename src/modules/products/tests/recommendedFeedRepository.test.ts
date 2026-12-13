// Only Firestore is faked: a Map of "collection/doc id" -> data, with just
// enough of doc(), set() and get() for saving and reading a feed order.
import { Timestamp } from 'firebase-admin/firestore';

const mockDocs = new Map<string, Record<string, unknown>>();

jest.mock('../../../shared/config/firebaseConfig', () => ({
  firestore: {
    runTransaction: async (run: (tx: unknown) => Promise<void>) =>
      run({
        get: (ref: { get: () => unknown }) => ref.get(),
        set: (ref: { set: (data: unknown) => void }, data: unknown) =>
          ref.set(data),
      }),
    collection: (name: string) => ({
      doc: (id: string) => ({
        set: async (data: Record<string, unknown>) => {
          mockDocs.set(`${name}/${id}`, data);
        },
        get: async () => ({
          exists: mockDocs.has(`${name}/${id}`),
          data: () => mockDocs.get(`${name}/${id}`),
          get: (key: string) => mockDocs.get(`${name}/${id}`)?.[key],
        }),
      }),
    }),
  },
}));

import {
  deletionBarrierId,
  RecommendedFeedRepository,
} from '../repositories/RecommendedFeedRepository';
import {
  encodeCursor,
  RecommendationService,
} from '../services/RecommendationService';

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

  it('blocks a late write during deletion without affecting another user', async () => {
    const repo = new RecommendedFeedRepository();
    const feed = { ids: ['p1'], savedAt, expiresAt };
    mockDocs.set(`recommended_feeds/${deletionBarrierId('user-1')}`, {
      expiresAt: Timestamp.fromMillis(Date.now() + 60000),
    });

    await expect(repo.save('user-1', feedId, feed)).rejects.toThrow(
      'Account deletion in progress',
    );
    expect(await repo.get('user-1', feedId)).toBeNull();
    await repo.save('user-2', feedId, feed);
    expect(await repo.get('user-2', feedId)).not.toBeNull();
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

  // Only the server writes these docs, but a damaged one (a bad migration,
  // a hand edit) shouldn't give a 500 on every retry of that bookmark.
  // Returning nothing makes the feed answer "Feed expired" (410), and the
  // app loads page 1 again.
  it.each([
    ['no ids', {}],
    ['ids that are not a list', { ids: 'p1,p2' }],
    ['a path inside the ids', { ids: ['p1', 'x/y'] }],
    ['a null among the ids', { ids: ['p1', null, 'p3'] }],
  ])('returns nothing for a doc with %s', async (_what, fields) => {
    const repo = new RecommendedFeedRepository();
    mockDocs.set(`recommended_feeds/user-1_${feedId}`, {
      userId: 'user-1',
      savedAt: Timestamp.fromDate(savedAt),
      expiresAt: Timestamp.fromDate(expiresAt),
      ...fields,
    });

    expect(await repo.get('user-1', feedId)).toBeNull();
  });

  it('a later page from a doc with no ids says the feed expired', async () => {
    mockDocs.set(`recommended_feeds/user-1_${feedId}`, {
      userId: 'user-1',
      savedAt: Timestamp.fromDate(savedAt),
      expiresAt: Timestamp.fromDate(expiresAt),
    });
    // The real repository on the fake Firestore, and just enough of the rest
    // for a later page. A minute after page 1, so it isn't too old.
    const productService = {
      // Like Firestore's doc(), it can't look up a missing id.
      getProductById: jest.fn(async (id: unknown) => {
        if (typeof id !== 'string' || !id) {
          throw new Error('documentPath must be a non-empty string');
        }
        return null;
      }),
      enrichProductsWithDetails: jest.fn(async (items: unknown[]) => items),
    };
    const service = new RecommendationService(
      productService as any,
      { getLikedProductIds: jest.fn(), getLikedProductIdsAmong: jest.fn() },
      { getPurchasedProductIds: jest.fn(), hasPurchasedProduct: jest.fn() },
      { getBlockedUserIds: jest.fn(async () => new Set<string>()) },
      { getBlockedCharityIds: jest.fn(async () => new Set<string>()) },
      new RecommendedFeedRepository(),
      () => new Date(savedAt.getTime() + 60 * 1000),
    );

    await expect(
      service.getRecommendedPage('user-1', {
        limit: 10,
        cursor: encodeCursor(10, feedId),
      }),
    ).rejects.toThrow('Feed expired');
  });
});
