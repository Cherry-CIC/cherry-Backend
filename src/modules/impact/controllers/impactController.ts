import { Request, Response } from 'express';
import { ResponseHandler } from '../../../shared/utils/responseHandler';
import { UserBlockRepository } from '../../blocks/repositories/UserBlockRepository';
import { Charity } from '../../charities/model/Charity';
import { CharityRepository } from '../../charities/repositories/CharityRepository';
import { UserProfileRepository } from '../../users/repositories/UserProfileRepository';
import { userIdParamsSchema } from '../../users/validators/userProfileValidator';
import { ImpactRepository } from '../repositories/ImpactRepository';
import { addCharityNames, calculateImpact } from '../services/calculateImpact';

const buildCharityNameMap = (charities: Charity[]): Map<string, string> => {
  const charityNames = new Map<string, string>();
  for (const charity of charities) {
    if (charity.id) {
      charityNames.set(charity.id, charity.name);
    }
  }
  return charityNames;
};

export const getMyImpact = async (req: Request, res: Response) => {
  res.setHeader?.('Cache-Control', 'private, no-store');
  const userId: string | undefined = (req as any).user?.uid;

  if (!userId) {
    return ResponseHandler.unauthorized(
      res,
      'User not authenticated',
      'Authentication required',
    );
  }

  try {
    const impactRepo = new ImpactRepository();
    const [orders, charities, visibleOnProfile] = await Promise.all([
      impactRepo.getOrdersForUser(userId),
      new CharityRepository().getAll(),
      impactRepo.getVisibilityForUser
        ? impactRepo.getVisibilityForUser(userId)
        : Promise.resolve(true),
    ]);

    const impact = addCharityNames(
      calculateImpact(orders, userId),
      buildCharityNameMap(charities),
    );

    return ResponseHandler.success(
      res,
      { currency: 'GBP', visibleOnProfile, ...impact },
      'Impact fetched successfully',
    );
  } catch (error) {
    console.error('Error fetching impact:', error);
    return ResponseHandler.internalServerError(res, 'Failed to fetch impact');
  }
};

export const updateMyImpactVisibility = async (req: Request, res: Response) => {
  res.setHeader?.('Cache-Control', 'private, no-store');
  const userId: string | undefined = (req as any).user?.uid;

  if (!userId) {
    return ResponseHandler.unauthorized(
      res,
      'User not authenticated',
      'Authentication required',
    );
  }

  const visibleOnProfile = req.body?.visibleOnProfile;
  if (typeof visibleOnProfile !== 'boolean') {
    return ResponseHandler.badRequest(
      res,
      'Validation failed',
      '"visibleOnProfile" must be a boolean',
    );
  }

  try {
    const saved = await new ImpactRepository().setVisibilityForUser(
      userId,
      visibleOnProfile,
    );
    return ResponseHandler.success(
      res,
      { visibleOnProfile: saved },
      'Impact visibility updated successfully',
    );
  } catch (error) {
    console.error('Error updating impact visibility:', error);
    return ResponseHandler.internalServerError(
      res,
      'Failed to update impact visibility',
    );
  }
};

export const getUserImpact = async (req: Request, res: Response) => {
  res.setHeader?.('Cache-Control', 'private, no-store');

  const { error, value } = userIdParamsSchema.validate(req.params ?? {});
  if (error) {
    return ResponseHandler.badRequest(
      res,
      'Validation failed',
      'Invalid user identifier',
    );
  }
  const targetUserId: string = value.userId;
  const viewerId: string | undefined = (req as any).user?.uid;

  try {
    const profile = await new UserProfileRepository().getByFirebaseUid(
      targetUserId,
    );
    if (!profile) {
      return ResponseHandler.notFound(res, 'This profile is unavailable');
    }

    if (viewerId && viewerId !== targetUserId) {
      const blockRepo = new UserBlockRepository();
      const [viewerBlockedTarget, targetBlockedViewer] = await Promise.all([
        blockRepo.isBlocked(viewerId, targetUserId),
        blockRepo.isBlocked(targetUserId, viewerId),
      ]);

      if (viewerBlockedTarget || targetBlockedViewer) {
        return ResponseHandler.success(
          res,
          { visibleOnProfile: false },
          'Impact is hidden',
        );
      }
    }

    const impactRepo = new ImpactRepository();
    const visibleOnProfile = await impactRepo.getVisibilityForUser(targetUserId);
    if (!visibleOnProfile) {
      return ResponseHandler.success(
        res,
        { visibleOnProfile: false },
        'Impact is hidden',
      );
    }

    const [orders, charities] = await Promise.all([
      impactRepo.getOrdersForUser(targetUserId),
      new CharityRepository().getAll(),
    ]);

    const impact = addCharityNames(
      calculateImpact(orders, targetUserId),
      buildCharityNameMap(charities),
    );

    return ResponseHandler.success(
      res,
      { currency: 'GBP', visibleOnProfile: true, ...impact },
      'Impact fetched successfully',
    );
  } catch (error) {
    console.error('Error fetching public user impact:', error);
    return ResponseHandler.internalServerError(res, 'Failed to fetch impact');
  }
};
