import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import request from 'supertest';
import { errorHandler } from '../src/middleware/error-handler.js';
import { createPlacePhotosRouter } from '../src/routes/place-photos.js';
import {
  classifyPhotoValue,
  createInMemoryPlacePhotoStore,
  decodeStoredPhoto,
  type InMemoryReview,
} from '../src/services/place-photo.js';

const PLACE_1 = '44444444-4444-4444-8444-444444444444';
const PLACE_EMPTY = '55555555-5555-4555-8555-555555555555';
const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const REVIEW_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const REVIEW_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const REVIEW_MANY = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const webpBytes = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x10, 0, 0, 0]), Buffer.from('WEBPVP8 ')]);
const dataUrl = (type: string, bytes: Buffer) => `data:image/${type};base64,${bytes.toString('base64')}`;

const JPEG = dataUrl('jpeg', jpegBytes);
const PNG = dataUrl('png', pngBytes);
const WEBP = dataUrl('webp', webpBytes);
const SVG = `data:image/svg+xml;base64,${Buffer.from('<svg onload="alert(1)"/>').toString('base64')}`;
const FAKE_PNG = dataUrl('png', Buffer.from('<script>alert(1)</script>'));
const GIF = dataUrl('gif', Buffer.from('GIF89a'));
const HTTPS = 'https://images.example.org/foto/toilet.jpg';

function setup(reviews: InMemoryReview[]) {
  const app = express();
  app.use('/api', createPlacePhotosRouter({
    store: createInMemoryPlacePhotoStore({
      placeIds: [PLACE_1, PLACE_EMPTY],
      reviews,
      userNames: { [USER_A]: 'Naufal Adya Pradana', [USER_B]: null },
    }),
  }));
  app.use(errorHandler);
  return app;
}

const reviews: InMemoryReview[] = [
  {
    id: REVIEW_1, placeId: PLACE_1, userId: USER_A, updatedAt: '2026-12-03T10:00:00.000Z',
    photos: [JPEG, SVG, 'javascript:alert(1)', 'http://images.example.org/a.jpg', 'bukan foto', GIF, PNG],
  },
  { id: REVIEW_2, placeId: PLACE_1, userId: USER_B, updatedAt: '2026-12-01T10:00:00.000Z', photos: [WEBP, HTTPS, FAKE_PNG] },
];

const photosPath = (placeId = PLACE_1) => `/api/places/${placeId}/photos`;

test('PBI-12: tempat tanpa foto mengembalikan galeri kosong', async () => {
  const response = await request(setup(reviews)).get(photosPath(PLACE_EMPTY)).expect(200);
  assert.deepEqual(response.body.data, { items: [], nextCursor: null });
});

test('PBI-12: nilai foto yang tidak aman diabaikan dan daftar tidak berisi base64', async () => {
  const response = await request(setup(reviews)).get(photosPath()).expect(200);
  const items = response.body.data.items;
  // Urutan: review terbaru dulu, lalu urutan foto di dalam review. Index asli dipertahankan.
  assert.deepEqual(items.map((p: { id: string }) => p.id), [
    `${REVIEW_1}-0`, `${REVIEW_1}-6`, `${REVIEW_2}-0`, `${REVIEW_2}-1`, `${REVIEW_2}-2`,
  ]);
  assert.equal(items[0].src, `/api/places/${PLACE_1}/photos/${REVIEW_1}/0`);
  assert.equal(items[0].external, false);
  assert.equal(items[0].authorName, 'Naufal P.');
  assert.equal(items[0].reviewedAt, '2026-12-03T10:00:00.000Z');
  assert.equal(items[2].authorName, 'Pengguna Aksesin');
  assert.equal(items[3].src, HTTPS);
  assert.equal(items[3].external, true);
  assert.ok(!JSON.stringify(response.body).includes('base64'));
  assert.ok(!JSON.stringify(response.body).includes('javascript'));

  assert.equal(classifyPhotoValue(SVG), null);
  assert.equal(classifyPhotoValue('https://user:rahasia@example.org/a.jpg'), null);
  assert.equal(classifyPhotoValue(42), null);
});

