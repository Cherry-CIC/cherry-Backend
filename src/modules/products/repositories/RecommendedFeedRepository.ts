// Saved Home feed orders (issue #57). Page 1 of GET /api/products/recommended
// saves its order of product ids here, and later pages read it back.
//
// They're kept in Firestore, not in the server's memory, so every copy of the
// server (Cloud Run can run several) sees the same orders, and account
// deletion can delete them all, wherever they were made.
import { Timestamp } from 'firebase-admin/firestore';
import { firestore } from '../../../shared/config/firebaseConfig';

// Account deletion (UserRepository) deletes from here too.
export const RECOMMENDED_FEEDS_COLLECTION = 'recommended_feeds';

export interface SavedFeed {
  ids: string[];
  savedAt: Date; // when its page 1 was made
}

export class RecommendedFeedRepository {
  constructor(private readonly db = firestore) {}

  // One doc per feed. The feed id is always a 36 character UUID at the end,
  // so 2 different users can't end up with the same doc id.
  private doc(userId: string, feedId: string) {
    return this.db
      .collection(RECOMMENDED_FEEDS_COLLECTION)
      .doc(`${userId}_${feedId}`);
  }

  // expiresAt is for Firestore's TTL policy, which deletes the doc some time
  // after that moment (it can be up to a day late).
  async save(
    userId: string,
    feedId: string,
    feed: SavedFeed & { expiresAt: Date },
  ): Promise<void> {
    await this.doc(userId, feedId).set({
      userId,
      ids: feed.ids,
      savedAt: Timestamp.fromDate(feed.savedAt),
      expiresAt: Timestamp.fromDate(feed.expiresAt),
    });
  }

  // Null if there's no saved order for this user and feed. A damaged doc
  // (ids missing, not a list, or holding something other than an id) counts
  // as none too, so the feed answers "Feed expired" and the app reloads
  // page 1, instead of a 500 on every retry.
  async get(userId: string, feedId: string): Promise<SavedFeed | null> {
    const snapshot = await this.doc(userId, feedId).get();
    const data = snapshot.data();
    if (
      !data ||
      !(data.savedAt instanceof Timestamp) ||
      !Array.isArray(data.ids) ||
      !data.ids.every(
        (id: unknown) =>
          typeof id === 'string' && id !== '' && !id.includes('/'),
      )
    ) {
      return null;
    }
    return { ids: data.ids, savedAt: data.savedAt.toDate() };
  }

  // Deletes up to `max` feeds, from any user, that expired at or before
  // `now`. Returns how many it deleted.
  async deleteExpired(now: Date, max: number): Promise<number> {
    const snapshot = await this.db
      .collection(RECOMMENDED_FEEDS_COLLECTION)
      .where('expiresAt', '<=', Timestamp.fromDate(now))
      .limit(max)
      .get();
    if (snapshot.empty) {
      return 0;
    }
    const batch = this.db.batch();
    snapshot.docs.forEach((doc) => batch.delete(doc.ref));
    await batch.commit();
    return snapshot.size;
  }
}
