import { Request, RequestHandler, Router } from 'express';
import Joi from 'joi';
import { authMiddleware } from '../../../shared/middleware/authMiddleWare';
import { validateRequest } from '../../../shared/middleware/validateRequest';
import { ResponseHandler } from '../../../shared/utils/responseHandler';
import { PushNotificationService } from '../../notifications/services/PushNotificationService';
import {
  byId,
  decide,
  forProduct,
  preference,
  requestChange,
  RequestError,
  requestsEnabled,
  validId,
} from '../repositories/charityRequests';

const router = Router();
const documentId = Joi.string()
  .custom((value, helpers) =>
    validId(value) ? value : helpers.error('any.invalid'),
  )
  .required();
const requestId = validateRequest(
  Joi.object({ id: Joi.string().uuid({ version: 'uuidv4' }).required() }),
  'params',
);

router.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  if (!requestsEnabled()) {
    ResponseHandler.notFound(res);
    return;
  }
  next();
}, authMiddleware);

function handle(
  run: (uid: string, req: Request) => Promise<unknown>,
  created = false,
): RequestHandler {
  return async (req, res) => {
    const uid = (req as Request & { user?: { uid?: string } }).user?.uid;
    if (!validId(uid)) {
      ResponseHandler.unauthorized(res);
      return;
    }
    try {
      const data = await run(uid, req);
      if (created) ResponseHandler.created(res, data);
      else ResponseHandler.success(res, data);
    } catch (error) {
      if (error instanceof RequestError) {
        if (error.status === 404) ResponseHandler.notFound(res, error.message);
        else ResponseHandler.conflict(res, error.message);
      } else {
        ResponseHandler.internalServerError(res);
      }
    }
  };
}

async function notify(result: Awaited<ReturnType<typeof requestChange>>) {
  // The inbox entry is durable. Push is best effort and only runs after commit.
  const { request, notification } = result;
  try {
    await new PushNotificationService().deliverStored(
      notification.id,
      notification,
    );
  } catch {
    console.warn('Charity request push failed', notification.id);
  }
  return request;
}

router.get(
  '/preferences',
  handle((uid) => preference(uid)),
);
router.patch(
  '/preferences',
  validateRequest(
    Joi.object({
      openToOtherCharities: Joi.boolean().strict().required(),
    }).required(),
  ),
  handle((uid, req) => preference(uid, req.body.openToOtherCharities)),
);
router.get(
  '/',
  validateRequest(Joi.object({ productId: documentId }), 'query'),
  handle((uid, req) => forProduct(uid, req.query.productId as string)),
);
router.post(
  '/',
  validateRequest(
    Joi.object({
      productId: documentId,
      requestedCharityId: documentId,
    }).required(),
  ),
  handle(
    async (uid, req) =>
      notify(
        await requestChange(
          uid,
          req.body.productId,
          req.body.requestedCharityId,
        ),
      ),
    true,
  ),
);
router.get(
  '/:id',
  requestId,
  handle((uid, req) => byId(uid, String(req.params.id))),
);
router.patch(
  '/:id',
  requestId,
  validateRequest(
    Joi.object({
      action: Joi.string().valid('approve', 'decline', 'withdraw').required(),
    }).required(),
  ),
  handle(async (uid, req) =>
    notify(await decide(uid, String(req.params.id), req.body.action)),
  ),
);

export default router;

/**
 * @swagger
 * tags:
 *   name: Charity requests
 *   description: Signed-in users only. Returns 404 while disabled. Requests never reserve stock or trigger payment.
 * components:
 *   schemas:
 *     CharityPreference:
 *       type: object
 *       required: [openToOtherCharities]
 *       properties:
 *         openToOtherCharities: { type: boolean, default: false }
 *     CharityRequest:
 *       type: object
 *       required: [id, productId, originalCharityId, requestedCharityId, status, createdAt, expiresAt]
 *       properties:
 *         id: { type: string, format: uuid }
 *         productId: { type: string }
 *         originalCharityId: { type: string }
 *         requestedCharityId: { type: string }
 *         status: { type: string, enum: [pending, approved, declined, withdrawn, expired, closed, checking_out, completed] }
 *         createdAt: { type: string, format: date-time }
 *         expiresAt: { type: string, format: date-time }
 *   responses:
 *     CharityRequestResult:
 *       description: Current request. Only the buyer and seller can see it.
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               data: { $ref: '#/components/schemas/CharityRequest' }
 *     CharityPreferenceResult:
 *       description: Account-wide preference for existing and future listings
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               data: { $ref: '#/components/schemas/CharityPreference' }
 * /api/charity-requests/preferences:
 *   get:
 *     tags: [Charity requests]
 *     summary: Read my seller preference
 *     responses:
 *       200: { $ref: '#/components/responses/CharityPreferenceResult' }
 *       401: { description: Sign in required }
 *   patch:
 *     tags: [Charity requests]
 *     summary: Switch requests on or off for all my listings
 *     description: Switching off permanently invalidates outstanding requests and unused approvals. Existing checkouts keep their recipient.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/CharityPreference' }
 *     responses:
 *       200: { $ref: '#/components/responses/CharityPreferenceResult' }
 *       400: { description: Invalid preference }
 *       401: { description: Sign in required }
 *       409: { description: Account unavailable }
 * /api/charity-requests:
 *   get:
 *     tags: [Charity requests]
 *     summary: Check whether I can request a change and see my current request for this listing
 *     parameters:
 *       - { in: query, name: productId, required: true, schema: { type: string } }
 *     responses:
 *       200:
 *         description: Use data.available to show the request option. Never infer approval from availability.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: object
 *                   properties:
 *                     available: { type: boolean }
 *                     request:
 *                       nullable: true
 *                       allOf: [{ $ref: '#/components/schemas/CharityRequest' }]
 *       400: { description: Invalid product ID }
 *       401: { description: Sign in required }
 *   post:
 *     tags: [Charity requests]
 *     summary: Ask the seller to approve a different charity for my purchase
 *     description: One request per buyer and listing per 72-hour window, including after withdrawal or decline.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [productId, requestedCharityId]
 *             properties:
 *               productId: { type: string }
 *               requestedCharityId: { type: string }
 *     responses:
 *       201: { $ref: '#/components/responses/CharityRequestResult' }
 *       400: { description: Invalid request }
 *       401: { description: Sign in required }
 *       409: { description: Unavailable or duplicate request }
 * /api/charity-requests/{id}:
 *   parameters:
 *     - { in: path, name: id, required: true, schema: { type: string, format: uuid } }
 *   get:
 *     tags: [Charity requests]
 *     summary: Open a request using the charityRequestId from an inbox notification
 *     responses:
 *       200: { $ref: '#/components/responses/CharityRequestResult' }
 *       400: { description: Invalid ID }
 *       401: { description: Sign in required }
 *       404: { description: Request not found or inaccessible }
 *   patch:
 *     tags: [Charity requests]
 *     summary: Sellers approve or decline a pending request. Buyers can withdraw before checkout.
 *     description: Approval starts a fresh 72-hour window. Pass the approved id as charityRequestId when creating a PaymentIntent.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [action]
 *             properties:
 *               action: { type: string, enum: [approve, decline, withdraw] }
 *     responses:
 *       200: { $ref: '#/components/responses/CharityRequestResult' }
 *       400: { description: Invalid input }
 *       401: { description: Sign in required }
 *       404: { description: Request not found or inaccessible }
 *       409: { description: Action no longer available }
 */
