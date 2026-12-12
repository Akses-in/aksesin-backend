import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getPrisma } from '../lib/prisma.js';
import { ACCESSIBILITY_STATUSES, type AccessibilityStatus } from './osm-mapping.js';
import {
  SEARCH_FEATURES,
  SEARCH_SORT_OPTIONS,
  normalizeSearchCategory,
  type SearchCategory,
  type SearchFeature,
  type SearchSortOption,
} from './public-places.js';

export const MAX_SAVED_FILTERS_PER_USER = 30;
export const MAX_SEARCH_HISTORY_PER_USER = 20;

const searchFeatureSet = new Set<string>(SEARCH_FEATURES);
const charCount = (value: string) => Array.from(value).length;

export class PlaceSearchUserError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'PlaceSearchUserError';
    this.status = status;
    this.code = code;
  }
}

const filterNameSchema = z
  .string({
    error: (issue) =>
      issue.input === undefined ? 'Nama filter wajib diisi.' : 'Nama filter harus berupa teks.',
  })
  .trim()
  .min(1, 'Nama filter wajib diisi.')
  .refine((value) => charCount(value) >= 2, 'Nama filter minimal 2 karakter.')
  .refine((value) => charCount(value) <= 80, 'Nama filter maksimal 80 karakter.');

const queryTextSchema = z
  .string({ message: 'Kata kunci pencarian harus berupa teks.' })
  .trim()
  .max(100, 'Kata kunci pencarian maksimal 100 karakter.');

const nullableCategorySchema = z.preprocess(
  (value) => (value === '' || value === null || value === undefined ? null : value),
  z
    .union([
      z.null(),
      z
        .string({ message: 'Kategori tempat harus berupa teks.' })
        .trim()
        .transform((value) => normalizeSearchCategory(value))
        .refine((value): value is SearchCategory => value !== null, {
          message: 'Kategori tempat tidak dikenal.',
        }),
    ]),
);

const featuresArraySchema = z
  .array(z.string({ message: 'Fasilitas aksesibilitas harus berupa teks.' }), {
    message: 'Daftar fasilitas harus berupa array.',
  })
  .max(SEARCH_FEATURES.length, `Maksimal ${SEARCH_FEATURES.length} fasilitas aksesibilitas.`)
  .transform((values) => values.map((item) => item.trim().toLowerCase()).filter(Boolean))
  .refine((values) => values.every((item) => searchFeatureSet.has(item)), {
    message: 'Fasilitas aksesibilitas tidak dikenal.',
  })
  .transform((values): SearchFeature[] => {
    const unique = new Set(values);
    return SEARCH_FEATURES.filter((feature) => unique.has(feature));
  });

const nullableStatusSchema = z.preprocess(
  (value) => (value === '' || value === null || value === undefined ? null : value),
  z.union([
    z.null(),
    z.enum(ACCESSIBILITY_STATUSES, { message: 'Status aksesibilitas tidak dikenal.' }),
  ]),
);

const sortBySchema = z.enum(SEARCH_SORT_OPTIONS, {
  message: 'Pilihan urutan hasil tidak dikenal.',
});

export interface SearchCriteria {
  query: string;
  category: SearchCategory | null;
  features: SearchFeature[];
  status: AccessibilityStatus | null;
  sortBy: SearchSortOption;
}

export function hasActiveSearchCriteria(criteria: Pick<SearchCriteria, 'query' | 'category' | 'features' | 'status'>): boolean {
  return (
    criteria.query.trim().length > 0 ||
    criteria.category !== null ||
    criteria.features.length > 0 ||
    criteria.status !== null
  );
}

export function criteriaSignature(criteria: SearchCriteria): string {
  return JSON.stringify({
    query: criteria.query.trim().toLowerCase(),
    category: criteria.category,
    features: [...criteria.features].sort(),
    status: criteria.status,
    sortBy: criteria.sortBy,
  });
}

export const createSavedFilterSchema = z
  .strictObject({
    name: filterNameSchema,
    query: queryTextSchema.optional().default(''),
    category: nullableCategorySchema.optional().default(null),
    features: featuresArraySchema.optional().default([]),
    status: nullableStatusSchema.optional().default(null),
    sortBy: sortBySchema.optional().default('relevance'),
  })
  .superRefine((data, ctx) => {
    if (!hasActiveSearchCriteria(data)) {
      ctx.addIssue({
        code: 'custom',
        path: ['query'],
        message: 'Filter favorit harus memiliki minimal satu kata kunci atau kriteria filter.',
      });
    }
  });
