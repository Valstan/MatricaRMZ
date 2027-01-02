import { describe, expect, it } from 'vitest';

import {
  attributeDefs,
  attributeValues,
  entities,
  entityTypes,
  erpContracts,
} from '../../database/schema.js';
import { loadSnapshot } from './context.js';

/**
 * B6.2-1b — оверлей строгой строки договора в снапшоте отчётов.
 *
 * Замороженные коды договора (`status`, `engine_count_total`, `contract_amount_rub`,
 * `contract_sections` и др.) пишет только строгая дверь, поэтому отчёт обязан читать
 * их из `erp_contracts`, а не из устаревшего EAV-следа.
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

const OLD_SECTIONS = { primary: { number: 'СТАРЫЙ', customerId: 'cp-old' }, addons: [] };
const NEW_SECTIONS = { primary: { number: 'НОВЫЙ', customerId: 'cp-new' }, addons: [] };

function baseTables(): Map<unknown, Row[] | Error> {
  return new Map<unknown, Row[] | Error>([
    [entityTypes, [{ id: 't-con', code: 'contract' }, { id: 't-emp', code: 'employee' }]],
    [entities, [{ id: 'c1', typeId: 't-con' }, { id: 'e1', typeId: 't-emp' }]],
    [
      attributeDefs,
      [
        { id: 'd-sections', code: 'contract_sections' },
        { id: 'd-status', code: 'status' },
        { id: 'd-count', code: 'engine_count_total' },
        { id: 'd-amount', code: 'contract_amount_rub' },
      ],
    ],
    [
      attributeValues,
      [
        { entityId: 'c1', attributeDefId: 'd-sections', valueJson: JSON.stringify(OLD_SECTIONS) },
        { entityId: 'c1', attributeDefId: 'd-status', valueJson: JSON.stringify('draft') },
        { entityId: 'c1', attributeDefId: 'd-count', valueJson: JSON.stringify(1) },
        { entityId: 'c1', attributeDefId: 'd-amount', valueJson: JSON.stringify(100) },
      ],
    ],
  ]);
}

describe('loadSnapshot — строгая строка договора (B6.2-1b)', () => {
  it('замороженные коды договора берутся из строгой реплики', async () => {
    const tables = baseTables();
    tables.set(erpContracts, [
      {
        id: 'c1',
        deletedAt: null,
        sectionsJson: JSON.stringify(NEW_SECTIONS),
        status: 'active',
        engineCountTotal: 5,
        contractAmountRub: 500,
      },
      // Чужая строка и снятая строка не влияют на снапшот.
      { id: 'e1', deletedAt: null, status: 'foreign' },
      { id: 'c-deleted', deletedAt: 5, status: 'deleted' },
    ]);

    const snapshot = await loadSnapshot(stubDb(tables));
    const attrs = snapshot.attrsByEntity.get('c1') ?? {};
    expect(attrs.contract_sections).toEqual(NEW_SECTIONS);
    expect(attrs.status).toBe('active');
    expect(attrs.engine_count_total).toBe(5);
    expect(attrs.contract_amount_rub).toBe(500);
    expect(snapshot.attrsByEntity.get('e1')?.status).toBeUndefined();
  });

  it('без таблицы строгой реплики отчёт остаётся на EAV и не падает', async () => {
    const tables = baseTables();
    tables.set(erpContracts, new Error('no such table: erp_contracts'));

    const snapshot = await loadSnapshot(stubDb(tables));
    const attrs = snapshot.attrsByEntity.get('c1') ?? {};
    expect(attrs.contract_sections).toEqual(OLD_SECTIONS);
    expect(attrs.status).toBe('draft');
    expect(attrs.engine_count_total).toBe(1);
    expect(attrs.contract_amount_rub).toBe(100);
  });
});
