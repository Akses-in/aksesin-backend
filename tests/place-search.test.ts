import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import request from 'supertest';
import type { AuthResolver } from '../src/lib/auth.js';
import { errorHandler } from '../src/middleware/error-handler.js';
import { createPlaceSearchUserRouter } from '../src/routes/place-search-user.js';
import { createPlacesRouter } from '../src/routes/places.js';
import {
  MAX_SAVED_FILTERS_PER_USER,
  MAX_SEARCH_HISTORY_PER_USER,
  createInMemoryPlaceSearchUserStore,
  type SavedSearchFilter,
  type SearchHistoryEntry,
} from '../src/services/place-search-user.js';
import {
  DISTANCE_FALLBACK_NOTICE,
  createInMemoryPublicPlacesReader,
  type PublicPlace,
  type PublicSearchPlace,
} from '../src/services/public-places.js';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';

const tokenAuth: AuthResolver = async (req) => {
  const token = req.get('Authorization')?.match(/^Bearer (\S+)$/i)?.[1];
  if (token === 'token-a') return { id: USER_A, role: 'user' };
  if (token === 'token-b') return { id: USER_B, role: 'user' };
  return null;
};

function makePlace(id: number, overrides: Partial<PublicPlace> = {}): PublicPlace {
  return {
    id: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    name: `Tempat ${id}`,
    category: 'kesehatan',
    address: 'Jl. Thamrin, Jakarta Pusat',
    latitude: -6.194,
    longitude: 106.8224,
    accessibilityStatus: 'unknown',
    accessibilityAttributes: {},
    dataSource: 'osm',
    osmType: 'node',
    osmId: id,
    sourceUpdatedAt: null,
    updatedAt: '2026-12-10T00:00:00.000Z',
    ...overrides,
  };
}

function setupApp(places: PublicPlace[] = []) {
  const app = express();
  app.use('/api', createPlacesRouter({ reader: createInMemoryPublicPlacesReader(places) }));
  app.use(
    '/api',
    createPlaceSearchUserRouter({
      store: createInMemoryPlaceSearchUserStore(),
      authResolver: tokenAuth,
    }),
  );
  app.use(errorHandler);
  return app;
}

// ============================================================================
// PBI-07: Pencarian (nama, kategori, lokasi) & Filter Kombinasi
// ============================================================================

test('PBI-07: pencarian case-insensitive berdasarkan nama, kategori, dan lokasi/alamat', async () => {
  const app = setupApp([
    makePlace(1, { name: 'RSUPN Cipto Mangunkusumo', category: 'kesehatan', address: 'Jl. Diponegoro, Jakarta Pusat' }),
    makePlace(2, { name: 'Grand Indonesia', category: 'Pusat Perbelanjaan', address: 'Jl. M.H. Thamrin, Jakarta Pusat' }),
    makePlace(3, { name: 'Taman Suropati', category: 'taman', address: 'Menteng, Jakarta Pusat' }),
  ]);

  const byName = await request(app).get('/api/places/search?q=cipto').expect(200);
  assert.deepEqual(byName.body.data.items.map((p: PublicSearchPlace) => p.name), ['RSUPN Cipto Mangunkusumo']);
  assert.equal(byName.body.data.total, 1);

  const byCategory = await request(app).get('/api/places/search?q=TAMAN').expect(200);
  assert.deepEqual(byCategory.body.data.items.map((p: PublicSearchPlace) => p.name), ['Taman Suropati']);

  const byLocation = await request(app).get('/api/places/search?q=menteng').expect(200);
  assert.deepEqual(byLocation.body.data.items.map((p: PublicSearchPlace) => p.name), ['Taman Suropati']);
});

