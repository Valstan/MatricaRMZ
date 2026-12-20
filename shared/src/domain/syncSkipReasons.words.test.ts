import { describe, expect, it } from 'vitest';

import {
  INVALID_REFERENCE_REASON_TEXT,
  describeSyncSkipReason,
  formatInvalidReferenceReason,
  invalidReferenceReasonKind,
  isPermanentSkipReason,
  isKnownSyncSkipReason,
} from './syncSkipReasons.js';

/**
 * Сторож: причина отказа читается СЛОВАМИ, а не разбором JSON.
 *
 * Промт КАРМАНА #883, п.7: отказ по ссылке приходил одним текстом
 * `invalid_reference: [{"path":…,"reason":"deleted"}]`. Различать надо три вещи,
 * и лечатся они по-разному:
 *
 *  - удалено  — ссылка не дозреет никогда, повтор бесполезен;
 *  - не найдено — цель ещё может приехать приходом, строка дождётся её;
 *  - не того типа — цель живая, но это другая сущность: правит оператор.
 *
 * Оператор читает журнал и баннер карантина — он не обязан разбирать JSON.
 */
describe('причина отказа по ссылке читается словами', () => {
  it('причина называет, что именно не так: удалено / не найдено / не того типа', () => {
    const deleted = formatInvalidReferenceReason({
      path: 'items[0].productId',
      expectedType: 'nomenclature',
      referenceId: 'abc',
      reason: 'deleted',
    });
    const notFound = formatInvalidReferenceReason({
      path: 'items[0].productId',
      expectedType: 'nomenclature',
      referenceId: 'abc',
      reason: 'not_found',
    });
    const wrongType = formatInvalidReferenceReason({
      path: 'items[0].productId',
      expectedType: 'nomenclature',
      referenceId: 'abc',
      reason: 'wrong_type',
    });

    expect(deleted).toContain(INVALID_REFERENCE_REASON_TEXT.deleted);
    expect(notFound).toContain(INVALID_REFERENCE_REASON_TEXT.not_found);
    expect(wrongType).toContain(INVALID_REFERENCE_REASON_TEXT.wrong_type);
    // Слова различаются — иначе оператор не поймёт, что делать.
    expect(new Set([deleted, notFound, wrongType]).size).toBe(3);
  });

  it('слово стоит ДО json, а не внутри него — разбирать json не обязаны', () => {
    const reason = formatInvalidReferenceReason({
      path: 'items[0].productId',
      expectedType: 'nomenclature',
      referenceId: 'abc',
      reason: 'deleted',
    });
    const [head] = reason.split('[');
    expect(head).toContain(INVALID_REFERENCE_REASON_TEXT.deleted);
    expect(head).not.toContain('"reason"');
  });

  it('причина разбирается без json: deleted / not_found / wrong_type', () => {
    const kind = (reason: string) =>
      invalidReferenceReasonKind(
        formatInvalidReferenceReason({ path: 'p', expectedType: 'nomenclature', referenceId: 'x', reason }),
      );
    expect(kind('deleted')).toBe('deleted');
    expect(kind('not_found')).toBe('not_found');
    expect(kind('wrong_type')).toBe('wrong_type');
    expect(kind('unresolved_text')).toBe('unresolved_text');
  });

  it('СТАРЫЙ формат (json от старого сервера) тоже понимается', () => {
    // Сервер и клиент в парке обновляются не одновременно: новый клиент обязан
    // понимать и старый сервер, у которого причина ещё в json.
    const legacy = 'invalid_reference: [{"path":"x","referenceId":"y","reason":"deleted"}]';
    expect(invalidReferenceReasonKind(legacy)).toBe('deleted');
    expect(isPermanentSkipReason(legacy)).toBe(true);
    expect(isKnownSyncSkipReason(legacy)).toBe(true);
  });

  it('постоянным отказом остаётся ТОЛЬКО удалённое: «не найдено» дозреет, «не того типа» правит оператор', () => {
    const notFound = formatInvalidReferenceReason({
      path: 'p',
      expectedType: 'nomenclature',
      referenceId: 'x',
      reason: 'not_found',
    });
    const wrongType = formatInvalidReferenceReason({
      path: 'p',
      expectedType: 'nomenclature',
      referenceId: 'x',
      reason: 'wrong_type',
    });
    expect(isPermanentSkipReason(notFound)).toBe(false);
    expect(isPermanentSkipReason(wrongType)).toBe(false);
    expect(isPermanentSkipReason(formatInvalidReferenceReason({
      path: 'p',
      expectedType: 'nomenclature',
      referenceId: 'x',
      reason: 'deleted',
    }))).toBe(true);
  });

  it('описание причины — словами, по одному на класс (сервер и клиент читают одно и то же)', () => {
    expect(
      describeSyncSkipReason(
        formatInvalidReferenceReason({ path: 'p', expectedType: 'nomenclature', referenceId: 'x', reason: 'deleted' }),
      ),
    ).toBe(INVALID_REFERENCE_REASON_TEXT.deleted);
    expect(describeSyncSkipReason('lww_rejected')).toBe('серверная копия строки новее');
    expect(describeSyncSkipReason('engine_number_dup')).toBe('номер двигателя занят другим двигателем');
    expect(describeSyncSkipReason('product_card_name_missing')).toBe('у карточки изделия нет наименования');
    expect(describeSyncSkipReason('forbidden:contract')).toBe('запрет по правам');
    expect(describeSyncSkipReason('missing_dependency')).toBe('не хватает зависимости');
  });
});
