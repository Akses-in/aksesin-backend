import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import request from 'supertest';
import { FALLBACK_AUTHOR_NAME, formatAuthorName } from '../src/lib/display-name.js';
import { errorHandler } from '../src/middleware/error-handler.js';
import { createPlacesRouter } from '../src/routes/places.js';
import {
  createInMemoryPublicPlacesReader,
  pickLatestUpdate,
  type PlaceActivityTimes,
  type PublicPlace,
} from '../src/services/public-places.js';

const PLACE_ID = '44444444-4444-4444-8444-444444444444';
const EMPTY_PLACE_ID = '55555555-5555-4555-8555-555555555555';

const museum: PublicPlace = {
  id: PLACE_ID,
  name: 'Museum Nasional Indonesia',
  category: 'wisata dan budaya',
  address: 'Jalan Medan Merdeka Barat 12, Jakarta Pusat',
  latitude: -6.1764,
  longitude: 106.8222,
  accessibilityStatus: 'accessible',
  accessibilityAttributes: { wheelchair: 'yes', elevator: 'yes', 'toilets:wheelchair': 'yes' },
  dataSource: 'osm',
  osmType: 'node',
  osmId: 101,
  sourceUpdatedAt: '2026-10-20T03:00:00.000Z',
  updatedAt: '2026-11-13T09:42:00.000Z',
};

const park: PublicPlace = {
  ...museum,
  id: EMPTY_PLACE_ID,
  name: 'Taman Tanpa Atribut',
  category: 'taman',
  accessibilityStatus: 'unknown',
  accessibilityAttributes: {},
  dataSource: 'manual',
  osmType: null,
  osmId: null,
  sourceUpdatedAt: null,
};

function buildApp(activity: Record<string, PlaceActivityTimes> = {}) {
  const app = express();
  app.use('/api', createPlacesRouter({ reader: createInMemoryPublicPlacesReader([museum, park], activity) }));
  app.use(errorHandler);
  return app;
}

test('PBI-11: detail tempat mengembalikan informasi dasar, atribut, dan waktu pembaruan', async () => {
  const response = await request(buildApp()).get(`/api/places/${PLACE_ID}`).expect(200);
  const place = response.body.data;
  assert.equal(place.id, PLACE_ID);
  assert.equal(place.name, 'Museum Nasional Indonesia');
  assert.equal(place.category, 'wisata dan budaya');
  assert.equal(place.address, 'Jalan Medan Merdeka Barat 12, Jakarta Pusat');
  assert.equal(place.latitude, -6.1764);
  assert.equal(place.longitude, 106.8222);
  assert.equal(place.accessibilityStatus, 'accessible');
  assert.deepEqual(place.accessibilityAttributes, { wheelchair: 'yes', elevator: 'yes', 'toilets:wheelchair': 'yes' });
  assert.equal(place.dataSource, 'osm');
  assert.equal(place.osmType, 'node');
  assert.equal(place.osmId, 101);
  assert.equal(place.sourceUpdatedAt, '2026-10-20T03:00:00.000Z');
  assert.equal(place.updatedAt, '2026-11-13T09:42:00.000Z');
  assert.deepEqual(place.latestUpdate, { source: 'place', at: '2026-11-13T09:42:00.000Z' });
  assert.equal(response.headers['cache-control'], 'public, max-age=60');
});

test('PBI-11: atribut yang belum ada tetap dikirim sebagai objek kosong', async () => {
  const response = await request(buildApp()).get(`/api/places/${EMPTY_PLACE_ID}`).expect(200);
  assert.deepEqual(response.body.data.accessibilityAttributes, {});
  assert.equal(response.body.data.osmType, null);
  assert.equal(response.body.data.sourceUpdatedAt, null);
});

test('PBI-11: ID tidak valid ditolak 400 dan tempat yang tidak ada dibalas 404', async () => {
  const invalid = await request(buildApp()).get('/api/places/bukan-uuid').expect(400);
  assert.equal(invalid.body.error.code, 'VALIDATION_ERROR');
  assert.equal(invalid.body.error.details[0].message, 'ID tempat tidak valid.');

  const missing = await request(buildApp()).get('/api/places/00000000-0000-4000-8000-000000000000').expect(404);
  assert.deepEqual(missing.body.error, { code: 'PLACE_NOT_FOUND', message: 'Tempat tidak ditemukan.' });
});

test('PBI-11: route detail tidak menelan /places/search', async () => {
  const response = await request(buildApp()).get('/api/places/search?q=museum').expect(200);
  assert.deepEqual(response.body.data.items.map((place: PublicPlace) => place.id), [PLACE_ID]);
});

test('PBI-12: waktu pembaruan terakhir memilih sumber paling baru', async () => {
  const fromNote = await request(buildApp({
    [PLACE_ID]: { reviewUpdatedAt: '2026-12-01T08:00:00.000Z', noteUpdatedAt: '2026-12-03T10:15:00.000Z' },
  })).get(`/api/places/${PLACE_ID}`).expect(200);
  assert.deepEqual(fromNote.body.data.latestUpdate, { source: 'note', at: '2026-12-03T10:15:00.000Z' });

  const fromReview = await request(buildApp({
    [PLACE_ID]: { reviewUpdatedAt: '2026-12-05T08:00:00.000Z', noteUpdatedAt: '2026-12-03T10:15:00.000Z' },
  })).get(`/api/places/${PLACE_ID}`).expect(200);
  assert.deepEqual(fromReview.body.data.latestUpdate, { source: 'review', at: '2026-12-05T08:00:00.000Z' });

  assert.deepEqual(
    pickLatestUpdate([
      { source: 'osm', at: '2026-12-10T00:00:00Z' },
      { source: 'place', at: '2026-11-01T00:00:00Z' },
      { source: 'review', at: null },
      { source: 'note', at: 'bukan tanggal' },
    ]),
    { source: 'osm', at: '2026-12-10T00:00:00.000Z' },
  );
  assert.equal(pickLatestUpdate([
    { source: 'osm', at: null },
    { source: 'place', at: undefined },
    { source: 'review', at: null },
    { source: 'note', at: null },
  ]), null);
});

test('PBI-11: nama penulis tampil sebagai nama depan dan inisial nama belakang', () => {
  assert.equal(formatAuthorName('Naufal Adya Pradana'), 'Naufal P.');
  assert.equal(formatAuthorName('  demas   ramadhan '), 'demas R.');
  assert.equal(formatAuthorName('Fauziah'), 'Fauziah');
  assert.equal(formatAuthorName('   '), FALLBACK_AUTHOR_NAME);
  assert.equal(formatAuthorName(null), FALLBACK_AUTHOR_NAME);
  assert.equal(formatAuthorName({ name: 'x' }), FALLBACK_AUTHOR_NAME);
});
