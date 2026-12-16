import {
  assertOwnedProductImages,
  ListingSafetyError,
  photoPath,
} from '../../../shared/utils/listingSafety';

describe('listing media ownership', () => {
  it('accepts Firebase download URLs under the seller product prefix', () => {
    expect(() =>
      assertOwnedProductImages(
        [
          'https://firebasestorage.googleapis.com/v0/b/cherry/o/products%2Fseller-1%2Fimage.jpg?alt=media',
        ],
        'seller-1',
        'cherry',
      ),
    ).not.toThrow();
  });

  it.each([
    'gs://cherry/products/seller-1/sub/dir/photo.jpg',
    'https://storage.googleapis.com/cherry/products/seller-1/sub/dir/photo.jpg',
    'https://firebasestorage.googleapis.com/v0/b/cherry/o/products%2Fseller-1%2Fsub%2Fdir%2Fphoto.jpg?alt=media&token=test',
  ])(
    'admits nested photos with the same path for review and removal: %s',
    (url) => {
      assertOwnedProductImages([url], 'seller-1', 'cherry');
      expect(photoPath(url, 'seller-1', 'cherry')).toBe(
        'products/seller-1/sub/dir/photo.jpg',
      );
    },
  );

  it.each([
    'gs://other/products/seller-1/sub/photo.jpg',
    'gs://cherry/products/seller-12/sub/photo.jpg',
    'gs://cherry/products/seller-1/sub//photo.jpg',
    'gs://cherry/products/seller-1/sub/',
    'gs://cherry/products/seller-1/sub/../photo.jpg',
    'https://firebasestorage.googleapis.com/v0/b/cherry/o/products%2Fseller-1%2Fsub%2F..%2Fphoto.jpg',
  ])('refuses unsafe or unowned nested photos: %s', (url) => {
    expect(() => assertOwnedProductImages([url], 'seller-1', 'cherry')).toThrow(
      ListingSafetyError,
    );
    expect(photoPath(url, 'seller-1', 'cherry')).toBeNull();
  });

  it.each(['./', '%2e/', 'old/../'])(
    'recognises legacy HTTPS segment %s only on stored references',
    (segment) => {
      const url =
        'https://storage.googleapis.com/cherry/products/seller-1/sub/' +
        segment +
        'photo.jpg';
      expect(() =>
        assertOwnedProductImages([url], 'seller-1', 'cherry'),
      ).toThrow(ListingSafetyError);
      expect(photoPath(url, 'seller-1', 'cherry')).toBe(
        'products/seller-1/sub/photo.jpg',
      );
      expect(photoPath(url, null, 'cherry')).toBe(
        'products/seller-1/sub/photo.jpg',
      );
    },
  );

  it('checks the normalised bucket and owner for legacy references', () => {
    const url =
      'https://storage.googleapis.com/cherry/products/seller-1/../other/photo.jpg';
    expect(photoPath(url, 'seller-1', 'cherry')).toBeNull();
    expect(photoPath(url, null, 'cherry')).toBe('products/other/photo.jpg');
    expect(photoPath(url, null, 'different')).toBeNull();
  });

  it.each(['a%20b.jpg', 'a b.jpg', '100%.jpg', 'café.jpg', '%2F.jpg', '%xx'])(
    'matches literal gs names to their HTTPS representation: %s',
    (name) => {
      const path = 'products/seller-1/' + name;
      const gs = 'gs://cherry/' + path;
      const https =
        'https://firebasestorage.googleapis.com/v0/b/cherry/o/' +
        encodeURIComponent(path);
      expect(photoPath(gs, 'seller-1', 'cherry')).toBe(path);
      expect(photoPath(https, null, 'cherry')).toBe(path);
    },
  );

  it('recognises a legacy HTTP reference without admitting new ones', () => {
    const url =
      'http://storage.googleapis.com/cherry/products/seller-1/album/photo.jpg';
    expect(photoPath(url, null, 'cherry')).toBe(
      'products/seller-1/album/photo.jpg',
    );
    expect(() => assertOwnedProductImages([url], 'seller-1', 'cherry')).toThrow(
      ListingSafetyError,
    );
  });

  it('rejects external and another seller media URLs', () => {
    expect(() =>
      assertOwnedProductImages(
        ['https://example.com/image.jpg'],
        'seller-1',
        'cherry',
      ),
    ).toThrow(
      new ListingSafetyError(
        400,
        'LISTING_MEDIA_NOT_OWNED',
        'Listing images must belong to the authenticated seller.',
      ),
    );

    expect(() =>
      assertOwnedProductImages(
        ['https://storage.googleapis.com/cherry/products/seller-2/image.jpg'],
        'seller-1',
        'cherry',
      ),
    ).toThrow('Listing images must belong to the authenticated seller.');
  });
});