test('PBI-07: filter kombinasi kategori, multi-fasilitas (AND), status, dan keyword tanpa duplikasi', async () => {
  const app = setupApp([
    makePlace(1, {
      name: 'Mall Aksesibel Thamrin',
      category: 'Pusat Perbelanjaan',
      address: 'Jl. M.H. Thamrin',
      accessibilityStatus: 'accessible',
      accessibilityAttributes: {
        wheelchair: 'yes',
        'toilets:wheelchair': 'yes',
        'ramp:wheelchair': 'yes',
        elevator: 'yes',
        tactile_paving: 'yes',
        'capacity:disabled': '4',
      },
    }),
    makePlace(2, {
      name: 'Mall Parsial Thamrin',
      category: 'perbelanjaan',
      address: 'Jl. M.H. Thamrin',
      accessibilityStatus: 'partial',
      accessibilityAttributes: {
        wheelchair: 'limited',
        ramp: 'yes',
        elevator: 'yes',
        'capacity:disabled': '0',
      },
    }),
    makePlace(3, {
      name: 'RS Thamrin Lengkap',
      category: 'kesehatan',
      address: 'Jl. M.H. Thamrin',
      accessibilityStatus: 'accessible',
      accessibilityAttributes: {
        wheelchair: 'designated',
        'toilets:wheelchair': 'yes',
        ramp: 'yes',
        elevator: 'yes',
      },
    }),
  ]);

  // Filter kategori perbelanjaan (mencocokkan Pusat Perbelanjaan & perbelanjaan) tanpa keyword
  const byCat = await request(app).get('/api/places/search?category=Perbelanjaan').expect(200);
  assert.equal(byCat.body.data.total, 2);

  // Kombinasi multi-fasilitas (AND) + kategori + status + keyword
  const combo = await request(app)
    .get('/api/places/search?q=thamrin&category=perbelanjaan&features=wheelchair,ramp,toilets:wheelchair,capacity:disabled&status=accessible')
    .expect(200);
  assert.deepEqual(combo.body.data.items.map((p: PublicSearchPlace) => p.name), ['Mall Aksesibel Thamrin']);
  assert.equal(combo.body.data.total, 1);

  // Multi-fasilitas dengan repeated query param (AND) hanya mengembalikan tempat yang punya keduanya
  const multiParam = await request(app)
    .get('/api/places/search?features=ramp&features=elevator&status=partial')
    .expect(200);
  assert.deepEqual(multiParam.body.data.items.map((p: PublicSearchPlace) => p.name), ['Mall Parsial Thamrin']);

  // capacity:disabled = '0' tidak boleh lolos filter parkir disabilitas
  const parkingZero = await request(app)
    .get('/api/places/search?features=capacity:disabled&status=partial')
    .expect(200);
  assert.equal(parkingZero.body.data.total, 0);
  assert.deepEqual(parkingZero.body.data.items, []);
});

test('PBI-07 & PBI-08: parameter pencarian tidak valid ditolak HTTP 400 VALIDATION_ERROR', async () => {
  const app = setupApp([]);
  const invalidPaths = [
    '/api/places/search',
    '/api/places/search?q=',
    '/api/places/search?category=tidak_ada',
    '/api/places/search?features=kolam_renang',
    '/api/places/search?status=hijau',
    '/api/places/search?q=rs&sort=acak',
    '/api/places/search?q=rs&lat=-6.2',
    '/api/places/search?q=rs&lng=106.8',
    '/api/places/search?q=rs&lat=95&lng=106.8',
    '/api/places/search?q=rs&lat=-6.2&lng=200',
    '/api/places/search?q=rs&lat=abc&lng=106.8',
    '/api/places/search?q=rs&limit=51',
    '/api/places/search?q=rs&limit=0',
    '/api/places/search?q=rs&unknownParam=1',
  ];

  for (const path of invalidPaths) {
    const res = await request(app).get(path).expect(400);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR', `Expected VALIDATION_ERROR for ${path}`);
  }
});

// ============================================================================
// PBI-08: Pengurutan Hasil (Jarak, Status, & Fallback Lokasi)
// ============================================================================

