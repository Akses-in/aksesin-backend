import { z } from 'zod';
import { formatAuthorName } from '../lib/display-name.js';
import { getPrisma } from '../lib/prisma.js';

// PBI-12: galeri foto fasilitas. Sumbernya foto di review (place_reviews.photos), hanya dibaca.
export const DEFAULT_PHOTO_LIMIT = 12;
export const MAX_PHOTO_LIMIT = 24;
export const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
const MAX_EXTERNAL_URL_LENGTH = 2048;

export class PlacePhotoError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'PlacePhotoError';
    this.status = status;
    this.code = code;
  }
}

export const photoListParamsSchema = z.strictObject({
  id: z.uuid({ message: 'ID tempat tidak valid.' }),
});

export const photoListQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1, 'Minimal 1 foto per permintaan.')
    .max(MAX_PHOTO_LIMIT, `Maksimal ${MAX_PHOTO_LIMIT} foto per permintaan.`)
    .default(DEFAULT_PHOTO_LIMIT),
  cursor: z.string().regex(/^\d{1,6}$/, 'Cursor tidak valid.').transform(Number).optional(),
});

export const photoFileParamsSchema = z.strictObject({
  id: z.uuid({ message: 'ID tempat tidak valid.' }),
  reviewId: z.uuid({ message: 'ID ulasan tidak valid.' }),
  index: z.string().regex(/^\d{1,2}$/, 'Nomor foto tidak valid.').transform(Number),
});

const STORED_PHOTO_PREFIX = /^data:image\/(jpeg|png|webp);base64,/;

export type PhotoValueKind = { kind: 'stored' } | { kind: 'external'; url: string };

// Hanya data URL gambar JPEG, PNG, WebP atau URL https yang valid yang dianggap foto.
// SVG, javascript:, http biasa, dan teks lain diabaikan supaya tidak pernah diteruskan ke browser.
export function classifyPhotoValue(value: unknown): PhotoValueKind | null {
  if (typeof value !== 'string') return null;
  if (STORED_PHOTO_PREFIX.test(value.slice(0, 32))) return { kind: 'stored' };
  if (value.length <= MAX_EXTERNAL_URL_LENGTH && value.startsWith('https://')) {
    try {
      const url = new URL(value);
      if (url.protocol === 'https:' && url.hostname && !url.username && !url.password) {
        return { kind: 'external', url: url.href };
      }
    } catch {
      return null;
    }
  }
  return null;
}

export type ImageContentType = 'image/jpeg' | 'image/png' | 'image/webp';

