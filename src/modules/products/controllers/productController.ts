import {
  exposedListing,
  sendListingSafetyError,
} from '../../../shared/utils/listingSafety';
import { Request, Response, NextFunction } from 'express';
import { ServiceFactory } from '../services/ServiceFactory';
import { ResponseHandler } from '../../../shared/utils/responseHandler';
import { requireSingleParam } from '../../../shared/utils/requestParam';
import { calculateSecurityFeePence } from '../../../shared/config/checkoutConfig';
import { gbpToPence } from '../../../shared/utils/money';
import { publicListing } from '../../../shared/utils/publicListing';
import { ProductListQuery } from '../services/ProductService';
import { RecommendedQuery } from '../services/RecommendationService';

const withSecurityFee = <T extends { price: number }>(product: T) => ({
  ...exposedListing(product),
  securityFee: calculateSecurityFeePence(gbpToPence(product.price)) / 100,
});

const viewerIdFrom = (req: Request): string | undefined =>
  (req as Request & { user?: { uid?: string } }).user?.uid;

const sendPaginatedProductsResponse = <T extends { price: number }>(
  res: Response,
  items: T[],
  limit: number,
  nextCursor: string | null,
  hasMore: boolean,
  message: string,
) => {
  res.status(200).json({
    success: true,
    message,
    data: {
      products: items.map((product) => withSecurityFee(product)),
    },
    meta: {
      limit,
      nextCursor,
      hasMore,
    },
    timestamp: new Date().toISOString(),
  });
};

export const getAllProducts = async (
  req: Request,
  res: Response,
): Promise<void> => {
  res.setHeader('Cache-Control', 'private, no-store');
  const viewerId = viewerIdFrom(req);
  if (!viewerId) {
    ResponseHandler.unauthorized(res, 'Authentication required');
    return;
  }

  try {
    const productService = ServiceFactory.getProductService();
    const query = req.query as unknown as ProductListQuery;
    const result = await productService.getPaginatedProducts(query, viewerId);
    sendPaginatedProductsResponse(
      res,
      result.items,
      result.limit,
      result.nextCursor,
      result.hasMore,
      'Products fetched successfully',
    );
  } catch (err) {
    if (err instanceof Error && err.message === 'Invalid cursor') {
      ResponseHandler.badRequest(res, 'Invalid cursor', err.message);
      return;
    }
    ResponseHandler.internalServerError(
      res,
      'Failed to fetch products',
      err instanceof Error ? err.message : 'Unknown error',
    );
  }
};

export const createProduct = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const productService = ServiceFactory.getProductService();
    const user = (req as any).user;
    const productData = { ...req.body, userId: user.uid };
    const product = await productService.createProduct(productData);
    ResponseHandler.created(
      res,
      exposedListing(product!),
      'Product created successfully',
    );
  } catch (err) {
    if (sendListingSafetyError(res, err)) return;
    if (
      err instanceof Error &&
      (err.message === 'Category not found' ||
        err.message === 'Charity not found' ||
        err.message === 'Postage size not found')
    ) {
      ResponseHandler.badRequest(res, err.message);
      return;
    }
    ResponseHandler.internalServerError(
      res,
      'Failed to create product',
      err instanceof Error ? err.message : 'Unknown error',
    );
  }
};

export const getProductById = async (
  req: Request,
  res: Response,
): Promise<void> => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const productService = ServiceFactory.getProductService();
    const id = requireSingleParam(req.params.id);
    if (!id) {
      ResponseHandler.badRequest(res, 'Product ID is required');
      return;
    }
    const product = await productService.getVisibleProductById(
      id,
      viewerIdFrom(req),
    );

    if (!product) {
      ResponseHandler.notFound(
        res,
        'Product not found',
        `Product with ID ${id} does not exist`,
      );
      return;
    }

    ResponseHandler.success(
      res,
      withSecurityFee(product),
      'Product fetched successfully',
    );
  } catch (err) {
    ResponseHandler.internalServerError(
      res,
      'Failed to fetch product',
      err instanceof Error ? err.message : 'Unknown error',
    );
  }
};

