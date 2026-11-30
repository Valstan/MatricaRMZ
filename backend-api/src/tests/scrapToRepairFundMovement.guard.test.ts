import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Сторож обратного движения «утиль → ремонтный фонд» (промт КАРМАНА #380).
 *
 * Сторож проверяет СВОЙСТВА, а не наличие строк:
 *  (а) приход в фонд из утиля ВОСПРОИЗВОДИТСЯ — повторный вызов не двигает остатки;
 *  (б) приход в фонд НЕ МОЖЕТ ОБОЙТИ локацию «утиль» — деталь, лежащая в утиле,
 *      сначала выходит из неё и только потом ложится в фонд (две правды не остаётся).
 *
 * Мок БД умеет фильтровать по `where` (разбор условий drizzle) — иначе фильтр
 * по operationType/engineEntityId не воспроизвести, и сторож проверял бы пустоту.
 * Склад эмулируется честно: движение из локации сначала уменьшает остаток, потом
 * увеличивает; при нехватке — отказ (как в настоящем `postWarehouseDocument`).
 */

const state = vi.hoisted(() => ({
  operations: [] as any[],
  balances: new Map<string, number>(),
  locationIds: new Map<string, string>([
    ['scrap', '11111111-1111-1111-1111-111111111111'],
    ['repair_fund', '22222222-2222-2222-2222-222222222222'],
  ]),
  documents: [] as any[],
  movements: [] as Array<{ locationCode: string; nomenclatureId: string; qty: number; direction: 'in' | 'out' }>,
  docSeq: 0,
}));

function toCamel(name: string): string {
  return String(name).replace(/_([a-z0-9])/g, (_m, ch: string) => ch.toUpperCase());
}

type Condition = { column: string; values: unknown[] };

function isColumn(node: any): boolean {
  return !!node && typeof node === 'object' && 'name' in node && 'table' in node && !('value' in node);
}

function isParam(node: any): boolean {
  return !!node && typeof node === 'object' && 'value' in node && 'encoder' in node;
}

/** Собирает условия из дерева drizzle (`and`/`eq`/`isNull`/`inArray`). */
function parseConditions(node: any, out: Condition[] = []): Condition[] {
  if (Array.isArray(node)) {
    for (const item of node) parseConditions(item, out);
    return out;
  }
  if (!node || typeof node !== 'object') return out;
  const chunks = node.queryChunks;
  if (!Array.isArray(chunks)) return out;

  const columns: any[] = [];
  const values: unknown[] = [];
  const walk = (current: any): void => {
    if (Array.isArray(current)) {
      for (const item of current) walk(item);
      return;
    }
    if (!current || typeof current !== 'object') return;
    if (isColumn(current)) {
      columns.push(current);
      return;
    }
    if (isParam(current)) {
      values.push(current.value);
      return;
    }
    if (Array.isArray(current.queryChunks)) walk(current.queryChunks);
  };
  walk(chunks);

  const first = columns[0];
  if (first && columns.length === 1) {
    out.push({ column: String(first.name), values });
    return out;
  }
  // Несколько колонок — конъюнкция: спускаемся к вложенным условиям.
  for (const chunk of chunks) parseConditions(chunk, out);
  return out;
}

function parseOrderBy(node: any): { column: string; desc: boolean } | null {
  const columns: any[] = [];
  const texts: string[] = [];
  const walk = (current: any): void => {
    if (Array.isArray(current)) {
      for (const item of current) walk(item);
      return;
    }
    if (!current || typeof node !== 'object') return;
    if (isColumn(current)) {
      columns.push(current);
      return;
    }
    if (Array.isArray(current.value)) {
      texts.push(current.value.join(' '));
      return;
    }
    if (Array.isArray(current.queryChunks)) walk(current.queryChunks);
  };
  walk(node);
  const first = columns[0];
  if (!first) return null;
  return {
    column: String(first.name),
    desc: texts.join(' ').toLowerCase().includes('desc'),
  };
}

function tableKind(table: any): 'operations' | 'balance' | 'locations' | 'other' {
  const keys = Object.keys(table ?? {});
  if (keys.includes('operationType')) return 'operations';
  if (keys.includes('warehouseLocationId') && keys.includes('reservedQty')) return 'balance';
  if (keys.includes('code') && keys.includes('name')) return 'locations';
  return 'other';
}

function balanceRows(): any[] {
  const rows: any[] = [];
  for (const [key, qty] of state.balances) {
    const [rawNom, rawLoc] = key.split('::');
    const nomenclatureId = rawNom ?? '';
    const locationCode = rawLoc ?? '';
    rows.push({
      id: `bal-${nomenclatureId}-${locationCode}`,
      nomenclatureId,
      warehouseLocationId: state.locationIds.get(locationCode) ?? '',
      qty,
      reservedQty: 0,
    });
  }
  return rows;
}

function matches(row: any, conditions: Condition[]): boolean {
  return conditions.every((cond) => {
    const value = row[toCamel(cond.column)];
    if (cond.values.length === 0) return value === null || value === undefined;
    return cond.values.some((candidate) => candidate === value);
  });
}

vi.mock('../database/db.js', () => {
  const db: any = {
    select: vi.fn(() => {
      let kind: 'operations' | 'balance' | 'locations' | 'other' = 'other';
      const conditions: Condition[] = [];
      let order: { column: string; desc: boolean } | null = null;

      const chain: any = {
        from: vi.fn((table: unknown) => {
          kind = tableKind(table);
          return chain;
        }),
        where: vi.fn((cond: unknown) => {
          conditions.push(...parseConditions(cond));
          return chain;
        }),
        orderBy: vi.fn((node: unknown) => {
          order = parseOrderBy(node);
          return chain;
        }),
        limit: vi.fn(() => chain),
        then: (resolve: (v: any[]) => any, reject?: (e: any) => any) => {
          let rows: any[] = [];
          if (kind === 'operations') rows = state.operations.map((row) => ({ ...row }));
          else if (kind === 'balance') rows = balanceRows();
          else if (kind === 'locations') {
            rows = [...state.locationIds.entries()].map(([code, id]) => ({ id, code, name: code }));
          }
          rows = rows.filter((row) => matches(row, conditions));
          if (order) {
            const key = toCamel(order.column);
            rows.sort((a, b) => {
              const av = Number(a[key] ?? 0);
              const bv = Number(b[key] ?? 0);
              return order!.desc ? bv - av : av - bv;
            });
          }
          return Promise.resolve(rows).then(resolve, reject);
        },
      };
      return chain;
    }),
    insert: vi.fn((table: unknown) => ({
      values: vi.fn(async (values: any) => {
        if (tableKind(table) === 'operations') {
          state.operations.push({ ...values });
        }
      }),
    })),
    update: vi.fn((table: unknown) => ({
      set: vi.fn((values: any) => ({
        where: vi.fn(async (cond: unknown) => {
          if (tableKind(table) !== 'operations') return;
          const conditions = parseConditions(cond);
          for (const row of state.operations) {
            if (matches(row, conditions)) Object.assign(row, values);
          }
        }),
      })),
    })),
    delete: vi.fn(() => ({ where: vi.fn(async () => undefined) })),
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(db)),
  };
  return { db };
});

