import { describe, expect, it, vi } from 'vitest';

// Сервис тянет pg-backed db транзитивно — заглушка, чтобы импорт модуля не поднимал
// реальный пул соединений. Проверяемая функция чистая.
vi.mock('../database/db.js', () => ({ db: {}, pool: {} }));

const { resolveServerOwnedAttrDefWrite } = await import('./adminMasterdataService.js');

/**
 * Определение атрибута под управлением сервера нельзя ни переименовать, ни
 * переклассифицировать из клиентского пути (REST).
 *
 * Прежде путь правил определений правило НЕ спрашивал: `metaJson` без поля
 * обнулялся при каждом сохранении ⇒ снятый флаг `serverOnly` публиковал значения
 * (`password_hash`) в снапшот сотрудников — всем клиентам парка. Переименование
 * уводило определение из множества credential (набор строится по текущему коду в БД).
 * (аудит 2026-11-29, F-B01)
 */

const SERVER_ONLY_META = JSON.stringify({ serverOnly: true });

describe('правило записи определения: серверное определение не трогают (F-B01)', () => {
  it('снятие флага serverOnly — отказ', () => {
    const res = resolveServerOwnedAttrDefWrite(
      { code: 'password_hash', metaJson: SERVER_ONLY_META },
      { code: 'password_hash', metaJson: null },
    );
    expect(res.ok).toBe(false);
  });

  it('подмена флага на другой meta_json — отказ', () => {
    const res = resolveServerOwnedAttrDefWrite(
      { code: 'password_hash', metaJson: SERVER_ONLY_META },
      { code: 'password_hash', metaJson: JSON.stringify({ serverOnly: false }) },
    );
    expect(res.ok).toBe(false);
  });

  it('переименование серверного определения — отказ', () => {
    const res = resolveServerOwnedAttrDefWrite(
      { code: 'password_hash', metaJson: SERVER_ONLY_META },
      { code: 'password_hash_v2', metaJson: null },
    );
    expect(res.ok).toBe(false);
  });

  it('«не передал metaJson» — флаг НЕ стирается, а сохраняется', () => {
    const res = resolveServerOwnedAttrDefWrite(
      { code: 'password_hash', metaJson: SERVER_ONLY_META },
      { code: 'password_hash' },
    );
    expect(res.ok).toBe(true);
    expect(res.ok && res.metaJson).toBe(SERVER_ONLY_META);
  });

  it('то же самое с тем же metaJson — проходит (правки нет)', () => {
    const res = resolveServerOwnedAttrDefWrite(
      { code: 'password_hash', metaJson: SERVER_ONLY_META },
      { code: 'password_hash', metaJson: SERVER_ONLY_META },
    );
    expect(res.ok).toBe(true);
  });

  it('определение с флагом serverOnly защищено даже при обычном коде', () => {
    const res = resolveServerOwnedAttrDefWrite(
      { code: 'chat_display_name', metaJson: SERVER_ONLY_META },
      { code: 'chat_display_name', metaJson: null },
    );
    expect(res.ok).toBe(false);
  });

  it('создание определения с серверным кодом — отказ', () => {
    const res = resolveServerOwnedAttrDefWrite(undefined, { code: 'password_hash' });
    expect(res.ok).toBe(false);
  });

  it('создание того же серверного кода на ДРУГОМ типе сущности — тоже отказ', () => {
    const res = resolveServerOwnedAttrDefWrite(undefined, { code: 'system_role' });
    expect(res.ok).toBe(false);
  });

  it('обычное определение правится как обычно', () => {
    const res = resolveServerOwnedAttrDefWrite(
      { code: 'birth_date', metaJson: null },
      { code: 'birth_date', metaJson: null },
    );
    expect(res.ok).toBe(true);
    expect(res.ok && res.metaJson).toBe(null);
  });

  it('новое обычное определение заводится', () => {
    const res = resolveServerOwnedAttrDefWrite(undefined, { code: 'tare_weight' });
    expect(res.ok).toBe(true);
    expect(res.ok && res.metaJson).toBe(null);
  });
});
