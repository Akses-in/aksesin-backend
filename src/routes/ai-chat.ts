import express, { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { supabaseAuthResolver, type AuthResolver } from '../lib/auth.js';
import {
  AiChatError,
  AiChatForbiddenError,
  AiChatNotFoundError,
  AiChatService,
  createPrismaAiChatStore,
  createSessionSchema,
  sendMessageSchema,
  updateSessionSchema,
  type AiChatStore,
} from '../services/ai-chat.js';

export function createAiChatRouter(
  options: {
    authResolver?: AuthResolver;
    service?: AiChatService;
    store?: AiChatStore;
  } = {},
): Router {
  const router = Router();
  const authResolver = options.authResolver ?? supabaseAuthResolver;
  const store = options.store ?? createPrismaAiChatStore();
  const service = options.service ?? new AiChatService(store);

  // Helper middleware/check to ensure user is logged in
  async function requireAuth(req: Request, res: Response): Promise<string | null> {
    const actor = await authResolver(req);
    if (!actor) {
      res.status(401).json({
        error: 'Unauthorized',
        message: 'Silakan masuk terlebih dahulu untuk mengakses percakapan AI.',
      });
      return null;
    }
    return actor.id;
  }

  function handleErrors(res: Response, error: unknown) {
    if (error instanceof z.ZodError) {
      const firstIssue = error.issues[0];
      return res.status(400).json({
        error: 'Bad Request',
        message: firstIssue?.message || 'Data masukan tidak valid.',
        details: error.issues,
      });
    }

    if (error instanceof AiChatNotFoundError) {
      return res.status(404).json({
        error: 'Not Found',
        message: error.message,
      });
    }

    if (error instanceof AiChatForbiddenError) {
      return res.status(403).json({
        error: 'Forbidden',
        message: error.message,
      });
    }

    if (error instanceof AiChatError) {
      return res.status(error.status).json({
        error: error.name,
        message: error.message,
      });
    }

    console.error('Unhandled AI Chat error:', error);
    return res.status(500).json({
      error: 'Internal Server Error',
      message: 'Terjadi kesalahan sistem saat memproses percakapan AI.',
    });
  }

  // 1. GET /api/ai-chat/sessions - Mengambil daftar riwayat percakapan milik pengguna
  router.get('/sessions', async (req: Request, res: Response) => {
    try {
      const userId = await requireAuth(req, res);
      if (!userId) return;

      const sessions = await service.listUserSessions(userId);
      res.json({ data: sessions });
    } catch (error) {
      handleErrors(res, error);
    }
  });

  // Pencarian riwayat percakapan berdasarkan kata kunci atau judul (PBI Search)
  router.get('/search', async (req: Request, res: Response) => {
    try {
      const userId = await requireAuth(req, res);
      if (!userId) return;

      const query = typeof req.query.q === 'string' ? req.query.q : '';
      const results = await service.searchSessions(userId, query);
      res.json({ data: results, query });
    } catch (error) {
      handleErrors(res, error);
    }
  });

  // 2. POST /api/ai-chat/sessions - Membuat sesi percakapan baru
  router.post('/sessions', async (req: Request, res: Response) => {
    try {
      const userId = await requireAuth(req, res);
      if (!userId) return;

      const body = createSessionSchema.parse(req.body ?? {});
      const session = await service.createNewSession(userId, body.title);
      res.status(201).json({ data: session });
    } catch (error) {
      handleErrors(res, error);
    }
  });

  // 3. GET /api/ai-chat/sessions/:id - Membaca kembali riwayat percakapan lama beserta pesan-pesannya
  router.get('/sessions/:id', async (req: Request, res: Response) => {
    try {
      const userId = await requireAuth(req, res);
      if (!userId) return;

      const sessionId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      if (!sessionId) {
        res.status(400).json({ error: 'Bad Request', message: 'ID percakapan diperlukan.' });
        return;
      }
      const session = await service.getSession(userId, sessionId);
      res.json({ data: session });
    } catch (error) {
      handleErrors(res, error);
    }
  });

  // 4. PATCH /api/ai-chat/sessions/:id - Mengubah judul riwayat percakapan
  router.patch('/sessions/:id', async (req: Request, res: Response) => {
    try {
      const userId = await requireAuth(req, res);
      if (!userId) return;

      const sessionId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      if (!sessionId) {
        res.status(400).json({ error: 'Bad Request', message: 'ID percakapan diperlukan.' });
        return;
      }
      const body = updateSessionSchema.parse(req.body ?? {});
      const updated = await service.renameSession(userId, sessionId, body.title);
      res.json({ data: updated, message: 'Judul percakapan berhasil diperbarui.' });
    } catch (error) {
      handleErrors(res, error);
    }
  });

  // 5. DELETE /api/ai-chat/sessions/:id - Menghapus riwayat percakapan secara permanen
  router.delete('/sessions/:id', async (req: Request, res: Response) => {
    try {
      const userId = await requireAuth(req, res);
      if (!userId) return;

      const sessionId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      if (!sessionId) {
        res.status(400).json({ error: 'Bad Request', message: 'ID percakapan diperlukan.' });
        return;
      }
      await service.deleteSession(userId, sessionId);
      res.json({ success: true, message: 'Percakapan berhasil dihapus secara permanen.' });
    } catch (error) {
      handleErrors(res, error);
    }
  });

  // 6. POST /api/ai-chat/sessions/:id/messages - Mengirim pertanyaan dan menerima jawaban AI
  router.post('/sessions/:id/messages', async (req: Request, res: Response) => {
    try {
      const userId = await requireAuth(req, res);
      if (!userId) return;

      const sessionId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      if (!sessionId) {
        res.status(400).json({ error: 'Bad Request', message: 'ID percakapan diperlukan.' });
        return;
      }
      const body = sendMessageSchema.parse(req.body ?? {});
      const result = await service.sendMessage(userId, sessionId, body.message);
      res.status(201).json({
        data: result,
        message: 'Respons AI berhasil diperoleh.',
      });
    } catch (error) {
      handleErrors(res, error);
    }
  });

  // 7. PATCH /api/ai-chat/sessions/:id/messages/:messageId - Mengedit dan mengirim ulang pertanyaan terbaru
  router.patch('/sessions/:id/messages/:messageId', async (req: Request, res: Response) => {
    try {
      const userId = await requireAuth(req, res);
      if (!userId) return;

      const sessionId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const messageId = Array.isArray(req.params.messageId)
        ? req.params.messageId[0]
        : req.params.messageId;

      if (!sessionId || !messageId) {
        res.status(400).json({ error: 'Bad Request', message: 'ID percakapan dan ID pesan diperlukan.' });
        return;
      }

      const body = sendMessageSchema.parse(req.body ?? {});
      const result = await service.editAndResendMessage(userId, sessionId, messageId, body.message);
      res.json({
        data: result,
        message: 'Pertanyaan berhasil diperbarui dan dikirim ulang.',
      });
    } catch (error) {
      handleErrors(res, error);
    }
  });

  return router;
}

export const aiChatRouter = createAiChatRouter();

