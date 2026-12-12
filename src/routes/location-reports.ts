import express, { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { supabaseAuthResolver, type AuthenticatedActor, type AuthResolver } from '../lib/auth.js';
import {
  REPORT_STATUSES,
  ReportDomainError,
  adminReportDecisionSchema,
  adminReportQuerySchema,
  createPrismaLocationReportStore,
  createReportSchema,
  editReportSchema,
  type LocationReportStore,
} from '../services/location-report.js';

function sendDomainError(res: Response, error: unknown): boolean {
  if (error instanceof ReportDomainError) {
    res.status(error.status).json({
      error: {
        code: error.code,
        message: error.message,
      },
    });
    return true;
  }
  return false;
}

const uuidParamSchema = z.strictObject({
  id: z.string().uuid({ message: 'ID tidak valid.' }),
});

const notificationParamSchema = z.strictObject({
  id: z.union([z.literal('all'), z.string().uuid({ message: 'ID notifikasi tidak valid.' })]),
});

export function createLocationReportsRouter(options?: {
  store?: LocationReportStore;
  authResolver?: AuthResolver;
}): Router {
  const router = Router();
  let defaultStore: LocationReportStore | undefined;

  const getStore = (): LocationReportStore => {
    if (options?.store) return options.store;
    if (!env.DATABASE_URL) {
      throw new ReportDomainError(503, 'DATABASE_UNAVAILABLE', 'Database belum tersedia.');
    }
    defaultStore ??= createPrismaLocationReportStore();
    return defaultStore;
  };

  const resolveAuth: AuthResolver = options?.authResolver ?? supabaseAuthResolver;

  router.use(express.json({ limit: '15mb' }));

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  async function requireAuth(req: Request, res: Response): Promise<AuthenticatedActor | null> {
    const actor = await resolveAuth(req);
    if (!actor) {
      res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Sesi tidak valid. Silakan masuk terlebih dahulu.',
        },
      });
      return null;
    }
    return actor;
  }

  async function requireAdmin(req: Request, res: Response): Promise<AuthenticatedActor | null> {
    const actor = await requireAuth(req, res);
    if (!actor) return null;
    if (actor.role !== 'admin') {
      res.status(403).json({
        error: {
          code: 'FORBIDDEN',
          message: 'Hanya admin yang dapat mengakses manajemen laporan.',
        },
      });
      return null;
    }
    return actor;
  }

  // ==================== USER SIDE ====================

  // POST /api/me/reports — Kirim laporan lokasi baru
  router.post('/me/reports', async (req, res, next) => {
    try {
      const actor = await requireAuth(req, res);
      if (!actor) return;

      const input = createReportSchema.parse(req.body);
      const report = await getStore().createReport(actor.id, 'Pengguna Aksesin', input);
      res.status(201).json({ data: report });
    } catch (error) {
      if (!sendDomainError(res, error)) next(error);
    }
  });

  // GET /api/me/reports — Daftar laporan milik pengguna (My Reports)
  router.get('/me/reports', async (req, res, next) => {
    try {
      const actor = await requireAuth(req, res);
      if (!actor) return;

      const status = z.enum(['all', ...REPORT_STATUSES]).default('all').parse(req.query.status);
      const items = await getStore().listUserReports(actor.id, status);
      res.json({ data: { items } });
    } catch (error) {
      if (!sendDomainError(res, error)) next(error);
    }
  });

  // GET /api/me/reports/:id — Detail laporan milik pengguna
  router.get('/me/reports/:id', async (req, res, next) => {
    try {
      const actor = await requireAuth(req, res);
      if (!actor) return;

      const { id } = uuidParamSchema.parse(req.params);
      const report = await getStore().getUserReport(actor.id, id);
      if (!report) {
        throw new ReportDomainError(404, 'REPORT_NOT_FOUND', 'Laporan tidak ditemukan.');
      }
      res.json({ data: report });
    } catch (error) {
      if (!sendDomainError(res, error)) next(error);
    }
  });

  // PATCH /api/me/reports/:id — Edit / perbaiki laporan (hanya Pending / Revision Required)
  router.patch('/me/reports/:id', async (req, res, next) => {
    try {
      const actor = await requireAuth(req, res);
      if (!actor) return;

      const { id } = uuidParamSchema.parse(req.params);
      const input = editReportSchema.parse(req.body);
      const updated = await getStore().updateUserReport(actor.id, 'Pengguna Aksesin', id, input);
      res.json({ data: updated });
    } catch (error) {
      if (!sendDomainError(res, error)) next(error);
    }
  });

  // GET /api/me/points — Poin, statistik laporan, riwayat transaksi poin & leaderboard
  router.get('/me/points', async (req, res, next) => {
    try {
      const actor = await requireAuth(req, res);
      if (!actor) return;

      const summary = await getStore().getUserPoints(actor.id);
      res.json({ data: summary });
    } catch (error) {
      if (!sendDomainError(res, error)) next(error);
    }
  });

  // GET /api/me/notifications — Notifikasi pengguna terkait laporan & poin
  router.get('/me/notifications', async (req, res, next) => {
    try {
      const actor = await requireAuth(req, res);
      if (!actor) return;

      const result = await getStore().listUserNotifications(actor.id);
      res.json({ data: result });
    } catch (error) {
      if (!sendDomainError(res, error)) next(error);
    }
  });

  // PATCH /api/me/notifications/:id/read — Tandai satu atau semua notifikasi sudah dibaca
  router.patch('/me/notifications/:id/read', async (req, res, next) => {
    try {
      const actor = await requireAuth(req, res);
      if (!actor) return;

      const { id } = notificationParamSchema.parse(req.params);
      const updatedCount = await getStore().markNotificationRead(actor.id, id);
      res.json({ data: { updatedCount } });
    } catch (error) {
      if (!sendDomainError(res, error)) next(error);
    }
  });

  // ==================== ADMIN SIDE ====================

  // GET /api/admin/reports — Daftar seluruh laporan untuk Admin Report Management
  router.get('/admin/reports', async (req, res, next) => {
    try {
      const actor = await requireAdmin(req, res);
      if (!actor) return;

      const query = adminReportQuerySchema.parse(
        Object.fromEntries(Object.entries(req.query).filter(([, value]) => value !== '')),
      );
      const result = await getStore().listAdminReports(query);
      res.json({ data: result });
    } catch (error) {
      if (!sendDomainError(res, error)) next(error);
    }
  });

  // GET /api/admin/reports/:id — Detail lengkap laporan untuk Admin
  router.get('/admin/reports/:id', async (req, res, next) => {
    try {
      const actor = await requireAdmin(req, res);
      if (!actor) return;

      const { id } = uuidParamSchema.parse(req.params);
      const detail = await getStore().getAdminReportDetail(id);
      if (!detail) {
        throw new ReportDomainError(404, 'REPORT_NOT_FOUND', 'Laporan tidak ditemukan.');
      }
      res.json({ data: detail });
    } catch (error) {
      if (!sendDomainError(res, error)) next(error);
    }
  });

  // PATCH /api/admin/reports/:id/decision — Approve, Reject, atau Request Revision
  router.patch('/admin/reports/:id/decision', async (req, res, next) => {
    try {
      const actor = await requireAdmin(req, res);
      if (!actor) return;

      const { id } = uuidParamSchema.parse(req.params);
      const input = adminReportDecisionSchema.parse(req.body);
      const updated = await getStore().reviewReport(actor.id, 'Admin Aksesin', id, input);
      res.json({ data: updated });
    } catch (error) {
      if (!sendDomainError(res, error)) next(error);
    }
  });

  return router;
}

export const locationReportsRouter = createLocationReportsRouter();
