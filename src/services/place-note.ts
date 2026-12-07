import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { formatAuthorName } from '../lib/display-name.js';
import { getPrisma } from '../lib/prisma.js';

// PBI-11: catatan pengalaman per fasilitas. Sengaja dipisah dari review (place_reviews):
// tanpa rating dan satu pengguna boleh menulis beberapa catatan untuk satu tempat.
export const NOTE_FACILITIES = ['entrance', 'toilet', 'ramp_elevator', 'parking', 'tactile_path', 'other'] as const;
export type NoteFacility = (typeof NOTE_FACILITIES)[number];

export const MAX_NOTES_PER_USER_PER_PLACE = 20;
// Batas tampilan per tempat supaya respons tetap kecil walau banyak pengguna menulis.
export const MAX_NOTES_LISTED_PER_PLACE = 200;

export class PlaceNoteError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'PlaceNoteError';
    this.status = status;
    this.code = code;
  }
}

const facilitySchema = z.enum(NOTE_FACILITIES, {
  error: (issue) => (issue.input === undefined ? 'Pilih fasilitas.' : 'Fasilitas tidak dikenal.'),
});

const characterCount = (value: string) => Array.from(value).length;

const noteTextSchema = z
  .string({ error: (issue) => (issue.input === undefined ? 'Catatan wajib diisi.' : 'Catatan harus berupa teks.') })
  .trim()
  .min(1, 'Catatan tidak boleh kosong.')
  // Panjang dihitung per karakter, bukan unit UTF-16, supaya sama dengan char_length
  // di constraint database. Tanpa ini, catatan berisi emoji bisa lolos Zod lalu ditolak database.
  .refine((value) => characterCount(value) >= 10, 'Catatan minimal 10 karakter.')
  .refine((value) => characterCount(value) <= 1000, 'Catatan maksimal 1000 karakter.');

export const createNoteSchema = z.strictObject({
  facility: facilitySchema,
  note: noteTextSchema,
});
export type CreateNoteInput = z.infer<typeof createNoteSchema>;

export const updateNoteSchema = z
  .strictObject({
    facility: facilitySchema.optional(),
    note: noteTextSchema.optional(),
  })
  .refine((value) => value.facility !== undefined || value.note !== undefined, {
    message: 'Tidak ada perubahan yang dikirim.',
  });
export type UpdateNoteInput = z.infer<typeof updateNoteSchema>;

export const placeNotesParamsSchema = z.strictObject({
  id: z.uuid({ message: 'ID tempat tidak valid.' }),
});

export const placeNoteParamsSchema = z.strictObject({
  id: z.uuid({ message: 'ID tempat tidak valid.' }),
  noteId: z.uuid({ message: 'ID catatan tidak valid.' }),
});

export const MAX_MY_NOTES_LIMIT = 100;

export const myNotesQuerySchema = z.strictObject({
  limit: z.coerce
    .number({ message: 'Batas jumlah catatan harus berupa angka.' })
    .int({ message: 'Batas jumlah catatan harus berupa angka.' })
    .min(1, { message: 'Batas jumlah catatan minimal 1.' })
    .max(MAX_MY_NOTES_LIMIT, { message: `Maksimal ${MAX_MY_NOTES_LIMIT} catatan per permintaan.` })
    .default(30),
});

export interface StoredPlaceNote {
  id: string;
  placeId: string;
  userId: string;
  facility: NoteFacility;
  note: string;
  authorFullName: string | null;
  createdAt: string;
  updatedAt: string;
}

// Bentuk publik: id pengguna tidak dikirim, cukup penanda isMine untuk pengguna yang login.
export interface PlaceNoteView {
  id: string;
  placeId: string;
  facility: NoteFacility;
  note: string;
  authorName: string;
  createdAt: string;
  updatedAt: string;
  isMine: boolean;
}

// Catatan milik pengguna sendiri untuk riwayat aktivitas, lengkap dengan nama tempatnya.
export interface MyPlaceNote {
  id: string;
  placeId: string;
  placeName: string;
  placeCategory: string;
  placeAddress: string;
  facility: NoteFacility;
  note: string;
  createdAt: string;
  updatedAt: string;
}

