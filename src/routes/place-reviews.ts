import express, { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import {
  ReviewDomainError,
  createPlaceReviewSchema,
  createPrismaPlaceReviewStore,
  reviewSortSchema,
  updatePlaceReviewSchema,
  type PlaceReviewStore,
} from '../services/place-review.js';
import type { AuthenticatedActor, AuthResolver } from './user-activities.js';

export function createPlaceReviewsRouter(options?: {
  store?: PlaceReviewStore;
  authResolver?: AuthResolver;
}): Router {
  const router = Router({ mergeParams: true });
  let defaultStore: PlaceReviewStore | undefined;

  const getStore = (): PlaceReviewStore => {
    if (options?.store) return options.store;
    if (!env.DATABASE_URL) {
      throw new ReviewDomainError(503, 'DATABASE_UNAVAILABLE', 'Database belum tersedia.');
    }
    defaultStore ??= createPrismaPlaceReviewStore();
    return defaultStore;
  };

  router.use(express.json({ limit: '10mb' }));

  function sendDomainError(res: Response, error: unknown): boolean {
    if (error instanceof ReviewDomainError) {
      res.status(error.status).json({
        error: { code: error.code, message: error.message },
      });
      return true;
    }
    return false;
  }

  // GET /api/places/:placeId/reviews
  router.get('/places/:placeId/reviews', async (req, res, next) => {
    try {
      const { placeId } = z.strictObject({ placeId: z.string().uuid('ID tempat tidak valid.') }).parse(req.params);
      const sort = reviewSortSchema.parse(req.query.sort ?? 'newest');
      const result = await getStore().listByPlace(placeId, sort);
      res.json({ data: result });
    } catch (error) {
      if (!sendDomainError(res, error)) next(error);
    }
  });

  // POST /api/places/:placeId/reviews
  router.post('/places/:placeId/reviews', async (req, res, next) => {
    try {
      if (!options?.authResolver) {
        throw new ReviewDomainError(401, 'UNAUTHORIZED', 'Sesi tidak valid.');
      }
      const actor = await options.authResolver(req);
      if (!actor) {
        throw new ReviewDomainError(401, 'UNAUTHORIZED', 'Sesi tidak valid. Silakan masuk terlebih dahulu.');
      }

      const { placeId } = z.strictObject({ placeId: z.string().uuid('ID tempat tidak valid.') }).parse(req.params);
      const input = createPlaceReviewSchema.parse(req.body);
      const review = await getStore().createOrUpdateReview(
        actor.id,
        input.userName || 'Pengguna Aksesin',
        placeId,
        input,
      );
      res.status(201).json({ data: review });
    } catch (error) {
      if (!sendDomainError(res, error)) next(error);
    }
  });

  // PUT /api/places/:placeId/reviews/:reviewId
  router.put('/places/:placeId/reviews/:reviewId', async (req, res, next) => {
    try {
      if (!options?.authResolver) {
        throw new ReviewDomainError(401, 'UNAUTHORIZED', 'Sesi tidak valid.');
      }
      const actor = await options.authResolver(req);
      if (!actor) {
        throw new ReviewDomainError(401, 'UNAUTHORIZED', 'Sesi tidak valid. Silakan masuk terlebih dahulu.');
      }

      const { reviewId } = z
        .strictObject({
          placeId: z.string().uuid('ID tempat tidak valid.'),
          reviewId: z.string().uuid('ID review tidak valid.'),
        })
        .parse(req.params);

      const input = updatePlaceReviewSchema.parse(req.body);
      const updated = await getStore().updateReview(actor.id, reviewId, input);
      res.json({ data: updated });
    } catch (error) {
      if (!sendDomainError(res, error)) next(error);
    }
  });

  // DELETE /api/places/:placeId/reviews/:reviewId
  router.delete('/places/:placeId/reviews/:reviewId', async (req, res, next) => {
    try {
      if (!options?.authResolver) {
        throw new ReviewDomainError(401, 'UNAUTHORIZED', 'Sesi tidak valid.');
      }
      const actor = await options.authResolver(req);
      if (!actor) {
        throw new ReviewDomainError(401, 'UNAUTHORIZED', 'Sesi tidak valid. Silakan masuk terlebih dahulu.');
      }

      const { reviewId } = z
        .strictObject({
          placeId: z.string().uuid('ID tempat tidak valid.'),
          reviewId: z.string().uuid('ID review tidak valid.'),
        })
        .parse(req.params);

      const deleted = await getStore().deleteReview(actor.id, reviewId);
      if (!deleted) {
        throw new ReviewDomainError(404, 'REVIEW_NOT_FOUND', 'Review tidak ditemukan.');
      }
      res.json({ data: { success: true } });
    } catch (error) {
      if (!sendDomainError(res, error)) next(error);
    }
  });

  return router;
}

export const placeReviewsRouter = createPlaceReviewsRouter();
