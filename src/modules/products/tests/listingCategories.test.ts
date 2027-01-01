import { ProductRepository } from '../repositories/ProductRepository';
import { ProductService } from '../services/ProductService';
import { validateListingCategory } from '../validators/listingCategories';
import { parseListingEdit, productListQuerySchema, productSchema } from '../validators/productValidator';
import { publicListing } from '../../../shared/utils/publicListing';

jest.mock('../../../shared/config/firebaseConfig', () => ({ firestore: {} }));

const legacy = {
  name: 'Blue shirt',
  description: 'Cotton shirt',
  categoryId: 'dept',
  charityId: 'charity',
  quality: 'GOOD',
  size: 'Small',
  price: 10,
  donation: 10,
  number: 1,
  postageSize: 'small',
  product_images: ['https://storage.googleapis.com/bucket/products/seller/tags.jpg'],
};
const socks = { subcategoryId: 'socks/everyday', size: 'UK adult 4 to 7', quality: 'NEW' };
const item = { ...legacy, userId: 'seller', ...socks };

it.each(['Women', 'Men', 'Children', 'Unisex', 'Designer', 'Books', 'Vinyl & Disk', 'Board Games'])(
  'keeps %s parent-only input compatible',
  (name) => {
    expect(productSchema.validate(legacy).error).toBeUndefined();
    expect(() =>
      validateListingCategory(name, { ...legacy, userId: 'seller', quality: 'Premium' }),
    ).not.toThrow();
  },
);

it.each([
  'XS',
  'Small',
  'Medium',
  'Large',
  'XL',
  'XXL',
  'One Size',
  'UK 4',
  'UK 8 to 10',
  'XXS',
  '9XL',
  'W30 L32',
  '15½ inches',
  'UK 34DD',
  'UK M½',
  '0–3 months',
  'UK infant 13½',
  'EU 42',
  'S / M',
  'No size label',
])('keeps the exact size %s on edit', (size) => {
  expect(parseListingEdit({ size })).toEqual({ size });
});

it.each([
  { subcategoryId: null },
  { subcategoryId: '' },
  { subcategoryId: 'fiction' },
  { subcategoryId: 'fiction/unknown' },
  { categoryConfirmation: 'complete' },
  { size: ' ' },
  { size: 'UK 4\nXXS' },
  { size: 'x'.repeat(65) },
  { size: '<b>S</b>' },
])('rejects invalid edits %j', (input) => {
  expect(() => parseListingEdit(input)).toThrow();
});

it('requires the parent filter and rejects partial or unrecognised paths', () => {
  const query = (subcategoryId: string, categoryId?: string) =>
    productListQuerySchema.validate({ categoryId, subcategoryId }, { stripUnknown: true }).error;
  expect(query('fiction')).toBeDefined();
  expect(query('fic', 'books')).toBeDefined();
  expect(query('fiction/science-fiction', 'books')).toBeUndefined();
  expect(query('fiction', 'books')).toBeUndefined();
});

it('distinguishes an unknown subcategory from an invalid price range', () => {
  const error = (subcategoryId: string, minPrice: number, maxPrice: number) =>
    productListQuerySchema.validate({ categoryId: 'books', subcategoryId, minPrice, maxPrice })
      .error?.details[0].message;
  expect(error('fiction/unknown', 1, 2)).toBe('"subcategoryId" must be a recognised branch or item type');
  expect(error('fiction', 2, 1)).toBe('"minPrice" cannot be greater than "maxPrice"');
  expect(error('fiction', 1, 2)).toBeUndefined();
});

