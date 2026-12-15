// FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 node scripts/test-reported-deletion.js
const assert = require('node:assert/strict');
assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
process.env.FIREBASE_PROJECT_ID = 'demo-cherry-deletion';
process.env.FIREBASE_API_KEY = 'demo-key';
process.env.NODE_ENV = 'production';
require('ts-node/register/transpile-only');
const { firestore: db } = require('../src/shared/config/firebaseConfig');
const {
  ProductRepository,
} = require('../src/modules/products/repositories/ProductRepository');
const {
  ProductService,
} = require('../src/modules/products/services/ProductService');
const {
  ReportRepository,
} = require('../src/modules/reports/repositories/ReportRepository');

async function test() {
  const products = new ProductRepository(db);
  const reports = new ReportRepository(db);
  const removed = [];
  const bucket = {
    name: 'demo.appspot.com',
    file: (path) => ({ delete: async () => removed.push(path) }),
  };
  const service = new ProductService(products, null, null, null, null, bucket);
  for (const statuses of [
    ['open'],
    ['open', 'open'],
    ['reviewing'],
    ['resolved', 'rejected'],
    [],
  ]) {
    const ref = db.collection('products').doc();
    const id = ref.id;
    const path = 'products/owner/' + id + '.jpg';
    const listing = {
      name: 'Test shoes',
      userId: 'owner',
      status: 'active',
      number: 1,
      product_images: [
        'https://firebasestorage.googleapis.com/v0/b/demo.appspot.com/o/' +
          encodeURIComponent(path) +
          '?alt=media',
      ],
    };
    await ref.set(listing);
    const like = db.doc('user_likes/' + id);
    await like.set({ productId: id });
    const cases = [];
    for (const status of statuses) {
      const report = db.collection('reports').doc();
      await report.set({
        targetType: 'product',
        targetId: id,
        status,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      cases.push(report);
    }
    await assert.rejects(service.deleteProduct(id, 'other'), {
      code: 'LISTING_NOT_OWNER',
    });
    for (const flag of ['retentionHold', 'hidden', 'hasSales']) {
      await ref.update({ [flag]: true });
      await assert.rejects(service.deleteProduct(id, 'owner'), {
        code:
          flag === 'hasSales' ? 'LISTING_HAS_SALES' : 'LISTING_REVIEW_REQUIRED',
      });
      await ref.set(listing);
    }
    const order = db.collection('orders').doc();
    await order.set({
      productId: id,
      status: 'pending_payment',
      reservationActive: true,
      paymentExpiresAt: new Date(Date.now() + 60000),
    });
    await assert.rejects(service.deleteProduct(id, 'owner'), {
      code: 'LISTING_PAYMENT_PENDING',
    });
    await order.delete();
    assert.equal((await ref.get()).exists, true);
    assert.equal(removed.includes(path), false);
    assert.equal(await service.deleteProduct(id, 'owner'), true);
    assert.equal(await products.getById(id), null);
    assert.equal(
      (await products.getByUserId('owner')).some((p) => p.id === id),
      false,
    );
    assert.equal((await like.get()).exists, false);
    const evidence = await db.doc('reported_listing_evidence/' + id).get();
    const retained = statuses.some((s) => ['open', 'reviewing'].includes(s));
    assert.equal(evidence.exists, retained);
    assert.equal(removed.includes(path), !retained);
    if (retained) {
      assert.deepEqual(evidence.get('listing'), {
        name: listing.name,
        userId: listing.userId,
        product_images: listing.product_images,
      });
      for (const report of cases) {
        assert.equal((await report.get()).get('status'), statuses[0]);
        await reports.updateStatus(report.id, 'reviewing', 'admin');
        await reports.updateStatus(report.id, 'resolved', 'admin');
        assert.equal((await report.get()).get('status'), 'resolved');
      }
      await assert.rejects(
        reports.create({
          targetType: 'product',
          targetId: id,
          reporterId: 'other',
          reason: 'test',
        }),
        { code: 'LISTING_NOT_FOUND' },
      );
    }
    console.log('Passed', statuses);
  }
}
test()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => db.terminate());
