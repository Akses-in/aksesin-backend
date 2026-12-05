import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import request from 'supertest';
import { errorHandler } from '../src/middleware/error-handler.js';
import { createAiChatRouter } from '../src/routes/ai-chat.js';
import {
  AiChatService,
  AiServiceUnavailableError,
  createInMemoryAiChatStore,
} from '../src/services/ai-chat.js';

const USER_A_ID = '00000000-0000-4000-a000-000000000001';
const USER_B_ID = '00000000-0000-4000-b000-000000000002';

function setupApp(options?: {
  mockUserId?: string | null;
  mockAiResponse?: string;
  mockAiError?: boolean;
}) {
  const store = createInMemoryAiChatStore();
  const currentUserId = options?.mockUserId !== undefined ? options.mockUserId : USER_A_ID;

  const aiCaller = async () => {
    if (options?.mockAiError) {
      throw new AiServiceUnavailableError('Layanan AI sedang tidak dapat dijangkau. Silakan coba sesaat lagi.');
    }
    return options?.mockAiResponse || 'Halo! Ini adalah jawaban dari Asisten Aksesin.';
  };

  const service = new AiChatService(store, aiCaller);

  const authResolver = async () => {
    if (!currentUserId) return null;
    return { id: currentUserId, role: 'user' as const };
  };

  const app = express();
  app.use(express.json());
  app.use('/api/ai-chat', createAiChatRouter({ authResolver, service, store }));
  app.use(errorHandler);

  return { app, store, service };
}

test('Sub-task 1 & 2: Pengguna membuat percakapan baru dan sistem menambahkan ke riwayat', async () => {
  const { app } = setupApp();

  // Buat sesi
  const resSession = await request(app)
    .post('/api/ai-chat/sessions')
    .send({ title: 'Tanya Akses Halte' })
    .expect(201);

  assert.equal(resSession.body.data.title, 'Tanya Akses Halte');
  const sessionId = resSession.body.data.id;

  // Kirim pertanyaan
  const resMsg = await request(app)
    .post(`/api/ai-chat/sessions/${sessionId}/messages`)
    .send({ message: 'Apakah Halte Tosari ramah kursi roda?' })
    .expect(201);

  assert.equal(resMsg.body.data.userMessage.content, 'Apakah Halte Tosari ramah kursi roda?');
  assert.equal(resMsg.body.data.assistantMessage.role, 'assistant');
  assert.ok(resMsg.body.data.assistantMessage.content.length > 0);
});

test('Sub-task 3: Pengguna membuka dan membaca kembali isi jawaban AI di riwayat percakapan lama', async () => {
  const { app } = setupApp({ mockAiResponse: 'Halte Tosari dilengkapi dengan ramp landai dan lift.' });

  // Buat sesi dan kirim pertanyaan
  const resSession = await request(app).post('/api/ai-chat/sessions').send().expect(201);
  const sessionId = resSession.body.data.id;

  await request(app)
    .post(`/api/ai-chat/sessions/${sessionId}/messages`)
    .send({ message: 'Bagaimana fasilitas Halte Tosari?' })
    .expect(201);

  // Baca kembali percakapan
  const resDetail = await request(app).get(`/api/ai-chat/sessions/${sessionId}`).expect(200);

  assert.equal(resDetail.body.data.messages.length, 2);
  assert.equal(resDetail.body.data.messages[0].content, 'Bagaimana fasilitas Halte Tosari?');
  assert.equal(resDetail.body.data.messages[1].content, 'Halte Tosari dilengkapi dengan ramp landai dan lift.');
});

test('Sub-task 4: Pengguna mengubah judul riwayat percakapan dengan nama baru', async () => {
  const { app } = setupApp();

  const resSession = await request(app).post('/api/ai-chat/sessions').send().expect(201);
  const sessionId = resSession.body.data.id;

  const resRename = await request(app)
    .patch(`/api/ai-chat/sessions/${sessionId}`)
    .send({ title: 'Rencana Perjalanan Jakarta Pusat' })
    .expect(200);

  assert.equal(resRename.body.data.title, 'Rencana Perjalanan Jakarta Pusat');
});