test('PBI-08: pengurutan berdasarkan jarak (terdekat ke terjauh) dan status aksesibilitas', async () => {
  const app = setupApp([
    makePlace(1, { name: 'Jauh Accessible', latitude: -6.25, longitude: 106.8224, accessibilityStatus: 'accessible' }),
    makePlace(2, { name: 'Dekat Unknown', latitude: -6.195, longitude: 106.8224, accessibilityStatus: 'unknown' }),
    makePlace(3, { name: 'Sedang Partial', latitude: -6.21, longitude: 106.8224, accessibilityStatus: 'partial' }),
  ]);

  const byDistance = await request(app)
    .get('/api/places/search?category=kesehatan&sort=distance&lat=-6.194&lng=106.8224')
    .expect(200);
  assert.equal(byDistance.body.data.appliedSort, 'distance');
  assert.equal(byDistance.body.data.distanceFallback, false);
  assert.equal(byDistance.body.data.notice, null);
  assert.deepEqual(
    byDistance.body.data.items.map((p: PublicSearchPlace) => p.name),
    ['Dekat Unknown', 'Sedang Partial', 'Jauh Accessible'],
  );
  assert.ok(byDistance.body.data.items[0].distanceMeters < byDistance.body.data.items[1].distanceMeters);
  assert.ok(byDistance.body.data.items[1].distanceMeters < byDistance.body.data.items[2].distanceMeters);

  const byStatus = await request(app)
    .get('/api/places/search?category=kesehatan&sort=status')
    .expect(200);
  assert.equal(byStatus.body.data.appliedSort, 'status');
  assert.deepEqual(
    byStatus.body.data.items.map((p: PublicSearchPlace) => p.name),
    ['Jauh Accessible', 'Sedang Partial', 'Dekat Unknown'],
  );
});

test('PBI-08: sort=distance tanpa koordinat melakukan fallback aman ke status dengan notice informatif', async () => {
  const app = setupApp([
    makePlace(1, { name: 'A Unknown', accessibilityStatus: 'unknown' }),
    makePlace(2, { name: 'B Accessible', accessibilityStatus: 'accessible' }),
    makePlace(3, { name: 'C Partial', accessibilityStatus: 'partial' }),
  ]);

  const res = await request(app)
    .get('/api/places/search?category=kesehatan&sort=distance')
    .expect(200);
  assert.equal(res.body.data.appliedSort, 'status');
  assert.equal(res.body.data.distanceFallback, true);
  assert.equal(res.body.data.notice, DISTANCE_FALLBACK_NOTICE);
  assert.deepEqual(
    res.body.data.items.map((p: PublicSearchPlace) => p.name),
    ['B Accessible', 'C Partial', 'A Unknown'],
  );
  assert.equal(res.body.data.items[0].distanceMeters, null);
});

// ============================================================================
// PBI-07: CRUD Filter Favorit & Ownership/RBAC
// ============================================================================

