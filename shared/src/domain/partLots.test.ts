import { describe, expect, it } from 'vitest';

import {
  buildPartLotReportFromLots,
  computePartLotBalance,
  partLotNextStates,
  planPartLotMove,
  planPartLotReceipt,
  type PartLotBalance,
  type PartLotMovementLike,
  type PartLotRecord,
} from './partLots.js';

function movements(rows: Array<[number, string | null, string]>): PartLotMovementLike[] {
  return rows.map(([qty, fromState, toState]) => ({ qty, fromState, toState }));
}

describe('partLots: баланс партии', () => {
  it('частичные приходы копятся в одной партии', () => {
    const balance = computePartLotBalance(
      movements([
        [20, null, 'incoming'],
        [4, null, 'incoming'],
      ]),
    );
    expect(balance.received).toBe(24);
    expect(balance.byState.incoming).toBe(24);
    expect(balance.atPlant).toBe(24);
  });

  it('7 отремонтировали и отгрузили — остальные 17 на заводе', () => {
    const balance = computePartLotBalance(
      movements([
        [24, null, 'incoming'],
        [24, 'incoming', 'in_repair'],
        [7, 'in_repair', 'ready'],
        [7, 'ready', 'shipped'],
      ]),
    );
    expect(balance.received).toBe(24);
    expect(balance.byState.incoming).toBe(0);
    expect(balance.byState.in_repair).toBe(17);
    expect(balance.byState.ready).toBe(0);
    expect(balance.byState.shipped).toBe(7);
    expect(balance.atPlant).toBe(17);
    expect(balance.repaired).toBe(7);
  });

  it('поступило = на заводе + отгружено + списано', () => {
    const balance = computePartLotBalance(
      movements([
        [24, null, 'incoming'],
        [5, 'incoming', 'scrapped'],
        [9, 'incoming', 'ready'],
        [9, 'ready', 'shipped'],
      ]),
    );
    expect(balance.received).toBe(balance.atPlant + balance.shipped + balance.scrapped);
    expect(balance.received).toBe(24);
    expect(balance.scrapped).toBe(5);
    expect(balance.shipped).toBe(9);
    expect(balance.atPlant).toBe(10);
  });

  it('возврат из готово в ремонт снимает «отремонтировано»', () => {
    const balance = computePartLotBalance(
      movements([
        [10, null, 'incoming'],
        [10, 'incoming', 'ready'],
        [3, 'ready', 'in_repair'],
      ]),
    );
    expect(balance.byState.ready).toBe(7);
    expect(balance.byState.in_repair).toBe(3);
    expect(balance.repaired).toBe(7);
  });

  it('незнакомые состояния и нули не ломают баланс', () => {
    const balance = computePartLotBalance([
      { qty: 0, fromState: null, toState: 'incoming' },
      { qty: 5, fromState: null, toState: 'unknown' },
      { qty: 5, fromState: 'unknown', toState: 'ready' },
    ]);
    expect(balance.byState).toEqual({
      incoming: 0,
      in_defect: 0,
      in_repair: 0,
      ready: 0,
      shipped: 0,
      scrapped: 0,
    });
  });
});

describe('partLots: правила движений', () => {
  const base = computePartLotBalance(movements([[24, null, 'incoming']]));

  it('приход только положительным целым', () => {
    expect(planPartLotReceipt(20).ok).toBe(true);
    expect(planPartLotReceipt(0).ok).toBe(false);
    expect(planPartLotReceipt(-1).ok).toBe(false);
  });

  it('нельзя взять больше, чем есть на этапе', () => {
    const result = planPartLotMove(base, 'incoming', 'in_repair', 25);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('есть 24');
  });

  it('отгрузить можно только готовое', () => {
    const inRepair = computePartLotBalance(
      movements([
        [24, null, 'incoming'],
        [7, 'incoming', 'in_repair'],
      ]),
    );
    expect(planPartLotMove(inRepair, 'in_repair', 'shipped', 7).ok).toBe(false);
    expect(planPartLotMove(computePartLotBalance(movements([[24, null, 'incoming'], [7, 'incoming', 'ready']])), 'ready', 'shipped', 7).ok).toBe(true);
  });

  it('из терминального состояния движение невозможно', () => {
    const shipped = computePartLotBalance(
      movements([
        [10, null, 'incoming'],
        [10, 'incoming', 'ready'],
        [10, 'ready', 'shipped'],
      ]),
    );
    expect(planPartLotMove(shipped, 'shipped', 'ready', 1).ok).toBe(false);
    expect(partLotNextStates('shipped')).toEqual([]);
    expect(partLotNextStates('scrapped')).toEqual([]);
  });

  it('списать можно из любого состояния на заводе', () => {
    expect(partLotNextStates('incoming')).toContain('scrapped');
    expect(partLotNextStates('in_repair')).toContain('scrapped');
    expect(partLotNextStates('ready')).toContain('scrapped');
  });

  it('отгружено доступно только из готово, обратно в incoming нельзя', () => {
    expect(partLotNextStates('ready')).toContain('shipped');
    expect(partLotNextStates('incoming')).not.toContain('incoming');
    expect(partLotNextStates('in_repair')).not.toContain('shipped');
  });
});

