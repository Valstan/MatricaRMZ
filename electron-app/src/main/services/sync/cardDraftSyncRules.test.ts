import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { cardDrafts } from '../../database/schema.js';
import {
  buildCardDraftPullConflictSet,
  cardDraftPullKeepsLocalFreshDraft,
  draftTombstonesToKeepPending,
} from './cardDraftSyncRules.js';

/**
 * Клиентские правила черновиков на настоящей реплике (инцидент 03.12.2026:
 * «черновик остаётся висеть в панели „Черновики“ после сохранения карточки»).
 *
 * П2 — pull не воскрешает неподтверждённый локальный съём.
 * П3 — отказ по съёму не снимает его с очереди.
 */

const ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const OWNER = '11111111-1111-4111-8111-111111111111';
const CARD_ID = '22222222-2222-4222-8222-222222222222';

function makeDb() {
  const sqlite = new Database(':memory:');
  sqlite.exec(`
    CREATE TABLE card_drafts (
      id text PRIMARY KEY NOT NULL,
      owner_user_id text NOT NULL,
      card_type text NOT NULL,
      card_id text NOT NULL,
      kind text NOT NULL DEFAULT 'recovery',
      title text,
      payload_json text,
      base_updated_at integer,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
  `);
  return drizzle(sqlite);
}

async function insertLocal(
  db: any,
  row: { id?: string; deletedAt?: number | null; syncStatus?: string; updatedAt?: number; lastServerSeq?: number | null },
) {
  await db.insert(cardDrafts).values({
    id: row.id ?? ID,
    ownerUserId: OWNER,
    cardType: 'engine',
    cardId: CARD_ID,
    kind: 'recovery',
    title: 'Двигатель «А-1»',
    payloadJson: '{"engineNumber":"А-1"}',
    baseUpdatedAt: null,
    createdAt: 1000,
    updatedAt: row.updatedAt ?? 1000,
    lastServerSeq: row.lastServerSeq === undefined ? 500 : row.lastServerSeq,
    deletedAt: row.deletedAt ?? null,
    syncStatus: row.syncStatus ?? 'synced',
  });
}

/** Применить входящую строку так, как это делает pull (upsert с набором колонок). */
async function applyIncoming(db: any, incoming: { deletedAt: number | null; updatedAt: number; lastServerSeq: number }) {
  await db
    .insert(cardDrafts)
    .values({
      id: ID,
      ownerUserId: OWNER,
      cardType: 'engine',
      cardId: CARD_ID,
      kind: 'recovery',
      title: 'Двигатель «А-1»',
      payloadJson: '{"engineNumber":"А-1"}',
      baseUpdatedAt: null,
      createdAt: 1000,
      updatedAt: incoming.updatedAt,
      lastServerSeq: incoming.lastServerSeq,
      deletedAt: incoming.deletedAt,
      syncStatus: 'synced',
    })
    .onConflictDoUpdate({
      target: cardDrafts.id,
      set: buildCardDraftPullConflictSet(cardDrafts),
    });
}

async function readRow(db: any) {
  const rows = await db.select().from(cardDrafts).where(eq(cardDrafts.id, ID));
  return rows[0] as any;
}

describe('П2: pull не воскрешает снятый черновик', () => {
  it('неподтверждённый локальный съём устоял против живой серверной копии', async () => {
    const db = makeDb();
    await insertLocal(db, { deletedAt: 2000, syncStatus: 'pending', updatedAt: 2000, lastServerSeq: 500 });
    await applyIncoming(db, { deletedAt: null, updatedAt: 3000, lastServerSeq: 900 });

    const row = await readRow(db);
    expect(row.deletedAt).toBe(2000);
    expect(row.syncStatus).toBe('pending');
    // Номер строки тоже прежний: серверная копия нас не перетирает.
    expect(row.lastServerSeq).toBe(500);
    expect(row.updatedAt).toBe(2000);
  });

  it('живая строка без локального съёма применяется обычным порядком', async () => {
    const db = makeDb();
    await insertLocal(db, { deletedAt: null, syncStatus: 'pending', updatedAt: 1000, lastServerSeq: 500 });
    await applyIncoming(db, { deletedAt: null, updatedAt: 3000, lastServerSeq: 900 });

    const row = await readRow(db);
    expect(row.updatedAt).toBe(3000);
    expect(row.lastServerSeq).toBe(900);
    expect(row.syncStatus).toBe('synced');
  });

  it('съём с сервера применяется даже когда у клиента живая строка', async () => {
    const db = makeDb();
    await insertLocal(db, { deletedAt: null, syncStatus: 'pending', updatedAt: 1000, lastServerSeq: 500 });
    await applyIncoming(db, { deletedAt: 4000, updatedAt: 4000, lastServerSeq: 900 });

    const row = await readRow(db);
    expect(row.deletedAt).toBe(4000);
    expect(row.syncStatus).toBe('synced');
  });
});

