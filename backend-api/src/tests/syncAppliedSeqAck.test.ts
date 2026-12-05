/**
 * Подтверждение push'а: сервер отдаёт номер, под которым он принял строку.
 *
 * Промт КАРМАНА #1289 (разбор ветки `fix/draft-seq-stamp-1080`): правка ветки
 * «seq отклонённой строки не должен двигаться вперёд» уже в `main` (#2334 —
 * канонический путь идёт с `stampRows: false`, номер ставит только реально
 * применённая строка). Этот файл — поведенческий страж на ТОТ инвариант и на
 * подтверждение номера, которого в `main` не было:
 *
 *  1. **Отвергнутая строка не двигает номер серверной копии.** Иначе база
 *     клиента протухает навсегда: клиент никогда не видел этого номера, а
 *     сервер сравнивает с ним следующий push ⇒ вечный отказ «серверная копия
 *     новее» (промт КАРМАНА #1080, замер 03.12.2026).
 *
 *  2. **Принятая строка приносит клиенту свой номер** (`serverSeq` в
 *     `applied_rows`). Без него клиент знает версию своей строки только по
 *     pull'у, а до pull'а база протухает: сервер поставил строке свежий номер
 *     журнала, клиент о нём не знает ⇒ следующая правка той же строки уходит в
 *     отказ, и клиент роняет её с очереди — правка оператора теряется
 *     (промт КАРМАНА #1080, п. F.4).
 *
 * Ход проверки — настоящий путь записи (`writeSyncChanges`), не мок функции:
 * журнал и `applyPushBatch` работают по-настоящему, мок — только база и журнал.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SyncTableName } from '@matricarmz/shared';

import { cardDrafts } from '../database/schema.js';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const DRAFT_ID = '33333333-3333-4333-8333-333333333333';

/** Номер, который выдаёт журнал. Растёт на каждый push. */
let nextSeq = 1000;

type Row = Record<string, unknown>;

const world = {
  rows: new Map<unknown, Row[]>(),
};

/** snake_case (DTO) → camelCase (drizzle). */
function toCamel(key: string): string {
  return key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
}

function camelRow(row: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) out[toCamel(k)] = v;
  return out;
}

function storedRows(table: unknown): Row[] {
  return world.rows.get(table) ?? [];
}

function findRow(table: unknown, id: string): Row | undefined {
  return storedRows(table).find((r) => String(r.id) === id);
}

/** Все скалярные параметры drizzle-шаблона (вложенные `case … end` тоже). */
function sqlDeepParams(q: unknown, out: unknown[] = [], depth = 0): unknown[] {
  if (depth > 12 || q === undefined || q === null) return out;
  if (typeof q !== 'object') {
    out.push(q);
    return out;
  }
  if (Array.isArray(q)) {
    for (const item of q) sqlDeepParams(item, out, depth + 1);
    return out;
  }
  const rec = q as Record<string, unknown>;
  if (Array.isArray(rec.value) && rec.value.every((s) => typeof s === 'string')) return out;
  if ('queryChunks' in rec) return sqlDeepParams(rec.queryChunks, out, depth + 1);
  if ('value' in rec) return sqlDeepParams(rec.value, out, depth + 1);
  if ('table' in rec || 'columns' in rec) return out;
  for (const v of Object.values(rec)) sqlDeepParams(v, out, depth + 1);
  return out;
}

function selectChain(table: unknown) {
  const rows = storedRows(table);
  const promise = Object.assign(Promise.resolve(rows), {
    limit: vi.fn(async () => rows),
    orderBy: vi.fn(() => ({ limit: vi.fn(async () => rows) })),
  });
  return {
    where: vi.fn(() => promise),
    orderBy: vi.fn(() => ({ limit: vi.fn(async () => rows) })),
    limit: vi.fn(async () => rows),
  };
}

