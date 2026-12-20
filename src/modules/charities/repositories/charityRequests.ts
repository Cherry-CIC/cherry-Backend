import { createHash, randomUUID } from 'crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { firestore } from '../../../shared/config/firebaseConfig';
import { publicationPermitsDisplay } from '../../../shared/utils/publicListing';
import { CharityBlockRepository } from '../../blocks/repositories/CharityBlockRepository';
import { UserBlockRepository } from '../../blocks/repositories/UserBlockRepository';
import { NotificationRepository } from '../../notifications/repositories/NotificationRepository';
import {
  deletionBarrierId,
  RECOMMENDED_FEEDS_COLLECTION,
} from '../../products/repositories/RecommendedFeedRepository';

type Tx = FirebaseFirestore.Transaction;
type Product = FirebaseFirestore.DocumentData;
type Decision = 'approve' | 'decline' | 'withdraw';
type RequestRecord = {
  id: string;
  productId: string;
  buyerId: string;
  sellerId: string;
  originalCharityId: string;
  requestedCharityId: string;
  preferenceVersion: string;
  status: 'pending' | 'approved' | 'declined' | 'withdrawn';
  createdAt: Timestamp;
  expiresAt: Timestamp;
  orderId?: string;
};
type Status =
  RequestRecord['status'] | 'expired' | 'closed' | 'checking_out' | 'completed';

const REQUEST_WINDOW_MS = 72 * 60 * 60 * 1000;
const preferences = (uid: string) =>
  firestore.collection('charity_request_preferences').doc(uid);
const requests = () => firestore.collection('charity_requests');
export const requestsEnabled = () =>
  process.env.CHARITY_REQUESTS_ENABLED === 'true';
export const validId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value !== 'deleted_user' &&
  /^[a-zA-Z0-9_-]{1,128}$/.test(value);

// One current record per buyer and listing. A fresh public ID on replacement
// stops an old notification or checkout from acting on a different request.
function slot(buyerId: string, productId: string) {
  return requests().doc(
    createHash('sha256')
      .update(JSON.stringify([buyerId, productId]))
      .digest('hex'),
  );
}

export class RequestError extends Error {
  constructor(readonly status: 404 | 409 = 409) {
    super(
      status === 404
        ? 'Charity request not found'
        : 'This charity request is unavailable',
    );
  }
}

function view(record: RequestRecord, status: Status) {
  const {
    id,
    productId,
    originalCharityId,
    requestedCharityId,
    createdAt,
    expiresAt,
  } = record;
  return {
    id,
    productId,
    originalCharityId,
    requestedCharityId,
    status,
    createdAt: createdAt.toDate(),
    expiresAt: expiresAt.toDate(),
  };
}

async function activeUser(tx: Tx, uid: string) {
  const users = firestore.collection('users');
  const [profile, linked, deleting, barrier] = await Promise.all([
    tx.get(users.doc(uid)),
    tx.get(
      users.where('id', '==', uid).select('status', 'firebaseUid').limit(21),
    ),
    tx.get(firestore.collection('account_deletions').doc(uid)),
    tx.get(
      firestore
        .collection(RECOMMENDED_FEEDS_COLLECTION)
        .doc(deletionBarrierId(uid)),
    ),
  ]);
  // Support both users/{uid} and older generated document IDs. A duplicate
  // active profile must never hide a suspended one.
  if (
    (!profile.exists && linked.empty) ||
    linked.size > 20 ||
    deleting.exists ||
    barrier.data()?.expiresAt?.toMillis() > Date.now()
  )
    return false;
  return [profile, ...linked.docs].every((doc) => {
    const data = doc.data();
    return (
      !data ||
      (data.status !== 'suspended' &&
        (data.id === undefined || data.id === uid) &&
        (data.firebaseUid === undefined || data.firebaseUid === uid))
    );
  });
}

export function preference(uid: string, enabled?: boolean) {
  return firestore.runTransaction(async (tx) => {
    const ref = preferences(uid);
    const current = (await tx.get(ref)).data()?.openToOtherCharities === true;
    if (enabled === undefined || enabled === current)
      return { openToOtherCharities: current };
    if (!(await activeUser(tx, uid))) throw new RequestError();
    // Switching off permanently invalidates existing requests, even after re-enabling.
    tx.set(ref, { openToOtherCharities: enabled, version: randomUUID() });
    return { openToOtherCharities: enabled };
  });
}

