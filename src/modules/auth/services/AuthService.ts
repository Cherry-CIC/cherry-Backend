import { admin } from '../../../shared/config/firebaseConfig';
import { UserRepository } from '../repositories/UserRepository';
import { ServiceFactory } from '../../products/services/ServiceFactory';

export type DeleteAccountResult = {
  deletedUserProfiles: number;
  deletedUnsoldProducts: number;
  anonymisedProducts: number;
  anonymisedOrders: number;
  anonymisedShipments: number;
  deletedLikes: number;
};

export interface IAuthService {
  deleteAccount(firebaseUid: string): Promise<DeleteAccountResult | null>;
}

export class AuthService implements IAuthService {
  constructor(
    private readonly userRepo: UserRepository = new UserRepository(),
    // Drops the user's saved Home feed orders, kept in memory only.
    private readonly forgetFeeds: (firebaseUid: string) => void = (uid) =>
      ServiceFactory.getRecommendationService().forgetUser(uid),
  ) {}

  async deleteAccount(
    firebaseUid: string,
  ): Promise<DeleteAccountResult | null> {
    // Revoke refresh tokens first to mark all existing sessions as revoked.
    // This makes verifyIdToken(..., true) fail for already-issued tokens.
    try {
      await admin.auth().revokeRefreshTokens(firebaseUid);
    } catch (err: any) {
      const code = err && err.code ? err.code : null;
      // If user not found, continue to attempt cleanup of Firestore data.
      if (code && code !== 'auth/user-not-found') {
        throw err;
      }
    }

    // Perform Firestore cleanup before deleting the auth user so a cleanup
    // failure does not leave the user locked out while their data remains.
    const deletedCounts = await this.userRepo.deleteAccountData(firebaseUid);
    // The privacy notice says temporary Home feed records go too.
    this.forgetFeeds(firebaseUid);

    // Delete the Firebase Auth user after cleanup. If the auth user is already
    // gone, continue returning the cleanup summary.
    try {
      await admin.auth().deleteUser(firebaseUid);
    } catch (err: any) {
      const code = err && err.code ? err.code : null;
      if (code && code !== 'auth/user-not-found') {
        throw err;
      }
    }

    return deletedCounts;
  }
}
