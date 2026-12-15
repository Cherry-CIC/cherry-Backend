// The recommended feed (issue #57): GET /api/products/recommended.
//
// Page 1 reads the user's newest likes, purchases and blocks, scores the newest
// products against their taste, and saves the order in Firestore
// (RecommendedFeedRepository). Later pages walk through that saved order, so
// it stays the same until the user refreshes, whichever server copy answers.
// If the saved order is gone or more than an hour old, a later page answers
// "Feed expired", and the app starts again from page 1.
import { randomUUID } from 'crypto';
import { Product } from '../model/Product';
import { ProductLikeRepository } from '../repositories/ProductLikeRepository';
import { RecommendedFeedRepository } from '../repositories/RecommendedFeedRepository';
import { OrderRepository } from '../../order/repositories/OrderRepository';
import { UserBlockRepository } from '../../blocks/repositories/UserBlockRepository';
import { CharityBlockRepository } from '../../blocks/repositories/CharityBlockRepository';
import {
  PaginatedResult,
  ProductService,
  ProductWithDetails,
} from './ProductService';
import { buildTasteProfile, rankProducts } from './recommendationScoring';

// How many of the newest products are considered for one feed.
export const MAX_CANDIDATES = 200;

// How many of the newest likes the feed reads. They build the taste, and
// they're left out of the feed. Each older like counts a little less, so
// likes past 100 add up to under 1% of the taste. Someone with more likes
// than this has older ones the feed doesn't read, so page 1 checks its items
// against all their likes, like later pages do.
export const MAX_PROFILE_LIKES = 100;

// How long a feed order can be used, counted from its page 1. The privacy
// notice says the temporary feed order is kept for up to an hour. After that,
// its next page answers "Feed expired".
export const MAX_FEED_AGE_MS = 60 * 60 * 1000;

// How many expired feed orders (from any user) each page 1 deletes. Firestore's
// TTL policy deletes them too, but it can be up to a day late, so this keeps
// them from staying long past the hour. A few each time is enough with
// today's number of users.
export const EXPIRED_FEEDS_PER_SWEEP = 20;

// Same page sizes as /with-details.
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 50;

export interface RecommendedQuery {
  limit?: number;
  cursor?: string;
}

interface FilledPage {
  products: Product[];
  next: number;
}

// The user's purchases and blocks, read once per later page.
interface UserLists {
  boughtIds: Set<string>;
  morePurchases: boolean;
  blockedUserIds: Set<string>;
  blockedCharityIds: Set<string>;
}

export class RecommendationService {
  constructor(
    private productService: ProductService,
    private productLikeRepo: Pick<
      ProductLikeRepository,
      'getLikedProductIds' | 'getLikedProductIdsAmong'
    >,
    private orderRepo: Pick<
      OrderRepository,
      'getPurchasedProductIds' | 'hasPurchasedProduct'
    >,
    private blockRepo: Pick<UserBlockRepository, 'getBlockedUserIds'>,
    private charityBlockRepo: Pick<
      CharityBlockRepository,
      'getBlockedCharityIds'
    >,
    // Each feed's sorted product ids, from its page 1. Account deletion
    // deletes a user's saved feeds (UserRepository.deleteAccountData).
    private feedRepo: Pick<
      RecommendedFeedRepository,
      'save' | 'get' | 'deleteExpired'
    >,
    private now: () => Date = () => new Date(),
  ) {}

