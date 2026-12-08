/**
 * Per-user privacy filtering for sync pull paths (chat / notes).
 *
 * Chat messages, chat reads, notes and note-shares are private: a user may only
 * pull rows they own / participate in (plus broadcast chats and notes shared
 * with them). The incremental path (`pullChangesSince`) enforces this at the SQL
 * level; the cold-snapshot (`/state/snapshot`) and ad-hoc (`/state/query`) paths
 * post-filter the fetched rows with `makePrivacyRowFilter` so all three pull
 * surfaces are consistent. (security-hardening-2026-06 H1-A — snapshot/query gap)
 *
 * Четвёртая поверхность — история правок одного объекта (`/ledger/row-history`):
 * гейт стоял только на трёх соседних, и историю можно было обойти (аудит
 * 2026-11-29, F-D04). Здесь предмет фильтра — ВЕРСИЯ строки (payload журнала),
 * а не текущая строка таблицы: `makePrivacyHistoryFilter`.
 *
 * `user_presence` is intentionally NOT private — it is a shared online indicator,
 * broadcast on every path including `/state/changes`.
 */
import { and, eq, gte, inArray, isNull, or, sql } from 'drizzle-orm';

import { SyncTableName, canSeeChatRoom } from '@matricarmz/shared';

import { db } from '../../database/db.js';
import { chatMessages, chatRooms, notes, noteShares } from '../../database/schema.js';

/** Privacy-sensitive table names that need per-user filtering. */
export const PRIVACY_TABLES = new Set<string>([
  SyncTableName.ChatMessages,
  SyncTableName.ChatReads,
  SyncTableName.ChatRooms,
  SyncTableName.Notes,
  SyncTableName.NoteShares,
  SyncTableName.CardDrafts,
  SyncTableName.AiChatRequests,
  // Журнал действий. Раньше он был «только для админов» целиком (см.
  // pullReadFilter.ts), из-за чего операторский клиент никогда не получал свои
  // журнальные строки обратно: потерянный ответ push'а оставлял строку в очереди
  // навсегда. Решение владельца 26.11.2026: оператор видит СВОИ строки (по
  // `actor` = свой логин), админ — по-прежнему все.
  SyncTableName.AuditLog,
]);

export function isPrivacyTable(table: string): boolean {
  return PRIVACY_TABLES.has(table);
}

/** SQL visibility predicate for the incremental PG query (drizzle columns). */
export function privacyFilterForTable(
  tableName: string,
  pgTable: any,
  actorId: string,
  actorIsPending: boolean,
  actorUsername?: string | null,
): any | undefined {
  switch (tableName) {
    case SyncTableName.ChatMessages: {
      const conditions: any[] = [eq(pgTable.senderUserId, actorId), eq(pgTable.recipientUserId, actorId)];
      if (!actorIsPending) {
        // Общий чат — это отсутствие ОБОИХ адресов. Без проверки room_id сообщения комнат
        // (у них адресата-человека нет) утекли бы всем как широковещательные.
        conditions.push(and(isNull(pgTable.recipientUserId), isNull(pgTable.roomId)));
        conditions.push(
          inArray(
            pgTable.roomId,
            db
              .select({ id: chatRooms.id })
              .from(chatRooms)
              .where(or(eq(chatRooms.ownerUserId, actorId), sql`${chatRooms.membersJson} LIKE ${'%' + actorId + '%'}`)),
          ),
        );
      }
      return or(...conditions);
    }
    case SyncTableName.ChatRooms: {
      if (actorIsPending) return sql`false`;
      // Не приглашённый не видит комнату ВОВСЕ — ни переписки, ни названия. Список участников
      // лежит JSON-строкой, поэтому грубый LIKE отбирает кандидатов в SQL, а точную
      // принадлежность досчитывает построчный фильтр ниже (общий с snapshot-путём).
      return or(eq(pgTable.ownerUserId, actorId), sql`${pgTable.membersJson} LIKE ${'%' + actorId + '%'}`);
    }
    case SyncTableName.ChatReads:
      // Свои отметки — и отметки читателей МОИХ сообщений (владелец 08.12.2026:
      // «мне нужно знать именно „прочитано“, когда я отсылаю сообщение… прочитано во
      // столько-то»). Раньше вторую половину видел только администратор (ему
      // доставались ВСЕ строки `chat_reads`), и это была та же асимметрия, что и с
      // колокольчиком: у суперадмина статус был, у остальных — нет.
      return or(
        eq(pgTable.userId, actorId),
        inArray(
          pgTable.messageId,
          db.select({ id: chatMessages.id }).from(chatMessages).where(eq(chatMessages.senderUserId, actorId)),
        ),
      );
    case SyncTableName.Notes:
      return eq(pgTable.ownerUserId, actorId);
    case SyncTableName.NoteShares:
      return eq(pgTable.recipientUserId, actorId);
    case SyncTableName.CardDrafts:
      return eq(pgTable.ownerUserId, actorId);
    case SyncTableName.AiChatRequests:
      return eq(pgTable.userId, actorId);
    case SyncTableName.AuditLog: {
      // Журнал принадлежит автору по логину (`actor`), а не по id сотрудника.
      // Логина нет — строк не видно (пустой результат, а не «все»).
      if (actorIsPending) return sql`false`;
      const username = String(actorUsername ?? '').trim();
      if (!username) return sql`false`;
      return eq(pgTable.actor, username);
    }
    default:
      return undefined;
  }
}

