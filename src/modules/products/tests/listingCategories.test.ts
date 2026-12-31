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
function repository(stored: object) {
  const tx = {
    get: jest.fn(async (collection) => {
      if (collection === 'orders') return { docs: [] };
      return { exists: true, data: () => (collection === 'categories' ? { name: 'Women' } : stored) };
    }),
    update: jest.fn(),
  };
  const repo = new ProductRepository({
    collection: (name: string) => ({ doc: () => name, where: () => name }),
    runTransaction: (run: (transaction: unknown) => unknown) => run(tx),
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
