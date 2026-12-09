import { describe, expect, it, vi } from 'vitest';

// Сервис изделий тянет pg-пул через `database/db.js` — заглушаем его, чтобы
// импорт модуля не поднимал соединение (тот же приём, что в
// `backend-api/src/auth/permissions.test.ts`).
vi.mock('../database/db.js', () => ({ db: {}, pool: {} }));

const { describeProductHolding } = await import('../services/productService.js');

/**
 * ПРАВИЛО ВЛАДЕЛЬЦА (09.12.2026): «либо ремфонд, либо заказ».
 *
 * Принадлежность изделия — ВЫВОД из договора, а не хранимый флаг: флаг
 * разошёлся бы с договором при первом же переносе изделия из фонда в заказ.
 * Серверная дверь отдаёт ту же подпись, что и домен, — тест держит их вместе.
 */
describe('принадлежность изделия: ремфонд или заказ', () => {
  it('без договора — на ремфонде', () => {
    expect(describeProductHolding({ contractId: null })).toEqual({
      holding: 'repair_fund',
      label: 'На ремфонде',
    });
    expect(describeProductHolding({ contractId: '' })).toEqual({
      holding: 'repair_fund',
      label: 'На ремфонде',
    });
  });

  it('с договором — по заказу', () => {
    expect(describeProductHolding({ contractId: 'c-239' })).toEqual({
      holding: 'contract',
      label: 'По заказу',
    });
  });

  it('мусорный вход не выдаёт «по заказу»', () => {
    expect(describeProductHolding(null).holding).toBe('repair_fund');
    expect(describeProductHolding(undefined).holding).toBe('repair_fund');
  });

  it('подпись принадлежности совпадает с доменной', () => {
    // Сервер и домен не должны разойтись в слове: на экране «На ремфонде»,
    // в отчёте — тоже «На ремфонде».
    const card = describeProductHolding({ contractId: null });
    expect(card.label).toBe('На ремфонде');
    expect(describeProductHolding({ contractId: 'c-1' }).label).toBe('По заказу');
  });
});