async function eligibleCharity(tx: Tx, id: string) {
  const [doc] = await tx.getAll(firestore.collection('charities').doc(id), {
    fieldMask: [
      'name',
      'status',
      'active',
      'isActive',
      'deletedAt',
      'isDeleted',
    ],
  });
  const charity = doc.data();
  return (
    !!charity &&
    typeof charity.name === 'string' &&
    !!charity.name.trim() &&
    (charity.status === undefined || charity.status === 'active') &&
    charity.active !== false &&
    charity.isActive !== false &&
    !charity.deletedAt &&
    !charity.isDeleted
  );
}

// Recheck eligibility inside each transaction. The listing is never reassigned.
async function offer(
  tx: Tx,
  buyerId: string,
  product: Product | undefined,
  requested?: string,
) {
  if (
    !product ||
    product.status !== 'active' ||
    !publicationPermitsDisplay(product)
  )
    return null;
  const { userId: sellerId, charityId: originalCharityId } = product;
  if (
    !validId(sellerId) ||
    sellerId === buyerId ||
    !validId(originalCharityId) ||
    requested === originalCharityId ||
    (requested !== undefined && !validId(requested))
  )
    return null;

  const pref = (await tx.get(preferences(sellerId))).data();
  if (pref?.openToOtherCharities !== true || !pref.version) return null;

  const users = new UserBlockRepository();
  const charities = new CharityBlockRepository();
  const eligibility = [
    activeUser(tx, buyerId),
    activeUser(tx, sellerId),
    eligibleCharity(tx, originalCharityId),
  ];
  const blocks = [
    users.isBlocked(buyerId, sellerId, tx),
    users.isBlocked(sellerId, buyerId, tx),
    charities.isBlocked(buyerId, originalCharityId, tx),
  ];
  if (requested) {
    eligibility.push(eligibleCharity(tx, requested));
    blocks.push(
      charities.isBlocked(buyerId, requested, tx),
      charities.isBlocked(sellerId, requested, tx),
    );
  }
  const [eligible, blocked] = await Promise.all([
    Promise.all(eligibility),
    Promise.all(blocks),
  ]);
  if (!eligible.every(Boolean) || blocked.some(Boolean)) return null;
  return {
    sellerId,
    originalCharityId,
    preferenceVersion: pref.version as string,
  };
}

async function statusOf(
  tx: Tx,
  record: RequestRecord,
  product: Product | undefined,
): Promise<Status> {
  if (record.status === 'withdrawn' || record.status === 'declined')
    return record.status;
  if (record.orderId) {
    const order = (
      await tx.get(firestore.collection('orders').doc(record.orderId))
    ).data();
    if (!order || order.charityRequestId !== record.id) return 'closed';
    if (order.paymentStatus === 'refunded') return 'closed';
    if (order.paidAt || order.paymentStatus === 'succeeded') return 'completed';
    // Only an unpaid, released or timed-out reservation may be retried.
    if (order.status === 'pending_payment') {
      if (!order.paymentExpiresAt) return 'closed';
      if (order.paymentExpiresAt.toMillis() > Date.now()) return 'checking_out';
    } else if (!['cancelled', 'failed', 'expired'].includes(order.status))
      return 'closed';
  }
  if (!validId(record.requestedCharityId)) return 'closed';
  if (record.expiresAt.toMillis() <= Date.now()) return 'expired';
  const current = await offer(
    tx,
    record.buyerId,
    product,
    record.requestedCharityId,
  );
  if (
    !current ||
    current.sellerId !== record.sellerId ||
    current.originalCharityId !== record.originalCharityId ||
    current.preferenceVersion !== record.preferenceVersion
  )
    return 'closed';
  // The window may have elapsed during the reads above.
  return record.expiresAt.toMillis() <= Date.now() ? 'expired' : record.status;
}

export function forProduct(buyerId: string, productId: string) {
  return firestore.runTransaction(async (tx) => {
    const [listing, snapshot] = await Promise.all([
      tx.get(firestore.collection('products').doc(productId)),
      tx.get(slot(buyerId, productId)),
    ]);
    const record = snapshot.data() as RequestRecord | undefined;
    if (record) {
      const status = await statusOf(tx, record, listing.data());
      if (
        status === 'checking_out' ||
        record.expiresAt.toMillis() > Date.now()
      ) {
        return { available: false, request: view(record, status) };
      }
    }
    return {
      available: !!(await offer(tx, buyerId, listing.data())),
      request: null,
    };
  });
}

