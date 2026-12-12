import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import request from 'supertest';
import { errorHandler } from '../src/middleware/error-handler.js';
import { createLocationReportsRouter } from '../src/routes/location-reports.js';
import { createInMemoryLocationReportStore } from '../src/services/location-report.js';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const ADMIN_1 = '99999999-9999-4999-8999-999999999999';
const PLACE_1 = '44444444-4444-4444-8444-444444444444';

// Valid minimal 1x1 PNG & JPEG magic bytes
const VALID_PNG = `data:image/png;base64,${Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]).toString('base64')}`;

const VALID_JPEG = `data:image/jpeg;base64,${Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46,
]).toString('base64')}`;

function setupStore() {
  return createInMemoryLocationReportStore({
    places: [
      {
        id: PLACE_1,
        name: 'Stasiun MRT Bundaran HI',
        category: 'Stasiun MRT',
        address: 'Jl. M.H. Thamrin, Jakarta Pusat',
        latitude: -6.1925,
        longitude: 106.8228,
      },
    ],
    users: [
      { id: USER_A, fullName: 'Budi Santoso', avatarUrl: 'https://example.com/budi.jpg' },
      { id: USER_B, fullName: 'Siti Rahma', avatarUrl: null },
      { id: ADMIN_1, fullName: 'Admin Aksesin', avatarUrl: null },
    ],
  });
}

function buildApp(
  actor: { id: string; role: 'user' | 'admin' } | null,
  store = setupStore(),
) {
  const app = express();
  app.use('/api', createLocationReportsRouter({
    store,
    authResolver: async () => actor,
  }));
  app.use(errorHandler);
  return { app, store };
}

test('Report & Reward: menolak akses tanpa autentikasi (401) dan akses admin oleh user biasa (403)', async () => {
  const store = setupStore();
  const { app: guestApp } = buildApp(null, store);

  const guestRes = await request(guestApp).get('/api/me/reports');
  assert.equal(guestRes.status, 401);

  const { app: userApp } = buildApp({ id: USER_A, role: 'user' }, store);
  const userAdminRes = await request(userApp).get('/api/admin/reports');
  assert.equal(userAdminRes.status, 403);
});

test('Report & Reward: validasi foto bukti (JPG/PNG) dan pengiriman laporan menghasilkan status pending + notifikasi', async () => {
  const store = setupStore();
  const { app: userApp } = buildApp({ id: USER_A, role: 'user' }, store);

  // Invalid image format (e.g. text pretending to be png)
  const badPhotoRes = await request(userApp)
    .post('/api/me/reports')
    .send({
      placeId: PLACE_1,
      category: 'scam',
      reason: 'Lokasi ini diduga melakukan pungutan liar kepada pengunjung.',
      photos: [{ fileName: 'fake.png', dataUrl: 'data:image/png;base64,AAAA' }],
    });
  assert.equal(badPhotoRes.status, 400);

  // Valid report with JPEG & PNG
  const createRes = await request(userApp)
    .post('/api/me/reports')
    .send({
      placeId: PLACE_1,
      category: 'inaccurate_info',
      reason: 'Pintu masuk akses kursi roda di sisi barat sedang ditutup permanen.',
      photos: [
        { fileName: 'pintu-barat.jpg', dataUrl: VALID_JPEG },
        { fileName: 'papan-info.png', dataUrl: VALID_PNG },
      ],
    });

  assert.equal(createRes.status, 201);
  assert.equal(createRes.body.data.status, 'pending');
  assert.equal(createRes.body.data.pointsAwarded, 0);
  assert.equal(createRes.body.data.images.length, 2);
  assert.equal(createRes.body.data.history.length, 1);

  // Notification should be created
  const notifRes = await request(userApp).get('/api/me/notifications');
  assert.equal(notifRes.status, 200);
  assert.equal(notifRes.body.data.unreadCount, 1);
  assert.equal(notifRes.body.data.items[0].type, 'report_submitted');

  // Isolation: User B cannot see User A's report
  const { app: userBApp } = buildApp({ id: USER_B, role: 'user' }, store);
  const userBList = await request(userBApp).get('/api/me/reports');
  assert.equal(userBList.status, 200);
  assert.equal(userBList.body.data.items.length, 0);
});

