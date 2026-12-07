import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { env } from '../config/env.js';
import { supabaseAuthResolver, type AuthenticatedActor, type AuthResolver } from '../lib/auth.js';
import {
  PlaceNoteError,
  createNoteSchema,
  createPlaceNoteService,
  createPrismaPlaceNoteStore,
  myNotesQuerySchema,
  placeNoteParamsSchema,
  placeNotesParamsSchema,
  toPlaceNoteError,
  updateNoteSchema,
  type PlaceNoteService,
  type PlaceNoteStore,
} from '../services/place-note.js';

type Handler = (req: Request, res: Response) => Promise<void>;

// PBI-11: catatan pengalaman per fasilitas di /api/places/:id/notes,
// ditambah /api/me/place-notes untuk riwayat aktivitas pemilik catatan.
export function createPlaceNotesRouter(options?: {
  store?: PlaceNoteStore;
  authResolver?: AuthResolver;
}): Router {
  const router = Router();
  const resolveAuth = options?.authResolver ?? supabaseAuthResolver;
  let service: PlaceNoteService | undefined;

  const getService = (): PlaceNoteService => {
    if (service) return service;
    if (options?.store) {
      service = createPlaceNoteService(options.store);
      return service;
    }
    if (!env.DATABASE_URL) {
      throw new PlaceNoteError(503, 'DATABASE_UNAVAILABLE', 'Database belum tersedia.');
    }
    service = createPlaceNoteService(createPrismaPlaceNoteStore());
    return service;
  };

  router.use('/places', express.json({ limit: '100kb' }));

  const handle = (handler: Handler) => async (req: Request, res: Response, next: NextFunction) => {
    try {
      await handler(req, res);
    } catch (error) {
      const domainError = toPlaceNoteError(error);
      if (!domainError) {
        next(error);
        return;
      }
      res.status(domainError.status).json({ error: { code: domainError.code, message: domainError.message } });
    }
  };

  async function requireActor(req: Request): Promise<AuthenticatedActor> {
    const actor = await resolveAuth(req);
    if (!actor) {
      throw new PlaceNoteError(401, 'UNAUTHORIZED', 'Sesi tidak valid. Silakan masuk terlebih dahulu.');
    }
    return actor;
  }

  // GET /api/places/:id/notes: publik. Login opsional, hanya untuk menandai catatan milik sendiri.
  router.get('/places/:id/notes', handle(async (req, res) => {
    const { id } = placeNotesParamsSchema.parse(req.params);
    // Token tidak valid diperlakukan sebagai pengunjung supaya catatan tetap bisa dibaca.
    const viewer = req.get('Authorization') ? await resolveAuth(req).catch(() => null) : null;
    const items = await getService().list(id, viewer?.id ?? null);
    res.set('Cache-Control', 'private, no-store');
    res.json({ data: { items } });
  }));

  // POST /api/places/:id/notes
  router.post('/places/:id/notes', handle(async (req, res) => {
    const actor = await requireActor(req);
    const { id } = placeNotesParamsSchema.parse(req.params);
    const input = createNoteSchema.parse(req.body ?? {});
    const note = await getService().add(actor.id, id, input);
    res.set('Cache-Control', 'no-store');
    res.status(201).json({ data: note });
  }));

  // PATCH /api/places/:id/notes/:noteId: hanya pemilik catatan.
  router.patch('/places/:id/notes/:noteId', handle(async (req, res) => {
    const actor = await requireActor(req);
    const { id, noteId } = placeNoteParamsSchema.parse(req.params);
    const patch = updateNoteSchema.parse(req.body ?? {});
    const note = await getService().edit(actor.id, id, noteId, patch);
    res.set('Cache-Control', 'no-store');
    res.json({ data: note });
  }));

  // DELETE /api/places/:id/notes/:noteId: hanya pemilik catatan.
  router.delete('/places/:id/notes/:noteId', handle(async (req, res) => {
    const actor = await requireActor(req);
    const { id, noteId } = placeNoteParamsSchema.parse(req.params);
    await getService().remove(actor.id, id, noteId);
    res.set('Cache-Control', 'no-store');
    res.json({ data: { id: noteId, deleted: true } });
  }));

  // GET /api/me/place-notes: catatan milik pengguna sendiri untuk halaman riwayat aktivitas.
  router.get('/me/place-notes', handle(async (req, res) => {
    const actor = await requireActor(req);
    const { limit } = myNotesQuerySchema.parse(req.query);
    const items = await getService().listMine(actor.id, limit);
    res.set('Cache-Control', 'private, no-store');
    res.json({ data: { items } });
  }));

  return router;
}

export const placeNotesRouter = createPlaceNotesRouter();