/** Note IDs shared WITH the actor (so notes shared with them are included). */
export async function getSharedNoteIds(actorId: string): Promise<Set<string>> {
  const rows = await db
    .select({ noteId: noteShares.noteId })
    .from(noteShares)
    .where(and(eq(noteShares.recipientUserId, actorId), isNull(noteShares.deletedAt), eq(noteShares.hidden, false)))
    .limit(50_000);
  return new Set(rows.map((r) => String(r.noteId)));
}

/**
 * Мои сообщения — чтобы видеть отметки читателей своих сообщений («прочитано в
 * HH:MM», владелец 08.12.2026).
 *
 * Окно ограничено окном чата (90 дней): всё, что старше, в ленте не показывается и
 * статуса прочтения не несёт — держать в памяти всю историю переписки не нужно.
 */
export async function getOwnChatMessageIds(actorId: string): Promise<Set<string>> {
  const sinceMs = Date.now() - 90 * 24 * 60 * 60 * 1000;
  const rows = await db
    .select({ id: chatMessages.id })
    .from(chatMessages)
    .where(and(eq(chatMessages.senderUserId, actorId), gte(chatMessages.createdAt, sinceMs)))
    .limit(50_000);
  return new Set(rows.map((r) => String(r.id)));
}

/**
 * Ограничение для админа, который НЕ суперадминистратор: всё, кроме чужих комнат. Отдельная
 * функция, потому что на SQL-пути админ обычно фильтр не получает вовсе.
 */
export function adminRoomFilterForTable(tableName: string, pgTable: any, actorId: string): any | undefined {
  if (tableName === SyncTableName.ChatRooms) {
    return or(eq(pgTable.ownerUserId, actorId), sql`${pgTable.membersJson} LIKE ${'%' + actorId + '%'}`);
  }
  if (tableName === SyncTableName.ChatMessages) {
    return or(
      isNull(pgTable.roomId),
      inArray(
        pgTable.roomId,
        db
          .select({ id: chatRooms.id })
          .from(chatRooms)
          .where(or(eq(chatRooms.ownerUserId, actorId), sql`${chatRooms.membersJson} LIKE ${'%' + actorId + '%'}`)),
      ),
    );
  }
  return undefined;
}

/**
 * Комнаты, видимые этому пользователю. Точную принадлежность считает общий доменный
 * предикат: SQL-фильтр отбирает по подстроке, а «участник ли он на самом деле» решается
 * здесь — иначе идентификатор, случайно оказавшийся подстрокой чужого, открыл бы комнату.
 */
