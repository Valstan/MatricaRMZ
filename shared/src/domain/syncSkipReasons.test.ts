import { describe, expect, it } from 'vitest';

import {
  ENGINE_DELETE_REASON_REQUIRED_REASON,
  ENGINE_NUMBER_DUP_REASON,
  ENGINE_PAIR_DUP_REASON,
  FORBIDDEN_REASON,
  INVALID_ROW_REASON,
  LEGACY_CONFLICT_REASON,
  LWW_REJECTED_REASON,
  MISSING_DEPENDENCY_REASON,
  PRODUCT_CARD_NAME_MISSING_REASON,
  RESERVED_REASON_PREFIX,
  classifySyncSkipReason,
  isPermanentSkipReason,
  isSelfResolvingSkipReason,
} from './syncSkipReasons.js';

/**
 * Набор причин отказа ЗАКРЫТ (промт КАРМАНА #637).
 *
 * Инцидент 02.12.2026 — машины PC76 и PC78: сервер 3.152.0 отвергал строки
 * безымянно (причина `conflict`), клиент 3.152.0 читал это как «ждёт
 * зависимости» и держал строки в `pending` вечно. Счётчик застрявших строк не
 * падал, тревога срабатывала каждые полчаса, а работа оператора лежала в
 * очереди (у PC76 — 129 строк списка деталей, у PC78 — значение атрибута), хотя
 * сервер её уже принял.
 */
describe('классификатор отказа сервера', () => {
  it('«серверная копия новее» — снять pending, копия приедет pull', () => {
    expect(classifySyncSkipReason(LWW_REJECTED_REASON)).toBe('superseded');
  });

  it('безымянный отказ старого сервера — то же самое (серверная копия новее)', () => {
    // Сервер 3.152.0 и раньше звал отсев по seq `conflict`. Новый клиент обязан
    // понимать его иначе класс вернётся (PC76, PC78 — 02.12.2026).
    expect(classifySyncSkipReason(LEGACY_CONFLICT_REASON)).toBe('superseded');
    expect(isSelfResolvingSkipReason(LEGACY_CONFLICT_REASON)).toBe(true);
  });

  it('нехватка зависимости — временное ожидание pull', () => {
    expect(classifySyncSkipReason(MISSING_DEPENDENCY_REASON)).toBe('dependency');
  });

  it('замок двигателя — временное ожидание', () => {
    expect(classifySyncSkipReason(`${RESERVED_REASON_PREFIX}ivanov:1700000000000`)).toBe('reserved');
  });

  it('отказ по правам и гейты карточек — постоянные', () => {
    expect(classifySyncSkipReason(`${FORBIDDEN_REASON}:repair_history_entry`)).toBe('permanent');
    expect(classifySyncSkipReason(FORBIDDEN_REASON)).toBe('permanent');
    expect(classifySyncSkipReason(ENGINE_NUMBER_DUP_REASON)).toBe('permanent');
    expect(classifySyncSkipReason(ENGINE_PAIR_DUP_REASON)).toBe('permanent');
    expect(classifySyncSkipReason(ENGINE_DELETE_REASON_REQUIRED_REASON)).toBe('permanent');
    expect(classifySyncSkipReason(INVALID_ROW_REASON)).toBe('permanent');
  });

  it('НЕЗНАКОМАЯ причина — не вечное ожидание, а постоянный отказ', () => {
    // Ключевое правило нитки: неизвестная причина не должна читаться как
    // «ждёт зависимости» — иначе строка крутится в очереди вечно и счётчик
    // застрявших строк никогда не обнулится.
    expect(classifySyncSkipReason('some_new_reason_from_server')).toBe('permanent');
    expect(classifySyncSkipReason('')).toBe('permanent');
  });

  it('флаг permanent от сервера главнее текста причины', () => {
    expect(classifySyncSkipReason(MISSING_DEPENDENCY_REASON, { permanent: true })).toBe('permanent');
    expect(classifySyncSkipReason(LWW_REJECTED_REASON, { permanent: true })).toBe('permanent');
  });
});

describe('постоянство отказа — правило одно на обе стороны', () => {
  it('права, гейты карточек и битая строка — постоянные', () => {
    expect(isPermanentSkipReason(`${FORBIDDEN_REASON}:contract`)).toBe(true);
    expect(isPermanentSkipReason(FORBIDDEN_REASON)).toBe(true);
    expect(isPermanentSkipReason(ENGINE_NUMBER_DUP_REASON)).toBe(true);
    expect(isPermanentSkipReason(ENGINE_PAIR_DUP_REASON)).toBe(true);
    expect(isPermanentSkipReason(ENGINE_DELETE_REASON_REQUIRED_REASON)).toBe(true);
    expect(isPermanentSkipReason(PRODUCT_CARD_NAME_MISSING_REASON)).toBe(true);
    expect(isPermanentSkipReason(INVALID_ROW_REASON)).toBe(true);
  });

  it('замок двигателя — не постоянный', () => {
    expect(isPermanentSkipReason(`${RESERVED_REASON_PREFIX}ivanov:1791497177309`)).toBe(false);
  });

  it('invalid_reference — постоянный только на удалённое', () => {
    expect(isPermanentSkipReason('invalid_reference: [{"path":"x","referenceId":"y","reason":"deleted"}]')).toBe(true);
    expect(isPermanentSkipReason('invalid_reference: [{"path":"x","referenceId":"y","reason":"not_found"}]')).toBe(false);
  });

  it('нехватка зависимости и пустая причина — не постоянные', () => {
    expect(isPermanentSkipReason(MISSING_DEPENDENCY_REASON)).toBe(false);
    expect(isPermanentSkipReason('')).toBe(false);
  });

  it('«серверная копия новее» — не постоянный: данные не потеряны, приедет pull', () => {
    expect(isPermanentSkipReason(LWW_REJECTED_REASON)).toBe(false);
    expect(isPermanentSkipReason(LEGACY_CONFLICT_REASON)).toBe(false);
  });
});
