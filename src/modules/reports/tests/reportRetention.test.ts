import { photoPath } from '../../../shared/utils/listingSafety';
import { threeMonthsAfter } from '../model/Report';

it.each([
  ['2026-01-31', '2026-04-30'],
  ['2026-11-30', '2027-02-28'],
  ['2027-11-30', '2028-02-29'],
  ['2026-12-15', '2027-03-15'],
])('expires three calendar months after %s', (date, expiry) => {
  const time = 'T15:43:17.123Z';
  expect(threeMonthsAfter(new Date(date + time)).toISOString()).toBe(
    expiry + time,
  );
});

it.each([
  'gs://other/products/owner/1.jpg',
  'gs://demo/products/other/1.jpg',
  'https://storage.googleapis.com/demo/products/owner/%2E%2E%2F1.jpg',
  'https://example.com/demo/products/owner/1.jpg',
  'https://storage.googleapis.com/demo/products/owner/%xx',
])('refuses unsafe storage reference %s', (value) => {
  expect(photoPath(value, 'owner', 'demo')).toBeNull();
});
