import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import request from 'supertest';
import { errorHandler } from '../src/middleware/error-handler.js';
import { createPlaceNotesRouter } from '../src/routes/place-notes.js';
import { MAX_NOTES_PER_USER_PER_PLACE, createInMemoryPlaceNoteStore } from '../src/services/place-note.js';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const ADMIN = '99999999-9999-4999-8999-999999999999';
const PLACE_1 = '44444444-4444-4444-8444-444444444444';
const PLACE_2 = '55555555-5555-4555-8555-555555555555';
const MISSING = '00000000-0000-4000-8000-000000000000';

const validNote = { facility: 'toilet', note: 'Toilet difabel di lantai dasar dekat musala, pintunya lebar.' };

function setup() {
  const store = createInMemoryPlaceNoteStore({
    placeIds: [PLACE_1, PLACE_2],
    userNames: { [USER_A]: 'Naufal Adya Pradana', [USER_B]: 'Demas', [ADMIN]: '' },
    places: {
      [PLACE_1]: { name: 'Museum Nasional', category: 'wisata dan budaya', address: 'Jl. Medan Merdeka Barat' },
      [PLACE_2]: { name: 'Taman Suropati', category: 'taman', address: '' },
    },
  });
  const app = express();
  app.use(express.json());
  app.use('/api', createPlaceNotesRouter({
    store,
    authResolver: async (req) => {
      const header = req.get('Authorization');
      if (header === 'Bearer a') return { id: USER_A, role: 'user' };
      if (header === 'Bearer b') return { id: USER_B, role: 'user' };
      if (header === 'Bearer admin') return { id: ADMIN, role: 'admin' };
      if (header === 'Bearer rusak') throw new Error('Supabase tidak bisa dihubungi');
      return null;
    },
  }));
  app.use(errorHandler);
  return { app, store };
}

const notesPath = (placeId = PLACE_1) => `/api/places/${placeId}/notes`;

test('PBI-11: menambah catatan pengalaman berhasil dan nama penulis dari akun, bukan dari request', async () => {
  const { app } = setup();
  const response = await request(app).post(notesPath()).set('Authorization', 'Bearer a')
    .send({ facility: 'toilet', note: '   Toilet difabel di lantai dasar dekat musala, pintunya lebar.   ' })
    .expect(201);
  const note = response.body.data;
  assert.equal(note.facility, 'toilet');
  assert.equal(note.note, 'Toilet difabel di lantai dasar dekat musala, pintunya lebar.');
  assert.equal(note.authorName, 'Naufal P.');
  assert.equal(note.isMine, true);
  assert.equal(note.placeId, PLACE_1);
  assert.equal('userId' in note, false);

  // Nama dari klien tidak diterima sama sekali.
  const spoof = await request(app).post(notesPath()).set('Authorization', 'Bearer a')
    .send({ ...validNote, authorName: 'Admin Aksesin' }).expect(400);
  assert.equal(spoof.body.error.code, 'VALIDATION_ERROR');
});

test('PBI-11: tanpa token menulis catatan ditolak 401', async () => {
  const { app } = setup();
  for (const call of [
    request(app).post(notesPath()).send(validNote),
    request(app).patch(`${notesPath()}/${MISSING}`).send({ note: 'Catatan baru yang cukup panjang.' }),
    request(app).delete(`${notesPath()}/${MISSING}`),
  ]) {
    const response = await call.expect(401);
    assert.equal(response.body.error.code, 'UNAUTHORIZED');
  }
});

test('PBI-11: input tidak valid ditolak 400 dengan pesan Bahasa Indonesia per field', async () => {
  const { app } = setup();
  const cases: [unknown, string][] = [
    [{ facility: 'lift', note: validNote.note }, 'Fasilitas tidak dikenal.'],
    [{ note: validNote.note }, 'Pilih fasilitas.'],
    [{ facility: 'toilet', note: 'Pendek' }, 'Catatan minimal 10 karakter.'],
    [{ facility: 'toilet', note: '            ' }, 'Catatan tidak boleh kosong.'],
    [{ facility: 'toilet', note: 'a'.repeat(1001) }, 'Catatan maksimal 1000 karakter.'],
    [{ facility: 'toilet' }, 'Catatan wajib diisi.'],
    // 5 emoji = 10 unit UTF-16 tetapi hanya 5 karakter, sama seperti hitungan char_length di database.
    [{ facility: 'toilet', note: '\u{1F44D}'.repeat(5) }, 'Catatan minimal 10 karakter.'],
  ];
  for (const [body, message] of cases) {
    const response = await request(app).post(notesPath()).set('Authorization', 'Bearer a').send(body as object).expect(400);
    assert.equal(response.body.error.code, 'VALIDATION_ERROR', JSON.stringify(body));
    assert.equal(response.body.error.details[0].message, message, JSON.stringify(body));
  }
  await request(app).post(notesPath()).set('Authorization', 'Bearer a')
    .send({ facility: 'toilet', note: 'a'.repeat(1000) }).expect(201);
  await request(app).post(notesPath()).set('Authorization', 'Bearer a')
    .send({ facility: 'toilet', note: '\u{1F44D}'.repeat(1000) }).expect(201);
  const badPlace = await request(app).post('/api/places/bukan-uuid/notes').set('Authorization', 'Bearer a').send(validNote).expect(400);
  assert.equal(badPlace.body.error.details[0].message, 'ID tempat tidak valid.');
});