export type CreateSavedFilterInput = z.infer<typeof createSavedFilterSchema>;

export const updateSavedFilterSchema = z
  .strictObject({
    name: filterNameSchema.optional(),
    query: queryTextSchema.optional(),
    category: nullableCategorySchema.optional(),
    features: featuresArraySchema.optional(),
    status: nullableStatusSchema.optional(),
    sortBy: sortBySchema.optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.query !== undefined ||
      data.category !== undefined ||
      data.features !== undefined ||
      data.status !== undefined ||
      data.sortBy !== undefined,
    { message: 'Tidak ada perubahan yang dikirim.' },
  );
export type UpdateSavedFilterInput = z.infer<typeof updateSavedFilterSchema>;

export const createSearchHistorySchema = z
  .strictObject({
    query: queryTextSchema.optional().default(''),
    category: nullableCategorySchema.optional().default(null),
    features: featuresArraySchema.optional().default([]),
    status: nullableStatusSchema.optional().default(null),
    sortBy: sortBySchema.optional().default('relevance'),
    resultCount: z.coerce
      .number({ message: 'Jumlah hasil harus berupa angka.' })
      .int({ message: 'Jumlah hasil harus berupa bilangan bulat.' })
      .min(0, 'Jumlah hasil minimal 0.')
      .max(100_000, 'Jumlah hasil tidak valid.')
      .default(0),
  })
  .superRefine((data, ctx) => {
    if (!hasActiveSearchCriteria(data)) {
      ctx.addIssue({
        code: 'custom',
        path: ['query'],
        message: 'Riwayat pencarian harus memiliki minimal satu kata kunci atau kriteria filter.',
      });
    }
  });
export type CreateSearchHistoryInput = z.infer<typeof createSearchHistorySchema>;

export const searchHistoryQuerySchema = z.strictObject({
  limit: z.coerce
    .number({ message: 'Batas jumlah riwayat harus berupa angka.' })
    .int({ message: 'Batas jumlah riwayat harus berupa bilangan bulat.' })
    .min(1, 'Batas jumlah riwayat minimal 1.')
    .max(MAX_SEARCH_HISTORY_PER_USER, `Maksimal ${MAX_SEARCH_HISTORY_PER_USER} riwayat pencarian.`)
    .default(10),
});

export const searchUserIdParamSchema = z.strictObject({
  id: z.uuid({ message: 'ID tidak valid.' }),
});

export interface SavedSearchFilter {
  id: string;
  name: string;
  query: string;
  category: SearchCategory | null;
  features: SearchFeature[];
  status: AccessibilityStatus | null;
  sortBy: SearchSortOption;
  createdAt: string;
  updatedAt: string;
}

export interface SearchHistoryEntry {
  id: string;
  query: string;
  category: SearchCategory | null;
  features: SearchFeature[];
  status: AccessibilityStatus | null;
  sortBy: SearchSortOption;
  resultCount: number;
  searchedAt: string;
}

export interface PlaceSearchUserStore {
  listFilters(userId: string): Promise<SavedSearchFilter[]>;
  createFilter(userId: string, input: CreateSavedFilterInput): Promise<SavedSearchFilter>;
  updateFilter(userId: string, filterId: string, patch: UpdateSavedFilterInput): Promise<SavedSearchFilter>;
  deleteFilter(userId: string, filterId: string): Promise<void>;

  listHistory(userId: string, limit: number): Promise<SearchHistoryEntry[]>;
  recordHistory(userId: string, input: CreateSearchHistoryInput): Promise<SearchHistoryEntry>;
  deleteHistoryItem(userId: string, historyId: string): Promise<void>;
  clearHistory(userId: string): Promise<number>;
}

function pgErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const record = error as {
    code?: unknown;
    meta?: { driverAdapterError?: { cause?: { originalCode?: unknown } } };
  };
  if (typeof record.meta?.driverAdapterError?.cause?.originalCode === 'string') {
    return record.meta.driverAdapterError.cause.originalCode;
  }
  return typeof record.code === 'string' ? record.code : undefined;
}

