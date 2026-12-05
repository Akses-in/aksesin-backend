import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { env } from '../config/env.js';
import { getPrisma } from '../lib/prisma.js';

export class AiChatError extends Error {
  constructor(message: string, public readonly status: number = 400) {
    super(message);
    this.name = 'AiChatError';
  }
}

export class AiChatNotFoundError extends AiChatError {
  constructor(message: string = 'Percakapan tidak ditemukan') {
    super(message, 404);
    this.name = 'AiChatNotFoundError';
  }
}

export class AiChatForbiddenError extends AiChatError {
  constructor(message: string = 'Anda tidak memiliki hak akses ke percakapan ini') {
    super(message, 403);
    this.name = 'AiChatForbiddenError';
  }
}

export class AiServiceUnavailableError extends AiChatError {
  constructor(message: string = 'Layanan AI sedang tidak dapat dijangkau. Silakan coba beberapa saat lagi.') {
    super(message, 503);
    this.name = 'AiServiceUnavailableError';
  }
}

export const createSessionSchema = z.object({
  title: z.string().trim().min(1, 'Judul tidak boleh kosong').max(100, 'Judul maksimal 100 karakter').optional(),
});

export const updateSessionSchema = z.object({
  title: z.string().trim().min(1, 'Judul percakapan tidak boleh kosong').max(100, 'Judul maksimal 100 karakter'),
});

export const sendMessageSchema = z.object({
  message: z.string().trim().min(1, 'Pertanyaan tidak boleh kosong').max(4000, 'Pertanyaan maksimal 4000 karakter'),
});

