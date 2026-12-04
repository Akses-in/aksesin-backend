import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getPrisma } from '../lib/prisma.js';

export const ASPECT_KEYS = [
  'wheelchair',
  'tactilePath',
  'rampElevator',
  'toilet',
  'entrance',
  'facilities',
] as const;

export type AspectKey = (typeof ASPECT_KEYS)[number];

export const ASPECT_LABELS: Record<AspectKey, string> = {
  wheelchair: 'Akses Pengguna Kursi Roda',
  tactilePath: 'Jalur Khusus Disabilitas (Guiding Block)',
  rampElevator: 'Akses Tangga & Lift / Ramp',
  toilet: 'Toilet Ramah Disabilitas',
  entrance: 'Kemudahan Akses Masuk & Keluar',
  facilities: 'Fasilitas Pendukung Lainnya',
};

export type AspectRatings = {
  [K in AspectKey]?: number | null | undefined;
};

export interface PlaceReview {
  id: string;
  placeId: string;
  userId: string;
  userName: string;
  rating: number;
  aspectRatings: AspectRatings;
  comment: string;
  photos: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ReviewSummary {
  averageRating: number;
  totalReviews: number;
  ratingDistribution: { 1: number; 2: number; 3: number; 4: number; 5: number };
  aspectAverages: Record<AspectKey, number | null>;
}

export class ReviewDomainError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ReviewDomainError';
    this.status = status;
    this.code = code;
  }
}

export const createPlaceReviewSchema = z.strictObject({
  rating: z.coerce
    .number()
    .int()
    .min(1, 'Rating minimal 1 bintang.')
    .max(5, 'Rating maksimal 5 bintang.'),
  aspectRatings: z
    .strictObject({
      wheelchair: z.coerce.number().int().min(1).max(5).nullable().optional(),
      tactilePath: z.coerce.number().int().min(1).max(5).nullable().optional(),
      rampElevator: z.coerce.number().int().min(1).max(5).nullable().optional(),
      toilet: z.coerce.number().int().min(1).max(5).nullable().optional(),
      entrance: z.coerce.number().int().min(1).max(5).nullable().optional(),
      facilities: z.coerce.number().int().min(1).max(5).nullable().optional(),
    })
    .default({}),
  comment: z
    .string()
    .trim()
    .min(1, 'Komentar tidak boleh kosong.')
    .max(2000, 'Komentar maksimal 2000 karakter.'),
  photos: z.array(z.string().trim().max(1_500_000)).max(10).default([]),
  userName: z.string().trim().max(100).optional(),
});

export type CreatePlaceReviewInput = z.infer<typeof createPlaceReviewSchema>;

export const updatePlaceReviewSchema = z.strictObject({
  rating: z.coerce.number().int().min(1).max(5).optional(),
  aspectRatings: z
    .strictObject({
      wheelchair: z.coerce.number().int().min(1).max(5).nullable().optional(),
      tactilePath: z.coerce.number().int().min(1).max(5).nullable().optional(),
      rampElevator: z.coerce.number().int().min(1).max(5).nullable().optional(),
      toilet: z.coerce.number().int().min(1).max(5).nullable().optional(),
      entrance: z.coerce.number().int().min(1).max(5).nullable().optional(),
      facilities: z.coerce.number().int().min(1).max(5).nullable().optional(),
    })
    .optional(),
  comment: z
    .string()
    .trim()
    .min(1, 'Komentar tidak boleh kosong.')
    .max(2000, 'Komentar maksimal 2000 karakter.')
    .optional(),
  photos: z.array(z.string().trim().max(1_500_000)).max(10).optional(),
});

export type UpdatePlaceReviewInput = z.infer<typeof updatePlaceReviewSchema>;

export const reviewSortSchema = z.enum(['newest', 'highest', 'lowest']).default('newest');
export type ReviewSortOption = z.infer<typeof reviewSortSchema>;