async function find(tx: Tx, uid: string, id: string) {
  const query = await tx.get(requests().where('id', '==', id).limit(1));
  const record = query.docs[0]?.data() as RequestRecord | undefined;
  if (!record || (uid !== record.buyerId && uid !== record.sellerId))
    throw new RequestError(404);
  const listing = await tx.get(
    firestore.collection('products').doc(record.productId),
  );
  return {
    ref: query.docs[0].ref,
    record,
    status: await statusOf(tx, record, listing.data()),
  };
}

export function byId(uid: string, id: string) {
  return firestore.runTransaction(async (tx) => {
    const { record, status } = await find(tx, uid, id);
    return view(record, status);
  });
}

async function save(
  tx: Tx,
  ref: FirebaseFirestore.DocumentReference,
  record: RequestRecord,
) {
  const { status, id, productId } = record;
  const body = {
    pending: 'A buyer has asked to support a different charity for your item.',
    approved:
      'The seller approved your charity request. The item is not reserved.',
    declined: 'The seller declined your charity request.',
    withdrawn: 'A buyer withdrew their charity request.',
  }[status];
  tx.set(ref, record);
  const notification = await new NotificationRepository().create(
    {
      userId:
        status === 'pending' || status === 'withdrawn'
          ? record.sellerId
          : record.buyerId,
      type: 'system',
      title: 'Charity request',
      body,
      data: { charityRequestId: id, productId, status },
    },
    tx,
  );
  return { request: view(record, status), notification };
}

export function requestChange(
  buyerId: string,
  productId: string,
  requestedCharityId: string,
) {
  return firestore.runTransaction(async (tx) => {
    const ref = slot(buyerId, productId);
    const [listing, snapshot] = await Promise.all([
      tx.get(firestore.collection('products').doc(productId)),
      tx.get(ref),
    ]);
    const previous = snapshot.data() as RequestRecord | undefined;
    // Limit repeat notifications, including after a decline or withdrawal.
    if (
      previous &&
      (previous.expiresAt.toMillis() > Date.now() ||
        (await statusOf(tx, previous, listing.data())) === 'checking_out')
    )
      throw new RequestError();
    const current = await offer(
      tx,
      buyerId,
      listing.data(),
      requestedCharityId,
    );
    if (!current) throw new RequestError();
    const createdAt = Timestamp.now();
    return save(tx, ref, {
      ...current,
      id: randomUUID(),
      buyerId,
      productId,
      requestedCharityId,
      status: 'pending',
      createdAt,
      expiresAt: Timestamp.fromMillis(createdAt.toMillis() + REQUEST_WINDOW_MS),
    });
  });
}

export function decide(uid: string, id: string, action: Decision) {
  return firestore.runTransaction(async (tx) => {
    const { ref, record, status } = await find(tx, uid, id);
    const withdraw = action === 'withdraw';
    if (uid !== (withdraw ? record.buyerId : record.sellerId))
      throw new RequestError(404);
    if (status !== 'pending' && !(withdraw && status === 'approved'))
      throw new RequestError();
    record.status = withdraw
      ? 'withdrawn'
      : action === 'approve'
        ? 'approved'
        : 'declined';
    if (record.status === 'approved')
      record.expiresAt = Timestamp.fromMillis(Date.now() + REQUEST_WINDOW_MS);
    return save(tx, ref, record);
  });
}

export async function reserveCharityRequest(
  tx: Tx,
  id: string,
  input: {
    userId: string;
    productId: string;
    sellerId: string;
    charityId: string;
  },
  product: Product,
  orderId: string,
) {
  if (!requestsEnabled() || !validId(input.productId) || !validId(input.userId))
    throw new RequestError();
  const ref = slot(input.userId, input.productId);
  const record = (await tx.get(ref)).data() as RequestRecord | undefined;
  if (
    !record ||
    record.id !== id ||
    record.buyerId !== input.userId ||
    record.productId !== input.productId ||
    record.sellerId !== input.sellerId ||
    record.originalCharityId !== input.charityId ||
    (await statusOf(tx, record, product)) !== 'approved'
  )
    throw new RequestError();
  tx.update(ref, { orderId });
  return {
    originalCharityId: record.originalCharityId,
    charityId: record.requestedCharityId,
  };
}
