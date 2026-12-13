import { randomUUID } from 'crypto';
import { Product } from '../model/Product';
import { ProductService } from '../services/ProductService';
import {
  decodeCursor,
  encodeCursor,
  EXPIRED_FEEDS_PER_SWEEP,
  MAX_CANDIDATES,
  MAX_FEED_AGE_MS,
  MAX_PROFILE_LIKES,
  RecommendationService,
} from '../services/RecommendationService';

const now = new Date('2026-10-21T12:00:00Z');
const hoursAgo = (hours: number) =>
  new Date(now.getTime() - hours * 60 * 60 * 1000);

const makeProduct = (
  id: string,
  overrides: Partial<Product> = {},
): Product => ({
  id,
  name: 'Mens shirt',
  categoryId: 'cat-men',
  charityId: 'charity-1',
  userId: 'seller-a',
  quality: 'GOOD',
  size: 'Medium',
  product_images: [],
  donation: 5,
  price: 5,
  likes: 0,
  number: 1,
  status: 'active',
  createdAt: hoursAgo(1),
  ...overrides,
});

const ids = (items: Product[]) => items.map((item) => item.id);

interface FakeSavedFeed {
  ids: string[];
  savedAt: Date;
  expiresAt: Date;
}

// A small fake shop. `store` plays the part of Firestore's products, and the
// likes, orders and blocks are plain lists. `savedFeeds` plays the part of
// the recommended_feeds collection, keyed by doc id.
const setUp = (
  products: Product[],
  options: {
    liked?: string[];
    bought?: string[];
    blocked?: string[];
    blockedCharities?: string[];
  } = {},
) => {
  const store = new Map(products.map((product) => [product.id!, product]));
  const liked = options.liked ?? [];
  const blockedCharities = options.blockedCharities ?? [];
  const isForSale = (product: Product) =>
    product.status === 'active' && product.number > 0;
  const isFromBlockedCharity = (product: Product, charityIds: Set<string>) =>
    charityIds.has(product.charityId);

  const productService = {
    // Like the real one, it leaves out charities the user blocked.
    getNewestAvailableProducts: jest.fn(async () =>
      [...store.values()]
        .filter(
          (product) =>
            isForSale(product) &&
            !product.hidden &&
            !isFromBlockedCharity(product, new Set(blockedCharities)),
        )
        .sort((a, b) => b.createdAt!.getTime() - a.createdAt!.getTime()),
    ),
    getProductById: jest.fn(async (id: string) => store.get(id) ?? null),
    enrichProductsWithDetails: jest.fn(async (items: Product[]) => items),
    isAvailableForPurchase: isForSale,
    isModerationHidden: (product: Product) => product.hidden === true,
    isFromBlockedCharity,
  };

  const likeRepo = {
    // Newest first, at most `max`, like Firestore's limit().
    getLikedProductIds: jest.fn(async (_userId, max: number) =>
      liked.slice(0, max),
    ),
    getLikedProductIdsAmong: jest.fn(async (_userId, productIds: string[]) =>
      productIds.filter((id) => liked.includes(id)),
    ),
  };
  const orderRepo = {
    getPurchasedProductIds: jest.fn(async () => ({
      ids: (options.bought ?? []).slice(0, 50),
      hasMore: (options.bought ?? []).length > 50,
    })),
    hasPurchasedProduct: jest.fn(
      async (_user: string, id: string) =>
        options.bought?.includes(id) ?? false,
    ),
  };
  const blockRepo = {
    getBlockedUserIds: jest.fn(async () => new Set(options.blocked)),
  };
  const charityBlockRepo = {
    getBlockedCharityIds: jest.fn(async () => new Set(blockedCharities)),
  };
  const savedFeeds = new Map<string, FakeSavedFeed>();
  const feedRepo = {
    save: jest.fn(
      async (userId: string, feedId: string, feed: FakeSavedFeed) => {
        savedFeeds.set(`${userId}_${feedId}`, feed);
      },
    ),
    get: jest.fn(async (userId: string, feedId: string) => {
      const feed = savedFeeds.get(`${userId}_${feedId}`);
      return feed ? { ids: [...feed.ids], savedAt: feed.savedAt } : null;
    }),
    deleteExpired: jest.fn(async (at: Date, max: number) => {
      let deleted = 0;
      for (const [key, feed] of savedFeeds) {
        if (deleted < max && feed.expiresAt <= at) {
          savedFeeds.delete(key);
          deleted++;
        }
      }
      return deleted;
    }),
  };

  // The service's clock. Tests can move it forward with `later`.
  let clock = now;
  const later = (ms: number) => {
    clock = new Date(clock.getTime() + ms);
  };

  // Another copy of the server, like a second Cloud Run instance. It shares
  // the same Firestore (savedFeeds), but not memory.
  const newServerCopy = () =>
    new RecommendationService(
      productService as unknown as ProductService,
      likeRepo,
      orderRepo,
      blockRepo,
      charityBlockRepo,
      feedRepo,
      () => clock,
    );
  const service = newServerCopy();
  return {
    service,
    newServerCopy,
    savedFeeds,
    feedRepo,
    store,
    liked,
    productService,
    likeRepo,
    orderRepo,
    blockRepo,
    charityBlockRepo,
    later,
  };
};

