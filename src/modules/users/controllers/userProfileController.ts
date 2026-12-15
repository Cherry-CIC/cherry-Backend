import { Request, Response } from 'express';
import { ResponseHandler } from '../../../shared/utils/responseHandler';
import { UserProductsQuery } from '../model/UserProfile';
import { InvalidUserProductCursor } from '../services/UserProductCursor';
import { UserProfileService } from '../services/UserProfileService';

const viewerIdFrom = (req: Request): string | undefined =>
  (req as Request & { user?: { uid?: string } }).user?.uid;

export const getUserProfile = async (
  req: Request,
  res: Response,
): Promise<void> => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const profile = await new UserProfileService().getUserProfile(
      req.params.userId as string,
    );
    if (!profile) {
      ResponseHandler.notFound(res, 'This profile is unavailable');
      return;
    }
    res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    ResponseHandler.data(res, profile);
  } catch {
    // Fixed metadata only: never log UIDs, tokens, documents or raw exceptions.
    console.error('user_profile.fetch_failed');
    ResponseHandler.custom(
      res,
      503,
      false,
      'Unable to load this profile. Please try again.',
    );
  }
};

export const getUserProducts = async (
  req: Request,
  res: Response,
): Promise<void> => {
  const viewerId = viewerIdFrom(req);
  // Guests and signed-in buyers share this URL, but their block filters differ.
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const page = await new UserProfileService().getUserProducts(
      req.params.userId as string,
      viewerId,
      req.query as unknown as UserProductsQuery,
    );
    if (!page) {
      ResponseHandler.notFound(res, 'This profile is unavailable');
      return;
    }
    ResponseHandler.paginated(res, page.data, page.meta);
  } catch (error: unknown) {
    if (error instanceof InvalidUserProductCursor) {
      ResponseHandler.badRequest(res, 'Invalid cursor');
      return;
    }
    // Fixed metadata only: never log UIDs, tokens, documents or raw exceptions.
    console.error('user_products.fetch_failed');
    ResponseHandler.custom(
      res,
      503,
      false,
      'Unable to load these products. Please try again.',
    );
  }
};