test('PBI-07: CRUD lengkap filter favorit + isolasi kepemilikan antar pengguna', async () => {
  const app = setupApp();

  // Guest ditolak 401
  await request(app).get('/api/me/search-filters').expect(401);
  await request(app).post('/api/me/search-filters').send({ name: 'RS Dekat', category: 'kesehatan' }).expect(401);

  // Create oleh User A
  const created = await request(app)
    .post('/api/me/search-filters')
    .set('Authorization', 'Bearer token-a')
    .send({
      name: 'RS Ramah Kursi Roda',
      query: 'jakarta',
      category: 'Kesehatan',
      features: ['wheelchair', 'ramp', 'wheelchair'],
      status: 'accessible',
      sortBy: 'distance',
    })
    .expect(201);
  const filterA: SavedSearchFilter = created.body.data;
  assert.equal(filterA.name, 'RS Ramah Kursi Roda');
  assert.equal(filterA.category, 'kesehatan');
  assert.deepEqual(filterA.features, ['wheelchair', 'ramp']);
  assert.equal(filterA.status, 'accessible');
  assert.equal(filterA.sortBy, 'distance');

  // Duplikat nama (case-insensitive) milik akun sama ditolak 409
  const dup = await request(app)
    .post('/api/me/search-filters')
    .set('Authorization', 'Bearer token-a')
    .send({ name: 'rs ramah kursi roda', category: 'kesehatan' })
    .expect(409);
  assert.equal(dup.body.error.code, 'DUPLICATE_FILTER_NAME');

  // User B boleh memakai nama yang sama untuk akunya sendiri, dan list masing-masing terisolasi
  await request(app)
    .post('/api/me/search-filters')
    .set('Authorization', 'Bearer token-b')
    .send({ name: 'RS Ramah Kursi Roda', status: 'partial' })
    .expect(201);

  const listA = await request(app)
    .get('/api/me/search-filters')
    .set('Authorization', 'Bearer token-a')
    .expect(200);
  assert.equal(listA.body.data.items.length, 1);
  assert.equal(listA.body.data.items[0].id, filterA.id);

  // User B mencoba PATCH / DELETE milik User A -> 403 FORBIDDEN
  const patchForbidden = await request(app)
    .patch(`/api/me/search-filters/${filterA.id}`)
    .set('Authorization', 'Bearer token-b')
    .send({ name: 'Dibajak' })
    .expect(403);
  assert.equal(patchForbidden.body.error.code, 'FORBIDDEN');

  const deleteForbidden = await request(app)
    .delete(`/api/me/search-filters/${filterA.id}`)
    .set('Authorization', 'Bearer token-b')
    .expect(403);
  assert.equal(deleteForbidden.body.error.code, 'FORBIDDEN');

  // Update oleh User A berhasil
  const updated = await request(app)
    .patch(`/api/me/search-filters/${filterA.id}`)
    .set('Authorization', 'Bearer token-a')
    .send({ name: 'RS & Klinik Aksesibel', features: ['wheelchair', 'elevator'], sortBy: 'status' })
    .expect(200);
  assert.equal(updated.body.data.name, 'RS & Klinik Aksesibel');
  assert.deepEqual(updated.body.data.features, ['wheelchair', 'elevator']);
  assert.equal(updated.body.data.sortBy, 'status');

  // Update yang menghapus seluruh kriteria ditolak 400
  await request(app)
    .patch(`/api/me/search-filters/${filterA.id}`)
    .set('Authorization', 'Bearer token-a')
    .send({ query: '', category: null, features: [], status: null })
    .expect(400);

  // Delete oleh User A berhasil, lalu akses ulang mengembalikan 404
  await request(app)
    .delete(`/api/me/search-filters/${filterA.id}`)
    .set('Authorization', 'Bearer token-a')
    .expect(200);

  const missing = await request(app)
    .delete(`/api/me/search-filters/${filterA.id}`)
    .set('Authorization', 'Bearer token-a')
    .expect(404);
  assert.equal(missing.body.error.code, 'FILTER_NOT_FOUND');
});

test('PBI-07: validasi input filter favorit tidak valid ditolak 400 dan batas maks 30 ditegakkan', async () => {
  const app = setupApp();

  // Nama kosong / terlalu pendek / kriteria kosong / enum salah / ID bukan UUID
  const invalidCreates = [
    { name: '', category: 'kesehatan' },
    { name: 'A', category: 'kesehatan' },
    { name: 'Filter Kosong' },
    { name: 'Kategori Salah', category: 'planet' },
    { name: 'Fitur Salah', features: ['eskalator'] },
    { name: 'Status Salah', status: 'merah' },
    { name: 'Sort Salah', category: 'taman', sortBy: 'populer' },
  ];
  for (const payload of invalidCreates) {
    const res = await request(app)
      .post('/api/me/search-filters')
      .set('Authorization', 'Bearer token-a')
      .send(payload)
      .expect(400);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
  }

  await request(app)
    .patch('/api/me/search-filters/bukan-uuid')
    .set('Authorization', 'Bearer token-a')
    .send({ name: 'Baru' })
    .expect(400);

  await request(app)
    .delete('/api/me/search-filters/bukan-uuid')
    .set('Authorization', 'Bearer token-a')
    .expect(400);

  // Batas maksimal 30 filter favorit per pengguna
  for (let i = 1; i <= MAX_SAVED_FILTERS_PER_USER; i += 1) {
    await request(app)
      .post('/api/me/search-filters')
      .set('Authorization', 'Bearer token-a')
      .send({ name: `Filter ${i}`, query: `q-${i}` })
      .expect(201);
  }
  const overflow = await request(app)
    .post('/api/me/search-filters')
    .set('Authorization', 'Bearer token-a')
    .send({ name: 'Filter ke-31', query: 'lebih' })
    .expect(409);
  assert.equal(overflow.body.error.code, 'FILTER_LIMIT_REACHED');
});