// Jenis gambar ditentukan dari byte awal file, bukan dari label yang ditulis klien.
export function detectImageType(bytes: Uint8Array): ImageContentType | null {
  const startsWith = (signature: number[], offset = 0) => signature.every((byte, i) => bytes[offset + i] === byte);
  if (startsWith([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith([0x52, 0x49, 0x46, 0x46]) && startsWith([0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  return null;
}

export function decodeStoredPhoto(value: string): { contentType: ImageContentType; bytes: Buffer } | null {
  if (!STORED_PHOTO_PREFIX.test(value.slice(0, 32))) return null;
  const base64 = value.slice(value.indexOf(',') + 1).replace(/\s+/g, '');
  if (!base64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return null;
  const bytes = Buffer.from(base64, 'base64');
  if (!bytes.length || bytes.length > MAX_PHOTO_BYTES) return null;
  const contentType = detectImageType(bytes);
  return contentType ? { contentType, bytes } : null;
}

export interface PhotoRow {
  reviewId: string;
  index: number;
  externalUrl: string | null;
  authorFullName: string | null;
  reviewedAt: string;
}

export interface PlacePhoto {
  id: string;
  reviewId: string;
  index: number;
  src: string;
  external: boolean;
  authorName: string;
  reviewedAt: string;
}

export interface PlacePhotoStore {
  placeExists(placeId: string): Promise<boolean>;
  // Baris sudah tersaring ke data URL gambar atau https, terbaru dulu.
  listPhotos(placeId: string, offset: number, limit: number): Promise<PhotoRow[]>;
  getPhotoValue(placeId: string, reviewId: string, index: number): Promise<string | null>;
}

export function photoPath(placeId: string, reviewId: string, index: number): string {
  return `/api/places/${placeId}/photos/${reviewId}/${index}`;
}

export function createPlacePhotoService(store: PlacePhotoStore) {
  return {
    // Daftar galeri hanya berisi metadata. Isi base64 diambil per foto lewat endpoint terpisah.
    async list(placeId: string, query: { limit: number; cursor?: number | undefined }) {
      if (!(await store.placeExists(placeId))) {
        throw new PlacePhotoError(404, 'PLACE_NOT_FOUND', 'Tempat tidak ditemukan.');
      }
      const offset = query.cursor ?? 0;
      const rows = await store.listPhotos(placeId, offset, query.limit + 1);
      const items: PlacePhoto[] = rows.slice(0, query.limit).flatMap((row) => {
        let src = photoPath(placeId, row.reviewId, row.index);
        if (row.externalUrl !== null) {
          const value = classifyPhotoValue(row.externalUrl);
          if (value?.kind !== 'external') return [];
          src = value.url;
        }
        return [{
          id: `${row.reviewId}-${row.index}`,
          reviewId: row.reviewId,
          index: row.index,
          src,
          external: row.externalUrl !== null,
          authorName: formatAuthorName(row.authorFullName),
          reviewedAt: row.reviewedAt,
        }];
      });
      return { items, nextCursor: rows.length > query.limit ? String(offset + query.limit) : null };
    },

    async getFile(placeId: string, reviewId: string, index: number) {
      const value = await store.getPhotoValue(placeId, reviewId, index);
      const kind = classifyPhotoValue(value);
      if (!value || !kind) throw new PlacePhotoError(404, 'PHOTO_NOT_FOUND', 'Foto tidak ditemukan.');
      // Foto https sudah dikirim langsung di daftar galeri. Backend tidak mengambil URL luar.
      if (kind.kind === 'external') throw new PlacePhotoError(404, 'PHOTO_EXTERNAL', 'Foto ini tersimpan di luar Aksesin.');
      const decoded = decodeStoredPhoto(value);
      if (!decoded) throw new PlacePhotoError(404, 'PHOTO_UNAVAILABLE', 'Foto tidak tersedia.');
      return decoded;
    },
  };
}

export type PlacePhotoService = ReturnType<typeof createPlacePhotoService>;

export function toPlacePhotoError(error: unknown): PlacePhotoError | null {
  if (error instanceof PlacePhotoError) return error;
  if (typeof error === 'object' && error !== null) {
    const value = error as { code?: unknown; message?: unknown; meta?: unknown };
    const text = `${String(value.code ?? '')} ${String(value.message ?? '')} ${JSON.stringify(value.meta ?? {})}`;
    if (/42P01|does not exist/i.test(text)) {
      return new PlacePhotoError(503, 'GALLERY_UNAVAILABLE', 'Galeri foto belum tersedia. Coba lagi nanti.');
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Store in-memory untuk test
// ---------------------------------------------------------------------------

export interface InMemoryReview {
  id: string;
  placeId: string;
  userId: string;
  photos: string[];
  updatedAt: string;
}

export function createInMemoryPlacePhotoStore(seed: {
  placeIds: string[];
  reviews?: InMemoryReview[];
  userNames?: Record<string, string | null>;
}): PlacePhotoStore {
  const reviews = seed.reviews ?? [];
  return {
    async placeExists(placeId) {
      return seed.placeIds.includes(placeId);
    },
    async listPhotos(placeId, offset, limit) {
      return reviews
        .filter((review) => review.placeId === placeId)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
        .flatMap((review) => review.photos.flatMap((value, index) => {
          const kind = classifyPhotoValue(value);
          if (!kind) return [];
          return [{
            reviewId: review.id,
            index,
            externalUrl: kind.kind === 'external' ? value : null,
            authorFullName: seed.userNames?.[review.userId] ?? null,
            reviewedAt: review.updatedAt,
          }];
        }))
        .slice(offset, offset + limit);
    },
    async getPhotoValue(placeId, reviewId, index) {
      const review = reviews.find((item) => item.id === reviewId && item.placeId === placeId);
      return review?.photos.at(index) ?? null;
    },
  };
}

// ---------------------------------------------------------------------------
// Store PostgreSQL dengan raw SQL berparameter
// ---------------------------------------------------------------------------

type PhotoDbRow = {
  review_id: string;
  photo_index: number;
  external_url: string | null;
  author_full_name: string | null;
  reviewed_at: Date;
};

export function createPrismaPlacePhotoStore(): PlacePhotoStore {
  return {
    async placeExists(placeId) {
      const rows = await getPrisma().$queryRaw<{ id: string }[]>`
        SELECT id FROM public.places WHERE id = ${placeId}::uuid`;
      return rows.length > 0;
    },

    // Penyaringan dilakukan di SQL dari awalan teks, jadi base64 tidak ikut terbaca untuk daftar.
    async listPhotos(placeId, offset, limit) {
      const rows = await getPrisma().$queryRaw<PhotoDbRow[]>`
        SELECT r.id AS review_id, (p.ord - 1)::int AS photo_index, r.updated_at AS reviewed_at,
          u.raw_user_meta_data->>'full_name' AS author_full_name,
          CASE WHEN left(p.value, 8) = 'https://' THEN p.value END AS external_url
        FROM public.place_reviews AS r
        CROSS JOIN LATERAL unnest(r.photos) WITH ORDINALITY AS p(value, ord)
        LEFT JOIN auth.users AS u ON u.id = r.user_id
        WHERE r.place_id = ${placeId}::uuid
          AND (
            left(p.value, 23) ~ '^data:image/(jpeg|png|webp);base64,'
            OR (left(p.value, 8) = 'https://' AND length(p.value) <= 2048)
          )
        ORDER BY r.updated_at DESC, r.id ASC, p.ord ASC
        LIMIT ${limit}::int OFFSET ${offset}::int`;
      return rows.map((row) => ({
        reviewId: row.review_id,
        index: row.photo_index,
        externalUrl: row.external_url,
        authorFullName: row.author_full_name,
        reviewedAt: row.reviewed_at.toISOString(),
      }));
    },

    async getPhotoValue(placeId, reviewId, index) {
      const [row] = await getPrisma().$queryRaw<{ value: string | null }[]>`
        SELECT r.photos[${index + 1}::int] AS value
        FROM public.place_reviews AS r
        WHERE r.id = ${reviewId}::uuid AND r.place_id = ${placeId}::uuid`;
      return row?.value ?? null;
    },
  };
}