/** Эмуляция склада: движение из локации сначала уменьшает остаток, потом увеличивает. */
vi.mock('../services/warehouseService.js', () => ({
  createWarehouseDocument: vi.fn(async (args: any) => {
    state.docSeq += 1;
    const id = `doc-${state.docSeq}`;
    state.documents.push({
      id,
      docType: args.docType,
      status: args.status,
      payloadJson: args.payloadJson ?? null,
      lines: args.lines ?? [],
    });
    return { ok: true, id };
  }),
  postWarehouseDocument: vi.fn(async (args: any) => {
    const doc = state.documents.find((d) => d.id === args.documentId);
    if (!doc) return { ok: false, error: 'Документ не найден' };
    const header = doc.payloadJson ? JSON.parse(doc.payloadJson) : {};
    const apply = (locationCode: string, nomenclatureId: string, qty: number, direction: 'in' | 'out') => {
      const key = `${nomenclatureId}::${locationCode}`;
      const current = state.balances.get(key) ?? 0;
      const next = direction === 'in' ? current + qty : current - qty;
      if (next < 0) return false;
      state.balances.set(key, next);
      state.movements.push({ locationCode, nomenclatureId, qty, direction });
      return true;
    };
    for (const line of doc.lines) {
      const payload = typeof line.payloadJson === 'string' ? JSON.parse(line.payloadJson) : {};
      const nomenclatureId = String(payload.nomenclatureId ?? line.nomenclatureId ?? '');
      const qty = Number(line.qty ?? 0);
      if (!nomenclatureId || qty <= 0) continue;
      if (doc.docType === 'stock_transfer') {
        const from = String(payload.fromWarehouseId ?? header.fromWarehouseId ?? '');
        const to = String(payload.toWarehouseId ?? header.toWarehouseId ?? '');
        if (!apply(from, nomenclatureId, qty, 'out')) {
          return { ok: false, error: `Недостаточно остатка для ${nomenclatureId} на складе ${from}` };
        }
        apply(to, nomenclatureId, qty, 'in');
      } else {
        const to = String(payload.warehouseId ?? header.warehouseId ?? 'default');
        apply(to, nomenclatureId, qty, 'in');
      }
    }
    return { ok: true, id: doc.id, posted: true };
  }),
}));

