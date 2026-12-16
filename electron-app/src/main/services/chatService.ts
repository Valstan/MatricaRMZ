import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { and, desc, eq, gte, inArray, isNull, lt, or } from 'drizzle-orm';
import { randomUUID, createHash } from 'node:crypto';
import * as fsp from 'node:fs/promises';
import { basename } from 'node:path';
import { dialog, app, BrowserWindow } from 'electron';

import {
  canEditChatRoom,
  canSeeChatRoom,
  chatArchiveCutoffMs,
  chatMessagesToMarkRead,
  computeChatMessageReadStates,
  computeChatUnreadCounts,
  parseRoomMembers,
  serializeRoomMembers,
} from '@matricarmz/shared';

import type {
  ChatDeepLinkPayload,
  ChatDeleteResult,
  ChatExportResult,
  ChatListResult,
  ChatMessageItem,
  ChatSearchHit,
  ChatSendResult,
  ChatRoomSaveResult,
  ChatRoomsListResult,
  ChatUnreadCountResult,
  ChatUsersListResult,
} from '@matricarmz/shared';

import { chatMessages, chatReads, chatRooms } from '../database/schema.js';
import { getSession } from './authService.js';
import { httpAuthed } from './httpClient.js';
import { beginFileTransfer, endFileTransfer, updateFileTransfer } from './fileTransferProgress.js';
import { putBufferWithProgress } from './netFetch.js';

/** Сколько сообщений чата просматриваем за один поиск по архиву. */
const CHAT_SEARCH_SCAN_LIMIT = 20_000;

function nowMs() {
  return Date.now();
}

function safeFilename(name: string): string {
  const base = name.replaceAll('\\', '/').split('/').pop() || 'file';
  return base.replaceAll(/[^a-zA-Z0-9а-яА-Я._ -]+/g, '_').slice(0, 180) || 'file';
}

/** Текущий вошедший: нужен и чату, и передаче файлов между Верстаками. */
export async function currentUser(db: BetterSQLite3Database): Promise<{ id: string; username: string; role: string } | null> {
  const s = await getSession(db).catch(() => null);
  const u = s?.user;
  if (!u?.id) return null;
  return { id: String(u.id), username: String(u.username ?? '').trim() || 'unknown', role: String(u.role ?? '') };
}

async function canAdminViewAllChats(db: BetterSQLite3Database): Promise<boolean> {
  const s = await getSession(db).catch(() => null);
  const role = String(s?.user?.role ?? '').toLowerCase();
  const perm = (s?.permissions ?? {}) as Record<string, boolean>;
  return role === 'admin' && perm['chat.admin.view'] === true;
}