const txMock: any = {
  select: vi.fn(() => ({ from: vi.fn((table: unknown) => selectChain(table)) })),
  insert: vi.fn((table: unknown) => ({
    values: vi.fn((rows: Row[]) => ({
      onConflictDoUpdate: vi.fn(() => {
        const written: Array<{ id: unknown }> = [];
        // `values()` может принять и одну строку (например, heartbeat присутствия).
        const list = Array.isArray(rows) ? rows : [rows];
        for (const raw of list) {
          const row = camelRow(raw);
          const id = String(row.id);
          const existing = findRow(table, id);
          if (existing) Object.assign(existing, row);
          else storedRows(table).push({ ...row });
          written.push({ id });
        }
        return { returning: vi.fn(async () => written) };
      }),
      onConflictDoNothing: vi.fn(async () => ({ returning: vi.fn(async () => []) })),
      returning: vi.fn(async () => []),
    })),
  })),
  update: vi.fn((table: unknown) => ({
    set: vi.fn((payload: Record<string, unknown>) => ({
      where: vi.fn(async () => {
        // `applyLastServerSeq` ставит номер через `case when id = X then N … end` —
        // параметры идут парами: id (строка), номер (число).
        if (payload.lastServerSeq == null || typeof payload.lastServerSeq === 'object') {
          const params = sqlDeepParams(payload.lastServerSeq);
          for (const row of storedRows(table)) {
            const idx = params.findIndex((p) => String(p) === String(row.id));
            if (idx >= 0 && idx + 1 < params.length) row.lastServerSeq = Number(params[idx + 1]);
          }
          return;
        }
        for (const row of storedRows(table)) row.lastServerSeq = payload.lastServerSeq;
      }),
    })),
  })),
};

vi.mock('../database/db.js', () => ({
  db: {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({ limit: vi.fn(async () => []) })),
        limit: vi.fn(async () => []),
      })),
    })),
    transaction: vi.fn(async (cb: any) => cb(txMock)),
  },
}));

// Журнал: подпись выдаёт номер и (если путь не применят строку сам) ставит его
// серверной копии — `stampRowSeq`. Канонический путь (`writeSyncChanges`) штамп
// отключает (`stampRows: false`) — номер ставит `applyPushBatch` только реально
// применённой строке.
vi.mock('../ledger/ledgerService.js', () => ({
  getLedgerLastSeq: vi.fn(async () => nextSeq),
  signAndAppendDetailed: vi.fn(async (payloads: any[], opts: any = {}) => {
    const signed = payloads.map((p: any) => ({ ...p, seq: nextSeq++ }));
    if (opts?.stampRows !== false) {
      for (const t of signed) {
        const rowId = String((t.row as Row)?.id ?? '');
        for (const table of world.rows.keys()) {
          const row = findRow(table, rowId);
          if (!row) continue;
          row.lastServerSeq = Number(t.seq);
        }
      }
    }
    return { applied: signed.length, lastSeq: nextSeq - 1, blockHeight: 0, signed };
  }),
}));

const { writeSyncChanges } = await import('../services/sync/syncWriteService.js');

const ACTOR = { id: OWNER_ID, username: 'operator', role: 'engineer', clientId: 'PC-test' };

/** Пришедшая строка черновика (контракт push — snake_case). */
function draftRow(updatedAt: number, base: number | null, deletedAt: number | null = null) {
  return {
    id: DRAFT_ID,
    owner_user_id: OWNER_ID,
    card_type: 'engine',
    card_id: '22222222-2222-4222-8222-222222222222',
    kind: 'recovery',
    title: 'Черновик',
    payload_json: '{"n":"1"}',
    base_updated_at: null,
    created_at: 1,
    updated_at: updatedAt,
    deleted_at: deletedAt,
    last_server_seq: base,
    sync_status: 'pending',
  };
}

/** Серверная копия черновика (форма БД — camelCase). */
function storedDraft(seq: number, updatedAt: number, deletedAt: number | null = null) {
  return {
    id: DRAFT_ID,
    ownerUserId: OWNER_ID,
    cardType: 'engine',
    cardId: '22222222-2222-4222-8222-222222222222',
    kind: 'recovery',
    title: 'Черновик',
    payloadJson: '{"n":"1"}',
    baseUpdatedAt: null,
    createdAt: 1,
    updatedAt,
    deletedAt,
    lastServerSeq: seq,
    syncStatus: 'synced',
  };
}

async function pushDraft(row: Record<string, unknown>) {
  return writeSyncChanges(
    [{ type: 'upsert' as const, table: SyncTableName.CardDrafts, row: row as any, row_id: DRAFT_ID }],
    ACTOR as any,
  );
}