test('PBI-12: galeri berhalaman dengan limit dan cursor', async () => {
  const many: InMemoryReview[] = [{
    id: REVIEW_MANY, placeId: PLACE_1, userId: USER_A, updatedAt: '2026-12-05T00:00:00.000Z',
    photos: Array.from({ length: 15 }, () => JPEG),
  }];
  const app = setup(many);
  const first = await request(app).get(photosPath()).expect(200);
  assert.equal(first.body.data.items.length, 12);
  assert.equal(first.body.data.nextCursor, '12');

  const second = await request(app).get(`${photosPath()}?cursor=12`).expect(200);
  assert.equal(second.body.data.items.length, 3);
  assert.equal(second.body.data.nextCursor, null);
  assert.equal(second.body.data.items[0].index, 12);

  const small = await request(app).get(`${photosPath()}?limit=5&cursor=10`).expect(200);
  assert.deepEqual(small.body.data.items.map((p: { index: number }) => p.index), [10, 11, 12, 13, 14]);
  assert.equal(small.body.data.nextCursor, null);

  for (const query of ['limit=25', 'limit=0', 'cursor=-1', 'cursor=abc', 'halaman=2']) {
    const response = await request(app).get(`${photosPath()}?${query}`).expect(400);
    assert.equal(response.body.error.code, 'VALIDATION_ERROR', query);
  }
  const tooMany = await request(app).get(`${photosPath()}?limit=25`).expect(400);
  assert.equal(tooMany.body.error.details[0].message, 'Maksimal 24 foto per permintaan.');
});

test('PBI-12: file foto dikirim dengan Content-Type sesuai isi dan header aman', async () => {
  const app = setup(reviews);
  for (const [reviewId, index, type, bytes] of [
    [REVIEW_1, 0, 'image/jpeg', jpegBytes],
    [REVIEW_1, 6, 'image/png', pngBytes],
    [REVIEW_2, 0, 'image/webp', webpBytes],
  ] as const) {
    const response = await request(app).get(`${photosPath()}/${reviewId}/${index}`)
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
        res.on('error', done);
      })
      .expect(200);
    assert.equal(response.headers['content-type'], type);
    assert.equal(response.headers['cache-control'], 'public, max-age=3600');
    assert.equal(response.headers['x-content-type-options'], 'nosniff');
    assert.equal(response.headers['content-security-policy'], "default-src 'none'; sandbox");
    assert.deepEqual(response.body, bytes);
  }
});

test('PBI-12: foto tidak aman, palsu, luar, atau tidak ada tidak pernah dikirim', async () => {
  const app = setup(reviews);
  const cases: [string, number, string][] = [
    [REVIEW_1, 1, 'PHOTO_NOT_FOUND'],
    [REVIEW_1, 2, 'PHOTO_NOT_FOUND'],
    [REVIEW_1, 5, 'PHOTO_NOT_FOUND'],
    [REVIEW_2, 1, 'PHOTO_EXTERNAL'],
    [REVIEW_2, 2, 'PHOTO_UNAVAILABLE'],
    [REVIEW_2, 9, 'PHOTO_NOT_FOUND'],
  ];
  for (const [reviewId, index, code] of cases) {
    const response = await request(app).get(`${photosPath()}/${reviewId}/${index}`).expect(404);
    assert.equal(response.body.error.code, code, `${reviewId}/${index}`);
  }
  // Review milik tempat lain tidak bisa dibaca lewat ID tempat yang salah.
  await request(app).get(`${photosPath(PLACE_EMPTY)}/${REVIEW_1}/0`).expect(404);
  await request(app).get(`${photosPath()}/bukan-uuid/0`).expect(400);
  await request(app).get(`${photosPath()}/${REVIEW_1}/abc`).expect(400);
  assert.equal(decodeStoredPhoto(FAKE_PNG), null);
});

test('PBI-12: tempat yang tidak ada atau ID tidak valid', async () => {
  const app = setup(reviews);
  const missing = await request(app).get(photosPath('00000000-0000-4000-8000-000000000000')).expect(404);
  assert.deepEqual(missing.body.error, { code: 'PLACE_NOT_FOUND', message: 'Tempat tidak ditemukan.' });
  const invalid = await request(app).get('/api/places/bukan-uuid/photos').expect(400);
  assert.equal(invalid.body.error.details[0].message, 'ID tempat tidak valid.');
});
