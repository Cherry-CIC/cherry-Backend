// Integration cases use a disposable Firestore emulator only. Set
// FIRESTORE_EMULATOR_HOST=127.0.0.1:<port> to include them in the Jest run.
jest.mock('../../../shared/config/firebaseConfig', () => {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  if (host && !/^127\.0\.0\.1:[1-9]\d{0,4}$/.test(host))
    throw new Error('Local emulator required');
  const { Firestore } = jest.requireActual('firebase-admin/firestore');
  return {
    firestore: host
      ? new Firestore({ projectId: 'demo-charity-profiles', host, ssl: false })
      : undefined,
    admin: {
      auth: () => ({ verifyIdToken: async (uid: string) => ({ uid }) }),
      messaging: () => ({}),
    },
  };
});

import { randomUUID } from 'crypto';
import express from 'express';
import request from 'supertest';
import { firestore as db } from '../../../shared/config/firebaseConfig';
import { UserRepository } from '../../auth/repositories/UserRepository';
import { UserBlockRepository } from '../../blocks/repositories/UserBlockRepository';
import { CharityBlockRepository } from '../../blocks/repositories/CharityBlockRepository';
import { PushNotificationService } from '../../notifications/services/PushNotificationService';
import {
  CreatePendingOrderInput,
  OrderRepository,
} from '../../order/repositories/OrderRepository';
import routes from '../routes/charityRequestRoutes';

const app = express().use(express.json()).use(routes);
const previous = process.env.CHARITY_REQUESTS_ENABLED;
const buyer = randomUUID();
const seller = randomUUID();
const other = randomUUID();
const productId = randomUUID();
const original = randomUUID();
const alternative = randomUUID();
const windowMs = 72 * 60 * 60 * 1000;
const auth = (uid: string) => ({ Authorization: 'Bearer ' + uid });
const ask = (uid: string = buyer, requestedCharityId: string = alternative) =>
  request(app).post('/').set(auth(uid)).send({ productId, requestedCharityId });
const choose = (uid: string, id: string, action: string) =>
  request(app)
    .patch('/' + id)
    .set(auth(uid))
    .send({ action });
const toggle = (value: unknown) =>
  request(app)
    .patch('/preferences')
    .set(auth(seller))
    .send({ openToOtherCharities: value });
const state = (uid: string = buyer) =>
  request(app).get('/').query({ productId }).set(auth(uid)).expect(200);
const lookup = (uid: string, id: string) =>
  request(app)
    .get('/' + id)
    .set(auth(uid));

beforeEach(() => {
  process.env.CHARITY_REQUESTS_ENABLED = 'true';
});
afterEach(() => {
  jest.restoreAllMocks();
  if (previous === undefined) delete process.env.CHARITY_REQUESTS_ENABLED;
  else process.env.CHARITY_REQUESTS_ENABLED = previous;
});

it('is unavailable unless explicitly enabled', async () => {
  delete process.env.CHARITY_REQUESTS_ENABLED;
  await ask().expect(404);
  await toggle(true).expect(404);
});

it('requires authentication and rejects malformed IDs and settings before any database access', async () => {
  await request(app).get('/preferences').expect(401);
  await request(app)
    .post('/')
    .send({ productId, requestedCharityId: alternative })
    .expect(401);
  await ask(buyer, 'invalid/path/doc').expect(400);
  await toggle('true').expect(400);
  await choose(seller, 'invalid', 'approve').expect(400);
  await choose(seller, randomUUID(), 'accept').expect(400);
});

