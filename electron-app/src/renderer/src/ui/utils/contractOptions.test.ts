import { describe, expect, it } from 'vitest';

import {
  contractOptionLabel,
  contractSearchOptions,
  mergeContractOptionRows,
  type ContractOptionRow,
} from './contractOptions.js';

const strictContract: ContractOptionRow = {
  id: '731d6c49-0976-4728-a083-cba23ddf0541',
  number: '2224187909981442245221302/Д/1/1-1133р/2026-2027',
  internal_number: '32/ГОЗ-26',
  customer_id: '7dc01d0f-1d0a-4386-9553-5ccd97384a14',
  sections_json: JSON.stringify({ primary: { customerId: '7dc01d0f-1d0a-4386-9553-5ccd97384a14' }, addons: [] }),
};

const eavOnly: ContractOptionRow = {
  id: 'aaaaaaaa-0000-4000-8000-000000000001',
  displayName: 'Старый договор из EAV',
  searchText: 'старый договор',
};

describe('подсказки договоров (строгая таблица + EAV)', () => {
  it('строгий договор виден по основному номеру, а не по внутреннему и не по UUID', () => {
    const options = contractSearchOptions([strictContract]);
    expect(options).toHaveLength(1);
    expect(options[0]?.label).toBe('2224187909981442245221302/Д/1/1-1133р/2026-2027');
  });

  it('внутренний номер остаётся в поиске и подписывает договор без основного номера', () => {
    const options = contractSearchOptions([strictContract]);
    expect(options[0]?.searchText).toContain('32/ГОЗ-26');
    expect(contractOptionLabel({ id: 'no-number', internal_number: '32/ГОЗ-26' })).toBe('32/ГОЗ-26');
  });

  it('поиск находит договор по заказчику — фильтр поля двигателя работает', () => {
    const options = contractSearchOptions([strictContract]);
    expect(options[0]?.searchText).toContain('7dc01d0f-1d0a-4386-9553-5ccd97384a14');
    expect(options[0]?.searchText).toContain('2224187909981442245221302');
  });

  it('легаси-договор из EAV не теряется и не дублируется', () => {
    const merged = mergeContractOptionRows([strictContract], [eavOnly, { ...eavOnly, id: strictContract.id }]);
    expect(merged.map((row) => row.id)).toEqual([strictContract.id, eavOnly.id]);
    expect(contractOptionLabel(eavOnly)).toBe('Старый договор из EAV');
  });

  it('договор без номера в обоих источниках показывает id, а не пустую строку', () => {
    expect(contractOptionLabel({ id: 'bare-id' })).toBe('bare-id');
  });
});
