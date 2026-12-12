import { z } from 'zod';
import { getPrisma } from '../lib/prisma.js';
import {
  ACCESSIBILITY_STATUSES,
  type AccessibilityAttributes,
  type AccessibilityStatus,
  type OsmType,
  type PlaceSource,
} from './osm-mapping.js';

export const MAX_PLACES_PER_REQUEST = 500;

export const SEARCH_CATEGORIES = [
  'kesehatan',
  'pendidikan',
  'transportasi',
  'perbelanjaan',
  'taman',
  'layanan publik',
  'keuangan',
  'wisata dan budaya',
  'tempat ibadah',
  'lainnya',
] as const;
export type SearchCategory = (typeof SEARCH_CATEGORIES)[number];

export const SEARCH_FEATURES = [
  'wheelchair',
  'toilets:wheelchair',
  'ramp',
  'elevator',
  'tactile_paving',
  'capacity:disabled',
] as const;
export type SearchFeature = (typeof SEARCH_FEATURES)[number];

export const SEARCH_SORT_OPTIONS = ['relevance', 'distance', 'status'] as const;
export type SearchSortOption = (typeof SEARCH_SORT_OPTIONS)[number];

export const DISTANCE_FALLBACK_NOTICE =
  'Lokasi belum tersedia. Hasil diurutkan berdasarkan status aksesibilitas.';

const searchCategorySet = new Set<string>(SEARCH_CATEGORIES);
const searchFeatureSet = new Set<string>(SEARCH_FEATURES);

export function normalizeSearchCategory(value: string): SearchCategory | null {
  const normalized = value.trim().toLowerCase().replace(/\s+/g, ' ');
  if (normalized === 'pusat perbelanjaan') return 'perbelanjaan';
  return searchCategorySet.has(normalized) ? (normalized as SearchCategory) : null;
}

export function matchesPlaceCategory(placeCategory: string, selectedCategory: SearchCategory): boolean {
  const normalized = placeCategory.trim().toLowerCase().replace(/\s+/g, ' ');
  if (normalized === selectedCategory) return true;
  if (selectedCategory === 'perbelanjaan' && normalized === 'pusat perbelanjaan') return true;
  return false;
}

function isAvailableFlag(value: string | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === 'yes' || normalized === 'designated';
}

export function matchesSearchFeature(
  attributes: AccessibilityAttributes,
  feature: SearchFeature,
): boolean {
  if (feature === 'ramp') {
    return isAvailableFlag(attributes.ramp) || isAvailableFlag(attributes['ramp:wheelchair']);
  }
  if (feature === 'capacity:disabled') {
    const raw = attributes['capacity:disabled']?.trim();
    if (!raw) return false;
    return isAvailableFlag(raw) || (/^\d+$/.test(raw) && Number(raw) > 0);
  }
  return isAvailableFlag(attributes[feature]);
}

export function haversineDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return Math.round(6_371_000 * 2 * Math.asin(Math.sqrt(Math.min(1, a))));
}

const bboxMessage = 'bbox harus berformat minLon,minLat,maxLon,maxLat.';

// bbox mengikuti urutan GeoJSON: bujur dulu, lalu lintang.
const bboxSchema = z.string().trim()
  .regex(/^-?\d+(\.\d+)?(,-?\d+(\.\d+)?){3}$/, bboxMessage)
  .transform((value) => value.split(',').map(Number) as [number, number, number, number])
  .refine(([minLon, minLat, maxLon, maxLat]) => minLon < maxLon && minLat < maxLat
    && minLon >= -180 && maxLon <= 180 && minLat >= -90 && maxLat <= 90, { message: bboxMessage });

export const publicPlacesQuerySchema = z.strictObject({
  bbox: bboxSchema,
  status: z.enum(ACCESSIBILITY_STATUSES, { message: 'Status aksesibilitas tidak dikenal.' }).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PLACES_PER_REQUEST, `Maksimal ${MAX_PLACES_PER_REQUEST} tempat per permintaan.`)
    .default(300),
});
export type PublicPlacesQuery = z.infer<typeof publicPlacesQuerySchema>;

const searchCategoryInputSchema = z
  .string({ message: 'Kategori tempat harus berupa teks.' })
  .trim()
  .min(1, 'Kategori tempat tidak valid.')
  .transform((value) => normalizeSearchCategory(value))
  .refine((value): value is SearchCategory => value !== null, {
    message: 'Kategori tempat tidak dikenal.',
  });