export const getProductWithDetails = async (
  req: Request,
  res: Response,
): Promise<void> => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const productService = ServiceFactory.getProductService();
    const id = requireSingleParam(req.params.id);
    if (!id) {
      ResponseHandler.badRequest(res, 'Product ID is required');
      return;
    }
    const product = await productService.getVisibleProductWithDetails(
      id,
      viewerIdFrom(req),
    );

    if (!product) {
      ResponseHandler.notFound(
        res,
        'Product not found',
        `Product with ID ${id} does not exist`,
      );
      return;
    }

    ResponseHandler.success(
      res,
      withSecurityFee(product),
      'Product with details fetched successfully',
    );
  } catch (err) {
    ResponseHandler.internalServerError(
      res,
      'Failed to fetch product details',
      err instanceof Error ? err.message : 'Unknown error',
    );
  }
};

export const getAllProductsWithDetails = async (
  req: Request,
  res: Response,
): Promise<void> => {
  res.setHeader('Cache-Control', 'private, no-store');
  const viewerId = viewerIdFrom(req);
  if (!viewerId) {
    ResponseHandler.unauthorized(res, 'Authentication required');
    return;
  }

  try {
    const productService = ServiceFactory.getProductService();
    const query = req.query as unknown as ProductListQuery;
    const result = await productService.getPaginatedProductsWithDetails(
      query,
      viewerId,
    );
    sendPaginatedProductsResponse(
      res,
      result.items,
      result.limit,
      result.nextCursor,
      result.hasMore,
      'Products with details fetched successfully',
    );
  } catch (err) {
    if (err instanceof Error && err.message === 'Invalid cursor') {
      ResponseHandler.badRequest(res, 'Invalid cursor', err.message);
      return;
    }
    ResponseHandler.internalServerError(
      res,
      'Failed to fetch products with details',
      err instanceof Error ? err.message : 'Unknown error',
    );
  }
};

export const getPublicProductsWithDetails = async (
  req: Request,
  res: Response,
): Promise<void> => {
  res.setHeader('Cache-Control', 'no-store');

  try {
    const productService = ServiceFactory.getProductService();
    const query = req.query as unknown as ProductListQuery;
    const result = await productService.getPaginatedProductsWithDetails(query);
    sendPaginatedProductsResponse(
      res,
      result.items.map(publicListing),
      result.limit,
      result.nextCursor,
      result.hasMore,
      'Public products with details fetched successfully',
    );
  } catch (err) {
    if (err instanceof Error && err.message === 'Invalid cursor') {
      ResponseHandler.badRequest(res, 'Invalid cursor', err.message);
      return;
    }
    ResponseHandler.internalServerError(
      res,
      'Failed to fetch public products',
    );
  }
};

export const getPublicProductWithDetails = async (
  req: Request,
  res: Response,
): Promise<void> => {
  res.setHeader('Cache-Control', 'no-store');

  try {
    const productService = ServiceFactory.getProductService();
    const id = requireSingleParam(req.params.id);
    if (!id) {
      ResponseHandler.badRequest(res, 'Product ID is required');
      return;
    }

    const product = await productService.getPublicProductWithDetails(id);
    if (!product) {
      ResponseHandler.notFound(
        res,
        'Product not found',
        `Product with ID ${id} does not exist or is not available`,
      );
      return;
    }

    ResponseHandler.success(
      res,
      withSecurityFee(publicListing(product)),
      'Public product with details fetched successfully',
    );
  } catch (err) {
    ResponseHandler.internalServerError(
      res,
      'Failed to fetch public product details',
    );
  }
};

