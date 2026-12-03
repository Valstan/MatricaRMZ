import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Черновик — по машине, а не по логину (инцидент 03.12.2026).
 *
 * Факт, который стоило починить: владелец законно сидит под одним логином на
 * двух машинах (решение владельца: «это не должно быть проблемой, программа
 * должна так уметь»). Старая схема искала черновик по
 * `(владелец, тип карточки, карточка)` — БЕЗ машины: обе машины правили одну
 * строку, сервер отдавал одну по LWW, правка второй терялась, а её строка висела
 * в `pending` вечно («черновики не уходят на сервер»).
 */

vi.mock('./authService.js', () => ({
  getSession: vi.fn(async () => ({ user: { id: '11111111-1111-1111-1111-111111111111' } })),
}));

import { cardDrafts, syncState } from '../database/schema.js';
import { eq } from 'drizzle-orm';
import { clearCardDraft, getCardDraft, listCardDrafts, saveCardDraft } from './cardDraftsService.js';

const OWNER = '11111111-1111-1111-1111-111111111111';
const CARD_ID = '22222222-2222-2222-2222-222222222222';
const CARD_TYPE = 'erp_engine_card';
const MACHINE_A = 'PC79-3c27dbde-9cec-44cf-8f54-64129e647d35';
const MACHINE_B = 'Computer-8a0f1c22-1111-2222-3333-444455556666';

