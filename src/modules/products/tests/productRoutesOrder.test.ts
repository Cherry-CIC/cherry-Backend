import express from 'express';
import request from 'supertest';

const mockGetProductById = jest.fn((req, res) => {
  res.status(200).json({ handler: 'getProductById', id: req.params.id });
});
const mockGetMyProducts = jest.fn((_req, res) => {
  res.status(200).json({ handler: 'getMyProducts' });
});
const mockGetMyLikedProducts = jest.fn((_req, res) => {
  res.status(200).json({ handler: 'getMyLikedProducts' });
});
const mockUnlistProduct = jest.fn((req, res) => {
  res.status(200).json({ handler: 'unlistProduct', id: req.params.id });
});
const mockRelistProduct = jest.fn((req, res) => {
  res.status(200).json({ handler: 'relistProduct', id: req.params.id });
});
const mockGetRecommendedProducts = jest.fn((_req, res) => {
  res.status(200).json({ handler: 'getRecommendedProducts' });
});

jest.mock('../../../shared/middleware/authMiddleWare', () => ({
  authMiddleware: (req: any, _res: any, next: any) => {
    req.user = { uid: 'user-1' };
    next();
  },
}));

jest.mock('../../../shared/middleware/validateRequest', () => ({
  validateRequest: () => (_req: any, _res: any, next: any) => next(),
}));

jest.mock('../validators/productIdValidator', () => ({
  validateProductId: (_req: any, _res: any, next: any) => next(),
}));

jest.mock('../validators/productValidator', () => ({
  productListQuerySchema: {},
  validateProduct: (_req: any, _res: any, next: any) => next(),
  validateProductUpdate: (_req: any, _res: any, next: any) => next(),
}));

jest.mock('../controllers/productController', () => ({
  getAllProducts: jest.fn((_req, res) =>
    res.status(200).json({ handler: 'getAllProducts' }),
  ),
  createProduct: jest.fn((_req, res) =>
    res.status(201).json({ handler: 'createProduct' }),
  ),
  getProductById: mockGetProductById,
  getProductWithDetails: jest.fn((_req, res) =>
    res.status(200).json({ handler: 'getProductWithDetails' }),
  ),
  getAllProductsWithDetails: jest.fn((_req, res) =>
    res.status(200).json({ handler: 'getAllProductsWithDetails' }),
  ),
  getRecommendedProducts: mockGetRecommendedProducts,
  getPublicProductsWithDetails: jest.fn((_req, res) =>
    res.status(200).json({ handler: 'getPublicProductsWithDetails' }),
  ),
  getPublicProductWithDetails: jest.fn((req, res) =>
    res
      .status(200)
      .json({ handler: 'getPublicProductWithDetails', id: req.params.id }),
  ),
  getMyProducts: mockGetMyProducts,
  getMyLikedProducts: mockGetMyLikedProducts,
  updateProduct: jest.fn((_req, res) =>
    res.status(200).json({ handler: 'updateProduct' }),
  ),
  deleteProduct: jest.fn((_req, res) =>
    res.status(200).json({ handler: 'deleteProduct' }),
  ),
  unlistProduct: mockUnlistProduct,
  relistProduct: mockRelistProduct,
  likeProduct: jest.fn((_req, res) =>
    res.status(200).json({ handler: 'likeProduct' }),
  ),
}));

const productRoutes = require('../routes/productRoutes').default;

describe('product route ordering', () => {
  const app = express();
  app.use('/api/products', productRoutes);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('routes /my-products before the generic product id route', async () => {
    const res = await request(app).get('/api/products/my-products');

    expect(res.statusCode).toBe(200);
    expect(res.body.handler).toBe('getMyProducts');
    expect(mockGetMyProducts).toHaveBeenCalledTimes(1);
    expect(mockGetProductById).not.toHaveBeenCalled();
  });

  it('routes /my-liked-items before the generic product id route', async () => {
    const res = await request(app).get('/api/products/my-liked-items');

    expect(res.statusCode).toBe(200);
    expect(res.body.handler).toBe('getMyLikedProducts');
    expect(mockGetMyLikedProducts).toHaveBeenCalledTimes(1);
    expect(mockGetProductById).not.toHaveBeenCalled();
  });

  it('routes /recommended before the generic product id route', async () => {
    const res = await request(app).get('/api/products/recommended');

    expect(res.statusCode).toBe(200);
    expect(res.body.handler).toBe('getRecommendedProducts');
    expect(mockGetRecommendedProducts).toHaveBeenCalledTimes(1);
    expect(mockGetProductById).not.toHaveBeenCalled();
  });

  it('routes /:id/unlist to the unlist handler', async () => {
    const res = await request(app).post('/api/products/product-1/unlist');

    expect(res.statusCode).toBe(200);
    expect(res.body.handler).toBe('unlistProduct');
    expect(mockUnlistProduct).toHaveBeenCalledTimes(1);
    expect(mockGetProductById).not.toHaveBeenCalled();
  });

  it('routes /:id/relist to the relist handler', async () => {
    const res = await request(app).post('/api/products/product-1/relist');

    expect(res.statusCode).toBe(200);
    expect(res.body.handler).toBe('relistProduct');
    expect(mockRelistProduct).toHaveBeenCalledTimes(1);
    expect(mockGetProductById).not.toHaveBeenCalled();
  });
});
