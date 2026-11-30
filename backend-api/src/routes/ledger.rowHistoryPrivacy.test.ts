/**
 * F-D04 (аудит 2026-11-29): `/ledger/row-history` — третья pull-поверхность, на которой
 * не стоял построчный гейт приватности. Оператор с обычным правом синка получал
 * содержимое чужой строки чата, чужой заметки и чужой строки журнала.
 *
 * Тест на МАРШРУТ (не только на фильтр): подменяются только чтение журнала и база —
 * сами правила видимости настоящие (`makePrivacyRowFilter` / `makePrivacyHistoryFilter`
 * и наборы `getSharedNoteIds` / `getOwnedNoteIds` / `getVisibleChatRoomIds` из
 * `syncPrivacy.ts`).
 *
 * Что проверяем:
 *  - чужая строка чата / заметки / журнала оператору не отдаётся;
 *  - свои и общие строки отдаются;
 *  - администратор и суперадмин видят всё, как и раньше;
 *  - pending не видит ничего;
 *  - маршрут остаётся рабочим (200, версии своих строк приходят).
 */
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  /** Версии журнала по таблицам: table → список версий. */
  versions: {} as Record<string, unknown[]>,
  /** Строки таблиц, из которых берутся наборы приватности (подмена БД). */
  dbRows: {
    chatRooms: [] as Array<{ id: string; ownerUserId: string; membersJson: string }>,
    notes: [] as Array<{ id: string }>,
    noteShares: [] as Array<{ noteId: string }>,
  },
  actor: null as { id: string; role: string; username: string } | null,
}));

// База — подмена: отдаём заранее заданные строки. Наборы приватности читаются
// настоящими функциями из syncPrivacy.ts, поэтому видно, что маршрут берёт нужный набор.
vi.mock('../database/db.js', async () => {
  const { chatRooms, notes, noteShares } = await import('../database/schema.js');
  const tableKeys = new Map<unknown, string>([
    [chatRooms, 'chatRooms'],
    [notes, 'notes'],
    [noteShares, 'noteShares'],
  ]);
  return {
    db: {
      select: () => {
        let key = '';
        const q = {
          from: (t: unknown) => {
            key = tableKeys.get(t) ?? '';
            return q;
          },
          where: () => q,
          orderBy: () => q,
          limit: () => Promise.resolve(h.dbRows[key as keyof typeof h.dbRows] ?? []),
        };
        return q;
      },
    },
    pool: {},
  };
});

// Журнал: подменяем чтение; правила видимости остаются настоящие.
vi.mock('../services/rowHistoryService.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/rowHistoryService.js')>();
  return { ...actual, listRowHistory: vi.fn(async (table: string) => h.versions[table] ?? []) };
});

// Креды/PII-фильтр — не предмет этого теста (своя поверхность, покрыта отдельно).
vi.mock('../services/sync/pullReadFilter.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/sync/pullReadFilter.js')>();
  return { ...actual, makePullReadFilter: vi.fn(async () => () => true) };
});

const { ledgerRouter } = await import('./ledger.js');

const ROW_ID = '11111111-1111-4111-8111-111111111111';
const NOTE_ID = '33333333-3333-4333-8333-333333333333';
const SHARED_NOTE_ID = '44444444-4444-4444-8444-444444444444';
const OWNED_NOTE_ID = '55555555-5555-4555-8555-555555555555';

const OPERATOR = { id: 'u-op', role: 'operator', username: 'oper' };
const ADMIN = { id: 'u-admin', role: 'admin', username: 'admin1' };
const SUPERADMIN = { id: 'u-root', role: 'superadmin', username: 'valstan' };
const PENDING = { id: 'u-new', role: 'pending', username: 'newbie' };

/** Версия журнала: полный payload строки на момент правки. */
function version(seq: number, row: Record<string, unknown>, actorUsername = 'oper'): Record<string, unknown> {
  return {
    seq,
    op: 'upsert',
    ts: 1_700_000_000_000 + seq,
    actor_user_id: 'u-op',
    actor_username: actorUsername,
    changed_keys: Object.keys(row),
    row,
  };
}

function app(): express.Express {
  const a = express();
  a.use((req, _res, next) => {
    (req as unknown as { user: unknown }).user = h.actor;
    next();
  });
  a.use('/ledger', ledgerRouter);
  return a;
}

async function history(
  table: string,
  rowId = ROW_ID,
): Promise<{ status: number; body: { ok: boolean; versions: Array<{ row: Record<string, unknown> }> } }> {
  const res = await request(app()).get(`/ledger/row-history?table=${table}&row_id=${rowId}`);
  return { status: res.status, body: res.body };
}

beforeEach(() => {
  h.versions = {};
  h.dbRows.chatRooms = [{ id: 'room-mine', ownerUserId: 'u-op', membersJson: '["u-colleague"]' }];
  h.dbRows.notes = [{ id: OWNED_NOTE_ID }];
  h.dbRows.noteShares = [{ noteId: SHARED_NOTE_ID }];
  h.actor = null;
});