const searchFeaturesInputSchema = z
  .union([z.string(), z.array(z.string())])
  .transform((input) => {
    const raw = Array.isArray(input) ? input : [input];
    return raw
      .flatMap((entry) => entry.split(','))
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean);
  })
  .refine(
    (values) => values.every((value) => searchFeatureSet.has(value)),
    { message: 'Fasilitas aksesibilitas tidak dikenal.' },
  )
  .transform((values): SearchFeature[] => {
    const unique = new Set(values);
    return SEARCH_FEATURES.filter((feature) => unique.has(feature));
  });

const finiteCoordinateSchema = (min: number, max: number, label: string) =>
  z.preprocess(
    (value) => (typeof value === 'string' ? value.trim() : value),
    z.coerce
      .number({ message: `${label} harus berupa angka.` })
      .refine(Number.isFinite, { message: `${label} harus berupa angka.` })
      .min(min, { message: `${label} di luar rentang geografis.` })
      .max(max, { message: `${label} di luar rentang geografis.` }),
  );

export const publicPlacesSearchQuerySchema = z
  .strictObject({
    q: z
      .string({ message: 'Kata kunci pencarian harus berupa teks.' })
      .trim()
      .max(100, 'Kata kunci pencarian maksimal 100 karakter.')
      .optional(),
    category: searchCategoryInputSchema.optional(),
    features: searchFeaturesInputSchema.optional().default([]),
    status: z
      .enum(ACCESSIBILITY_STATUSES, { message: 'Status aksesibilitas tidak dikenal.' })
      .optional(),
    sort: z
      .enum(SEARCH_SORT_OPTIONS, { message: 'Pilihan urutan hasil tidak dikenal.' })
      .default('relevance'),
    lat: finiteCoordinateSchema(-90, 90, 'Lintang (lat)').optional(),
    lng: finiteCoordinateSchema(-180, 180, 'Bujur (lng)').optional(),
    limit: z.coerce
      .number({ message: 'Batas jumlah hasil harus berupa angka.' })
      .int({ message: 'Batas jumlah hasil harus berupa bilangan bulat.' })
      .min(1, 'Batas jumlah hasil minimal 1.')
      .max(50, 'Maksimal 50 tempat per pencarian.')
      .default(20),
  })
  .superRefine((data, ctx) => {
    const hasLat = data.lat !== undefined;
    const hasLng = data.lng !== undefined;
    if (hasLat !== hasLng) {
      ctx.addIssue({
        code: 'custom',
        path: [hasLat ? 'lng' : 'lat'],
        message: 'Koordinat lat dan lng harus diisi bersamaan.',
      });
    }
    const hasKeyword = Boolean(data.q && data.q.length > 0);
    if (!hasKeyword && !data.category && data.features.length === 0 && !data.status) {
      ctx.addIssue({
        code: 'custom',
        path: ['q'],
        message: 'Masukkan kata kunci pencarian atau pilih minimal satu filter.',
      });
    }
  });
export type PublicPlacesSearchQuery = z.infer<typeof publicPlacesSearchQuerySchema>;

export interface PublicSearchPlace extends PublicPlace {
  distanceMeters: number | null;
}

export interface PublicPlacesSearchResult {
  items: PublicSearchPlace[];
  total: number;
  appliedSort: SearchSortOption;
  distanceFallback: boolean;
  notice: string | null;
}

// Hanya data yang aman untuk publik. Jumlah pengguna yang menyimpan tempat tidak disertakan.
export interface PublicPlace {
  id: string;
  name: string;
  category: string;
  address: string;
  latitude: number;
  longitude: number;
  accessibilityStatus: AccessibilityStatus;
  accessibilityAttributes: AccessibilityAttributes;
  dataSource: PlaceSource;
  osmType: OsmType | null;
  osmId: number | null;
  sourceUpdatedAt: string | null;
  updatedAt: string;
}

export interface PublicPlacesResult {
  items: PublicPlace[];
  truncated: boolean;
}

export const placeIdParamSchema = z.strictObject({ id: z.uuid({ message: 'ID tempat tidak valid.' }) });

export const LATEST_UPDATE_SOURCES = ['osm', 'place', 'review', 'note'] as const;
export type LatestUpdateSource = (typeof LATEST_UPDATE_SOURCES)[number];

