import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import request from 'supertest';
import { createPlaceReviewsRouter } from '../src/routes/place-reviews.js';
import { createUserActivitiesRouter } from '../src/routes/user-activities.js';
import {
  createInMemoryPlaceReviewStore,
  createPlaceReviewSchema,
  calculateReviewSummary,
  sortReviews,
  type PlaceReview,
} from '../src/services/place-review.js';
import { createInMemoryActivityStore } from '../src/services/user-activity.js';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const PLACE_1 = '44444444-4444-4444-8444-444444444444';
const PLACE_2 = '55555555-5555-4555-8555-555555555555';

function buildApp(currentUserId: string | null = USER_A, initialStore = createInMemoryPlaceReviewStore()) {
  const app = express();
  app.use(express.json());

  const router = createPlaceReviewsRouter({
    store: initialStore,
    authResolver: async () => (currentUserId ? { id: currentUserId, role: 'user' } : null),
  });

  app.use('/api', router);
  return { app, store: initialStore };
}

test('Fitur Review: menolak membuat review tanpa autentikasi (401 UNAUTHORIZED)', async () => {
  const { app } = buildApp(null);
  const res = await request(app)
    .post(`/api/places/${PLACE_1}/reviews`)
    .send({
      rating: 5,
      comment: 'Tempat sangat ramah kursi roda dan toilet aksesibel bersih.',
    });

  assert.equal(res.status, 401);
  assert.equal(res.body.error.code, 'UNAUTHORIZED');
});

test('Fitur Review: membuat review baru dengan rating multi-aspek, komentar, dan foto pendukung', async () => {
  const { app } = buildApp(USER_A);
  const payload = {
    rating: 5,
    aspectRatings: {
      wheelchair: 5,
      tactilePath: 4,
      rampElevator: 5,
      toilet: 5,
      entrance: 4,
      facilities: 5,
    },
    comment: 'Pintu masuk landai, ramp tersedia di setiap sudut, dan toilet disabilitas sangat luas.',
    photos: ['data:image/jpeg;base64,samplephoto1', 'data:image/jpeg;base64,samplephoto2'],
    userName: 'Budi Santoso',
  };

  const res = await request(app)
    .post(`/api/places/${PLACE_1}/reviews`)
    .send(payload);

  assert.equal(res.status, 201);
  assert.equal(res.body.data.userId, USER_A);
  assert.equal(res.body.data.placeId, PLACE_1);
  assert.equal(res.body.data.rating, 5);
  assert.equal(res.body.data.userName, 'Budi Santoso');
  assert.equal(res.body.data.aspectRatings.wheelchair, 5);
  assert.equal(res.body.data.aspectRatings.toilet, 5);
  assert.equal(res.body.data.photos.length, 2);
  assert.ok(res.body.data.comment.includes('Pintu masuk landai'));
});

test('Fitur Review: validasi skema pembuatan review', () => {
  // Invalid: rating 0 (harus 1-5)
  const invalidRating = createPlaceReviewSchema.safeParse({
    rating: 0,
    comment: 'Komentar',
  });
  assert.equal(invalidRating.success, false);

  // Invalid: rating 6
  const invalidHighRating = createPlaceReviewSchema.safeParse({
    rating: 6,
    comment: 'Komentar',
  });
  assert.equal(invalidHighRating.success, false);

  // Invalid: komentar kosong
  const emptyComment = createPlaceReviewSchema.safeParse({
    rating: 4,
    comment: '   ',
  });
  assert.equal(emptyComment.success, false);

  // Valid: aspect ratings parsial
  const validPartial = createPlaceReviewSchema.safeParse({
    rating: 4,
    aspectRatings: {
      wheelchair: 4,
      toilet: null,
    },
    comment: 'Bagus dan ramah disabilitas.',
  });
  assert.equal(validPartial.success, true);
});