test('Sub-task 4: Pengguna menghapus riwayat percakapan tertentu secara permanen', async () => {
  const { app } = setupApp();

  const resSession = await request(app).post('/api/ai-chat/sessions').send().expect(201);
  const sessionId = resSession.body.data.id;

  // Hapus sesi
  await request(app).delete(`/api/ai-chat/sessions/${sessionId}`).expect(200);

  // Pastikan sudah tidak ditemukan (404)
  await request(app).get(`/api/ai-chat/sessions/${sessionId}`).expect(404);
});

test('Sub-task 5: Hak akses diuji - Pengguna tidak dapat membaca atau menghapus percakapan milik pengguna lain', async () => {
  const store = createInMemoryAiChatStore();
  const service = new AiChatService(store, async () => 'ok');

  // App untuk User A
  const appUserA = express();
  appUserA.use(express.json());
  appUserA.use(
    '/api/ai-chat',
    createAiChatRouter({
      authResolver: async () => ({ id: USER_A_ID, role: 'user' }),
      service,
      store,
    }),
  );

  // App untuk User B
  const appUserB = express();
  appUserB.use(express.json());
  appUserB.use(
    '/api/ai-chat',
    createAiChatRouter({
      authResolver: async () => ({ id: USER_B_ID, role: 'user' }),
      service,
      store,
    }),
  );

  // User A buat percakapan
  const resSession = await request(appUserA)
    .post('/api/ai-chat/sessions')
    .send({ title: 'Percakapan Pribadi User A' })
    .expect(201);
  const sessionId = resSession.body.data.id;

  // User B mencoba membuka percakapan User A -> Ditolak (403 Forbidden)
  await request(appUserB).get(`/api/ai-chat/sessions/${sessionId}`).expect(403);

  // User B mencoba mengubah judul percakapan User A -> Ditolak (403 Forbidden)
  await request(appUserB)
    .patch(`/api/ai-chat/sessions/${sessionId}`)
    .send({ title: 'Judul Bajakan' })
    .expect(403);

  // User B mencoba menghapus percakapan User A -> Ditolak (403 Forbidden)
  await request(appUserB).delete(`/api/ai-chat/sessions/${sessionId}`).expect(403);
});

test('Sub-task 5: Input tidak valid ditolak dengan pesan kesalahan yang jelas', async () => {
  const { app } = setupApp();

  const resSession = await request(app).post('/api/ai-chat/sessions').send().expect(201);
  const sessionId = resSession.body.data.id;

  // Pertanyaan kosong ditolak
  const resEmpty = await request(app)
    .post(`/api/ai-chat/sessions/${sessionId}/messages`)
    .send({ message: '   ' })
    .expect(400);

  assert.match(resEmpty.body.message, /tidak boleh kosong/i);

  // Ganti judul kosong ditolak
  const resEmptyTitle = await request(app)
    .patch(`/api/ai-chat/sessions/${sessionId}`)
    .send({ title: '' })
    .expect(400);

  assert.match(resEmptyTitle.body.message, /tidak boleh kosong/i);
});

test('Sub-task 5: Penanganan kegagalan respons AI ditangani dengan pesan informatif (503)', async () => {
  const { app } = setupApp({ mockAiError: true });

  const resSession = await request(app).post('/api/ai-chat/sessions').send().expect(201);
  const sessionId = resSession.body.data.id;

  const resFail = await request(app)
    .post(`/api/ai-chat/sessions/${sessionId}/messages`)
    .send({ message: 'Halo AI' })
    .expect(503);

  assert.match(resFail.body.message, /tidak dapat dijangkau/i);
});

// ============================================================================
// PBI BARU: Pencarian Riwayat Obrolan Berdasarkan Kata Kunci atau Judul
// ============================================================================