test('PBI-11: tempat yang tidak ada dibalas 404', async () => {
  const { app } = setup();
  const post = await request(app).post(notesPath(MISSING)).set('Authorization', 'Bearer a').send(validNote).expect(404);
  assert.deepEqual(post.body.error, { code: 'PLACE_NOT_FOUND', message: 'Tempat tidak ditemukan.' });
  await request(app).get(notesPath(MISSING)).expect(404);
});

test('PBI-11: batas jumlah catatan per pengguna per tempat', async () => {
  const { app } = setup();
  for (let i = 0; i < MAX_NOTES_PER_USER_PER_PLACE; i += 1) {
    await request(app).post(notesPath()).set('Authorization', 'Bearer a')
      .send({ facility: 'other', note: `Catatan uji nomor ${i + 1} untuk batas.` }).expect(201);
  }
  const limited = await request(app).post(notesPath()).set('Authorization', 'Bearer a').send(validNote).expect(429);
  assert.equal(limited.body.error.code, 'NOTE_LIMIT_REACHED');
  assert.match(limited.body.error.message, /20 catatan untuk tempat ini/);

  // Batas berlaku per pengguna dan per tempat.
  await request(app).post(notesPath()).set('Authorization', 'Bearer b').send(validNote).expect(201);
  await request(app).post(notesPath(PLACE_2)).set('Authorization', 'Bearer a').send(validNote).expect(201);
});

test('PBI-11: mengubah dan menghapus catatan milik sendiri berhasil', async () => {
  const { app, store } = setup();
  const created = (await request(app).post(notesPath()).set('Authorization', 'Bearer a').send(validNote).expect(201)).body.data;

  const updated = await request(app).patch(`${notesPath()}/${created.id}`).set('Authorization', 'Bearer a')
    .send({ facility: 'entrance', note: 'Pintu masuk utama punya ramp landai di sisi kiri.' }).expect(200);
  assert.equal(updated.body.data.facility, 'entrance');
  assert.equal(updated.body.data.note, 'Pintu masuk utama punya ramp landai di sisi kiri.');
  assert.ok(Date.parse(updated.body.data.updatedAt) > Date.parse(created.updatedAt));

  const empty = await request(app).patch(`${notesPath()}/${created.id}`).set('Authorization', 'Bearer a').send({}).expect(400);
  assert.equal(empty.body.error.details[0].message, 'Tidak ada perubahan yang dikirim.');

  const deleted = await request(app).delete(`${notesPath()}/${created.id}`).set('Authorization', 'Bearer a').expect(200);
  assert.deepEqual(deleted.body.data, { id: created.id, deleted: true });
  assert.equal(store.all().length, 0);
  await request(app).delete(`${notesPath()}/${created.id}`).set('Authorization', 'Bearer a').expect(404);
});

test('PBI-11: catatan milik orang lain ditolak 403, termasuk untuk admin', async () => {
  const { app, store } = setup();
  const created = (await request(app).post(notesPath()).set('Authorization', 'Bearer a').send(validNote).expect(201)).body.data;

  for (const token of ['Bearer b', 'Bearer admin']) {
    const patch = await request(app).patch(`${notesPath()}/${created.id}`).set('Authorization', token)
      .send({ note: 'Mencoba mengubah catatan orang lain.' }).expect(403);
    assert.deepEqual(patch.body.error, { code: 'FORBIDDEN', message: 'Kamu hanya dapat mengubah atau menghapus catatan milikmu sendiri.' });
    await request(app).delete(`${notesPath()}/${created.id}`).set('Authorization', token).expect(403);
  }
  assert.equal(store.all()[0]?.note, validNote.note);
});