  async getRecommendedPage(
    userId: string,
    query: RecommendedQuery,
  ): Promise<PaginatedResult<ProductWithDetails>> {
    const limit = normaliseLimit(query.limit);

    // No cursor means page 1 or a refresh: sort again, as a new feed with its
    // own id. Later pages walk through that feed's saved order.
    const cursor: Cursor = query.cursor
      ? decodeCursor(query.cursor)
      : { position: 0, feedId: randomUUID() };
    let feed: string[];
    let page: FilledPage;
    if (query.cursor) {
      // The doc id includes the user id, so another user's feed id finds
      // nothing here.
      const saved = await this.feedRepo.get(userId, cursor.feedId);
      // The saved order is gone, or its page 1 was an hour ago or more.
      // Firestore's TTL policy can delete it up to a day late, so the age is
      // checked here too. Sorting again could repeat or skip items, so the
      // app starts again from page 1.
      if (
        !saved ||
        this.now().getTime() - saved.savedAt.getTime() >= MAX_FEED_AGE_MS
      ) {
        throw new Error('Feed expired');
      }
      feed = saved.ids;
      // fillPage may check more than one batch. The user's purchases and
      // blocks are the same for every batch, so they're read once, when the
      // first batch needs them, and reused after that.
      let userLists: Promise<UserLists> | undefined;
      page = await this.fillPage(feed, cursor.position, limit, (ids) =>
        this.loadStillForSale(
          userId,
          ids,
          (userLists ??= this.readUserLists(userId)),
        ),
      );
    } else {
      const { ranked, mayHaveOlderLikes, morePurchases } =
        await this.buildFeed(userId);
      feed = ranked.map((product) => product.id as string);
      const byId = new Map(ranked.map((product) => [product.id, product]));
      // Recheck only histories that did not fit in the taste profile.
      page = await this.fillPage(feed, 0, limit, async (ids) => {
        const products = ids.map((id) => byId.get(id) as Product);
        const unliked = mayHaveOlderLikes
          ? await this.dropLiked(userId, products)
          : products;
        return morePurchases ? this.dropPurchased(userId, unliked) : unliked;
      });
      const savedAt = this.now();
      const writes = [this.deleteSomeExpiredFeeds(savedAt)];
      // Saved before answering, so the next page can find it. A feed that
      // fits on one page has no next page, so nothing is saved for it.
      if (page.next < feed.length) {
        writes.push(
          this.feedRepo.save(userId, cursor.feedId, {
            ids: feed,
            savedAt,
            expiresAt: new Date(savedAt.getTime() + MAX_FEED_AGE_MS),
          }),
        );
      }
      await Promise.all(writes);
    }

    const items = await this.productService.enrichProductsWithDetails(
      page.products,
    );
    const hasMore = page.next < feed.length;

    return {
      items,
      limit,
      nextCursor: hasMore ? encodeCursor(page.next, cursor.feedId) : null,
      hasMore,
    };
  }

  // Goes through the feed order from `start`, checking a few items at a time,
  // until the page has `limit` items that are still fine to show, or the feed
  // ends. So a page isn't short (or empty) just because some of its items
  // sold or were liked since page 1. `next` is where the next page starts.
  private async fillPage(
    feed: string[],
    start: number,
    limit: number,
    stillFine: (ids: string[]) => Promise<Product[]>,
  ): Promise<FilledPage> {
    const products: Product[] = [];
    let next = start;
    while (products.length < limit && next < feed.length) {
      const ids = feed.slice(next, next + limit - products.length);
      products.push(...(await stillFine(ids)));
      next += ids.length;
    }
    return { products, next };
  }

  // Deletes a few feed orders that are past the hour, so they aren't kept
  // longer than the privacy notice says. This is only tidying up, so if it
  // fails, the error is logged and page 1 still loads.
  private async deleteSomeExpiredFeeds(now: Date): Promise<void> {
    try {
      await this.feedRepo.deleteExpired(now, EXPIRED_FEEDS_PER_SWEEP);
    } catch (error) {
      console.error('Deleting expired feed orders failed', { error });
    }
  }

  // Works out the whole feed order for one user, best match first.
  // mayHaveOlderLikes is true when they have likes it didn't read.
  private async buildFeed(
    userId: string,
  ): Promise<{
    ranked: Product[];
    mayHaveOlderLikes: boolean;
    morePurchases: boolean;
  }> {
    // These 4 reads don't depend on each other, so they run at the same time.
    const [likedIds, purchases, blockedUserIds, candidates] = await Promise.all(
      [
        this.productLikeRepo.getLikedProductIds(userId, MAX_PROFILE_LIKES),
        this.orderRepo.getPurchasedProductIds(userId),
        this.blockRepo.getBlockedUserIds(userId),
        // Already leaves out charities this user blocked.
        this.productService.getNewestAvailableProducts(MAX_CANDIDATES, userId),
      ],
    );

    const boughtIds = purchases.ids;
    // A product they liked and then bought is in both lists, so each product
    // is read once and shared. likedIds come newest first, and pick keeps
    // that order, which buildTasteProfile needs so newer likes count more.
    const loaded = new Map(
      (await this.loadProducts([...new Set([...likedIds, ...boughtIds])])).map(
        (product) => [product.id, product],
      ),
    );
    const pick = (ids: string[]) => ids.flatMap((id) => loaded.get(id) ?? []);
    const profile = buildTasteProfile(pick(likedIds), pick(boughtIds), userId);

    const alreadyLikedOrBought = new Set([...likedIds, ...boughtIds]);
    const allowed = candidates.filter(
      (product) =>
        product.id !== undefined &&
        product.userId !== userId && // their own listing
        !alreadyLikedOrBought.has(product.id) &&
        !blockedUserIds.has(product.userId), // a seller they blocked
    );

    return {
      ranked: rankProducts(allowed, profile, this.now()),
      mayHaveOlderLikes: likedIds.length >= MAX_PROFILE_LIKES,
      morePurchases: purchases.hasMore,
    };
  }