test('Fitur Review: mengambil review lokasi publik dengan rangkuman rating & aspek', async () => {
  const store = createInMemoryPlaceReviewStore([
    {
      id: 'rev-1',
      placeId: PLACE_1,
      userId: USER_A,
      userName: 'Ahmad',
      rating: 5,
      aspectRatings: { wheelchair: 5, toilet: 5, entrance: 5 },
      comment: 'Akses sangat baik.',
      photos: [],
      createdAt: '2026-11-20T10:00:00Z',
      updatedAt: '2026-11-20T10:00:00Z',
    },
    {
      id: 'rev-2',
      placeId: PLACE_1,
      userId: USER_B,
      userName: 'Siti',
      rating: 3,
      aspectRatings: { wheelchair: 3, toilet: 4, entrance: 3 },
      comment: 'Ramp agak curam.',
      photos: ['https://example.com/ramp.jpg'],
      createdAt: '2026-11-21T10:00:00Z',
      updatedAt: '2026-11-21T10:00:00Z',
    },
  ]);

  const { app } = buildApp(null, store);
  const res = await request(app).get(`/api/places/${PLACE_1}/reviews`);

  assert.equal(res.status, 200);
  assert.equal(res.body.data.items.length, 2);
  assert.equal(res.body.data.summary.totalReviews, 2);
  assert.equal(res.body.data.summary.averageRating, 4.0); // (5 + 3) / 2
  assert.equal(res.body.data.summary.ratingDistribution[5], 1);
  assert.equal(res.body.data.summary.ratingDistribution[3], 1);
  assert.equal(res.body.data.summary.aspectAverages.wheelchair, 4.0);
  assert.equal(res.body.data.summary.aspectAverages.toilet, 4.5);
});

test('Fitur Review: pengurutan review (newest, highest, lowest)', async () => {
  const reviews: PlaceReview[] = [
    {
      id: 'rev-1',
      placeId: PLACE_1,
      userId: USER_A,
      userName: 'A',
      rating: 2,
      aspectRatings: {},
      comment: 'Cukup',
      photos: [],
      createdAt: '2026-11-19T10:00:00Z',
      updatedAt: '2026-11-19T10:00:00Z',
    },
    {
      id: 'rev-2',
      placeId: PLACE_1,
      userId: USER_B,
      userName: 'B',
      rating: 5,
      aspectRatings: {},
      comment: 'Hebat',
      photos: [],
      createdAt: '2026-11-20T10:00:00Z',
      updatedAt: '2026-11-20T10:00:00Z',
    },
    {
      id: 'rev-3',
      placeId: PLACE_1,
      userId: 'user-c',
      userName: 'C',
      rating: 4,
      aspectRatings: {},
      comment: 'Bagus',
      photos: [],
      createdAt: '2026-11-21T10:00:00Z',
      updatedAt: '2026-11-21T10:00:00Z',
    },
  ];

  const newest = sortReviews(reviews, 'newest');
  assert.equal(newest[0]?.id, 'rev-3');

  const highest = sortReviews(reviews, 'highest');
  assert.equal(highest[0]?.id, 'rev-2'); // 5 stars
  assert.equal(highest[1]?.id, 'rev-3'); // 4 stars

  const lowest = sortReviews(reviews, 'lowest');
  assert.equal(lowest[0]?.id, 'rev-1'); // 2 stars
});