export function toPlaceSearchUserError(error: unknown): PlaceSearchUserError | null {
  if (error instanceof PlaceSearchUserError) return error;
  const code = pgErrorCode(error);
  if (code === '23505') {
    return new PlaceSearchUserError(
      409,
      'DUPLICATE_FILTER_NAME',
      'Nama filter favorit sudah digunakan. Gunakan nama lain.',
    );
  }
  if (code === '42P01' || code === '42703') {
    return new PlaceSearchUserError(
      503,
      'SEARCH_SCHEMA_MISSING',
      'Skema filter favorit dan riwayat pencarian belum diterapkan di database.',
    );
  }
  return null;
}

type StoredFilter = SavedSearchFilter & { userId: string };
type StoredHistory = SearchHistoryEntry & { userId: string };

export function createInMemoryPlaceSearchUserStore(): PlaceSearchUserStore {
  const filters: StoredFilter[] = [];
  const histories: StoredHistory[] = [];
  let tick = 0;
  const nextIso = () => new Date(Date.now() + tick++).toISOString();

  const toPublicFilter = (row: StoredFilter): SavedSearchFilter => ({
    id: row.id,
    name: row.name,
    query: row.query,
    category: row.category,
    features: [...row.features],
    status: row.status,
    sortBy: row.sortBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });

  const toPublicHistory = (row: StoredHistory): SearchHistoryEntry => ({
    id: row.id,
    query: row.query,
    category: row.category,
    features: [...row.features],
    status: row.status,
    sortBy: row.sortBy,
    resultCount: row.resultCount,
    searchedAt: row.searchedAt,
  });

  return {
    async listFilters(userId) {
      return filters
        .filter((item) => item.userId === userId)
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
        .map(toPublicFilter);
    },

    async createFilter(userId, input) {
      const owned = filters.filter((item) => item.userId === userId);
      if (owned.length >= MAX_SAVED_FILTERS_PER_USER) {
        throw new PlaceSearchUserError(
          409,
          'FILTER_LIMIT_REACHED',
          `Maksimal ${MAX_SAVED_FILTERS_PER_USER} filter favorit per akun.`,
        );
      }
      const lowerName = input.name.trim().toLowerCase();
      if (owned.some((item) => item.name.trim().toLowerCase() === lowerName)) {
        throw new PlaceSearchUserError(
          409,
          'DUPLICATE_FILTER_NAME',
          'Nama filter favorit sudah digunakan. Gunakan nama lain.',
        );
      }
      const now = nextIso();
      const row: StoredFilter = {
        id: randomUUID(),
        userId,
        name: input.name.trim(),
        query: input.query,
        category: input.category,
        features: [...input.features],
        status: input.status,
        sortBy: input.sortBy,
        createdAt: now,
        updatedAt: now,
      };
      filters.push(row);
      return toPublicFilter(row);
    },

    async updateFilter(userId, filterId, patch) {
      const existing = filters.find((item) => item.id === filterId);
      if (!existing) {
        throw new PlaceSearchUserError(404, 'FILTER_NOT_FOUND', 'Filter favorit tidak ditemukan.');
      }
      if (existing.userId !== userId) {
        throw new PlaceSearchUserError(
          403,
          'FORBIDDEN',
          'Anda tidak memiliki izin untuk mengubah filter favorit ini.',
        );
      }
      const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
      const lowerName = nextName.toLowerCase();
      if (
        filters.some(
          (item) =>
            item.userId === userId &&
            item.id !== filterId &&
            item.name.trim().toLowerCase() === lowerName,
        )
      ) {
        throw new PlaceSearchUserError(
          409,
          'DUPLICATE_FILTER_NAME',
          'Nama filter favorit sudah digunakan. Gunakan nama lain.',
        );
      }
      const merged: StoredFilter = {
        ...existing,
        name: nextName,
        query: patch.query !== undefined ? patch.query : existing.query,
        category: patch.category !== undefined ? patch.category : existing.category,
        features: patch.features !== undefined ? [...patch.features] : existing.features,
        status: patch.status !== undefined ? patch.status : existing.status,
        sortBy: patch.sortBy !== undefined ? patch.sortBy : existing.sortBy,
        updatedAt: nextIso(),
      };
      if (!hasActiveSearchCriteria(merged)) {
        throw new PlaceSearchUserError(
          400,
          'VALIDATION_ERROR',
          'Filter favorit harus memiliki minimal satu kata kunci atau kriteria filter.',
        );
      }
      Object.assign(existing, merged);
      return toPublicFilter(existing);
    },

    async deleteFilter(userId, filterId) {
      const index = filters.findIndex((item) => item.id === filterId);
      if (index === -1) {
        throw new PlaceSearchUserError(404, 'FILTER_NOT_FOUND', 'Filter favorit tidak ditemukan.');
      }
      if (filters[index]!.userId !== userId) {
        throw new PlaceSearchUserError(
          403,
          'FORBIDDEN',
          'Anda tidak memiliki izin untuk menghapus filter favorit ini.',
        );
      }
      filters.splice(index, 1);
    },

    async listHistory(userId, limit) {
      return histories
        .filter((item) => item.userId === userId)
        .sort((a, b) => Date.parse(b.searchedAt) - Date.parse(a.searchedAt))
        .slice(0, limit)
        .map(toPublicHistory);
    },

    async recordHistory(userId, input) {
      const owned = histories
        .filter((item) => item.userId === userId)
        .sort((a, b) => Date.parse(b.searchedAt) - Date.parse(a.searchedAt));
      const latest = owned[0];
      const incomingSig = criteriaSignature(input);
      const now = nextIso();

      if (latest && criteriaSignature(latest) === incomingSig) {
        latest.resultCount = input.resultCount;
        latest.searchedAt = now;
        return toPublicHistory(latest);
      }

      const row: StoredHistory = {
        id: randomUUID(),
        userId,
        query: input.query,
        category: input.category,
        features: [...input.features],
        status: input.status,
        sortBy: input.sortBy,
        resultCount: input.resultCount,
        searchedAt: now,
      };
      histories.push(row);

      const refreshed = histories
        .filter((item) => item.userId === userId)
        .sort((a, b) => Date.parse(b.searchedAt) - Date.parse(a.searchedAt));
      if (refreshed.length > MAX_SEARCH_HISTORY_PER_USER) {
        const toDrop = new Set(refreshed.slice(MAX_SEARCH_HISTORY_PER_USER).map((item) => item.id));
        for (let i = histories.length - 1; i >= 0; i -= 1) {
          if (toDrop.has(histories[i]!.id)) histories.splice(i, 1);
        }
      }
      return toPublicHistory(row);
    },

    async deleteHistoryItem(userId, historyId) {
      const index = histories.findIndex((item) => item.id === historyId);
      if (index === -1) {
        throw new PlaceSearchUserError(404, 'HISTORY_NOT_FOUND', 'Riwayat pencarian tidak ditemukan.');
      }
      if (histories[index]!.userId !== userId) {
        throw new PlaceSearchUserError(
          403,
          'FORBIDDEN',
          'Anda tidak memiliki izin untuk menghapus riwayat pencarian ini.',
        );
      }
      histories.splice(index, 1);
    },

    async clearHistory(userId) {
      let deleted = 0;
      for (let i = histories.length - 1; i >= 0; i -= 1) {
        if (histories[i]!.userId === userId) {
          histories.splice(i, 1);
          deleted += 1;
        }
      }
      return deleted;
    },
  };
}