it.each([
  ['Women', 'sportswear/sports-bras', 'new-only'],
  ['Men', 'underwear/boxers', 'new-only'],
  ['Unisex', 'socks/thermal', 'new-only'],
  ['Children', 'swimwear/rash-vests', 'new-only'],
  ['Board Games', 'toys/dolls', 'non-electronic'],
  ['Toys & games', 'tabletop/puzzles', 'complete'],
  ['Vinyl & Disk', 'music/cds', 'working-audio'],
  ['Music', 'bundles/cds-and-vinyl', 'working-audio'],
  ['Film & games', 'film-and-tv/dvds', 'working-video'],
  ['Film & games', 'video-games/pc', 'working-video'],
  ['Bric-a-brac', 'stationery/bookmarks', 'bric-a-brac'],
])('checks the specific confirmation for %s %s', (name, subcategoryId, confirmation) => {
  const listing = { ...item, subcategoryId, size: 'One Size' };
  expect(() => validateListingCategory(name, listing)).toThrow();
  expect(() => validateListingCategory(name, listing, 'wrong')).toThrow();
  expect(() => validateListingCategory(name, listing, confirmation)).not.toThrow();
});

it.each([
  { quality: 'GOOD' },
  { quality: 'TEXTILES' },
  { size: 'No size label' },
  { product_images: [] },
  { userId: 'someone-else' },
])('rejects ineligible hygiene listings %j even when confirmed', (change) => {
  expect(() => validateListingCategory('Women', { ...item, ...change }, 'new-only')).toThrow();
});

it('checks eligibility against the stored parent and keeps permitted exceptions', () => {
  const check = (name: string, subcategoryId?: string, confirmation?: string) => () =>
    validateListingCategory(name, { ...item, subcategoryId, quality: 'GOOD' }, confirmation);
  expect(check('Books', 'dresses/midi')).toThrow();
  expect(check('Electronics')).toThrow();
  expect(check('Bric-a-brac')).toThrow();
  expect(check('Bric-a-brac', 'home-decor/other', 'bric-a-brac')).toThrow();
  expect(check('Toys & games', 'toys/radio-controlled', 'non-electronic')).toThrow();
  expect(check('Children', 'baby/bodysuits')).not.toThrow();
  expect(check('Women', 'swimwear/cover-ups')).not.toThrow();
});

it('sells a bundle once and keeps textiles separate', () => {
  const bundle = { ...item, subcategoryId: 'bundles/clothing', size: 'One Size' };
  expect(() => validateListingCategory('Women', bundle)).not.toThrow();
  for (const change of [{ number: 2 }, { description: ' ' }, { quality: 'TEXTILES' }]) {
    expect(() => validateListingCategory('Women', { ...bundle, ...change })).toThrow();
  }
  expect(() =>
    validateListingCategory('Women', {
      ...bundle,
      subcategoryId: 'bundles/textiles',
      quality: 'TEXTILES',
    }),
  ).not.toThrow();
});

it('validates on create without writing or exposing the confirmation', async () => {
  const create = jest.fn(async (value) => value);
  const reference = { getById: jest.fn().mockResolvedValue({ name: 'Women' }) } as any;
  const service = new ProductService({ create } as any, {} as any, reference, reference, reference);
  await expect(service.createProduct(item)).rejects.toThrow();
  expect(create).not.toHaveBeenCalled();
  const result = await service.createProduct({
    ...item,
    description: undefined,
    categoryConfirmation: 'new-only',
  });
  expect(result.description).toBe('');
  expect(create.mock.calls[0][0]).not.toHaveProperty('categoryConfirmation');
  expect(publicListing(result)).toMatchObject({ ...socks, postageSize: 'small' });
  expect(publicListing({ ...result, subcategoryId: 'unexpected' })).not.toHaveProperty('subcategoryId');
});

// Exercise the transaction against its current document, including partial updates.
function repository(stored: object, category: string | null = 'Women', retryWith?: object) {
  const tx = {
    get: jest.fn(async (collection) => {
      if (collection === 'orders') return { docs: [] };
      if (collection === 'categories') {
        return { exists: category !== null, data: () => ({ name: category }) };
      }
      return { exists: true, data: () => stored };
    }),
    update: jest.fn(),
  };
  const repo = new ProductRepository({
    collection: (name: string) => ({ doc: () => name, where: () => name }),
    runTransaction: async (run: (transaction: unknown) => unknown) => {
      if (retryWith) {
        await run(tx); // Discard the first attempt, then read the concurrent edit.
        stored = retryWith;
      }
      return run(tx);
    },
  } as unknown as FirebaseFirestore.Firestore);
  return { repo, tx };
}

