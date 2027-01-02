import { describe, expect, it } from 'vitest';

import { frozenEavAttrReason, isFrozenEavAttr } from './eavFreeze.js';

describe('C5: заморозка EAV-кодов договора/контрагента', () => {
  it('ядро договора и контрагента закрыто', () => {
    expect(isFrozenEavAttr('contract', 'number')).toBe(true);
    expect(isFrozenEavAttr('contract', 'customer_id')).toBe(true);
    expect(isFrozenEavAttr('contract', 'contract_sections')).toBe(true);
    expect(isFrozenEavAttr('customer', 'name')).toBe(true);
    expect(isFrozenEavAttr('customer', 'inn')).toBe(true);
  });

  it('вложения договора и чужие типы не закрыты', () => {
    expect(isFrozenEavAttr('contract', 'has_files')).toBe(false);
    expect(isFrozenEavAttr('contract', 'attachments')).toBe(false);
    expect(isFrozenEavAttr('engine', 'number')).toBe(false);
    expect(isFrozenEavAttr('employee', 'name')).toBe(false);
    expect(isFrozenEavAttr(null, 'name')).toBe(false);
  });

  it('B6.2-1b: контрактные колонки закрыты', () => {
    expect(isFrozenEavAttr('contract', 'status')).toBe(true);
    expect(isFrozenEavAttr('contract', 'engine_count_total')).toBe(true);
    expect(isFrozenEavAttr('contract', 'contract_amount_rub')).toBe(true);
  });

  it('шаг 5: EAV-платежи договора закрыты', () => {
    expect(isFrozenEavAttr('contract', 'contract_payments')).toBe(true);
    expect(frozenEavAttrReason('contract', 'contract_payments')).toBe(
      'forbidden:frozen_eav_attr:contract.contract_payments',
    );
  });

  it('E5/B6.2-1b: ядро и вложения карточки двигателя закрыты', () => {
    expect(isFrozenEavAttr('engine', 'engine_number')).toBe(true);
    expect(isFrozenEavAttr('engine', 'status_customer_sent')).toBe(true);
    expect(isFrozenEavAttr('engine', 'contract_section_number')).toBe(true);
    expect(isFrozenEavAttr('engine', 'merged_into')).toBe(true);
    expect(isFrozenEavAttr('engine', 'attachments')).toBe(true);
    expect(isFrozenEavAttr('engine', 'passport_attachments')).toBe(true);
    expect(isFrozenEavAttr('engine', 'reclamation_attachments')).toBe(true);
    expect(isFrozenEavAttr('engine', 'photos')).toBe(true);
    expect(isFrozenEavAttr('engine', 'part_ids')).toBe(true);
    expect(isFrozenEavAttr('engine', 'name')).toBe(false);
  });

  it('B5a-2 2c: поля карточки услуги закрыты, вложения и part_ids — нет', () => {
    for (const code of ['name', 'description', 'unit', 'price', 'engine_brand_ids']) {
      expect(isFrozenEavAttr('service', code)).toBe(true);
    }
    expect(isFrozenEavAttr('service', 'attachments')).toBe(false);
    expect(isFrozenEavAttr('service', 'part_ids')).toBe(false);
    expect(isFrozenEavAttr('service', 'code')).toBe(false);
    expect(frozenEavAttrReason('service', 'price')).toBe('forbidden:frozen_eav_attr:service.price');
  });

  it('B5b-2: складские справочники закрыты, warehouse_ref выведен', () => {
    for (const code of ['name', 'kind']) expect(isFrozenEavAttr('nomenclature_group', code)).toBe(true);
    for (const code of ['name', 'short_code']) expect(isFrozenEavAttr('unit', code)).toBe(true);
    for (const code of ['name', 'code', 'reason_class']) expect(isFrozenEavAttr('stock_write_off_reason', code)).toBe(true);
    for (const code of ['name', 'code', 'address']) expect(isFrozenEavAttr('warehouse_ref', code)).toBe(true);
  });

  it('B5c-2: ядро инструмента закрыто, фото/вложения остаются EAV', () => {
    for (const code of [
      'name',
      'tool_number',
      'serial_number',
      'description',
      'tool_catalog_id',
      'department_id',
      'received_at',
      'retired_at',
      'retire_reason',
      'properties',
    ]) {
      expect(isFrozenEavAttr('tool', code)).toBe(true);
    }
    expect(isFrozenEavAttr('tool', 'photos')).toBe(false);
    expect(isFrozenEavAttr('tool', 'attachments')).toBe(false);
  });

  it('B5c-2: справочник свойств инструмента закрыт', () => {
    expect(isFrozenEavAttr('tool_property', 'name')).toBe(true);
    expect(isFrozenEavAttr('tool_property', 'params')).toBe(true);
    expect(frozenEavAttrReason('tool', 'name')).toBe('forbidden:frozen_eav_attr:tool.name');
  });

  it('B5d: категории закрыты в EAV (имя и дерево parent_id)', () => {
    expect(isFrozenEavAttr('category', 'name')).toBe(true);
    expect(isFrozenEavAttr('category', 'parent_id')).toBe(true);
    expect(isFrozenEavAttr('category', 'attachments')).toBe(false);
    expect(frozenEavAttrReason('category', 'name')).toBe('forbidden:frozen_eav_attr:category.name');
  });

  it('B5d: должности закрыты в EAV (имя и категория)', () => {
    expect(isFrozenEavAttr('position_ref', 'name')).toBe(true);
    expect(isFrozenEavAttr('position_ref', 'category')).toBe(true);
    expect(isFrozenEavAttr('employee', 'role')).toBe(false);
    expect(frozenEavAttrReason('position_ref', 'name')).toBe('forbidden:frozen_eav_attr:position_ref.name');
  });

  it('B5d: подразделения закрыты в EAV (имя и код), вложения остаются', () => {
    expect(isFrozenEavAttr('department', 'name')).toBe(true);
    expect(isFrozenEavAttr('department', 'code')).toBe(true);
    expect(isFrozenEavAttr('department', 'attachments')).toBe(false);
    expect(frozenEavAttrReason('department', 'name')).toBe('forbidden:frozen_eav_attr:department.name');
  });

  it('B5d: экраны оператора закрыты в EAV', () => {
    for (const code of ['name', 'section_id', 'spec_json', 'created_by']) {
      expect(isFrozenEavAttr('ui_screen', code)).toBe(true);
    }
    expect(isFrozenEavAttr('ui_screen', 'other')).toBe(false);
    expect(frozenEavAttrReason('ui_screen', 'spec_json')).toBe('forbidden:frozen_eav_attr:ui_screen.spec_json');
  });

  it('причина отказа называет пару (тип, код)', () => {
    expect(frozenEavAttrReason('contract', 'number')).toBe('forbidden:frozen_eav_attr:contract.number');
  });
});
