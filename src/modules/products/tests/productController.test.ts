const mockGetProductService = jest.fn();
const mockGetRecommendationService = jest.fn();

jest.mock('../services/ServiceFactory', () => ({
  ServiceFactory: {
    getProductService: mockGetProductService,
    getRecommendationService: mockGetRecommendationService,
  },
}));

import {
  getAllProducts,
  getAllProductsWithDetails,
  getRecommendedProducts,
  getPublicProductWithDetails,
  getPublicProductsWithDetails,
  relistProduct,
  unlistProduct,
} from '../controllers/productController';

const createResponse = () => {
  const res: any = {};
  res.setHeader = jest.fn();
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
};

describe('productController listing status actions', () => {
  const productService = {
    getProductById: jest.fn(),
    unlistProduct: jest.fn(),
    relistProduct: jest.fn(),
    getPaginatedProducts: jest.fn(),
    getPaginatedProductsWithDetails: jest.fn(),
    getPublicProductWithDetails: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetProductService.mockReturnValue(productService);
  });

  it('lets a seller unlist their own product', async () => {
    productService.getProductById.mockResolvedValue({
      id: 'product-1',
      userId: 'seller-1',
      status: 'active',
    });
    productService.unlistProduct.mockResolvedValue({
      id: 'product-1',
      userId: 'seller-1',
      status: 'unlisted',
    });
    const req: any = {
      user: { uid: 'seller-1' },
      params: { id: 'product-1' },
    };
    const res = createResponse();

    await unlistProduct(req, res);

    expect(productService.unlistProduct).toHaveBeenCalledWith(
      'product-1',
      'seller-1',
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        message: 'Product unlisted successfully',
        data: expect.objectContaining({
          status: 'unlisted',
        }),
      }),
    );
  });

  it('forbids unlisting another seller’s product', async () => {
    productService.getProductById.mockResolvedValue({
      id: 'product-1',
      userId: 'seller-2',
      status: 'active',
    });
    const req: any = {
      user: { uid: 'seller-1' },
      params: { id: 'product-1' },
    };
    const res = createResponse();

    await unlistProduct(req, res);

    expect(productService.unlistProduct).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
  });

  it('lets a seller relist their own product', async () => {
    productService.getProductById.mockResolvedValue({
      id: 'product-1',
      userId: 'seller-1',
      status: 'unlisted',
      number: 1,
    });
    productService.relistProduct.mockResolvedValue({
      id: 'product-1',
      userId: 'seller-1',
      status: 'active',
      number: 1,
    });
    const req: any = {
      user: { uid: 'seller-1' },
      params: { id: 'product-1' },
    };
    const res = createResponse();

    await relistProduct(req, res);

    expect(productService.relistProduct).toHaveBeenCalledWith(
      'product-1',
      'seller-1',
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        message: 'Product relisted successfully',
        data: expect.objectContaining({
          status: 'active',
        }),
      }),
    );
  });

  it('returns conflict when a product cannot be relisted', async () => {
    productService.getProductById.mockResolvedValue({
      id: 'product-1',
      userId: 'seller-1',
      status: 'sold',
      number: 0,
    });
    productService.relistProduct.mockRejectedValue(
      new Error('Sold products cannot be relisted'),
    );
    const req: any = {
      user: { uid: 'seller-1' },
      params: { id: 'product-1' },
    };
    const res = createResponse();

    await relistProduct(req, res);

    expect(res.status).toHaveBeenCalledWith(409);
  });

  it('requires authentication and sets private no-store cache headers on product list endpoints', async () => {
    for (const handler of [getAllProducts, getAllProductsWithDetails]) {
      const res = createResponse();
      await handler({ query: {} } as any, res);

      expect(res.setHeader).toHaveBeenCalledWith(
        'Cache-Control',
        'private, no-store',
      );
      expect(res.status).toHaveBeenCalledWith(401);
    }
    expect(productService.getPaginatedProducts).not.toHaveBeenCalled();
    expect(
      productService.getPaginatedProductsWithDetails,
    ).not.toHaveBeenCalled();
  });

  it('forwards viewerId and query filters for getAllProducts and getAllProductsWithDetails', async () => {
    const product = {
      id: 'product-1',
      name: 'Jacket',
      price: 10,
      charityId: 'charity-1',
      status: 'active',
      hasSales: false,
      hasBeenEdited: false,
    };
    productService.getPaginatedProducts.mockResolvedValue({
      items: [product],
      limit: 20,
      nextCursor: null,
      hasMore: false,
    });
    productService.getPaginatedProductsWithDetails.mockResolvedValue({
      items: [{ ...product, charity: { id: 'charity-1', name: 'Charity' } }],
      limit: 20,
      nextCursor: 'next-1',
      hasMore: true,
    });

    const listRes = createResponse();
    await getAllProducts(
      {
        user: { uid: 'viewer-1' },
        query: { charityId: 'charity-1', limit: 20 },
      } as any,
      listRes,
    );

    expect(productService.getPaginatedProducts).toHaveBeenCalledWith(
      { charityId: 'charity-1', limit: 20 },
      'viewer-1',
    );
    expect(listRes.status).toHaveBeenCalledWith(200);
    expect(listRes.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        data: {
          products: [
            expect.objectContaining({
              id: 'product-1',
              securityFee: expect.any(Number),
            }),
          ],
        },
      }),
    );

    const detailsRes = createResponse();
    await getAllProductsWithDetails(
      {
        user: { uid: 'viewer-1' },
        query: { charityId: 'charity-1', limit: 20 },
      } as any,
      detailsRes,
    );

    expect(productService.getPaginatedProductsWithDetails).toHaveBeenCalledWith(
      { charityId: 'charity-1', limit: 20 },
      'viewer-1',
    );
    expect(detailsRes.status).toHaveBeenCalledWith(200);
    expect(detailsRes.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        meta: { limit: 20, nextCursor: 'next-1', hasMore: true },
        data: {
          products: [
            expect.objectContaining({
              id: 'product-1',
              charity: { id: 'charity-1', name: 'Charity' },
              securityFee: expect.any(Number),
            }),
          ],
        },
      }),
    );
  });

  it('allows unauthenticated public product browsing', async () => {
    const product = {
      id: 'product-1',
      name: 'Jacket',
      price: 10,
      status: 'active',
      number: 1,
      moderationStatus: 'approved',
      moderationReason: 'private reason',
      moderationUpdatedBy: 'staff',
      charity: { id: 'charity-1', name: 'Charity', contactEmail: 'private' },
    };
    productService.getPaginatedProductsWithDetails.mockResolvedValue({
      items: [product],
      limit: 20,
      nextCursor: null,
      hasMore: false,
    });
    productService.getPublicProductWithDetails.mockResolvedValue(product);

    const listRes = createResponse();
    await getPublicProductsWithDetails(
      { query: { charityId: 'charity-1', limit: 20 } } as any,
      listRes,
    );

    expect(listRes.setHeader).toHaveBeenCalledWith(
      'Cache-Control',
      'no-store',
    );
    expect(productService.getPaginatedProductsWithDetails).toHaveBeenCalledWith(
      { charityId: 'charity-1', limit: 20 },
    );
    expect(listRes.status).toHaveBeenCalledWith(200);

    const detailRes = createResponse();
    await getPublicProductWithDetails(
      { params: { id: 'product-1' } } as any,
      detailRes,
    );

    expect(productService.getPublicProductWithDetails).toHaveBeenCalledWith(
      'product-1',
    );
    expect(detailRes.status).toHaveBeenCalledWith(200);
    const item = listRes.json.mock.calls[0][0].data.products[0];
    expect(item).toEqual(detailRes.json.mock.calls[0][0].data);
    expect(item.securityFee).toBe(1);
    expect(item.description).toBe('');
    expect(item.charity.name).toBe('Charity');
    expect(item.charity).not.toHaveProperty('contactEmail');
    expect(item).not.toHaveProperty('moderationReason');
    expect(item).not.toHaveProperty('moderationUpdatedBy');
    expect(detailRes.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        message: 'Public product with details fetched successfully',
      }),
    );
  });

  it('keeps public listing errors out of caches and hides internal errors', async () => {
    const failure = new Error('private database details');
    productService.getPaginatedProductsWithDetails.mockRejectedValueOnce(failure);
    productService.getPublicProductWithDetails.mockRejectedValueOnce(failure);
    for (const handler of [getPublicProductsWithDetails, getPublicProductWithDetails]) {
      const res = createResponse();
      await handler({ query: {}, params: { id: 'product-1' } } as any, res);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.setHeader).toHaveBeenLastCalledWith('Cache-Control', 'no-store');
      expect(JSON.stringify(res.json.mock.calls)).not.toContain(failure.message);
    }
  });
});

