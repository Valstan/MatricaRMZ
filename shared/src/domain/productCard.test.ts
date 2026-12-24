import { describe, expect, it } from 'vitest';

import {
  ENGINE_CARD_PRODUCT_TYPES,
  PRODUCT_CARD_PRODUCT_TYPES,
  PRODUCT_CARD_TYPES,
  PRODUCT_CARD_TYPE_LABELS,
  PRODUCT_WORK_KINDS,
  PRODUCT_WORK_KIND_LABELS,
  parseProductCardType,
  parseProductWorkKind,
  productCardTypeLabel,
  productCardTypeOf,
  productCardNameMissing,
  productCardNameExplicitlyCleared,
  productNameAfterBrandChange,
  productTypeSelectionHasOnlyNonEngine,
  productTypeSelectionHasOnlyEngine,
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

// Наборы видов экземпляра — ОДИН источник правды для двух выдач номера (номер
// изделия и номер двигателя). Разошлись бы — у карточки изделия оказалось бы два
// номера, а в списке «Продукция» показывался бы RMZ вместо номера изделия.
describe('наборы видов экземпляра: изделие против двигателя', () => {
  it('не-двигатели — изделие и деталь', () => {
    expect([...PRODUCT_CARD_PRODUCT_TYPES]).toEqual(['product', 'part']);
  });

  it('двигатели — пустой вид (не задан) и явный engine', () => {
    expect([...ENGINE_CARD_PRODUCT_TYPES]).toEqual(['', 'engine']);
  });

  it('наборы не пересекаются и покрывают все виды', () => {
    const all = [...PRODUCT_CARD_PRODUCT_TYPES, ...ENGINE_CARD_PRODUCT_TYPES];
    expect(new Set(all).size).toBe(all.length);
    // Пустое значение вида (карточки до 17.12.2026) — двигатель.
    expect([...ENGINE_CARD_PRODUCT_TYPES]).toContain('');
    for (const t of PRODUCT_CARD_TYPES) {
      expect(
        [...PRODUCT_CARD_PRODUCT_TYPES, ...ENGINE_CARD_PRODUCT_TYPES].includes(t),
      ).toBe(true);
    }
  });
});

describe('отбор вида экземпляра: только не-двигательные виды', () => {  it('изделия и детали — да', () => {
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

// Э5.2c — обратная сторона Э4.2: изделиевые колонки («Наименование», «№ изделия»)
// у карточек двигателей пустые, и при отборе ТОЛЬКО вида «Двигатель» их прячут.
describe('отбор вида экземпляра: только двигатели', () => {
  it('двигатель — да', () => {
    expect(productTypeSelectionHasOnlyEngine(['engine'])).toBe(true);
    expect(productTypeSelectionHasOnlyEngine(['engine', 'engine'])).toBe(true);
  });

  it('изделие или деталь в отборе — нет (список смешанный)', () => {
    expect(productTypeSelectionHasOnlyEngine(['engine', 'product'])).toBe(false);
    expect(productTypeSelectionHasOnlyEngine(['product'])).toBe(false);
    expect(productTypeSelectionHasOnlyEngine(['part'])).toBe(false);
  });

  it('пустой отбор — не «только двигатели»: колонки изделия нужны', () => {
    // Пустой отбор — смешанный список: и двигатели, и изделия в нём есть.
    expect(productTypeSelectionHasOnlyEngine([])).toBe(false);
    expect(productTypeSelectionHasOnlyEngine(null)).toBe(false);
    expect(productTypeSelectionHasOnlyEngine(undefined)).toBe(false);
  });

  it('мусорный код не превращает отбор в «только двигатели»', () => {
    // Отбор из одних неизвестных кодов — это не отбор двигателей: прятать колонки
    // изделия нельзя, в списке могут быть изделия.
    expect(productTypeSelectionHasOnlyEngine(['product_item'])).toBe(false);
  });
});

// Э5.2a — карточке изделия нужно наименование: изделие называется своим именем
// (двигатель — маркой), и карточка без имени в списке была бы пустой строкой.
describe('наименование карточки изделия', () => {
  it('у изделия и детали без имени — не хватает', () => {
    expect(productCardNameMissing({ productType: 'product', productName: '' })).toBe(true);
    expect(productCardNameMissing({ productType: 'product', productName: '   ' })).toBe(true);
    expect(productCardNameMissing({ productType: 'product', productName: null })).toBe(true);
    expect(productCardNameMissing({ productType: 'part' })).toBe(true);
  });

  it('у изделия с именем — всё в порядке', () => {
    expect(productCardNameMissing({ productType: 'product', productName: 'Редуктор' })).toBe(false);
    expect(productCardNameMissing({ productType: 'part', productName: 'Вал' })).toBe(false);
  });

  it('у двигателя имя не требуется (двигатель называется маркой)', () => {
    // Пустой вид экземпляра — двигатель (карточки до 17.12.2026 — двигатели).
    expect(productCardNameMissing({ productType: '', productName: '' })).toBe(false);
    expect(productCardNameMissing({ productType: null })).toBe(false);
    expect(productCardNameMissing({ productType: 'engine', productName: '' })).toBe(false);
  });

  it('явно снятое имя — отдельно от «не прислано»', () => {
    // Серверная дверь отбивает только явное снятие (пустая строка): `null` значит
    // «оператор не трогал», и такая строка — легитимная правка.
    expect(productCardNameExplicitlyCleared({ productType: 'product', productName: '' })).toBe(true);
    expect(productCardNameExplicitlyCleared({ productType: 'product', productName: '  ' })).toBe(true);
    expect(productCardNameExplicitlyCleared({ productType: 'product', productName: null })).toBe(false);
    expect(productCardNameExplicitlyCleared({ productType: 'product' })).toBe(false);
    expect(productCardNameExplicitlyCleared({ productType: 'product', productName: 'Редуктор' })).toBe(false);
    expect(productCardNameExplicitlyCleared({ productType: 'engine', productName: '' })).toBe(false);
  });
});

describe('наименование продукции при выборе марки двигателя', () => {
  it('пустое поле — подставляется марка', () => {
    expect(productNameAfterBrandChange({ productName: '', previousBrand: '', nextBrand: 'В-84 АМС' })).toBe('В-84 АМС');
    expect(productNameAfterBrandChange({ productName: '   ', previousBrand: 'В-59', nextBrand: 'В-84 АМС' })).toBe(
      'В-84 АМС',
    );
  });

  it('своё непустое наименование — не трогаем', () => {
    expect(
      productNameAfterBrandChange({ productName: 'Редуктор РМ-1', previousBrand: '', nextBrand: 'В-84 АМС' }),
    ).toBe('Редуктор РМ-1');
  });

  it('смена марки после автоподстановки — заменяет автозначение новой маркой', () => {
    expect(
      productNameAfterBrandChange({ productName: 'В-84 АМС', previousBrand: 'В-84 АМС', nextBrand: 'В-59 УМС' }),
    ).toBe('В-59 УМС');
  });

  it('смена марки после ручной правки — ручное наименование остаётся', () => {
    expect(
      productNameAfterBrandChange({ productName: 'В-84 АМС (ремонт)', previousBrand: 'В-84 АМС', nextBrand: 'В-59 УМС' }),
    ).toBe('В-84 АМС (ремонт)');
  });

  it('стёртое в ноль — снова пустое, при следующем выборе марки заполняется', () => {
    expect(productNameAfterBrandChange({ productName: '', previousBrand: 'В-84 АМС', nextBrand: 'В-59 УМС' })).toBe(
      'В-59 УМС',
    );
  });

  it('очистка марки наименование не трогает (открытый вопрос владельцу)', () => {
    expect(productNameAfterBrandChange({ productName: 'В-84 АМС', previousBrand: 'В-84 АМС', nextBrand: '' })).toBe(
      'В-84 АМС',
    );
  });
});
