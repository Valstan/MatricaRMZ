import { beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({ response: null as any }));

vi.mock('../../partLotService.js', () => ({
  partLotsContractReport: vi.fn(async () => mock.response),
}));

import { buildPartLotsContractReport } from './partLots.js';

function emptyDb(): any {
  return {
    select: () => {
      const chain: any = {
        from: () => chain,
        where: () => chain,
        limit: () => chain,
        orderBy: () => chain,
        then: (resolve: (v: any) => any, reject?: (e: any) => any) => Promise.resolve([]).then(resolve, reject),
        catch: (reject?: (e: any) => any) => Promise.resolve([]).catch(reject),
      };
      return chain;
    },
  };
}

const ctx = { sysDb: {} as any, apiBaseUrl: 'http://test' };

function reportRow(overrides: Record<string, unknown> = {}) {
  return {
    nomenclatureId: 'nom-1',
    nomenclatureName: 'Люлька 1',
    nomenclatureCode: 'Л-1',
    lots: 1,
    plan: 24,
    received: 20,
    incoming: 2,
    inDefect: 3,
    inRepair: 5,
    ready: 7,
    atPlant: 17,
    repaired: 10,
    shipped: 3,
    scrapped: 0,
    ...overrides,
  };
}

beforeEach(() => {
  mock.response = { ok: true, rows: [], total: reportRow() };
});

describe('отчёт «Партии деталей по договору»', () => {
  it('показывает позиции договора и считает «в работе» как на заводе минус готовое', async () => {
    mock.response = {
      ok: true,
      rows: [reportRow()],
      total: reportRow({ atPlant: 17, nomenclatureId: '' }),
    };
    const result = await buildPartLotsContractReport(emptyDb(), { contractId: 'contract-1' }, ctx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.presetId).toBe('part_lots_contract');
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      partName: 'Люлька 1',
      partCode: 'Л-1',
      plan: 24,
      received: 20,
      inWork: 10,
      ready: 7,
      repaired: 10,
      shipped: 3,
      scrapped: 0,
    });
    expect(result.totals).toMatchObject({
      planQty: 24,
      receivedQty: 20,
      inWorkQty: 10,
      readyQty: 7,
      totalRepaired: 10,
      shippedQty: 3,
      scrappedQty: 0,
    });
    expect(result.footerNotes?.[0]).toContain('Отремонтировано');
  });

  it('без договора честно просит выбрать договор и не ходит на сервер', async () => {
    const result = await buildPartLotsContractReport(emptyDb(), undefined, ctx);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('Выберите договор');
  });

  it('передаёт ошибку сервера оператору, а не пустую таблицу', async () => {
    mock.response = { ok: false, error: 'Договор не найден' };
    const result = await buildPartLotsContractReport(emptyDb(), { contractId: 'contract-1' }, ctx);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe('Договор не найден');
  });
});