describe('productController.getRecommendedProducts', () => {
  const recommendationService = { getRecommendedPage: jest.fn() };

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetRecommendationService.mockReturnValue(recommendationService);
  });

  it("returns the user's recommended page in the usual shape", async () => {
    recommendationService.getRecommendedPage.mockResolvedValue({
      items: [
        {
          id: 'product-1',
          price: 5,
          moderationReason: 'internal',
          moderationUpdatedBy: 'staff',
        },
      ],
      limit: 20,
      nextCursor: 'eyJwb3NpdGlvbiI6MjB9',
      hasMore: true,
    });
    const req: any = { user: { uid: 'buyer-1' }, query: { limit: 20 } };
    const res = createResponse();

    await getRecommendedProducts(req, res);

    expect(res.setHeader).toHaveBeenCalledWith(
      'Cache-Control',
      'private, no-store',
    );
    expect(recommendationService.getRecommendedPage).toHaveBeenCalledWith(
      'buyer-1',
      { limit: 20 },
    );
    expect(res.status).toHaveBeenCalledWith(200);
    const [item] = res.json.mock.calls[0][0].data.products;
    expect(item).not.toHaveProperty('moderationReason');
    expect(item).not.toHaveProperty('moderationUpdatedBy');
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        data: { products: [expect.objectContaining({ id: 'product-1' })] },
        meta: {
          limit: 20,
          nextCursor: 'eyJwb3NpdGlvbiI6MjB9',
          hasMore: true,
        },
      }),
    );
  });

  it('answers 410 when the feed expired, so the app loads page 1 again', async () => {
    recommendationService.getRecommendedPage.mockRejectedValue(
      new Error('Feed expired'),
    );
    const req: any = { user: { uid: 'buyer-1' }, query: { cursor: 'old' } };
    const res = createResponse();

    await getRecommendedProducts(req, res);

    expect(res.status).toHaveBeenCalledWith(410);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: false, message: 'Feed expired' }),
    );
  });

  // Only "Feed expired" may answer 410. The app loads page 1 again on a 410,
  // so a server error answered as 410 would make it reload over and over.
  // The header is checked on every failure too, not just on success.
  it.each([
    {
      what: 'a broken cursor',
      thrown: new Error('Invalid cursor'),
      status: 400,
      body: { message: 'Invalid cursor' },
    },
    {
      what: 'a feed save racing account deletion',
      thrown: new Error('Account deletion in progress'),
      status: 401,
      body: { message: 'Account deletion in progress' },
    },
    {
      what: 'an expired feed',
      thrown: new Error('Feed expired'),
      status: 410,
      body: { message: 'Feed expired' },
    },
    {
      what: 'another error that happens to say "expired"',
      thrown: new Error('Auth token expired'),
      status: 500,
      body: {
        message: 'Failed to fetch recommended products',
        error: 'Auth token expired',
      },
    },
    {
      what: 'a server error',
      thrown: new Error('Firestore down'),
      status: 500,
      body: {
        message: 'Failed to fetch recommended products',
        error: 'Firestore down',
      },
    },
    {
      what: 'something thrown that is not an Error',
      thrown: 'boom',
      status: 500,
      body: {
        message: 'Failed to fetch recommended products',
        error: 'Unknown error',
      },
    },
  ])(
    'answers $status for $what, and stops it being cached',
    async ({ thrown, status, body }) => {
      recommendationService.getRecommendedPage.mockRejectedValue(thrown);
      const req: any = { user: { uid: 'buyer-1' }, query: {} };
      const res = createResponse();

      await getRecommendedProducts(req, res);

      expect(res.status).toHaveBeenCalledWith(status);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ success: false, ...body }),
      );
      expect(res.setHeader).toHaveBeenCalledWith(
        'Cache-Control',
        'private, no-store',
      );
    },
  );
});