const integration = db ? describe : describe.skip;
integration('charity requests with Firestore', () => {
  jest.setTimeout(30000);
  const listing = () => db.collection('products').doc(productId);
  const slots = () =>
    db.collection('charity_requests').where('productId', '==', productId);
  const inbox = () =>
    db.collection('notifications').where('data.productId', '==', productId);
  const record = async () => (await slots().get()).docs[0].ref;
  const orders = new OrderRepository();
  const checkout = (charityRequestId: string, userId: string = buyer) =>
    orders.createPendingOrder(randomUUID(), {
      userId,
      sellerId: seller,
      productId,
      productAmount: 800,
      charityId: original,
      charityRequestId,
    } as CreatePendingOrderInput);

  beforeEach(async () => {
    await Promise.all([
      db.collection('users').doc(seller).set({ id: seller }),
      db.collection('users').doc(buyer).set({ id: buyer }),
      db.collection('users').doc(other).set({ id: other }),
      db.collection('charities').doc(original).set({ name: 'Original' }),
      db
        .collection('charities')
        .doc(alternative)
        .set({ name: 'Alternative', privateValue: 'omit' }),
      listing().set({
        userId: seller,
        charityId: original,
        number: 2,
        price: 8,
        status: 'active',
      }),
    ]);
    await toggle(true).expect(200);
  });
  afterEach(async () => {
    for (const query of [
      slots(),
      inbox(),
      db.collection('orders').where('productId', '==', productId),
    ]) {
      await Promise.all(
        (await query.get()).docs.map((doc) => doc.ref.delete()),
      );
    }
  });
  afterAll(async () => {
    await db.terminate();
  });

  it('defaults off, does not trust buyer or seller fields and isolates participants', async () => {
    const pref = await request(app)
      .get('/preferences')
      .set(auth(other))
      .expect(200);
    expect(pref.body.data.openToOtherCharities).toBe(false);
    await toggle(false).expect(200);
    expect((await state()).body.data.available).toBe(false);
    await ask().expect(409);
    await toggle(true).expect(200);
    expect((await state()).body.data.available).toBe(true);
    const result = await request(app)
      .post('/')
      .set(auth(buyer))
      .send({
        buyerId: other,
        sellerId: other,
        productId,
        requestedCharityId: alternative,
        status: 'approved',
      })
      .expect(201);
    const { id, createdAt, expiresAt } = result.body.data;
    expect(Date.parse(expiresAt) - Date.parse(createdAt)).toBe(windowMs);
    expect(result.body.data).toEqual({
      id,
      productId,
      originalCharityId: original,
      requestedCharityId: alternative,
      status: 'pending',
      createdAt,
      expiresAt,
    });
    expect(result.headers['cache-control']).toContain('no-store');
    await lookup(other, id).expect(404);
    await choose(buyer, id, 'approve').expect(404);
    await choose(seller, id, 'withdraw').expect(404);
    await choose(other, id, 'decline').expect(404);
    expect((await state(other)).body.data.request).toBeNull();
    const inboxItem = (await inbox().get()).docs[0].data();
    expect(inboxItem).toMatchObject({
      userId: seller,
      data: { charityRequestId: id },
    });
    expect(JSON.stringify(inboxItem)).not.toContain('privateValue');
    await expect(checkout(id)).rejects.toThrow(/unavailable/);
    await choose(seller, id, 'decline').expect(200);
    await choose(seller, id, 'approve').expect(409);
    await ask().expect(409);
    expect((await inbox().get()).size).toBe(2);
  });

  it('keeps the inbox entry if push fails and prevents duplicate requests or conflicting decisions', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest
      .spyOn(PushNotificationService.prototype, 'deliverStored')
      .mockRejectedValue(new Error('offline'));
    const results = await Promise.all([ask(), ask()]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await inbox().get()).size).toBe(1);
    const id = results.find((r) => r.status === 201)!.body.data.id;
    const race = await Promise.all([
      choose(seller, id, 'approve'),
      choose(buyer, id, 'withdraw'),
    ]);
    expect(race.some((r) => r.status === 200)).toBe(true);
    expect((await lookup(buyer, id)).body.data.status).toBe('withdrawn');
    await expect(checkout(id)).rejects.toThrow(/unavailable/);
    expect((await listing().get()).data()).toMatchObject({
      number: 2,
      charityId: original,
    });
  });

  it('rejects the same charity, missing charities, self, hidden, blocked and suspended accounts', async () => {
    await ask(seller).expect(409);
    await ask(buyer, original).expect(409);
    await ask(buyer, randomUUID()).expect(409);
    await db.collection('charities').doc(alternative).update({ active: false });
    await ask().expect(409);
    await db.collection('charities').doc(alternative).update({ active: true });
    await listing().update({ hidden: true });
    await ask().expect(409);
    await listing().update({ hidden: false });
    const blocks = new UserBlockRepository();
    await blocks.block(seller, buyer);
    await ask().expect(409);
    await blocks.unblock(seller, buyer);
    const charities = new CharityBlockRepository();
    await charities.block(buyer, alternative);
    await ask().expect(409);
    await charities.unblock(buyer, alternative);
    const suspended = await db
      .collection('users')
      .add({ id: buyer, status: 'suspended' });
    await ask().expect(409);
    await suspended.delete();
    expect((await inbox().get()).empty).toBe(true);
  });

  it('expires each window, rejects replaced IDs and never restores approval after opt-out', async () => {
    const first = (await ask().expect(201)).body.data.id;
    const ref = await record();
    await ref.update({ expiresAt: new Date(0) });
    await choose(seller, first, 'approve').expect(409);
    const next = (await ask().expect(201)).body.data.id;
    await lookup(seller, first).expect(404);
    const before = Date.now();
    const accepted = (await choose(seller, next, 'approve').expect(200)).body
      .data;
    expect(Date.parse(accepted.expiresAt)).toBeGreaterThanOrEqual(
      before + windowMs,
    );
    await expect(checkout(first)).rejects.toThrow(/unavailable/);
    await toggle(true).expect(200);
    expect((await state()).body.data.request.status).toBe('approved');
    await toggle(false).expect(200);
    await toggle(true).expect(200);
    await expect(checkout(next)).rejects.toThrow(/unavailable/);
    await ref.update({ expiresAt: new Date(0) });
    const third = (await ask().expect(201)).body.data.id;
    await choose(seller, third, 'approve').expect(200);
    await ref.update({ expiresAt: new Date(0) });
    await expect(checkout(third)).rejects.toThrow(/unavailable/);
  });

  it('locks one approval to one order, even with multiple units, and only retries unpaid attempts', async () => {
    const id = (await ask().expect(201)).body.data.id;
    await choose(seller, id, 'approve').expect(200);
    await expect(checkout(id, other)).rejects.toThrow(/unavailable/);
    await listing().update({ charityId: alternative });
    await expect(checkout(id)).rejects.toThrow(/unavailable/);
    await listing().update({ charityId: original });
    delete process.env.CHARITY_REQUESTS_ENABLED;
    await expect(checkout(id)).rejects.toThrow(/unavailable/);
    process.env.CHARITY_REQUESTS_ENABLED = 'true';
    const attempts = await Promise.allSettled([checkout(id), checkout(id)]);
    expect(attempts.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const order = (
      await db.collection('orders').where('charityRequestId', '==', id).get()
    ).docs[0];
    expect(order.data()).toMatchObject({
      charityId: alternative,
      originalCharityId: original,
    });
    await choose(buyer, id, 'withdraw').expect(409);
    await orders.releasePendingOrder(order.id);
    const retry = await checkout(id);
    await db
      .collection('orders')
      .doc(retry.id)
      .update({ status: 'paid', paymentStatus: 'succeeded' });
    await expect(checkout(id)).rejects.toThrow(/unavailable/);
    expect((await lookup(buyer, id)).body.data.status).toBe('completed');
    await db
      .collection('orders')
      .doc(retry.id)
      .update({ paymentStatus: 'refunded' });
    await expect(checkout(id)).rejects.toThrow(/unavailable/);
    expect((await lookup(buyer, id)).body.data.status).toBe('closed');
    expect((await listing().get()).data()?.charityId).toBe(original);
  });

  it('removes both sides of a deleted account’s requests and the seller setting', async () => {
    await ask().expect(201);
    const another = await db
      .collection('charity_requests')
      .add({ buyerId: seller, sellerId: other });
    const bucket = { getFiles: async () => [[]] as [never[]] };
    await new UserRepository(bucket).deleteAccountData(seller);
    expect((await slots().get()).empty).toBe(true);
    expect((await another.get()).exists).toBe(false);
    expect(
      (await db.collection('charity_request_preferences').doc(seller).get())
        .exists,
    ).toBe(false);
    await toggle(true).expect(409);
  });
});
