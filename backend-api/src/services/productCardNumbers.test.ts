import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Э5.1 — выдача номера карточки ИЗДЕЛИЯ сервером.
 *
 * Проверяем поведение сервиса (слой БД подменён): какой номер уходит в реестр и
 * под каким ключом. SQL-фильтры («только product/part») проверяются сторожом
 * `productCardNumbers.guard.test.ts` — в моке БД условие запроса не исполнить.
 *
 * Ключевой инвариант: **id строки реестра = id карточки**. Тогда повторная выдача —
 * тот же upsert по тому же ключу, а не вторая строка с другим номером ⇒ «ровно один
 * номер у карточки» держит сам ключ записи, а не аккуратность сверки.
 */
const S = vi.hoisted(() => {
  type Row = Record<string, unknown>;
  const state = {
    candidates: [] as Row[],
    seqs: [] as number[],
    writes: [] as Array<{ inputs: Array<Record<string, unknown>>; opts: Record<string, unknown> }>,
  };

  const tableName = (table: unknown): string => {
    const sym = Object.getOwnPropertySymbols(table as object).find((s) => String(s).includes('Name'));
    return sym ? String((table as Record<symbol, unknown>)[sym]) : '';
  };

  const makeBuilder = (table: unknown) => {
    const b: Record<string, unknown> = {};
    const self = () => b;
    b['from'] = (t: unknown) => {
      b['_table'] = t;
      return b;
    };
    b['innerJoin'] = self;
    b['leftJoin'] = self;
    b['where'] = self;
    b['orderBy'] = self;
    b['limit'] = self;
    b['then'] = (resolve: (rows: Row[]) => void) => resolve(tableName(table) === 'entities' ? state.candidates : []);
    return b;
  };

  const db = {
    select: () => ({ from: (t: unknown) => makeBuilder(t) }),
    execute: async () => ({ rows: state.seqs.map((seq) => ({ seq })) }),
  };

  return { state, db };
});

vi.mock('../database/db.js', () => ({ db: S.db, pool: { query: vi.fn(), end: vi.fn() } }));
vi.mock('./sync/syncWriteService.js', () => ({
  writeSyncChanges: vi.fn(
    async (inputs: Array<Record<string, unknown>>, _actor: unknown, opts: Record<string, unknown>) => {
      S.state.writes.push({ inputs, opts });
      return {
        dbApplied: inputs.length,
        ledgerApplied: inputs.length,
        lastSeq: 0,
        blockHeight: 0,
        appliedRows: [],
        idRemaps: { entity_types: {}, attribute_defs: {} },
        skipped: [],
      };
    },
  ),
}));

import { reconcileProductCardNumbers } from './productCardNumbersService.js';

const CARD_ID = '11111111-1111-4111-8111-111111111111';

function reset() {
  S.state.candidates = [];
  S.state.seqs = [];
  S.state.writes = [];
}

describe('reconcileProductCardNumbers', () => {
  beforeEach(reset);

  it('выдаёт номер карточке изделия и пишет его в реестр', async () => {
    S.state.candidates = [{ id: CARD_ID, createdAt: 1_700_000_000_000 }];
    S.state.seqs = [12];

    const r = await reconcileProductCardNumbers();

    expect(r.issued).toBe(1);
    expect(S.state.writes).toHaveLength(1);
    const row = S.state.writes[0]!.inputs[0]!.row as Record<string, unknown>;
    expect(row.product_number).toBe('ИЗД12');
    expect(row.product_id).toBe(CARD_ID);
    expect(row.issued_year).toBe(new Date().getFullYear());
    expect(row.deleted_at).toBeNull();
  });

  it('id строки реестра = id карточки ⇒ повторная выдача — тот же ключ, а не второй номер', async () => {
    S.state.candidates = [{ id: CARD_ID, createdAt: 1_700_000_000_000 }];
    S.state.seqs = [12];

    await reconcileProductCardNumbers();

    const input = S.state.writes[0]!.inputs[0]!;
    const row = input.row as Record<string, unknown>;
    expect(row.id).toBe(CARD_ID);
    expect(row.product_id).toBe(CARD_ID);
    expect(input.row_id).toBe(CARD_ID);
  });

  it('номеров не выдаёт карточкам без номера — сверка идемпотентна', async () => {
    // Кандидатов нет (у карточки уже есть строка реестра) — записи не будет.
    S.state.candidates = [];
    S.state.seqs = [];

    const r = await reconcileProductCardNumbers();

    expect(r.issued).toBe(0);
    expect(S.state.writes).toHaveLength(0);
  });

  it('номер выдаёт ПОСЛЕДОВАТЕЛЬНОСТЬ, а не MAX(seq)+1', async () => {
    // Счётчик сжигает значения: откат не должен отдавать номер заново.
    S.state.candidates = [
      { id: CARD_ID, createdAt: 1_700_000_000_000 },
      { id: '22222222-2222-4222-8222-222222222222', createdAt: 1_700_000_000_001 },
    ];
    S.state.seqs = [12, 13];

    const r = await reconcileProductCardNumbers();

    expect(r.issued).toBe(2);
    const numbers = S.state.writes[0]!.inputs.map((i) => (i.row as Record<string, unknown>).product_number);
    expect(numbers).toEqual(['ИЗД12', 'ИЗД13']);
  });
});