beforeEach(() => {
  nextSeq = 1000;
  world.rows = new Map();
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('номер строки: отвергнутая не двигает, принятая — приходит клиенту', () => {
  it('отвергнутая строка не двигает номер серверной копии', async () => {
    // Серверная копия — номер 1000 (клиент её видел).
    world.rows.set(cardDrafts, [storedDraft(1000, 1000)]);

    // Клиент шлёт правку с УСТАРЕВШЕЙ базой (900) — сервер отвергает.
    const res = await pushDraft(draftRow(2000, 900));

    expect(res.skipped.some((r: any) => r.row_id === DRAFT_ID)).toBe(true);
    // Главное: номер серверной копии остался прежним — отвергнутая строка его
    // не увеличила. Иначе база клиента (900) протухает навсегда.
    expect(Number(findRow(cardDrafts, DRAFT_ID)?.lastServerSeq ?? 0)).toBe(1000);
    // И в подтверждении отвергнутой строки нет — клиент не записал бы себе
    // номер, которого сервер ему не давал.
    expect(res.appliedRows.some((r: any) => r.rowId === DRAFT_ID)).toBe(false);
  });

  it('принятая строка приходит клиенту со своим номером', async () => {
    world.rows.set(cardDrafts, [storedDraft(1000, 1000)]);

    // Клиент шлёт правку со СВЕЖЕЙ базой (1000) — сервер принимает.
    const res = await pushDraft(draftRow(2000, 1000));

    expect(res.skipped.some((r: any) => r.row_id === DRAFT_ID)).toBe(false);
    const applied = res.appliedRows.find((r: any) => r.rowId === DRAFT_ID);
    expect(applied).toBeTruthy();
    // Номер под которым строка лежит на сервере — клиент запишет его в реплику
    // и следующая правка уйдёт с верной базой, а не в отказ по устареванию.
    expect(Number(applied?.serverSeq ?? 0)).toBeGreaterThan(0);
    expect(Number(findRow(cardDrafts, DRAFT_ID)?.lastServerSeq ?? 0)).toBe(Number(applied?.serverSeq));
  });

  it('машина со свежей базой: правка доезжает — отказов нет (10 циклов)', async () => {
    // Замер из нитки #1080: машина, которая только что получила текущую версию
    // строки, не должна получать отказ «серверная копия новее». Именно этот
    // механизм («разгон») ломал черновики: отвергнутая строка двигала номер
    // серверной копии, база клиента протухала, и круг повторялся по кругу.
    world.rows.set(cardDrafts, [storedDraft(1000, 1000)]);

    let rejected = 0;
    for (let i = 1; i <= 10; i += 1) {
      // Клиент знает текущую версию строки (её номер пришёл с pull'ом).
      const base = Number(findRow(cardDrafts, DRAFT_ID)?.lastServerSeq ?? 0) || null;
      const res = await pushDraft(draftRow(1000 + i * 1000, base));
      if (res.skipped.some((r: any) => r.row_id === DRAFT_ID)) rejected += 1;
    }
    expect(rejected).toBe(0);
  });
});

describe('съём черновика доезжает до сервера (П1, П4 — правила черновиков)', () => {
  it('П1: съём применяется, даже если база клиента старше серверной копии', async () => {
    // Серверная копия ЖИВА, номер 1000; клиент шлёт съём со старой базой (900).
    world.rows.set(cardDrafts, [storedDraft(1000, 1000, null)]);

    const res = await pushDraft(draftRow(2000, 900, 2000));

    expect(res.skipped.some((r: any) => r.row_id === DRAFT_ID)).toBe(false);
    expect(Number(findRow(cardDrafts, DRAFT_ID)?.deletedAt ?? 0)).toBeGreaterThan(0);
  });

  it('П4: свежая живая правка переживает старый тумстоун, старая — нет', async () => {
    // Серверная копия — ТУМСТОУН (снят в 1000).
    world.rows.set(cardDrafts, [storedDraft(1000, 1000, 1000)]);

    // Правка черновика снимает базу (`cardDraftsService`: `lastServerSeq = null`),
    // поэтому сервер сверяет «воскрешение поверх тумстоуна» по времени правки:
    // СВЕЖАЯ правка (1200) — это новая работа оператора после сохранения
    // карточки, и она должна доехать (П4).
    const fresh = await pushDraft(draftRow(1200, null, null));
    expect(fresh.skipped.some((r: any) => r.row_id === DRAFT_ID)).toBe(false);
    expect(Number(findRow(cardDrafts, DRAFT_ID)?.deletedAt ?? 0)).toBe(0);

    // Старая версия (800) поверх тумстоуна — отказ: это откат удаления, а не
    // новая работа. Правило ограничено черновиками: у строки черновика второго
    // писателя не бывает (uuid v5 от машины+карточки).
    world.rows.set(cardDrafts, [storedDraft(1000, 1000, 1000)]);
    const stale = await pushDraft(draftRow(800, null, null));
    expect(stale.skipped.some((r: any) => r.row_id === DRAFT_ID)).toBe(true);
  });
});