describe('F-D04: /ledger/row-history — чужая строка оператору не отдаётся', () => {
  it('личное сообщение другому человеку не отдаётся', async () => {
    h.actor = OPERATOR;
    h.versions = {
      chat_messages: [
        version(1, {
          id: ROW_ID,
          sender_user_id: 'u-other',
          recipient_user_id: 'u-third',
          room_id: null,
          body_text: 'чужая переписка',
        }),
      ],
    };
    const res = await history('chat_messages');
    expect(res.status).toBe(200);
    expect(res.body.versions).toHaveLength(0);
    expect(JSON.stringify(res.body)).not.toContain('чужая переписка');
  });

  it('сообщение в комнате, где оператора нет, не отдаётся', async () => {
    h.actor = OPERATOR;
    h.versions = {
      chat_messages: [
        version(1, {
          id: ROW_ID,
          sender_user_id: 'u-other',
          recipient_user_id: null,
          room_id: 'room-foreign',
          body_text: 'переписка в чужой комнате',
        }),
      ],
    };
    const res = await history('chat_messages');
    expect(res.status).toBe(200);
    expect(res.body.versions).toHaveLength(0);
  });

  it('чужая заметка не отдаётся', async () => {
    h.actor = OPERATOR;
    h.versions = {
      notes: [
        version(1, {
          id: NOTE_ID,
          owner_user_id: 'u-other',
          title: 'чужая заметка',
          body_json: '{"text":"секрет"}',
        }),
      ],
    };
    const res = await history('notes');
    expect(res.status).toBe(200);
    expect(res.body.versions).toHaveLength(0);
    expect(JSON.stringify(res.body)).not.toContain('секрет');
  });

  it('чужая строка журнала не отдаётся', async () => {
    h.actor = OPERATOR;
    h.versions = {
      audit_log: [
        version(1, {
          id: ROW_ID,
          actor: 'other-login',
          action: 'update',
          entity_id: null,
          table_name: 'entities',
        }),
      ],
    };
    const res = await history('audit_log');
    expect(res.status).toBe(200);
    expect(res.body.versions).toHaveLength(0);
  });

  it('чужое разделение своей заметки не отдаётся', async () => {
    h.actor = OPERATOR;
    h.versions = {
      note_shares: [
        version(1, {
          id: ROW_ID,
          note_id: NOTE_ID,
          recipient_user_id: 'u-other',
          hidden: false,
        }),
      ],
    };
    const res = await history('note_shares');
    expect(res.status).toBe(200);
    expect(res.body.versions).toHaveLength(0);
  });
});

describe('F-D04: /ledger/row-history — свои и общие строки отдаются', () => {
  it('своё отправленное сообщение приходит', async () => {
    h.actor = OPERATOR;
    h.versions = {
      chat_messages: [
        version(1, {
          id: ROW_ID,
          sender_user_id: 'u-op',
          recipient_user_id: 'u-other',
          room_id: null,
          body_text: 'моё сообщение',
        }),
      ],
    };
    const res = await history('chat_messages');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.versions).toHaveLength(1);
    expect(res.body.versions[0]!.row['body_text']).toBe('моё сообщение');
  });

  it('общий чат (broadcast) приходит', async () => {
    h.actor = OPERATOR;
    h.versions = {
      chat_messages: [
        version(1, {
          id: ROW_ID,
          sender_user_id: 'u-other',
          recipient_user_id: null,
          room_id: null,
          body_text: 'общее объявление',
        }),
      ],
    };
    const res = await history('chat_messages');
    expect(res.status).toBe(200);
    expect(res.body.versions).toHaveLength(1);
  });

  it('сообщение в своей комнате приходит', async () => {
    h.actor = OPERATOR;
    h.versions = {
      chat_messages: [
        version(1, {
          id: ROW_ID,
          sender_user_id: 'u-other',
          recipient_user_id: null,
          room_id: 'room-mine',
          body_text: 'в моей комнате',
        }),
      ],
    };
    const res = await history('chat_messages');
    expect(res.status).toBe(200);
    expect(res.body.versions).toHaveLength(1);
  });

  it('своя заметка приходит', async () => {
    h.actor = OPERATOR;
    h.versions = {
      notes: [
        version(1, {
          id: NOTE_ID,
          owner_user_id: 'u-op',
          title: 'моя заметка',
        }),
      ],
    };
    const res = await history('notes');
    expect(res.status).toBe(200);
    expect(res.body.versions).toHaveLength(1);
  });

  it('заметка, поделённая со мной, приходит', async () => {
    h.actor = OPERATOR;
    h.versions = {
      notes: [
        version(1, {
          id: SHARED_NOTE_ID,
          owner_user_id: 'u-other',
          title: 'поделились со мной',
        }),
      ],
    };
    const res = await history('notes');
    expect(res.status).toBe(200);
    expect(res.body.versions).toHaveLength(1);
  });

  it('своя строка журнала приходит (по логину, решение владельца 26.11.2026)', async () => {
    h.actor = OPERATOR;
    h.versions = {
      audit_log: [
        version(1, {
          id: ROW_ID,
          actor: 'oper',
          action: 'update',
          entity_id: null,
          table_name: 'entities',
        }),
      ],
    };
    const res = await history('audit_log');
    expect(res.status).toBe(200);
    expect(res.body.versions).toHaveLength(1);
  });

  it('разделение своей заметки приходит', async () => {
    h.actor = OPERATOR;
    h.versions = {
      note_shares: [
        version(1, {
          id: ROW_ID,
          note_id: OWNED_NOTE_ID,
          recipient_user_id: 'u-other',
          hidden: false,
        }),
      ],
    };
    const res = await history('note_shares');
    expect(res.status).toBe(200);
    expect(res.body.versions).toHaveLength(1);
  });
});