  // Leaves out the products the user has liked. It reads only these
  // products' likes, however many likes the user has.
  private async dropLiked(
    userId: string,
    products: Product[],
  ): Promise<Product[]> {
    const liked = new Set(
      await this.productLikeRepo.getLikedProductIdsAmong(
        userId,
        products.map((product) => product.id as string),
      ),
    );
    return products.filter((product) => !liked.has(product.id as string));
  }

  private async dropPurchased(
    userId: string,
    products: Product[],
  ): Promise<Product[]> {
    const purchased = await Promise.all(
      products.map((product) =>
        this.orderRepo.hasPurchasedProduct(userId, product.id as string),
      ),
    );
    return products.filter((_, index) => !purchased[index]);
  }

  // Loads products by id, keeping their order and skipping deleted ones.
  private async loadProducts(
    ids: string[],
    publicOnly = false,
  ): Promise<Product[]> {
    const products = await Promise.all(
      ids.map((id) => this.productService.getProductById(id, publicOnly)),
    );
    return products.filter((product): product is Product => product !== null);
  }

  // Something on a later page may have sold or been hidden since page 1, or
  // the user may have blocked its seller or charity, liked it or bought it
  // since then.
  private async loadStillForSale(
    userId: string,
    ids: string[],
    userLists: Promise<UserLists>,
  ): Promise<Product[]> {
    const [products, likedIds, lists] = await Promise.all([
      this.loadProducts(ids, true),
      // Only these products' likes, so this one is read for each batch.
      this.productLikeRepo.getLikedProductIdsAmong(userId, ids),
      userLists,
    ]);
    const liked = new Set(likedIds);
    const available = products.filter(
      (product) =>
        product.userId !== userId &&
        this.productService.isAvailableForPurchase(product) &&
        !this.productService.isModerationHidden(product) &&
        !lists.blockedUserIds.has(product.userId) &&
        !this.productService.isFromBlockedCharity(
          product,
          lists.blockedCharityIds,
        ) &&
        !liked.has(product.id as string) &&
        !lists.boughtIds.has(product.id as string),
    );
    return lists.morePurchases
      ? this.dropPurchased(userId, available)
      : available;
  }

  private async readUserLists(userId: string): Promise<UserLists> {
    const [purchases, blockedUserIds, blockedCharityIds] = await Promise.all([
      this.orderRepo.getPurchasedProductIds(userId),
      this.blockRepo.getBlockedUserIds(userId),
      this.charityBlockRepo.getBlockedCharityIds(userId),
    ]);
    return {
      boughtIds: new Set(purchases.ids),
      morePurchases: purchases.hasMore,
      blockedUserIds,
      blockedCharityIds,
    };
  }
}

function normaliseLimit(limit: number | undefined): number {
  const value = Number(limit);
  if (!Number.isFinite(value) || value < 1) {
    return DEFAULT_PAGE_SIZE;
  }
  return Math.min(Math.floor(value), MAX_PAGE_SIZE);
}

// The cursor is a bookmark: { "position": 20, "feedId": "1b9d6bcd-..." }
// written in base64, the same style as the /with-details cursor. The app
// passes it back unread. feedId says which saved order it belongs to.
export interface Cursor {
  position: number;
  feedId: string;
}

// The shape of the ids randomUUID makes. Checking it means a cursor can only
// name a feed id shaped like ours, which is safe to use in a Firestore doc id
// (no "/", which would point somewhere else).
const FEED_ID = /^[0-9a-f-]{36}$/;

export function encodeCursor(position: number, feedId: string): string {
  return Buffer.from(JSON.stringify({ position, feedId }), 'utf8').toString(
    'base64',
  );
}

export function decodeCursor(cursor: string): Cursor {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64').toString('utf8'));
    if (
      Number.isInteger(parsed?.position) &&
      parsed.position >= 0 &&
      typeof parsed.feedId === 'string' &&
      FEED_ID.test(parsed.feedId)
    ) {
      return { position: parsed.position, feedId: parsed.feedId };
    }
  } catch {
    // Not base64 JSON: handled below.
  }
  throw new Error('Invalid cursor');
}
