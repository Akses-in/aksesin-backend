import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { formatAuthorName } from '../lib/display-name.js';
import { getPrisma } from '../lib/prisma.js';

export const REPORT_CATEGORIES = [
  'scam',
  'inaccurate_info',
  'closed',
  'mismatch_facilities',
  'poor_service',
  'suspicious',
  'other',
] as const;

export type ReportCategory = (typeof REPORT_CATEGORIES)[number];

export const REPORT_CATEGORY_LABELS: Record<ReportCategory, string> = {
  scam: 'Scam / Penipuan',
  inaccurate_info: 'Informasi Lokasi Tidak Akurat',
  closed: 'Lokasi Sudah Tutup',
  mismatch_facilities: 'Fasilitas Tidak Sesuai',
  poor_service: 'Pelayanan Buruk',
  suspicious: 'Lokasi Mencurigakan',
  other: 'Lainnya',
};

export const REPORT_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'revision_required',
] as const;

export type ReportStatus = (typeof REPORT_STATUSES)[number];

export const REPORT_STATUS_LABELS: Record<ReportStatus, string> = {
  pending: 'Pending',
  approved: 'Approved',
  rejected: 'Rejected',
  revision_required: 'Revision Required',
};

export const REPORT_BASE_POINTS = 50;
export const REPORT_PHOTO_BONUS_POINTS = 10;
export const MAX_REPORT_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_REPORT_IMAGES = 5;

export interface ReportImageRecord {
  id: string;
  reportId: string;
  userId: string;
  fileName: string;
  mimeType: 'image/jpeg' | 'image/png';
  fileSize: number;
  imageData: string;
  createdAt: string;
}

export interface ReportHistoryRecord {
  id: string;
  reportId: string;
  actorId: string | null;
  actorName: string;
  actorRole: 'user' | 'admin' | 'system';
  previousStatus: ReportStatus | null;
  newStatus: ReportStatus;
  note: string;
  createdAt: string;
}

export interface LocationReportRecord {
  id: string;
  userId: string;
  userName: string;
  userAvatarUrl: string | null;
  placeId: string;
  placeName: string;
  placeCategory: string;
  placeAddress: string;
  latitude: number | null;
  longitude: number | null;
  category: ReportCategory;
  categoryLabel: string;
  reason: string;
  status: ReportStatus;
  statusLabel: string;
  adminId: string | null;
  adminName: string | null;
  adminNote: string;
  pointsAwarded: number;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
  images: ReportImageRecord[];
  history: ReportHistoryRecord[];
}

export interface AdminReportSummaryItem {
  id: string;
  userId: string;
  userName: string;
  userAvatarUrl: string | null;
  placeId: string;
  placeName: string;
  placeCategory: string;
  placeAddress: string;
  category: ReportCategory;
  categoryLabel: string;
  status: ReportStatus;
  statusLabel: string;
  pointsAwarded: number;
  photoCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface PointTransactionRecord {
  id: string;
  userId: string;
  reportId: string;
  placeName: string;
  basePoints: number;
  bonusPoints: number;
  totalPoints: number;
  description: string;
  createdAt: string;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  displayName: string;
  totalPoints: number;
  approvedReports: number;
  isCurrentUser: boolean;
}

export interface UserPointsSummary {
  totalPoints: number;
  totalReports: number;
  approvedReports: number;
  rejectedReports: number;
  pendingReports: number;
  revisionRequiredReports: number;
  transactions: PointTransactionRecord[];
  leaderboard: LeaderboardEntry[];
}

export type ReportNotificationType =
  | 'report_submitted'
  | 'report_approved'
  | 'report_rejected'
  | 'report_revision_required'
  | 'points_awarded';

export interface ReportNotificationRecord {
  id: string;
  userId: string;
  type: ReportNotificationType;
  title: string;
  message: string;
  reportId: string | null;
  deepLink: string;
  isRead: boolean;
  createdAt: string;
  readAt: string | null;
}

export class ReportDomainError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ReportDomainError';
    this.status = status;
    this.code = code;
  }
}