describe('F-D04: /ledger/row-history — администратор и суперадмин видят всё', () => {
  it('администратор видит чужую заметку и чужую строку журнала', async () => {
    h.actor = ADMIN;
    h.versions = {
      notes: [
        version(1, {
          id: NOTE_ID,
          owner_user_id: 'u-other',
          title: 'чужая заметка',
        }),
      ],
      audit_log: [
        version(2, {
          id: ROW_ID,
          actor: 'other-login',
          action: 'update',
          entity_id: null,
          table_name: 'entities',
        }),
      ],
    };
    const notes = await history('notes');
    const audit = await history('audit_log');
    expect(notes.status).toBe(200);
    expect(notes.body.versions).toHaveLength(1);
    expect(audit.status).toBe(200);
    expect(audit.body.versions).toHaveLength(1);
  });

  it('суперадмин видит переписку в чужой комнате', async () => {
    h.actor = SUPERADMIN;
    h.versions = {
      chat_messages: [
        version(1, {
          id: ROW_ID,
          sender_user_id: 'u-other',
          recipient_user_id: null,
          room_id: 'room-foreign',
          body_text: 'переписка в чужой комнате',
        }),
      ],
    };
    const res = await history('chat_messages');
    expect(res.status).toBe(200);
    expect(res.body.versions).toHaveLength(1);
  });
});

describe('F-D04: /ledger/row-history — pending не видит ничего', () => {
  it('pending получает пустой список версий (200, а не ошибка)', async () => {
    h.actor = PENDING;
    h.versions = {
      chat_messages: [
        version(1, {
          id: ROW_ID,
          sender_user_id: 'u-op',
          recipient_user_id: 'u-other',
          room_id: null,
          body_text: 'чужое сообщение',
        }),
      ],
    };
    const res = await history('chat_messages');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.versions).toHaveLength(0);
  });
});

describe('F-D04: /ledger/row-history — маршрут жив и фильтр смотрит на ВЕРСИЮ', () => {
  it('оператор получает свои версии: маршрут не сломан', async () => {
    h.actor = OPERATOR;
    h.versions = {
      chat_messages: [
        version(1, { id: ROW_ID, sender_user_id: 'u-op', recipient_user_id: 'u-other', room_id: null, body_text: 'v1' }),
        version(2, { id: ROW_ID, sender_user_id: 'u-op', recipient_user_id: 'u-other', room_id: null, body_text: 'v2' }),
      ],
    };
    const res = await history('chat_messages');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.versions).toHaveLength(2);
    expect(res.body.versions.map((v) => v.row['body_text'])).toEqual(['v1', 'v2']);
  });

  it('неприватная таблица отдаётся как прежде (гейт её не касается)', async () => {
    h.actor = OPERATOR;
    h.versions = {
      entities: [version(1, { id: ROW_ID, type_id: 't-1', created_at: 1, updated_at: 2 })],
    };
    const res = await history('entities');
    expect(res.status).toBe(200);
    expect(res.body.versions).toHaveLength(1);
  });

  it('версия-тумстоун оператору не отдаётся: владельца по ней не установить', async () => {
    h.actor = OPERATOR;
    h.versions = {
      chat_messages: [
        version(1, {
          id: ROW_ID,
          deleted_at: 1_700_000_000_000,
          updated_at: 1_700_000_000_000,
          last_server_seq: 42,
        }),
      ],
    };
    const res = await history('chat_messages');
    expect(res.status).toBe(200);
    expect(res.body.versions).toHaveLength(0);
  });

  it('changed_keys считаются по видимым версиям, а не по скрытым', async () => {
    h.actor = OPERATOR;
    h.versions = {
      chat_messages: [
        version(1, { id: ROW_ID, sender_user_id: 'u-other', recipient_user_id: 'u-third', room_id: null, body_text: 'чужая' }),
        version(2, { id: ROW_ID, sender_user_id: 'u-op', recipient_user_id: 'u-other', room_id: null, body_text: 'моя' }),
      ],
    };
    const res = await history('chat_messages');
    expect(res.status).toBe(200);
    expect(res.body.versions).toHaveLength(1);
    // Первая ВИДИМАЯ версия — «все ключи» (как в listRowHistory), без подсказок о скрытой.
    expect(res.body.versions[0]!.row['body_text']).toBe('моя');
  });
});