export interface LatestUpdate {
  at: string;
  source: LatestUpdateSource;
}

// Tempat manual bisa belum punya koordinat, jadi detail mengizinkan null.
export interface PlaceDetail extends Omit<PublicPlace, 'latitude' | 'longitude'> {
  latitude: number | null;
  longitude: number | null;
  latestUpdate: LatestUpdate | null;
}

// Waktu pembaruan terakhir = kandidat paling baru dari data OSM, data tempat, review, dan catatan.
export function pickLatestUpdate(candidates: { source: LatestUpdateSource; at: string | null | undefined }[]): LatestUpdate | null {
  let latest: LatestUpdate | null = null;
  for (const { source, at } of candidates) {
    if (!at) continue;
    const time = Date.parse(at);
    if (Number.isNaN(time)) continue;
    if (!latest || time > Date.parse(latest.at)) latest = { source, at: new Date(time).toISOString() };
  }
  return latest;
}

// Waktu review dan catatan terbaru per tempat, untuk reader in-memory di test.
export interface PlaceActivityTimes {
  reviewUpdatedAt?: string;
  noteUpdatedAt?: string;
}

export interface PublicPlacesReader {
  listInBounds(query: PublicPlacesQuery): Promise<PublicPlacesResult>;
  search(query: PublicPlacesSearchQuery): Promise<PublicPlace[]>;
  searchPlaces?(query: PublicPlacesSearchQuery): Promise<PublicPlacesSearchResult>;
  getById(id: string): Promise<PlaceDetail | null>;
}

const statusRank: Record<AccessibilityStatus, number> = { accessible: 0, partial: 1, unknown: 2 };

// Tempat yang sudah punya informasi aksesibilitas didahulukan saat hasil dipotong.
function comparePlaces(a: PublicPlace, b: PublicPlace): number {
  return statusRank[a.accessibilityStatus] - statusRank[b.accessibilityStatus]
    || a.name.localeCompare(b.name)
    || a.id.localeCompare(b.id);
}

export function createInMemoryPublicPlacesReader(
  places: PublicPlace[],
  activity: Record<string, PlaceActivityTimes> = {},
): PublicPlacesReader {
  return {
    async getById(id) {
      const place = places.find((item) => item.id === id);
      if (!place) return null;
      const times = activity[id] ?? {};
      return {
        ...structuredClone(place),
        latestUpdate: pickLatestUpdate([
          { source: 'osm', at: place.sourceUpdatedAt },
          { source: 'place', at: place.updatedAt },
          { source: 'review', at: times.reviewUpdatedAt },
          { source: 'note', at: times.noteUpdatedAt },
        ]),
      };
    },
    async listInBounds({ bbox: [minLon, minLat, maxLon, maxLat], status, limit }) {
      const matches = places
        .filter((place) => place.latitude >= minLat && place.latitude <= maxLat
          && place.longitude >= minLon && place.longitude <= maxLon)
        .filter((place) => !status || place.accessibilityStatus === status)
        .sort(comparePlaces);
      return { items: matches.slice(0, limit), truncated: matches.length > limit };
    },
    async search(query) {
      const result = await this.searchPlaces!(query);
      return result.items;
    },
    async searchPlaces({ q, category, features, status, sort, lat, lng, limit }) {
      const keyword = q?.trim() ?? '';
      const lower = keyword.toLowerCase();
      const hasCoords = lat !== undefined && lng !== undefined;
      const distanceFallback = sort === 'distance' && !hasCoords;
      const appliedSort: SearchSortOption = distanceFallback ? 'status' : sort;

      const matched = places
        .filter((place) => {
          if (lower) {
            const inText =
              place.name.toLowerCase().includes(lower) ||
              place.address.toLowerCase().includes(lower) ||
              place.category.toLowerCase().includes(lower);
            if (!inText) return false;
          }
          if (category && !matchesPlaceCategory(place.category, category)) return false;
          if (status && place.accessibilityStatus !== status) return false;
          if (features.length > 0) {
            const attrs = place.accessibilityAttributes ?? {};
            if (!features.every((feature) => matchesSearchFeature(attrs, feature))) return false;
          }
          return true;
        })
        .map((place): PublicSearchPlace => {
          const placeHasCoords =
            typeof place.latitude === 'number' &&
            Number.isFinite(place.latitude) &&
            typeof place.longitude === 'number' &&
            Number.isFinite(place.longitude);
          return {
            ...structuredClone(place),
            distanceMeters:
              hasCoords && placeHasCoords
                ? haversineDistanceMeters(lat, lng, place.latitude, place.longitude)
                : null,
          };
        });

      const relevanceRank = (place: PublicSearchPlace): number => {
        if (!lower) return 0;
        const nameLower = place.name.toLowerCase();
        if (nameLower === lower) return 0;
        if (nameLower.startsWith(lower)) return 1;
        if (nameLower.includes(lower)) return 2;
        return 3;
      };

      const distanceValue = (place: PublicSearchPlace) =>
        place.distanceMeters ?? Number.MAX_SAFE_INTEGER;

      matched.sort((a, b) => {
        if (appliedSort === 'distance') {
          return (
            distanceValue(a) - distanceValue(b) ||
            comparePlaces(a, b)
          );
        }
        if (appliedSort === 'status') {
          return (
            statusRank[a.accessibilityStatus] - statusRank[b.accessibilityStatus] ||
            distanceValue(a) - distanceValue(b) ||
            a.name.localeCompare(b.name) ||
            a.id.localeCompare(b.id)
          );
        }
        return (
          relevanceRank(a) - relevanceRank(b) ||
          statusRank[a.accessibilityStatus] - statusRank[b.accessibilityStatus] ||
          distanceValue(a) - distanceValue(b) ||
          a.name.localeCompare(b.name) ||
          a.id.localeCompare(b.id)
        );
      });

      return {
        items: matched.slice(0, limit),
        total: matched.length,
        appliedSort,
        distanceFallback,
        notice: distanceFallback ? DISTANCE_FALLBACK_NOTICE : null,
      };
    },
  };
}