export interface AiChatSessionRecord {
  id: string;
  userId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface AiChatMessageRecord {
  id: string;
  sessionId: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
}

export interface AiChatSessionDetail extends AiChatSessionRecord {
  messages: AiChatMessageRecord[];
}

export interface AiChatSearchResult {
  id: string;
  title: string;
  updatedAt: string;
  matchedSnippet?: string | undefined;
}

export interface AiChatStore {
  listSessions(userId: string): Promise<AiChatSessionRecord[]>;
  searchSessions(userId: string, query: string): Promise<AiChatSearchResult[]>;
  createSession(userId: string, title?: string): Promise<AiChatSessionRecord>;
  getSessionDetail(userId: string, sessionId: string): Promise<AiChatSessionDetail>;
  updateSessionTitle(userId: string, sessionId: string, title: string): Promise<AiChatSessionRecord>;
  deleteSession(userId: string, sessionId: string): Promise<boolean>;
  addMessage(sessionId: string, role: 'user' | 'assistant', content: string): Promise<AiChatMessageRecord>;
  getRecentMessages(sessionId: string, limit?: number): Promise<AiChatMessageRecord[]>;
}

let tablesPromise: Promise<void> | null = null;

export async function ensureAiChatTablesExist(): Promise<void> {
  if (tablesPromise) return tablesPromise;

  tablesPromise = (async () => {
    try {
      const db = getPrisma();
      const statements = [
        `create table if not exists public.ai_chat_sessions (
          id uuid primary key default gen_random_uuid(),
          user_id uuid not null references auth.users(id) on delete cascade,
          title text not null default 'Percakapan Baru',
          created_at timestamptz not null default now(),
          updated_at timestamptz not null default now()
        )`,
        `create index if not exists ai_chat_sessions_user_idx on public.ai_chat_sessions (user_id, updated_at desc)`,
        `create table if not exists public.ai_chat_messages (
          id uuid primary key default gen_random_uuid(),
          session_id uuid not null references public.ai_chat_sessions(id) on delete cascade,
          role text not null check (role in ('user', 'assistant')),
          content text not null,
          created_at timestamptz not null default now()
        )`,
        `create index if not exists ai_chat_messages_session_idx on public.ai_chat_messages (session_id, created_at asc)`,
      ];

      for (const statement of statements) {
        await db.$executeRawUnsafe(statement);
      }
    } catch (error) {
      console.warn('Warning: Failed to ensure AI Chat tables exist on database:', error);
    }
  })();

  return tablesPromise;
}

export function createInMemoryAiChatStore(): AiChatStore {
  const sessions = new Map<string, AiChatSessionRecord>();
  const messages = new Map<string, AiChatMessageRecord>();

  return {
    async listSessions(userId: string) {
      return Array.from(sessions.values())
        .filter((s) => s.userId === userId)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },

    async searchSessions(userId: string, query: string): Promise<AiChatSearchResult[]> {
      const q = query.trim().toLowerCase();
      const userSessions = Array.from(sessions.values()).filter((s) => s.userId === userId);

      if (!q) {
        return userSessions
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          .map((s) => ({
            id: s.id,
            title: s.title,
            updatedAt: s.updatedAt,
          }));
      }

      const results: AiChatSearchResult[] = [];

      for (const session of userSessions) {
        const titleMatches = session.title.toLowerCase().includes(q);
        const sessionMessages = Array.from(messages.values())
          .filter((m) => m.sessionId === session.id)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

        const matchedMessage = sessionMessages.find((m) =>
          m.content.toLowerCase().includes(q),
        );

        if (titleMatches || matchedMessage) {
          let snippet: string | undefined = undefined;
          if (matchedMessage) {
            const lowerContent = matchedMessage.content.toLowerCase();
            const idx = lowerContent.indexOf(q);
            const start = Math.max(0, idx - 25);
            const end = Math.min(matchedMessage.content.length, idx + q.length + 45);
            snippet =
              (start > 0 ? '...' : '') +
              matchedMessage.content.slice(start, end).trim() +
              (end < matchedMessage.content.length ? '...' : '');
          }

          results.push({
            id: session.id,
            title: session.title,
            updatedAt: session.updatedAt,
            matchedSnippet: snippet,
          });
        }
      }

      return results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },

    async createSession(userId: string, title?: string) {
      const now = new Date().toISOString();
      const record: AiChatSessionRecord = {
        id: randomUUID(),
        userId,
        title: title || 'Percakapan Baru',
        createdAt: now,
        updatedAt: now,
      };
      sessions.set(record.id, record);
      return record;
    },

    async getSessionDetail(userId: string, sessionId: string) {
      const session = sessions.get(sessionId);
      if (!session) throw new AiChatNotFoundError();
      if (session.userId !== userId) throw new AiChatForbiddenError();

      const sessionMessages = Array.from(messages.values())
        .filter((m) => m.sessionId === sessionId)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

      return { ...session, messages: sessionMessages };
    },

    async updateSessionTitle(userId: string, sessionId: string, title: string) {
      const session = sessions.get(sessionId);
      if (!session) throw new AiChatNotFoundError();
      if (session.userId !== userId) throw new AiChatForbiddenError();

      session.title = title;
      session.updatedAt = new Date().toISOString();
      return session;
    },

    async deleteSession(userId: string, sessionId: string) {
      const session = sessions.get(sessionId);
      if (!session) throw new AiChatNotFoundError();
      if (session.userId !== userId) throw new AiChatForbiddenError();

      // Cascade delete messages
      for (const [msgId, msg] of messages.entries()) {
        if (msg.sessionId === sessionId) {
          messages.delete(msgId);
        }
      }
      return sessions.delete(sessionId);
    },

    async addMessage(sessionId: string, role: 'user' | 'assistant', content: string) {
      const session = sessions.get(sessionId);
      if (session) {
        session.updatedAt = new Date().toISOString();
      }
      const record: AiChatMessageRecord = {
        id: randomUUID(),
        sessionId,
        role,
        content,
        createdAt: new Date().toISOString(),
      };
      messages.set(record.id, record);
      return record;
    },

    async getRecentMessages(sessionId: string, limit = 10) {
      return Array.from(messages.values())
        .filter((m) => m.sessionId === sessionId)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .slice(-limit);
    },
  };
}

export function createPrismaAiChatStore(): AiChatStore {
  return {
    async listSessions(userId: string) {
      await ensureAiChatTablesExist();
      const rows = await getPrisma().$queryRawUnsafe<Array<{
        id: string;
        user_id: string;
        title: string;
        created_at: Date;
        updated_at: Date;
      }>>(
        `select id, user_id, title, created_at, updated_at
         from public.ai_chat_sessions
         where user_id = $1::uuid
         order by updated_at desc`,
        userId,
      );

      return rows.map((r) => ({
        id: r.id,
        userId: r.user_id,
        title: r.title,
        createdAt: r.created_at.toISOString(),
        updatedAt: r.updated_at.toISOString(),
      }));
    },

    async searchSessions(userId: string, query: string): Promise<AiChatSearchResult[]> {
      await ensureAiChatTablesExist();
      const q = query.trim();
      if (!q) {
        const list = await this.listSessions(userId);
        return list.map((s) => ({
          id: s.id,
          title: s.title,
          updatedAt: s.updatedAt,
        }));
      }

      const searchPattern = `%${q}%`;
      const rows = await getPrisma().$queryRawUnsafe<Array<{
        id: string;
        title: string;
        updated_at: Date;
        matched_content: string | null;
      }>>(
        `select distinct on (s.id)
           s.id,
           s.title,
           s.updated_at,
           m.content as matched_content
         from public.ai_chat_sessions s
         left join public.ai_chat_messages m on m.session_id = s.id and m.content ilike $2
         where s.user_id = $1::uuid
           and (s.title ilike $2 or m.content ilike $2)
         order by s.id, s.updated_at desc`,
        userId,
        searchPattern,
      );

      return rows
        .map((r) => {
          let snippet: string | undefined = undefined;
          if (r.matched_content) {
            const lowerContent = r.matched_content.toLowerCase();
            const lowerQ = q.toLowerCase();
            const idx = lowerContent.indexOf(lowerQ);
            if (idx !== -1) {
              const start = Math.max(0, idx - 25);
              const end = Math.min(r.matched_content.length, idx + q.length + 45);
              snippet =
                (start > 0 ? '...' : '') +
                r.matched_content.slice(start, end).trim() +
                (end < r.matched_content.length ? '...' : '');
            } else {
              snippet = r.matched_content.slice(0, 70) + (r.matched_content.length > 70 ? '...' : '');
            }
          }
          return {
            id: r.id,
            title: r.title,
            updatedAt: r.updated_at.toISOString(),
            matchedSnippet: snippet,
          };
        })
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },

    async createSession(userId: string, title?: string) {
      await ensureAiChatTablesExist();
      const sessionTitle = title || 'Percakapan Baru';
      const rows = await getPrisma().$queryRawUnsafe<Array<{
        id: string;
        user_id: string;
        title: string;
        created_at: Date;
        updated_at: Date;
      }>>(
        `insert into public.ai_chat_sessions (user_id, title)
         values ($1::uuid, $2)
         returning id, user_id, title, created_at, updated_at`,
        userId,
        sessionTitle,
      );

      const r = rows[0];
      if (!r) throw new AiChatError('Gagal membuat sesi percakapan.');
      return {
        id: r.id,
        userId: r.user_id,
        title: r.title,
        createdAt: r.created_at.toISOString(),
        updatedAt: r.updated_at.toISOString(),
      };
    },

    async getSessionDetail(userId: string, sessionId: string) {
      await ensureAiChatTablesExist();
      const sessionRows = await getPrisma().$queryRawUnsafe<Array<{
        id: string;
        user_id: string;
        title: string;
        created_at: Date;
        updated_at: Date;
      }>>(
        `select id, user_id, title, created_at, updated_at
         from public.ai_chat_sessions
         where id = $1::uuid`,
        sessionId,
      );

      const session = sessionRows[0];
      if (!session) {
        throw new AiChatNotFoundError();
      }

      if (session.user_id !== userId) {
        throw new AiChatForbiddenError();
      }

      const messageRows = await getPrisma().$queryRawUnsafe<Array<{
        id: string;
        session_id: string;
        role: 'user' | 'assistant';
        content: string;
        created_at: Date;
      }>>(
        `select id, session_id, role, content, created_at
         from public.ai_chat_messages
         where session_id = $1::uuid
         order by created_at asc`,
        sessionId,
      );

      return {
        id: session.id,
        userId: session.user_id,
        title: session.title,
        createdAt: session.created_at.toISOString(),
        updatedAt: session.updated_at.toISOString(),
        messages: messageRows.map((m) => ({
          id: m.id,
          sessionId: m.session_id,
          role: m.role,
          content: m.content,
          createdAt: m.created_at.toISOString(),
        })),
      };
    },

    async updateSessionTitle(userId: string, sessionId: string, title: string) {
      await ensureAiChatTablesExist();
      // First verify ownership
      const checkRows = await getPrisma().$queryRawUnsafe<Array<{ user_id: string }>>(
        `select user_id from public.ai_chat_sessions where id = $1::uuid`,
        sessionId,
      );

      const owner = checkRows[0];
      if (!owner) throw new AiChatNotFoundError();
      if (owner.user_id !== userId) throw new AiChatForbiddenError();

      const rows = await getPrisma().$queryRawUnsafe<Array<{
        id: string;
        user_id: string;
        title: string;
        created_at: Date;
        updated_at: Date;
      }>>(
        `update public.ai_chat_sessions
         set title = $1, updated_at = now()
         where id = $2::uuid and user_id = $3::uuid
         returning id, user_id, title, created_at, updated_at`,
        title,
        sessionId,
        userId,
      );

      const r = rows[0];
      if (!r) throw new AiChatNotFoundError();
      return {
        id: r.id,
        userId: r.user_id,
        title: r.title,
        createdAt: r.created_at.toISOString(),
        updatedAt: r.updated_at.toISOString(),
      };
    },

    async deleteSession(userId: string, sessionId: string) {
      await ensureAiChatTablesExist();
      const checkRows = await getPrisma().$queryRawUnsafe<Array<{ user_id: string }>>(
        `select user_id from public.ai_chat_sessions where id = $1::uuid`,
        sessionId,
      );

      const owner = checkRows[0];
      if (!owner) throw new AiChatNotFoundError();
      if (owner.user_id !== userId) throw new AiChatForbiddenError();

      await getPrisma().$executeRawUnsafe(
        `delete from public.ai_chat_sessions where id = $1::uuid and user_id = $2::uuid`,
        sessionId,
        userId,
      );
      return true;
    },

    async addMessage(sessionId: string, role: 'user' | 'assistant', content: string) {
      await ensureAiChatTablesExist();
      const rows = await getPrisma().$queryRawUnsafe<Array<{
        id: string;
        session_id: string;
        role: 'user' | 'assistant';
        content: string;
        created_at: Date;
      }>>(
        `insert into public.ai_chat_messages (session_id, role, content)
         values ($1::uuid, $2, $3)
         returning id, session_id, role, content, created_at`,
        sessionId,
        role,
        content,
      );

      // Update session's updated_at
      await getPrisma().$executeRawUnsafe(
        `update public.ai_chat_sessions set updated_at = now() where id = $1::uuid`,
        sessionId,
      );

      const m = rows[0];
      if (!m) throw new AiChatError('Gagal menyimpan pesan.');
      return {
        id: m.id,
        sessionId: m.session_id,
        role: m.role,
        content: m.content,
        createdAt: m.created_at.toISOString(),
      };
    },

    async getRecentMessages(sessionId: string, limit = 10) {
      await ensureAiChatTablesExist();
      const rows = await getPrisma().$queryRawUnsafe<Array<{
        id: string;
        session_id: string;
        role: 'user' | 'assistant';
        content: string;
        created_at: Date;
      }>>(
        `select id, session_id, role, content, created_at
         from public.ai_chat_messages
         where session_id = $1::uuid
         order by created_at desc
         limit $2`,
        sessionId,
        limit,
      );

      return rows.reverse().map((m) => ({
        id: m.id,
        sessionId: m.session_id,
        role: m.role,
        content: m.content,
        createdAt: m.created_at.toISOString(),
      }));
    },
  };
}

export type AiProviderCaller = (
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
) => Promise<string>;

export const defaultGeraiKitaCaller: AiProviderCaller = async (messages) => {
  const apiKey = env.GERAIKITA_API_KEY;
  if (!apiKey) {
    throw new AiServiceUnavailableError('Kunci API AI belum dikonfigurasikan di server.');
  }

  const baseUrl = env.GERAIKITA_BASE_URL.replace(/\/+$/, '');
  const endpoint = `${baseUrl}/chat/completions`;

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: env.GERAIKITA_MODEL,
        messages,
      }),
      signal: AbortSignal.timeout(35000),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      console.error(`AI provider call failed (${response.status}):`, errorText);
      throw new AiServiceUnavailableError('Gagal mendapatkan respons dari layanan AI. Silakan coba sesaat lagi.');
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };

    const reply = data.choices?.[0]?.message?.content?.trim();
    if (!reply) {
      throw new AiServiceUnavailableError('Layanan AI memberikan respons kosong.');
    }

    return reply;
  } catch (error) {
    if (error instanceof AiChatError) throw error;
    console.error('Error invoking AI provider:', error);
    throw new AiServiceUnavailableError('Layanan AI tidak dapat dihubungi atau mengalami batas waktu (timeout).');
  }
};

