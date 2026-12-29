import express from 'express';
import request from 'supertest';
import { Timestamp } from 'firebase-admin/firestore';
import productRoutes from '../routes/productRoutes';

const mockProducts = new Map<string, Record<string, unknown>>();
const mockUpdate = jest.fn();
const mockLikeQuery = jest.fn();
jest.mock('../../../shared/config/firebaseConfig', () => ({
  admin: {
    auth: () => ({ verifyIdToken: async (uid: string) => ({ uid }) }),
  },
  firestore: {
    runTransaction: async (run: (tx: unknown) => Promise<unknown>) =>
      run({
        get: (ref: { get: () => Promise<unknown> }) => ref.get(),
        update: mockUpdate,
      }),
    collection: (name: string) => ({
      where:
        name === 'user_likes'
          ? mockLikeQuery
          : () => ({ get: async () => ({ docs: [] }) }),
      doc: (id: string) => ({
        get: async () => ({
          id,
          exists: mockProducts.has(id),
          data: () => mockProducts.get(id),
        }),
      }),
    }),
  },
}));

const app = express();
app.use('/api/products', productRoutes);
const get = (path: string, viewer = 'buyer') =>
  request(app)
    .get('/api/products/' + path)
    .set('Authorization', 'Bearer ' + viewer);

const unlisted = { userId: 'seller', price: 8, number: 1, status: 'unlisted' };
beforeEach(() => {
  mockUpdate.mockClear();
  mockProducts.clear();
  mockProducts.set('coat', unlisted);
});
afterEach(() => jest.restoreAllMocks());

it.each(['coat', 'coat/with-details'])(
  'only the authenticated owner can read an unlisted product via %s',
  async (path) => {
    const buyer = await get(path).query({ userId: 'seller' });
    expect(buyer.status).toBe(404);
    expect(buyer.body).not.toHaveProperty('data');
    expect(buyer.headers['cache-control']).toContain('no-store');

    const owner = await get(path, 'seller');
    expect(owner.status).toBe(200);
    expect(owner.body.data).toMatchObject(unlisted);
    expect(owner.headers['cache-control']).toContain('no-store');

    mockProducts.set('coat', { ...unlisted, moderationStatus: 'hidden' });
    expect((await get(path, 'seller')).status).toBe(404);
  },
);

it.each([
  { moderationStatus: 'hidden' },
  { hidden: true },
  { hiddenAt: new Date(0) },
  { visibility: 'private' },
  { publicationStatus: 'draft' },
])(
  'refuses to restore an unlisted item with publication restrictions (%j)',
  async (hold) => {
    mockProducts.set('coat', { ...unlisted, ...hold });
    const response = await request(app)
      .post('/api/products/coat/relist')
      .set('Authorization', 'Bearer seller');
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('LISTING_NOT_AVAILABLE');
    expect(mockUpdate).not.toHaveBeenCalled();
  },
);

it('allows an owner to restore an eligible unlisted item', async () => {
  const response = await request(app)
    .post('/api/products/coat/relist')
    .set('Authorization', 'Bearer seller');
  expect(response.status).toBe(200);
  expect(response.body.data.status).toBe('active');
  expect(mockUpdate).toHaveBeenCalledTimes(1);
});

it('keeps guest details unavailable even with the owner token', async () => {
  expect((await get('public/coat/with-details', 'seller')).status).toBe(404);
});

it.each(['active', 'sold'])(
  'retains buyer detail access for %s items',
  async (status) => {
    mockProducts.set('coat', {
      ...unlisted,
      status,
      number: status === 'sold' ? 0 : 1,
    });
    expect((await get('coat')).status).toBe(200);
    expect((await get('coat/with-details')).status).toBe(200);
  },
);

// Likes are in descending order, one microsecond apart.
// Exercise the real repository's timestamp conversion and startAfter arguments.
function seedLikes(productIds: string[], startNanos = 123400000) {
  const docs = productIds.map((productId, i) => {
    const createdAt = new Timestamp(1700000000, startNanos - i * 1000);
    return {
      id: 'buyer_' + productId,
      data: () => ({ productId, userId: 'buyer', createdAt }),
    };
  });
  mockLikeQuery.mockImplementation(() => {
    let start = 0;
    return {
      orderBy() {
        return this;
      },
      startAfter(time: Timestamp | Date, id: string) {
        const stamp = time instanceof Date ? Timestamp.fromDate(time) : time;
        const index = docs.findIndex(
          (doc) => doc.id === id && doc.data().createdAt.isEqual(stamp),
        );
        if (index < 0) throw new Error('Lost liked-item cursor precision');
        start = index + 1;
        return this;
      },
      limit(count: number) {
        return {
          get: async () => ({ docs: docs.slice(start, start + count) }),
        };
      },
    };
  });
}