export interface PlaceNoteStore {
  placeExists(placeId: string): Promise<boolean>;
  listByPlace(placeId: string, limit: number): Promise<StoredPlaceNote[]>;
  listByUser(userId: string, limit: number): Promise<MyPlaceNote[]>;
  insertWithinLimit(input: { userId: string; placeId: string } & CreateNoteInput, limit: number): Promise<StoredPlaceNote | null>;
  getById(noteId: string): Promise<StoredPlaceNote | null>;
  update(noteId: string, userId: string, patch: UpdateNoteInput): Promise<StoredPlaceNote | null>;
  remove(noteId: string, userId: string): Promise<boolean>;
}

function toView(note: StoredPlaceNote, viewerId: string | null): PlaceNoteView {
  return {
    id: note.id,
    placeId: note.placeId,
    facility: note.facility,
    note: note.note,
    authorName: formatAuthorName(note.authorFullName),
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    isMine: viewerId !== null && viewerId === note.userId,
  };
}

export function createPlaceNoteService(store: PlaceNoteStore) {
  async function requirePlace(placeId: string) {
    if (!(await store.placeExists(placeId))) {
      throw new PlaceNoteError(404, 'PLACE_NOT_FOUND', 'Tempat tidak ditemukan.');
    }
  }

  // Catatan bersifat publik, jadi menolak dengan 403 tidak membocorkan apa pun.
  // Admin tidak mendapat pengecualian: hanya pemilik yang boleh mengubah catatannya.
  async function requireOwnNote(placeId: string, noteId: string, actorId: string) {
    const note = await store.getById(noteId);
    if (!note || note.placeId !== placeId) {
      throw new PlaceNoteError(404, 'NOTE_NOT_FOUND', 'Catatan tidak ditemukan.');
    }
    if (note.userId !== actorId) {
      throw new PlaceNoteError(403, 'FORBIDDEN', 'Kamu hanya dapat mengubah atau menghapus catatan milikmu sendiri.');
    }
  }

  return {
    async list(placeId: string, viewerId: string | null): Promise<PlaceNoteView[]> {
      await requirePlace(placeId);
      const notes = await store.listByPlace(placeId, MAX_NOTES_LISTED_PER_PLACE);
      return notes.map((note) => toView(note, viewerId));
    },

    listMine(actorId: string, limit: number): Promise<MyPlaceNote[]> {
      return store.listByUser(actorId, limit);
    },

    async add(actorId: string, placeId: string, input: CreateNoteInput): Promise<PlaceNoteView> {
      await requirePlace(placeId);
      const created = await store.insertWithinLimit({ userId: actorId, placeId, ...input }, MAX_NOTES_PER_USER_PER_PLACE);
      if (!created) {
        throw new PlaceNoteError(
          429,
          'NOTE_LIMIT_REACHED',
          `Kamu sudah menulis ${MAX_NOTES_PER_USER_PER_PLACE} catatan untuk tempat ini. Ubah atau hapus catatan lama untuk menambah yang baru.`,
        );
      }
      return toView(created, actorId);
    },

    async edit(actorId: string, placeId: string, noteId: string, patch: UpdateNoteInput): Promise<PlaceNoteView> {
      await requireOwnNote(placeId, noteId, actorId);
      const updated = await store.update(noteId, actorId, patch);
      if (!updated) throw new PlaceNoteError(404, 'NOTE_NOT_FOUND', 'Catatan tidak ditemukan.');
      return toView(updated, actorId);
    },

    async remove(actorId: string, placeId: string, noteId: string): Promise<void> {
      await requireOwnNote(placeId, noteId, actorId);
      if (!(await store.remove(noteId, actorId))) {
        throw new PlaceNoteError(404, 'NOTE_NOT_FOUND', 'Catatan tidak ditemukan.');
      }
    },
  };
}

export type PlaceNoteService = ReturnType<typeof createPlaceNoteService>;

function describeDatabaseError(error: unknown): string {
  if (typeof error !== 'object' || error === null) return '';
  const value = error as { code?: unknown; message?: unknown; meta?: unknown };
  return `${String(value.code ?? '')} ${String(value.message ?? '')} ${JSON.stringify(value.meta ?? {})}`;
}

