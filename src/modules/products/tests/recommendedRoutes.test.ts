// GET /api/products/recommended through the real router, the real auth
// middleware, the real query rules (productListQuerySchema) and the real
// controller. Only Firebase's token check and the feed service are faked.
import express from 'express';
import request from 'supertest';

const mockGetRecommendedPage = jest.fn();

jest.mock('../services/ServiceFactory', () => ({
  ServiceFactory: {
    getRecommendationService: () => ({
      getRecommendedPage: mockGetRecommendedPage,
    }),
  },
}));

jest.mock('../../../shared/config/firebaseConfig', () => ({
  admin: {
    auth: () => ({
      verifyIdToken: async (token: string) => {
        if (token !== 'buyer') throw new Error('invalid');
        return { uid: 'buyer-1' };
      },
    }),
  },
}));

import productRoutes from '../routes/productRoutes';

const app = express();
app.use('/api/products', productRoutes);

beforeEach(() => {
  jest.clearAllMocks();
  mockGetRecommendedPage.mockResolvedValue({
    items: [],
    limit: 20,
    nextCursor: null,
    hasMore: false,
  });
});

describe('GET /api/products/recommended', () => {
  it('reaches the feed for a signed-in user with a normal request', async () => {
    // Shows the setup works, so the 400s below come from the query rules.
    const res = await request(app)
      .get('/api/products/recommended')
      .set('Authorization', 'Bearer buyer');

    expect(res.status).toBe(200);
    expect(mockGetRecommendedPage).toHaveBeenCalledTimes(1);
  });

  // The docs say limit is a whole number from 1 to 50. Without the check,
  // the service would quietly turn 0 or 1.5 into another page size.
  it.each(['0', '51', 'abc', '1.5'])(
    'answers 400 for limit=%s, without asking the feed',
    async (limit) => {
      const res = await request(app)
        .get(`/api/products/recommended?limit=${limit}`)
        .set('Authorization', 'Bearer buyer');

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(mockGetRecommendedPage).not.toHaveBeenCalled();
    },
  );

  it('answers 401 without a token, without asking the feed', async () => {
    const res = await request(app).get('/api/products/recommended');

    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
    expect(mockGetRecommendedPage).not.toHaveBeenCalled();
  });
});