export function validateReportPhotoDataUrl(
  dataUrl: string,
): { mimeType: 'image/jpeg' | 'image/png'; fileSize: number } | null {
  const match = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match || !match[1] || !match[2] || match[2].length % 4 !== 0) {
    return null;
  }
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length < 1 || bytes.length > MAX_REPORT_IMAGE_BYTES) {
    return null;
  }
  if (match[1] === 'jpeg') {
    if (!bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return null;
    return { mimeType: 'image/jpeg', fileSize: bytes.length };
  }
  if (!bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return null;
  return { mimeType: 'image/png', fileSize: bytes.length };
}

export const reportPhotoSchema = z.strictObject({
  fileName: z.string().trim().min(1).max(255).default('evidence.jpg'),
  dataUrl: z
    .string()
    .max(2_900_000, 'Ukuran foto terlalu besar. Maksimal 2 MB per foto.')
    .refine(
      (val) => validateReportPhotoDataUrl(val) !== null,
      'Format foto harus JPG, JPEG, atau PNG dengan ukuran maksimal 2 MB.',
    ),
});

export const createReportSchema = z.strictObject({
  placeId: z.string().uuid({ message: 'ID lokasi tidak valid.' }),
  category: z.enum(REPORT_CATEGORIES, { message: 'Kategori laporan tidak valid.' }),
  reason: z
    .string()
    .trim()
    .min(10, 'Alasan laporan minimal 10 karakter.')
    .max(2000, 'Alasan laporan maksimal 2000 karakter.'),
  photos: z
    .array(reportPhotoSchema)
    .max(MAX_REPORT_IMAGES, `Maksimal ${MAX_REPORT_IMAGES} foto bukti.`)
    .default([]),
});

export const editReportSchema = z.strictObject({
  category: z.enum(REPORT_CATEGORIES, { message: 'Kategori laporan tidak valid.' }),
  reason: z
    .string()
    .trim()
    .min(10, 'Alasan laporan minimal 10 karakter.')
    .max(2000, 'Alasan laporan maksimal 2000 karakter.'),
  keepImageIds: z.array(z.string().uuid()).max(MAX_REPORT_IMAGES).default([]),
  newPhotos: z
    .array(reportPhotoSchema)
    .max(MAX_REPORT_IMAGES, `Maksimal ${MAX_REPORT_IMAGES} foto bukti.`)
    .default([]),
});

export const adminReportDecisionSchema = z.discriminatedUnion('decision', [
  z.strictObject({
    decision: z.literal('approve'),
    adminNote: z.string().trim().max(1000).optional(),
  }),
  z.strictObject({
    decision: z.literal('reject'),
    reason: z
      .string()
      .trim()
      .min(5, 'Alasan penolakan wajib diisi minimal 5 karakter.')
      .max(1000, 'Alasan penolakan maksimal 1000 karakter.'),
  }),
  z.strictObject({
    decision: z.literal('request_revision'),
    note: z
      .string()
      .trim()
      .min(5, 'Catatan revisi wajib diisi minimal 5 karakter.')
      .max(1000, 'Catatan revisi maksimal 1000 karakter.'),
  }),
]);

export const adminReportQuerySchema = z.object({
  status: z.enum(['all', ...REPORT_STATUSES]).default('all'),
  category: z.enum(['all', ...REPORT_CATEGORIES]).default('all'),
  q: z.string().trim().max(100).default(''),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});

export type CreateReportInput = z.infer<typeof createReportSchema>;
export type EditReportInput = z.infer<typeof editReportSchema>;
export type AdminReportDecisionInput = z.infer<typeof adminReportDecisionSchema>;
export type AdminReportQuery = z.infer<typeof adminReportQuerySchema>;

export interface LocationReportStore {
  createReport(
    userId: string,
    userName: string,
    input: CreateReportInput,
  ): Promise<LocationReportRecord>;
  listUserReports(
    userId: string,
    status?: ReportStatus | 'all',
  ): Promise<LocationReportRecord[]>;
  getUserReport(userId: string, reportId: string): Promise<LocationReportRecord | null>;
  updateUserReport(
    userId: string,
    userName: string,
    reportId: string,
    input: EditReportInput,
  ): Promise<LocationReportRecord>;
  listAdminReports(query: AdminReportQuery): Promise<{
    items: AdminReportSummaryItem[];
    total: number;
    page: number;
    pageSize: number;
    statusCounts: Record<ReportStatus, number>;
  }>;
  getAdminReportDetail(reportId: string): Promise<LocationReportRecord | null>;
  reviewReport(
    adminId: string,
    adminName: string,
    reportId: string,
    input: AdminReportDecisionInput,
  ): Promise<LocationReportRecord>;
  getUserPoints(userId: string): Promise<UserPointsSummary>;
  listUserNotifications(userId: string): Promise<{
    items: ReportNotificationRecord[];
    unreadCount: number;
  }>;
  markNotificationRead(userId: string, notificationId: string | 'all'): Promise<number>;
}

/**
 * In-memory store for deterministic unit & integration testing.
 */
export function createInMemoryLocationReportStore(initial?: {
  places?: Array<{
    id: string;
    name: string;
    category: string;
    address: string;
    latitude: number;
    longitude: number;
  }>;
  users?: Array<{ id: string; fullName: string; avatarUrl?: string | null }>;
}): LocationReportStore {
  const places = new Map(
    (initial?.places ?? []).map((p) => [p.id, p]),
  );
  const users = new Map(
    (initial?.users ?? []).map((u) => [u.id, u]),
  );
  const reports = new Map<string, LocationReportRecord>();
  const pointTx = new Map<string, PointTransactionRecord>(); // keyed by reportId
  const notifications: ReportNotificationRecord[] = [];

  function pushNotification(
    userId: string,
    type: ReportNotificationType,
    title: string,
    message: string,
    reportId: string | null,
    deepLink: string,
  ) {
    notifications.unshift({
      id: randomUUID(),
      userId,
      type,
      title,
      message,
      reportId,
      deepLink,
      isRead: false,
      createdAt: new Date().toISOString(),
      readAt: null,
    });
  }

  return {
    async createReport(userId, userName, input) {
      const place = places.get(input.placeId);
      if (!place) {
        throw new ReportDomainError(404, 'PLACE_NOT_FOUND', 'Lokasi tidak ditemukan.');
      }

      const now = new Date().toISOString();
      const id = randomUUID();
      const resolvedName = users.get(userId)?.fullName || userName || 'Pengguna Aksesin';

      const images: ReportImageRecord[] = input.photos.map((photo) => {
        const meta = validateReportPhotoDataUrl(photo.dataUrl)!;
        return {
          id: randomUUID(),
          reportId: id,
          userId,
          fileName: photo.fileName,
          mimeType: meta.mimeType,
          fileSize: meta.fileSize,
          imageData: photo.dataUrl,
          createdAt: now,
        };
      });

      const history: ReportHistoryRecord[] = [
        {
          id: randomUUID(),
          reportId: id,
          actorId: userId,
          actorName: resolvedName,
          actorRole: 'user',
          previousStatus: null,
          newStatus: 'pending',
          note: 'Laporan dikirim oleh pengguna.',
          createdAt: now,
        },
      ];

      const record: LocationReportRecord = {
        id,
        userId,
        userName: resolvedName,
        userAvatarUrl: users.get(userId)?.avatarUrl ?? null,
        placeId: place.id,
        placeName: place.name,
        placeCategory: place.category,
        placeAddress: place.address,
        latitude: place.latitude,
        longitude: place.longitude,
        category: input.category,
        categoryLabel: REPORT_CATEGORY_LABELS[input.category],
        reason: input.reason,
        status: 'pending',
        statusLabel: REPORT_STATUS_LABELS.pending,
        adminId: null,
        adminName: null,
        adminNote: '',
        pointsAwarded: 0,
        reviewedAt: null,
        createdAt: now,
        updatedAt: now,
        images,
        history,
      };

      reports.set(id, record);
      pushNotification(
        userId,
        'report_submitted',
        'Laporan lokasi dikirim',
        `Laporan Anda untuk ${place.name} berhasil dikirim dan sedang menunggu persetujuan admin.`,
        id,
        '/laporan-saya',
      );
      return structuredClone(record);
    },

    async listUserReports(userId, status = 'all') {
      return Array.from(reports.values())
        .filter((r) => r.userId === userId && (status === 'all' || r.status === status))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((r) => structuredClone(r));
    },

    async getUserReport(userId, reportId) {
      const r = reports.get(reportId);
      if (!r || r.userId !== userId) return null;
      return structuredClone(r);
    },

    async updateUserReport(userId, userName, reportId, input) {
      const existing = reports.get(reportId);
      if (!existing) {
        throw new ReportDomainError(404, 'REPORT_NOT_FOUND', 'Laporan tidak ditemukan.');
      }
      if (existing.userId !== userId) {
        throw new ReportDomainError(403, 'FORBIDDEN', 'Anda tidak memiliki akses untuk mengedit laporan ini.');
      }
      if (existing.status !== 'pending' && existing.status !== 'revision_required') {
        throw new ReportDomainError(
          409,
          'REPORT_NOT_EDITABLE',
          'Laporan yang sudah disetujui atau ditolak tidak dapat diedit.',
        );
      }

      const keptImages = existing.images.filter((img) => input.keepImageIds.includes(img.id));
      if (keptImages.length + input.newPhotos.length > MAX_REPORT_IMAGES) {
        throw new ReportDomainError(400, 'TOO_MANY_PHOTOS', `Maksimal ${MAX_REPORT_IMAGES} foto bukti.`);
      }

      const now = new Date().toISOString();
      const addedImages: ReportImageRecord[] = input.newPhotos.map((photo) => {
        const meta = validateReportPhotoDataUrl(photo.dataUrl)!;
        return {
          id: randomUUID(),
          reportId,
          userId,
          fileName: photo.fileName,
          mimeType: meta.mimeType,
          fileSize: meta.fileSize,
          imageData: photo.dataUrl,
          createdAt: now,
        };
      });

      const prevStatus = existing.status;
      const actorName = existing.userName || userName || 'Pengguna Aksesin';
      existing.category = input.category;
      existing.categoryLabel = REPORT_CATEGORY_LABELS[input.category];
      existing.reason = input.reason;
      existing.status = 'pending';
      existing.statusLabel = REPORT_STATUS_LABELS.pending;
      existing.updatedAt = now;
      existing.images = [...keptImages, ...addedImages];
      existing.history.push({
        id: randomUUID(),
        reportId,
        actorId: userId,
        actorName,
        actorRole: 'user',
        previousStatus: prevStatus,
        newStatus: 'pending',
        note: prevStatus === 'revision_required'
          ? 'Laporan diperbaiki dan dikirim ulang oleh pengguna.'
          : 'Laporan diperbarui oleh pengguna.',
        createdAt: now,
      });

      pushNotification(
        userId,
        'report_submitted',
        'Laporan diperbarui',
        `Perubahan laporan untuk ${existing.placeName} telah dikirim ulang dan menunggu pemeriksaan admin.`,
        reportId,
        '/laporan-saya',
      );

      return structuredClone(existing);
    },

    async listAdminReports(query) {
      const all = Array.from(reports.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const statusCounts: Record<ReportStatus, number> = {
        pending: 0,
        approved: 0,
        rejected: 0,
        revision_required: 0,
      };
      for (const r of all) statusCounts[r.status]++;

      const needle = query.q.toLowerCase();
      const filtered = all.filter((r) => {
        if (query.status !== 'all' && r.status !== query.status) return false;
        if (query.category !== 'all' && r.category !== query.category) return false;
        if (needle) {
          const match =
            r.id.toLowerCase().includes(needle) ||
            r.userName.toLowerCase().includes(needle) ||
            r.placeName.toLowerCase().includes(needle);
          if (!match) return false;
        }
        return true;
      });

      const offset = (query.page - 1) * query.pageSize;
      const items: AdminReportSummaryItem[] = filtered
        .slice(offset, offset + query.pageSize)
        .map((r) => ({
          id: r.id,
          userId: r.userId,
          userName: r.userName,
          userAvatarUrl: r.userAvatarUrl,
          placeId: r.placeId,
          placeName: r.placeName,
          placeCategory: r.placeCategory,
          placeAddress: r.placeAddress,
          category: r.category,
          categoryLabel: r.categoryLabel,
          status: r.status,
          statusLabel: r.statusLabel,
          pointsAwarded: r.pointsAwarded,
          photoCount: r.images.length,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
        }));

      return {
        items,
        total: filtered.length,
        page: query.page,
        pageSize: query.pageSize,
        statusCounts,
      };
    },

    async getAdminReportDetail(reportId) {
      const r = reports.get(reportId);
      return r ? structuredClone(r) : null;
    },

    async reviewReport(adminId, adminName, reportId, input) {
      const existing = reports.get(reportId);
      if (!existing) {
        throw new ReportDomainError(404, 'REPORT_NOT_FOUND', 'Laporan tidak ditemukan.');
      }
      if (existing.status === 'approved' || existing.status === 'rejected') {
        throw new ReportDomainError(
          409,
          'REPORT_ALREADY_FINALIZED',
          'Laporan ini sudah selesai ditinjau dan tidak dapat diubah lagi.',
        );
      }

      const now = new Date().toISOString();
      const prevStatus = existing.status;
      existing.adminId = adminId;
      existing.adminName = adminName || 'Admin Aksesin';
      existing.reviewedAt = now;
      existing.updatedAt = now;

      if (input.decision === 'approve') {
        const basePoints = REPORT_BASE_POINTS;
        const bonusPoints = existing.images.length > 0 ? REPORT_PHOTO_BONUS_POINTS : 0;
        const totalPoints = basePoints + bonusPoints;

        existing.status = 'approved';
        existing.statusLabel = REPORT_STATUS_LABELS.approved;
        existing.adminNote = input.adminNote ?? '';

        if (!pointTx.has(reportId)) {
          existing.pointsAwarded = totalPoints;
          pointTx.set(reportId, {
            id: randomUUID(),
            userId: existing.userId,
            reportId,
            placeName: existing.placeName,
            basePoints,
            bonusPoints,
            totalPoints,
            description: bonusPoints > 0
              ? `Laporan valid untuk ${existing.placeName} (+${basePoints} dasar, +${bonusPoints} bonus foto)`
              : `Laporan valid untuk ${existing.placeName} (+${basePoints} dasar)`,
            createdAt: now,
          });

          pushNotification(
            existing.userId,
            'points_awarded',
            `+${totalPoints} Poin Berhasil Ditambahkan!`,
            `Anda memperoleh ${totalPoints} poin dari laporan lokasi ${existing.placeName} yang telah disetujui.`,
            reportId,
            '/poin-saya',
          );
        }

        existing.history.push({
          id: randomUUID(),
          reportId,
          actorId: adminId,
          actorName: existing.adminName,
          actorRole: 'admin',
          previousStatus: prevStatus,
          newStatus: 'approved',
          note: existing.adminNote || `Laporan disetujui (+${existing.pointsAwarded} poin).`,
          createdAt: now,
        });

        pushNotification(
          existing.userId,
          'report_approved',
          'Laporan disetujui admin',
          `Laporan Anda untuk ${existing.placeName} telah diterima dan diverifikasi oleh admin.`,
          reportId,
          '/laporan-saya',
        );
      } else if (input.decision === 'reject') {
        existing.status = 'rejected';
        existing.statusLabel = REPORT_STATUS_LABELS.rejected;
        existing.adminNote = input.reason;
        existing.pointsAwarded = 0;

        existing.history.push({
          id: randomUUID(),
          reportId,
          actorId: adminId,
          actorName: existing.adminName,
          actorRole: 'admin',
          previousStatus: prevStatus,
          newStatus: 'rejected',
          note: input.reason,
          createdAt: now,
        });

        pushNotification(
          existing.userId,
          'report_rejected',
          'Laporan ditolak admin',
          `Laporan Anda untuk ${existing.placeName} ditolak. Alasan: ${input.reason}`,
          reportId,
          '/laporan-saya',
        );
      } else {
        existing.status = 'revision_required';
        existing.statusLabel = REPORT_STATUS_LABELS.revision_required;
        existing.adminNote = input.note;
        existing.pointsAwarded = 0;

        existing.history.push({
          id: randomUUID(),
          reportId,
          actorId: adminId,
          actorName: existing.adminName,
          actorRole: 'admin',
          previousStatus: prevStatus,
          newStatus: 'revision_required',
          note: input.note,
          createdAt: now,
        });

        pushNotification(
          existing.userId,
          'report_revision_required',
          'Laporan membutuhkan revisi',
          `Admin meminta perbaikan laporan untuk ${existing.placeName}. Catatan: ${input.note}`,
          reportId,
          '/laporan-saya',
        );
      }

      return structuredClone(existing);
    },

    async getUserPoints(userId) {
      const userReports = Array.from(reports.values()).filter((r) => r.userId === userId);
      const userTransactions = Array.from(pointTx.values())
        .filter((t) => t.userId === userId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      const totalPoints = userTransactions.reduce((sum, t) => sum + t.totalPoints, 0);

      const totalsByUser = new Map<string, { points: number; approved: number }>();
      for (const tx of pointTx.values()) {
        const cur = totalsByUser.get(tx.userId) ?? { points: 0, approved: 0 };
        cur.points += tx.totalPoints;
        cur.approved += 1;
        totalsByUser.set(tx.userId, cur);
      }

      const leaderboard: LeaderboardEntry[] = Array.from(totalsByUser.entries())
        .sort((a, b) => b[1].points - a[1].points || b[1].approved - a[1].approved)
        .slice(0, 10)
        .map(([uid, stats], index) => ({
          rank: index + 1,
          userId: uid,
          displayName: formatAuthorName(users.get(uid)?.fullName ?? 'Pengguna Aksesin'),
          totalPoints: stats.points,
          approvedReports: stats.approved,
          isCurrentUser: uid === userId,
        }));

      return {
        totalPoints,
        totalReports: userReports.length,
        approvedReports: userReports.filter((r) => r.status === 'approved').length,
        rejectedReports: userReports.filter((r) => r.status === 'rejected').length,
        pendingReports: userReports.filter((r) => r.status === 'pending').length,
        revisionRequiredReports: userReports.filter((r) => r.status === 'revision_required').length,
        transactions: userTransactions.map((t) => structuredClone(t)),
        leaderboard,
      };
    },

    async listUserNotifications(userId) {
      const items = notifications
        .filter((n) => n.userId === userId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 50)
        .map((n) => structuredClone(n));
      const unreadCount = items.filter((n) => !n.isRead).length;
      return { items, unreadCount };
    },

    async markNotificationRead(userId, notificationId) {
      const now = new Date().toISOString();
      let updated = 0;
      for (const n of notifications) {
        if (n.userId !== userId || n.isRead) continue;
        if (notificationId === 'all' || n.id === notificationId) {
          n.isRead = true;
          n.readAt = now;
          updated++;
        }
      }
      return updated;
    },
  };
}

/**
 * Prisma / PostgreSQL transactional store.
 */
export function createPrismaLocationReportStore(): LocationReportStore {
  type RawReportRow = {
    id: string;
    user_id: string;
    user_name: string | null;
    user_avatar_url: string | null;
    place_id: string;
    place_name: string;
    place_category: string | null;
    place_address: string | null;
    latitude: number | null;
    longitude: number | null;
    category: ReportCategory;
    reason: string;
    status: ReportStatus;
    admin_id: string | null;
    admin_name: string | null;
    admin_note: string;
    points_awarded: number;
    reviewed_at: Date | null;
    created_at: Date;
    updated_at: Date;
  };

  type RawImageRow = {
    id: string;
    report_id: string;
    user_id: string;
    file_name: string;
    mime_type: 'image/jpeg' | 'image/png';
    file_size: number;
    image_data: string;
    created_at: Date;
  };

  type RawHistoryRow = {
    id: string;
    report_id: string;
    actor_id: string | null;
    actor_name: string;
    actor_role: 'user' | 'admin' | 'system';
    previous_status: ReportStatus | null;
    new_status: ReportStatus;
    note: string;
    created_at: Date;
  };

  type SqlRunner = Pick<ReturnType<typeof getPrisma>, '$queryRaw' | '$executeRaw'>;

  async function hydrateReports(db: SqlRunner, rows: RawReportRow[]): Promise<LocationReportRecord[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);

    const imageRows = await db.$queryRaw<RawImageRow[]>`
      SELECT id, report_id, user_id, file_name, mime_type, file_size, image_data, created_at
      FROM public.report_images
      WHERE report_id = ANY(${ids}::uuid[])
      ORDER BY created_at ASC`;

    const historyRows = await db.$queryRaw<RawHistoryRow[]>`
      SELECT id, report_id, actor_id, actor_name, actor_role, previous_status, new_status, note, created_at
      FROM public.report_status_history
      WHERE report_id = ANY(${ids}::uuid[])
      ORDER BY created_at ASC`;

    const imagesByReport = new Map<string, ReportImageRecord[]>();
    for (const img of imageRows) {
      const list = imagesByReport.get(img.report_id) ?? [];
      list.push({
        id: img.id,
        reportId: img.report_id,
        userId: img.user_id,
        fileName: img.file_name,
        mimeType: img.mime_type,
        fileSize: img.file_size,
        imageData: img.image_data,
        createdAt: img.created_at.toISOString(),
      });
      imagesByReport.set(img.report_id, list);
    }

    const historyByReport = new Map<string, ReportHistoryRecord[]>();
    for (const h of historyRows) {
      const list = historyByReport.get(h.report_id) ?? [];
      list.push({
        id: h.id,
        reportId: h.report_id,
        actorId: h.actor_id,
        actorName: h.actor_name,
        actorRole: h.actor_role,
        previousStatus: h.previous_status,
        newStatus: h.new_status,
        note: h.note,
        createdAt: h.created_at.toISOString(),
      });
      historyByReport.set(h.report_id, list);
    }

    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      userName: r.user_name || 'Pengguna Aksesin',
      userAvatarUrl: r.user_avatar_url ?? null,
      placeId: r.place_id,
      placeName: r.place_name,
      placeCategory: r.place_category ?? 'Umum',
      placeAddress: r.place_address ?? '',
      latitude: r.latitude,
      longitude: r.longitude,
      category: r.category,
      categoryLabel: REPORT_CATEGORY_LABELS[r.category],
      reason: r.reason,
      status: r.status,
      statusLabel: REPORT_STATUS_LABELS[r.status],
      adminId: r.admin_id,
      adminName: r.admin_name,
      adminNote: r.admin_note,
      pointsAwarded: r.points_awarded,
      reviewedAt: r.reviewed_at ? r.reviewed_at.toISOString() : null,
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
      images: imagesByReport.get(r.id) ?? [],
      history: historyByReport.get(r.id) ?? [],
    }));
  }

  async function fetchReportRowById(db: SqlRunner, reportId: string): Promise<RawReportRow | null> {
    const rows = await db.$queryRaw<RawReportRow[]>`
      SELECT
        r.id,
        r.user_id,
        COALESCE(NULLIF(trim(u.raw_user_meta_data->>'full_name'), ''), 'Pengguna Aksesin') AS user_name,
        COALESCE(NULLIF(trim(u.raw_user_meta_data->>'avatar_url'), ''), NULLIF(trim(u.raw_user_meta_data->>'picture'), '')) AS user_avatar_url,
        r.place_id,
        COALESCE(pl.name, r.place_name) AS place_name,
        pl.category AS place_category,
        pl.address AS place_address,
        pl.latitude,
        pl.longitude,
        r.category,
        r.reason,
        r.status,
        r.admin_id,
        COALESCE(NULLIF(trim(adm.raw_user_meta_data->>'full_name'), ''), NULL) AS admin_name,
        r.admin_note,
        r.points_awarded,
        r.reviewed_at,
        r.created_at,
        r.updated_at
      FROM public.reports r
      LEFT JOIN auth.users u ON u.id = r.user_id
      LEFT JOIN auth.users adm ON adm.id = r.admin_id
      LEFT JOIN public.places pl ON pl.id = r.place_id
      WHERE r.id = ${reportId}::uuid
      LIMIT 1`;
    return rows[0] ?? null;
  }

  return {
    async createReport(userId, userName, input) {
      const db = getPrisma();
      const createdId = await db.$transaction(async (tx) => {
        const [place] = await tx.$queryRaw<{ id: string; name: string }[]>`
          SELECT id, name FROM public.places WHERE id = ${input.placeId}::uuid LIMIT 1`;
        if (!place) {
          throw new ReportDomainError(404, 'PLACE_NOT_FOUND', 'Lokasi tidak ditemukan.');
        }

        const [userRow] = await tx.$queryRaw<{ full_name: string | null }[]>`
          SELECT raw_user_meta_data->>'full_name' AS full_name FROM auth.users WHERE id = ${userId}::uuid LIMIT 1`;
        const resolvedName = userRow?.full_name?.trim() || userName || 'Pengguna Aksesin';

        const [report] = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO public.reports (user_id, place_id, place_name, category, reason, status)
          VALUES (${userId}::uuid, ${place.id}::uuid, ${place.name}, ${input.category}, ${input.reason}, 'pending')
          RETURNING id`;

        if (!report) {
          throw new ReportDomainError(500, 'CREATE_REPORT_FAILED', 'Gagal membuat laporan lokasi.');
        }

        for (const photo of input.photos) {
          const meta = validateReportPhotoDataUrl(photo.dataUrl);
          if (!meta) {
            throw new ReportDomainError(400, 'INVALID_IMAGE', 'Format atau ukuran foto bukti tidak valid.');
          }
          await tx.$executeRaw`
            INSERT INTO public.report_images (report_id, user_id, file_name, mime_type, file_size, image_data)
            VALUES (${report.id}::uuid, ${userId}::uuid, ${photo.fileName}, ${meta.mimeType}, ${meta.fileSize}, ${photo.dataUrl})`;
        }

        await tx.$executeRaw`
          INSERT INTO public.report_status_history (report_id, actor_id, actor_name, actor_role, previous_status, new_status, note)
          VALUES (${report.id}::uuid, ${userId}::uuid, ${resolvedName}, 'user', NULL, 'pending', 'Laporan dikirim oleh pengguna.')`;

        await tx.$executeRaw`
          INSERT INTO public.notifications (user_id, type, title, message, report_id, deep_link)
          VALUES (
            ${userId}::uuid,
            'report_submitted',
            'Laporan lokasi dikirim',
            ${`Laporan Anda untuk ${place.name} berhasil dikirim dan sedang menunggu persetujuan admin.`},
            ${report.id}::uuid,
            '/laporan-saya'
          )`;

        return report.id;
      });

      const row = await fetchReportRowById(db, createdId);
      if (!row) {
        throw new ReportDomainError(500, 'CREATE_REPORT_FAILED', 'Laporan tidak ditemukan setelah dibuat.');
      }
      const [hydrated] = await hydrateReports(db, [row]);
      return hydrated!;
    },

    async listUserReports(userId, status = 'all') {
      const db = getPrisma();
      const rows = status === 'all'
        ? await db.$queryRaw<RawReportRow[]>`
            SELECT
              r.id, r.user_id,
              COALESCE(NULLIF(trim(u.raw_user_meta_data->>'full_name'), ''), 'Pengguna Aksesin') AS user_name,
              NULL::text AS user_avatar_url,
              r.place_id,
              COALESCE(pl.name, r.place_name) AS place_name,
              pl.category AS place_category,
              pl.address AS place_address,
              pl.latitude, pl.longitude,
              r.category, r.reason, r.status,
              r.admin_id, NULL::text AS admin_name,
              r.admin_note, r.points_awarded, r.reviewed_at, r.created_at, r.updated_at
            FROM public.reports r
            LEFT JOIN auth.users u ON u.id = r.user_id
            LEFT JOIN public.places pl ON pl.id = r.place_id
            WHERE r.user_id = ${userId}::uuid
            ORDER BY r.created_at DESC
            LIMIT 100`
        : await db.$queryRaw<RawReportRow[]>`
            SELECT
              r.id, r.user_id,
              COALESCE(NULLIF(trim(u.raw_user_meta_data->>'full_name'), ''), 'Pengguna Aksesin') AS user_name,
              NULL::text AS user_avatar_url,
              r.place_id,
              COALESCE(pl.name, r.place_name) AS place_name,
              pl.category AS place_category,
              pl.address AS place_address,
              pl.latitude, pl.longitude,
              r.category, r.reason, r.status,
              r.admin_id, NULL::text AS admin_name,
              r.admin_note, r.points_awarded, r.reviewed_at, r.created_at, r.updated_at
            FROM public.reports r
            LEFT JOIN auth.users u ON u.id = r.user_id
            LEFT JOIN public.places pl ON pl.id = r.place_id
            WHERE r.user_id = ${userId}::uuid AND r.status = ${status}
            ORDER BY r.created_at DESC
            LIMIT 100`;

      return hydrateReports(db, rows);
    },

    async getUserReport(userId, reportId) {
      const db = getPrisma();
      const row = await fetchReportRowById(db, reportId);
      if (!row || row.user_id !== userId) return null;
      const [hydrated] = await hydrateReports(db, [row]);
      return hydrated ?? null;
    },

    async updateUserReport(userId, userName, reportId, input) {
      const db = getPrisma();
      await db.$transaction(async (tx) => {
        const [existing] = await tx.$queryRaw<{
          id: string;
          user_id: string;
          place_name: string;
          status: ReportStatus;
        }[]>`
          SELECT id, user_id, place_name, status
          FROM public.reports
          WHERE id = ${reportId}::uuid
          FOR UPDATE`;

        if (!existing) {
          throw new ReportDomainError(404, 'REPORT_NOT_FOUND', 'Laporan tidak ditemukan.');
        }
        if (existing.user_id !== userId) {
          throw new ReportDomainError(403, 'FORBIDDEN', 'Anda tidak memiliki akses untuk mengedit laporan ini.');
        }
        if (existing.status !== 'pending' && existing.status !== 'revision_required') {
          throw new ReportDomainError(
            409,
            'REPORT_NOT_EDITABLE',
            'Laporan yang sudah disetujui atau ditolak tidak dapat diedit.',
          );
        }

        const existingImages = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM public.report_images WHERE report_id = ${reportId}::uuid`;
        const validKeepIds = existingImages
          .map((img) => img.id)
          .filter((id) => input.keepImageIds.includes(id));

        if (validKeepIds.length + input.newPhotos.length > MAX_REPORT_IMAGES) {
          throw new ReportDomainError(400, 'TOO_MANY_PHOTOS', `Maksimal ${MAX_REPORT_IMAGES} foto bukti.`);
        }

        if (validKeepIds.length === 0) {
          await tx.$executeRaw`
            DELETE FROM public.report_images WHERE report_id = ${reportId}::uuid`;
        } else {
          await tx.$executeRaw`
            DELETE FROM public.report_images
            WHERE report_id = ${reportId}::uuid AND NOT (id = ANY(${validKeepIds}::uuid[]))`;
        }

        for (const photo of input.newPhotos) {
          const meta = validateReportPhotoDataUrl(photo.dataUrl);
          if (!meta) {
            throw new ReportDomainError(400, 'INVALID_IMAGE', 'Format atau ukuran foto bukti tidak valid.');
          }
          await tx.$executeRaw`
            INSERT INTO public.report_images (report_id, user_id, file_name, mime_type, file_size, image_data)
            VALUES (${reportId}::uuid, ${userId}::uuid, ${photo.fileName}, ${meta.mimeType}, ${meta.fileSize}, ${photo.dataUrl})`;
        }

        await tx.$executeRaw`
          UPDATE public.reports
          SET category = ${input.category},
              reason = ${input.reason},
              status = 'pending',
              updated_at = now()
          WHERE id = ${reportId}::uuid`;

        const [userRow] = await tx.$queryRaw<{ full_name: string | null }[]>`
          SELECT raw_user_meta_data->>'full_name' AS full_name FROM auth.users WHERE id = ${userId}::uuid LIMIT 1`;
        const resolvedName = userRow?.full_name?.trim() || userName || 'Pengguna Aksesin';

        const historyNote = existing.status === 'revision_required'
          ? 'Laporan diperbaiki dan dikirim ulang oleh pengguna.'
          : 'Laporan diperbarui oleh pengguna.';

        await tx.$executeRaw`
          INSERT INTO public.report_status_history (report_id, actor_id, actor_name, actor_role, previous_status, new_status, note)
          VALUES (${reportId}::uuid, ${userId}::uuid, ${resolvedName}, 'user', ${existing.status}, 'pending', ${historyNote})`;

        await tx.$executeRaw`
          INSERT INTO public.notifications (user_id, type, title, message, report_id, deep_link)
          VALUES (
            ${userId}::uuid,
            'report_submitted',
            'Laporan diperbarui',
            ${`Perubahan laporan untuk ${existing.place_name} telah dikirim ulang dan menunggu pemeriksaan admin.`},
            ${reportId}::uuid,
            '/laporan-saya'
          )`;
      });

      const updatedRow = await fetchReportRowById(db, reportId);
      const [hydrated] = await hydrateReports(db, [updatedRow!]);
      return hydrated!;
    },

    async listAdminReports(query) {
      const db = getPrisma();
      const countRows = await db.$queryRaw<{ status: ReportStatus; count: bigint }[]>`
        SELECT status, COUNT(*)::bigint AS count
        FROM public.reports
        GROUP BY status`;

      const statusCounts: Record<ReportStatus, number> = {
        pending: 0,
        approved: 0,
        rejected: 0,
        revision_required: 0,
      };
      for (const row of countRows) {
        statusCounts[row.status] = Number(row.count);
      }

      const statusFilter = query.status === 'all' ? null : query.status;
      const categoryFilter = query.category === 'all' ? null : query.category;
      const searchPattern = query.q ? `%${query.q}%` : null;
      const offset = (query.page - 1) * query.pageSize;

      type RawAdminSummary = {
        id: string;
        user_id: string;
        user_name: string | null;
        user_avatar_url: string | null;
        place_id: string;
        place_name: string;
        place_category: string | null;
        place_address: string | null;
        category: ReportCategory;
        status: ReportStatus;
        points_awarded: number;
        photo_count: bigint;
        created_at: Date;
        updated_at: Date;
      };

      const [totalRow] = await db.$queryRaw<{ count: bigint }[]>`
        SELECT COUNT(*)::bigint AS count
        FROM public.reports r
        LEFT JOIN auth.users u ON u.id = r.user_id
        LEFT JOIN public.places pl ON pl.id = r.place_id
        WHERE (${statusFilter}::text IS NULL OR r.status = ${statusFilter})
          AND (${categoryFilter}::text IS NULL OR r.category = ${categoryFilter})
          AND (
            ${searchPattern}::text IS NULL
            OR r.id::text ILIKE ${searchPattern}
            OR COALESCE(pl.name, r.place_name) ILIKE ${searchPattern}
            OR COALESCE(u.raw_user_meta_data->>'full_name', '') ILIKE ${searchPattern}
          )`;

      const rows = await db.$queryRaw<RawAdminSummary[]>`
        SELECT
          r.id,
          r.user_id,
          COALESCE(NULLIF(trim(u.raw_user_meta_data->>'full_name'), ''), 'Pengguna Aksesin') AS user_name,
          COALESCE(NULLIF(trim(u.raw_user_meta_data->>'avatar_url'), ''), NULLIF(trim(u.raw_user_meta_data->>'picture'), '')) AS user_avatar_url,
          r.place_id,
          COALESCE(pl.name, r.place_name) AS place_name,
          pl.category AS place_category,
          pl.address AS place_address,
          r.category,
          r.status,
          r.points_awarded,
          (SELECT COUNT(*)::bigint FROM public.report_images ri WHERE ri.report_id = r.id) AS photo_count,
          r.created_at,
          r.updated_at
        FROM public.reports r
        LEFT JOIN auth.users u ON u.id = r.user_id
        LEFT JOIN public.places pl ON pl.id = r.place_id
        WHERE (${statusFilter}::text IS NULL OR r.status = ${statusFilter})
          AND (${categoryFilter}::text IS NULL OR r.category = ${categoryFilter})
          AND (
            ${searchPattern}::text IS NULL
            OR r.id::text ILIKE ${searchPattern}
            OR COALESCE(pl.name, r.place_name) ILIKE ${searchPattern}
            OR COALESCE(u.raw_user_meta_data->>'full_name', '') ILIKE ${searchPattern}
          )
        ORDER BY
          CASE WHEN r.status = 'pending' THEN 0 WHEN r.status = 'revision_required' THEN 1 ELSE 2 END,
          r.created_at DESC
        LIMIT ${query.pageSize} OFFSET ${offset}`;

      return {
        items: rows.map((r) => ({
          id: r.id,
          userId: r.user_id,
          userName: r.user_name || 'Pengguna Aksesin',
          userAvatarUrl: r.user_avatar_url ?? null,
          placeId: r.place_id,
          placeName: r.place_name,
          placeCategory: r.place_category ?? 'Umum',
          placeAddress: r.place_address ?? '',
          category: r.category,
          categoryLabel: REPORT_CATEGORY_LABELS[r.category],
          status: r.status,
          statusLabel: REPORT_STATUS_LABELS[r.status],
          pointsAwarded: r.points_awarded,
          photoCount: Number(r.photo_count),
          createdAt: r.created_at.toISOString(),
          updatedAt: r.updated_at.toISOString(),
        })),
        total: Number(totalRow?.count ?? 0),
        page: query.page,
        pageSize: query.pageSize,
        statusCounts,
      };
    },

    async getAdminReportDetail(reportId) {
      const db = getPrisma();
      const row = await fetchReportRowById(db, reportId);
      if (!row) return null;
      const [hydrated] = await hydrateReports(db, [row]);
      return hydrated ?? null;
    },

    async reviewReport(adminId, adminName, reportId, input) {
      const db = getPrisma();

      await db.$transaction(async (tx) => {
        const [existing] = await tx.$queryRaw<{
          id: string;
          user_id: string;
          place_name: string;
          status: ReportStatus;
        }[]>`
          SELECT id, user_id, place_name, status
          FROM public.reports
          WHERE id = ${reportId}::uuid
          FOR UPDATE`;

        if (!existing) {
          throw new ReportDomainError(404, 'REPORT_NOT_FOUND', 'Laporan tidak ditemukan.');
        }
        if (existing.status === 'approved' || existing.status === 'rejected') {
          throw new ReportDomainError(
            409,
            'REPORT_ALREADY_FINALIZED',
            'Laporan ini sudah selesai ditinjau dan tidak dapat diubah lagi.',
          );
        }

        const [adminRow] = await tx.$queryRaw<{ full_name: string | null }[]>`
          SELECT raw_user_meta_data->>'full_name' AS full_name FROM auth.users WHERE id = ${adminId}::uuid LIMIT 1`;
        const resolvedAdminName = adminRow?.full_name?.trim() || adminName || 'Admin Aksesin';

        if (input.decision === 'approve') {
          const [photoCountRow] = await tx.$queryRaw<{ count: bigint }[]>`
            SELECT COUNT(*)::bigint AS count FROM public.report_images WHERE report_id = ${reportId}::uuid`;
          const photoCount = Number(photoCountRow?.count ?? 0);
          const basePoints = REPORT_BASE_POINTS;
          const bonusPoints = photoCount > 0 ? REPORT_PHOTO_BONUS_POINTS : 0;
          const totalPoints = basePoints + bonusPoints;

          const description = bonusPoints > 0
            ? `Laporan valid untuk ${existing.place_name} (+${basePoints} dasar, +${bonusPoints} bonus foto)`
            : `Laporan valid untuk ${existing.place_name} (+${basePoints} dasar)`;

          const insertedTx = await tx.$queryRaw<{ id: string }[]>`
            INSERT INTO public.point_transactions (user_id, report_id, base_points, bonus_points, total_points, description)
            VALUES (${existing.user_id}::uuid, ${reportId}::uuid, ${basePoints}, ${bonusPoints}, ${totalPoints}, ${description})
            ON CONFLICT (report_id) DO NOTHING
            RETURNING id`;

          const awardedNow = insertedTx.length > 0 ? totalPoints : 0;
          const adminNote = input.adminNote ?? '';

          await tx.$executeRaw`
            UPDATE public.reports
            SET status = 'approved',
                admin_id = ${adminId}::uuid,
                admin_note = ${adminNote},
                points_awarded = GREATEST(points_awarded, ${awardedNow}),
                reviewed_at = now(),
                updated_at = now()
            WHERE id = ${reportId}::uuid`;

          await tx.$executeRaw`
            INSERT INTO public.report_status_history (report_id, actor_id, actor_name, actor_role, previous_status, new_status, note)
            VALUES (
              ${reportId}::uuid,
              ${adminId}::uuid,
              ${resolvedAdminName},
              'admin',
              ${existing.status},
              'approved',
              ${adminNote || `Laporan disetujui (+${totalPoints} poin).`}
            )`;

          await tx.$executeRaw`
            INSERT INTO public.notifications (user_id, type, title, message, report_id, deep_link)
            VALUES (
              ${existing.user_id}::uuid,
              'report_approved',
              'Laporan disetujui admin',
              ${`Laporan Anda untuk ${existing.place_name} telah diterima dan diverifikasi oleh admin.`},
              ${reportId}::uuid,
              '/laporan-saya'
            )`;

          if (insertedTx.length > 0) {
            await tx.$executeRaw`
              INSERT INTO public.notifications (user_id, type, title, message, report_id, deep_link)
              VALUES (
                ${existing.user_id}::uuid,
                'points_awarded',
                ${`+${totalPoints} Poin Berhasil Ditambahkan!`},
                ${`Anda memperoleh ${totalPoints} poin dari laporan lokasi ${existing.place_name} yang telah disetujui.`},
                ${reportId}::uuid,
                '/poin-saya'
              )`;
          }
        } else if (input.decision === 'reject') {
          await tx.$executeRaw`
            UPDATE public.reports
            SET status = 'rejected',
                admin_id = ${adminId}::uuid,
                admin_note = ${input.reason},
                points_awarded = 0,
                reviewed_at = now(),
                updated_at = now()
            WHERE id = ${reportId}::uuid`;

          await tx.$executeRaw`
            INSERT INTO public.report_status_history (report_id, actor_id, actor_name, actor_role, previous_status, new_status, note)
            VALUES (${reportId}::uuid, ${adminId}::uuid, ${resolvedAdminName}, 'admin', ${existing.status}, 'rejected', ${input.reason})`;

          await tx.$executeRaw`
            INSERT INTO public.notifications (user_id, type, title, message, report_id, deep_link)
            VALUES (
              ${existing.user_id}::uuid,
              'report_rejected',
              'Laporan ditolak admin',
              ${`Laporan Anda untuk ${existing.place_name} ditolak. Alasan: ${input.reason}`},
              ${reportId}::uuid,
              '/laporan-saya'
            )`;
        } else {
          await tx.$executeRaw`
            UPDATE public.reports
            SET status = 'revision_required',
                admin_id = ${adminId}::uuid,
                admin_note = ${input.note},
                points_awarded = 0,
                reviewed_at = now(),
                updated_at = now()
            WHERE id = ${reportId}::uuid`;

          await tx.$executeRaw`
            INSERT INTO public.report_status_history (report_id, actor_id, actor_name, actor_role, previous_status, new_status, note)
            VALUES (${reportId}::uuid, ${adminId}::uuid, ${resolvedAdminName}, 'admin', ${existing.status}, 'revision_required', ${input.note})`;

          await tx.$executeRaw`
            INSERT INTO public.notifications (user_id, type, title, message, report_id, deep_link)
            VALUES (
              ${existing.user_id}::uuid,
              'report_revision_required',
              'Laporan membutuhkan revisi',
              ${`Admin meminta perbaikan laporan untuk ${existing.place_name}. Catatan: ${input.note}`},
              ${reportId}::uuid,
              '/laporan-saya'
            )`;
        }
      });

      const updatedRow = await fetchReportRowById(db, reportId);
      const [hydrated] = await hydrateReports(db, [updatedRow!]);
      return hydrated!;
    },

    async getUserPoints(userId) {
      const db = getPrisma();

      const statusRows = await db.$queryRaw<{ status: ReportStatus; count: bigint }[]>`
        SELECT status, COUNT(*)::bigint AS count
        FROM public.reports
        WHERE user_id = ${userId}::uuid
        GROUP BY status`;

      const counts: Record<ReportStatus, number> = {
        pending: 0,
        approved: 0,
        rejected: 0,
        revision_required: 0,
      };
      let totalReports = 0;
      for (const row of statusRows) {
        const c = Number(row.count);
        counts[row.status] = c;
        totalReports += c;
      }

      type RawTxRow = {
        id: string;
        user_id: string;
        report_id: string;
        place_name: string | null;
        base_points: number;
        bonus_points: number;
        total_points: number;
        description: string;
        created_at: Date;
      };

      const txRows = await db.$queryRaw<RawTxRow[]>`
        SELECT
          pt.id,
          pt.user_id,
          pt.report_id,
          COALESCE(pl.name, r.place_name, 'Lokasi') AS place_name,
          pt.base_points,
          pt.bonus_points,
          pt.total_points,
          pt.description,
          pt.created_at
        FROM public.point_transactions pt
        LEFT JOIN public.reports r ON r.id = pt.report_id
        LEFT JOIN public.places pl ON pl.id = r.place_id
        WHERE pt.user_id = ${userId}::uuid
        ORDER BY pt.created_at DESC
        LIMIT 100`;

      const [sumRow] = await db.$queryRaw<{ total: bigint }[]>`
        SELECT COALESCE(SUM(total_points), 0)::bigint AS total
        FROM public.point_transactions
        WHERE user_id = ${userId}::uuid`;

      type RawLeaderboardRow = {
        user_id: string;
        full_name: string | null;
        total_points: bigint;
        approved_reports: bigint;
      };

      const lbRows = await db.$queryRaw<RawLeaderboardRow[]>`
        SELECT
          pt.user_id,
          u.raw_user_meta_data->>'full_name' AS full_name,
          SUM(pt.total_points)::bigint AS total_points,
          COUNT(pt.id)::bigint AS approved_reports
        FROM public.point_transactions pt
        LEFT JOIN auth.users u ON u.id = pt.user_id
        GROUP BY pt.user_id, u.raw_user_meta_data->>'full_name'
        ORDER BY total_points DESC, approved_reports DESC
        LIMIT 10`;

      return {
        totalPoints: Number(sumRow?.total ?? 0),
        totalReports,
        approvedReports: counts.approved,
        rejectedReports: counts.rejected,
        pendingReports: counts.pending,
        revisionRequiredReports: counts.revision_required,
        transactions: txRows.map((t) => ({
          id: t.id,
          userId: t.user_id,
          reportId: t.report_id,
          placeName: t.place_name ?? 'Lokasi',
          basePoints: t.base_points,
          bonusPoints: t.bonus_points,
          totalPoints: t.total_points,
          description: t.description,
          createdAt: t.created_at.toISOString(),
        })),
        leaderboard: lbRows.map((lb, idx) => ({
          rank: idx + 1,
          userId: lb.user_id,
          displayName: formatAuthorName(lb.full_name),
          totalPoints: Number(lb.total_points),
          approvedReports: Number(lb.approved_reports),
          isCurrentUser: lb.user_id === userId,
        })),
      };
    },

    async listUserNotifications(userId) {
      const db = getPrisma();

      type RawNotifRow = {
        id: string;
        user_id: string;
        type: ReportNotificationType;
        title: string;
        message: string;
        report_id: string | null;
        deep_link: string;
        is_read: boolean;
        created_at: Date;
        read_at: Date | null;
      };

      const rows = await db.$queryRaw<RawNotifRow[]>`
        SELECT id, user_id, type, title, message, report_id, deep_link, is_read, created_at, read_at
        FROM public.notifications
        WHERE user_id = ${userId}::uuid
        ORDER BY created_at DESC
        LIMIT 50`;

      const [unreadRow] = await db.$queryRaw<{ count: bigint }[]>`
        SELECT COUNT(*)::bigint AS count
        FROM public.notifications
        WHERE user_id = ${userId}::uuid AND is_read = false`;

      return {
        items: rows.map((n) => ({
          id: n.id,
          userId: n.user_id,
          type: n.type,
          title: n.title,
          message: n.message,
          reportId: n.report_id,
          deepLink: n.deep_link,
          isRead: n.is_read,
          createdAt: n.created_at.toISOString(),
          readAt: n.read_at ? n.read_at.toISOString() : null,
        })),
        unreadCount: Number(unreadRow?.count ?? 0),
      };
    },

    async markNotificationRead(userId, notificationId) {
      const db = getPrisma();
      if (notificationId === 'all') {
        return db.$executeRaw`
          UPDATE public.notifications
          SET is_read = true, read_at = now()
          WHERE user_id = ${userId}::uuid AND is_read = false`;
      }
      return db.$executeRaw`
        UPDATE public.notifications
        SET is_read = true, read_at = now()
        WHERE id = ${notificationId}::uuid AND user_id = ${userId}::uuid AND is_read = false`;
    },
  };
}
