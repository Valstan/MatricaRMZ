import { describe, expect, it } from 'vitest';

import {
  attributeDefs,
  attributeValues,
  directoryDepartments,
  employees,
  entities,
  entityTypes,
  erpEngineCards,
  erpEngineNumbers,
  users,
} from '../../database/schema.js';
import { loadSnapshot } from './context.js';

/**
 * B6.2-0 — оверлей строгой карточки двигателя в снапшоте отчётов.
 *
 * Коды `engine` заморожены для EAV-записи: дверь карточки пишет только `erp_engine_cards`,
 * поэтому EAV-строка устаревает (сверщик `engines:parity` на стенде: строгая карточка новее
 * EAV по `shipment_invoice`). Отчёт обязан печатать строгое значение, но только по
 * замороженным кодам — у незамороженных (`defect_date`) колонок нет.
 */

type Row = Record<string, unknown>;

function chainFor(value: Row[] | Error) {
  const run = () => (value instanceof Error ? Promise.reject(value) : Promise.resolve(value));
  const chain: Record<string, unknown> = {};
  chain.where = () => chain;
  chain.limit = () => chain;
  chain.orderBy = () => chain;
  chain.innerJoin = () => chain;
  chain.then = (resolve: (v: Row[]) => unknown, reject: (e: unknown) => unknown) => run().then(resolve, reject);
  chain.catch = (fn: (e: unknown) => unknown) => run().catch(fn);
  return chain;
}

function stubDb(byTable: Map<unknown, Row[] | Error>) {
  return {
    select() {
      return {
        from(table: unknown) {
          return chainFor(byTable.get(table) ?? []);
        },
      };
    },
  } as never;
}

function baseTables(): Map<unknown, Row[] | Error> {
  return new Map<unknown, Row[] | Error>([
    [entityTypes, [{ id: 't-eng', code: 'engine' }, { id: 't-emp', code: 'employee' }]],
    [entities, [{ id: 'g1', typeId: 't-eng' }, { id: 'e1', typeId: 't-emp' }]],
    [
      attributeDefs,
      [
        { id: 'd-inv', code: 'shipment_invoice' },
        { id: 'd-defect', code: 'defect_date' },
      ],
    ],
    [
      attributeValues,
      [
        { entityId: 'g1', attributeDefId: 'd-inv', valueJson: JSON.stringify('СТАРАЯ ТТН') },
        { entityId: 'g1', attributeDefId: 'd-defect', valueJson: JSON.stringify(123) },
      ],
    ],
    [erpEngineNumbers, []],
    [directoryDepartments, []],
    [employees, []],
    [users, []],
  ]);
}

describe('loadSnapshot — строгие карточки двигателей (B6.2-0)', () => {
  it('замороженный код берётся из строгой реплики, незамороженный остаётся EAV', async () => {
    const tables = baseTables();
    tables.set(erpEngineCards, [
      { id: 'g1', deletedAt: null, engineNumber: 'Д-1', shipmentInvoice: 'НОВАЯ ТТН' },
      // Чужая строка (не двигатель) и снятая строка не влияют на снапшот.
      { id: 'e1', deletedAt: null, engineNumber: 'НЕ ДВИГАТЕЛЬ' },
      { id: 'g-deleted', deletedAt: 5, engineNumber: 'СНЯТ' },
    ]);

    const snapshot = await loadSnapshot(stubDb(tables));
    const attrs = snapshot.attrsByEntity.get('g1') ?? {};
    expect(attrs.shipment_invoice).toBe('НОВАЯ ТТН');
    expect(attrs.engine_number).toBe('Д-1');
    expect(attrs.defect_date).toBe(123);
    // Членство сущностей не трогаем: карточка остаётся EAV-сущностью типа engine.
    expect(snapshot.entitiesById.get('g1')?.typeId).toBe('t-eng');
    expect(snapshot.attrsByEntity.get('e1')?.engine_number).toBeUndefined();
  });

  it('без таблицы строгой реплики отчёт остаётся на EAV и не падает', async () => {
    const tables = baseTables();
    tables.set(erpEngineCards, new Error('no such table: erp_engine_cards'));

    const snapshot = await loadSnapshot(stubDb(tables));
    const attrs = snapshot.attrsByEntity.get('g1') ?? {};
    expect(attrs.shipment_invoice).toBe('СТАРАЯ ТТН');
    expect(attrs.engine_number).toBeUndefined();
  });
});
