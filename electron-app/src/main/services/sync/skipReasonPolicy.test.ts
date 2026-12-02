import { describe, expect, it } from 'vitest';

import { skippedRowAction, supersededRowsByTable } from './skipReasonPolicy.js';

/**
 * Отказ сервера по строке: что клиент делает со строкой.
 *
 * Правило набора — в `shared/src/domain/syncSkipReasons.ts` (набор ЗАКРЫТ и общий
 * для сервера и клиента).
 *
 * До правки отказ по устареванию был молчаливым: строка навсегда оставалась
 * `pending` и уходила в каждый push снова и снова (класс «строка создана локально,
 * а на сервер не уехала»). Позже выяснилось, что набор причин был ОТКРЫТ, а
 * клиентская политика имела «хвост»: любую незнакомую причину она читала как
 * «ждёт зависимости» — вечное ожидание. Ровно на этом стояли машины PC76 и PC78
 * 02.12.2026: сервер 3.152.0 отвергал строки безымянно (`conflict`), клиент читал
 * это как «ждёт зависимости» и держал строки в очереди сутки.
 */
describe('отказ по устареванию снимает pending, а не крутит очередь', () => {
  it('причина lww_rejected опознаётся как «серверная копия новее»', () => {
    expect(skippedRowAction({ table: 'operations', row_id: 'op1', reason: 'lww_rejected' })).toBe('superseded');
  });

  it('БЕЗЫМЯННЫЙ отказ старого сервера — то же самое (PC76, PC78, 02.12.2026)', () => {
    // Сервер 3.152.0 звал отсев по seq `conflict`. Клиент, который это не понимает,
    // держит строку в `pending` вечно: тревога «очередь застряла» не умолкает, а
    // работа оператора лежит в очереди, хотя сервер её принял.
    expect(skippedRowAction({ table: 'entity_types', row_id: 't1', reason: 'conflict' })).toBe('superseded');
    expect(skippedRowAction({ table: 'attribute_defs', row_id: 'd1', reason: 'conflict' })).toBe('superseded');
  });

  it('постоянный отказ остаётся постоянным (карантин и баннер оператору)', () => {
    expect(
      skippedRowAction({ table: 'operations', row_id: 'op1', reason: 'forbidden:repair_history_entry', permanent: true }),
    ).toBe('permanent');
  });

  it('нехватка зависимости остаётся временной (строка ждёт pull)', () => {
    expect(skippedRowAction({ table: 'operations', row_id: 'op1', reason: 'missing_dependency' })).toBe('dependency');
  });

  it('замок двигателя остаётся временным', () => {
    expect(skippedRowAction({ table: 'operations', row_id: 'op1', reason: 'reserved:tester:1700000000000' })).toBe('reserved');
  });

  it('НЕЗНАКОМАЯ причина — не вечное ожидание, а постоянный отказ', () => {
    // Ключевое правило нитки: неизвестная причина не должна читаться как «ждёт
    // зависимости» — иначе строка молча крутится в очереди, счётчик застрявших
    // строк никогда не обнулится, а оператор не видит ничего.
    expect(skippedRowAction({ table: 'operations', row_id: 'op1', reason: 'some_new_reason' })).toBe('permanent');
    expect(skippedRowAction({ table: 'operations', row_id: 'op1', reason: '' })).toBe('permanent');
  });

  it('строки, с которых снимается pending, собираются по таблицам', () => {
    const cleared = supersededRowsByTable([
      { table: 'operations', row_id: 'op1', reason: 'lww_rejected' },
      { table: 'operations', row_id: 'op2', reason: 'lww_rejected' },
      { table: 'entities', row_id: 'e1', reason: 'lww_rejected' },
      { table: 'operations', row_id: 'op3', reason: 'forbidden:repair_history_entry', permanent: true },
      { table: 'operations', row_id: '', reason: 'lww_rejected' },
    ]);
    expect(cleared.get('operations')).toEqual(['op1', 'op2']);
    expect(cleared.get('entities')).toEqual(['e1']);
  });

  it('безымянный отказ старого сервера тоже снимается с pending', () => {
    // Именно это правило разом вытащило бы обе машины из класса «очередь застряла»,
    // даже если бы на сервере ещё стояла версия без правки #633.
    const cleared = supersededRowsByTable([
      { table: 'entity_types', row_id: 't1', reason: 'conflict' },
      { table: 'attribute_defs', row_id: 'd1', reason: 'conflict' },
    ]);
    expect(cleared.get('entity_types')).toEqual(['t1']);
    expect(cleared.get('attribute_defs')).toEqual(['d1']);
  });

  it('строки списка деталей двигателя — тоже: политика таблично-независима', () => {
    // Сервер отзывает такие строки тем же `lww_rejected` (applyPushBatch) — значит
    // клиент снимет с них `pending`, иначе строка висела бы в очереди вечно.
    const cleared = supersededRowsByTable([
      { table: 'erp_engine_inventory_lines', row_id: 'line1', reason: 'lww_rejected' },
    ]);
    expect(cleared.get('erp_engine_inventory_lines')).toEqual(['line1']);
  });

  it('пустой ответ сервера не роняет разбор', () => {
    expect(supersededRowsByTable([]).size).toBe(0);
  });
});