export async function getVisibleChatRoomIds(actorId: string): Promise<Set<string>> {
  const rows = await db
    .select({ id: chatRooms.id, ownerUserId: chatRooms.ownerUserId, membersJson: chatRooms.membersJson })
    .from(chatRooms)
    .where(isNull(chatRooms.deletedAt))
    .limit(50_000);
  const out = new Set<string>();
  for (const r of rows) {
    if (canSeeChatRoom({ ownerUserId: String(r.ownerUserId ?? ''), membersJson: r.membersJson }, actorId)) {
      out.add(String(r.id));
    }
  }
  return out;
}

/** Note IDs OWNED by the actor (so shares of their own notes are included). */
export async function getOwnedNoteIds(actorId: string): Promise<Set<string>> {
  const rows = await db
    .select({ id: notes.id })
    .from(notes)
    .where(and(eq(notes.ownerUserId, actorId), isNull(notes.deletedAt)))
    .limit(50_000);
  return new Set(rows.map((r) => String(r.id)));
}

export type PrivacyActor = {
  id: string;
  isAdmin: boolean;
  isPending: boolean;
  isSuperadmin?: boolean;
  username?: string | null;
};
export type PrivacyCtx = {
  sharedNoteIds: Set<string>;
  ownedNoteIds: Set<string>;
  visibleRoomIds: Set<string>;
  /** Мои сообщения: по ним видны отметки читателей («прочитано в HH:MM»). */
  ownMessageIds?: Set<string> | undefined;
};

/**
 * Наборы приватности для актора по таблице — те же, что на /state/snapshot и /state/changes.
 * Грузим только нужное: комнаты — для чата, разделяемые заметки — для заметок,
 * свои заметки — для разделений заметок.
 */
export async function buildPrivacyContext(actorId: string, table: string): Promise<PrivacyCtx> {
  const sharedNoteIds = table === SyncTableName.Notes ? await getSharedNoteIds(actorId) : new Set<string>();
  const ownedNoteIds = table === SyncTableName.NoteShares ? await getOwnedNoteIds(actorId) : new Set<string>();
  const visibleRoomIds =
    table === SyncTableName.ChatRooms || table === SyncTableName.ChatMessages
      ? await getVisibleChatRoomIds(actorId)
      : new Set<string>();
  const ownMessageIds = table === SyncTableName.ChatReads ? await getOwnChatMessageIds(actorId) : undefined;
  return { sharedNoteIds, ownedNoteIds, visibleRoomIds, ownMessageIds };
}

/**
 * Row-level visibility predicate over the sync-row (snake_case) shape, for the
 * snapshot / query paths that fetch rows then post-filter. Mirrors the SQL
 * predicate above. Admins see everything; pending users see no private rows.
 */
export function makePrivacyRowFilter(
  actor: PrivacyActor,
  ctx: PrivacyCtx,
): (table: string, row: Record<string, unknown>) => boolean {
  return (table, row) => {
    if (!isPrivacyTable(table)) return true;
    if (actor.isAdmin) {
      // Комнаты — единственное исключение из админского обзора: владелец 08.09.2026 назвал
      // допущенными только участников и суперадминистратора. Прочая переписка админам
      // видна по-прежнему (это давнее правило, комнаты его не меняют).
      if (actor.isSuperadmin === true) return true;
      if (table === SyncTableName.ChatRooms) return ctx.visibleRoomIds.has(String(row['id'] ?? ''));
      if (table === SyncTableName.ChatMessages) {
        const roomId = String(row['room_id'] ?? '');
        if (roomId) return ctx.visibleRoomIds.has(roomId);
      }
      return true;
    }
    if (actor.isPending) return false;
    switch (table) {
      case SyncTableName.ChatMessages: {
        const sender = String(row['sender_user_id'] ?? '');
        const recipient = row['recipient_user_id'];
        const roomId = String(row['room_id'] ?? '');
        if (roomId) return ctx.visibleRoomIds.has(roomId);
        if (sender === actor.id) return true;
        if (String(recipient ?? '') === actor.id) return true;
        return recipient === null || recipient === undefined; // broadcast (общий чат)
      }
      case SyncTableName.ChatRooms:
        return ctx.visibleRoomIds.has(String(row['id'] ?? ''));
      case SyncTableName.ChatReads:
        // Своя отметка — и отметка читателя МОЕГО сообщения (владелец 08.12.2026:
        // «прочитано во столько-то» у отправленного мной сообщения). Раньше вторую
        // половину видел только администратор — отсюда и было «у суперадмина есть, у
        // остальных нет».
        if (String(row['user_id'] ?? '') === actor.id) return true;
        return ctx.ownMessageIds?.has(String(row['message_id'] ?? '')) === true;
      case SyncTableName.Notes:
        return String(row['owner_user_id'] ?? '') === actor.id || ctx.sharedNoteIds.has(String(row['id'] ?? ''));
      case SyncTableName.NoteShares:
        return String(row['recipient_user_id'] ?? '') === actor.id || ctx.ownedNoteIds.has(String(row['note_id'] ?? ''));
      case SyncTableName.CardDrafts:
        return String(row['owner_user_id'] ?? '') === actor.id;
      case SyncTableName.AiChatRequests:
        return String(row['user_id'] ?? '') === actor.id;
      case SyncTableName.AuditLog: {
        // Журнал — по логину автора (см. решение владельца 26.11.2026).
        const username = String(actor.username ?? '').trim();
        if (!username) return false;
        return String(row['actor'] ?? '') === username;
      }
      default:
        return true;
    }
  };
}

