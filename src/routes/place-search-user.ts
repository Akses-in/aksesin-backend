import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { env } from '../config/env.js';
import { supabaseAuthResolver, type AuthenticatedActor, type AuthResolver } from '../lib/auth.js';
import {
  PlaceSearchUserError,
  createPrismaPlaceSearchUserStore,
  createSavedFilterSchema,
  createSearchHistorySchema,
  searchHistoryQuerySchema,
  searchUserIdParamSchema,
  toPlaceSearchUserError,
  updateSavedFilterSchema,
  type PlaceSearchUserStore,
} from '../services/place-search-user.js';

type Handler = (req: Request, res: Response) => Promise<void>;

// PBI-07 & PBI-08: CRUD filter pencarian favorit & riwayat pencarian milik pengguna aktif.
export function createPlaceSearchUserRouter(options?: {
  store?: PlaceSearchUserStore;
  authResolver?: AuthResolver;
}): Router {
  const router = Router();
  const resolveAuth = options?.authResolver ?? supabaseAuthResolver;
  let defaultStore: PlaceSearchUserStore | undefined;

  const getStore = (): PlaceSearchUserStore => {
    if (options?.store) return options.store;
    if (!env.DATABASE_URL) {
      throw new PlaceSearchUserError(503, 'DATABASE_UNAVAILABLE', 'Database belum tersedia.');
    }
    defaultStore ??= createPrismaPlaceSearchUserStore();
    return defaultStore;
  };

  router.use('/me/search-filters', express.json({ limit: '50kb' }));
  router.use('/me/search-history', express.json({ limit: '50kb' }));

  const handle = (handler: Handler) => async (req: Request, res: Response, next: NextFunction) => {
    try {
      await handler(req, res);
    } catch (error) {
      const domainError = toPlaceSearchUserError(error);
      if (!domainError) {
        next(error);
        return;
      }
      res.status(domainError.status).json({
        error: { code: domainError.code, message: domainError.message },
      });
    }
  };

  async function requireActor(req: Request): Promise<AuthenticatedActor> {
    const actor = await resolveAuth(req);
    if (!actor) {
      throw new PlaceSearchUserError(
        401,
        'UNAUTHORIZED',
        'Sesi tidak valid. Silakan masuk terlebih dahulu.',
      );
    }
    return actor;
  }

  // --- PBI-07: Filter Pencarian Favorit ---

  router.get(
    '/me/search-filters',
    handle(async (req, res) => {
      const actor = await requireActor(req);
      const items = await getStore().listFilters(actor.id);
      res.set('Cache-Control', 'private, no-store');
      res.json({ data: { items } });
    }),
  );

  router.post(
    '/me/search-filters',
    handle(async (req, res) => {
      const actor = await requireActor(req);
      const input = createSavedFilterSchema.parse(req.body ?? {});
      const item = await getStore().createFilter(actor.id, input);
      res.set('Cache-Control', 'no-store');
      res.status(201).json({ data: item });
    }),
  );

  router.patch(
    '/me/search-filters/:id',
    handle(async (req, res) => {
      const actor = await requireActor(req);
      const { id } = searchUserIdParamSchema.parse(req.params);
      const patch = updateSavedFilterSchema.parse(req.body ?? {});
      const item = await getStore().updateFilter(actor.id, id, patch);
      res.set('Cache-Control', 'no-store');
      res.json({ data: item });
    }),
  );

  router.delete(
    '/me/search-filters/:id',
    handle(async (req, res) => {
      const actor = await requireActor(req);
      const { id } = searchUserIdParamSchema.parse(req.params);
      await getStore().deleteFilter(actor.id, id);
      res.set('Cache-Control', 'no-store');
      res.json({ data: { id, deleted: true } });
    }),
  );

  // --- PBI-08: Riwayat Pencarian Terakhir ---

  router.get(
    '/me/search-history',
    handle(async (req, res) => {
      const actor = await requireActor(req);
      const { limit } = searchHistoryQuerySchema.parse(
        Object.fromEntries(Object.entries(req.query).filter(([, value]) => value !== '')),
      );
      const items = await getStore().listHistory(actor.id, limit);
      res.set('Cache-Control', 'private, no-store');
      res.json({ data: { items } });
    }),
  );

  router.post(
    '/me/search-history',
    handle(async (req, res) => {
      const actor = await requireActor(req);
      const input = createSearchHistorySchema.parse(req.body ?? {});
      const item = await getStore().recordHistory(actor.id, input);
      res.set('Cache-Control', 'no-store');
      res.status(201).json({ data: item });
    }),
  );

  router.delete(
    '/me/search-history',
    handle(async (req, res) => {
      const actor = await requireActor(req);
      const deletedCount = await getStore().clearHistory(actor.id);
      res.set('Cache-Control', 'no-store');
      res.json({ data: { deletedCount } });
    }),
  );

  router.delete(
    '/me/search-history/:id',
    handle(async (req, res) => {
      const actor = await requireActor(req);
      const { id } = searchUserIdParamSchema.parse(req.params);
      await getStore().deleteHistoryItem(actor.id, id);
      res.set('Cache-Control', 'no-store');
      res.json({ data: { id, deleted: true } });
    }),
  );

  return router;
}

export const placeSearchUserRouter = createPlaceSearchUserRouter();