it('preserves legacy size and requires confirmation on voluntary reclassification', async () => {
  const { repo, tx } = repository({ ...legacy, description: undefined, userId: 'seller', status: 'active' });
  const edit = await repo.update('id', { name: 'New title' }, 'seller');
  expect(edit.size).toBe('Small');
  expect(edit).not.toHaveProperty('subcategoryId');
  expect(tx.get).not.toHaveBeenCalledWith('categories');
  await expect(repo.update('id', socks, 'seller')).rejects.toThrow();
  const moved = await repo.update('id', { ...socks, categoryConfirmation: 'new-only' }, 'seller');
  expect(moved).toMatchObject({ ...socks, description: '' });
  expect(tx.update.mock.calls[1][1]).not.toHaveProperty('categoryConfirmation');
});

it.each([undefined, 'Seller supplied', ''])('retries reclassification with requested description %j', async (description) => {
  const original = { ...legacy, userId: 'seller', status: 'active', description: undefined };
  const latest = { ...original, description: 'Concurrent edit' };
  const { repo, tx } = repository(original, 'Women', latest);
  const edit = { subcategoryId: 'tops/t-shirts', ...(description === undefined ? {} : { description }) };
  const result = await repo.update('id', edit, 'seller');
  expect(tx.update).toHaveBeenCalledTimes(2);
  expect(tx.update.mock.calls[0][1].description).toBe(description ?? '');
  expect(tx.update.mock.calls[1][1].description).toBe(description);
  expect(result.description).toBe(description ?? latest.description);
});

const unlisted = { ...legacy, userId: 'seller', status: 'unlisted' };

it('blocks relisting Electronics even without a subcategory', async () => {
  const { repo, tx } = repository(unlisted, ' ELECTRONICS ');
  await expect(repo.changeAvailability('id', 'seller', 'active')).rejects.toThrow('Electronics cannot be listed.');
  expect(tx.update).not.toHaveBeenCalled();
});

it.each([null, '  '])('keeps a listing unlisted if its parent is missing or unnamed (%j)', async (name) => {
  const { repo, tx } = repository(unlisted, name);
  await expect(repo.changeAvailability('id', 'seller', 'active')).rejects.toMatchObject({
    code: 'LISTING_INVALID_CATEGORY',
  });
  expect(tx.update).not.toHaveBeenCalled();
});

it('still lets sellers unlist items without a category check', async () => {
  const { repo, tx } = repository({ ...unlisted, status: 'active' }, null);
  await expect(repo.changeAvailability('id', 'seller', 'unlisted')).resolves.toMatchObject(unlisted);
  expect(tx.get).not.toHaveBeenCalledWith('categories');
});

it.each(['Women', 'Board Games', 'Vinyl & Disk', 'Bric-a-brac', 'Film & games', 'Toys & games', 'Music'])(
  'preserves parent-only %s listings on relist',
  async (name) => {
    const { repo } = repository(unlisted, name);
    const result = await repo.changeAvailability('id', 'seller', 'active');
    expect(result).toMatchObject({ ...unlisted, status: 'active' });
    expect(result).not.toHaveProperty('subcategoryId');
  },
);

it('prevents bypass via a sparse edit, parent change or relist', async () => {
  const { repo, tx } = repository({ ...item, status: 'active' });
  await expect(repo.update('id', { quality: 'GOOD' }, 'seller')).rejects.toThrow();
  await expect(repo.update('id', { categoryId: 'other' }, 'seller')).rejects.toThrow();
  expect(tx.update).not.toHaveBeenCalled();
  await expect(repo.update('id', { name: 'New socks' }, 'seller')).resolves.toMatchObject(socks);
  const invalid = repository({ ...item, status: 'unlisted', quality: 'GOOD' });
  await expect(invalid.repo.changeAvailability('id', 'seller', 'active')).rejects.toThrow();
  expect(invalid.tx.update).not.toHaveBeenCalled();
});
