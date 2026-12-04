import { Request, Response } from 'express';
import { ResponseHandler } from '../../../shared/utils/responseHandler';
import { CharityRepository } from '../../charities/repositories/CharityRepository';
import { ImpactRepository } from '../repositories/ImpactRepository';
import { addCharityNames, calculateImpact } from '../services/calculateImpact';

export const getMyImpact = async (req: Request, res: Response) => {
  const userId: string | undefined = (req as any).user?.uid;

  if (!userId) {
    return ResponseHandler.unauthorized(res, 'User not authenticated', 'Authentication required');
  }

  try {
    const [orders, charities] = await Promise.all([
      new ImpactRepository().getOrdersForUser(userId),
      new CharityRepository().getAll(),
    ]);

    const charityNames = new Map<string, string>();
        for (const charity of charities) {
      if (charity.id) {
        charityNames.set(charity.id, charity.name);
      }
    }

    const impact = addCharityNames(calculateImpact(orders, userId), charityNames);

    return ResponseHandler.success(res, { currency: 'GBP', ...impact }, 'Impact fetched successfully');
  } catch (error) {
    console.error('Error fetching impact:', error);
    return ResponseHandler.internalServerError(res, 'Failed to fetch impact');
  }
};