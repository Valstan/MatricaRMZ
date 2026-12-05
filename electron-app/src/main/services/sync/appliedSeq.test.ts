/**
 * Клиент знает номер своей строки после успешного push'а (промт КАРМАНА #1080, F.4).
 *
 * Зачем: база клиента — это `last_server_seq` строки (версия, которую клиент видел,
 * когда правил). Сервер сверяет по ней: «база старше серверной копии ⇒ отказ».
 * Если клиент своего номера не знает, база протухает, и следующая правка уходит в
 * отказ «серверная копия новее» — правка теряется (а съём черновика — тем более).
 *
 * Номер приходит в подтверждении push'а (`applied_rows[].serverSeq`).
 */

import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { SyncTableName } from '@matricarmz/shared';

import { cardDrafts } from '../../database/schema.js';
import { collectAppliedSeqs, writeAppliedSeqs } from './appliedSeq.js';

const DRAFT_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_ID = '33333333-3333-4333-8333-333333333333';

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

describe('подтверждение push: номер строки', () => {
  let db: any;

  beforeEach(() => {
    db = makeDb();
  });

  async function insertDraft(id: string, lastServerSeq: number | null) {
    await db.insert(cardDrafts).values({
      id,
      ownerUserId: '11111111-1111-4111-8111-111111111111',
      cardType: 'engine',
      cardId: '44444444-4444-4444-8444-444444444444',
      kind: 'recovery',
      title: null,
      payloadJson: null,
      baseUpdatedAt: null,
      createdAt: 1,
      updatedAt: 2,
      lastServerSeq,
      deletedAt: null,
      syncStatus: 'pending',
    });
  }

  it('разбор подтверждения: таблица → id → номер', () => {
    const byTable = collectAppliedSeqs([
      { table: SyncTableName.CardDrafts, rowId: DRAFT_ID, serverSeq: 700 },
      { table: SyncTableName.CardDrafts, row_id: OTHER_ID, server_seq: 800 },
      // Без номера (no-op: сервер строку не менял) — пропускаем.
      { table: SyncTableName.CardDrafts, rowId: '55555555-5555-4555-8555-555555555555' },
      // Мусор — пропускаем.
      { table: '', rowId: DRAFT_ID, serverSeq: 1 },
    ]);
    const drafts = byTable.get(SyncTableName.CardDrafts);
    expect(drafts?.get(DRAFT_ID)).toBe(700);
    expect(drafts?.get(OTHER_ID)).toBe(800);
    expect(drafts?.size).toBe(2);
  });

  it('номер пишется в реплику', async () => {
    await insertDraft(DRAFT_ID, null);
    await insertDraft(OTHER_ID, 10);

    const written = await writeAppliedSeqs(
      db,
      SyncTableName.CardDrafts,
      new Map([
        [DRAFT_ID, 700],
        [OTHER_ID, 800],
      ]),
    );
    expect(written).toBe(2);

    const first = await db.select().from(cardDrafts).where(eq(cardDrafts.id, DRAFT_ID)).limit(1);
    expect(Number(first[0]?.lastServerSeq ?? 0)).toBe(700);
    const second = await db.select().from(cardDrafts).where(eq(cardDrafts.id, OTHER_ID)).limit(1);
    expect(Number(second[0]?.lastServerSeq ?? 0)).toBe(800);
  });

  it('номер только вырастает: локальный номер свежее серверного — не откатываем', async () => {
    // Локальная копия переписана позже (номер 900), а сервер подтвердил 700 —
    // откатывать базу нельзя: правка после push'а потеряла бы смысл.
    await insertDraft(DRAFT_ID, 900);

    await writeAppliedSeqs(db, SyncTableName.CardDrafts, new Map([[DRAFT_ID, 700]]));

    const row = await db.select().from(cardDrafts).where(eq(cardDrafts.id, DRAFT_ID)).limit(1);
    expect(Number(row[0]?.lastServerSeq ?? 0)).toBe(900);
  });

  it('строка без номера (no-op) получает номер, а не остаётся без него', async () => {
    // Реплика без номера (строка пришла с сервера, но номера не знает) — после
    // подтверждения номер появляется. `max(NULL, N)` в SQLite — это NULL, поэтому
    // без `coalesce` номер потерялся бы.
    await insertDraft(DRAFT_ID, null);

    await writeAppliedSeqs(db, SyncTableName.CardDrafts, new Map([[DRAFT_ID, 700]]));

    const row = await db.select().from(cardDrafts).where(eq(cardDrafts.id, DRAFT_ID)).limit(1);
    expect(Number(row[0]?.lastServerSeq ?? 0)).toBe(700);
  });
});
