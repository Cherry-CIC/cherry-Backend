import express from 'express';
import request from 'supertest';
import { ProductLikeRepository } from '../repositories/ProductLikeRepository';
import productRoutes from '../routes/productRoutes';

const mockProducts = new Map<string, Record<string, unknown>>();
const mockUpdate = jest.fn();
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
    collection: () => ({
      where: () => ({ get: async () => ({ docs: [] }) }),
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

it('skips unlisted likes without losing the last visible item on the next page', async () => {
  const active = { ...unlisted, status: 'active' };
  mockProducts.set('hat', active);
  mockProducts.set('shirt', { ...active, status: 'sold', number: 0 });
  mockProducts.set('skirt', active);
  const likes = ['hat', 'coat', 'shirt', 'skirt'].map((productId, i) => ({
    productId,
    userId: 'buyer',
    id: 'buyer_' + productId,
    createdAt: new Date(4000 - i * 1000),
  }));
  jest
    .spyOn(ProductLikeRepository.prototype, 'getLikedProductsPage')
    .mockImplementation(async (_, limit, cursor) => {
      const start = cursor
        ? likes.findIndex((like) => like.id === cursor.id) + 1
        : 0;
      return {
        likes: likes.slice(start, start + limit),
        hasMore: start + limit < likes.length,
      };
    });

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