/**
 * Поля-владельцы, без которых версия строки не доказывает свою видимость.
 *
 * Версия в журнале — это payload синхронизации: snake_case-строка ровно той же формы,
 * что и обычная выдача, поэтому предикат видимости работает «из коробки». Исключение —
 * тумстоун: удаление, записанное без payload, несёт только `id`/`deleted_at`/`updated_at`/
 * `last_server_seq`. Владельца по такой версии не установить — доказать видимость нечем,
 * поэтому оператору она не отдаётся (а администратору отдаётся: он и так видит всё, кроме
 * чужих комнат — правило владельца 08.09.2026).
 */
const HISTORY_DISCRIMINATORS: Record<string, readonly string[]> = {
  [SyncTableName.ChatMessages]: ['sender_user_id'],
  [SyncTableName.ChatRooms]: ['owner_user_id'],
  [SyncTableName.ChatReads]: ['user_id'],
  [SyncTableName.Notes]: ['owner_user_id'],
  [SyncTableName.NoteShares]: ['note_id', 'recipient_user_id'],
  [SyncTableName.CardDrafts]: ['owner_user_id'],
  [SyncTableName.AiChatRequests]: ['user_id'],
  [SyncTableName.AuditLog]: ['actor'],
};

/** Есть ли в версии поля, по которым вообще определяется её видимость. */
export function hasPrivacyDiscriminators(table: string, row: Record<string, unknown>): boolean {
  const fields = HISTORY_DISCRIMINATORS[table];
  if (!fields) return true;
  return fields.every((f) => row[f] !== undefined && row[f] !== null);
}

/**
 * Построчный гейт приватности для ИСТОРИИ строки (/ledger/row-history).
 *
 * Отличие от обычной выдачи — предмет фильтра: ВЕРСИЯ строки (payload журнала), а не
 * текущая строка таблицы. Правило то же, что у /state/snapshot и /state/changes
 * (`makePrivacyRowFilter`), поэтому администратор и суперадмин видят ровно то же, что
 * видят в синхронизации, а оператор — только свои и общие строки.
 *
 * Версия-тумстоун (поля-владельцы отсутствуют) оператору не отдаётся: нечем доказать,
 * что строка его. Администратору отдаётся — иначе гейт админских комнат (08.09.2026)
 * обошёл бы его ровно на версиях-удалениях.
 */
export function makePrivacyHistoryFilter(
  actor: PrivacyActor,
  ctx: PrivacyCtx,
): (table: string, version: Record<string, unknown>) => boolean {
  const base = makePrivacyRowFilter(actor, ctx);
  return (table, version) => {
    if (!isPrivacyTable(table)) return true;
    if (actor.isPending) return false;
    if (!base(table, version)) return false;
    if (actor.isAdmin) return true;
    return hasPrivacyDiscriminators(table, version);
  };
}