it('skips unlisted likes without losing the last visible item on the next page', async () => {
  const active = { ...unlisted, status: 'active' };
  mockProducts.set('hat', active);
  mockProducts.set('shirt', { ...active, status: 'sold', number: 0 });
  mockProducts.set('skirt', active);
  seedLikes(['hat', 'coat', 'shirt', 'skirt']);

  const first = await get('my-liked-items').query({ limit: 2 });
  expect(first.body.data.products).toMatchObject([
    { id: 'hat' },
    { id: 'shirt' },
  ]);
  expect(first.body.meta.hasMore).toBe(true);
  expect(first.body.meta.nextCursor).toBeTruthy();
  const next = await get('my-liked-items').query({
    limit: 2,
    cursor: first.body.meta.nextCursor,
  });
  expect(next.body.data.products).toMatchObject([{ id: 'skirt' }]);
  expect(next.body.meta.hasMore).toBe(false);

  const filtered = await get('my-liked-items').query({ status: 'unlisted' });
  expect(filtered.body.data.products).toEqual([]);
  mockProducts.set('coat', active);
  const restored = await get('my-liked-items');
  expect(restored.body.data.products).toHaveLength(4);
  expect(restored.body.data.products[1].id).toBe('coat');
});

it.each([
  { limit: 1, cap: 10, partial: false },
  { limit: 40, cap: 250, partial: true },
])(
  'resumes after the last scanned like at the $cap item boundary',
  async ({ limit, cap, partial }) => {
    const ids = Array.from({ length: cap + 1 }, (_, i) => 'item-' + i);
    for (const id of ids) mockProducts.set(id, unlisted);
    const active = { ...unlisted, status: 'active' };
    if (partial) mockProducts.set(ids[0], active);
    mockProducts.set(ids[cap], active);
    seedLikes(ids);
    const reads = jest.spyOn(mockProducts, 'get');

    const first = await get('my-liked-items').query({ limit });
    expect(first.status).toBe(200);
    expect(reads).toHaveBeenCalledTimes(cap);
    expect(first.body.data.products).toMatchObject(
      partial ? [{ id: ids[0] }] : [],
    );
    expect(first.body.meta.hasMore).toBe(true);
    expect(first.body.meta.nextCursor).toBeTruthy();

    const next = await get('my-liked-items').query({
      limit,
      cursor: first.body.meta.nextCursor,
    });
    expect(next.status).toBe(200);
    expect(reads).toHaveBeenCalledTimes(cap + 1);
    expect(next.body.data.products).toMatchObject([{ id: ids[cap] }]);
    expect(next.body.meta).toMatchObject({ hasMore: false, nextCursor: null });
  },
);

it('ends without a cursor when the last hidden like exhausts the scan budget', async () => {
  const ids = Array.from({ length: 10 }, (_, i) => 'hidden-' + i);
  for (const id of ids) mockProducts.set(id, unlisted);
  seedLikes(ids);
  const result = await get('my-liked-items').query({ limit: 1 });
  expect(result.status).toBe(200);
  expect(result.body.data.products).toEqual([]);
  expect(result.body.meta).toMatchObject({ hasMore: false, nextCursor: null });
});

it('accepts legacy liked cursors and rejects incomplete or invalid timestamps', async () => {
  const active = { ...unlisted, status: 'active' };
  mockProducts.set('hat', active);
  mockProducts.set('skirt', active);
  seedLikes(['hat', 'skirt'], 123000000);

  const first = await get('my-liked-items').query({ limit: 1 });
  expect(first.status).toBe(200);
  const { createdAtSeconds, createdAtNanoseconds, ...legacy } = JSON.parse(
    Buffer.from(first.body.meta.nextCursor, 'base64').toString('utf8'),
  );
  const resume = (data: object) =>
    get('my-liked-items').query({
      limit: 1,
      cursor: Buffer.from(JSON.stringify(data)).toString('base64'),
    });

  expect((await resume(legacy)).body.data.products).toMatchObject([
    { id: 'skirt' },
  ]);
  expect((await resume({ ...legacy, createdAtNanoseconds })).status).toBe(400);
  expect(
    (
      await resume({
        ...legacy,
        createdAtSeconds,
        createdAtNanoseconds: 1000000000,
      })
    ).status,
  ).toBe(400);
});
