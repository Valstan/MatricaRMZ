import { describe, expect, it, vi } from 'vitest';

// Сервис тянет pg-backed db транзитивно — заглушка, чтобы импорт модуля не поднимал
// реальный пул соединений. Проверяемая функция чистая.
vi.mock('../database/db.js', () => ({ db: {}, pool: {} }));

const { isPublishableEmployeeAttrDef } = await import('./employeeAuthService.js');

/**
 * Снапшот сотрудников публикует значения атрибутов ВСЕМ клиентам парка, поэтому
 * определение под управлением сервера отсекается по коду И по флагу. Одного флага
 * мало (его можно было снять извне через путь правил определений), а одного кода
 * мало (определение можно было переименовать — и тогда credential-множество, которое
 * строится по текущему коду в БД, перестаёт его узнавать).
 * (аудит 2026-11-29, F-B01)
 */
describe('снапшот сотрудников: серверные атрибуты не публикуются (F-B01)', () => {
  it('обычный атрибут публикуется', () => {
    expect(isPublishableEmployeeAttrDef({ code: 'birth_date', metaJson: null })).toBe(true);
  });

  it('атрибут с флагом serverOnly — не публикуется', () => {
    expect(
      isPublishableEmployeeAttrDef({
        code: 'chat_display_name',
        metaJson: JSON.stringify({ serverOnly: true }),
      }),
    ).toBe(false);
  });

  it('credential по коду — не публикуется, даже если флага нет', () => {
    expect(isPublishableEmployeeAttrDef({ code: 'password_hash', metaJson: null })).toBe(false);
  });

  it('серверный код без флага — не публикуется (флаг могли снять)', () => {
    expect(isPublishableEmployeeAttrDef({ code: 'login', metaJson: null })).toBe(false);
    expect(isPublishableEmployeeAttrDef({ code: 'system_role', metaJson: null })).toBe(false);
  });
});
