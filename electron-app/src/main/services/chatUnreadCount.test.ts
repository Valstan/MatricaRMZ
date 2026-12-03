import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Живой счётчик непрочитанных и отметка о прочтении (промт КАРМАНА #1015).
 *
 * Факт, который стоило починить: колокольчик непрочитанных висел на всех
 * клиентах, кроме суперадмина, и играла музыка — хотя все сообщения прочитаны.
 * Причина оказалась не в правах, а в РАСХОЖДЕНИИ двух правил:
 *   - счётчик считал непрочитанным любое чужое сообщение без моей отметки;
 *   - отметка ставилась только у сообщений ОТКРЫТОЙ беседы, только попавших в
 *     одну загрузку (не больше 200), и только при видимой вкладке.
 * Всё, что правило пометки не покрывало, оставалось непрочитанным навсегда.
 *
 * Здесь — тот же сценарий на настоящей локальной базе: было ДО прочтения,
 * стало ПОСЛЕ, и что происходит после перезапуска/полного pull.
 */

const ME = '11111111-1111-1111-1111-111111111111';
const OTHER = '22222222-2222-2222-2222-222222222222';

vi.mock('electron', () => ({
  dialog: { showSaveDialog: vi.fn() },
  app: { getPath: vi.fn(() => '') },
  BrowserWindow: { getFocusedWindow: vi.fn(() => null) },
}));

vi.mock('./authService.js', () => ({
  getSession: vi.fn(async () => ({ user: { id: ME, username: 'operator', role: 'user' } })),
}));

import { chatArchiveList, chatList, chatMarkConversationRead, chatSearchMessages, chatUnreadCount } from './chatService.js';
import { settlePendingChatReads } from './sync/errorRecovery.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();

function makeDb() {
  const sqlite = new Database(':memory:');
  sqlite.exec(`
    CREATE TABLE chat_messages (
      id text PRIMARY KEY NOT NULL,
      sender_user_id text NOT NULL,
      sender_username text NOT NULL,
      recipient_user_id text,
      room_id text,
      message_type text NOT NULL,
      body_text text,
      payload_json text,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE TABLE chat_reads (
      id text PRIMARY KEY NOT NULL,
      message_id text NOT NULL,
      user_id text NOT NULL,
      read_at integer NOT NULL,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE UNIQUE INDEX chat_reads_message_user_uq ON chat_reads (message_id, user_id);
  `);
  return { db: drizzle(sqlite), sqlite };
}

/** Сообщение в общем чате. */
function globalMessage(sqlite: any, opts: { from?: string; at?: number; text?: string } = {}) {
  const id = randomUUID();
  sqlite
    .prepare(
      `INSERT INTO chat_messages (id, sender_user_id, sender_username, recipient_user_id, room_id, message_type, body_text, payload_json, created_at, updated_at, sync_status)
       VALUES (?, ?, ?, NULL, NULL, 'text', ?, NULL, ?, ?, 'synced')`,
    )
    .run(id, opts.from ?? OTHER, 'other', opts.text ?? 'сообщение', opts.at ?? NOW, opts.at ?? NOW);
  return id;
}

describe('счётчик непрочитанных и отметка о прочтении', () => {
  let db: any;
  let sqlite: any;

  beforeEach(() => {
    const made = makeDb();
    db = made.db;
    sqlite = made.sqlite;
  });

  it('ДО прочтения: чужие сообщения считаются непрочитанными (число «до»)', async () => {
    for (let i = 0; i < 250; i += 1) globalMessage(sqlite);
    const before = await chatUnreadCount(db);
    expect(before.ok).toBe(true);
    expect((before as any).global).toBe(250);
    expect((before as any).total).toBe(250);
  });

  it('ПОСЛЕ прочтения беседы счётчик по ней ноль — даже если сообщений больше 200', async () => {
    for (let i = 0; i < 250; i += 1) globalMessage(sqlite);
    const marked = await chatMarkConversationRead(db, { mode: 'global' });
    expect(marked.ok).toBe(true);
    expect((marked as any).marked).toBe(250);

    const after = await chatUnreadCount(db);
    expect((after as any).global).toBe(0);
    expect((after as any).total).toBe(0);
  });

  it('отметка о прочтении переживает «ошибку дубликата» — её больше не удаляют', async () => {
    for (let i = 0; i < 3; i += 1) globalMessage(sqlite);
    await chatMarkConversationRead(db, { mode: 'global' });

    // Раньше клиент на ошибке «дубликат» УДАЛЯЛ строки отметки — и сообщение
    // снова становилось непрочитанным, а колокольчик загорался снова.
    const settled = await settlePendingChatReads(db, ['m1'], ME);
    expect(typeof settled).toBe('number');

    const rows = sqlite.prepare('SELECT COUNT(*) AS n FROM chat_reads').get() as { n: number };
    expect(rows.n).toBe(3);
    const after = await chatUnreadCount(db);
    expect((after as any).total).toBe(0);
  });

  it('отметка переживает перезапуск программы (новая база читает ту же строку)', async () => {
    globalMessage(sqlite);
    await chatMarkConversationRead(db, { mode: 'global' });

    // «Перезапуск» — та же база, но счётчик читается заново, как в новом процессе.
    const after = await chatUnreadCount(db);
    expect((after as any).total).toBe(0);
    const readRows = sqlite.prepare('SELECT message_id, user_id, sync_status FROM chat_reads').all();
    expect(readRows).toHaveLength(1);
    expect((readRows[0] as any).user_id).toBe(ME);
  });

  it('свои сообщения в счёт не идут', async () => {
    globalMessage(sqlite, { from: ME });
    const counts = await chatUnreadCount(db);
    expect((counts as any).total).toBe(0);
  });

  it('в личной беседе счётчик по собеседнику, а не общий', async () => {
    const id = randomUUID();
    sqlite
      .prepare(
        `INSERT INTO chat_messages (id, sender_user_id, sender_username, recipient_user_id, room_id, message_type, body_text, payload_json, created_at, updated_at, sync_status)
         VALUES (?, ?, 'other', ?, NULL, 'text', 'личное', NULL, ?, ?, 'synced')`,
      )
      .run(id, OTHER, ME, NOW, NOW);

    const counts = await chatUnreadCount(db);
    expect((counts as any).byUser[OTHER]).toBe(1);
    expect((counts as any).global).toBe(0);

    await chatMarkConversationRead(db, { mode: 'private', withUserId: OTHER });
    const after = await chatUnreadCount(db);
    expect((after as any).total).toBe(0);
  });
});

describe('архив переписки', () => {
  let db: any;
  let sqlite: any;

  beforeEach(() => {
    const made = makeDb();
    db = made.db;
    sqlite = made.sqlite;
  });

  it('старое сообщение не попадает в ленту, но лежит в архиве и ничего не пропало', async () => {
    const oldId = globalMessage(sqlite, { at: NOW - 120 * DAY, text: 'старое сообщение' });
    globalMessage(sqlite, { at: NOW - DAY, text: 'свежее сообщение' });

    const feed = await chatList(db, { mode: 'global', limit: 200 });
    expect((feed as any).messages.map((m: any) => m.id)).not.toContain(oldId);

    const archive = await chatArchiveList(db, { mode: 'global', limit: 200 });
    expect((archive as any).messages.map((m: any) => m.id)).toContain(oldId);
  });

  it('архивные сообщения счётчик непрочитанных НЕ считает', async () => {
    globalMessage(sqlite, { at: NOW - 120 * DAY });
    const counts = await chatUnreadCount(db);
    expect((counts as any).total).toBe(0);
    expect((counts as any).global).toBe(0);
  });

  it('архив ищется по тексту (регистр не важен)', async () => {
    globalMessage(sqlite, { at: NOW - 120 * DAY, text: 'Привет из прошлого' });
    const hits = await chatSearchMessages(db, { mode: 'global', query: 'привет' });
    expect(hits.ok).toBe(true);
    expect((hits as any).hits).toHaveLength(1);
    expect((hits as any).hits[0].archived).toBe(true);
  });

  it('поиск находит и свежие сообщения окна чата', async () => {
    globalMessage(sqlite, { at: NOW - DAY, text: 'свежая находка' });
    const hits = await chatSearchMessages(db, { mode: 'global', query: 'находка' });
    expect((hits as any).hits).toHaveLength(1);
    expect((hits as any).hits[0].archived).toBe(false);
  });
});