type SavedFilterDbRow = {
  id: string;
  user_id: string;
  name: string;
  query: string;
  category: SearchCategory | null;
  features: SearchFeature[];
  accessibility_status: AccessibilityStatus | null;
  sort_by: SearchSortOption;
  created_at: Date;
  updated_at: Date;
};

type SearchHistoryDbRow = {
  id: string;
  user_id: string;
  query: string;
  category: SearchCategory | null;
  features: SearchFeature[];
  accessibility_status: AccessibilityStatus | null;
  sort_by: SearchSortOption;
  result_count: number;
  searched_at: Date;
};

function mapFilterRow(row: SavedFilterDbRow): SavedSearchFilter {
  return {
    id: row.id,
    name: row.name,
    query: row.query,
    category: row.category,
    features: Array.isArray(row.features) ? row.features : [],
    status: row.accessibility_status,
    sortBy: row.sort_by,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function mapHistoryRow(row: SearchHistoryDbRow): SearchHistoryEntry {
  return {
    id: row.id,
    query: row.query,
    category: row.category,
    features: Array.isArray(row.features) ? row.features : [],
    status: row.accessibility_status,
    sortBy: row.sort_by,
    resultCount: row.result_count,
    searchedAt: row.searched_at.toISOString(),
  };
}

export function createPrismaPlaceSearchUserStore(): PlaceSearchUserStore {
  return {
    async listFilters(userId) {
      const rows = await getPrisma().$queryRaw<SavedFilterDbRow[]>`
        SELECT id, user_id, name, query, category, features, accessibility_status, sort_by, created_at, updated_at
        FROM public.saved_search_filters
        WHERE user_id = ${userId}::uuid
        ORDER BY updated_at DESC, id DESC`;
      return rows.map(mapFilterRow);
    },

    async createFilter(userId, input) {
      const db = getPrisma();
      const [countRow] = await db.$queryRaw<{ count: number }[]>`
        SELECT COUNT(*)::int AS count
        FROM public.saved_search_filters
        WHERE user_id = ${userId}::uuid`;
      if ((countRow?.count ?? 0) >= MAX_SAVED_FILTERS_PER_USER) {
        throw new PlaceSearchUserError(
          409,
          'FILTER_LIMIT_REACHED',
          `Maksimal ${MAX_SAVED_FILTERS_PER_USER} filter favorit per akun.`,
        );
      }

      const [row] = await db.$queryRaw<SavedFilterDbRow[]>`
        INSERT INTO public.saved_search_filters (
          user_id, name, query, category, features, accessibility_status, sort_by
        )
        VALUES (
          ${userId}::uuid,
          ${input.name.trim()},
          ${input.query},
          ${input.category}::text,
          ${input.features}::text[],
          ${input.status}::text,
          ${input.sortBy}::text
        )
        RETURNING id, user_id, name, query, category, features, accessibility_status, sort_by, created_at, updated_at`;
      return mapFilterRow(row!);
    },

    async updateFilter(userId, filterId, patch) {
      const db = getPrisma();
      const [existing] = await db.$queryRaw<SavedFilterDbRow[]>`
        SELECT id, user_id, name, query, category, features, accessibility_status, sort_by, created_at, updated_at
        FROM public.saved_search_filters
        WHERE id = ${filterId}::uuid`;
      if (!existing) {
        throw new PlaceSearchUserError(404, 'FILTER_NOT_FOUND', 'Filter favorit tidak ditemukan.');
      }
      if (existing.user_id !== userId) {
        throw new PlaceSearchUserError(
          403,
          'FORBIDDEN',
          'Anda tidak memiliki izin untuk mengubah filter favorit ini.',
        );
      }

      const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
      const nextQuery = patch.query !== undefined ? patch.query : existing.query;
      const nextCategory = patch.category !== undefined ? patch.category : existing.category;
      const nextFeatures = patch.features !== undefined ? patch.features : existing.features;
      const nextStatus = patch.status !== undefined ? patch.status : existing.accessibility_status;
      const nextSortBy = patch.sortBy !== undefined ? patch.sortBy : existing.sort_by;

      if (
        !hasActiveSearchCriteria({
          query: nextQuery,
          category: nextCategory,
          features: nextFeatures,
          status: nextStatus,
        })
      ) {
        throw new PlaceSearchUserError(
          400,
          'VALIDATION_ERROR',
          'Filter favorit harus memiliki minimal satu kata kunci atau kriteria filter.',
        );
      }

      const [updated] = await db.$queryRaw<SavedFilterDbRow[]>`
        UPDATE public.saved_search_filters
        SET
          name = ${nextName},
          query = ${nextQuery},
          category = ${nextCategory}::text,
          features = ${nextFeatures}::text[],
          accessibility_status = ${nextStatus}::text,
          sort_by = ${nextSortBy}::text,
          updated_at = now()
        WHERE id = ${filterId}::uuid AND user_id = ${userId}::uuid
        RETURNING id, user_id, name, query, category, features, accessibility_status, sort_by, created_at, updated_at`;
      return mapFilterRow(updated!);
    },

    async deleteFilter(userId, filterId) {
      const db = getPrisma();
      const [existing] = await db.$queryRaw<{ user_id: string }[]>`
        SELECT user_id FROM public.saved_search_filters WHERE id = ${filterId}::uuid`;
      if (!existing) {
        throw new PlaceSearchUserError(404, 'FILTER_NOT_FOUND', 'Filter favorit tidak ditemukan.');
      }
      if (existing.user_id !== userId) {
        throw new PlaceSearchUserError(
          403,
          'FORBIDDEN',
          'Anda tidak memiliki izin untuk menghapus filter favorit ini.',
        );
      }
      await db.$executeRaw`
        DELETE FROM public.saved_search_filters
        WHERE id = ${filterId}::uuid AND user_id = ${userId}::uuid`;
    },

    async listHistory(userId, limit) {
      const rows = await getPrisma().$queryRaw<SearchHistoryDbRow[]>`
        SELECT id, user_id, query, category, features, accessibility_status, sort_by, result_count, searched_at
        FROM public.search_histories
        WHERE user_id = ${userId}::uuid
        ORDER BY searched_at DESC, id DESC
        LIMIT ${limit}::int`;
      return rows.map(mapHistoryRow);
    },

    async recordHistory(userId, input) {
      const db = getPrisma();
      const [latest] = await db.$queryRaw<SearchHistoryDbRow[]>`
        SELECT id, user_id, query, category, features, accessibility_status, sort_by, result_count, searched_at
        FROM public.search_histories
        WHERE user_id = ${userId}::uuid
        ORDER BY searched_at DESC, id DESC
        LIMIT 1`;

      if (latest && criteriaSignature(mapHistoryRow(latest)) === criteriaSignature(input)) {
        const [updated] = await db.$queryRaw<SearchHistoryDbRow[]>`
          UPDATE public.search_histories
          SET result_count = ${input.resultCount}::int, searched_at = now()
          WHERE id = ${latest.id}::uuid AND user_id = ${userId}::uuid
          RETURNING id, user_id, query, category, features, accessibility_status, sort_by, result_count, searched_at`;
        return mapHistoryRow(updated!);
      }

      const [inserted] = await db.$queryRaw<SearchHistoryDbRow[]>`
        INSERT INTO public.search_histories (
          user_id, query, category, features, accessibility_status, sort_by, result_count
        )
        VALUES (
          ${userId}::uuid,
          ${input.query},
          ${input.category}::text,
          ${input.features}::text[],
          ${input.status}::text,
          ${input.sortBy}::text,
          ${input.resultCount}::int
        )
        RETURNING id, user_id, query, category, features, accessibility_status, sort_by, result_count, searched_at`;

      await db.$executeRaw`
        DELETE FROM public.search_histories
        WHERE user_id = ${userId}::uuid
          AND id NOT IN (
            SELECT id FROM public.search_histories
            WHERE user_id = ${userId}::uuid
            ORDER BY searched_at DESC, id DESC
            LIMIT ${MAX_SEARCH_HISTORY_PER_USER}::int
          )`;

      return mapHistoryRow(inserted!);
    },

    async deleteHistoryItem(userId, historyId) {
      const db = getPrisma();
      const [existing] = await db.$queryRaw<{ user_id: string }[]>`
        SELECT user_id FROM public.search_histories WHERE id = ${historyId}::uuid`;
      if (!existing) {
        throw new PlaceSearchUserError(404, 'HISTORY_NOT_FOUND', 'Riwayat pencarian tidak ditemukan.');
      }
      if (existing.user_id !== userId) {
        throw new PlaceSearchUserError(
          403,
          'FORBIDDEN',
          'Anda tidak memiliki izin untuk menghapus riwayat pencarian ini.',
        );
      }
      await db.$executeRaw`
        DELETE FROM public.search_histories
        WHERE id = ${historyId}::uuid AND user_id = ${userId}::uuid`;
    },

    async clearHistory(userId) {
      const deleted = await getPrisma().$executeRaw`
        DELETE FROM public.search_histories
        WHERE user_id = ${userId}::uuid`;
      return Number(deleted);
    },
  };
}