export function toPlaceNoteError(error: unknown): PlaceNoteError | null {
  if (error instanceof PlaceNoteError) return error;
  const text = describeDatabaseError(error);
  // Migration catatan belum diterapkan: 503 yang jelas, bukan 500.
  if (/42P01|does not exist/i.test(text)) {
    return new PlaceNoteError(503, 'NOTES_UNAVAILABLE', 'Catatan pengalaman belum tersedia. Coba lagi nanti.');
  }
  // Tempat terhapus di antara pengecekan dan penyimpanan.
  if (/23503|foreign key/i.test(text)) {
    return new PlaceNoteError(404, 'PLACE_NOT_FOUND', 'Tempat tidak ditemukan.');
  }
  return null;
}

// ---------------------------------------------------------------------------
// Store in-memory untuk test
// ---------------------------------------------------------------------------

export function createInMemoryPlaceNoteStore(seed: {
  placeIds: string[];
  userNames?: Record<string, string | null>;
  notes?: StoredPlaceNote[];
  places?: Record<string, { name: string; category: string; address: string }>;
}): PlaceNoteStore & { all(): StoredPlaceNote[] } {
  const places = new Set(seed.placeIds);
  const notes = new Map<string, Omit<StoredPlaceNote, 'authorFullName'>>(
    (seed.notes ?? []).map(({ authorFullName: _ignored, ...note }) => [note.id, note]),
  );
  let tick = Date.parse('2026-12-01T00:00:00Z');
  const now = () => new Date((tick += 1000)).toISOString();
  const withName = (note: Omit<StoredPlaceNote, 'authorFullName'>): StoredPlaceNote => ({
    ...note,
    authorFullName: seed.userNames?.[note.userId] ?? null,
  });

  return {
    all: () => [...notes.values()].map(withName),
    async placeExists(placeId) {
      return places.has(placeId);
    },
    async listByPlace(placeId, limit) {
      return [...notes.values()]
        .filter((note) => note.placeId === placeId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
        .slice(0, limit)
        .map(withName);
    },
    async listByUser(userId, limit) {
      return [...notes.values()]
        .filter((note) => note.userId === userId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
        .slice(0, limit)
        .map(({ userId: _owner, ...note }) => {
          const place = seed.places?.[note.placeId];
          return { ...note, placeName: place?.name ?? '', placeCategory: place?.category ?? '', placeAddress: place?.address ?? '' };
        });
    },
    async insertWithinLimit({ userId, placeId, facility, note }, limit) {
      const count = [...notes.values()].filter((item) => item.userId === userId && item.placeId === placeId).length;
      if (count >= limit) return null;
      const timestamp = now();
      const created = { id: randomUUID(), placeId, userId, facility, note, createdAt: timestamp, updatedAt: timestamp };
      notes.set(created.id, created);
      return withName(created);
    },
    async getById(noteId) {
      const note = notes.get(noteId);
      return note ? withName(note) : null;
    },
    async update(noteId, userId, patch) {
      const note = notes.get(noteId);
      if (!note || note.userId !== userId) return null;
      if (patch.facility !== undefined) note.facility = patch.facility;
      if (patch.note !== undefined) note.note = patch.note;
      note.updatedAt = now();
      return withName(note);
    },
    async remove(noteId, userId) {
      const note = notes.get(noteId);
      if (!note || note.userId !== userId) return false;
      return notes.delete(noteId);
    },
  };
}

// ---------------------------------------------------------------------------
// Store PostgreSQL dengan raw SQL berparameter
// ---------------------------------------------------------------------------

type NoteRow = {
  id: string;
  place_id: string;
  user_id: string;
  facility: NoteFacility;
  note: string;
  author_full_name: string | null;
  created_at: Date;
  updated_at: Date;
};

function mapNote(row: NoteRow): StoredPlaceNote {
  return {
    id: row.id,
    placeId: row.place_id,
    userId: row.user_id,
    facility: row.facility,
    note: row.note,
    authorFullName: row.author_full_name,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export function createPrismaPlaceNoteStore(): PlaceNoteStore {
  return {
    async placeExists(placeId) {
      const rows = await getPrisma().$queryRaw<{ id: string }[]>`
        SELECT id FROM public.places WHERE id = ${placeId}::uuid`;
      return rows.length > 0;
    },

    // Nama penulis dibaca dari akun Supabase saat data diminta, sehingga selalu mengikuti profil terbaru.
    async listByPlace(placeId, limit) {
      const rows = await getPrisma().$queryRaw<NoteRow[]>`
        SELECT n.id, n.place_id, n.user_id, n.facility, n.note, n.created_at, n.updated_at,
          u.raw_user_meta_data->>'full_name' AS author_full_name
        FROM public.place_experience_notes AS n
        LEFT JOIN auth.users AS u ON u.id = n.user_id
        WHERE n.place_id = ${placeId}::uuid
        ORDER BY n.created_at DESC, n.id DESC
        LIMIT ${limit}::int`;
      return rows.map(mapNote);
    },

    async listByUser(userId, limit) {
      const rows = await getPrisma().$queryRaw<Array<{
        id: string;
        place_id: string;
        place_name: string;
        place_category: string;
        place_address: string;
        facility: NoteFacility;
        note: string;
        created_at: Date;
        updated_at: Date;
      }>>`
        SELECT n.id, n.place_id, n.facility, n.note, n.created_at, n.updated_at,
          p.name AS place_name, p.category AS place_category, p.address AS place_address
        FROM public.place_experience_notes AS n
        JOIN public.places AS p ON p.id = n.place_id
        WHERE n.user_id = ${userId}::uuid
        ORDER BY n.created_at DESC, n.id DESC
        LIMIT ${limit}::int`;
      return rows.map((row) => ({
        id: row.id,
        placeId: row.place_id,
        placeName: row.place_name,
        placeCategory: row.place_category,
        placeAddress: row.place_address,
        facility: row.facility,
        note: row.note,
        createdAt: row.created_at.toISOString(),
        updatedAt: row.updated_at.toISOString(),
      }));
    },

    // Batas jumlah dicek di statement yang sama dengan insert.
    async insertWithinLimit({ userId, placeId, facility, note }, limit) {
      const [row] = await getPrisma().$queryRaw<NoteRow[]>`
        WITH inserted AS (
          INSERT INTO public.place_experience_notes (place_id, user_id, facility, note)
          SELECT ${placeId}::uuid, ${userId}::uuid, ${facility}, ${note}
          WHERE (
            SELECT count(*) FROM public.place_experience_notes
            WHERE place_id = ${placeId}::uuid AND user_id = ${userId}::uuid
          ) < ${limit}::int
          RETURNING *
        )
        SELECT i.id, i.place_id, i.user_id, i.facility, i.note, i.created_at, i.updated_at,
          u.raw_user_meta_data->>'full_name' AS author_full_name
        FROM inserted AS i
        LEFT JOIN auth.users AS u ON u.id = i.user_id`;
      return row ? mapNote(row) : null;
    },

    async getById(noteId) {
      const [row] = await getPrisma().$queryRaw<NoteRow[]>`
        SELECT n.id, n.place_id, n.user_id, n.facility, n.note, n.created_at, n.updated_at,
          u.raw_user_meta_data->>'full_name' AS author_full_name
        FROM public.place_experience_notes AS n
        LEFT JOIN auth.users AS u ON u.id = n.user_id
        WHERE n.id = ${noteId}::uuid`;
      return row ? mapNote(row) : null;
    },

    // Syarat user_id tetap dipasang walau service sudah mengecek kepemilikan.
    async update(noteId, userId, patch) {
      const [row] = await getPrisma().$queryRaw<NoteRow[]>`
        WITH updated AS (
          UPDATE public.place_experience_notes SET
            facility = COALESCE(${patch.facility ?? null}::text, facility),
            note = COALESCE(${patch.note ?? null}::text, note),
            updated_at = now()
          WHERE id = ${noteId}::uuid AND user_id = ${userId}::uuid
          RETURNING *
        )
        SELECT d.id, d.place_id, d.user_id, d.facility, d.note, d.created_at, d.updated_at,
          u.raw_user_meta_data->>'full_name' AS author_full_name
        FROM updated AS d
        LEFT JOIN auth.users AS u ON u.id = d.user_id`;
      return row ? mapNote(row) : null;
    },

    async remove(noteId, userId) {
      const deleted = await getPrisma().$executeRaw`
        DELETE FROM public.place_experience_notes
        WHERE id = ${noteId}::uuid AND user_id = ${userId}::uuid`;
      return deleted > 0;
    },
  };
}
