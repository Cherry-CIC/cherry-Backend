export type ProductStatus = 'active' | 'unlisted' | 'sold';

export interface Product {
  id?: string;
  hasSales?: boolean;
  hasBeenEdited?: boolean;
  name: string;
  description?: string;
  categoryId: string;
  subcategoryId?: string;
  charityId: string;
  postageSize?: string;
  userId: string;
  quality: string;
  size: string;
  product_images: string[];
  donation: number;
  price: number;
  likes: number;
  number: number;
  status: ProductStatus;
  moderationStatus?: 'approved' | 'hidden';
  moderationReason?: string;
  moderationUpdatedAt?: Date;
  moderationUpdatedBy?: string;
  hidden?: boolean;
  hiddenAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}
