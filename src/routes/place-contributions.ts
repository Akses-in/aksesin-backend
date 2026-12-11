import express, { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { supabaseAuthResolver } from '../lib/auth.js';
import { getPrisma } from '../lib/prisma.js';
import { createPlaceSchema } from '../services/place-import.js';

const submissionSchema = z.strictObject({
  place: createPlaceSchema.refine(
    ({ latitude, longitude }) => latitude != null && longitude != null,
    { message: 'Titik lokasi wajib diisi.' },
  ),
  notes: z.string().trim().min(1, 'Catatan aksesibilitas wajib diisi.').max(1000),
  photos: z.array(z.string().max(1_398_130).refine((photo) => {
    const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(photo);
    if (!match || match[2]!.length % 4 !== 0) return false;
    const bytes = Buffer.from(match[2]!, 'base64');
    if (bytes.length > 1024 * 1024) return false;
    if (match[1] === 'jpeg') return bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
    if (match[1] === 'png') return bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
    return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  }, 'Gunakan foto JPG, PNG, atau WebP maksimal 1 MB per foto.')).min(1).max(3),
});

const decisionSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('approved'), accessibilityStatus: z.enum(['unknown', 'accessible', 'partial']) }),
  z.strictObject({ status: z.literal('rejected'), reason: z.string().trim().min(1, 'Alasan penolakan wajib diisi.').max(500) }),
]);
const idSchema = z.strictObject({ id: z.string().uuid() });

type Contribution = {
  id: string;
  name: string;
  category: string;
  address: string;
  latitude: number;
  longitude: number;
  status: 'pending' | 'approved' | 'rejected';
};

export const placeContributionsRouter = Router();

const requireActor = (adminOnly: boolean): RequestHandler => async (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  const actor = await supabaseAuthResolver(req);
  if (!actor || (adminOnly && actor.role !== 'admin')) {
    res.status(actor ? 403 : 401).json({ error: { message: 'Akses kontribusi tidak diizinkan.' } });
    return;
  }
  res.locals.actorId = actor.id;
  next();
};

const requireAdmin = requireActor(true);

placeContributionsRouter.post('/me/place-contributions', requireActor(false), express.json({ limit: '5mb' }), async (req, res) => {
  const { place, notes, photos } = submissionSchema.parse(req.body);
  const [created] = await getPrisma().$queryRaw<{ id: string }[]>`
    INSERT INTO public.place_contributions (user_id, name, category, address, latitude, longitude, notes, photos)
    VALUES (${String(res.locals.actorId)}::uuid, ${place.name}, ${place.category}, ${place.address},
      ${place.latitude}, ${place.longitude}, ${notes}, ${JSON.stringify(photos)}::jsonb)
    RETURNING id`;
  res.status(201).json({ data: created });
});

placeContributionsRouter.get('/admin/place-contributions', requireAdmin, async (req, res) => {
  const status = z.enum(['pending', 'approved', 'rejected']).parse(req.query.status ?? 'pending');
  const page = z.coerce.number().int().min(1).max(100000).parse(req.query.page ?? 1);
  const rows = await getPrisma().$queryRaw<Contribution[]>`
    SELECT id, name, category, address, status, submitted_at
    FROM public.place_contributions WHERE status = ${status}
    ORDER BY submitted_at DESC, id LIMIT 21 OFFSET ${(page - 1) * 20}`;
  res.json({ data: { items: rows.slice(0, 20), hasMore: rows.length > 20 } });
});

placeContributionsRouter.get('/admin/place-contributions/:id', requireAdmin, async (req, res) => {
  const { id } = idSchema.parse(req.params);
  const [item] = await getPrisma().$queryRaw<Contribution[]>`
    SELECT id, user_id, name, category, address, latitude, longitude, notes, photos, status,
      submitted_at, reviewed_at, rejection_reason, place_id
    FROM public.place_contributions WHERE id = ${id}::uuid`;
  if (!item) {
    res.status(404).json({ error: { message: 'Kontribusi tidak ditemukan.' } });
    return;
  }
  res.json({ data: item });
});

placeContributionsRouter.patch('/admin/place-contributions/:id', requireAdmin, async (req, res) => {
  const { id } = idSchema.parse(req.params);
  const decision = decisionSchema.parse(req.body);
  const result = await getPrisma().$transaction(async (tx) => {
    // Kunci pengajuan sampai keputusan dan penerbitan lokasi selesai.
    const [item] = await tx.$queryRaw<Contribution[]>`
      SELECT id, name, category, address, latitude, longitude, status
      FROM public.place_contributions WHERE id = ${id}::uuid FOR UPDATE`;
    if (!item) return 'missing';
    if (item.status !== 'pending') return 'reviewed';

    let placeId: string | null = null;
    if (decision.status === 'approved') {
      const [place] = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO public.places (name, category, address, latitude, longitude, accessibility_status,
          data_source, edited_by_admin, edited_at)
        VALUES (${item.name}, ${item.category}, ${item.address}, ${item.latitude}, ${item.longitude},
          ${decision.accessibilityStatus}, 'manual', true, now())
        RETURNING id`;
      placeId = place!.id;
    }

    await tx.$executeRaw`
      UPDATE public.place_contributions SET status = ${decision.status}, place_id = ${placeId}::uuid,
        reviewed_at = now(), reviewed_by = ${String(res.locals.actorId)}::uuid,
        rejection_reason = ${decision.status === 'rejected' ? decision.reason : null}
      WHERE id = ${id}::uuid`;
    return 'success';
  });
  if (result !== 'success') {
    res.status(result === 'missing' ? 404 : 409).json({
      error: { message: result === 'missing' ? 'Kontribusi tidak ditemukan.' : 'Kontribusi sudah ditinjau.' },
    });
    return;
  }
  res.json({ data: { status: decision.status } });
});