// 25 products (or `count`), p1 the newest.
const shop = (count = 25) =>
  Array.from({ length: count }, (_, index) =>
    makeProduct(`p${index + 1}`, { createdAt: hoursAgo(index + 1) }),
  );

describe('RecommendationService', () => {
  it('never shows their own, liked, bought or blocked items', async () => {
    const { service, productService } = setUp(
      [
        makeProduct('mine', { userId: 'buyer' }),
        makeProduct('liked'),
        makeProduct('bought'),
        makeProduct('blocked', { userId: 'blocked-seller' }),
        makeProduct('blocked-charity', { charityId: 'charity-x' }),
        makeProduct('ok-1'),
        makeProduct('ok-2'),
      ],
      {
        liked: ['liked'],
        bought: ['bought'],
        blocked: ['blocked-seller'],
        blockedCharities: ['charity-x'],
      },
    );

    const page = await service.getRecommendedPage('buyer', { limit: 50 });

    expect(ids(page.items).sort()).toEqual(['ok-1', 'ok-2']);
    // Says who is looking, so their blocked charities are left out.
    expect(productService.getNewestAvailableProducts).toHaveBeenCalledWith(
      MAX_CANDIDATES,
      'buyer',
    );
  });

  it('limits the taste profile but skips purchases beyond it on both pages', async () => {
    const bought = Array.from({ length: 50 }, (_, i) => 'old-' + i);
    bought.push('p1', 'p4');
    const { service, productService, orderRepo } = setUp(shop(10), { bought });

    const first = await service.getRecommendedPage('buyer', { limit: 2 });
    expect(productService.getProductById).toHaveBeenCalledTimes(50);
    expect(ids(first.items)).toEqual(['p2', 'p3']);
    const next = await service.getRecommendedPage('buyer', {
      limit: 2,
      cursor: first.nextCursor!,
    });
    expect(ids(next.items)).toEqual(['p5', 'p6']);
    expect(orderRepo.hasPurchasedProduct).toHaveBeenCalledTimes(6);
  });

  it('reads only the newest 100 likes, but hides every like', async () => {
    // 120 likes, newest first, plus 2 items they haven't liked.
    const likedIds = Array.from(
      { length: MAX_PROFILE_LIKES + 20 },
      (_, index) => `liked-${index + 1}`,
    );
    const { service, productService, likeRepo } = setUp(
      [
        ...likedIds.map((id) => makeProduct(id)),
        makeProduct('ok-1'),
        makeProduct('ok-2'),
      ],
      { liked: likedIds },
    );

    // Scroll to the end, 10 at a time.
    const shown: (string | undefined)[] = [];
    let page = await service.getRecommendedPage('buyer', { limit: 10 });
    shown.push(...ids(page.items));
    // Page 1 built the taste from the newest 100 likes only.
    const loaded = productService.getProductById.mock.calls.map(([id]) => id);
    expect(loaded).toContain('liked-100');
    expect(loaded).not.toContain('liked-101');
    while (page.nextCursor) {
      page = await service.getRecommendedPage('buyer', {
        limit: 10,
        cursor: page.nextCursor,
      });
      shown.push(...ids(page.items));
    }

    // The 20 older likes weren't read, but they're still never shown.
    expect(shown.sort()).toEqual(['ok-1', 'ok-2']);
    expect(likeRepo.getLikedProductIds).toHaveBeenCalledWith(
      'buyer',
      MAX_PROFILE_LIKES,
    );
  });

  it('pages through the saved order with no duplicates', async () => {
    const { service, productService } = setUp(shop());

    const pageOne = await service.getRecommendedPage('newbie', { limit: 20 });
    expect(pageOne.items).toHaveLength(20);
    expect(pageOne.hasMore).toBe(true);
    expect(decodeCursor(pageOne.nextCursor!)).toEqual({
      position: 20,
      feedId: expect.any(String),
    });

    const pageTwo = await service.getRecommendedPage('newbie', {
      limit: 20,
      cursor: pageOne.nextCursor!,
    });
    expect(ids(pageTwo.items)).toEqual(['p21', 'p22', 'p23', 'p24', 'p25']);
    expect(pageTwo.hasMore).toBe(false);
    expect(pageTwo.nextCursor).toBeNull();

    const all = [...ids(pageOne.items), ...ids(pageTwo.items)];
    expect(new Set(all).size).toBe(25);
    // Page 2 reused the saved order instead of sorting again.
    expect(productService.getNewestAvailableProducts).toHaveBeenCalledTimes(1);
  });

  it("doesn't check page 1's items a second time", async () => {
    const { service, productService, likeRepo, orderRepo, blockRepo } =
      setUp(shop());

    const pageOne = await service.getRecommendedPage('newbie', { limit: 20 });

    expect(pageOne.items).toHaveLength(20);
    // buildFeed read each of these once. Nothing reads them again.
    expect(productService.getProductById).not.toHaveBeenCalled();
    expect(orderRepo.hasPurchasedProduct).not.toHaveBeenCalled();
    expect(likeRepo.getLikedProductIdsAmong).not.toHaveBeenCalled();
    expect(orderRepo.getPurchasedProductIds).toHaveBeenCalledTimes(1);
    expect(blockRepo.getBlockedUserIds).toHaveBeenCalledTimes(1);
  });

  it('reads a product they liked and also bought only once on page 1', async () => {
    // They liked p3, then bought it (it was 1 of a few, so still listed).
    const { service, productService } = setUp(shop(), {
      liked: ['p3'],
      bought: ['p3'],
    });

    await service.getRecommendedPage('newbie', { limit: 20 });

    // Read once to build their taste, not once as a like and again as a
    // purchase.
    expect(productService.getProductById).toHaveBeenCalledTimes(1);
    expect(productService.getProductById).toHaveBeenCalledWith('p3', false);
  });

  it('drops an item that sold, or whose seller or charity was blocked, after page 1', async () => {
    const blocked: string[] = [];
    const blockedCharities: string[] = [];
    const { service, store } = setUp(shop(), { blocked, blockedCharities });
    store.set('p24', { ...store.get('p24')!, userId: 'rude-seller' });
    store.set('p25', { ...store.get('p25')!, charityId: 'charity-x' });
    const pageOne = await service.getRecommendedPage('newbie', { limit: 20 });

    store.set('p22', { ...store.get('p22')!, status: 'sold', number: 0 });
    blocked.push('rude-seller');
    blockedCharities.push('charity-x');

    const pageTwo = await service.getRecommendedPage('newbie', {
      limit: 20,
      cursor: pageOne.nextCursor!,
    });
    expect(ids(pageTwo.items)).toEqual(['p21', 'p23']);
  });

  it('drops an item they liked or bought after page 1', async () => {
    const bought: string[] = [];
    const { service, liked } = setUp(shop(), { bought });
    const pageOne = await service.getRecommendedPage('newbie', { limit: 20 });

    // Liked in search, and 1 of a few bought, so it's still for sale.
    liked.push('p22');
    bought.push('p24');

    const pageTwo = await service.getRecommendedPage('newbie', {
      limit: 20,
      cursor: pageOne.nextCursor!,
    });
    expect(ids(pageTwo.items)).toEqual(['p21', 'p23', 'p25']);
  });

  it("fills a later page when some of its items can't be shown", async () => {
    const { service, liked } = setUp(shop(30));
    const pageOne = await service.getRecommendedPage('newbie', { limit: 10 });
    expect(ids(pageOne.items)).toEqual(
      Array.from({ length: 10 }, (_, index) => `p${index + 1}`),
    );

    // They like all of the next 10 in search.
    for (let index = 11; index <= 20; index++) liked.push(`p${index}`);

    const pageTwo = await service.getRecommendedPage('newbie', {
      limit: 10,
      cursor: pageOne.nextCursor!,
    });
    // Not an empty page: it carries on to the 10 after them.
    expect(ids(pageTwo.items)).toEqual(
      Array.from({ length: 10 }, (_, index) => `p${index + 21}`),
    );
    expect(pageTwo.hasMore).toBe(false);
    expect(pageTwo.nextCursor).toBeNull();
  });

  it('reads purchases and blocks once per page, however many batches it checks', async () => {
    const { service, liked, likeRepo, orderRepo, blockRepo, charityBlockRepo } =
      setUp(shop(30));
    const pageOne = await service.getRecommendedPage('newbie', { limit: 10 });
    for (let index = 11; index <= 20; index++) liked.push(`p${index}`);
    jest.clearAllMocks();

    await service.getRecommendedPage('newbie', {
      limit: 10,
      cursor: pageOne.nextCursor!,
    });
    // 2 batches: p11 to p20 (all liked), then p21 to p30.
    expect(likeRepo.getLikedProductIdsAmong).toHaveBeenCalledTimes(2);
    expect(orderRepo.getPurchasedProductIds).toHaveBeenCalledTimes(1);
    expect(blockRepo.getBlockedUserIds).toHaveBeenCalledTimes(1);
    expect(charityBlockRepo.getBlockedCharityIds).toHaveBeenCalledTimes(1);
  });

  it('shows each item once across a whole scroll, whatever changes mid-scroll', async () => {
    const bought: string[] = [];
    const blocked: string[] = [];
    const blockedCharities: string[] = [];
    const { service, store, liked } = setUp(shop(60), {
      bought,
      blocked,
      blockedCharities,
    });
    store.set('p25', { ...store.get('p25')!, userId: 'rude-seller' });
    store.set('p33', { ...store.get('p33')!, charityId: 'charity-x' });
    const pages = [await service.getRecommendedPage('newbie', { limit: 10 })];

    // After page 1, every kind of change that hides an item.
    liked.push('p12');
    bought.push('p15'); // 1 of a few, so still for sale
    store.set('p18', { ...store.get('p18')!, status: 'sold', number: 0 });
    blocked.push('rude-seller'); // p25
    blockedCharities.push('charity-x'); // p33
    store.set('p41', { ...store.get('p41')!, hidden: true });
    store.delete('p47');

    while (pages[pages.length - 1].nextCursor) {
      if (pages.length === 3) liked.push('p55'); // and one more, later on
      pages.push(
        await service.getRecommendedPage('newbie', {
          limit: 10,
          cursor: pages[pages.length - 1].nextCursor!,
        }),
      );
    }

    const shown = pages.flatMap((page) => ids(page.items));
    const hidden = ['p12', 'p15', 'p18', 'p25', 'p33', 'p41', 'p47', 'p55'];
    // Every other item, each once, in the saved order: no repeats, none skipped.
    expect(shown).toEqual(
      Array.from({ length: 60 }, (_, index) => `p${index + 1}`).filter(
        (id) => !hidden.includes(id),
      ),
    );
    // Every page is full except the last.
    expect(pages.map((page) => page.items.length)).toEqual([
      10, 10, 10, 10, 10, 2,
    ]);
  });

  it('reads each product once on a later page, even when it checks more than one batch', async () => {
    const { service, store, liked, productService, likeRepo, feedRepo } = setUp(
      shop(40),
    );
    const pageOne = await service.getRecommendedPage('newbie', { limit: 10 });
    // p11 to p20 can't be shown any more, so page 2 checks 2 batches.
    for (let index = 11; index <= 17; index++) liked.push(`p${index}`);
    store.set('p18', { ...store.get('p18')!, status: 'sold', number: 0 });
    store.set('p19', { ...store.get('p19')!, hidden: true });
    store.delete('p20');
    jest.clearAllMocks();

    const pageTwo = await service.getRecommendedPage('newbie', {
      limit: 10,
      cursor: pageOne.nextCursor!,
    });

    expect(ids(pageTwo.items)).toEqual(
      Array.from({ length: 10 }, (_, index) => `p${index + 21}`),
    );
    const checked = Array.from({ length: 20 }, (_, index) => `p${index + 11}`);
    // Page 2 must recheck publication, even for a previously visible item.
    expect(productService.getProductById).toHaveBeenCalledWith('p11', true);
    // Each of the 20 checked products is read once, and its likes once.
    expect(productService.getProductById.mock.calls.map(([id]) => id)).toEqual(
      checked,
    );
    expect(
      likeRepo.getLikedProductIdsAmong.mock.calls.flatMap(([, ids]) => ids),
    ).toEqual(checked);
    // The saved order is read once, and nothing from page 1 runs again.
    expect(feedRepo.get).toHaveBeenCalledTimes(1);
    expect(feedRepo.save).not.toHaveBeenCalled();
    expect(feedRepo.deleteExpired).not.toHaveBeenCalled();
    expect(productService.getNewestAvailableProducts).not.toHaveBeenCalled();
    expect(likeRepo.getLikedProductIds).not.toHaveBeenCalled();
  });

  it('gives the same page again if the app asks twice with the same bookmark', async () => {
    const { service } = setUp(shop(30));
    const pageOne = await service.getRecommendedPage('newbie', { limit: 10 });
    const query = { limit: 10, cursor: pageOne.nextCursor! };

    // For example, the app retries after a dropped connection.
    const first = await service.getRecommendedPage('newbie', query);
    const again = await service.getRecommendedPage('newbie', query);

    expect(ids(again.items)).toEqual(ids(first.items));
    expect(again.nextCursor).toBe(first.nextCursor);
  });

  it('ends the feed when nothing left can be shown', async () => {
    const { service, liked } = setUp(shop(30));
    const pageOne = await service.getRecommendedPage('newbie', { limit: 10 });

    // They like everything after page 1.
    for (let index = 11; index <= 30; index++) liked.push(`p${index}`);

    const pageTwo = await service.getRecommendedPage('newbie', {
      limit: 10,
      cursor: pageOne.nextCursor!,
    });
    // An empty page that says it's the end, so the app stops asking.
    expect(pageTwo.items).toEqual([]);
    expect(pageTwo.hasMore).toBe(false);
    expect(pageTwo.nextCursor).toBeNull();
  });

  it('fills page 1 when it drops older likes', async () => {
    // 100 newer likes (on items since deleted), then older likes on the 2
    // newest items for sale.
    const newerLikes = Array.from(
      { length: MAX_PROFILE_LIKES },
      (_, index) => `gone-${index + 1}`,
    );
    const { service } = setUp(shop(), { liked: [...newerLikes, 'p1', 'p2'] });

    const pageOne = await service.getRecommendedPage('buyer', { limit: 10 });

    expect(pageOne.items).toHaveLength(10);
    expect(ids(pageOne.items)).not.toContain('p1');
    expect(ids(pageOne.items)).not.toContain('p2');
    // The next page starts after the last item checked, not after item 10.
    expect(decodeCursor(pageOne.nextCursor!).position).toBe(12);
  });

  it('says the feed expired when its saved order is gone', async () => {
    // For example after Firestore deleted it: page 2 arrives with no page 1.
    const { service, productService } = setUp(shop());

    await expect(
      service.getRecommendedPage('newbie', {
        limit: 20,
        cursor: encodeCursor(20, randomUUID()),
      }),
    ).rejects.toThrow('Feed expired');
    // It didn't sort again, which could repeat or skip items.
    expect(productService.getNewestAvailableProducts).not.toHaveBeenCalled();
  });

  it('keeps a separate order for each phone', async () => {
    const { service, store } = setUp(shop());
    const phone = await service.getRecommendedPage('newbie', { limit: 20 });

    // A new listing arrives, then the same user opens Home on a tablet. The
    // tablet's order starts with the new item, so it's 1 behind the phone's.
    store.set('new', makeProduct('new', { createdAt: now }));
    await service.getRecommendedPage('newbie', { limit: 20 });

    const phoneNext = await service.getRecommendedPage('newbie', {
      limit: 20,
      cursor: phone.nextCursor!,
    });
    expect(ids(phoneNext.items)).toEqual(['p21', 'p22', 'p23', 'p24', 'p25']);
  });

  it('says the feed expired an hour after its page 1, even if Firestore still has it', async () => {
    const minute = 60 * 1000;
    const { service, savedFeeds, later } = setUp(shop(30));
    const pageOne = await service.getRecommendedPage('newbie', { limit: 10 });

    // 59 minutes later, page 2 still works.
    later(MAX_FEED_AGE_MS - minute);
    const pageTwo = await service.getRecommendedPage('newbie', {
      limit: 10,
      cursor: pageOne.nextCursor!,
    });
    expect(pageTwo.items).toHaveLength(10);

    // Past the hour (counted from page 1, not page 2), it's expired. The
    // saved order is still there, because Firestore's TTL policy can be
    // late, so it's the age check that says no.
    later(2 * minute);
    const { feedId } = decodeCursor(pageTwo.nextCursor!);
    expect(savedFeeds.has(`newbie_${feedId}`)).toBe(true);
    await expect(
      service.getRecommendedPage('newbie', {
        limit: 10,
        cursor: pageTwo.nextCursor!,
      }),
    ).rejects.toThrow('Feed expired');
  });

  it('a feed order is expired at exactly an hour after its page 1', async () => {
    const { service, later } = setUp(shop(30));
    const pageOne = await service.getRecommendedPage('newbie', { limit: 10 });

    // 1 millisecond before the hour, it still works.
    later(MAX_FEED_AGE_MS - 1);
    const pageTwo = await service.getRecommendedPage('newbie', {
      limit: 10,
      cursor: pageOne.nextCursor!,
    });
    expect(pageTwo.items).toHaveLength(10);

    // At exactly the hour, it's expired.
    later(1);
    await expect(
      service.getRecommendedPage('newbie', {
        limit: 10,
        cursor: pageTwo.nextCursor!,
      }),
    ).rejects.toThrow('Feed expired');
  });

  it("doesn't let a user page through someone else's feed", async () => {
    const { service } = setUp(shop());
    const theirs = await service.getRecommendedPage('newbie', { limit: 20 });

    await expect(
      service.getRecommendedPage('someone-else', {
        limit: 20,
        cursor: theirs.nextCursor!,
      }),
    ).rejects.toThrow('Feed expired');
  });

  it("saves page 1's order with the time it was made and when it expires", async () => {
    const { service, feedRepo } = setUp(shop());

    const pageOne = await service.getRecommendedPage('newbie', { limit: 20 });

    const { feedId } = decodeCursor(pageOne.nextCursor!);
    expect(feedRepo.save).toHaveBeenCalledTimes(1);
    expect(feedRepo.save).toHaveBeenCalledWith('newbie', feedId, {
      // The whole order, not just page 1's items.
      ids: Array.from({ length: 25 }, (_, index) => `p${index + 1}`),
      savedAt: now,
      expiresAt: new Date(now.getTime() + MAX_FEED_AGE_MS),
    });
  });

  it("doesn't save a feed that fits on one page", async () => {
    const { service, feedRepo } = setUp(shop(5));

    const pageOne = await service.getRecommendedPage('newbie', { limit: 20 });

    // No next page, so nobody could read it back.
    expect(pageOne.nextCursor).toBeNull();
    expect(feedRepo.save).not.toHaveBeenCalled();
    // The tidying up still runs.
    expect(feedRepo.deleteExpired).toHaveBeenCalledTimes(1);
  });

  it("page 1 fails if its order can't be saved", async () => {
    const { service, feedRepo } = setUp(shop());
    feedRepo.save.mockRejectedValueOnce(new Error('Firestore down'));

    // Without the saved order, page 2 would fail, so page 1 waits for the
    // save and fails too, instead of handing out a bookmark that can't work.
    await expect(
      service.getRecommendedPage('newbie', { limit: 20 }),
    ).rejects.toThrow('Firestore down');
  });

  it('reads the saved order on a later page, without saving it again', async () => {
    const { service, feedRepo } = setUp(shop());
    const pageOne = await service.getRecommendedPage('newbie', { limit: 20 });
    feedRepo.save.mockClear();

    await service.getRecommendedPage('newbie', {
      limit: 20,
      cursor: pageOne.nextCursor!,
    });

    const { feedId } = decodeCursor(pageOne.nextCursor!);
    expect(feedRepo.get).toHaveBeenCalledWith('newbie', feedId);
    expect(feedRepo.save).not.toHaveBeenCalled();
  });

  it('page 2 works on another copy of the server, or after a restart', async () => {
    const { service, newServerCopy } = setUp(shop());
    const pageOne = await service.getRecommendedPage('newbie', { limit: 20 });

    const pageTwo = await newServerCopy().getRecommendedPage('newbie', {
      limit: 20,
      cursor: pageOne.nextCursor!,
    });

    expect(ids(pageTwo.items)).toEqual(['p21', 'p22', 'p23', 'p24', 'p25']);
  });

  it('page 1 deletes a few expired feed orders, from any user', async () => {
    const { service, savedFeeds, feedRepo } = setUp(shop());
    savedFeeds.set('someone-else_old', {
      ids: ['p1'],
      savedAt: hoursAgo(2),
      expiresAt: hoursAgo(1),
    });
    savedFeeds.set('someone-else_recent', {
      ids: ['p1'],
      savedAt: hoursAgo(0.5),
      expiresAt: hoursAgo(-0.5),
    });

    await service.getRecommendedPage('newbie', { limit: 20 });

    expect(feedRepo.deleteExpired).toHaveBeenCalledWith(
      now,
      EXPIRED_FEEDS_PER_SWEEP,
    );
    expect(savedFeeds.has('someone-else_old')).toBe(false);
    // Less than an hour old, so it stays.
    expect(savedFeeds.has('someone-else_recent')).toBe(true);
  });

  it('page 1 still loads when deleting expired feed orders fails', async () => {
    const { service, feedRepo } = setUp(shop());
    feedRepo.deleteExpired.mockRejectedValueOnce(new Error('Firestore down'));
    const logSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    const pageOne = await service.getRecommendedPage('newbie', { limit: 20 });

    expect(pageOne.items).toHaveLength(20);
    expect(logSpy).toHaveBeenCalledWith(
      'Deleting expired feed orders failed',
      expect.objectContaining({ error: expect.any(Error) }),
    );
    logSpy.mockRestore();
    // Its order was still saved, so page 2 works.
    const pageTwo = await service.getRecommendedPage('newbie', {
      limit: 20,
      cursor: pageOne.nextCursor!,
    });
    expect(pageTwo.items).toHaveLength(5);
  });

  it('rejects a broken cursor', async () => {
    const { service } = setUp(shop());
    const base64 = (text: string) => Buffer.from(text).toString('base64');
    const broken = [
      'not a cursor',
      encodeCursor(-1, randomUUID()),
      base64('{"position":"x"}'),
      base64('{"position":20}'), // no feed id
      encodeCursor(20, 'someone:else'), // not a feed id we made
    ];

    for (const cursor of broken) {
      await expect(
        service.getRecommendedPage('newbie', { cursor }),
      ).rejects.toThrow('Invalid cursor');
    }
  });

  // Adding details (category, charity, postage) costs Firestore reads, so it
  // should run once per request, for the items on the page only. Not for
  // the whole feed of up to 200, and not once per batch fillPage checks.
  describe('adds details once per request, only for the items on the page', () => {
    it('on page 1', async () => {
      const { service, productService } = setUp(shop(30));

      const pageOne = await service.getRecommendedPage('newbie', {
        limit: 10,
      });

      const { enrichProductsWithDetails } = productService;
      expect(enrichProductsWithDetails).toHaveBeenCalledTimes(1);
      expect(ids(enrichProductsWithDetails.mock.calls[0][0])).toEqual(
        Array.from({ length: 10 }, (_, index) => `p${index + 1}`),
      );
      // The page answers with what it gave back.
      expect(pageOne.items).toBe(
        await enrichProductsWithDetails.mock.results[0].value,
      );
    });

    it('on a later page that checks 2 batches', async () => {
      const { service, liked, productService } = setUp(shop(30));
      const pageOne = await service.getRecommendedPage('newbie', {
        limit: 10,
      });
      // p11 to p17 were liked since, so page 2 checks p11 to p20, then 7 more.
      for (let index = 11; index <= 17; index++) liked.push(`p${index}`);
      productService.enrichProductsWithDetails.mockClear();

      const pageTwo = await service.getRecommendedPage('newbie', {
        limit: 10,
        cursor: pageOne.nextCursor!,
      });

      const { enrichProductsWithDetails } = productService;
      expect(enrichProductsWithDetails).toHaveBeenCalledTimes(1);
      expect(ids(enrichProductsWithDetails.mock.calls[0][0])).toEqual(
        Array.from({ length: 10 }, (_, index) => `p${index + 18}`),
      );
      expect(pageTwo.items).toBe(
        await enrichProductsWithDetails.mock.results[0].value,
      );
    });

    it('on a later page that ends up empty', async () => {
      const { service, liked, productService } = setUp(shop(30));
      const pageOne = await service.getRecommendedPage('newbie', {
        limit: 10,
      });
      // They like everything after page 1.
      for (let index = 11; index <= 30; index++) liked.push(`p${index}`);
      productService.enrichProductsWithDetails.mockClear();

      const pageTwo = await service.getRecommendedPage('newbie', {
        limit: 10,
        cursor: pageOne.nextCursor!,
      });

      // Nothing to show, so no details are read. Calling it once with an
      // empty list is fine too (it reads nothing then).
      const { enrichProductsWithDetails } = productService;
      expect(pageTwo.items).toEqual([]);
      expect(enrichProductsWithDetails.mock.calls.length).toBeLessThanOrEqual(
        1,
      );
      expect(
        enrichProductsWithDetails.mock.calls.flatMap(([items]) => items),
      ).toEqual([]);
    });
  });

  it('page 1 for someone with over 100 likes reads only what the page needs', async () => {
    // Same shop as "fills page 1 when it drops older likes": 100 newer likes
    // on deleted items, then older likes on p1 and p2.
    const newerLikes = Array.from(
      { length: MAX_PROFILE_LIKES },
      (_, index) => `gone-${index + 1}`,
    );
    const {
      service,
      productService,
      likeRepo,
      orderRepo,
      blockRepo,
      charityBlockRepo,
    } = setUp(shop(), { liked: [...newerLikes, 'p1', 'p2'] });

    const pageOne = await service.getRecommendedPage('buyer', { limit: 10 });

    expect(ids(pageOne.items)).toEqual(
      Array.from({ length: 10 }, (_, index) => `p${index + 3}`),
    );
    // Only the newest 100 likes are read, and only those products by id.
    expect(likeRepo.getLikedProductIds).toHaveBeenCalledTimes(1);
    expect(likeRepo.getLikedProductIds).toHaveBeenCalledWith(
      'buyer',
      MAX_PROFILE_LIKES,
    );
    expect(productService.getProductById.mock.calls.map(([id]) => id)).toEqual(
      newerLikes,
    );
    // The older likes are checked for the page's items only: p1 to p10,
    // then p11 and p12 to refill the 2 it dropped. Not the whole feed, and
    // nothing twice.
    expect(
      likeRepo.getLikedProductIdsAmong.mock.calls.flatMap(([, ids]) => ids),
    ).toEqual(Array.from({ length: 12 }, (_, index) => `p${index + 1}`));
    expect(likeRepo.getLikedProductIdsAmong).toHaveBeenCalledTimes(2);
    expect(orderRepo.getPurchasedProductIds).toHaveBeenCalledTimes(1);
    expect(blockRepo.getBlockedUserIds).toHaveBeenCalledTimes(1);
    // Blocked charities were already left out by the scan, so the feed
    // doesn't read them again on page 1.
    expect(charityBlockRepo.getBlockedCharityIds).not.toHaveBeenCalled();
    expect(productService.enrichProductsWithDetails).toHaveBeenCalledTimes(1);
    expect(
      ids(productService.enrichProductsWithDetails.mock.calls[0][0]),
    ).toEqual(ids(pageOne.items));
  });
});
