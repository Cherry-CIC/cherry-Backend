// See docs/reported-listing-deletion.md for local emulator setup.
const assert = require('node:assert/strict');
assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
process.env.FIREBASE_PROJECT_ID = 'demo-cherry-deletion';
assert.match(
  process.env.FIREBASE_STORAGE_EMULATOR_HOST || '',
  /^127\.0\.0\.1:\d+$/,
);
process.env.FIREBASE_STORAGE_BUCKET = 'demo-cherry-deletion.appspot.com';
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
  const bucket = require('firebase-admin/storage').getStorage().bucket();
  const {
    ListingEvidence,
  } = require('../src/modules/reports/services/ListingEvidence');
  const jobs = new ListingEvidence(db);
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
        'https://firebasestorage.googleapis.com/v0/b/demo-cherry-deletion.appspot.com/o/' +
          encodeURIComponent(path) +
          '?alt=media',
      ],
    };
    await ref.set(listing);
    const photo = bucket.file(path);
    await photo.save(Buffer.from('sample'), {
      resumable: false,
      metadata: {
        contentType: 'image/jpeg',
        metadata: { firebaseStorageDownloadTokens: 'public-token' },
      },
    });
    const like = db.doc('user_likes/' + id);
    await like.set({ productId: id });
    const cases = [];
    for (const status of statuses) {
      const report = db.collection('reports').doc();
      await report.set({
        targetType: 'product',
        targetId: id,
        reporterId: 'user',
        message: 'test message',
        reason: 'test',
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
    assert.equal((await photo.exists())[0], true);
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
    assert.equal((await photo.exists())[0], false);
    if (retained) {
      assert.deepEqual(evidence.get('listing'), {
        name: listing.name,
        userId: listing.userId,
      });
      const archive = bucket.file('report-evidence/' + id + '/0');
      assert.equal(
        (await archive.getMetadata())[0].metadata
          ?.firebaseStorageDownloadTokens,
        undefined,
      );
      assert.equal(
        (await reports.photo(cases[0].id, 0)).bytes.toString(),
        'sample',
      );
      const detail = await reports.detail(cases[0].id);
      assert.equal(detail.listing.state, 'deleted');
      assert.ok(!JSON.stringify(detail).includes('public-token'));
      for (const report of cases) {
        assert.equal((await report.get()).get('status'), statuses[0]);
        await reports.updateStatus(report.id, 'reviewing', 'admin');
        await reports.updateStatus(report.id, 'resolved', 'admin');
        assert.equal((await report.get()).get('status'), 'resolved');
        assert.equal((await report.get()).get('reporterId'), undefined);
        assert.equal((await report.get()).get('message'), undefined);
        assert.equal((await archive.exists())[0], report !== cases.at(-1));
      }
      const closed = await evidence.ref.get();
      assert.equal(closed.get('listing'), undefined);
      const deadline = closed.get('purgeAt').toDate();
      await jobs.runDue(new Date(deadline.getTime() - 1));
      assert.ok((await cases[0].get()).exists);
      await reports.updateStatus(cases[0].id, 'open', 'admin');
      await jobs.runDue(deadline);
      assert.ok((await cases[0].get()).exists);
      await reports.updateStatus(cases[0].id, 'resolved', 'admin');
      await evidence.ref.update({ retentionHold: true });
      await jobs.runDue((await evidence.ref.get()).get('purgeAt').toDate());
      assert.ok((await cases[0].get()).exists);
      await evidence.ref.update({ retentionHold: false });
      await jobs.runDue((await evidence.ref.get()).get('purgeAt').toDate());
      assert.ok(!(await cases[0].get()).exists);
      assert.ok(!(await evidence.ref.get()).exists);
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
  const ref = db.collection('products').doc();
  const path = 'products/owner/' + ref.id + '.jpg';
  const image = bucket.file(path);
  const shared = db.collection('products').doc();
  const item = {
    userId: 'owner',
    status: 'active',
    name: 'Appeal',
    product_images: ['gs://' + bucket.name + '/' + path],
  };
  await image.save(Buffer.from('appeal'), {
    resumable: false,
    metadata: { contentType: 'image/jpeg' },
  });
  await ref.set(item);
  await shared.set(item);
  const report = await reports.create({
    targetId: ref.id,
    targetType: 'product',
    reason: 'test',
    reporterId: 'user',
  });
  assert.equal((await reports.detail(report.id)).listing.state, 'live');
  await service.deleteProduct(ref.id, 'owner');
  assert.ok((await image.exists())[0]);
  const page = await reports.list({ limit: 100, targetType: 'product' });
  assert.equal(
    page.reports.find((r) => r.id === report.id).listing.state,
    'deleted',
  );
  await assert.rejects(
    reports.updateStatus(report.id, 'resolved', 'admin', undefined, false, {
      updatedAt: report.updatedAt.toISOString(),
      deleted: false,
    }),
    { code: 'REPORT_CHANGED' },
  );
  await reports.updateStatus(
    report.id,
    'resolved',
    'admin',
    'Pending appeal',
    true,
  );
  assert.equal((await reports.photo(report.id, 0)).bytes.toString(), 'appeal');
  const appeal = db.collection('reported_listing_evidence').doc(ref.id);
  const deadline = (await appeal.get()).get('purgeAt').toDate();
  await reports.updateStatus(report.id, 'resolved', 'admin', 'Note updated');
  assert.equal(
    (await appeal.get()).get('purgeAt').toMillis(),
    deadline.getTime(),
  );
  await jobs.runDue(deadline);
  assert.ok(!(await appeal.get()).exists);
  assert.ok(
    !(await bucket.file('report-evidence/' + ref.id + '/0').exists())[0],
  );
  assert.ok((await image.exists())[0]);
  console.log('Passed shared photo and appeal expiry');
  const race = db.collection('products').doc();
  await race.set({ ...item, product_images: [] });
  const [created, deleted] = await Promise.allSettled([
    reports.create({
      targetId: race.id,
      targetType: 'product',
      reason: 'test',
      reporterId: 'user',
    }),
    service.deleteProduct(race.id, 'owner'),
  ]);
  assert.equal(deleted.status, 'fulfilled');
  const archived = await db
    .collection('reported_listing_evidence')
    .doc(race.id)
    .get();
  if (created.status === 'rejected')
    assert.equal(created.reason.code, 'LISTING_NOT_FOUND');
  assert.equal(archived.exists, created.status === 'fulfilled');
  console.log('Passed concurrent report and deletion');

  // Simulate interruption after the private object was saved, before original removal.
  const retry = db.collection('products').doc();
  const retryPath = 'products/owner/' + retry.id + '.jpg';
  const old = bucket.file(retryPath);
  const archivedPhoto = bucket.file('report-evidence/' + retry.id + '/0');
  await old.save(Buffer.from('original'), {
    resumable: false,
    metadata: { contentType: 'image/jpeg' },
  });
  const [metadata] = await old.getMetadata();
  await archivedPhoto.save(Buffer.from('original'), {
    resumable: false,
    metadata: {
      contentType: 'image/jpeg',
      metadata: { originalGeneration: String(metadata.generation) },
    },
  });
  await old.save(Buffer.from('replacement'), {
    resumable: false,
    metadata: { contentType: 'image/jpeg' },
  });
  assert.notEqual((await old.getMetadata())[0].generation, metadata.generation);
  const pending = db.collection('reported_listing_evidence').doc(retry.id);
  await pending.set({
    listing: { userId: 'owner' },
    imageCount: 1,
    sources: ['gs://' + bucket.name + '/' + retryPath],
    mediaDue: new Date(0),
    removedAt: new Date(),
  });
  await jobs.runDue();
  assert.equal((await old.download())[0].toString(), 'replacement');
  assert.equal((await pending.get()).get('mediaDue'), undefined);
  console.log('Passed retry with replacement upload');
}
test()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => db.terminate());