// The personalised home feed (issue #57). Same response shape as
// /with-details, so the app only needs to change the address it calls.
export const getRecommendedProducts = async (
  req: Request,
  res: Response,
): Promise<void> => {
  // This user's own feed, so browsers and proxies mustn't store it.
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const recommendationService = ServiceFactory.getRecommendationService();
    const user = (req as any).user;
    const query = req.query as unknown as RecommendedQuery;
    const result = await recommendationService.getRecommendedPage(
      user.uid,
      query,
    );
    sendPaginatedProductsResponse(
      res,
      result.items.map(publicListing),
      result.limit,
      result.nextCursor,
      result.hasMore,
      'Recommended products fetched successfully',
    );
  } catch (err) {
    if (err instanceof Error && err.message === 'Invalid cursor') {
      ResponseHandler.badRequest(res, 'Invalid cursor', err.message);
      return;
    }
    if (
      err instanceof Error &&
      err.message === 'Account deletion in progress'
    ) {
      ResponseHandler.unauthorized(res, 'Account deletion in progress');
      return;
    }
    // 410 Gone: this feed's saved order no longer exists, so the app loads
    // page 1 again.
    if (err instanceof Error && err.message === 'Feed expired') {
      ResponseHandler.custom(
        res,
        410,
        false,
        'Feed expired',
        undefined,
        err.message,
      );
      return;
    }
    ResponseHandler.internalServerError(
      res,
      'Failed to fetch recommended products',
      err instanceof Error ? err.message : 'Unknown error',
    );
  }
};

export const getMyProducts = async (
  req: Request,
  res: Response,
): Promise<void> => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const productService = ServiceFactory.getProductService();
    const user = (req as any).user;
    const query = req.query as unknown as ProductListQuery;
    const result = await productService.getPaginatedProductsByUserId(
      user.uid,
      query,
    );

    sendPaginatedProductsResponse(
      res,
      result.items,
      result.limit,
      result.nextCursor,
      result.hasMore,
      'User products fetched successfully',
    );
  } catch (err) {
    if (err instanceof Error && err.message === 'Invalid cursor') {
      ResponseHandler.badRequest(res, 'Invalid cursor', err.message);
      return;
    }
    ResponseHandler.internalServerError(
      res,
      'Failed to fetch user products',
      err instanceof Error ? err.message : 'Unknown error',
    );
  }
};

export const getMyLikedProducts = async (
  req: Request,
  res: Response,
): Promise<void> => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const productService = ServiceFactory.getProductService();
    const user = (req as any).user;
    const query = req.query as unknown as ProductListQuery;
    const result = await productService.getPaginatedLikedProductsByUserId(
      user.uid,
      query,
    );

    sendPaginatedProductsResponse(
      res,
      result.items,
      result.limit,
      result.nextCursor,
      result.hasMore,
      'Liked products fetched successfully',
    );
  } catch (err) {
    if (err instanceof Error && err.message === 'Invalid cursor') {
      ResponseHandler.badRequest(res, 'Invalid cursor', err.message);
      return;
    }
    ResponseHandler.internalServerError(
      res,
      'Failed to fetch liked products',
      err instanceof Error ? err.message : 'Unknown error',
    );
  }
};

export const updateProduct = async (
  req: Request,
  res: Response,
): Promise<void> => {
  try {
    const productService = ServiceFactory.getProductService();
    const id = requireSingleParam(req.params.id);
    if (!id) {
      ResponseHandler.badRequest(res, 'Product ID is required');
      return;
    }
    const user = (req as any).user;
    const updateData = req.body;

    const product = await productService.updateProduct(
      id,
      updateData,
      user.uid,
    );
    ResponseHandler.success(
      res,
      exposedListing(product!),
      'Product updated successfully',
    );
  } catch (err) {
    if (sendListingSafetyError(res, err)) return;
    if (
      err instanceof Error &&
      (err.message === 'Category not found' ||
        err.message === 'Charity not found' ||
        err.message === 'Postage size not found')
    ) {
      ResponseHandler.badRequest(res, err.message);
      return;
    }
    ResponseHandler.internalServerError(
      res,
      'Failed to update product',
      err instanceof Error ? err.message : 'Unknown error',
    );
  }
};

export const deleteProduct = async (
  req: Request,
  res: Response,
): Promise<void> => {
  try {
    const productService = ServiceFactory.getProductService();
    const id = requireSingleParam(req.params.id);
    if (!id) {
      ResponseHandler.badRequest(res, 'Product ID is required');
      return;
    }
    const user = (req as any).user;

    // Ownership and eligibility are checked atomically with listing deletion.
    await productService.deleteProduct(id, user.uid);
    ResponseHandler.success(res, null, 'Product deleted successfully');
  } catch (err) {
    if (sendListingSafetyError(res, err)) return;
    ResponseHandler.internalServerError(
      res,
      'Failed to delete product',
      err instanceof Error ? err.message : 'Unknown error',
    );
  }
};

