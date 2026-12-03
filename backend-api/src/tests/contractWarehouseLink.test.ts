import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getTableName } from 'drizzle-orm';

/**
 * Промт КАРМАНА #877: связь «контракт ↔ складской документ ↔ движения».
 *
 * Проверяем ровно то, что проверяемо без живой базы:
 *   • складской документ ссылается на договор ИДЕЯЛЬНОЙ ссылкой (выдуманный договор
 *     не принимается, п.9);
 *   • приход из карточки контракта заполняется по контракту: контрагент из договора,
 *     режим прихода «оприходование по контракту», основание — договор (п.5–7);
 *   • договор пишется в ДВИЖЕНИЕ прихода (п.11);
 *   • списание позиции, пришедшей по договору, наследует тот же договор (п.13).
 *
 * Мок БД повторяет порядок select'ов сервиса (очередь ответов), вставки собираются
 * в массив — по нему и смотрим, что записалось в erp_reg_stock_movements.
 */

const selectQueue: any[] = [];
const inserted: Array<{ table: unknown; values: unknown }> = [];

vi.mock('../database/db.js', () => {
  const makeChain = () => {
    const chain: any = {
      from: vi.fn(() => chain),
      where: vi.fn(() => chain),
      orderBy: vi.fn(() => chain),
      limit: vi.fn(() => chain),
      then: (resolve: (v: any) => any, reject?: (e: any) => any) =>
        Promise.resolve(selectQueue.length > 0 ? selectQueue.shift() : []).then(resolve, reject),
    };
    return chain;
  };
  const db: any = {
    select: vi.fn(() => makeChain()),
    update: vi.fn(() => ({
      set: vi.fn(() => ({ where: vi.fn(async () => ({})), with: vi.fn(async () => ({})) })),
    })),
    insert: vi.fn((table: unknown) => ({
      values: vi.fn(async (values: unknown) => {
        inserted.push({ table, values });
        return {};
      }),
      onConflictDoUpdate: vi.fn(async () => ({})),
    })),
    delete: vi.fn(() => ({ where: vi.fn(async () => ({})) })),
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(db)),
  };
  return { db };
});

vi.mock('../ledger/ledgerService.js', () => ({ signAndAppendDetailed: vi.fn() }));

import { erpRegStockMovements } from '../database/schema.js';
import {
  createContractReceiptDocument,
  createWarehouseDocument,
  postWarehouseDocument,
} from '../services/warehouseService.js';
const actor = { id: 'u1', username: 'tester', role: 'admin' };
const WAREHOUSE_UUID = '11111111-1111-1111-1111-111111111111';
const CONTRACT_ID = '22222222-2222-2222-2222-222222222222';
const NOMENCLATURE_ID = '33333333-3333-3333-3333-333333333333';
const COUNTERPARTY_ID = '44444444-4444-4444-4444-444444444444';

function contractRow() {
  return {
    id: CONTRACT_ID,
    number: '20/ГОЗ-25',
    internalNumber: '20/ГОЗ-25',
    gozName: null,
    customerId: COUNTERPARTY_ID,
  };
}

function movements(): unknown[] {
  return inserted
    .filter((row) => row.table === erpRegStockMovements)
    .flatMap((row) => (Array.isArray(row.values) ? row.values : [row.values]));
}

function headers(): Array<Record<string, unknown>> {
  return inserted
    .filter((row) => getTableName(row.table as never) === 'erp_document_headers')
    .flatMap((row) => (Array.isArray(row.values) ? row.values : [row.values])) as Array<Record<string, unknown>>;
}

beforeEach(() => {
  selectQueue.length = 0;
  inserted.length = 0;
  vi.clearAllMocks();
});

