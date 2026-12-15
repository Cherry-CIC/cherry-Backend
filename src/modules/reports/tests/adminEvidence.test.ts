import request from 'supertest';
import express from 'express';

jest.mock('../../../shared/config/firebaseConfig', () => ({
  admin: {
    auth: () => ({
      verifyIdToken: async (token: string) => ({
        uid: 'test',
        admin: token === 'moderator',
      }),
    }),
  },
}));
const mockPhoto = jest.fn();
const mockDetail = jest.fn();
jest.mock('../repositories/ReportRepository', () => ({
  ReportRepository: jest.fn(() => ({ photo: mockPhoto, detail: mockDetail })),
}));
import {
  getAdminReport,
  getAdminReportPhoto,
} from '../controllers/reportController';
import { authMiddleware } from '../../../shared/middleware/authMiddleWare';
import { adminMiddleware } from '../../../shared/middleware/adminMiddleware';
const app = express();
app.get('/reports/:reportId', authMiddleware, adminMiddleware, getAdminReport);
app.get(
  '/reports/:reportId/photos/:index',
  authMiddleware,
  adminMiddleware,
  getAdminReportPhoto,
);

beforeEach(() => jest.clearAllMocks());
it.each(['/reports/item', '/reports/item/photos/0'])(
  'requires admin access for %s',
  async (path) => {
    await request(app).get(path).expect(401);
    await request(app)
      .get(path)
      .set('Authorization', 'Bearer member')
      .expect(403);
    expect(mockPhoto).not.toHaveBeenCalled();
    expect(mockDetail).not.toHaveBeenCalled();
  },
);
it('returns private bytes only to an administrator', async () => {
  mockPhoto.mockResolvedValue({
    bytes: Buffer.from('photo'),
    type: 'image/jpeg',
  });
  await request(app)
    .get('/reports/item/photos/0')
    .set('Authorization', 'Bearer moderator')
    .expect(200)
    .expect('Cache-Control', 'private, no-store')
    .expect('Content-Type', 'image/jpeg');
  expect(mockPhoto).toHaveBeenCalledWith('item', 0);
});
