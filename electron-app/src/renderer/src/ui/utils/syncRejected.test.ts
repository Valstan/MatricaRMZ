import { describe, expect, it } from 'vitest';

import { describeRejectedRow, describeSupersededRow, syncRejectReasonLabel, syncTableLabel } from './syncRejected.js';

describe('syncRejected — подписи rejected-строк для баннера', () => {
  it('таблица по-русски, неизвестная — как есть', () => {
    expect(syncTableLabel('operations')).toBe('Операция');
    expect(syncTableLabel('whatever')).toBe('whatever');
  });

  it('причины переводятся в человеческие', () => {
    expect(syncRejectReasonLabel('forbidden:repair_stage_row')).toBe('нет прав на запись');
    expect(syncRejectReasonLabel('missing_dependency')).toContain('ждёт данные');
    expect(syncRejectReasonLabel('reserved:x:1')).toContain('уйдёт само');
  });

  it('замороженный EAV-код назван переездом поля, а не отсутствием прав (B6.1c-0)', () => {
    const label = syncRejectReasonLabel('forbidden:frozen_eav_attr:employee.full_name');
    expect(label).toContain('строгую таблицу');
    expect(label).toContain('обновите программу');
    expect(label).not.toBe('нет прав на запись');
    // остальные forbidden-причины по-прежнему читаются как отсутствие прав
    expect(syncRejectReasonLabel('forbidden:repair_stage_row')).toBe('нет прав на запись');
  });

  it('битая ссылка различается по виду и говорит, что делать (промт КАРМАНА #883)', () => {
    // Три вида лечатся по-разному, и оператор должен видеть, какой перед ним:
    // удалённое не дозреет никогда, отсутствующее дождётся прихода, «не того
    // типа» правит он сам. Раньше все три читались одним «битая ссылка».
    const deleted = syncRejectReasonLabel('invalid_reference: удалено [{"reason":"deleted"}]');
    const notFound = syncRejectReasonLabel('invalid_reference: не найдено [{"reason":"not_found"}]');
    const wrongType = syncRejectReasonLabel('invalid_reference: не того типа [{"reason":"wrong_type"}]');
    expect(deleted).toContain('удалённое');
    expect(deleted).toContain('поправьте');
    expect(notFound).toContain('дождётся прихода');
    expect(wrongType).toContain('другого типа');
    expect(new Set([deleted, notFound, wrongType]).size).toBe(3);
  });

  it('старый формат причины (json от старого сервера) тоже читается', () => {
    expect(syncRejectReasonLabel('invalid_reference: [{"reason":"deleted"}]')).toContain('удалённое');
  });

  it('гейт дубля карточки говорит что делать (b34e8518, 10.10.2026)', () => {
    expect(syncRejectReasonLabel('engine_number_dup')).toContain('исправьте номер');
    expect(syncRejectReasonLabel('engine_pair_dup')).toContain('исправьте клеймо');
  });

  it('удаление без причины называет следующий шаг (28.10.2026)', () => {
    // Не «гейт карточки двигателя» общим ярлыком: оператору нужно понять, что карточка
    // жива и её вернёт pull, а удалять надо заново с причиной.
    const label = syncRejectReasonLabel('engine_delete_reason_required');
    expect(label).toContain('указав причину');
    expect(label).not.toBe(syncRejectReasonLabel('engine_number_dup'));
  });

  it('строка описывается целиком с коротким id', () => {
    expect(describeRejectedRow({ table: 'operations', rowId: '12345678-aaaa', reason: 'missing_dependency' })).toContain(
      'Операция 12345678…',
    );
  });
});

describe('syncRejected — подписи отбитых как устаревшие', () => {
  it('LWW назван словами, а не кодом', () => {
    // Оператор должен понять, что произошло: «серверная копия новее» — иначе
    // он читает `lww_rejected` и думает, что это ошибка программы.
    const label = describeSupersededRow({ table: 'operations', rowId: 'abc12345-def', reason: 'lww_rejected' });
    expect(label).toContain('Операция abc12345…');
    expect(label).toContain('серверная копия строки новее');
    expect(label).not.toContain('lww_rejected');
  });

  it('безымянный conflict старого сервера читается так же', () => {
    // Старый сервер отбивал строки без причины (инцидент 02.12.2026, PC76) —
    // по смыслу это тот же «серверная копия новее».
    expect(describeSupersededRow({ table: 'entities', rowId: 'e1', reason: 'conflict' })).toContain(
      'серверная копия строки новее',
    );
  });

  it('незнакомая причина не молчит — названа словами', () => {
    // Молчание здесь читается как «всё в порядке», а отказ был.
    const label = describeSupersededRow({ table: 'entities', rowId: 'e2', reason: 'что-то новое' });
    expect(label).toContain('серверная копия строки новее');
  });
});
