import { Router } from 'express';
import {
  getAllProducts,
  createProduct,
  getProductById,
  getProductWithDetails,
  getAllProductsWithDetails,
  getRecommendedProducts,
  getPublicProductsWithDetails,
  getPublicProductWithDetails,
  getMyLikedProducts,
  getMyProducts,
  updateProduct,
  deleteProduct,
  unlistProduct,
  relistProduct,
  likeProduct,
} from '../controllers/productController';
import {
  productListQuerySchema,
  recommendedQuerySchema,
  validateProduct,
  validateProductUpdate,
} from '../validators/productValidator';
import { validateProductId } from '../validators/productIdValidator';
import { authMiddleware } from '../../../shared/middleware/authMiddleWare';
import { validateRequest } from '../../../shared/middleware/validateRequest';

const router = Router();

/**
 * @swagger
 * components:
 *   parameters:
 *     SubcategoryFilter:
 *       in: query
 *       name: subcategoryId
 *       schema:
 *         type: string
 *       description: Requires categoryId. Filter by a branch (fiction) or a single type (fiction/science-fiction). Follow nextCursor while hasMore is true, even for an empty page.
 *   schemas:
 *     Product:
 *       type: object
 *       required:
 *         - name
 *         - categoryId
 *         - charityId
 *         - postageSize
 *         - quality
 *         - size
 *         - product_images
 *         - donation
 *         - price
 *         - number
 *       properties:
 *         id:
 *           type: string
 *           description: Auto-generated product ID
 *         name:
 *           type: string
 *           description: Product name
 *           example: "Midi dress"
 *         description:
 *           type: string
 *           description: Product description
 *           example: "Lightweight midi dress"
 *         categoryId:
 *           type: string
 *           description: Reference to Category ID
 *           example: "KUnep4ttFUya4GNKx11T"
 *         subcategoryId:
 *           $ref: '#/components/schemas/SubcategoryId'
 *         charityId:
 *           type: string
 *           description: Reference to Charity ID
 *           example: "z1fLMUjUWlmkJn8y8UhU"
 *         postageSize:
 *           type: string
 *           description: Reference to a postage_sizes document
 *           example: "4bVq7OrLNbLvCvuQ128h"
 *         quality:
 *           type: string
 *           description: Product quality rating
 *           example: "GOOD"
 *         size:
 *           type: string
 *           description: Product size
 *           example: "Medium"
 *         product_images:
 *           type: array
 *           items:
 *             type: string
 *           description: Array of product image URLs
 *           example: ["https://example.com/dress1.jpg", "https://example.com/dress2.jpg"]
 *         donation:
 *           type: number
 *           description: Donation amount
 *           example: 50.0
 *         price:
 *           type: number
 *           description: Product price in GBP
 *           example: 599.99
 *         securityFee:
 *           type: number
 *           description: Purchase security fee in GBP (10% of the item price, minimum £1)
 *           example: 2
 *         likes:
 *           type: number
 *           description: Number of likes
 *           example: 0
 *         number:
 *           type: number
 *           description: Product quantity/number
 *           example: 10
 *         status:
 *           type: string
 *           enum: [active, unlisted, sold]
 *           description: Product listing lifecycle status
 *           example: "active"
 *         createdAt:
 *           type: string
 *           format: date-time
 *         updatedAt:
 *           type: string
 *           format: date-time
 */

/**
 * @swagger
 * /api/products:
 *   get:
 *     summary: Get products with cursor pagination, search, and filters
 *     description: Excludes products belonging to charities blocked by the authenticated user.
 *     tags: [Products]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 50
 *           default: 20
 *       - in: query
 *         name: cursor
 *         schema:
 *           type: string
 *         description: Cursor returned by the previous products response.
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *         description: Case-insensitive search across product name, description, size, and quality.
 *       - $ref: '#/components/parameters/SubcategoryFilter'
 *       - in: query
 *         name: categoryId
 *         schema:
 *           type: string
 *       - in: query
 *         name: charityId
 *         schema:
 *           type: string
 *       - in: query
 *         name: size
 *         schema:
 *           type: string
 *       - in: query
 *         name: quality
 *         schema:
 *           type: string
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *           enum: [active, unlisted, sold]
 *       - in: query
 *         name: minPrice
 *         schema:
 *           type: number
 *       - in: query
 *         name: maxPrice
 *         schema:
 *           type: number
 *     responses:
 *       200:
 *         description: Paginated list of products
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 message:
 *                   type: string
 *                 data:
 *                   type: object
 *                   properties:
 *                     products:
 *                       type: array
 *                       items:
 *                         $ref: '#/components/schemas/Product'
 *                 meta:
 *                   type: object
 *                   properties:
 *                     limit:
 *                       type: integer
 *                     nextCursor:
 *                       type: string
 *                       nullable: true
 *                     hasMore:
 *                       type: boolean
 *       500:
 *         description: Server error
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: "Failed to fetch products"
 */
