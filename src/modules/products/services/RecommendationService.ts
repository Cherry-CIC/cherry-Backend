// The recommended feed (issue #57): GET /api/products/recommended.
//
// Page 1 reads the user's newest likes, purchases and blocks, scores the newest
// products against their taste, and remembers the order. Later pages walk
// through that saved order, so it stays the same until the user refreshes.
// If the saved order is gone, a later page answers "Feed expired", and the
// app starts again from page 1.
import { randomUUID } from 'crypto';
import { Product } from '../model/Product';
import { ProductLikeRepository } from '../repositories/ProductLikeRepository';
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

// How many feed orders are kept in memory at once. Each page 1 starts a new
// one, so a user on 2 phones has 2. When it's full, the one used longest ago
// is dropped, and its next page answers "Feed expired".
export const MAX_SAVED_FEEDS = 1000;

// How long a feed order is kept, counted from its page 1. The privacy notice
// says the temporary feed order is kept for up to an hour. After that, its
// next page answers "Feed expired".
export const MAX_FEED_AGE_MS = 60 * 60 * 1000;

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

interface SavedFeed {
  ids: string[];
  savedAt: number; // when its page 1 was made, in milliseconds
}

// The user's purchases and blocks, read once per later page.
interface UserLists {
  boughtIds: Set<string>;
  blockedUserIds: Set<string>;
  blockedCharityIds: Set<string>;
}

export class RecommendationService {
  // "user id:feed id" -> that feed's sorted product ids, from its page 1.
  // Kept in memory only and never saved. A server restart empties it, it
  // holds at most MAX_SAVED_FEEDS feeds, and each is dropped after
  // MAX_FEED_AGE_MS or when the user deletes their account.
  private feeds = new Map<string, SavedFeed>();

  constructor(
    private productService: ProductService,
    private productLikeRepo: Pick<
      ProductLikeRepository,
      'getLikedProductIds' | 'getLikedProductIdsAmong'
    >,
    private orderRepo: Pick<OrderRepository, 'getPurchasedProductIds'>,
    private blockRepo: Pick<UserBlockRepository, 'getBlockedUserIds'>,
    private charityBlockRepo: Pick<
      CharityBlockRepository,
      'getBlockedCharityIds'
    >,
    private now: () => Date = () => new Date(),
  ) {}

  async getRecommendedPage(
    userId: string,
    query: RecommendedQuery,
  ): Promise<PaginatedResult<ProductWithDetails>> {
    const limit = normaliseLimit(query.limit);
    this.dropOldFeeds();

    // No cursor means page 1 or a refresh: sort again, as a new feed with its
    // own id. Later pages walk through that feed's saved order.
    const cursor: Cursor = query.cursor
      ? decodeCursor(query.cursor)
      : { position: 0, feedId: randomUUID() };
    const key = `${userId}:${cursor.feedId}`;
    let saved: SavedFeed | undefined;
    let feed: string[];
    let page: FilledPage;
    if (query.cursor) {
      saved = this.feeds.get(key);
      // The saved order is gone, for example after a server restart or after
      // an hour. Sorting again could repeat or skip items, so the app starts
      // again from page 1.
      if (!saved) {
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
      const { ranked, mayHaveOlderLikes } = await this.buildFeed(userId);
      feed = ranked.map((product) => product.id as string);
      const byId = new Map(ranked.map((product) => [product.id, product]));
      // buildFeed has only just checked these products, so page 1 uses them
      // as they are instead of reading them again. It only knew the newest
      // likes, so it checks for older ones if there may be some.
      page = await this.fillPage(feed, 0, limit, async (ids) => {
        const products = ids.map((id) => byId.get(id) as Product);
        return mayHaveOlderLikes ? this.dropLiked(userId, products) : products;
      });
      saved = { ids: feed, savedAt: this.now().getTime() };
    }
    this.saveFeed(key, saved);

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

  // A Map keeps the order items were added. Taking this feed out and adding
  // it back moves it to the end, so the first one is always the feed used
  // longest ago, and that's the one dropped when there are too many.
  private saveFeed(key: string, feed: SavedFeed): void {
    this.feeds.delete(key);
    this.feeds.set(key, feed);
    if (this.feeds.size > MAX_SAVED_FEEDS) {
      const [oldest] = this.feeds.keys();
      this.feeds.delete(oldest);
    }
  }

  // Drops feed orders made more than MAX_FEED_AGE_MS ago, so none is kept
  // longer than the privacy notice says.
  private dropOldFeeds(): void {
    const tooOld = this.now().getTime() - MAX_FEED_AGE_MS;
    for (const [key, saved] of this.feeds) {
      if (saved.savedAt <= tooOld) {
        this.feeds.delete(key);
      }
    }
  }

  // Drops every saved feed order for this user, when they delete their
  // account. This only clears this server copy's memory. Another copy drops
  // its own within MAX_FEED_AGE_MS.
  forgetUser(userId: string): void {
    for (const key of this.feeds.keys()) {
      if (key.startsWith(`${userId}:`)) {
        this.feeds.delete(key);
      }
    }
  }

  // Works out the whole feed order for one user, best match first.
  // mayHaveOlderLikes is true when they have likes it didn't read.
  private async buildFeed(
    userId: string,
  ): Promise<{ ranked: Product[]; mayHaveOlderLikes: boolean }> {
    // These 4 reads don't depend on each other, so they run at the same time.
    const [likedIds, boughtIds, blockedUserIds, candidates] = await Promise.all(
      [
        this.productLikeRepo.getLikedProductIds(userId, MAX_PROFILE_LIKES),
        this.orderRepo.getPurchasedProductIds(userId),
        this.blockRepo.getBlockedUserIds(userId),
        // Already leaves out charities this user blocked.
        this.productService.getNewestAvailableProducts(MAX_CANDIDATES, userId),
      ],
    );

    // likedIds come newest first, and loadProducts keeps that order, which
    // buildTasteProfile needs so newer likes count more.
    const [liked, bought] = await Promise.all([
      this.loadProducts(likedIds),
      this.loadProducts(boughtIds),
    ]);
    const profile = buildTasteProfile(liked, bought, userId);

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

  // Loads products by id, keeping their order and skipping deleted ones.
  private async loadProducts(ids: string[]): Promise<Product[]> {
    const products = await Promise.all(
      ids.map((id) => this.productService.getProductById(id)),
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
      this.loadProducts(ids),
      // Only these products' likes, so this one is read for each batch.
      this.productLikeRepo.getLikedProductIdsAmong(userId, ids),
      userLists,
    ]);
    const liked = new Set(likedIds);
    return products.filter(
      (product) =>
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
  }

  private async readUserLists(userId: string): Promise<UserLists> {
    const [boughtIds, blockedUserIds, blockedCharityIds] = await Promise.all([
      this.orderRepo.getPurchasedProductIds(userId),
      this.blockRepo.getBlockedUserIds(userId),
      this.charityBlockRepo.getBlockedCharityIds(userId),
    ]);
    return { boughtIds: new Set(boughtIds), blockedUserIds, blockedCharityIds };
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

// The shape of the ids randomUUID makes. Checking it means a feed id can't
// contain the ":" used in the saved orders' "user id:feed id" keys.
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
