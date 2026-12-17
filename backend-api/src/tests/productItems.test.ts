import { describe, expect, it, vi } from 'vitest';

// Сервис изделий тянет pg-пул через `database/db.js` — заглушаем его, чтобы
// импорт модуля не поднимал соединение (тот же приём, что в
// `backend-api/src/auth/permissions.test.ts`).
vi.mock('../database/db.js', () => ({ db: {}, pool: {} }));

const { describeProductHolding, resolveProductStageFacts, resolveCardDatesAfterStage } = await import(
  '../services/productService.js'
);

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

/**
 * Текущий этап и даты приёмки/отгрузки — ИЗ ЖУРНАЛА (заказ владельца
 * 17.12.2026: «приход на завод и отгрузку»).
 *
 * Почему это проверяется на сервере: этап может быть отмечен на клиенте
 * офлайн и приехать в push — тогда колонки карточки устареют, а читать
 * надо по журналу. Сервер и клиент обязаны считать одинаково, иначе «где
 * изделие» на разных машинах будет разным.
 */
describe('этап и даты изделия считаются по журналу', () => {
  const row = {
    id: 'p-1',
    currentStageCode: null,
    currentStageAt: null,
    arrivalDate: null,
    shippingDate: null,
  };

  it('этап и даты берутся из отметок журнала', () => {
    const facts = resolveProductStageFacts(
      row,
      [
        { code: 'product_arrival', at: 1_000 },
        { code: 'product_manufacturing', at: 5_000 },
        { code: 'product_shipped', at: 9_000 },
      ],
    );
    // Текущий этап — ПОСЛЕДНИЙ ПО ДАТЕ (правило домена), а не «самый важный».
    expect(facts.currentStageCode).toBe('product_shipped');
    expect(facts.currentStageName).toBe('Отгрузка изделия заказчику');
    expect(facts.currentStageAt).toBe(9_000);
    expect(facts.arrivalDate).toBe(1_000);
    expect(facts.shippingDate).toBe(9_000);
  });

  it('журнал главнее колонок карточки', () => {
    // Колонка устарела (этап отмечен на клиенте, карточку сервер не
    // пересчитал) — читаем по журналу, иначе карточка покажет не тот этап.
    const facts = resolveProductStageFacts(
      { ...row, currentStageCode: 'product_arrival', currentStageAt: 500 },
      [{ code: 'product_manufacturing', at: 5_000 }],
    );
    expect(facts.currentStageCode).toBe('product_manufacturing');
    expect(facts.currentStageAt).toBe(5_000);
  });

  it('без отметок журнала — колонки карточки как запасной вариант', () => {
    const facts = resolveProductStageFacts(
      { ...row, currentStageCode: 'product_inspection', currentStageAt: 700, arrivalDate: 600 },
      [],
    );
    expect(facts.currentStageCode).toBe('product_inspection');
    expect(facts.arrivalDate).toBe(600);
    expect(facts.shippingDate).toBeNull();
  });
});

/**
 * Отметка этапа НЕ стирает дату, заведённую вручную.
 *
 * Дата могла прийти из легаси или из миграции, а этапа приёмки в журнале нет.
 * Если бы запись обнуляла колонку, любая отметка другого этапа стирала бы
 * дату приёмки — тихая порча живых данных.
 */
describe('отметка этапа не стирает дату, которой нет в журнале', () => {
  it('дата из колонки сохраняется, когда события в журнале нет', () => {
    const dates = resolveCardDatesAfterStage({ arrivalDate: 600, shippingDate: null }, [
      { code: 'product_manufacturing', at: 5_000 },
    ]);
    expect(dates).toEqual({ arrivalDate: 600, shippingDate: null });
  });

  it('журнал побеждает: этап приёмки перебивает колонку', () => {
    const dates = resolveCardDatesAfterStage({ arrivalDate: 600, shippingDate: null }, [
      { code: 'product_arrival', at: 1_000 },
    ]);
    expect(dates.arrivalDate).toBe(1_000);
  });

  it('пустая карточка и пустой журнал — дат нет', () => {
    expect(resolveCardDatesAfterStage({ arrivalDate: null, shippingDate: null }, [])).toEqual({
      arrivalDate: null,
      shippingDate: null,
    });
  });
});