router.get(
  '/',
  authMiddleware,
  validateRequest(productListQuerySchema, 'query'),
  getAllProducts,
);

/**
 * @swagger
 * /api/products/with-details:
 *   get:
 *     summary: Get products with details using cursor pagination, search, and filters
 *     description: Excludes products belonging to charities blocked by the authenticated user.
 *     tags: [Products]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 50
 *           default: 20
 *       - in: query
 *         name: cursor
 *         schema:
 *           type: string
 *         description: Cursor returned by the previous products response.
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *         description: Case-insensitive search across product name, description, size, and quality.
 *       - $ref: '#/components/parameters/SubcategoryFilter'
 *       - in: query
 *         name: categoryId
 *         schema:
 *           type: string
 *       - in: query
 *         name: charityId
 *         schema:
 *           type: string
 *       - in: query
 *         name: size
 *         schema:
 *           type: string
 *       - in: query
 *         name: quality
 *         schema:
 *           type: string
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *           enum: [active, unlisted, sold]
 *       - in: query
 *         name: minPrice
 *         schema:
 *           type: number
 *       - in: query
 *         name: maxPrice
 *         schema:
 *           type: number
 *     responses:
 *       200:
 *         description: Paginated list of products with populated category and charity details
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "Products with details fetched successfully"
 *                 data:
 *                   type: object
 *                   properties:
 *                     products:
 *                       type: array
 *                       items:
 *                         type: object
 *                         allOf:
 *                           - $ref: '#/components/schemas/Product'
 *                           - type: object
 *                             properties:
 *                               category:
 *                                 $ref: '#/components/schemas/Category'
 *                               charity:
 *                                 $ref: '#/components/schemas/Charity'
 *                               postageSizeDetails:
 *                                 $ref: '#/components/schemas/PostageSize'
 *                 meta:
 *                   type: object
 *                   properties:
 *                     limit:
 *                       type: integer
 *                     nextCursor:
 *                       type: string
 *                       nullable: true
 *                     hasMore:
 *                       type: boolean
 *       500:
 *         description: Server error
 */
router.get(
  '/with-details',
  authMiddleware,
  validateRequest(productListQuerySchema, 'query'),
  getAllProductsWithDetails,
);

/**
 * @swagger
 * /api/products/recommended:
 *   get:
 *     summary: Get the logged-in user's recommended feed
 *     description: |
 *       Ranks up to 200 available products from the newest 500 listings using
 *       the latest 100 likes and a sample of up to 50 paid orders. Purchases
 *       count three times as much as likes. Excludes the user's own, liked or
 *       purchased items and blocked sellers and charities. Every fifth slot
 *       adds variety where possible. New users see the newest items first.
 *       The order is worked out on the first page and stays the same until a
 *       request without a cursor. Only limit and cursor are used. The saved
 *       order can be used for an hour from the first page. After that, a
 *       later page answers 410, and the app should load the first page again.
 *     tags: [Products]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 50
 *           default: 20
 *       - in: query
 *         name: cursor
 *         description: The nextCursor from the previous page. Leave it out to start again.
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Recommended products, in the same shape as /api/products/with-details
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "Recommended products fetched successfully"
 *                 data:
 *                   type: object
 *                   properties:
 *                     products:
 *                       type: array
 *                       items:
 *                         type: object
 *                         allOf:
 *                           - $ref: '#/components/schemas/Product'
 *                           - type: object
 *                             properties:
 *                               category:
 *                                 $ref: '#/components/schemas/Category'
 *                               charity:
 *                                 $ref: '#/components/schemas/Charity'
 *                               postageSizeDetails:
 *                                 $ref: '#/components/schemas/PostageSize'
 *                 meta:
 *                   type: object
 *                   properties:
 *                     limit:
 *                       type: integer
 *                     nextCursor:
 *                       type: string
 *                       nullable: true
 *                     hasMore:
 *                       type: boolean
 *       400:
 *         description: Invalid cursor or query
 *       401:
 *         description: Missing or invalid login token, or account deletion in progress
 *       410:
 *         description: Feed expired. Load the first page again, without a cursor
 *       500:
 *         description: Server error
 */