vi.mock('../services/workOrderClosingService.js', () => ({
  resolvePartIdToNomenclatureMap: vi.fn(async (partIds: string[]) => new Map(partIds.map((id) => [id, `nom-${id}`]))),
}));

import { intakeRepairFundFromEngine, measureScrapFundDiscrepancies, returnScrapToRepairFund } from '../services/repairFundService.js';

const actor = { id: 'u1', username: 'tester' };
const ENGINE = 'engine-1';

function setBalance(nomenclatureId: string, locationCode: string, qty: number): void {
  state.balances.set(`${nomenclatureId}::${locationCode}`, qty);
}

function balanceOf(nomenclatureId: string, locationCode: string): number {
  return state.balances.get(`${nomenclatureId}::${locationCode}`) ?? 0;
}

function liveOperations(operationType: string): any[] {
  return state.operations.filter((row) => row.operationType === operationType && !row.deletedAt);
}

beforeEach(() => {
  state.operations = [];
  state.balances = new Map();
  state.documents = [];
  state.movements = [];
  state.docSeq = 0;
  vi.clearAllMocks();
});

describe('обратное движение «утиль → ремонтный фонд» (промт КАРМАНА #380)', () => {
  it('приход в фонд НЕ обходит локацию «утиль»: деталь сначала выходит из утиля, потом ложится в фонд', async () => {
    setBalance('nom-p1', 'scrap', 1);
    setBalance('nom-p1', 'repair_fund', 0);

    const result = await intakeRepairFundFromEngine({
      engineId: ENGINE,
      items: [{ partId: 'p1', partLabel: 'Поршень', qty: 1 }],
      actor,
    });

    expect(result.ok).toBe(true);
    // Деталь вышла из утиля — в утиле её больше нет.
    expect(balanceOf('nom-p1', 'scrap')).toBe(0);
    expect(balanceOf('nom-p1', 'repair_fund')).toBe(1);
    // Сначала выход из утиля, потом вход в фонд.
    expect(state.movements.map((m) => `${m.direction}:${m.locationCode}`)).toEqual(['out:scrap', 'in:repair_fund']);
    // Документ — перемещение «утиль → ремонтный фонд», а не приход в фонд.
    const doc = state.documents[0];
    expect(doc.docType).toBe('stock_transfer');
    const payload = JSON.parse(doc.payloadJson);
    expect(payload.fromWarehouseId).toBe('scrap');
    expect(payload.toWarehouseId).toBe('repair_fund');
    // След в истории — отдельная операция со своей причиной словами.
    const trace = liveOperations('scrap_to_repair_fund');
    expect(trace).toHaveLength(1);
    expect(String(trace[0].note)).toContain('Утиль');
    expect(liveOperations('repair_fund_intake')).toHaveLength(0);
  });

  it('приход в фонд из утиля ВОСПРОИЗВОДИТСЯ: повторный вызов не двигает остатки', async () => {
    setBalance('nom-p1', 'scrap', 1);
    setBalance('nom-p1', 'repair_fund', 0);

    const first = await intakeRepairFundFromEngine({
      engineId: ENGINE,
      items: [{ partId: 'p1', partLabel: 'Поршень', qty: 1 }],
      actor,
    });
    expect(first.ok).toBe(true);
    const afterFirst = { scrap: balanceOf('nom-p1', 'scrap'), fund: balanceOf('nom-p1', 'repair_fund') };
    expect(afterFirst).toEqual({ scrap: 0, fund: 1 });

    const second = await intakeRepairFundFromEngine({
      engineId: ENGINE,
      items: [{ partId: 'p1', partLabel: 'Поршень', qty: 1 }],
      actor,
    });
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.unchanged).toBe(true);
      expect(second.posted).toBe(0);
      expect(second.addedQty).toBe(0);
    }
    // Остатки те же — задвоения нет.
    expect({ scrap: balanceOf('nom-p1', 'scrap'), fund: balanceOf('nom-p1', 'repair_fund') }).toEqual(afterFirst);
    expect(liveOperations('scrap_to_repair_fund')).toHaveLength(1);
  });

  it('деталь, которой в утиле нет, по-прежнему заносится обычным приходом в фонд', async () => {
    setBalance('nom-p2', 'scrap', 0);
    setBalance('nom-p2', 'repair_fund', 0);

    const result = await intakeRepairFundFromEngine({
      engineId: ENGINE,
      items: [{ partId: 'p2', partLabel: 'Втулка', qty: 2 }],
      actor,
    });

    expect(result.ok).toBe(true);
    expect(balanceOf('nom-p2', 'repair_fund')).toBe(2);
    expect(balanceOf('nom-p2', 'scrap')).toBe(0);
    expect(state.documents[0].docType).toBe('inventory_opening');
    expect(liveOperations('repair_fund_intake')).toHaveLength(1);
    expect(liveOperations('scrap_to_repair_fund')).toHaveLength(0);
  });

  it('явное обратное движение выводит деталь из утиля в фонд и повтором не двоит', async () => {
    setBalance('nom-p3', 'scrap', 2);
    setBalance('nom-p3', 'repair_fund', 0);

    const first = await returnScrapToRepairFund({
      engineId: ENGINE,
      items: [{ partId: 'p3', partLabel: 'Шатун', qty: 1 }],
      actor,
    });
    expect(first.ok).toBe(true);
    expect(balanceOf('nom-p3', 'scrap')).toBe(1);
    expect(balanceOf('nom-p3', 'repair_fund')).toBe(1);

    const second = await returnScrapToRepairFund({
      engineId: ENGINE,
      items: [{ partId: 'p3', partLabel: 'Шатун', qty: 1 }],
      actor,
    });
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.unchanged).toBe(true);
      expect(second.movedQty).toBe(0);
    }
    expect(balanceOf('nom-p3', 'scrap')).toBe(1);
    expect(balanceOf('nom-p3', 'repair_fund')).toBe(1);
  });

  it('обратное движение отказывает, когда в утиле не хватает деталей', async () => {
    setBalance('nom-p4', 'scrap', 0);
    setBalance('nom-p4', 'repair_fund', 0);

    const result = await returnScrapToRepairFund({
      engineId: ENGINE,
      items: [{ partId: 'p4', partLabel: 'Коленвал', qty: 1 }],
      actor,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('утиль');
    expect(state.documents).toHaveLength(0);
    expect(balanceOf('nom-p4', 'repair_fund')).toBe(0);
  });

  it('замер расхождений показывает деталь, которая учтена в фонде, но лежит в утиле', async () => {
    setBalance('nom-p5', 'scrap', 3);
    setBalance('nom-p5', 'repair_fund', 1);
    state.operations.push({
      id: 'op-1',
      operationType: 'repair_fund_intake',
      engineEntityId: ENGINE,
      metaJson: JSON.stringify({ kind: 'repair_fund_intake', items: [{ nomenclatureId: 'nom-p5', partLabel: 'Гильза', qty: 1 }] }),
      deletedAt: null,
      updatedAt: 1,
    });

    const measured = await measureScrapFundDiscrepancies();
    expect(measured.ok).toBe(true);
    if (!measured.ok) return;
    expect(measured.discrepancies).toHaveLength(1);
    const first = measured.discrepancies[0];
    expect(first).toBeDefined();
    if (!first) return;
    expect(first.nomenclatureId).toBe('nom-p5');
    expect(first.scrapQty).toBe(3);
    expect(first.qty).toBe(1);
    expect(measured.totalQty).toBe(1);
  });
});