test('PBI Search: Pengguna mencari riwayat percakapan berdasarkan kata kunci judul', async () => {
  const { app } = setupApp();

  await request(app).post('/api/ai-chat/sessions').send({ title: 'Rute Stasiun Gambir' });
  await request(app).post('/api/ai-chat/sessions').send({ title: 'Akses Halte Tosari' });
  await request(app).post('/api/ai-chat/sessions').send({ title: 'Panduan Kursi Roda' });

  // Cari berdasarkan judul 'Gambir'
  const resGambir = await request(app).get('/api/ai-chat/search?q=Gambir').expect(200);
  assert.equal(resGambir.body.data.length, 1);
  assert.equal(resGambir.body.data[0].title, 'Rute Stasiun Gambir');

  // Cari berdasarkan judul 'Halte'
  const resHalte = await request(app).get('/api/ai-chat/search?q=Halte').expect(200);
  assert.equal(resHalte.body.data.length, 1);
  assert.equal(resHalte.body.data[0].title, 'Akses Halte Tosari');
});

test('PBI Search: Pengguna mencari percakapan berdasarkan kata kunci isi obrolan lama', async () => {
  const { app } = setupApp({
    mockAiResponse: 'Stasiun MRT Bundaran HI menyediakan lift khusus pengguna kursi roda di pintu B.',
  });

  const session = await request(app).post('/api/ai-chat/sessions').send({ title: 'Tanya MRT' });
  const sessionId = session.body.data.id;

  await request(app)
    .post(`/api/ai-chat/sessions/${sessionId}/messages`)
    .send({ message: 'Dimana posisi lift di Bundaran HI?' });

  // Cari berdasarkan kata kunci 'kursi roda' yang ada di dalam jawaban AI
  const res = await request(app).get('/api/ai-chat/search?q=kursi roda').expect(200);
  assert.equal(res.body.data.length, 1);
  assert.equal(res.body.data[0].id, sessionId);
  assert.ok(res.body.data[0].matchedSnippet, 'Harus menyertakan cuplikan teks yang cocok');
  assert.match(res.body.data[0].matchedSnippet, /kursi roda/i);
});

test('PBI Search: Pencarian kosong mengembalikan seluruh riwayat, dan pencarian tanpa hasil mengembalikan array kosong', async () => {
  const { app } = setupApp();

  await request(app).post('/api/ai-chat/sessions').send({ title: 'Percakapan 1' });
  await request(app).post('/api/ai-chat/sessions').send({ title: 'Percakapan 2' });

  // Pencarian kosong (q='')
  const resEmptyQuery = await request(app).get('/api/ai-chat/search?q=').expect(200);
  assert.equal(resEmptyQuery.body.data.length, 2);

  // Pencarian tidak ada hasil
  const resNoMatch = await request(app).get('/api/ai-chat/search?q=kataKunciTidakAda12345').expect(200);
  assert.equal(resNoMatch.body.data.length, 0);
});

test('PBI Search: Pembatasan hak akses - Hasil pencarian hanya menampilkan percakapan milik pengguna sendiri', async () => {
  const store = createInMemoryAiChatStore();
  const service = new AiChatService(store, async () => 'Jawaban');

  const appUserA = express();
  appUserA.use(express.json());
  appUserA.use(
    '/api/ai-chat',
    createAiChatRouter({
      authResolver: async () => ({ id: USER_A_ID, role: 'user' }),
      service,
      store,
    }),
  );

  const appUserB = express();
  appUserB.use(express.json());
  appUserB.use(
    '/api/ai-chat',
    createAiChatRouter({
      authResolver: async () => ({ id: USER_B_ID, role: 'user' }),
      service,
      store,
    }),
  );

  // User A buat obrolan dengan kata kunci rahasia
  await request(appUserA).post('/api/ai-chat/sessions').send({ title: 'Catatan Rahasia User A' });

  // User B mencari kata kunci 'Rahasia' -> tidak boleh muncul di hasil User B!
  const resUserB = await request(appUserB).get('/api/ai-chat/search?q=Rahasia').expect(200);
  assert.equal(resUserB.body.data.length, 0);

  // User A mencari kata kunci 'Rahasia' -> muncul di hasil User A
  const resUserA = await request(appUserA).get('/api/ai-chat/search?q=Rahasia').expect(200);
  assert.equal(resUserA.body.data.length, 1);
  assert.equal(resUserA.body.data[0].title, 'Catatan Rahasia User A');
});