router.get(
  '/recommended',
  authMiddleware,
  validateRequest(recommendedQuerySchema, 'query'),
  getRecommendedProducts,
);

router.get(
  '/public',
  validateRequest(productListQuerySchema, 'query'),
  getPublicProductsWithDetails,
);

/**
 * @swagger
 * /api/products/public:
 *   get:
 *     security: []
 *     summary: Get public products with details
 *     description: Returns active, available products with populated category, charity, and postage details. Authentication is not required.
 *     tags: [Products]
 *     parameters:
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 50
 *           default: 20
 *       - in: query
 *         name: cursor
 *         schema:
 *           type: string
 *         description: Cursor returned by the previous response.
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *         description: Case-insensitive product search.
 *       - $ref: '#/components/parameters/SubcategoryFilter'
 *       - in: query
 *         name: categoryId
 *         schema:
 *           type: string
 *       - in: query
 *         name: charityId
 *         schema:
 *           type: string
 *       - in: query
 *         name: size
 *         schema:
 *           type: string
 *       - in: query
 *         name: quality
 *         schema:
 *           type: string
 *       - in: query
 *         name: minPrice
 *         schema:
 *           type: number
 *       - in: query
 *         name: maxPrice
 *         schema:
 *           type: number
 *     responses:
 *       200:
 *         description: Paginated public products with details.
 *       400:
 *         description: Invalid query or cursor.
 *       500:
 *         description: Server error.
 */

/**
 * @swagger
 * /api/products/public/{id}/with-details:
 *   get:
 *     security: []
 *     summary: Get a public product with details
 *     description: Returns an available product with populated category, charity, and postage details. Authentication is not required.
 *     tags: [Products]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Product ID.
 *     responses:
 *       200:
 *         description: Public product with details.
 *       404:
 *         description: Product not found or not available.
 *       500:
 *         description: Server error.
 */
router.get(
  '/public/:id/with-details',
  validateProductId,
  getPublicProductWithDetails,
);

router.get(
  '/my-products',
  authMiddleware,
  validateRequest(productListQuerySchema, 'query'),
  getMyProducts,
);

router.get(
  '/my-liked-items',
  authMiddleware,
  validateRequest(productListQuerySchema, 'query'),
  getMyLikedProducts,
);

/**
 * @swagger
 * /api/products/{id}:
 *   get:
 *     summary: Get a product by ID
 *     tags: [Products]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Product ID
 *         example: "dePrjBhBLclqdWE0m9SP"
 *     responses:
 *       200:
 *         description: Product found
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "Product fetched successfully"
 *                 data:
 *                   $ref: '#/components/schemas/Product'
 *                 timestamp:
 *                   type: string
 *                   format: date-time
 *       400:
 *         description: Invalid product ID
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: false
 *                 message:
 *                   type: string
 *                   example: "Product ID must be between 3 and 50 characters"
 *                 timestamp:
 *                   type: string
 *                   format: date-time
 *       404:
 *         description: Product not found
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: false
 *                 message:
 *                   type: string
 *                   example: "Product not found"
 *                 error:
 *                   type: string
 *                   example: "Product with ID xyz does not exist"
 *                 timestamp:
 *                   type: string
 *                   format: date-time
 *       500:
 *         description: Server error
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: false
 *                 message:
 *                   type: string
 *                   example: "Failed to fetch product"
 *                 error:
 *                   type: string
 *                   example: "Database connection error"
 *                 timestamp:
 *                   type: string
 *                   format: date-time
 */
router.get('/:id', authMiddleware, validateProductId, getProductById);

/**
 * @swagger
 * /api/products/{id}/with-details:
 *   get:
 *     summary: Get a product by ID with category and charity details
 *     tags: [Products]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Product ID
 *         example: "dePrjBhBLclqdWE0m9SP"
 *     responses:
 *       200:
 *         description: Product found with populated category and charity details
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "Product with details fetched successfully"
 *                 data:
 *                   type: object
 *                   allOf:
 *                     - $ref: '#/components/schemas/Product'
 *                     - type: object
 *                       properties:
 *                         category:
 *                           $ref: '#/components/schemas/Category'
 *                         charity:
 *                           $ref: '#/components/schemas/Charity'
 *                         postageSizeDetails:
 *                           $ref: '#/components/schemas/PostageSize'
 *                 timestamp:
 *                   type: string
 *                   format: date-time
 *       400:
 *         description: Invalid product ID
 *       404:
 *         description: Product not found
 *       500:
 *         description: Server error
 */
router.get(
  '/:id/with-details',
  authMiddleware,
  validateProductId,
  getProductWithDetails,
);

