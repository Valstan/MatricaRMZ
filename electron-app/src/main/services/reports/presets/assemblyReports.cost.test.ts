import { beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({ rows: [] as any[], priceRows: [] as any[] }));

vi.mock('../../assemblyLineService.js', () => ({
  assemblyLinesList: vi.fn(async () => ({ ok: true, rows: mock.rows })),
}));
vi.mock('../../httpClient.js', () => ({
  httpAuthed: vi.fn(async () => ({ ok: true, status: 200, json: { ok: true, rows: mock.priceRows } })),
}));

import { buildAssemblyCompositionReport, buildRepairFundReservesReport } from './assembly.js';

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

function line(overrides: Record<string, unknown> = {}) {
  return {
    id: 'line-1',
    visitId: 'visit-1',
    engineEntityId: 'engine-1',
    nomenclatureId: 'nom-1',
    partInstanceId: 'instance-1',
    qty: 2,
    status: 'installed',
    note: null,
    createdBy: 'tester',
    createdAt: 1_000,
    updatedAt: 1_000,
    installedAt: 2_500,
    removedAt: null,
    serialNumber: 'A-1',
    ...overrides,
  };
}

const ctx = { sysDb: {} as any, apiBaseUrl: 'http://test' };

beforeEach(() => {
  mock.rows = [];
  mock.priceRows = [];
});

describe('assembly reports: стоимость по фактической цене прихода', () => {
  it('«Из чего собран двигатель»: цена серийной строки и сумма по количеству', async () => {
    mock.rows = [line({ qty: 2, installedAt: 2_500, serialNumber: 'A-1' })];
    mock.priceRows = [
      {
        nomenclatureId: 'nom-1',
        price: 100,
        payloadJson: JSON.stringify({ serialNumbers: ['A-1'] }),
        docDate: 1_000,
        createdAt: 1_000,
        lineNo: 1,
      },
      {
        nomenclatureId: 'nom-1',
        price: 120,
        payloadJson: null,
        docDate: 2_000,
        createdAt: 2_000,
        lineNo: 1,
      },
    ];
    const result = await buildAssemblyCompositionReport(emptyDb(), undefined, ctx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0]?.priceRub).toBe(100);
    expect(result.rows[0]?.amountRub).toBe(200);
    expect(result.totals?.totalAmountRub).toBe(200);
    expect(result.footerNotes?.[0]).toContain('фактическая цена приходной строки');
  });

  it('«Резервы ремфонда»: цена на дату резерва и оговорка о строках без цены', async () => {
    mock.rows = [line({ status: 'reserved', createdAt: 1_500, installedAt: null, serialNumber: 'B-2' })];
    const result = await buildRepairFundReservesReport(emptyDb(), undefined, ctx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows[0]?.priceRub).toBeNull();
    expect(result.rows[0]?.amountRub).toBeNull();
    expect(result.totals?.totalAmountRub).toBe(0);
    expect(result.footerNotes).toContain('Строк без цены: 1.');
  });
});