export function stripMarkdownFormatting(text: string): string {
  return text
    .replace(/^#+\s*/gm, '') // Hapus tanda # pada heading
    .replace(/\*\*([^*]+)\*\*/g, '$1') // Ubah **teks** menjadi teks polos
    .replace(/\*([^*]+)\*/g, '$1') // Ubah *teks* menjadi teks polos
    .replace(/_{1,2}([^_]+)_{1,2}/g, '$1') // Ubah _teks_ menjadi teks polos
    .replace(/`([^`]+)`/g, '$1') // Hapus backtick
    .trim();
}

export class AiChatService {
  constructor(
    private readonly store: AiChatStore,
    private readonly aiCaller: AiProviderCaller = defaultGeraiKitaCaller,
  ) {}

  async listUserSessions(userId: string): Promise<AiChatSessionRecord[]> {
    return this.store.listSessions(userId);
  }

  async searchSessions(userId: string, query: string): Promise<AiChatSearchResult[]> {
    return this.store.searchSessions(userId, query);
  }

  async createNewSession(userId: string, title?: string): Promise<AiChatSessionRecord> {
    return this.store.createSession(userId, title);
  }

  async getSession(userId: string, sessionId: string): Promise<AiChatSessionDetail> {
    return this.store.getSessionDetail(userId, sessionId);
  }

  async renameSession(userId: string, sessionId: string, newTitle: string): Promise<AiChatSessionRecord> {
    const validated = updateSessionSchema.parse({ title: newTitle });
    return this.store.updateSessionTitle(userId, sessionId, validated.title);
  }

  async deleteSession(userId: string, sessionId: string): Promise<boolean> {
    return this.store.deleteSession(userId, sessionId);
  }

  async sendMessage(userId: string, sessionId: string, userPrompt: string) {
    const validated = sendMessageSchema.parse({ message: userPrompt });

    // Verify session belongs to user & get current detail
    const session = await this.store.getSessionDetail(userId, sessionId);

    // Save user's question first
    const userMessage = await this.store.addMessage(sessionId, 'user', validated.message);

    // If session is newly created with default title, auto-generate a smart title from first question
    if (session.title === 'Percakapan Baru' && session.messages.length === 0) {
      const autoTitle = validated.message.slice(0, 35) + (validated.message.length > 35 ? '...' : '');
      await this.store.updateSessionTitle(userId, sessionId, autoTitle).catch(() => {});
    }

    // Prepare messages for AI provider
    const previousMessages = await this.store.getRecentMessages(sessionId, 8);
    const systemPrompt =
      'Kamu adalah asisten AI resmi dari platform Aksesin (Akses untuk Semua). ' +
      'Tugasmu adalah membantu pengguna terkait informasi aksesibilitas fasilitas publik, panduan ramah disabilitas, ' +
      'lokasi inklusif, dan tanya jawab umum seputar aksesibilitas. ' +
      'PENTING: Jangan gunakan format simbol markdown seperti tanda bintang (* atau **), pagar (#), atau backtick (`). ' +
      'Jawablah dalam bentuk teks polos yang bersih, rapi, terstruktur, serta gunakan penomoran biasa (1., 2., dst) atau strip (-) untuk daftar poin.';

    const payloadMessages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
      { role: 'system', content: systemPrompt },
      ...previousMessages.map((m) => ({
        role: m.role as 'user' | 'assistant',
        content: m.content,
      })),
    ];

    // Call AI provider
    const aiAnswer = await this.aiCaller(payloadMessages);
    const cleanAnswer = stripMarkdownFormatting(aiAnswer);

    // Save AI response to database
    const assistantMessage = await this.store.addMessage(sessionId, 'assistant', cleanAnswer);

    return {
      userMessage,
      assistantMessage,
    };
  }
}