/**
 * @swagger
 * /api/products:
 *   post:
 *     summary: Create a new product
 *     tags: [Products]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - name
 *               - categoryId
 *               - charityId
 *               - postageSize
 *               - quality
 *               - size
 *               - product_images
 *               - donation
 *               - price
 *               - number
 *             properties:
 *               name:
 *                 type: string
 *                 example: "Midi dress"
 *               description:
 *                 type: string
 *                 example: "Lightweight midi dress"
 *               categoryId:
 *                 type: string
 *                 example: "KUnep4ttFUya4GNKx11T"
 *               subcategoryId:
 *                 $ref: '#/components/schemas/SubcategoryId'
 *               categoryConfirmation:
 *                 $ref: '#/components/schemas/CategoryConfirmation'
 *               charityId:
 *                 type: string
 *                 example: "z1fLMUjUWlmkJn8y8UhU"
 *               postageSize:
 *                 type: string
 *                 example: "4bVq7OrLNbLvCvuQ128h"
 *               quality:
 *                 type: string
 *                 example: "GOOD"
 *               size:
 *                 type: string
 *                 description: Keep a string for older clients. Use One Size internally where fit does not apply. Keep postageSize separate.
 *                 example: "Medium"
 *               product_images:
 *                 type: array
 *                 items:
 *                   type: string
 *                 example: ["https://example.com/dress1.jpg", "https://example.com/dress2.jpg"]
 *               donation:
 *                 type: number
 *                 example: 50.0
 *               price:
 *                 type: number
 *                 description: Product price in GBP
 *                 example: 599.99
 *               likes:
 *                 type: number
 *                 example: 0
 *               number:
 *                 type: number
 *                 example: 10
 *     responses:
 *       201:
 *         description: Product created successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, enum: [true] }
 *                 data:
 *                   $ref: '#/components/schemas/Product'
 *       400:
 *         description: Validation error
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: "\"name\" is required"
 *       500:
 *         description: Server error
 */
router.post('/', authMiddleware, validateProduct, createProduct);

/**
 * @swagger
 * /api/products/{id}:
 *   put:
 *     summary: Edit descriptive fields of an owned, unsold listing
 *     description: Requires ownership, available stock and no active or completed payment. Omitted fields are preserved. Unknown and forbidden fields are rejected. Price, charity, quantity and lifecycle are not editable here.
 *     tags: [Products]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ListingEdit'
 *     responses:
 *       200:
 *         description: Listing updated successfully.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [success, data]
 *               properties:
 *                 success: { type: boolean, enum: [true] }
 *                 data:
 *                   allOf:
 *                     - $ref: '#/components/schemas/Product'
 *                     - type: object
 *                       required: [id]
 *       400:
 *         $ref: '#/components/responses/ListingValidationError'
 *       401:
 *         $ref: '#/components/responses/ListingAuthenticationError'
 *       403:
 *         $ref: '#/components/responses/ListingOwnershipError'
 *       404:
 *         $ref: '#/components/responses/ListingNotFoundError'
 *       409:
 *         $ref: '#/components/responses/ListingConflictError'
 */
router.put(
  '/:id',
  authMiddleware,
  validateProductId,
  validateProductUpdate,
  updateProduct,
);

/**
 * @swagger
 * /api/products/{id}/unlist:
 *   post:
 *     summary: Unlist one of the authenticated seller's products
 *     tags: [Products]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Product unlisted successfully
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Product not found
 *       409:
 *         description: Product cannot be unlisted
 */
router.post('/:id/unlist', authMiddleware, validateProductId, unlistProduct);

/**
 * @swagger
 * /api/products/{id}/relist:
 *   post:
 *     summary: Relist one of the authenticated seller's products
 *     tags: [Products]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Product relisted successfully
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Product not found
 *       409:
 *         description: Product cannot be relisted
 */
router.post('/:id/relist', authMiddleware, validateProductId, relistProduct);

/**
 * @swagger
 * /api/products/{id}:
 *   delete:
 *     summary: Delete an owned, unsold listing
 *     description: Removes the listing and its associated likes after the deletion is committed.
 *     security:
 *       - bearerAuth: []
 *     tags: [Products]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Product ID
 *         example: "dePrjBhBLclqdWE0m9SP"
 *     responses:
 *       200:
 *         description: Product deleted successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "Product deleted successfully"
 *                 timestamp:
 *                   type: string
 *                   format: date-time
 *       401:
 *         $ref: '#/components/responses/ListingAuthenticationError'
 *       403:
 *         $ref: '#/components/responses/ListingOwnershipError'
 *       409:
 *         $ref: '#/components/responses/ListingConflictError'
 *       400:
 *         description: Invalid product ID
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: false
 *                 message:
 *                   type: string
 *                   example: "Product ID must be between 3 and 50 characters"
 *                 timestamp:
 *                   type: string
 *                   format: date-time
 *       404:
 *         description: Product not found
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: false
 *                 message:
 *                   type: string
 *                   example: "Product not found"
 *                 timestamp:
 *                   type: string
 *                   format: date-time
 *       500:
 *         description: Server error
 */