test('Fitur Review: edit dan hapus review milik sendiri dengan proteksi otorisasi', async () => {
  const reviewId = '88888888-8888-4888-8888-888888888888';
  const store = createInMemoryPlaceReviewStore([
    {
      id: reviewId,
      placeId: PLACE_1,
      userId: USER_A,
      userName: 'User A',
      rating: 4,
      aspectRatings: { wheelchair: 4 },
      comment: 'Ulasan lama',
      photos: [],
      createdAt: '2026-11-20T10:00:00Z',
      updatedAt: '2026-11-20T10:00:00Z',
    },
  ]);

  // User B tries to update User A's review -> 403 Forbidden
  const { app: appB } = buildApp(USER_B, store);
  const forbiddenRes = await request(appB)
    .put(`/api/places/${PLACE_1}/reviews/${reviewId}`)
    .send({ comment: 'Membajak review' });
  assert.equal(forbiddenRes.status, 403);

  // User A updates their own review -> 200 OK
  const { app: appA } = buildApp(USER_A, store);
  const updateRes = await request(appA)
    .put(`/api/places/${PLACE_1}/reviews/${reviewId}`)
    .send({
      rating: 5,
      comment: 'Ulasan baru yang sudah diperbarui: fasilitas lift sudah diperbaiki!',
    });
  assert.equal(updateRes.status, 200);
  assert.equal(updateRes.body.data.rating, 5);
  assert.ok(updateRes.body.data.comment.includes('Ulasan baru'));

  // User B tries to delete User A's review -> 403 Forbidden
  const deleteForbidden = await request(appB)
    .delete(`/api/places/${PLACE_1}/reviews/${reviewId}`);
  assert.equal(deleteForbidden.status, 403);

  // User A deletes their own review -> 200 OK
  const deleteOk = await request(appA)
    .delete(`/api/places/${PLACE_1}/reviews/${reviewId}`);
  assert.equal(deleteOk.status, 200);
  assert.equal(deleteOk.body.data.success, true);

  // Review is gone
  const afterList = await request(appA).get(`/api/places/${PLACE_1}/reviews`);
  assert.equal(afterList.body.data.items.length, 0);
});

test('Fitur Review: integrasi otomatis dengan riwayat aktivitas pengguna (/api/me/activities)', async () => {
  const activityStore = createInMemoryActivityStore({
    reviews: [
      {
        id: 'rev-act-1',
        userId: USER_A,
        placeId: PLACE_1,
        placeName: 'Stasiun MRT Bundaran HI',
        placeAddress: 'Jl. M.H. Thamrin, Jakarta',
        placeCategory: 'Stasiun MRT',
        rating: 5,
        comment: 'Akses lift cepat dan petugas sangat membantu pengguna disabilitas.',
        photos: [],
        createdAt: '2026-11-22T08:00:00Z',
      },
      {
        id: 'rev-act-2',
        userId: USER_A,
        placeId: PLACE_2,
        placeName: 'Taman Suropati',
        placeAddress: 'Menteng, Jakarta',
        placeCategory: 'Taman Publik',
        rating: 4,
        comment: 'Jalur kursi roda sudah memadai.',
        photos: [],
        createdAt: '2026-11-21T10:00:00Z',
      },
    ],
    savedPlaces: [
      {
        id: 'save-1',
        userId: USER_A,
        placeId: PLACE_1,
        placeName: 'Stasiun MRT Bundaran HI',
        placeAddress: 'Jl. M.H. Thamrin',
        placeCategory: 'Stasiun MRT',
        createdAt: '2026-11-20T08:00:00Z',
      },
    ],
  });

  const app = express();
  app.use(express.json());
  app.use('/api', createUserActivitiesRouter({
    store: activityStore,
    authResolver: async () => ({ id: USER_A, role: 'user' }),
  }));

  // Fetch all activities
  const res = await request(app).get('/api/me/activities');
  assert.equal(res.status, 200);
  assert.equal(res.body.data.items.length, 2); // 2 reviews (saved places are in /api/me/saved-places or separate)
  assert.equal(res.body.data.items[0].type, 'review');
  assert.equal(res.body.data.items[0].placeName, 'Stasiun MRT Bundaran HI');
  assert.equal(res.body.data.items[0].rating, 5);
  assert.ok(res.body.data.items[0].comment.includes('Akses lift'));

  // Filter type=review
  const reviewFilter = await request(app).get('/api/me/activities?type=review');
  assert.equal(reviewFilter.status, 200);
  assert.equal(reviewFilter.body.data.items.length, 2);

  // Check summary
  const summaryRes = await request(app).get('/api/me/activities/summary');
  assert.equal(summaryRes.status, 200);
  assert.equal(summaryRes.body.data.totalReviews, 2);
  assert.equal(summaryRes.body.data.totalActivities, 2);
});