describe('П3: отказ по съёму не снимает черновик с очереди', () => {
  it('съём остаётся в pending, живая строка — снимается', () => {
    const refused = ['a', 'b'];
    const localRows = [
      { id: 'a', deletedAt: 2000, syncStatus: 'pending' },
      { id: 'b', deletedAt: null, syncStatus: 'pending' },
    ];
    expect(draftTombstonesToKeepPending('card_drafts', refused, localRows)).toEqual(['a']);
  });

  it('для прочих таблиц правило прежнее: ничего не держим', () => {
    const localRows = [{ id: 'a', deletedAt: 2000, syncStatus: 'pending' }];
    expect(draftTombstonesToKeepPending('entities', ['a'], localRows)).toEqual([]);
  });
});

describe('П4: свежая живая правка переживает старый серверный тумстоун', () => {
  it('старый серверный съём не затирает свежую локальную правку', async () => {
    const db = makeDb();
    // Оператор снова правил карточку после сохранения: локальная правка свежее.
    await insertLocal(db, { deletedAt: null, syncStatus: 'pending', updatedAt: 5000, lastServerSeq: null });
    // Сервер привозит СТАРЫЙ тумстоун (от прошлого сохранения карточки).
    await applyIncoming(db, { deletedAt: 4000, updatedAt: 4000, lastServerSeq: 900 });

    const row = await readRow(db);
    expect(row.deletedAt).toBeNull();
    expect(row.updatedAt).toBe(5000);
    // Правка ждёт своего push'а — иначе она останется в реплике и до сервера не дойдёт.
    expect(row.syncStatus).toBe('pending');
  });

  it('свежий серверный съём применяется как прежде', async () => {
    const db = makeDb();
    await insertLocal(db, { deletedAt: null, syncStatus: 'pending', updatedAt: 1000, lastServerSeq: null });
    await applyIncoming(db, { deletedAt: 6000, updatedAt: 6000, lastServerSeq: 900 });

    const row = await readRow(db);
    expect(row.deletedAt).toBe(6000);
    expect(row.syncStatus).toBe('synced');
  });

  it('SQL-условие совпадает с общим правилом (одно место правила — ADR-0011)', async () => {
    const cases: Array<{ local: { deletedAt: number | null; updatedAt: number }; incoming: { deletedAt: number | null; updatedAt: number } }> = [
      { local: { deletedAt: null, updatedAt: 5000 }, incoming: { deletedAt: 4000, updatedAt: 4000 } },
      { local: { deletedAt: null, updatedAt: 1000 }, incoming: { deletedAt: 6000, updatedAt: 6000 } },
      { local: { deletedAt: null, updatedAt: 3000 }, incoming: { deletedAt: 3000, updatedAt: 3000 } },
    ];
    for (const c of cases) {
      const db = makeDb();
      await insertLocal(db, { deletedAt: c.local.deletedAt, syncStatus: 'pending', updatedAt: c.local.updatedAt, lastServerSeq: null });
      await applyIncoming(db, { deletedAt: c.incoming.deletedAt, updatedAt: c.incoming.updatedAt, lastServerSeq: 900 });
      const row = await readRow(db);

      const ruleSaysKeepLocal = cardDraftPullKeepsLocalFreshDraft(
        { deleted_at: c.incoming.deletedAt, updated_at: c.incoming.updatedAt },
        { deleted_at: c.local.deletedAt, updated_at: c.local.updatedAt },
      );
      const sqlKeptLocal = row.deletedAt === c.local.deletedAt;
      expect(sqlKeptLocal, `SQL и общее правило разошлись на ${JSON.stringify(c)}`).toBe(ruleSaysKeepLocal);
    }
  });
});
