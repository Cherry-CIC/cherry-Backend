import express from 'express';
import request from 'supertest';
import routes from '../routes/categoryRoutes';
import { CategoryRepository } from '../repositories/CategoryRepository';

jest.mock('../../../shared/config/firebaseConfig', () => ({
  admin: { auth: () => ({ verifyIdToken: async (uid: string) => ({ uid, admin: uid === 'admin' }) }) },
}));
jest.mock('../repositories/CategoryRepository');

const app = express().use(express.json()).use('/categories', routes);
const category = { name: 'Books', imageUrl: 'https://example.org/books.jpg' };
const repo = jest.mocked(CategoryRepository.prototype);

beforeEach(() => {
  jest.clearAllMocks();
  repo.getAll.mockResolvedValue([category]);
  repo.getById.mockResolvedValue(category);
  repo.create.mockResolvedValue(category);
  repo.update.mockResolvedValue(category);
  repo.delete.mockResolvedValue(true);
});

it('keeps category browsing public', async () => {
  await request(app).get('/categories').expect(200);
  await request(app).get('/categories/books').expect(200);
});

it.each(['post', 'put', 'delete'] as const)('requires an administrator for %s', async (method) => {
  const path = method === 'post' ? '/categories' : '/categories/books';
  const send = () => request(app)[method](path).send(category);
  await send().expect(401);
  await send().set('Authorization', 'Bearer seller').expect(403);
  const write = method === 'post' ? repo.create : method === 'put' ? repo.update : repo.delete;
  expect(write).not.toHaveBeenCalled();
  await send()
    .set('Authorization', 'Bearer admin')
    .expect(method === 'post' ? 201 : 200);
  expect(write).toHaveBeenCalledTimes(1);
});