describe('договор в складском документе — настоящая ссылка (п.9)', () => {
  it('выдуманный договор не принимается и говорит почему', async () => {
    selectQueue.push([]); // договора нет
    const result = await createWarehouseDocument({
      docType: 'stock_receipt',
      docNo: 'ПРИХ-1',
      header: { contractId: '00000000-0000-0000-0000-000000000000' },
      lines: [],
      actor,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('Договор не найден');
  });

  it('существующий договор пишется в шапку документа', async () => {
    selectQueue.push([contractRow()]);
    const result = await createWarehouseDocument({
      docType: 'stock_receipt',
      docNo: 'ПРИХ-1',
      header: { contractId: CONTRACT_ID },
      lines: [],
      actor,
    });
    expect(result.ok).toBe(true);
    const payload = JSON.parse(String(headers()[0]?.payloadJson ?? '{}')) as Record<string, unknown>;
    expect(payload.contractId).toBe(CONTRACT_ID);
  });
});

describe('приход из карточки контракта (п.5–7)', () => {
  it('заполняется по контракту и сразу проводится', async () => {
    selectQueue.push(
      [contractRow()], // readContractRow в createContractReceiptDocument
      [{ id: NOMENCLATURE_ID, name: 'Вкладыш' }], // номенклатура позиции
      [contractRow()], // проверка договора в createWarehouseDocument
      [{ id: 'doc-1', docType: 'stock_receipt', status: 'planned', payloadJson: JSON.stringify({ contractId: CONTRACT_ID, warehouseId: WAREHOUSE_UUID, sourceType: 'contract_receipt' }), updatedAt: 1, createdAt: 1 }], // шапка на проводке
      [{ id: 'line-1', headerId: 'doc-1', lineNo: 1, qty: 1, price: null, partCardId: null, payloadJson: JSON.stringify({ nomenclatureId: NOMENCLATURE_ID, warehouseId: WAREHOUSE_UUID }), createdAt: 1, updatedAt: 1 }], // строки
      [{ id: NOMENCLATURE_ID }], // номенклатура на проводке
      [], // резервы
      [{ id: 'bal-1', qty: 0, reservedQty: 0 }], // остаток
      [], // остатки после проводки
      [], // движения после проводки
    );

    const result = await createContractReceiptDocument({
      contractId: CONTRACT_ID,
      nomenclatureId: NOMENCLATURE_ID,
      qty: 1,
      warehouseId: WAREHOUSE_UUID,
      actor,
    });
    expect(result.ok, JSON.stringify(result)).toBe(true);

    const payload = JSON.parse(String(headers()[0]?.payloadJson ?? '{}')) as Record<string, unknown>;
    expect(payload.contractId).toBe(CONTRACT_ID);
    expect(payload.sourceType).toBe('contract_receipt');
    expect(payload.counterpartyId).toBe(COUNTERPARTY_ID);
    expect(String(payload.warehouseId ?? '')).toBe(WAREHOUSE_UUID);

    const movementRows = movements();
    expect(movementRows.length).toBe(1);
    expect((movementRows[0] as { contractId?: string }).contractId).toBe(CONTRACT_ID);
  });
});

describe('договор попадает в регистр движений (п.11)', () => {
  it('приход по договору пишет договор в движение', async () => {
    selectQueue.push(
      [{ id: 'doc-2', docType: 'stock_receipt', status: 'planned', payloadJson: JSON.stringify({ contractId: CONTRACT_ID, warehouseId: WAREHOUSE_UUID }), updatedAt: 1, createdAt: 1 }],
      [{ id: 'line-2', headerId: 'doc-2', lineNo: 1, qty: 3, price: null, partCardId: null, payloadJson: JSON.stringify({ nomenclatureId: NOMENCLATURE_ID, warehouseId: WAREHOUSE_UUID }), createdAt: 1, updatedAt: 1 }],
      [{ id: NOMENCLATURE_ID }],
      [], // резервы
      [{ id: 'bal-2', qty: 0, reservedQty: 0 }],
      [],
      [],
    );

    const result = await postWarehouseDocument({ documentId: 'doc-2', actor });
    expect(result.ok).toBe(true);
    const movementRows = movements();
    expect(movementRows.length).toBe(1);
    expect((movementRows[0] as { contractId?: string }).contractId).toBe(CONTRACT_ID);
  });
});

describe('списание несёт тот же контракт (п.13)', () => {
  it('позиция, пришедшая по договору, списывается с тем же договором', async () => {
    selectQueue.push(
      [{ id: 'doc-3', docType: 'stock_writeoff', status: 'draft', payloadJson: JSON.stringify({ warehouseId: WAREHOUSE_UUID }), updatedAt: 1, createdAt: 1 }],
      [{ id: 'line-3', headerId: 'doc-3', lineNo: 1, qty: 1, price: null, partCardId: null, payloadJson: JSON.stringify({ nomenclatureId: NOMENCLATURE_ID, warehouseId: WAREHOUSE_UUID }), createdAt: 1, updatedAt: 1 }],
      [{ contractId: CONTRACT_ID }], // последний приход этой позиции — по договору
      [{ id: NOMENCLATURE_ID }],
      [], // резервы
      [{ id: 'bal-3', qty: 5, reservedQty: 0 }],
      [],
      [],
    );

    const result = await postWarehouseDocument({ documentId: 'doc-3', actor });
    expect(result.ok).toBe(true);
    const movementRows = movements();
    expect(movementRows.length).toBe(1);
    expect((movementRows[0] as { contractId?: string }).contractId).toBe(CONTRACT_ID);
  });
});