export async function chatUsersList(db: BetterSQLite3Database, apiBaseUrl: string): Promise<ChatUsersListResult> {
  try {
    const r = await httpAuthed(db, apiBaseUrl, '/chat/users', { method: 'GET' });
    if (!r.ok) return { ok: false, error: `HTTP ${r.status}` };
    const j = r.json as any;
    if (!j?.ok || !Array.isArray(j.users)) return { ok: false, error: 'bad response' };
    return { ok: true, users: j.users };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/**
 * Условие «это сообщение этой беседы» — по виду беседы.
 *
 * Одно условие на три места: лента (`chatList`), пометка прочтения
 * (`chatMarkConversationRead`) и архив (`chatArchiveList`, `chatSearchMessages`).
 * Раньше правило беседы было размазано по трём запросам, и они разошлись:
 * лента брала 200 последних, а счётчик считал все.
 */
function conversationScope(
  db: BetterSQLite3Database,
  mode: 'global' | 'private' | 'room',
  meId: string,
  withUserId: string | null,
  roomId: string | null,
): ReturnType<typeof and> | undefined {
  if (mode === 'room') {
    if (!roomId) return undefined;
    return and(isNull(chatMessages.deletedAt), eq(chatMessages.roomId, roomId));
  }
  if (mode === 'global') {
    return and(
      isNull(chatMessages.deletedAt),
      isNull(chatMessages.recipientUserId),
      isNull(chatMessages.roomId),
    );
  }
  if (!withUserId) return undefined;
  return and(
    isNull(chatMessages.deletedAt),
    or(
      and(eq(chatMessages.senderUserId, meId), eq(chatMessages.recipientUserId, withUserId)),
      and(eq(chatMessages.senderUserId, withUserId), eq(chatMessages.recipientUserId, meId)),
    ),
  );
}

/** Строка сообщения → вид для интерфейса. */
function toChatMessageItem(r: any): ChatMessageItem {
  return {
    id: String(r.id),
    senderUserId: String(r.senderUserId),
    senderUsername: String(r.senderUsername),
    recipientUserId: r.recipientUserId == null ? null : String(r.recipientUserId),
    roomId: r.roomId == null ? null : String(r.roomId),
    messageType: r.messageType as any,
    bodyText: r.bodyText == null ? null : String(r.bodyText),
    payload: r.payloadJson
      ? (() => {
          try {
            return JSON.parse(String(r.payloadJson));
          } catch {
            return String(r.payloadJson);
          }
        })()
      : null,
    createdAt: Number(r.createdAt),
    updatedAt: Number(r.updatedAt),
  };
}

/**
 * Состояние прочтения СВОИХ сообщений: когда их прочитали и сколько человек.
 *
 * Данные лежат в той же таблице `chat_reads`, но отметки ЧИТАТЕЛЕЙ: у сообщения
 * отправителя своя отметка «я это прочитал», а чужая — «тот человек это прочитал».
 * Раньше интерфейс вообще не смотрел в эту таблицу и рисовал «✓ прочитано» у
 * ВХОДЯЩИХ сообщений (владелец 08.12.2026: «мне нужно знать именно „прочитано“,
 * когда я отсылаю сообщение»).
 */
async function chatReadStatesForMessages(
  db: BetterSQLite3Database,
  meId: string,
  messages: ChatMessageItem[],
): Promise<Record<string, { readAt: number; readBy: number }>> {
  const ids = messages.map((m) => String(m.id)).filter(Boolean);
  if (ids.length === 0) return {};
  const receipts = await db
    .select({ messageId: chatReads.messageId, userId: chatReads.userId, readAt: chatReads.readAt })
    .from(chatReads)
    .where(inArray(chatReads.messageId, ids))
    .limit(50_000);
  return computeChatMessageReadStates({
    messages: messages.map((m) => ({
      id: m.id,
      senderUserId: m.senderUserId,
      recipientUserId: m.recipientUserId,
      roomId: m.roomId ?? null,
      createdAt: m.createdAt,
    })),
    receipts: (receipts as any[]).map((r) => ({
      messageId: String(r.messageId ?? ''),
      userId: String(r.userId ?? ''),
      readAt: Number(r.readAt ?? 0) || 0,
    })),
    meUserId: meId,
  });
}

export async function chatList(
  db: BetterSQLite3Database,
  args: {
    mode: 'global' | 'private' | 'room';
    withUserId?: string | null;
    roomId?: string | null;
    limit?: number;
    /**
     * Показать архивную часть переписки (старше отсечки). По умолчанию — нет:
     * в ленту идут только сообщения окна чата.
     */
    includeArchived?: boolean;
  },
): Promise<ChatListResult> {
  try {
    const me = await currentUser(db);
    if (!me) return { ok: false, error: 'auth required' };

    const limit = Math.max(1, Math.min(500, args.limit ?? 200));
    const withUserId = args.withUserId ? String(args.withUserId) : null;

    let rows: any[] = [];
    if (args.mode === 'room') {
      const roomId = args.roomId ? String(args.roomId) : '';
      if (!roomId) return { ok: false, error: 'roomId required for room mode' };
      // Комната, которой у нас нет, — это комната, в которую нас не звали: сервер её строку
      // не отдаёт. Отвечаем «нет доступа», а не пустой перепиской, иначе оператор решит,
      // что в комнате просто ничего не писали.
      const room = await loadVisibleRoom(db, me, roomId);
      if (!room) return { ok: false, error: 'room not found' };
      rows = await db
        .select()
        .from(chatMessages)
        .where(
          and(
            isNull(chatMessages.deletedAt),
            eq(chatMessages.roomId, roomId),
            // Отсечка архива: в ленту идут только сообщения окна чата.
            ...(args.includeArchived ? [] : [gte(chatMessages.createdAt, chatArchiveCutoffMs())]),
          ),
        )
        .orderBy(desc(chatMessages.createdAt))
        .limit(limit);
    } else if (args.mode === 'global') {
      rows = await db
        .select()
        .from(chatMessages)
        .where(
          and(
            isNull(chatMessages.deletedAt),
            isNull(chatMessages.recipientUserId),
            isNull(chatMessages.roomId),
            ...(args.includeArchived ? [] : [gte(chatMessages.createdAt, chatArchiveCutoffMs())]),
          ),
        )
        .orderBy(desc(chatMessages.createdAt))
        .limit(limit);
    } else {
      if (!withUserId) return { ok: false, error: 'withUserId required for private mode' };
      rows = await db
        .select()
        .from(chatMessages)
        .where(
          and(
            isNull(chatMessages.deletedAt),
            or(
              and(eq(chatMessages.senderUserId, me.id), eq(chatMessages.recipientUserId, withUserId)),
              and(eq(chatMessages.senderUserId, withUserId), eq(chatMessages.recipientUserId, me.id)),
            ),
            ...(args.includeArchived ? [] : [gte(chatMessages.createdAt, chatArchiveCutoffMs())]),
          ),
        )
        .orderBy(desc(chatMessages.createdAt))
        .limit(limit);
    }

    // reverse to chronological
    rows.reverse();

    const messages: ChatMessageItem[] = rows.map((r: any) => toChatMessageItem(r));

    // Статус «прочитано» — у СВОИХ сообщений: когда их прочитали (владелец 08.12.2026).
    const readStates = await chatReadStatesForMessages(db, me.id, messages);
    for (const m of messages) {
      const st = readStates[m.id];
      m.readAt = st ? st.readAt : null;
      m.readByCount = st ? st.readBy : 0;
    }

    return { ok: true, messages };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/**
 * Пометить прочитанным беседу — ВСЮ, а не только то, что влезло в загрузку.
 *
 * Правило (одно, `shared/src/domain/chat.ts`): открытая оператором беседа
 * прочитана целиком. Раньше помечались только сообщения, попавшие в одну
 * загрузку (не больше 200) — всё, что старше, оставалось непрочитанным
 * навсегда, колокольчик не гас и музыка не замолкала (промт КАРМАНА #1015).
 *
 * Архивные сообщения (старше отсечки) не помечаются: они и не тревожат.
 */
export async function chatMarkConversationRead(
  db: BetterSQLite3Database,
  args: { mode: 'global' | 'private' | 'room'; withUserId?: string | null; roomId?: string | null },
): Promise<{ ok: true; marked: number } | { ok: false; error: string }> {
  try {
    const me = await currentUser(db);
    if (!me) return { ok: false, error: 'auth required' };

    const withUserId = args.withUserId ? String(args.withUserId) : null;
    const roomId = args.roomId ? String(args.roomId) : null;
    const scope = conversationScope(db, args.mode, me.id, withUserId, roomId);
    if (!scope) return { ok: false, error: 'conversation scope required' };

    const rows = await db
      .select({ id: chatMessages.id, senderUserId: chatMessages.senderUserId, createdAt: chatMessages.createdAt })
      .from(chatMessages)
      .where(and(scope, gte(chatMessages.createdAt, chatArchiveCutoffMs())))
      .limit(50_000);

    // Свои сообщения в отметке не участвуют.
    const candidates = (rows as any[]).filter((r) => String(r.senderUserId) !== me.id);
    if (candidates.length === 0) return { ok: true, marked: 0 };

    const ids = candidates.map((r) => String(r.id));
    const existing = await db
      .select({ messageId: chatReads.messageId })
      .from(chatReads)
      .where(and(eq(chatReads.userId, me.id), inArray(chatReads.messageId, ids)))
      .limit(50_000);
    const readSet = new Set(existing.map((r) => String((r as any).messageId)));

    const toMark = chatMessagesToMarkRead({
      messages: candidates.map((r) => ({
        id: String(r.id),
        senderUserId: String(r.senderUserId),
        createdAt: Number(r.createdAt),
      })),
      readMessageIds: readSet,
      meUserId: me.id,
    });
    if (toMark.length === 0) return { ok: true, marked: 0 };

    const ts = nowMs();
    const chunkSize = 500;
    for (let i = 0; i < toMark.length; i += chunkSize) {
      const chunk = toMark.slice(i, i + chunkSize);
      await db.insert(chatReads).values(
        chunk.map((messageId) => ({
          id: randomUUID(),
          messageId,
          userId: me.id,
          readAt: ts,
          createdAt: ts,
          updatedAt: ts,
          deletedAt: null,
          syncStatus: 'pending',
        })) as any,
      );
    }
    return { ok: true, marked: toMark.length };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/**
 * Пометить прочитанным ВСЁ, что оператор видел в чате (владелец 08.12.2026).
 *
 * Отчего колокольчик висел у всех, кроме суперадмина, и при этом «непрочитанных
 * не было»:
 *
 *  - СЧЁТ (`chatUnreadCount`) считает непрочитанным чужое сообщение БЕЗ моей строки
 *    в `chat_reads` — по ВСЕМ беседам сразу (общий чат, личные, комнаты).
 *  - ПОМЕТКА (`chatMarkConversationRead`) ставила отметку только у ОТКРЫТОЙ беседы.
 *
 * Всё, что помечало правило пометки, не покрывало, оставалось непрочитанным навсегда:
 * сообщения личных бесед и комнат, куда оператор не заходил. Колокольчик не мог
 * погаснуть ни при каком чтении, а напоминание повторялось каждые 5 минут — это и
 * была «надоедливая мелодия» (владелец, 08.12.2026).
 *
 * Теперь: открытый модуль чата = оператор видел чат → всё, что пришло к нему,
 * прочитано. Область отметки — РОВНО та же, что и у счётчика (общий чат, личные
 * беседы, комнаты), поэтому счётчик всегда может стать нулём. Архивные сообщения
 * (старше отсечки) не трогаются: они и не тревожат.
 *
 * Отметка пишется локально (`syncStatus: 'pending'`) и уходит на сервер тем же
 * путём, что и остальные строки `chat_reads`.
 */
export async function chatMarkAllRead(
  db: BetterSQLite3Database,
): Promise<{ ok: true; marked: number } | { ok: false; error: string }> {
  try {
    const me = await currentUser(db);
    if (!me) return { ok: false, error: 'auth required' };

    // Область — ровно та же, что у счётчика (`chatUnreadCount`): общий чат и комнаты
    // (у них адресата-человека нет) плюс личные беседы, где адресат — я. Свои
    // сообщения отсекаются отдельно: «прочитано» у своего сообщения — это отметка
    // ЧИТАТЕЛЯ, а не моя.
    const rows = await db
      .select({ id: chatMessages.id, senderUserId: chatMessages.senderUserId, createdAt: chatMessages.createdAt })
      .from(chatMessages)
      .where(
        and(
          isNull(chatMessages.deletedAt),
          gte(chatMessages.createdAt, chatArchiveCutoffMs()),
          or(isNull(chatMessages.recipientUserId), eq(chatMessages.recipientUserId, me.id)),
        ),
      )
      .limit(50_000);

    // Свои сообщения в отметке не участвуют: «прочитано» у своего сообщения —
    // это отметка ЧИТАТЕЛЯ, а не моя.
    const candidates = (rows as any[]).filter((r) => String(r.senderUserId) !== me.id);
    if (candidates.length === 0) return { ok: true, marked: 0 };

    const ids = candidates.map((r) => String(r.id));
    const existing = await db
      .select({ messageId: chatReads.messageId })
      .from(chatReads)
      .where(and(eq(chatReads.userId, me.id), inArray(chatReads.messageId, ids)))
      .limit(50_000);
    const readSet = new Set(existing.map((r) => String((r as any).messageId)));

    const toMark = chatMessagesToMarkRead({
      messages: candidates.map((r) => ({
        id: String(r.id),
        senderUserId: String(r.senderUserId),
        createdAt: Number(r.createdAt),
      })),
      readMessageIds: readSet,
      meUserId: me.id,
    });
    if (toMark.length === 0) return { ok: true, marked: 0 };

    const ts = nowMs();
    const chunkSize = 500;
    for (let i = 0; i < toMark.length; i += chunkSize) {
      const chunk = toMark.slice(i, i + chunkSize);
      await db.insert(chatReads).values(
        chunk.map((messageId) => ({
          id: randomUUID(),
          messageId,
          userId: me.id,
          readAt: ts,
          createdAt: ts,
          updatedAt: ts,
          deletedAt: null,
          syncStatus: 'pending',
        })) as any,
      );
    }
    return { ok: true, marked: toMark.length };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/**
 * Архив переписки: сообщения старше отсечки.
 *
 * Архив — это «спрятать из чата», а не «стереть»: строки лежат в той же
 * таблице, попадают в выгрузку и в админский просмотр. Оператор открывает
 * архив из беседы и ищет по нему (промт КАРМАНА #1015).
 */
export async function chatArchiveList(
  db: BetterSQLite3Database,
  args: {
    mode: 'global' | 'private' | 'room';
    withUserId?: string | null;
    roomId?: string | null;
    limit?: number;
  },
): Promise<ChatListResult> {
  try {
    const me = await currentUser(db);
    if (!me) return { ok: false, error: 'auth required' };

    const limit = Math.max(1, Math.min(1000, args.limit ?? 200));
    const withUserId = args.withUserId ? String(args.withUserId) : null;
    const roomId = args.roomId ? String(args.roomId) : null;
    const scope = conversationScope(db, args.mode, me.id, withUserId, roomId);
    if (!scope) return { ok: false, error: 'conversation scope required' };

    const rows = await db
      .select()
      .from(chatMessages)
      .where(and(scope, lt(chatMessages.createdAt, chatArchiveCutoffMs())))
      .orderBy(desc(chatMessages.createdAt))
      .limit(limit);

    rows.reverse();
    return { ok: true, messages: (rows as any[]).map((r) => toChatMessageItem(r)) };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/**
 * Поиск по сообщениям беседы — по окну чата и по архиву.
 *
 * Поиск сделан в памяти, а не через SQL LIKE: в SQLite LIKE регистронезависим
 * только для латиницы, а переписка — по-русски. Сравнение приводит JS
 * (`toLocaleLowerCase`), поэтому «Привет» находит «привет».
 */
export async function chatSearchMessages(
  db: BetterSQLite3Database,
  args: {
    mode: 'global' | 'private' | 'room';
    withUserId?: string | null;
    roomId?: string | null;
    query: string;
    limit?: number;
    includeArchived?: boolean;
  },
): Promise<{ ok: true; hits: ChatSearchHit[]; scanned: number } | { ok: false; error: string }> {
  try {
    const me = await currentUser(db);
    if (!me) return { ok: false, error: 'auth required' };

    const query = String(args.query ?? '').trim();
    if (!query) return { ok: true, hits: [], scanned: 0 };

    const withUserId = args.withUserId ? String(args.withUserId) : null;
    const roomId = args.roomId ? String(args.roomId) : null;
    const scope = conversationScope(db, args.mode, me.id, withUserId, roomId);
    if (!scope) return { ok: false, error: 'conversation scope required' };

    const cutoff = chatArchiveCutoffMs();
    const limit = Math.max(1, Math.min(500, args.limit ?? 100));

    // Две выборки: окно чата и архив. Одной не хватило бы — архивные сообщения
    // самые старые, и при одном общем лимите до них не дошла бы очередь.
    const liveRows = await db
      .select()
      .from(chatMessages)
      .where(and(scope, gte(chatMessages.createdAt, cutoff)))
      .orderBy(desc(chatMessages.createdAt))
      .limit(CHAT_SEARCH_SCAN_LIMIT);

    const archivedRows =
      args.includeArchived === false
        ? []
        : await db
            .select()
            .from(chatMessages)
            .where(and(scope, lt(chatMessages.createdAt, cutoff)))
            .orderBy(desc(chatMessages.createdAt))
            .limit(CHAT_SEARCH_SCAN_LIMIT);

    const needle = query.toLocaleLowerCase('ru');
    const hits: ChatSearchHit[] = [];
    const scanned = (liveRows as any[]).length + (archivedRows as any[]).length;
    for (const r of [...(archivedRows as any[]), ...(liveRows as any[])]) {
      const body = String(r.bodyText ?? '');
      if (!body.toLocaleLowerCase('ru').includes(needle)) continue;
      hits.push({
        id: String(r.id),
        senderUserId: String(r.senderUserId),
        senderUsername: String(r.senderUsername),
        bodyText: body,
        createdAt: Number(r.createdAt),
        archived: Number(r.createdAt) < cutoff,
      });
      if (hits.length >= limit) break;
    }

    return { ok: true, hits, scanned };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function chatAdminListPair(
  db: BetterSQLite3Database,
  args: { userAId: string; userBId: string; limit?: number },
): Promise<ChatListResult> {
  try {
    const ok = await canAdminViewAllChats(db);
    if (!ok) return { ok: false, error: 'admin only' };

    const userAId = String(args.userAId ?? '').trim();
    const userBId = String(args.userBId ?? '').trim();
    if (!userAId || !userBId) return { ok: false, error: 'userAId/userBId required' };

    const limit = Math.max(1, Math.min(1000, args.limit ?? 300));

    const rows = await db
      .select()
      .from(chatMessages)
      .where(
        and(
          isNull(chatMessages.deletedAt),
          or(
            and(eq(chatMessages.senderUserId, userAId), eq(chatMessages.recipientUserId, userBId)),
            and(eq(chatMessages.senderUserId, userBId), eq(chatMessages.recipientUserId, userAId)),
          ),
        ),
      )
      .orderBy(desc(chatMessages.createdAt))
      .limit(limit);

    rows.reverse();

    const messages: ChatMessageItem[] = rows.map((r: any) => ({
      id: String(r.id),
      senderUserId: String(r.senderUserId),
      senderUsername: String(r.senderUsername),
      recipientUserId: r.recipientUserId == null ? null : String(r.recipientUserId),
      messageType: r.messageType as any,
      bodyText: r.bodyText == null ? null : String(r.bodyText),
      payload: r.payloadJson ? (() => { try { return JSON.parse(String(r.payloadJson)); } catch { return String(r.payloadJson); } })() : null,
      createdAt: Number(r.createdAt),
      updatedAt: Number(r.updatedAt),
    }));

    return { ok: true, messages };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

async function insertMessage(db: BetterSQLite3Database, msg: {
  id: string;
  senderUserId: string;
  senderUsername: string;
  recipientUserId: string | null;
  roomId?: string | null;
  messageType: 'text' | 'file' | 'deep_link' | 'text_notify';
  bodyText: string | null;
  payloadJson: string | null;
  createdAt: number;
  updatedAt: number;
}) {
  await db.insert(chatMessages).values({ ...msg, roomId: msg.roomId ?? null, syncStatus: 'pending', deletedAt: null });
}

/** Комната, если она видна этому пользователю; иначе `null` — «её для него не существует». */
async function loadVisibleRoom(
  db: BetterSQLite3Database,
  me: { id: string; role: string },
  roomId: string,
): Promise<{ id: string; title: string; ownerUserId: string; membersJson: string | null } | null> {
  const rows = await db.select().from(chatRooms).where(eq(chatRooms.id, roomId)).limit(1);
  const row = rows[0] as any;
  if (!row || row.deletedAt != null) return null;
  const room = {
    id: String(row.id),
    title: String(row.title ?? ''),
    ownerUserId: String(row.ownerUserId ?? ''),
    membersJson: row.membersJson == null ? null : String(row.membersJson),
  };
  const isSuperadmin = String(me.role ?? '').toLowerCase() === 'superadmin';
  return canSeeChatRoom(room, me.id, { isSuperadmin }) ? room : null;
}

/**
 * Комнаты, видимые этому пользователю. Сервер и так не отдаёт чужие строки, но проверяем и
 * здесь: реплика могла застать комнату, из которой оператора потом исключили — удалить у него
 * строку сервер не может, он лишь перестаёт её присылать.
 */
export async function chatRoomsList(db: BetterSQLite3Database): Promise<ChatRoomsListResult> {
  try {
    const me = await currentUser(db);
    if (!me) return { ok: false, error: 'auth required' };
    const isSuperadmin = String(me.role ?? '').toLowerCase() === 'superadmin';
    const rows = await db.select().from(chatRooms).where(isNull(chatRooms.deletedAt)).limit(5_000);
    const rooms = (rows as any[])
      .map((r) => ({
        id: String(r.id),
        title: String(r.title ?? ''),
        ownerUserId: String(r.ownerUserId ?? ''),
        membersJson: r.membersJson == null ? null : String(r.membersJson),
      }))
      .filter((room) => canSeeChatRoom(room, me.id, { isSuperadmin }))
      .map((room) => ({
        id: room.id,
        title: room.title,
        ownerUserId: room.ownerUserId,
        memberIds: parseRoomMembers(room.membersJson),
        canEdit: canEditChatRoom(room, me.id, { isSuperadmin }),
      }));
    return { ok: true, rooms };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/** Создать комнату или переписать её название и состав. Правит только создатель. */
export async function chatRoomSave(
  db: BetterSQLite3Database,
  args: { id?: string | null; title: string; memberIds: string[] },
): Promise<ChatRoomSaveResult> {
  try {
    const me = await currentUser(db);
    if (!me) return { ok: false, error: 'auth required' };
    const title = String(args.title ?? '').trim();
    if (!title) return { ok: false, error: 'название комнаты обязательно' };
    // Создатель в списке участников не хранится — он участник по определению; иначе
    // «убрать себя из своей комнаты» стало бы возможным по недосмотру.
    const memberIds = (args.memberIds ?? []).map((x) => String(x ?? '').trim()).filter((x) => x && x !== me.id);
    const ts = nowMs();
    const id = args.id ? String(args.id) : '';

    if (id) {
      const rows = await db.select().from(chatRooms).where(eq(chatRooms.id, id)).limit(1);
      const row = rows[0] as any;
      if (!row || row.deletedAt != null) return { ok: false, error: 'комната не найдена' };
      const isSuperadmin = String(me.role ?? '').toLowerCase() === 'superadmin';
      if (!canEditChatRoom({ ownerUserId: String(row.ownerUserId ?? '') }, me.id, { isSuperadmin })) {
        return { ok: false, error: 'править комнату может только тот, кто её создал' };
      }
      await db
        .update(chatRooms)
        .set({ title, membersJson: serializeRoomMembers(memberIds), updatedAt: ts, syncStatus: 'pending' })
        .where(eq(chatRooms.id, id));
      return { ok: true, id };
    }

    const newId = randomUUID();
    await db.insert(chatRooms).values({
      id: newId,
      ownerUserId: me.id,
      title,
      membersJson: serializeRoomMembers(memberIds),
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'pending',
    });
    return { ok: true, id: newId };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/** Мягко удалить комнату. Переписка остаётся в базе, но комнаты в списке больше нет. */
export async function chatRoomDelete(db: BetterSQLite3Database, args: { id: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const me = await currentUser(db);
    if (!me) return { ok: false, error: 'auth required' };
    const id = String(args.id ?? '').trim();
    if (!id) return { ok: false, error: 'id required' };
    const rows = await db.select().from(chatRooms).where(eq(chatRooms.id, id)).limit(1);
    const row = rows[0] as any;
    if (!row) return { ok: false, error: 'комната не найдена' };
    if (row.deletedAt != null) return { ok: true };
    const isSuperadmin = String(me.role ?? '').toLowerCase() === 'superadmin';
    if (!canEditChatRoom({ ownerUserId: String(row.ownerUserId ?? '') }, me.id, { isSuperadmin })) {
      return { ok: false, error: 'удалить комнату может только тот, кто её создал' };
    }
    const ts = nowMs();
    await db.update(chatRooms).set({ deletedAt: ts, updatedAt: ts, syncStatus: 'pending' }).where(eq(chatRooms.id, id));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function chatSendText(
  db: BetterSQLite3Database,
  args: { recipientUserId?: string | null; roomId?: string | null; text: string },
): Promise<ChatSendResult> {
  try {
    const me = await currentUser(db);
    if (!me) return { ok: false, error: 'auth required' };

    const text = String(args.text ?? '').trim();
    if (!text) return { ok: false, error: 'empty message' };
    const roomId = args.roomId ? String(args.roomId) : null;
    // В комнату пишет только её участник. Сервер проверит это ещё раз при приёме посылки:
    // здесь проверка бережёт от ошибки, там — от намерения.
    if (roomId && !(await loadVisibleRoom(db, me, roomId))) return { ok: false, error: 'нет доступа в комнату' };
    const recipientUserId = roomId ? null : args.recipientUserId ? String(args.recipientUserId) : null;

    const ts = nowMs();
    const id = randomUUID();
    await insertMessage(db, {
      id,
      senderUserId: me.id,
      senderUsername: me.username,
      recipientUserId,
      roomId,
      messageType: 'text',
      bodyText: text,
      payloadJson: null,
      createdAt: ts,
      updatedAt: ts,
    });
    return { ok: true, id };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function chatSendTextEverywhere(
  db: BetterSQLite3Database,
  args: { recipientUserId?: string | null; text: string },
): Promise<ChatSendResult> {
  try {
    const me = await currentUser(db);
    if (!me) return { ok: false, error: 'auth required' };

    const text = String(args.text ?? '').trim();
    if (!text) return { ok: false, error: 'empty message' };
    const recipientUserId = args.recipientUserId ? String(args.recipientUserId) : null;

    const ts = nowMs();
    const id = randomUUID();
    await insertMessage(db, {
      id,
      senderUserId: me.id,
      senderUsername: me.username,
      recipientUserId,
      messageType: 'text_notify',
      bodyText: text,
      payloadJson: null,
      createdAt: ts,
      updatedAt: ts,
    });
    return { ok: true, id };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function chatSendDeepLink(
  db: BetterSQLite3Database,
  // `text` — необязательная подпись к ссылке: одно сообщение несёт и текст, и
  // переход на экран (иначе «Правка программы» слала бы две штуки подряд).
  args: { recipientUserId?: string | null; link: ChatDeepLinkPayload; text?: string | null },
): Promise<ChatSendResult> {
  try {
    const me = await currentUser(db);
    if (!me) return { ok: false, error: 'auth required' };

    const recipientUserId = args.recipientUserId ? String(args.recipientUserId) : null;
    const payloadJson = JSON.stringify(args.link ?? null);
    const bodyText = String(args.text ?? '').trim().slice(0, 4000) || null;
    const ts = nowMs();
    const id = randomUUID();
    await insertMessage(db, {
      id,
      senderUserId: me.id,
      senderUsername: me.username,
      recipientUserId,
      messageType: 'deep_link',
      bodyText,
      payloadJson,
      createdAt: ts,
      updatedAt: ts,
    });
    return { ok: true, id };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function chatDeleteMessage(db: BetterSQLite3Database, args: { messageId: string }): Promise<ChatDeleteResult> {
  try {
    const me = await currentUser(db);
    if (!me) return { ok: false, error: 'auth required' };

    const messageId = String(args.messageId ?? '').trim();
    if (!messageId) return { ok: false, error: 'messageId required' };

    const rows = await db.select().from(chatMessages).where(eq(chatMessages.id, messageId)).limit(1);
    const msg = rows[0] as any;
    if (!msg) return { ok: false, error: 'message not found' };
    if (msg.deletedAt != null) return { ok: true };

    const role = String(me.role ?? '').toLowerCase();
    const isAdmin = role === 'admin' || role === 'superadmin';
    if (!isAdmin && String(msg.senderUserId ?? '') !== me.id) return { ok: false, error: 'not allowed' };

    const ts = nowMs();
    await db.update(chatMessages).set({ deletedAt: ts, updatedAt: ts, syncStatus: 'pending' }).where(eq(chatMessages.id, messageId));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

async function sha256OfFile(filePath: string): Promise<string> {
  const buf = await fsp.readFile(filePath);
  return createHash('sha256').update(buf).digest('hex');
}

export async function chatSendFile(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  args: { recipientUserId?: string | null; path: string; transferId?: string | undefined },
): Promise<ChatSendResult> {
  const transferId = String(args.transferId ?? '').trim();
  const bail = (error: string) => {
    if (transferId) endFileTransfer(transferId, { ok: false, error });
    return { ok: false as const, error } as ChatSendResult;
  };
  try {
    const me = await currentUser(db);
    if (!me) return bail('auth required');

    const filePath = String(args.path ?? '').trim();
    if (!filePath) return bail('path is empty');
    const st = await fsp.stat(filePath);
    if (!st.isFile()) return bail('not a file');
    const size = Number(st.size);
    const max = 20 * 1024 * 1024;
    if (size > max) return bail('file too large (>20MB)');

    const name = safeFilename(basename(filePath));
    const sha256 = await sha256OfFile(filePath);

    // Отправка файла в чат видна оператору: раньше он видел только пустоту до появления
    // сообщения и не мог отличить «висит» от «ещё отправляется».
    const transfer = beginFileTransfer({
      id: transferId || undefined,
      direction: 'upload',
      fileName: name,
      label: 'Отправка файла в чат',
      bytesTotal: null,
    });

    // Always use Yandex init for chat-files (even for small files), so retention cleanup works by folder.
    const initRes = await httpAuthed(
      db,
      apiBaseUrl,
      '/files/yandex/init',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          size,
          sha256,
          mime: null,
          scope: { ownerType: 'chat', ownerId: 'chat-files', category: 'chat-files' },
        }),
      },
      { timeoutMs: 120_000 },
    );
    if (!initRes.ok) {
      endFileTransfer(transfer.id, { ok: false, error: `init HTTP ${initRes.status}` });
      return { ok: false, error: `init HTTP ${initRes.status}` };
    }
    const json = initRes.json as any;
    if (!json?.ok || !json?.file) {
      endFileTransfer(transfer.id, { ok: false, error: 'bad init response' });
      return { ok: false, error: 'bad init response' };
    }
    const uploadUrl = (json.uploadUrl as string | null) ?? null;
    const file = json.file as any;

    if (uploadUrl) {
      const buf = await fsp.readFile(filePath); // <=20MB
      updateFileTransfer(transfer.id, { phase: 'transferring', bytesTotal: size });
      // net.request вместо net.fetch: у него есть getUploadProgress(), а у fetch
      // прогресса отправки нет вовсе (процент был бы выдуманным).
      const r = await putBufferWithProgress(uploadUrl, buf, {
        onProgress: (sent) => updateFileTransfer(transfer.id, { bytesDone: sent, bytesTotal: size }),
        timeoutMs: 300_000,
      });
      if (!r.ok) {
        const t = `yandex PUT HTTP ${r.status}: ${r.text}`.trim();
        endFileTransfer(transfer.id, { ok: false, error: t });
        return { ok: false, error: t };
      }
    }

    updateFileTransfer(transfer.id, { phase: 'finalizing' });
    const recipientUserId = args.recipientUserId ? String(args.recipientUserId) : null;
    const ts = nowMs();
    const id = randomUUID();
    await insertMessage(db, {
      id,
      senderUserId: me.id,
      senderUsername: me.username,
      recipientUserId,
      messageType: 'file',
      bodyText: name,
      payloadJson: JSON.stringify(file),
      createdAt: ts,
      updatedAt: ts,
    });
    endFileTransfer(transfer.id, { ok: true });
    return { ok: true, id, fileId: String(file.id ?? '') };
  } catch (e) {
    if (transferId) endFileTransfer(transferId, { ok: false, error: String(e) });
    return { ok: false, error: String(e) };
  }
}

export async function chatMarkRead(db: BetterSQLite3Database, args: { messageIds: string[] }): Promise<{ ok: true; marked: number } | { ok: false; error: string }> {
  try {
    const me = await currentUser(db);
    if (!me) return { ok: false, error: 'auth required' };

    const ids = (args.messageIds ?? []).map((x) => String(x)).filter(Boolean);
    if (ids.length === 0) return { ok: true, marked: 0 };

    const existing = await db
      .select({ messageId: chatReads.messageId })
      .from(chatReads)
      .where(and(eq(chatReads.userId, me.id), inArray(chatReads.messageId, ids)))
      .limit(50_000);
    const seen = new Set(existing.map((r) => String((r as any).messageId)));

    const ts = nowMs();
    const toInsert = ids.filter((id) => !seen.has(id)).map((messageId) => ({
      id: randomUUID(),
      messageId,
      userId: me.id,
      readAt: ts,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'pending',
    }));

    if (toInsert.length > 0) {
      await db.insert(chatReads).values(toInsert as any);
    }
    return { ok: true, marked: toInsert.length };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function chatUnreadCount(db: BetterSQLite3Database): Promise<ChatUnreadCountResult> {
  try {
    const me = await currentUser(db);
    if (!me) return { ok: false, error: 'auth required' };

    // Берём и свои отправленные: без них у беседы, где ответа ещё не было, не будет времени
    // последнего сообщения, и она провалится в конец списка как «переписки не было».
    const msgs = await db
      .select({
        id: chatMessages.id,
        senderUserId: chatMessages.senderUserId,
        recipientUserId: chatMessages.recipientUserId,
        roomId: chatMessages.roomId,
        createdAt: chatMessages.createdAt,
      })
      .from(chatMessages)
      .where(
        and(
          isNull(chatMessages.deletedAt),
          or(
            isNull(chatMessages.recipientUserId),
            eq(chatMessages.recipientUserId, me.id),
            eq(chatMessages.senderUserId, me.id),
          ),
        ),
      )
      .limit(50_000);

    const ids = (msgs as any[]).map((m) => String(m.id));
    if (ids.length === 0) {
      return {
        ok: true,
        total: 0,
        global: 0,
        byUser: {},
        byRoom: {},
        lastAt: { global: 0, byUser: {}, byRoom: {} },
        firstUnreadAt: { global: 0, byUser: {}, byRoom: {} },
      };
    }

    const reads = await db
      .select({ messageId: chatReads.messageId })
      .from(chatReads)
      .where(and(eq(chatReads.userId, me.id), inArray(chatReads.messageId, ids)))
      .limit(50_000);
    const readSet = new Set(reads.map((r) => String((r as any).messageId)));

    // Правило счёта — одно и общее (`shared/src/domain/chat.ts`): непрочитанным
    // считается сообщение от другого человека без моей отметки о прочтении и не
    // старше отсечки архива. Архивные сообщения колокольчиком не тревожат.
    const counts = computeChatUnreadCounts({
      messages: (msgs as any[]).map((m) => ({
        id: String(m.id),
        senderUserId: String(m.senderUserId),
        recipientUserId: m.recipientUserId == null ? null : String(m.recipientUserId),
        roomId: m.roomId == null ? null : String(m.roomId),
        createdAt: Number(m.createdAt ?? 0) || 0,
      })),
      readMessageIds: readSet,
      meUserId: me.id,
    });

    return {
      ok: true,
      total: counts.total,
      global: counts.global,
      byUser: counts.byUser,
      byRoom: counts.byRoom,
      lastAt: counts.lastAt,
      firstUnreadAt: counts.firstUnreadAt,
    };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function chatExport(db: BetterSQLite3Database, apiBaseUrl: string, args: { startMs: number; endMs: number }): Promise<ChatExportResult> {
  try {
    const r = await httpAuthed(db, apiBaseUrl, `/chat/export?startMs=${encodeURIComponent(args.startMs)}&endMs=${encodeURIComponent(args.endMs)}`, { method: 'GET' }, { timeoutMs: 120_000 });
    if (!r.ok) return { ok: false, error: `HTTP ${r.status}` };
    const j = r.json as any;
    if (!j?.ok || typeof j.text !== 'string') return { ok: false, error: 'bad response' };

    const suggested = `chat_export_${new Date(args.startMs).toISOString().slice(0, 10)}_${new Date(args.endMs).toISOString().slice(0, 10)}.txt`;
    const saveParent = BrowserWindow.getFocusedWindow();
    const saveOpts = {
      title: 'Экспорт чатов',
      defaultPath: app.getPath('downloads') + '/' + suggested,
      filters: [{ name: 'Text', extensions: ['txt'] }],
    };
    const save = saveParent ? await dialog.showSaveDialog(saveParent, saveOpts) : await dialog.showSaveDialog(saveOpts);
    if (save.canceled || !save.filePath) return { ok: false, error: 'cancelled' };
    await fsp.writeFile(save.filePath, String(j.text), 'utf8');
    return { ok: true, path: save.filePath };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