export function calculateReviewSummary(reviews: PlaceReview[]): ReviewSummary {
  const totalReviews = reviews.length;
  const ratingDistribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  const aspectTotals: Record<AspectKey, { sum: number; count: number }> = {
    wheelchair: { sum: 0, count: 0 },
    tactilePath: { sum: 0, count: 0 },
    rampElevator: { sum: 0, count: 0 },
    toilet: { sum: 0, count: 0 },
    entrance: { sum: 0, count: 0 },
    facilities: { sum: 0, count: 0 },
  };

  let totalRatingSum = 0;

  for (const r of reviews) {
    const roundedRating = Math.round(r.rating) as 1 | 2 | 3 | 4 | 5;
    if (roundedRating >= 1 && roundedRating <= 5) {
      ratingDistribution[roundedRating]++;
    }
    totalRatingSum += r.rating;

    for (const key of ASPECT_KEYS) {
      const val = r.aspectRatings[key];
      if (typeof val === 'number' && val >= 1 && val <= 5) {
        aspectTotals[key].sum += val;
        aspectTotals[key].count++;
      }
    }
  }

  const averageRating = totalReviews > 0 ? Number((totalRatingSum / totalReviews).toFixed(1)) : 0;

  const aspectAverages: Record<AspectKey, number | null> = {
    wheelchair: null,
    tactilePath: null,
    rampElevator: null,
    toilet: null,
    entrance: null,
    facilities: null,
  };

  for (const key of ASPECT_KEYS) {
    if (aspectTotals[key].count > 0) {
      aspectAverages[key] = Number((aspectTotals[key].sum / aspectTotals[key].count).toFixed(1));
    }
  }

  return {
    averageRating,
    totalReviews,
    ratingDistribution,
    aspectAverages,
  };
}