test('PBI-11: catatan yang tidak ada atau milik tempat lain dibalas 404', async () => {
  const { app } = setup();
  const created = (await request(app).post(notesPath()).set('Authorization', 'Bearer a').send(validNote).expect(201)).body.data;
  const missing = await request(app).patch(`${notesPath()}/${MISSING}`).set('Authorization', 'Bearer a')
    .send({ note: 'Catatan pengganti yang cukup panjang.' }).expect(404);
  assert.deepEqual(missing.body.error, { code: 'NOTE_NOT_FOUND', message: 'Catatan tidak ditemukan.' });
  // ID catatan benar, tetapi tempat di URL berbeda.
  await request(app).delete(`${notesPath(PLACE_2)}/${created.id}`).set('Authorization', 'Bearer a').expect(404);
  const badNote = await request(app).delete(`${notesPath()}/bukan-uuid`).set('Authorization', 'Bearer a').expect(400);
  assert.equal(badNote.body.error.details[0].message, 'ID catatan tidak valid.');
});

test('PBI-11: daftar catatan publik, terbaru dulu, dan menandai milik sendiri dengan benar', async () => {
  const { app } = setup();
  await request(app).post(notesPath()).set('Authorization', 'Bearer a').send(validNote).expect(201);
  await request(app).post(notesPath()).set('Authorization', 'Bearer b')
    .send({ facility: 'parking', note: 'Parkir difabel ada dua slot di dekat lobi.' }).expect(201);
  await request(app).post(notesPath()).set('Authorization', 'Bearer admin')
    .send({ facility: 'other', note: 'Petugas keamanan siap membantu pengunjung.' }).expect(201);

  const asA = (await request(app).get(notesPath()).set('Authorization', 'Bearer a').expect(200)).body.data.items;
  assert.deepEqual(asA.map((n: { facility: string }) => n.facility), ['other', 'parking', 'toilet']);
  assert.deepEqual(asA.map((n: { isMine: boolean }) => n.isMine), [false, false, true]);
  assert.deepEqual(asA.map((n: { authorName: string }) => n.authorName), ['Pengguna Aksesin', 'Demas', 'Naufal P.']);
  assert.equal(asA.some((n: object) => 'userId' in n), false);

  const asB = (await request(app).get(notesPath()).set('Authorization', 'Bearer b').expect(200)).body.data.items;
  assert.deepEqual(asB.map((n: { isMine: boolean }) => n.isMine), [false, true, false]);

  const guest = await request(app).get(notesPath()).expect(200);
  assert.ok(guest.body.data.items.every((n: { isMine: boolean }) => !n.isMine));
  assert.equal(guest.headers['cache-control'], 'private, no-store');

  // Token rusak atau Supabase gagal tidak menghalangi pengunjung membaca.
  const broken = await request(app).get(notesPath()).set('Authorization', 'Bearer rusak').expect(200);
  assert.equal(broken.body.data.items.length, 3);

  const empty = await request(app).get(notesPath(PLACE_2)).expect(200);
  assert.deepEqual(empty.body.data.items, []);
});

test('H6: riwayat catatan milik sendiri lengkap dengan nama tempat', async () => {
  const { app } = setup();
  await request(app).post(notesPath()).set('Authorization', 'Bearer a').send(validNote).expect(201);
  await request(app).post(notesPath(PLACE_2)).set('Authorization', 'Bearer a')
    .send({ facility: 'parking', note: 'Parkir difabel ada di sisi utara taman.' }).expect(201);
  await request(app).post(notesPath()).set('Authorization', 'Bearer b')
    .send({ facility: 'entrance', note: 'Catatan milik pengguna lain tidak ikut tampil.' }).expect(201);

  const mine = await request(app).get('/api/me/place-notes').set('Authorization', 'Bearer a').expect(200);
  assert.equal(mine.headers['cache-control'], 'private, no-store');
  const items = mine.body.data.items;
  assert.deepEqual(items.map((n: { placeName: string; facility: string }) => [n.placeName, n.facility]), [
    ['Taman Suropati', 'parking'],
    ['Museum Nasional', 'toilet'],
  ]);
  assert.equal(items[1].placeCategory, 'wisata dan budaya');
  assert.equal(items.some((n: object) => 'userId' in n), false);

  const limited = await request(app).get('/api/me/place-notes?limit=1').set('Authorization', 'Bearer a').expect(200);
  assert.equal(limited.body.data.items.length, 1);

  await request(app).get('/api/me/place-notes').expect(401);
  for (const query of ['limit=0', 'limit=101', 'limit=abc', 'user=b']) {
    const response = await request(app).get(`/api/me/place-notes?${query}`).set('Authorization', 'Bearer a').expect(400);
    assert.equal(response.body.error.code, 'VALIDATION_ERROR', query);
  }
});
