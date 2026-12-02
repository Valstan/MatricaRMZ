import { describe, expect, it } from 'vitest';

import {
  CONTRACT_PART_RECEIPT_RULE,
  CONTRACT_POSITION_RECEIPT_STATE_LABELS,
  WAREHOUSE_INCOMING_SOURCE_LABELS,
  WAREHOUSE_WRITEOFF_REASON_CONTRACT_CODE,
  WAREHOUSE_WRITEOFF_REASON_CONTRACT_LABEL,
  WarehouseIncomingSourceType,
  contractPositionReceiptState,
  warehouseIncomingSourceLabel,
} from './warehouse.js';

/**
 * Промт КАРМАНА #877: одна кнопка добавления позиции в карточке контракта и приход
 * на склад по контракту.
 *
 * Здесь держим ДОМЕН: словарь режимов прихода (в нём появилось «оприходование по
 * контракту»), правило «план и факт — разные вещи» и собственную причину списания
 * по договору. Экраны и сервер проверяют свои части.
 */

describe('режим прихода «оприходование по контракту»', () => {
  it('режим есть в словаре и отличается от прихода от поставщика', () => {
    expect(WarehouseIncomingSourceType.ContractReceipt).toBe('contract_receipt');
    expect(WAREHOUSE_INCOMING_SOURCE_LABELS.contract_receipt).toBe('Оприходование по контракту');
    expect(WAREHOUSE_INCOMING_SOURCE_LABELS.supplier_purchase).not.toBe(
      WAREHOUSE_INCOMING_SOURCE_LABELS.contract_receipt,
    );
  });

  it('приход от поставщика и давальческий приход остались на своих местах', () => {
    expect(WAREHOUSE_INCOMING_SOURCE_LABELS.supplier_purchase).toBe('Закупка у поставщика');
    expect(WAREHOUSE_INCOMING_SOURCE_LABELS.customer_supplied).toBe('Давальческий приход');
    expect(WAREHOUSE_INCOMING_SOURCE_LABELS.opening_balance).toBe('Начальные остатки');
  });

  it('подпись режима берётся из того же словаря, а не из второго списка', () => {
    expect(warehouseIncomingSourceLabel('contract_receipt')).toBe('Оприходование по контракту');
    expect(warehouseIncomingSourceLabel('supplier_purchase')).toBe('Закупка у поставщика');
    expect(warehouseIncomingSourceLabel('unknown_mode')).toBe('—');
    expect(warehouseIncomingSourceLabel(null)).toBe('—');
  });
});

describe('причина списания по договору — своя в справочнике причин списания', () => {
  it('причина заведена отдельной строкой справочника', () => {
    expect(WAREHOUSE_WRITEOFF_REASON_CONTRACT_CODE).toBe('CONTRACT_WRITEOFF');
    expect(WAREHOUSE_WRITEOFF_REASON_CONTRACT_LABEL).toBe('Списание по договору');
  });

  it('это не «нехватка» и не «брак» — по ней видно, что это списание по договору', () => {
    expect(WAREHOUSE_WRITEOFF_REASON_CONTRACT_LABEL).not.toContain('Недостача');
    expect(WAREHOUSE_WRITEOFF_REASON_CONTRACT_LABEL).not.toContain('Брак');
  });
});

describe('план и факт — разные вещи (п.15 промта)', () => {
  it('правило записано в домене и говорит, где что живёт', () => {
    expect(CONTRACT_PART_RECEIPT_RULE).toContain('План деталей');
    expect(CONTRACT_PART_RECEIPT_RULE).toContain('складском приходе');
    expect(CONTRACT_PART_RECEIPT_RULE).toContain('не считается поступившей');
  });

  it('деталь без прихода видна как неоприходованная', () => {
    expect(contractPositionReceiptState(3, 0)).toBe('not_received');
    expect(contractPositionReceiptState(3, 1)).toBe('partially_received');
    expect(contractPositionReceiptState(3, 3)).toBe('received');
    expect(contractPositionReceiptState(3, 5)).toBe('received');
    expect(contractPositionReceiptState(0, 0)).toBe('not_received');
  });

  it('у состояний есть человеческие подписи', () => {
    expect(CONTRACT_POSITION_RECEIPT_STATE_LABELS.not_received).toBe('не оприходовано');
    expect(CONTRACT_POSITION_RECEIPT_STATE_LABELS.partially_received).toBe('оприходовано частично');
    expect(CONTRACT_POSITION_RECEIPT_STATE_LABELS.received).toBe('оприходовано');
  });
});