export function sortReviews(reviews: PlaceReview[], sort: ReviewSortOption): PlaceReview[] {
  const copy = [...reviews];
  if (sort === 'highest') {
    return copy.sort((a, b) => b.rating - a.rating || b.createdAt.localeCompare(a.createdAt));
  }
  if (sort === 'lowest') {
    return copy.sort((a, b) => a.rating - b.rating || b.createdAt.localeCompare(a.createdAt));
  }
  return copy.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export interface PlaceReviewStore {
  listByPlace(placeId: string, sort?: ReviewSortOption): Promise<{ items: PlaceReview[]; summary: ReviewSummary }>;
  getReview(reviewId: string): Promise<PlaceReview | null>;
  createOrUpdateReview(
    userId: string,
    userName: string,
    placeId: string,
    input: CreatePlaceReviewInput,
  ): Promise<PlaceReview>;
  updateReview(
    userId: string,
    reviewId: string,
    input: UpdatePlaceReviewInput,
  ): Promise<PlaceReview>;
  deleteReview(userId: string, reviewId: string): Promise<boolean>;
  listByUser(userId: string): Promise<PlaceReview[]>;
}

export function createInMemoryPlaceReviewStore(initialReviews: PlaceReview[] = []): PlaceReviewStore {
  const reviews = new Map<string, PlaceReview>();
  for (const r of initialReviews) {
    reviews.set(r.id, r);
  }

  return {
    async listByPlace(placeId: string, sort: ReviewSortOption = 'newest') {
      const placeItems = Array.from(reviews.values()).filter((r) => r.placeId === placeId);
      const summary = calculateReviewSummary(placeItems);
      const sorted = sortReviews(placeItems, sort);
      return { items: sorted, summary };
    },

    async getReview(reviewId: string) {
      return reviews.get(reviewId) ?? null;
    },

    async createOrUpdateReview(userId: string, userName: string, placeId: string, input: CreatePlaceReviewInput) {
      const now = new Date().toISOString();
      const existing = Array.from(reviews.values()).find((r) => r.userId === userId && r.placeId === placeId);
      if (existing) {
        const updated: PlaceReview = {
          ...existing,
          userName: input.userName || userName || existing.userName,
          rating: input.rating,
          aspectRatings: { ...existing.aspectRatings, ...input.aspectRatings },
          comment: input.comment,
          photos: input.photos,
          updatedAt: now,
        };
        reviews.set(existing.id, updated);
        return updated;
      }

      const id = randomUUID();
      const record: PlaceReview = {
        id,
        placeId,
        userId,
        userName: input.userName || userName || 'Pengguna Aksesin',
        rating: input.rating,
        aspectRatings: input.aspectRatings ?? {},
        comment: input.comment,
        photos: input.photos ?? [],
        createdAt: now,
        updatedAt: now,
      };
      reviews.set(id, record);
      return record;
    },

    async updateReview(userId: string, reviewId: string, input: UpdatePlaceReviewInput) {
      const existing = reviews.get(reviewId);
      if (!existing) {
        throw new ReviewDomainError(404, 'REVIEW_NOT_FOUND', 'Review tidak ditemukan.');
      }
      if (existing.userId !== userId) {
        throw new ReviewDomainError(403, 'FORBIDDEN', 'Hanya pembuat review yang dapat mengedit review.');
      }

      const updated: PlaceReview = {
        ...existing,
        rating: input.rating ?? existing.rating,
        aspectRatings: input.aspectRatings ? { ...existing.aspectRatings, ...input.aspectRatings } : existing.aspectRatings,
        comment: input.comment ?? existing.comment,
        photos: input.photos ?? existing.photos,
        updatedAt: new Date().toISOString(),
      };
      reviews.set(reviewId, updated);
      return updated;
    },

    async deleteReview(userId: string, reviewId: string) {
      const existing = reviews.get(reviewId);
      if (!existing) return false;
      if (existing.userId !== userId) {
        throw new ReviewDomainError(403, 'FORBIDDEN', 'Hanya pembuat review yang dapat menghapus review.');
      }
      return reviews.delete(reviewId);
    },

    async listByUser(userId: string) {
      return Array.from(reviews.values())
        .filter((r) => r.userId === userId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
  };
}

export function createPrismaPlaceReviewStore(): PlaceReviewStore {
  type RawReviewRow = {
    id: string;
    place_id: string;
    user_id: string;
    user_name: string;
    rating: number;
    rating_wheelchair: number | null;
    rating_tactile_path: number | null;
    rating_ramp_elevator: number | null;
    rating_toilet: number | null;
    rating_entrance: number | null;
    rating_facilities: number | null;
    comment: string;
    photos: string[];
    created_at: Date;
    updated_at: Date;
  };

  function rowToReview(r: RawReviewRow): PlaceReview {
    return {
      id: r.id,
      placeId: r.place_id,
      userId: r.user_id,
      userName: r.user_name || 'Pengguna Aksesin',
      rating: r.rating,
      aspectRatings: {
        wheelchair: r.rating_wheelchair,
        tactilePath: r.rating_tactile_path,
        rampElevator: r.rating_ramp_elevator,
        toilet: r.rating_toilet,
        entrance: r.rating_entrance,
        facilities: r.rating_facilities,
      },
      comment: r.comment,
      photos: Array.isArray(r.photos) ? r.photos : [],
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    };
  }

  return {
    async listByPlace(placeId: string, sort: ReviewSortOption = 'newest') {
      const db = getPrisma();
      const rows = await db.$queryRaw<RawReviewRow[]>`
        SELECT 
          id, place_id, user_id, user_name, rating,
          rating_wheelchair, rating_tactile_path, rating_ramp_elevator,
          rating_toilet, rating_entrance, rating_facilities,
          comment, photos, created_at, updated_at
        FROM public.place_reviews
        WHERE place_id = ${placeId}::uuid
        ORDER BY created_at DESC`;

      const allReviews = rows.map(rowToReview);
      const summary = calculateReviewSummary(allReviews);
      const sorted = sortReviews(allReviews, sort);

      return { items: sorted, summary };
    },

    async getReview(reviewId: string) {
      const db = getPrisma();
      const rows = await db.$queryRaw<RawReviewRow[]>`
        SELECT 
          id, place_id, user_id, user_name, rating,
          rating_wheelchair, rating_tactile_path, rating_ramp_elevator,
          rating_toilet, rating_entrance, rating_facilities,
          comment, photos, created_at, updated_at
        FROM public.place_reviews
        WHERE id = ${reviewId}::uuid
        LIMIT 1`;

      return rows[0] ? rowToReview(rows[0]) : null;
    },

    async createOrUpdateReview(userId: string, userName: string, placeId: string, input: CreatePlaceReviewInput) {
      const db = getPrisma();
      const name = input.userName || userName || 'Pengguna Aksesin';
      const aspects = input.aspectRatings || {};

      const rows = await db.$queryRaw<RawReviewRow[]>`
        INSERT INTO public.place_reviews (
          user_id, place_id, user_name, rating,
          rating_wheelchair, rating_tactile_path, rating_ramp_elevator,
          rating_toilet, rating_entrance, rating_facilities,
          comment, photos, updated_at
        )
        VALUES (
          ${userId}::uuid,
          ${placeId}::uuid,
          ${name},
          ${input.rating},
          ${aspects.wheelchair ?? null},
          ${aspects.tactilePath ?? null},
          ${aspects.rampElevator ?? null},
          ${aspects.toilet ?? null},
          ${aspects.entrance ?? null},
          ${aspects.facilities ?? null},
          ${input.comment},
          ${input.photos || []}::text[],
          now()
        )
        ON CONFLICT (user_id, place_id) DO UPDATE SET
          user_name = EXCLUDED.user_name,
          rating = EXCLUDED.rating,
          rating_wheelchair = EXCLUDED.rating_wheelchair,
          rating_tactile_path = EXCLUDED.rating_tactile_path,
          rating_ramp_elevator = EXCLUDED.rating_ramp_elevator,
          rating_toilet = EXCLUDED.rating_toilet,
          rating_entrance = EXCLUDED.rating_entrance,
          rating_facilities = EXCLUDED.rating_facilities,
          comment = EXCLUDED.comment,
          photos = EXCLUDED.photos,
          updated_at = now()
        RETURNING *`;

      if (!rows[0]) {
        throw new ReviewDomainError(500, 'CREATE_REVIEW_FAILED', 'Gagal menyimpan review.');
      }
      return rowToReview(rows[0]);
    },

    async updateReview(userId: string, reviewId: string, input: UpdatePlaceReviewInput) {
      const db = getPrisma();
      const existing = await this.getReview(reviewId);
      if (!existing) {
        throw new ReviewDomainError(404, 'REVIEW_NOT_FOUND', 'Review tidak ditemukan.');
      }
      if (existing.userId !== userId) {
        throw new ReviewDomainError(403, 'FORBIDDEN', 'Hanya pembuat review yang dapat mengedit review.');
      }

      const rating = input.rating ?? existing.rating;
      const aspects = { ...existing.aspectRatings, ...input.aspectRatings };
      const comment = input.comment ?? existing.comment;
      const photos = input.photos ?? existing.photos;

      const rows = await db.$queryRaw<RawReviewRow[]>`
        UPDATE public.place_reviews SET
          rating = ${rating},
          rating_wheelchair = ${aspects.wheelchair ?? null},
          rating_tactile_path = ${aspects.tactilePath ?? null},
          rating_ramp_elevator = ${aspects.rampElevator ?? null},
          rating_toilet = ${aspects.toilet ?? null},
          rating_entrance = ${aspects.entrance ?? null},
          rating_facilities = ${aspects.facilities ?? null},
          comment = ${comment},
          photos = ${photos}::text[],
          updated_at = now()
        WHERE id = ${reviewId}::uuid AND user_id = ${userId}::uuid
        RETURNING *`;

      if (!rows[0]) {
        throw new ReviewDomainError(500, 'UPDATE_REVIEW_FAILED', 'Gagal memperbarui review.');
      }
      return rowToReview(rows[0]);
    },

    async deleteReview(userId: string, reviewId: string) {
      const db = getPrisma();
      const existing = await this.getReview(reviewId);
      if (!existing) return false;
      if (existing.userId !== userId) {
        throw new ReviewDomainError(403, 'FORBIDDEN', 'Hanya pembuat review yang dapat menghapus review.');
      }

      const count = await db.$executeRaw`
        DELETE FROM public.place_reviews
        WHERE id = ${reviewId}::uuid AND user_id = ${userId}::uuid`;

      return count > 0;
    },

    async listByUser(userId: string) {
      const db = getPrisma();
      const rows = await db.$queryRaw<RawReviewRow[]>`
        SELECT 
          id, place_id, user_id, user_name, rating,
          rating_wheelchair, rating_tactile_path, rating_ramp_elevator,
          rating_toilet, rating_entrance, rating_facilities,
          comment, photos, created_at, updated_at
        FROM public.place_reviews
        WHERE user_id = ${userId}::uuid
        ORDER BY created_at DESC`;

      return rows.map(rowToReview);
    },
  };
}
