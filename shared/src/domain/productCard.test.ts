import { describe, expect, it } from 'vitest';

import {
  PRODUCT_CARD_TYPES,
  PRODUCT_CARD_TYPE_LABELS,
  PRODUCT_WORK_KINDS,
  PRODUCT_WORK_KIND_LABELS,
  parseProductCardType,
  parseProductWorkKind,
  productCardTypeLabel,
  productCardTypeOf,
  productTypeSelectionHasOnlyNonEngine,
  productWorkKindLabel,
} from './productCard.js';

/**
 * КАРТОЧКА ПРОДУКЦИИ — вид экземпляра и вид работ (заказ владельца 17.12.2026).
 *
 * Главное в этом модуле: вид экземпляра НЕ хранится отдельной сущностью и не
 * выводится из кода типа карточки. Код типа остаётся `engine` — отчёты
 * отбирают карточки ПО ТИПУ, и переименование сломало бы их. Различие ведёт
 * поле `product_type`, а пустое значение значит «двигатель» (карточки,
 * заведённые до 17.12.2026, — двигатели, и трактовать их иначе значило бы
 * переписать живую историю завода).
 */
describe('вид экземпляра карточки', () => {
  it('три вида: двигатель, изделие, деталь', () => {
    expect(PRODUCT_CARD_TYPES).toEqual(['engine', 'product', 'part']);
    expect(PRODUCT_CARD_TYPE_LABELS.engine).toBe('Двигатель');
    expect(PRODUCT_CARD_TYPE_LABELS.product).toBe('Изделие');
    expect(PRODUCT_CARD_TYPE_LABELS.part).toBe('Деталь');
  });

  it('пустое значение — двигатель (старые карточки)', () => {
    expect(productCardTypeOf({ productType: null })).toBe('engine');
    expect(productCardTypeOf({ productType: '' })).toBe('engine');
    expect(productCardTypeOf({})).toBe('engine');
    expect(productCardTypeOf(null)).toBe('engine');
  });

  it('заданный вид читается', () => {
    expect(productCardTypeOf({ productType: 'product' })).toBe('product');
    expect(productCardTypeOf({ productType: 'part' })).toBe('part');
    expect(productCardTypeOf({ productType: 'engine' })).toBe('engine');
  });

  it('мусорный вид — не вид', () => {
    expect(parseProductCardType('product_item')).toBeNull();
    expect(parseProductCardType('')).toBeNull();
    expect(parseProductCardType(null)).toBeNull();
    expect(parseProductCardType(undefined)).toBeNull();
  });

  it('разбор нечувствителен к регистру и пробелам', () => {
    expect(parseProductCardType('  PRODUCT ')).toBe('product');
    expect(parseProductCardType('Part')).toBe('part');
  });

  it('подпись по коду; неизвестный код — пусто', () => {
    expect(productCardTypeLabel('product')).toBe('Изделие');
    expect(productCardTypeLabel('nonsense')).toBe('');
  });
});

describe('вид работ по изделию', () => {
  it('ремонт или изготовление', () => {
    expect(PRODUCT_WORK_KINDS).toEqual(['repair', 'manufacturing']);
    expect(PRODUCT_WORK_KIND_LABELS.repair).toBe('Ремонт');
    expect(PRODUCT_WORK_KIND_LABELS.manufacturing).toBe('Изготовление');
  });

  it('мусор — не вид', () => {
    expect(parseProductWorkKind('repair')).toBe('repair');
    expect(parseProductWorkKind('manufacturing')).toBe('manufacturing');
    expect(parseProductWorkKind('сборка')).toBeNull();
    expect(parseProductWorkKind(null)).toBeNull();
  });

  it('подпись по коду; неизвестный код — пусто', () => {
    expect(productWorkKindLabel('repair')).toBe('Ремонт');
    expect(productWorkKindLabel('nonsense')).toBe('');
  });
});

describe('вид экземпляра не путается с видом работ', () => {
  it('коды видов не пересекаются', () => {
    // Изделие может быть и ремонтом, и изготовлением — это разные вещи.
    for (const cardType of PRODUCT_CARD_TYPES) {
      expect(PRODUCT_WORK_KINDS).not.toContain(cardType);
    }
  });
});

describe('отбор вида экземпляра: только не-двигательные виды', () => {
  it('изделия и детали — да', () => {
    expect(productTypeSelectionHasOnlyNonEngine(['product'])).toBe(true);
    expect(productTypeSelectionHasOnlyNonEngine(['part'])).toBe(true);
    expect(productTypeSelectionHasOnlyNonEngine(['product', 'part'])).toBe(true);
  });

  it('двигатель в отборе — нет (список смешанный)', () => {
    expect(productTypeSelectionHasOnlyNonEngine(['engine'])).toBe(false);
    expect(productTypeSelectionHasOnlyNonEngine(['engine', 'product'])).toBe(false);
  });

  it('пустой отбор — не «только изделия»: колонки двигателя нужны', () => {
    expect(productTypeSelectionHasOnlyNonEngine([])).toBe(false);
    expect(productTypeSelectionHasOnlyNonEngine(null)).toBe(false);
    expect(productTypeSelectionHasOnlyNonEngine(undefined)).toBe(false);
  });

  it('мусорный код не превращает отбор в «только изделия»', () => {
    // Отбор из одних неизвестных кодов — это не отбор изделий: прятать колонки
    // двигателя нельзя, в списке могут быть двигатели.
    expect(productTypeSelectionHasOnlyNonEngine(['product_item'])).toBe(false);
  });
});
