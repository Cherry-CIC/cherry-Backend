import { Router } from 'express';
import {
  confirmOrderReceived,
  createOrder,
  downloadMySaleLabel,
  getMySaleById,
  getMySales,
  getMyOrderById,
  getMyOrders,
  submitOrderDispute,
} from '../controllers/orderController';
import { authMiddleware } from '../../../shared/middleware/authMiddleWare';
import { validateOrder } from '../validators/orderValidator';

const router = Router();

/**
 * @swagger
 * tags:
 *   name: Order
 *   description: Paid order and shipment handling
 */

/**
 * @swagger
 * components:
 *   schemas:
 *     ShipmentSummary:
 *       type: object
 *       properties:
 *         id:
 *           type: string
 *         provider:
 *           type: string
 *           nullable: true
 *           example: "sendcloud"
 *         carrier:
 *           type: string
 *           nullable: true
 *           example: "inpost_gb"
 *         status:
 *           type: string
 *           enum: [pending, announced, en_route, out_for_delivery, delivered, exception, cancelled]
 *           example: "en_route"
 *         pickupStatus:
 *           type: string
 *           enum: [awaiting_collection, collected, expired, returned]
 *           nullable: true
 *         trackingNumber:
 *           type: string
 *           nullable: true
 *         trackingUrl:
 *           type: string
 *           nullable: true
 *         shippingLabelAvailable:
 *           type: boolean
 *           example: true
 *         pickupPoint:
 *           type: object
 *           nullable: true
 *         collectionDeadlineAt:
 *           type: string
 *           format: date-time
 *           nullable: true
 *         collectedAt:
 *           type: string
 *           format: date-time
 *           nullable: true
 *         deliveredAt:
 *           description: Time of receipt by the buyer. Null while awaiting locker collection.
 *           type: string
 *           format: date-time
 *           nullable: true
 *         createdAt:
 *           type: string
 *           format: date-time
 *         updatedAt:
 *           type: string
 *           format: date-time
 *     ClientOrder:
 *       type: object
 *       properties:
 *         id:
 *           type: string
 *         productId:
 *           type: string
 *         productName:
 *           type: string
 *         totalAmount:
 *           type: integer
 *           example: 2599
 *         currency:
 *           type: string
 *           example: "GBP"
 *         paymentStatus:
 *           type: string
 *           example: "succeeded"
 *         paymentState:
 *           type: string
 *           example: "paid"
 *         status:
 *           type: string
 *           example: "shipped"
 *         shipmentStatus:
 *           type: string
 *           enum: [pending, announced, en_route, out_for_delivery, delivered, exception, cancelled]
 *           example: "en_route"
 *         deliveryState:
 *           type: string
 *           enum: [pending, preparing, shipped, out_for_delivery, awaiting_collection, awaiting_confirmation, confirmed, disputed, delivered, failed, cancelled]
 *           example: "shipped"
 *         deliveryLabel:
 *           type: string
 *           example: "On the way"
 *         deliveredAt:
 *           description: Time of receipt by the buyer. Null while awaiting locker collection.
 *           type: string
 *           format: date-time
 *           nullable: true
 *         canTrack:
 *           type: boolean
 *           example: true
 *         trackingNumber:
 *           type: string
 *           nullable: true
 *         trackingUrl:
 *           type: string
 *           nullable: true
 *         carrier:
 *           type: string
 *           nullable: true
 *         deliveryAddressSummary:
 *           type: string
 *           example: "10 High Street, London, SW1A 1AA, GB"
 *         pickupPoint:
 *           type: object
 *         shipment:
 *           allOf:
 *             - $ref: '#/components/schemas/ShipmentSummary'
 *           nullable: true
 *         buyerConfirmedReceived:
 *           type: boolean
 *           example: true
 *         buyerConfirmedReceivedAt:
 *           type: string
 *           format: date-time
 *           nullable: true
 *         buyerDisputeId:
 *           type: string
 *           nullable: true
 *         buyerDisputeReason:
 *           type: string
 *           enum: [wrong_item, item_not_as_described, item_arrived_damaged, something_else]
 *           nullable: true
 *         buyerDisputeStatus:
 *           type: string
 *           enum: [raised, in_progress, resolved]
 *           nullable: true
 *         buyerDisputeMessage:
 *           type: string
 *           nullable: true
 *         buyerDisputedAt:
 *           type: string
 *           format: date-time
 *           nullable: true
 *         createdAt:
 *           type: string
 *           format: date-time
 *
 * /api/order/my-orders:
 *   get:
 *     summary: Get orders for the authenticated user
 *     tags: [Order]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Orders fetched successfully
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
 *                     orders:
 *                       type: array
 *                       items:
 *                         $ref: '#/components/schemas/ClientOrder'
 *                     count:
 *                       type: integer
 *       401:
 *         description: Unauthorized
 *       500:
 *         description: Internal server error
 */