// ============================================================================
// PBI-08: Riwayat Pencarian, Deduplikasi, Retensi 20, & Hak Akses
// ============================================================================

test('PBI-08: riwayat pencarian tersimpan, dedup beruntun, retensi 20, & terisolasi antar akun', async () => {
  const app = setupApp();

  // Guest ditolak 401
  await request(app).get('/api/me/search-history').expect(401);
  await request(app).post('/api/me/search-history').send({ query: 'stasiun' }).expect(401);

  // Input kosong ditolak 400
  await request(app)
    .post('/api/me/search-history')
    .set('Authorization', 'Bearer token-a')
    .send({ query: '' })
    .expect(400);

  // Simpan riwayat pertama
  const first = await request(app)
    .post('/api/me/search-history')
    .set('Authorization', 'Bearer token-a')
    .send({ query: 'Thamrin', category: 'perbelanjaan', features: ['ramp'], status: 'accessible', sortBy: 'status', resultCount: 3 })
    .expect(201);
  const firstEntry: SearchHistoryEntry = first.body.data;

  // Pencarian beruntun identik (case-insensitive) tidak membuat baris baru, melainkan update resultCount & searchedAt
  const dupConsecutive = await request(app)
    .post('/api/me/search-history')
    .set('Authorization', 'Bearer token-a')
    .send({ query: 'thamrin', category: 'perbelanjaan', features: ['ramp'], status: 'accessible', sortBy: 'status', resultCount: 5 })
    .expect(201);
  assert.equal(dupConsecutive.body.data.id, firstEntry.id);
  assert.equal(dupConsecutive.body.data.resultCount, 5);

  // User B tidak melihat riwayat User A dan tidak bisa menghapusnya (403)
  const listB = await request(app)
    .get('/api/me/search-history')
    .set('Authorization', 'Bearer token-b')
    .expect(200);
  assert.deepEqual(listB.body.data.items, []);

  await request(app)
    .delete(`/api/me/search-history/${firstEntry.id}`)
    .set('Authorization', 'Bearer token-b')
    .expect(403);

  // Tambah 22 pencarian unik lagi -> retensi maksimal 20 terbaru
  for (let i = 1; i <= 22; i += 1) {
    await request(app)
      .post('/api/me/search-history')
      .set('Authorization', 'Bearer token-a')
      .send({ query: `lokasi-${i}`, resultCount: i })
      .expect(201);
  }

  const historyA = await request(app)
    .get('/api/me/search-history?limit=20')
    .set('Authorization', 'Bearer token-a')
    .expect(200);
  assert.equal(historyA.body.data.items.length, MAX_SEARCH_HISTORY_PER_USER);
  assert.equal(historyA.body.data.items[0].query, 'lokasi-22');

  // Hapus satu entri milik sendiri
  const latestId = historyA.body.data.items[0].id;
  await request(app)
    .delete(`/api/me/search-history/${latestId}`)
    .set('Authorization', 'Bearer token-a')
    .expect(200);

  // Hapus semua riwayat milik sendiri
  const cleared = await request(app)
    .delete('/api/me/search-history')
    .set('Authorization', 'Bearer token-a')
    .expect(200);
  assert.equal(cleared.body.data.deletedCount, MAX_SEARCH_HISTORY_PER_USER - 1);

  const afterClear = await request(app)
    .get('/api/me/search-history')
    .set('Authorization', 'Bearer token-a')
    .expect(200);
  assert.deepEqual(afterClear.body.data.items, []);
});