test('Report & Reward: Approve memberikan +50 poin dasar +10 bonus foto, mencegah poin ganda pada approve berulang', async () => {
  const store = setupStore();
  const { app: userApp } = buildApp({ id: USER_A, role: 'user' }, store);
  const { app: adminApp } = buildApp({ id: ADMIN_1, role: 'admin' }, store);

  const createRes = await request(userApp)
    .post('/api/me/reports')
    .send({
      placeId: PLACE_1,
      category: 'mismatch_facilities',
      reason: 'Lift disabilitas tidak berfungsi dan tidak ada jalur alternatif.',
      photos: [{ fileName: 'lift-rusak.jpg', dataUrl: VALID_JPEG }],
    });
  const reportId = createRes.body.data.id;

  // Before approval, points must be 0
  const pointsBefore = await request(userApp).get('/api/me/points');
  assert.equal(pointsBefore.body.data.totalPoints, 0);
  assert.equal(pointsBefore.body.data.pendingReports, 1);

  // Admin approves
  const approveRes = await request(adminApp)
    .patch(`/api/admin/reports/${reportId}/decision`)
    .send({ decision: 'approve', adminNote: 'Bukti foto valid.' });

  assert.equal(approveRes.status, 200);
  assert.equal(approveRes.body.data.status, 'approved');
  assert.equal(approveRes.body.data.pointsAwarded, 60); // 50 + 10 photo bonus

  // Second approve attempt must fail with 409 and NOT award double points
  const secondApprove = await request(adminApp)
    .patch(`/api/admin/reports/${reportId}/decision`)
    .send({ decision: 'approve' });
  assert.equal(secondApprove.status, 409);

  // Points summary & leaderboard
  const pointsAfter = await request(userApp).get('/api/me/points');
  assert.equal(pointsAfter.body.data.totalPoints, 60);
  assert.equal(pointsAfter.body.data.approvedReports, 1);
  assert.equal(pointsAfter.body.data.transactions.length, 1);
  assert.equal(pointsAfter.body.data.transactions[0].basePoints, 50);
  assert.equal(pointsAfter.body.data.transactions[0].bonusPoints, 10);
  assert.equal(pointsAfter.body.data.leaderboard[0].displayName, 'Budi S.');
  assert.equal(pointsAfter.body.data.leaderboard[0].totalPoints, 60);

  // Approved report cannot be edited by user
  const editApproved = await request(userApp)
    .patch(`/api/me/reports/${reportId}`)
    .send({
      category: 'other',
      reason: 'Mencoba mengedit laporan yang sudah disetujui.',
    });
  assert.equal(editApproved.status, 409);
});

test('Report & Reward: Approve tanpa foto memberikan +50 poin (tanpa bonus foto)', async () => {
  const store = setupStore();
  const { app: userApp } = buildApp({ id: USER_A, role: 'user' }, store);
  const { app: adminApp } = buildApp({ id: ADMIN_1, role: 'admin' }, store);

  const createRes = await request(userApp)
    .post('/api/me/reports')
    .send({
      placeId: PLACE_1,
      category: 'closed',
      reason: 'Lokasi ini sudah tutup permanen sejak awal bulan lalu.',
      photos: [],
    });
  const reportId = createRes.body.data.id;

  const approveRes = await request(adminApp)
    .patch(`/api/admin/reports/${reportId}/decision`)
    .send({ decision: 'approve' });

  assert.equal(approveRes.status, 200);
  assert.equal(approveRes.body.data.pointsAwarded, 50);
});

test('Report & Reward: Request Revision, User Edit & Resubmit menjadi Pending, lalu Reject tidak memberi poin', async () => {
  const store = setupStore();
  const { app: userApp } = buildApp({ id: USER_A, role: 'user' }, store);
  const { app: adminApp } = buildApp({ id: ADMIN_1, role: 'admin' }, store);

  const createRes = await request(userApp)
    .post('/api/me/reports')
    .send({
      placeId: PLACE_1,
      category: 'poor_service',
      reason: 'Petugas tidak membantu penumpang kursi roda.',
      photos: [],
    });
  const reportId = createRes.body.data.id;

  // Admin requests revision (requires note)
  const badRevision = await request(adminApp)
    .patch(`/api/admin/reports/${reportId}/decision`)
    .send({ decision: 'request_revision', note: 'ab' });
  assert.equal(badRevision.status, 400);

  const revisionRes = await request(adminApp)
    .patch(`/api/admin/reports/${reportId}/decision`)
    .send({ decision: 'request_revision', note: 'Mohon sertakan waktu kejadian dan foto jika ada.' });
  assert.equal(revisionRes.status, 200);
  assert.equal(revisionRes.body.data.status, 'revision_required');
  assert.equal(revisionRes.body.data.adminNote, 'Mohon sertakan waktu kejadian dan foto jika ada.');

  // User edits and resubmits -> status goes back to pending
  const resubmitRes = await request(userApp)
    .patch(`/api/me/reports/${reportId}`)
    .send({
      category: 'poor_service',
      reason: 'Kejadian tanggal 10 Desember pukul 14:00, petugas loket menolak membantu akses lift.',
      keepImageIds: [],
      newPhotos: [{ fileName: 'bukti.png', dataUrl: VALID_PNG }],
    });
  assert.equal(resubmitRes.status, 200);
  assert.equal(resubmitRes.body.data.status, 'pending');
  assert.equal(resubmitRes.body.data.images.length, 1);

  // Admin rejects -> status becomes rejected, 0 points, cannot edit anymore
  const rejectRes = await request(adminApp)
    .patch(`/api/admin/reports/${reportId}/decision`)
    .send({ decision: 'reject', reason: 'Foto bukti tidak menunjukkan lokasi yang dilaporkan.' });
  assert.equal(rejectRes.status, 200);
  assert.equal(rejectRes.body.data.status, 'rejected');
  assert.equal(rejectRes.body.data.pointsAwarded, 0);
  assert.equal(rejectRes.body.data.history.length, 4);

  const pointsRes = await request(userApp).get('/api/me/points');
  assert.equal(pointsRes.body.data.totalPoints, 0);
  assert.equal(pointsRes.body.data.rejectedReports, 1);

  const editRejected = await request(userApp)
    .patch(`/api/me/reports/${reportId}`)
    .send({
      category: 'poor_service',
      reason: 'Mencoba edit setelah ditolak.',
    });
  assert.equal(editRejected.status, 409);
});