router.delete('/:id', authMiddleware, validateProductId, deleteProduct);

/**
 * @swagger
 * /api/products/my-products:
 *   get:
 *     summary: Get current user's products
 *     tags: [Products]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 50
 *           default: 20
 *       - in: query
 *         name: cursor
 *         schema:
 *           type: string
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *       - $ref: '#/components/parameters/SubcategoryFilter'
 *       - in: query
 *         name: categoryId
 *         schema:
 *           type: string
 *       - in: query
 *         name: charityId
 *         schema:
 *           type: string
 *       - in: query
 *         name: size
 *         schema:
 *           type: string
 *       - in: query
 *         name: quality
 *         schema:
 *           type: string
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *           enum: [active, unlisted, sold]
 *       - in: query
 *         name: minPrice
 *         schema:
 *           type: number
 *       - in: query
 *         name: maxPrice
 *         schema:
 *           type: number
 *     responses:
 *       200:
 *         description: User's products fetched successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "User products fetched successfully"
 *                 data:
 *                   type: object
 *                   properties:
 *                     products:
 *                       type: array
 *                       items:
 *                         $ref: '#/components/schemas/Product'
 *                 meta:
 *                   type: object
 *                   properties:
 *                     limit:
 *                       type: integer
 *                     nextCursor:
 *                       type: string
 *                       nullable: true
 *                     hasMore:
 *                       type: boolean
 *       401:
 *         description: Unauthorized
 *       500:
 *         description: Server error
 */
/**
 * @swagger
 * /api/products/my-liked-items:
 *   get:
 *     summary: Get current user's liked products
 *     tags: [Products]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 50
 *           default: 20
 *       - in: query
 *         name: cursor
 *         schema:
 *           type: string
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *       - $ref: '#/components/parameters/SubcategoryFilter'
 *       - in: query
 *         name: categoryId
 *         schema:
 *           type: string
 *       - in: query
 *         name: charityId
 *         schema:
 *           type: string
 *       - in: query
 *         name: size
 *         schema:
 *           type: string
 *       - in: query
 *         name: quality
 *         schema:
 *           type: string
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *           enum: [active, unlisted, sold]
 *       - in: query
 *         name: minPrice
 *         schema:
 *           type: number
 *       - in: query
 *         name: maxPrice
 *         schema:
 *           type: number
 *     responses:
 *       200:
 *         description: Liked products fetched successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 message:
 *                   type: string
 *                 data:
 *                   type: object
 *                   properties:
 *                     products:
 *                       type: array
 *                       items:
 *                         $ref: '#/components/schemas/Product'
 *                 meta:
 *                   type: object
 *                   properties:
 *                     limit:
 *                       type: integer
 *                     nextCursor:
 *                       type: string
 *                       nullable: true
 *                     hasMore:
 *                       type: boolean
 *       401:
 *         description: Unauthorized
 *       500:
 *         description: Server error
 */
/**
 * @swagger
 * /api/products/{id}/like:
 *   post:
 *     summary: Like or unlike a product
 *     description: Users cannot like their own products. Removing an existing self-like is allowed.
 *     tags: [Products]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Product ID
 *         example: "dePrjBhBLclqdWE0m9SP"
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - like
 *             properties:
 *               like:
 *                 type: boolean
 *                 description: true to like, false to unlike
 *                 example: true
 *     responses:
 *       200:
 *         description: Like status updated
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "Product liked successfully"
 *                 data:
 *                   type: object
 *                   allOf:
 *                     - $ref: '#/components/schemas/Product'
 *                     - type: object
 *                       properties:
 *                         liked:
 *                           type: boolean
 *                           example: true
 *       400:
 *         description: Bad request (e.g., missing like flag)
 *       401:
 *         description: Missing or invalid Firebase authentication
 *       403:
 *         description: Users cannot like their own products
 *       404:
 *         description: Product not found
 *       500:
 *         description: Server error
 */
router.post('/:id/like', authMiddleware, likeProduct);

export default router;
