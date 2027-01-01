import {
  LISTING_QUALITIES,
  confirmations,
} from '../../modules/products/validators/listingCategories';

export const listingSafetySchemas = {
  SubcategoryId: {
    type: 'string',
    example: 'dresses/midi',
    description: 'Approved branch/type within categoryId. Omit for legacy listings. Supply a new type when moving a classified listing to another department. Bundles require a description and stock of one.',
  },
  CategoryConfirmation: {
    type: 'string',
    writeOnly: true,
    enum: confirmations,
    description: 'Required on creation or entry into a restricted type. Use new-only for hygiene items (NEW with a photo of tags or sealed packaging), non-electronic for toys, complete for games and puzzles, working-audio for music, working-video for films and video games, or bric-a-brac for approved household items. Omit for other types. Never returned.',
  },
  ListingEdit: {
    type: 'object',
    additionalProperties: false,
    minProperties: 1,
    properties: {
      name: {
        type: 'string',
        minLength: 3,
        maxLength: 100,
        description: 'Trimmed before validation.',
      },
      description: { type: 'string', maxLength: 500 },
      categoryId: {
        type: 'string',
        description: 'Existing category document ID.',
      },
      subcategoryId: { $ref: '#/components/schemas/SubcategoryId' },
      categoryConfirmation: { $ref: '#/components/schemas/CategoryConfirmation' },
      quality: { type: 'string', enum: LISTING_QUALITIES },
      size: {
        type: 'string', minLength: 1, maxLength: 64, example: 'UK 4',
        description: 'Printed size or range. For No size label include measurements in the description.',
      },
      product_images: {
        type: 'array',
        minItems: 1,
        maxItems: 10,
        uniqueItems: true,
        items: { type: 'string', format: 'uri' },
        description: 'Ordered image URLs. First photo is the main image.',
      },
    },
  },
  ListingSafetyError: {
    type: 'object',
    required: ['success', 'code', 'message'],
    properties: {
      success: { type: 'boolean', enum: [false] },
      code: { type: 'string' },
      message: { type: 'string' },
      error: { type: 'string' },
      timestamp: { type: 'string', format: 'date-time' },
    },
  },
};
const response = (description: string) => ({
  description,
  content: {
    'application/json': {
      schema: { $ref: '#/components/schemas/ListingSafetyError' },
    },
  },
});
export const listingSafetyResponses = {
  ListingValidationError: response(
    'LISTING_VALIDATION_FAILED or LISTING_INVALID_CATEGORY. No changes committed.',
  ),
  ListingAuthenticationError: {
    description: 'A valid Firebase ID token is required. Uses the existing authentication error envelope (success, message, error, timestamp).',
  },
  ListingOwnershipError: response(
    'LISTING_NOT_OWNER or PAYMENT_NOT_OWNER. The authenticated user does not own the resource.',
  ),
  ListingNotFoundError: response('LISTING_NOT_FOUND.'),
  ListingConflictError: response(
    'LISTING_PAYMENT_PENDING, LISTING_HAS_SALES, LISTING_NOT_EDITABLE, LISTING_NOT_AVAILABLE, CHECKOUT_EXPIRED, CHECKOUT_FINISHED, PAYMENT_STILL_ACTIONABLE, PAYMENT_RECONCILIATION_REQUIRED or ACCOUNT_DELETION_PENDING. Refresh or seek support as appropriate.',
  ),
};
