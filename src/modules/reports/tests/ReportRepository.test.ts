jest.mock('../../../shared/config/firebaseConfig', () => ({
  firestore: {},
}));

const mockMetadata = jest.fn();
const mockDownload = jest.fn();
jest.mock('firebase-admin/storage', () => ({
  getStorage: () => ({
    bucket: () => ({
      name: 'demo',
      file: () => ({ getMetadata: mockMetadata, download: mockDownload }),
    }),
  }),
}));

import { ReportRepository } from '../repositories/ReportRepository';

const createFixture = () => {
  const report = {
    reporterId: 'user-1',
    targetType: 'product',
    targetId: 'product-1',
    reason: 'prohibited_item',
    status: 'resolved',
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const productRef = {
    path: 'products/product-1',
    get: jest.fn().mockResolvedValue({
      data: () => ({
        userId: 'owner',
        product_images: ['gs://demo/products/owner/a.jpg'],
      }),
    }),
  };
  const reportRef = {
    id: 'report-1',
    path: 'reports/report-1',
    set: jest.fn().mockResolvedValue(undefined),
    get: jest.fn().mockResolvedValue({ exists: true, data: () => report }),
  };
  const transaction = {
    get: jest.fn(async (ref) => ({
      exists: true,
      data: () => (ref === reportRef ? report : {}),
    })),
    create: jest.fn(),
    update: jest.fn(),
  };
  const db = {
    collection: jest.fn((name: string) => ({
      doc: jest.fn(() => (name === 'products' ? productRef : reportRef)),
    })),
    runTransaction: jest.fn(async (callback) => callback(transaction)),
  };
  return {
    report,
    productRef,
    reportRef,
    transaction,
    db,
    repository: new ReportRepository(db as any),
  };
};

describe('ReportRepository', () => {
  it.each(['gzip', 'GZIP', 'br', 'gzip, identity', 'identity', undefined])(
    'checks photo encoding %s before downloading',
    async (encoding) => {
      const { repository } = createFixture();
      mockMetadata.mockResolvedValueOnce([
        {
          contentType: 'image/jpeg',
          contentEncoding: encoding,
          size: '120',
          generation: '1',
        },
      ]);
      mockDownload.mockClear().mockResolvedValue([Buffer.from('test')]);
      const result = await repository.photo('report-1', 0);
      if (encoding && encoding !== 'identity') {
        expect(result).toBeNull();
        expect(mockDownload).not.toHaveBeenCalled();
      } else expect(result?.bytes.toString()).toBe('test');
    },
  );

  it.each([undefined, 'invalid', '0', String(10 * 1024 * 1024 + 1)])(
    'refuses unavailable or excessive photo size %s before download',
    async (size) => {
      const { repository } = createFixture();
      mockMetadata.mockResolvedValueOnce([
        { contentType: 'image/jpeg', size, generation: '1' },
      ]);
      mockDownload.mockClear();
      expect(await repository.photo('report-1', 0)).toBeNull();
      expect(mockDownload).not.toHaveBeenCalled();
    },
  );

  it.each(['resolved', 'rejected'] as const)(
    'only updates attribution on a changed decision to %s',
    async (status) => {
      const { repository, transaction } = createFixture();
      await repository.updateStatus('report-1', status, 'second', 'note');
      const updates = transaction.update.mock.calls[0][1];
      expect(updates).not.toHaveProperty('purgeAt');
      if (status === 'rejected') {
        expect(updates.resolvedBy).toBe('second');
        expect(updates.resolvedAt).toBeInstanceOf(Date);
      } else {
        expect(updates).not.toHaveProperty('resolvedBy');
        expect(updates).not.toHaveProperty('resolvedAt');
      }
    },
  );

  it('creates product reports atomically with a write that serialises listing deletion', async () => {
    const { repository, productRef, reportRef, transaction, db } =
      createFixture();

    const result = await repository.create({
      reporterId: 'user-1',
      targetType: 'product',
      targetId: 'product-1',
      reason: 'prohibited_item',
    });

    expect(db.runTransaction).toHaveBeenCalledTimes(1);
    expect(transaction.get).toHaveBeenCalledWith(productRef);
    expect(transaction.update).toHaveBeenCalledWith(productRef, {
      reportRevision: expect.anything(),
    });
    expect(transaction.create).toHaveBeenCalledWith(
      reportRef,
      expect.objectContaining({ targetId: 'product-1', status: 'open' }),
    );
    expect(reportRef.set).not.toHaveBeenCalled();
    expect(result).toMatchObject({ id: 'report-1', status: 'open' });
  });

  it('does not create a report if the listing has already been deleted', async () => {
    const { repository, transaction, reportRef } = createFixture();
    transaction.get.mockResolvedValueOnce({ exists: false, data: () => ({}) });

    await expect(
      repository.create({
        reporterId: 'user-1',
        targetType: 'product',
        targetId: 'product-1',
        reason: 'prohibited_item',
      }),
    ).rejects.toMatchObject({ status: 404, code: 'LISTING_NOT_FOUND' });

    expect(transaction.create).not.toHaveBeenCalled();
    expect(transaction.update).not.toHaveBeenCalled();
    expect(reportRef.set).not.toHaveBeenCalled();
  });

  it('preserves user report creation without checking product documents', async () => {
    const { repository, db, reportRef } = createFixture();

    await repository.create({
      reporterId: 'user-1',
      targetType: 'user',
      targetId: 'user-2',
      reason: 'abuse',
    });

    expect(db.runTransaction).not.toHaveBeenCalled();
    expect(reportRef.set).toHaveBeenCalledWith(
      expect.objectContaining({ targetType: 'user', targetId: 'user-2' }),
    );
  });

  it('creates charity reports without checking product documents', async () => {
    const { repository, db, reportRef } = createFixture();

    await repository.create({
      reporterId: 'user-1',
      targetType: 'charity',
      targetId: 'dogs-trust',
      reason: 'misleading',
    });

    expect(db.runTransaction).not.toHaveBeenCalled();
    expect(reportRef.set).toHaveBeenCalledWith(
      expect.objectContaining({
        targetType: 'charity',
        targetId: 'dogs-trust',
      }),
    );
  });

  it.each(['open', 'reviewing'] as const)(
    'clears resolution metadata and serialises deletion when setting a product report to %s',
    async (status) => {
      const { repository, transaction, reportRef, productRef } =
        createFixture();

      await repository.updateStatus('report-1', status, 'admin-1');

      expect(transaction.get).toHaveBeenCalledWith(reportRef);
      expect(transaction.get).toHaveBeenCalledWith(productRef);
      expect(transaction.update).toHaveBeenCalledWith(productRef, {
        reportRevision: expect.anything(),
      });
      expect(transaction.update).toHaveBeenCalledWith(
        reportRef,
        expect.objectContaining({
          status,
          resolvedAt: expect.anything(),
          resolvedBy: expect.anything(),
        }),
      );
    },
  );

  it('does not reopen a product report when its listing has been deleted', async () => {
    const { repository, transaction, report } = createFixture();
    transaction.get
      .mockResolvedValueOnce({ exists: true, data: () => report })
      .mockResolvedValueOnce({ exists: false, data: () => ({}) });

    await expect(
      repository.updateStatus('report-1', 'open', 'admin-1'),
    ).rejects.toMatchObject({ status: 404, code: 'LISTING_NOT_FOUND' });

    expect(transaction.update).not.toHaveBeenCalled();
  });

  it.each(['resolved', 'rejected'] as const)(
    'allows historical product reports to be %s without requiring a surviving listing',
    async (status) => {
      const { repository, transaction, reportRef } = createFixture();

      await repository.updateStatus('report-1', status, 'admin-1', 'Reviewed');

      expect(transaction.get).toHaveBeenCalledTimes(1);
      expect(transaction.update).toHaveBeenCalledTimes(1);
      expect(transaction.update).toHaveBeenCalledWith(
        reportRef,
        expect.objectContaining({
          status,
          adminNote: 'Reviewed',
          updatedAt: expect.anything(),
        }),
      );
    },
  );

  it('preserves reopening user reports without checking products', async () => {
    const { repository, transaction, report } = createFixture();
    report.targetType = 'user';

    await repository.updateStatus('report-1', 'open', 'admin-1');

    expect(transaction.get).toHaveBeenCalledTimes(1);
    expect(transaction.update).toHaveBeenCalledTimes(1);
  });

  it('returns null without writes for a missing report', async () => {
    const { repository, transaction } = createFixture();
    transaction.get.mockResolvedValueOnce({ exists: false, data: () => ({}) });

    await expect(
      repository.updateStatus('missing', 'open', 'admin-1'),
    ).resolves.toBeNull();

    expect(transaction.update).not.toHaveBeenCalled();
  });
});