export const unlistProduct = async (
  req: Request,
  res: Response,
): Promise<void> => {
  try {
    const productService = ServiceFactory.getProductService();
    const id = requireSingleParam(req.params.id);
    if (!id) {
      ResponseHandler.badRequest(res, 'Product ID is required');
      return;
    }
    const user = (req as any).user;

    const existingProduct = await productService.getProductById(id);
    if (!existingProduct) {
      ResponseHandler.notFound(
        res,
        'Product not found',
        `Product with ID ${id} does not exist`,
      );
      return;
    }

    if (existingProduct.userId !== user.uid) {
      ResponseHandler.forbidden(
        res,
        'Access denied',
        'You can only unlist your own products',
      );
      return;
    }

    const product = await productService.unlistProduct(id, user.uid);
    ResponseHandler.success(
      res,
      exposedListing(product!),
      'Product unlisted successfully',
    );
  } catch (err) {
    if (sendListingSafetyError(res, err)) return;
    if (
      err instanceof Error &&
      err.message === 'Sold products cannot be unlisted'
    ) {
      ResponseHandler.conflict(res, 'Product cannot be unlisted', err.message);
      return;
    }
    ResponseHandler.internalServerError(
      res,
      'Failed to unlist product',
      err instanceof Error ? err.message : 'Unknown error',
    );
  }
};

export const relistProduct = async (
  req: Request,
  res: Response,
): Promise<void> => {
  try {
    const productService = ServiceFactory.getProductService();
    const id = requireSingleParam(req.params.id);
    if (!id) {
      ResponseHandler.badRequest(res, 'Product ID is required');
      return;
    }
    const user = (req as any).user;

    const existingProduct = await productService.getProductById(id);
    if (!existingProduct) {
      ResponseHandler.notFound(
        res,
        'Product not found',
        `Product with ID ${id} does not exist`,
      );
      return;
    }

    if (existingProduct.userId !== user.uid) {
      ResponseHandler.forbidden(
        res,
        'Access denied',
        'You can only relist your own products',
      );
      return;
    }

    const product = await productService.relistProduct(id, user.uid);
    ResponseHandler.success(
      res,
      exposedListing(product!),
      'Product relisted successfully',
    );
  } catch (err) {
    if (sendListingSafetyError(res, err)) return;
    if (
      err instanceof Error &&
      (err.message === 'Sold products cannot be relisted' ||
        err.message === 'Product must have stock before it can be relisted')
    ) {
      ResponseHandler.conflict(res, 'Product cannot be relisted', err.message);
      return;
    }
    ResponseHandler.internalServerError(
      res,
      'Failed to relist product',
      err instanceof Error ? err.message : 'Unknown error',
    );
  }
};

export const likeProduct = async (
  req: Request,
  res: Response,
): Promise<void> => {
  try {
    const productService = ServiceFactory.getProductService();
    const user = (req as any).user;
    const id = requireSingleParam(req.params.id);
    if (!id) {
      ResponseHandler.badRequest(res, 'Product ID is required');
      return;
    }
    const { like } = req.body;

    if (typeof like !== 'boolean') {
      ResponseHandler.badRequest(
        res,
        'Like must be a boolean (true to like, false to unlike)',
      );
      return;
    }

    const { product, liked } = await productService.setProductLikeStatus(
      user.uid,
      id,
      like,
    );

    ResponseHandler.success(
      res,
      {
        ...exposedListing(product),
        liked,
      },
      'Product likes updated successfully',
    );
  } catch (err) {
    if (sendListingSafetyError(res, err)) return;
    if (err instanceof Error && err.message === 'Product not found') {
      ResponseHandler.notFound(
        res,
        'Product not found',
        `Product with ID ${req.params.id} does not exist`,
      );
      return;
    }
    ResponseHandler.internalServerError(
      res,
      'Failed to update product likes',
      err instanceof Error ? err.message : 'Unknown error',
    );
  }
};
