// See docs/reported-listing-deletion.md for local emulator setup.
const assert = require('node:assert/strict');
assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
process.env.FIREBASE_PROJECT_ID = 'demo-cherry-' + Date.now();
assert.match(
  process.env.FIREBASE_STORAGE_EMULATOR_HOST || '',
  /^127\.0\.0\.1:\d+$/,
);
process.env.FIREBASE_STORAGE_BUCKET =
  process.env.FIREBASE_PROJECT_ID + '.appspot.com';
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

const {
  ListingCleanup,
} = require('../src/modules/products/services/ListingCleanup');
const {
  UserRepository,
} = require('../src/modules/auth/repositories/UserRepository');
const { threeMonthsAfter } = require('../src/modules/reports/model/Report');
const products = new ProductRepository(db);
const reports = new ReportRepository(db);
const bucket = require('firebase-admin/storage').getStorage().bucket();
const jobs = new ListingCleanup(db);
const service = new ProductService(products, null, null, null, null, bucket);
const listing = {
  name: 'Test shoes',
  userId: 'owner',
  status: 'active',
  number: 1,
  product_images: [],
};
const reportInput = {
  reporterId: 'user',
  reason: 'Test',
  message: 'Private text',
  targetType: 'product',
};
const createReport = (targetId) => reports.create({ ...reportInput, targetId });
const remove = (id) => service.deleteProduct(id, 'owner');
const exists = async (ref) => (await ref.get()).exists;
const save = (file, text) =>
  file.save(Buffer.from(text), {
    resumable: false,
    metadata: { contentType: 'image/jpeg' },
  });
const later = () => new Date(Date.now() + 600000);