router.get('/my-orders', authMiddleware, getMyOrders);

/**
 * @swagger
 * /api/order/my-sales:
 *   get:
 *     summary: Get sales for listings owned by the authenticated seller
 *     tags: [Order]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Sales fetched successfully
 *       401:
 *         description: Unauthorized
 *       500:
 *         description: Internal server error
 */
router.get('/my-sales', authMiddleware, getMySales);

/**
 * @swagger
 * /api/order/my-sales/{id}:
 *   get:
 *     summary: Get a sale owned by the authenticated seller
 *     tags: [Order]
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
 *         description: Sale fetched successfully
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Order not found
 *       500:
 *         description: Internal server error
 */
router.get('/my-sales/:id', authMiddleware, getMySaleById);
router.get('/my-sales/:id/shipping-label', authMiddleware, downloadMySaleLabel);

/**
 * @swagger
 * /api/order/my-orders:
 * /api/order/{id}:
 *   get:
 *     summary: Get a single order for the authenticated user
 *     tags: [Order]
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
 *         description: Order fetched successfully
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
 *                     order:
 *                       $ref: '#/components/schemas/ClientOrder'
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Order not found
 *       500:
 *         description: Internal server error
 */
router.post('/create', authMiddleware, validateOrder, createOrder);

/**
 * @swagger
 * /api/order/{id}/confirm-received:
 *   post:
 *     summary: Confirm the authenticated buyer has received an order
 *     tags: [Order]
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
 *         description: Order receipt confirmed
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Order not found
 *       409:
 *         description: Order is not eligible for receipt confirmation
 *       500:
 *         description: Internal server error
 */
router.post('/:id/confirm-received', authMiddleware, confirmOrderReceived);

/**
 * @swagger
 * /api/order/{id}/dispute:
 *   post:
 *     summary: Submit a buyer dispute for an order
 *     tags: [Order]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - reason
 *             properties:
 *               reason:
 *                 type: string
 *                 enum: [wrong_item, item_not_as_described, item_arrived_damaged, something_else]
 *               message:
 *                 type: string
 *                 maxLength: 1000
 *     responses:
 *       200:
 *         description: Order dispute submitted
 *       400:
 *         description: Invalid dispute payload
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Order not found
 *       409:
 *         description: Order is not eligible for dispute submission
 *       500:
 *         description: Internal server error
 */
router.post('/:id/dispute', authMiddleware, submitOrderDispute);

/**
 * @swagger
 * /api/order/create:
 *   post:
 *     summary: Confirm payment and finalize the existing pending order
 *     description: >
 *       Confirms a pending order created by the payment endpoint. The authenticated buyer,
 *       order ID, and PaymentIntent metadata must match; the server verifies that payment
 *       succeeded before finalizing the same order. Shipment fulfillment is queued for
 *       retryable processing and may still be pending when this request returns.
 *     tags: [Order]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - orderId
 *               - paymentIntentId
 *             properties:
 *               orderId:
 *                 type: string
 *                 description: ID returned by the payment-intent endpoint for the pending order
 *                 example: "order-001"
 *               paymentIntentId:
 *                 type: string
 *                 description: PaymentIntent used for this pending order; payment must have succeeded
 *                 example: "pi_REPLACE_WITH_REAL_ID_ONLY"
 *     responses:
 *       200:
 *         description: Payment verified and pending order finalized; fulfillment processing started
 *       202:
 *         description: Order finalized; shipment fulfillment is queued or pending
 *       400:
 *         description: Bad request
 *       401:
 *         description: Unauthorized
 *       409:
 *         description: >
 *           Payment already used or checkout no longer valid. Only PAYMENT_REFUNDED
 *           confirms a successful full refund. An unconfirmed refund also returns
 *           409 without this code.
 *       500:
 *         description: Internal server error
 */

/**
 * @swagger
 * /api/order/{id}:
 *   get:
 *     summary: Get a single order for the authenticated user
 *     tags: [Order]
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
 *         description: Order fetched successfully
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
 *                     order:
 *                       $ref: '#/components/schemas/ClientOrder'
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Order not found
 *       500:
 *         description: Internal server error
 */
router.get('/:id', authMiddleware, getMyOrderById);

export default router;
