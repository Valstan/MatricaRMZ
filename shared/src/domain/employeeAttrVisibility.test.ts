import { describe, expect, it } from 'vitest';

import {
  CREDENTIAL_EMPLOYEE_ATTR_CODES,
  HR_SENSITIVE_EMPLOYEE_ATTR_CODES,
  HR_SENSITIVE_EMPLOYEE_COLUMNS,
  isCredentialAttrCode,
  isHrSensitiveAttrCode,
  isServerOnlyAttrCode,
  isServerOnlyMeta,
  isServerOwnedAttrDef,
  normalizeAttrCode,
  redactHrSensitiveEmployeeColumns,
} from './employeeAttrVisibility.js';

// Правила видимости атрибутов сотрудника разъехались молча: pull-фильтр держал свою
// копию credential-кодов, отчёты считали чувствительность по ИМЕНИ атрибута, а путь
// правки определений не спрашивал про флаг serverOnly. Тест держит сам набор и
// предсказания, которые из него выводятся. (аудит 2026-11-29, F-B01 / F-C02)

describe('нормализация кода атрибута', () => {
  it('режет пробелы и приводит к нижнему регистру', () => {
    expect(normalizeAttrCode('  Password_Hash ')).toBe('password_hash');
    expect(normalizeAttrCode(null)).toBe('');
    expect(normalizeAttrCode(undefined)).toBe('');
  });
});

describe('credential — значение не уходит с сервера', () => {
  it('в наборе ровно password_hash', () => {
    expect([...CREDENTIAL_EMPLOYEE_ATTR_CODES]).toEqual(['password_hash']);
  });

  it('login и system_role НЕ credential: их клиенту нужно (офлайн-гейт разделов)', () => {
    expect(isCredentialAttrCode('login')).toBe(false);
    expect(isCredentialAttrCode('system_role')).toBe(false);
    expect(isCredentialAttrCode('access_enabled')).toBe(false);
  });

  it('password_hash — credential при любом регистре', () => {
    expect(isCredentialAttrCode('password_hash')).toBe(true);
    expect(isCredentialAttrCode('PASSWORD_HASH')).toBe(true);
    expect(isCredentialAttrCode(null)).toBe(false);
  });
});

describe('HR-чувствительные — видно только своему', () => {
  it('в наборе дата рождения и дата приёма', () => {
    expect([...HR_SENSITIVE_EMPLOYEE_ATTR_CODES].sort()).toEqual(['birth_date', 'hire_date']);
  });

  it('событие увольнения и статус — НЕ здесь: это власть кадров', () => {
    expect(isHrSensitiveAttrCode('termination_date')).toBe(false);
    expect(isHrSensitiveAttrCode('employment_status')).toBe(false);
  });

  it('дата рождения — HR-чувствительная, но не credential', () => {
    expect(isHrSensitiveAttrCode('birth_date')).toBe(true);
    expect(isCredentialAttrCode('birth_date')).toBe(false);
  });
});

describe('строгая employees — колонковый редактор pull (M283)', () => {
  const row = {
    id: 'other',
    full_name: 'Чужой Сотрудник',
    birth_date: 123456789,
    hire_date: 987654321,
    termination_date: 111,
  };

  it('набор колонок выводится из HR-чувствительных кодов — второй список не заведён', () => {
    expect([...HR_SENSITIVE_EMPLOYEE_COLUMNS].sort()).toEqual([...HR_SENSITIVE_EMPLOYEE_ATTR_CODES].sort());
  });

  it('оператору чужая строка приезжает без даты рождения и даты приёма, остальное на месте', () => {
    const out = redactHrSensitiveEmployeeColumns(row, { isOperator: true, actorId: 'self' });
    expect(out.birth_date).toBeNull();
    expect(out.hire_date).toBeNull();
    expect(out.full_name).toBe('Чужой Сотрудник');
    expect(out.termination_date).toBe(111);
    expect(out.id).toBe('other');
    // исходная строка не мутируется
    expect(row.birth_date).toBe(123456789);
  });

  it('своя строка и не-операторские роли не трогаются', () => {
    expect(redactHrSensitiveEmployeeColumns(row, { isOperator: true, actorId: 'other' })).toBe(row);
    expect(redactHrSensitiveEmployeeColumns(row, { isOperator: false, actorId: 'self' })).toBe(row);
  });

  it('пустые чувствительные колонки не заставляют копировать строку', () => {
    const clean = { id: 'other', full_name: 'Чужой Сотрудник', birth_date: null };
    expect(redactHrSensitiveEmployeeColumns(clean, { isOperator: true, actorId: 'self' })).toBe(clean);
  });
});

describe('server-only — определением владеет сервер', () => {
  it('по коду', () => {
    for (const code of ['login', 'password_hash', 'system_role', 'access_enabled']) {
      expect(isServerOnlyAttrCode(code), code).toBe(true);
    }
    expect(isServerOnlyAttrCode('full_name')).toBe(false);
  });

  it('по флагу в meta_json', () => {
    expect(isServerOnlyMeta(JSON.stringify({ serverOnly: true }))).toBe(true);
    expect(isServerOnlyMeta(JSON.stringify({ serverOnly: false }))).toBe(false);
    expect(isServerOnlyMeta(null)).toBe(false);
    expect(isServerOnlyMeta('не json')).toBe(false);
  });

  it('определение под сервером — по коду ИЛИ по флагу (код и meta_json менять нельзя)', () => {
    expect(isServerOwnedAttrDef('password_hash', null)).toBe(true);
    expect(isServerOwnedAttrDef('chat_display_name', JSON.stringify({ serverOnly: true }))).toBe(
      true,
    );
    expect(isServerOwnedAttrDef('full_name', null)).toBe(false);
    expect(isServerOwnedAttrDef('full_name', JSON.stringify({ serverOnly: false }))).toBe(false);
  });
});
