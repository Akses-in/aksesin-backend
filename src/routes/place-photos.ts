import { Router, type NextFunction, type Request, type Response } from 'express';
import { env } from '../config/env.js';
import {
  PlacePhotoError,
  createPlacePhotoService,
  createPrismaPlacePhotoStore,
  photoFileParamsSchema,
  photoListParamsSchema,
  photoListQuerySchema,
  toPlacePhotoError,
  type PlacePhotoService,
  type PlacePhotoStore,
} from '../services/place-photo.js';

type Handler = (req: Request, res: Response) => Promise<void>;

// PBI-12: galeri foto fasilitas, hanya baca. Foto berasal dari review pengguna.
export function createPlacePhotosRouter(options?: { store?: PlacePhotoStore }): Router {
  const router = Router();
  let service: PlacePhotoService | undefined;

  const getService = (): PlacePhotoService => {
    if (service) return service;
    if (options?.store) {
      service = createPlacePhotoService(options.store);
      return service;
    }
    if (!env.DATABASE_URL) {
      throw new PlacePhotoError(503, 'DATABASE_UNAVAILABLE', 'Database belum tersedia.');
    }
    service = createPlacePhotoService(createPrismaPlacePhotoStore());
    return service;
  };

  const handle = (handler: Handler) => async (req: Request, res: Response, next: NextFunction) => {
    try {
      await handler(req, res);
    } catch (error) {
      const domainError = toPlacePhotoError(error);
      if (!domainError) {
        next(error);
        return;
      }
      res.status(domainError.status).json({ error: { code: domainError.code, message: domainError.message } });
    }
  };

  // GET /api/places/:id/photos?limit=12&cursor=
  router.get('/places/:id/photos', handle(async (req, res) => {
    const { id } = photoListParamsSchema.parse(req.params);
    const query = photoListQuerySchema.parse(
      Object.fromEntries(Object.entries(req.query).filter(([, value]) => value !== '')),
    );
    const result = await getService().list(id, query);
    res.set('Cache-Control', 'public, max-age=60');
    res.json({ data: result });
  }));

  // GET /api/places/:id/photos/:reviewId/:index: file gambar dengan Content-Type sesuai isinya.
  router.get('/places/:id/photos/:reviewId/:index', handle(async (req, res) => {
    const { id, reviewId, index } = photoFileParamsSchema.parse(req.params);
    const { contentType, bytes } = await getService().getFile(id, reviewId, index);
    res.set({
      'Content-Type': contentType,
      'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
    res.send(bytes);
  }));

  return router;
}

export const placePhotosRouter = createPlacePhotosRouter();