function lot(partial: {
  nomenclatureId: string;
  nomenclatureName: string;
  balance: PartLotBalance;
  plannedQty?: number;
}): PartLotRecord {
  return {
    id: 'lot-' + partial.nomenclatureId,
    lotNo: 'П-000001',
    contractId: 'c1',
    contractSection: null,
    contractLabel: 'Д-1',
    nomenclatureId: partial.nomenclatureId,
    nomenclatureName: partial.nomenclatureName,
    nomenclatureCode: null,
    plannedQty: partial.plannedQty ?? 0,
    note: null,
    createdBy: null,
    createdAt: 1,
    updatedAt: 1,
    balance: partial.balance,
  };
}

describe('partLots: отчёт по договору', () => {
  it('суммирует партии по номенклатуре и считает итог', () => {
    const balanceA = computePartLotBalance(
      movements([
        [20, null, 'incoming'],
        [7, 'incoming', 'ready'],
        [7, 'ready', 'shipped'],
      ]),
    );
    const balanceB = computePartLotBalance(movements([[5, null, 'incoming']]));
    const balanceC = computePartLotBalance(
      movements([
        [10, null, 'incoming'],
        [4, 'incoming', 'scrapped'],
      ]),
    );
    const { rows, total } = buildPartLotReportFromLots([
      lot({ nomenclatureId: 'n1', nomenclatureName: 'Люлька 1', balance: balanceA, plannedQty: 24 }),
      lot({ nomenclatureId: 'n1', nomenclatureName: 'Люлька 1', balance: balanceB, plannedQty: 24 }),
      lot({ nomenclatureId: 'n2', nomenclatureName: 'Каркас', balance: balanceC, plannedQty: 15 }),
    ]);
    expect(rows.map((r) => r.nomenclatureId)).toEqual(['n2', 'n1']);
    const n1 = rows.find((r) => r.nomenclatureId === 'n1')!;
    expect(n1.lots).toBe(2);
    expect(n1.plan).toBe(48);
    expect(n1.received).toBe(25);
    expect(n1.shipped).toBe(7);
    expect(n1.repaired).toBe(7);
    expect(n1.atPlant).toBe(18);
    expect(total.lots).toBe(3);
    expect(total.plan).toBe(63);
    expect(total.received).toBe(35);
    expect(total.shipped).toBe(7);
    expect(total.scrapped).toBe(4);
    expect(total.atPlant).toBe(24);
  });

  it('позиция договора без прихода видна в отчёте с планом и нулями', () => {
    const balanceA = computePartLotBalance(movements([[20, null, 'incoming']]));
    const { rows, total } = buildPartLotReportFromLots(
      [lot({ nomenclatureId: 'n1', nomenclatureName: 'Люлька 1', balance: balanceA, plannedQty: 24 })],
      [
        { nomenclatureId: 'n1', nomenclatureName: 'Люлька 1', nomenclatureCode: null, plannedQty: 24 },
        { nomenclatureId: 'n2', nomenclatureName: 'Каркас', nomenclatureCode: 'K-2', plannedQty: 15 },
      ],
    );
    const empty = rows.find((r) => r.nomenclatureId === 'n2')!;
    expect(empty.plan).toBe(15);
    expect(empty.received).toBe(0);
    expect(empty.atPlant).toBe(0);
    expect(empty.repaired).toBe(0);
    expect(empty.shipped).toBe(0);
    // План существующей партии не удваивается планом позиции договора.
    expect(rows.find((r) => r.nomenclatureId === 'n1')!.plan).toBe(24);
    expect(total.plan).toBe(39);
    expect(total.received).toBe(20);
    expect(total.atPlant).toBe(20);
  });
});
