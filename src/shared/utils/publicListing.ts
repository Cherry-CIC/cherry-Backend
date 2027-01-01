import { isSubcategory } from '../../modules/products/validators/listingCategories';
import type { ProductWithDetails } from '../../modules/products/services/ProductService';

/**
 * Legacy products may have no status or visibility/moderation fields. Their
 * established publication rule is positive stock. Missing fields retain
 * that rule; explicitly stored states must be recognised and displayable. Future
 * moderation schemas must update this policy and the cursor policy version.
 */
export const publicationPermitsDisplay = (
  data: FirebaseFirestore.DocumentData,
): boolean => {
  if (
    (data.status !== undefined && data.status !== 'active') ||
    !Number.isSafeInteger(data.number) ||
    data.number <= 0 ||
    data.userId === 'deleted_user' ||
    (data.visibility !== undefined && data.visibility !== 'public') ||
    (data.moderationStatus !== undefined &&
      data.moderationStatus !== 'approved') ||
    (data.publicationStatus !== undefined &&
      data.publicationStatus !== 'published') ||
    data.moderation !== undefined ||
    data.publication !== undefined
  ) {
    return false;
  }

  const flags = [
    'deleted',
    'isDeleted',
    'removed',
    'isRemoved',
    'hidden',
    'isHidden',
    'moderationHidden',
  ];
  if (
    flags.some((field) => data[field] !== undefined && data[field] !== false)
  ) {
    return false;
  }

  return ['deletedAt', 'removedAt', 'hiddenAt'].every(
    (field) => data[field] === undefined || data[field] === null,
  );
};

// Only fields used for browsing. Never spread a Firestore document or relation.
export function publicListing(product: ProductWithDetails): ProductWithDetails {
  const { category, charity, postageSizeDetails } = product;
  return {
    id: product.id,
    name: product.name,
    description: product.description ?? '',
    userId: product.userId,
    categoryId: product.categoryId,
    ...(isSubcategory(product.subcategoryId) ? { subcategoryId: product.subcategoryId } : {}),
    charityId: product.charityId,
    postageSize: product.postageSize,
    quality: product.quality,
    size: product.size,
    product_images: product.product_images,
    donation: product.donation,
    price: product.price,
    likes: product.likes,
    number: product.number,
    status: product.status,
    createdAt: product.createdAt,
    updatedAt: product.updatedAt,
    category: category && {
      id: category.id,
      name: category.name,
      imageUrl: category.imageUrl,
      createdAt: category.createdAt,
      updatedAt: category.updatedAt,
    },
    charity: charity && {
      id: charity.id,
      name: charity.name,
      description: charity.description,
      imageUrl: charity.imageUrl,
      website: charity.website,
      likes: charity.likes,
      createdAt: charity.createdAt,
      updatedAt: charity.updatedAt,
    },
    postageSizeDetails: postageSizeDetails && {
      id: postageSizeDetails.id,
      description: postageSizeDetails.description,
      size: postageSizeDetails.size,
      type: postageSizeDetails.type,
      weight: postageSizeDetails.weight,
    },
  };
}