type PublicPlaceRow = {
  id: string;
  name: string;
  category: string;
  address: string;
  latitude: number;
  longitude: number;
  accessibility_status: AccessibilityStatus;
  accessibility_attributes: AccessibilityAttributes | null;
  data_source: PlaceSource;
  osm_type: OsmType | null;
  osm_id: string | null;
  source_updated_at: Date | null;
  updated_at: Date;
};

type PlaceDetailRow = Omit<PublicPlaceRow, 'latitude' | 'longitude'> & {
  latitude: number | null;
  longitude: number | null;
};

type PublicSearchPlaceRow = PublicPlaceRow & {
  total_count: number;
  distance_meters: number | null;
};

export function createPrismaPublicPlacesReader(): PublicPlacesReader {
  return {
    async getById(id) {
      const db = getPrisma();
      const [row] = await db.$queryRaw<PlaceDetailRow[]>`
        SELECT id, name, category, address, latitude, longitude,
          accessibility_status, accessibility_attributes, data_source,
          osm_type, osm_id::text AS osm_id, source_updated_at, updated_at
        FROM public.places
        WHERE id = ${id}::uuid`;
      if (!row) return null;

      // Tabel review dan catatan dikelola fitur lain dan bisa belum ada di database,
      // jadi detail tempat tetap tampil walau migration-nya belum diterapkan.
      const [tables] = await db.$queryRaw<{ reviews: boolean; notes: boolean }[]>`
        SELECT to_regclass('public.place_reviews') IS NOT NULL AS reviews,
          to_regclass('public.place_experience_notes') IS NOT NULL AS notes`;
      let reviewUpdatedAt: Date | null = null;
      let noteUpdatedAt: Date | null = null;
      if (tables?.reviews) {
        const [review] = await db.$queryRaw<{ at: Date | null }[]>`
          SELECT max(updated_at) AS at FROM public.place_reviews WHERE place_id = ${id}::uuid`;
        reviewUpdatedAt = review?.at ?? null;
      }
      if (tables?.notes) {
        const [note] = await db.$queryRaw<{ at: Date | null }[]>`
          SELECT max(updated_at) AS at FROM public.place_experience_notes WHERE place_id = ${id}::uuid`;
        noteUpdatedAt = note?.at ?? null;
      }

      return {
        id: row.id,
        name: row.name,
        category: row.category,
        address: row.address,
        latitude: row.latitude,
        longitude: row.longitude,
        accessibilityStatus: row.accessibility_status,
        accessibilityAttributes: row.accessibility_attributes ?? {},
        dataSource: row.data_source,
        osmType: row.osm_type,
        osmId: row.osm_id === null ? null : Number(row.osm_id),
        sourceUpdatedAt: row.source_updated_at ? row.source_updated_at.toISOString() : null,
        updatedAt: row.updated_at.toISOString(),
        latestUpdate: pickLatestUpdate([
          { source: 'osm', at: row.source_updated_at?.toISOString() },
          { source: 'place', at: row.updated_at.toISOString() },
          { source: 'review', at: reviewUpdatedAt?.toISOString() },
          { source: 'note', at: noteUpdatedAt?.toISOString() },
        ]),
      };
    },
    async listInBounds({ bbox: [minLon, minLat, maxLon, maxLat], status, limit }) {
      // Satu baris tambahan dipakai untuk mengetahui apakah hasil terpotong.
      const rows = await getPrisma().$queryRaw<PublicPlaceRow[]>`
        SELECT id, name, category, address, latitude, longitude,
          accessibility_status, accessibility_attributes, data_source,
          osm_type, osm_id::text AS osm_id, source_updated_at, updated_at
        FROM public.places
        WHERE latitude BETWEEN ${minLat}::float8 AND ${maxLat}::float8
          AND longitude BETWEEN ${minLon}::float8 AND ${maxLon}::float8
          AND (${status ?? null}::text IS NULL OR accessibility_status = ${status ?? null}::text)
        ORDER BY CASE accessibility_status WHEN 'accessible' THEN 0 WHEN 'partial' THEN 1 ELSE 2 END,
          name ASC, id ASC
        LIMIT ${limit + 1}::int`;
      return {
        items: rows.slice(0, limit).map((row) => ({
          id: row.id,
          name: row.name,
          category: row.category,
          address: row.address,
          latitude: row.latitude,
          longitude: row.longitude,
          accessibilityStatus: row.accessibility_status,
          accessibilityAttributes: row.accessibility_attributes ?? {},
          dataSource: row.data_source,
          osmType: row.osm_type,
          osmId: row.osm_id === null ? null : Number(row.osm_id),
          sourceUpdatedAt: row.source_updated_at ? row.source_updated_at.toISOString() : null,
          updatedAt: row.updated_at.toISOString(),
        })),
        truncated: rows.length > limit,
      };
    },
    async search(query) {
      const result = await this.searchPlaces!(query);
      return result.items;
    },
    async searchPlaces({ q, category, features, status, sort, lat, lng, limit }) {
      const keyword = q?.trim() ?? '';
      const searchTerm = keyword ? `%${keyword}%` : null;
      const exactTerm = keyword || null;
      const prefixTerm = keyword ? `${keyword}%` : null;
      const categoryFilter = category ?? null;
      const statusFilter = status ?? null;
      const latParam = lat ?? null;
      const lngParam = lng ?? null;
      const hasCoords = latParam !== null && lngParam !== null;
      const distanceFallback = sort === 'distance' && !hasCoords;
      const appliedSort: SearchSortOption = distanceFallback ? 'status' : sort;

      const featureSet = new Set(features);
      const needWheelchair = featureSet.has('wheelchair');
      const needToilet = featureSet.has('toilets:wheelchair');
      const needRamp = featureSet.has('ramp');
      const needElevator = featureSet.has('elevator');
      const needTactile = featureSet.has('tactile_paving');
      const needParking = featureSet.has('capacity:disabled');

      const rows = await getPrisma().$queryRaw<PublicSearchPlaceRow[]>`
        WITH matched AS (
          SELECT
            id, name, category, address, latitude, longitude,
            accessibility_status, accessibility_attributes, data_source,
            osm_type, osm_id::text AS osm_id, source_updated_at, updated_at,
            CASE
              WHEN ${latParam}::float8 IS NOT NULL
                AND ${lngParam}::float8 IS NOT NULL
                AND latitude IS NOT NULL
                AND longitude IS NOT NULL
              THEN ROUND(
                6371000 * 2 * ASIN(SQRT(LEAST(1.0,
                  POWER(SIN(RADIANS(latitude - ${latParam}::float8) / 2), 2) +
                  COS(RADIANS(${latParam}::float8)) * COS(RADIANS(latitude)) *
                  POWER(SIN(RADIANS(longitude - ${lngParam}::float8) / 2), 2)
                )))
              )::int
              ELSE NULL
            END AS distance_meters,
            CASE accessibility_status
              WHEN 'accessible' THEN 0
              WHEN 'partial' THEN 1
              ELSE 2
            END AS status_rank,
            CASE
              WHEN ${exactTerm}::text IS NULL THEN 0
              WHEN name ILIKE ${exactTerm} THEN 0
              WHEN name ILIKE ${prefixTerm} THEN 1
              WHEN name ILIKE ${searchTerm} THEN 2
              ELSE 3
            END AS relevance_rank
          FROM public.places
          WHERE (
            ${searchTerm}::text IS NULL
            OR name ILIKE ${searchTerm}
            OR address ILIKE ${searchTerm}
            OR category ILIKE ${searchTerm}
          )
            AND (
              ${categoryFilter}::text IS NULL
              OR lower(btrim(category)) = ${categoryFilter}::text
              OR (${categoryFilter}::text = 'perbelanjaan' AND lower(btrim(category)) = 'pusat perbelanjaan')
            )
            AND (${statusFilter}::text IS NULL OR accessibility_status = ${statusFilter}::text)
            AND (${needWheelchair}::boolean = false OR lower(coalesce(accessibility_attributes->>'wheelchair', '')) IN ('yes', 'designated'))
            AND (${needToilet}::boolean = false OR lower(coalesce(accessibility_attributes->>'toilets:wheelchair', '')) IN ('yes', 'designated'))
            AND (
              ${needRamp}::boolean = false
              OR lower(coalesce(accessibility_attributes->>'ramp', '')) IN ('yes', 'designated')
              OR lower(coalesce(accessibility_attributes->>'ramp:wheelchair', '')) IN ('yes', 'designated')
            )
            AND (${needElevator}::boolean = false OR lower(coalesce(accessibility_attributes->>'elevator', '')) IN ('yes', 'designated'))
            AND (${needTactile}::boolean = false OR lower(coalesce(accessibility_attributes->>'tactile_paving', '')) IN ('yes', 'designated'))
            AND (
              ${needParking}::boolean = false
              OR lower(coalesce(accessibility_attributes->>'capacity:disabled', '')) IN ('yes', 'designated')
              OR (
                coalesce(accessibility_attributes->>'capacity:disabled', '') ~ '^[0-9]+$'
                AND (accessibility_attributes->>'capacity:disabled')::int > 0
              )
            )
        )
        SELECT
          id, name, category, address, latitude, longitude,
          accessibility_status, accessibility_attributes, data_source,
          osm_type, osm_id, source_updated_at, updated_at,
          distance_meters,
          COUNT(*) OVER()::int AS total_count
        FROM matched
        ORDER BY
          CASE WHEN ${appliedSort}::text = 'distance' THEN (CASE WHEN distance_meters IS NULL THEN 1 ELSE 0 END) ELSE 0 END ASC,
          CASE WHEN ${appliedSort}::text = 'distance' THEN coalesce(distance_meters, 2147483647) ELSE 0 END ASC,
          CASE WHEN ${appliedSort}::text = 'status' THEN status_rank ELSE 0 END ASC,
          CASE WHEN ${appliedSort}::text = 'relevance' THEN relevance_rank ELSE 0 END ASC,
          status_rank ASC,
          coalesce(distance_meters, 2147483647) ASC,
          name ASC,
          id ASC
        LIMIT ${limit}::int`;

      const total = rows[0]?.total_count ?? 0;
      return {
        items: rows.map((row) => ({
          id: row.id,
          name: row.name,
          category: row.category,
          address: row.address,
          latitude: row.latitude,
          longitude: row.longitude,
          accessibilityStatus: row.accessibility_status,
          accessibilityAttributes: row.accessibility_attributes ?? {},
          dataSource: row.data_source,
          osmType: row.osm_type,
          osmId: row.osm_id === null ? null : Number(row.osm_id),
          sourceUpdatedAt: row.source_updated_at ? row.source_updated_at.toISOString() : null,
          updatedAt: row.updated_at.toISOString(),
          distanceMeters: row.distance_meters,
        })),
        total,
        appliedSort,
        distanceFallback,
        notice: distanceFallback ? DISTANCE_FALLBACK_NOTICE : null,
      };
    },
  };
}
