import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { getPrisma } from '../lib/prisma.js';
import { adminCardApplicationsRouter } from './admin-card-applications.js';
import { adminPlacesRouter } from './admin-places.js';
import { aiChatRouter } from './ai-chat.js';
import { cardApplicationsRouter } from './card-applications.js';
import { locationReportsRouter } from './location-reports.js';
import { placeContributionsRouter } from './place-contributions.js';
import { placeNotesRouter } from './place-notes.js';
import { placePhotosRouter } from './place-photos.js';
import { placeReviewsRouter } from './place-reviews.js';
import { placeSearchUserRouter } from './place-search-user.js';
import { placesRouter } from './places.js';
import { userActivitiesRouter } from './user-activities.js';
import { whatsappRouter } from './whatsapp.js';

export const router = Router();

router.use('/api/auth/whatsapp', whatsappRouter);
router.use('/api/ai-chat', aiChatRouter);
router.use('/api', cardApplicationsRouter);
router.use('/api', adminCardApplicationsRouter);
router.use('/api', placeContributionsRouter);
router.use('/api', locationReportsRouter);
router.use('/api', userActivitiesRouter);
router.use('/api', adminPlacesRouter);
router.use('/api', placeReviewsRouter);
router.use('/api', placeSearchUserRouter);
router.use('/api', placesRouter);
// Dipasang setelah placesRouter supaya /places/search ditangani lebih dulu.
router.use('/api', placeNotesRouter);
router.use('/api', placePhotosRouter);

router.get('/', (_req, res) => {
  res.json({ name: 'aksesin-backend', status: 'ok' });
});

router.get('/health', (_req, res) => {
  res.json({ status: 'ok', uptime: process.uptime() });
});

router.get('/health/db', async (_req, res) => {
  if (!env.DATABASE_URL) {
    res.status(503).json({ status: 'unavailable', database: 'not_configured' });
    return;
  }

  try {
    await getPrisma().$queryRaw`SELECT 1`;
    res.json({ status: 'ok', database: 'connected' });
  } catch {
    res.status(503).json({ status: 'unavailable', database: 'unreachable' });
  }
});

const echoSchema = z.strictObject({
  message: z.string().trim().min(1).max(500),
});

router.post('/api/echo', (req, res) => {
  const input = echoSchema.parse(req.body);
  res.json({ data: input });
});