async function test() {
  const ref = await db.collection('products').add(listing);
  const id = ref.id;
  const first = await createReport(id);
  const second = await createReport(id);
  await reports.updateStatus(second.id, 'reviewing', 'admin', 'Private note');
  const unrelated = [];
  for (const targetType of ['user', 'charity'])
    unrelated.push(
      await reports.create({ ...reportInput, targetType, targetId: id }),
    );
  const closed = await createReport(id);
  await reports.updateStatus(closed.id, 'rejected', 'admin');
  const before = await reports.getById(closed.id);
  await assert.rejects(service.deleteProduct(id, 'other'), {
    code: 'LISTING_NOT_OWNER',
  });
  const review = { code: 'LISTING_REVIEW_REQUIRED' };
  const sales = { code: 'LISTING_HAS_SALES' };
  for (const flag of [
    'retentionHold',
    'hidden',
    'isHidden',
    'moderationHidden',
    'hiddenAt',
    'removedAt',
    'deletedAt',
  ]) {
    await ref.update({ [flag]: true });
    await assert.rejects(remove(id), review);
    await ref.set(listing);
  }
  for (const patch of [{ status: 'sold' }, { hasSales: true }]) {
    await ref.update(patch);
    await assert.rejects(remove(id), sales);
    await ref.set(listing);
  }
  const order = await db
    .collection('orders')
    .add({ productId: id, paymentStatus: 'succeeded' });
  await assert.rejects(remove(id), sales);
  await order.set({
    productId: id,
    status: 'pending_payment',
    reservationActive: true,
    paymentExpiresAt: later(),
  });
  await assert.rejects(remove(id), { code: 'LISTING_PAYMENT_PENDING' });
  await order.delete();
  const held = db.doc('reports/' + first.id);
  await held.update({ retentionHold: true });
  await assert.rejects(remove(id), review);
  await held.update({ retentionHold: false, status: 'unknown' });
  await assert.rejects(remove(id), review);
  await held.update({ status: 'open' });
  assert.equal((await reports.getById(second.id)).adminNote, 'Private note');
  await ref.update({ status: 'unlisted' });
  assert.equal(await remove(id), true);
  assert.equal(await products.getById(id), null);
  assert.equal((await products.getByUserId('owner')).length, 0);
  await assert.rejects(remove(id), { code: 'LISTING_NOT_FOUND' });
  await assert.rejects(createReport(id), { code: 'LISTING_NOT_FOUND' });
  assert.deepEqual(await reports.getById(closed.id), before);
  for (const r of unrelated) assert.deepEqual(await reports.getById(r.id), r);
  for (const r of [first, second]) {
    const { report, listing: detail } = await reports.detail(r.id);
    assert.deepEqual(
      Object.keys(report).sort(),
      [
        'id',
        'targetId',
        'targetType',
        'status',
        'reason',
        'resolution',
        'createdAt',
        'updatedAt',
        'resolvedAt',
        'purgeAt',
      ].sort(),
    );
    assert.equal(report.status, 'resolved');
    assert.equal(report.resolution, 'removed_by_seller');
    assert.equal(report.reason, 'Removed by seller');
    assert.deepEqual(detail, {
      state: 'deleted',
      removedAt: report.resolvedAt,
    });
    assert.equal(await reports.photo(r.id, 0), null);
    await assert.rejects(reports.updateStatus(r.id, 'reviewing', 'admin'), {
      code: 'REPORT_CLOSED',
    });
    await assert.rejects(
      reports.updateStatus(r.id, 'resolved', 'admin', 'note', {
        updatedAt: r.updatedAt.toISOString(),
      }),
      { code: 'REPORT_CLOSED' },
    );
    assert.deepEqual(report.purgeAt, threeMonthsAfter(report.resolvedAt));
  }
  const page = await reports.list({ limit: 50, status: 'resolved' });
  assert.equal(
    page.reports.find((r) => r.id === first.id).listing.state,
    'deleted',
  );
  const limit = (await reports.getById(first.id)).purgeAt;
  await jobs.expireReports(new Date(limit.getTime() - 1));
  assert.ok(await exists(held));
  await held.update({ retentionHold: true });
  await jobs.expireReports(limit);
  assert.ok(await exists(held));
  assert.equal(await reports.getById(second.id), null);
  await held.update({ retentionHold: false });
  await jobs.expireReports((await reports.getById(first.id)).purgeAt);
  assert.ok(!(await exists(held)));
  console.log(
    'Passed deletion guards, multiple reports, unrelated targets, stale actions, holds and expiry',
  );

  const active = await db.collection('products').add(listing);
  const live = await createReport(active.id);
  await reports.updateStatus(live.id, 'reviewing', 'admin');
  await assert.rejects(
    reports.updateStatus(live.id, 'resolved', 'admin', undefined, {
      updatedAt: new Date(0).toISOString(),
    }),
    { code: 'REPORT_CHANGED' },
  );
  await active.update({ retentionHold: true });
  const decision = await reports.updateStatus(live.id, 'resolved', 'admin');
  assert.equal(decision.message, live.message);
  await active.update({ retentionHold: false });
  await reports.updateStatus(live.id, 'open', 'admin');
  await jobs.expireReports(decision.purgeAt);
  assert.equal((await reports.getById(live.id)).status, 'open');
  const resolved = await reports.updateStatus(live.id, 'resolved', 'admin');
  assert.equal(resolved.reporterId, undefined);
  assert.equal(resolved.message, undefined);
  const edited = await reports.updateStatus(
    live.id,
    'resolved',
    'admin',
    'Final note',
  );
  assert.deepEqual(edited.purgeAt, resolved.purgeAt);
  await jobs.expireReports(edited.purgeAt);
  assert.equal(await reports.getById(live.id), null);
  console.log(
    'Passed manual closure, concurrent edit protection, reopening and expiry',
  );

  const path = 'products/owner/test.jpg';
  const original = bucket.file(path);
  await save(original, 'original');
  const url =
    'https://firebasestorage.googleapis.com/v0/b/' +
    bucket.name +
    '/o/' +
    encodeURIComponent(path) +
    '?token=abc';
  const alias = 'gs://' + bucket.name + '/' + path;
  const item = { ...listing, product_images: [url, alias] };
  const other = await db.collection('products').add(item);
  const shared = await db
    .collection('products')
    .add({ ...listing, product_images: [alias] });
  const reported = await createReport(other.id);
  assert.equal(
    (await reports.photo(reported.id, 0)).bytes.toString(),
    'original',
  );
  await remove(other.id);
  assert.equal(await reports.photo(reported.id, 0), null);
  assert.deepEqual(
    (await db.doc('listing_cleanup/' + other.id).get()).get('paths'),
    [path],
  );
  await jobs.runDue(later());
  assert.ok((await original.exists())[0]);
  const like = await db.collection('user_likes').add({ productId: shared.id });
  await remove(shared.id);
  const task = db.doc('listing_cleanup/' + shared.id);
  await assert.rejects(products.create(item), {
    code: 'LISTING_MEDIA_PENDING',
  });
  await assert.rejects(
    products.update(active.id, { product_images: [url] }, 'owner'),
    { code: 'LISTING_MEDIA_PENDING' },
  );
  const failing = new ListingCleanup(db, () => {
    throw Error('Simulated outage');
  });
  await failing.runDue();
  assert.ok(await exists(task));
  // A failed likes read must also leave a retry, without changing the DELETE result.
  const faultyDb = {
    collection(name) {
      if (name === 'user_likes') throw Error('Simulated likes outage');
      return db.collection(name);
    },
  };
  await new ListingCleanup(faultyDb).runDue(later());
  assert.ok(await exists(task));
  assert.ok(await exists(like));
  await jobs.runDue(new Date(Date.now() + 1200000));
  assert.ok(!(await exists(task)));
  assert.ok(!(await exists(like)));
  assert.ok(!(await original.exists())[0]);
  console.log(
    'Passed shared photo, aliases, pending references, unreported deletion, failure and retry',
  );

  await save(original, 'reused');
  const replacement = await products.create(item);
  await remove(replacement.id);
  await save(original, 'replacement');
  await jobs.runDue(later());
  assert.equal((await original.download())[0].toString(), 'replacement');
  const last = await products.create(item);
  const finalReport = await createReport(last.id);
  await remove(last.id);
  await new UserRepository(bucket).deleteAccountData('owner');
  await jobs.runDue(later());
  assert.ok(!(await exists(db.doc('listing_cleanup/' + last.id))));
  assert.equal(
    (await reports.getById(finalReport.id)).resolution,
    'removed_by_seller',
  );
  console.log('Passed replacement and account removal after deletion');

  // Held reports cannot starve later eligible cases.
  const batch = db.batch();
  for (let i = 0; i < 26; i++) {
    batch.set(db.doc('reports/expiry-' + i), {
      targetType: 'product',
      targetId: last.id,
      status: 'resolved',
      retentionHold: i < 25,
      purgeAt: new Date(i),
    });
  }
  await batch.commit();
  await jobs.expireReports();
  assert.ok(await exists(db.doc('reports/expiry-0')));
  assert.ok(!(await exists(db.doc('reports/expiry-25'))));
  console.log('Passed expiry behind 25 held cases');

  const race = await db.collection('products').add(listing);
  const [created, deleted] = await Promise.allSettled([
    createReport(race.id),
    remove(race.id),
  ]);
  assert.equal(deleted.status, 'fulfilled');
  if (created.status === 'rejected')
    assert.equal(created.reason.code, 'LISTING_NOT_FOUND');
  else
    assert.equal(
      (await reports.getById(created.value.id)).resolution,
      'removed_by_seller',
    );
  console.log('Passed concurrent report and deletion');
}
test()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => db.terminate());