function makeDb() {
  const sqlite = new Database(':memory:');
  sqlite.exec(`
    CREATE TABLE sync_state (key text PRIMARY KEY NOT NULL, value text NOT NULL, updated_at integer NOT NULL);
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

describe('черновики по машинам', () => {
  let db: any;

  /** «Включить машину»: clientId лежит в settings той же базы. */
  async function useMachine(clientId: string) {
    await db.insert(syncState).values({ key: 'clientId', value: clientId, updatedAt: 1 }).onConflictDoUpdate({
      target: syncState.key,
      set: { value: clientId },
    });
  }

  async function insertLegacyDraft(id: string) {
    await db.insert(cardDrafts).values({
      id,
      ownerUserId: OWNER,
      cardType: CARD_TYPE,
      cardId: CARD_ID,
      kind: 'recovery',
      title: null,
      payloadJson: '{"old":"shared"}',
      baseUpdatedAt: null,
      createdAt: 1,
      updatedAt: 2,
      lastServerSeq: null,
      deletedAt: null,
      syncStatus: 'synced',
    });
  }

  beforeEach(() => {
    db = makeDb();
  });

  it('две машины под одним логином правят одну карточку — строки разные', async () => {
    await useMachine(MACHINE_A);
    const first = await saveCardDraft(db, { cardType: CARD_TYPE, cardId: CARD_ID, payloadJson: '{"by":"A"}' });
    expect(first.ok).toBe(true);

    await useMachine(MACHINE_B);
    const second = await saveCardDraft(db, { cardType: CARD_TYPE, cardId: CARD_ID, payloadJson: '{"by":"B"}' });
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.id).not.toBe(first.id);
  });

  it('каждая машина видит только свой черновик', async () => {
    await useMachine(MACHINE_A);
    await saveCardDraft(db, { cardType: CARD_TYPE, cardId: CARD_ID, payloadJson: '{"by":"A"}' });

    await useMachine(MACHINE_B);
    const listOnB = await listCardDrafts(db);
    expect(listOnB.ok).toBe(true);
    if (listOnB.ok) expect(listOnB.drafts).toHaveLength(0);

    await saveCardDraft(db, { cardType: CARD_TYPE, cardId: CARD_ID, payloadJson: '{"by":"B"}' });
    const listOnB2 = await listCardDrafts(db);
    if (listOnB2.ok) {
      expect(listOnB2.drafts).toHaveLength(1);
      expect(listOnB2.drafts[0]?.payloadJson).toBe('{"by":"B"}');
    }

    await useMachine(MACHINE_A);
    const listOnA = await listCardDrafts(db);
    if (listOnA.ok) {
      expect(listOnA.drafts).toHaveLength(1);
      expect(listOnA.drafts[0]?.payloadJson).toBe('{"by":"A"}');
    }
  });

  it('сброс черновика на одной машине не стирает чужую', async () => {
    await useMachine(MACHINE_A);
    const a = await saveCardDraft(db, { cardType: CARD_TYPE, cardId: CARD_ID, payloadJson: '{"by":"A"}' });
    await useMachine(MACHINE_B);
    const b = await saveCardDraft(db, { cardType: CARD_TYPE, cardId: CARD_ID, payloadJson: '{"by":"B"}' });
    if (!a.ok || !b.ok) throw new Error('save failed');

    await useMachine(MACHINE_A);
    const cleared = await clearCardDraft(db, { cardType: CARD_TYPE, cardId: CARD_ID });
    expect(cleared.ok).toBe(true);
    if (cleared.ok) expect(cleared.cleared).toBe(1);

    await useMachine(MACHINE_B);
    const listOnB = await listCardDrafts(db);
    if (listOnB.ok) {
      expect(listOnB.drafts).toHaveLength(1);
      expect(listOnB.drafts[0]?.payloadJson).toBe('{"by":"B"}');
    }
  });

  it('старый общий черновик (схема «на логин») виден обеим машинам', async () => {
    const legacyId = randomUUID();
    await useMachine(MACHINE_A);
    await insertLegacyDraft(legacyId);

    const listOnA = await listCardDrafts(db);
    expect(listOnA.ok).toBe(true);
    if (listOnA.ok) expect(listOnA.drafts.map((d) => d.id)).toEqual([legacyId]);

    await useMachine(MACHINE_B);
    const listOnB = await listCardDrafts(db);
    if (listOnB.ok) expect(listOnB.drafts.map((d) => d.id)).toEqual([legacyId]);
  });

  it('свой черновик важнее общего старого по той же карточке', async () => {
    const legacyId = randomUUID();
    await useMachine(MACHINE_A);
    await insertLegacyDraft(legacyId);
    const mine = await saveCardDraft(db, { cardType: CARD_TYPE, cardId: CARD_ID, payloadJson: '{"new":"mine"}' });
    expect(mine.ok).toBe(true);

    const listOnA = await listCardDrafts(db);
    if (listOnA.ok) {
      expect(listOnA.drafts).toHaveLength(1);
      expect(listOnA.drafts[0]?.payloadJson).toBe('{"new":"mine"}');
    }
  });

  it('получение черновика карточки отдаёт свой, а не чужой', async () => {
    await useMachine(MACHINE_A);
    await saveCardDraft(db, { cardType: CARD_TYPE, cardId: CARD_ID, payloadJson: '{"by":"A"}' });
    await useMachine(MACHINE_B);
    const got = await getCardDraft(db, { cardType: CARD_TYPE, cardId: CARD_ID });
    expect(got.ok).toBe(true);
    if (got.ok) expect(got.draft).toBeNull();
  });

  it('сброс по id чужой строки не трогает её', async () => {
    await useMachine(MACHINE_A);
    const a = await saveCardDraft(db, { cardType: CARD_TYPE, cardId: CARD_ID, payloadJson: '{"by":"A"}' });
    if (!a.ok) throw new Error('save failed');
    await useMachine(MACHINE_B);
    const cleared = await clearCardDraft(db, { id: a.id });
    expect(cleared.ok).toBe(true);
    if (cleared.ok) expect(cleared.cleared).toBe(0);
  });
});

/**
 * База правки (`last_server_seq`) снимается — иначе правка черновика уходит в
 * вечный отказ «серверная копия новее» (промт КАРМАНА #1087).
 *
 * Что было: правка черновика уходила на сервер с базой (номером строки, которую
 * клиент видел). Сервер к моменту сверки успевал проставить серверной копии
 * свежий номер журнала ⇒ база клиента всегда оказывалась старше ⇒ каждая правка
 * отвергалась, а съём черновика не доезжал до сервера никогда (жалоба владельца
 * 03.12.2026, PC76).
 *
 * Что стало: правка и съём — это НОВАЯ версия строки, база снимается. Черновик
 * принадлежит МАШИНЕ (uuid v5), второй писатель той же строки невозможен.
 */
describe('черновик: база правки снимается', () => {
  let db: any;

  beforeEach(() => {
    db = makeDb();
  });

  async function useMachine(clientId: string) {
    await db.insert(syncState).values({ key: 'clientId', value: clientId, updatedAt: 1 }).onConflictDoUpdate({
      target: syncState.key,
      set: { value: clientId },
    });
  }

  async function stored(id: string) {
    const rows = await db.select().from(cardDrafts).where(eq(cardDrafts.id, id)).limit(1);
    return rows[0] as any;
  }

  it('правка черновика снимает базу и ставит pending', async () => {
    await useMachine(MACHINE_A);
    const saved = await saveCardDraft(db, { cardType: CARD_TYPE, cardId: CARD_ID, payloadJson: '{"by":"A"}' });
    if (!saved.ok) throw new Error('save failed');

    // Строка приехала с сервера: номер есть, клиент её видит.
    await db.update(cardDrafts).set({ lastServerSeq: 4242, syncStatus: 'synced' }).where(eq(cardDrafts.id, saved.id));

    const again = await saveCardDraft(db, { cardType: CARD_TYPE, cardId: CARD_ID, payloadJson: '{"by":"A2"}' });
    expect(again.ok).toBe(true);

    const row = await stored(saved.id);
    expect(row.lastServerSeq).toBeNull();
    expect(row.syncStatus).toBe('pending');
    expect(row.deletedAt).toBeNull();
  });

  it('съём черновика снимает базу и ставит тумстоун', async () => {
    await useMachine(MACHINE_A);
    const saved = await saveCardDraft(db, { cardType: CARD_TYPE, cardId: CARD_ID, payloadJson: '{"by":"A"}' });
    if (!saved.ok) throw new Error('save failed');
    await db.update(cardDrafts).set({ lastServerSeq: 4242, syncStatus: 'synced' }).where(eq(cardDrafts.id, saved.id));

    const cleared = await clearCardDraft(db, { cardType: CARD_TYPE, cardId: CARD_ID });
    expect(cleared.ok).toBe(true);
    if (cleared.ok) expect(cleared.cleared).toBe(1);

    const row = await stored(saved.id);
    expect(row.lastServerSeq).toBeNull();
    expect(row.syncStatus).toBe('pending');
    expect(Number(row.deletedAt ?? 0)).toBeGreaterThan(0);
  });
});
