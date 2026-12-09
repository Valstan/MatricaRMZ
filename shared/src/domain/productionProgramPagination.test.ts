import { describe, expect, it } from 'vitest';

import { buildProductionProgramPrintModel } from './productionProgram.js';
import {
  PRODUCTION_PROGRAM_DEFAULT_MARGIN_MM,
  PRODUCTION_PROGRAM_PAGE_HEIGHT_MM,
  productionProgramColumnHeaderHeightMm,
  productionProgramPagination,
  productionProgramRowHeightForNoteMm,
  productionProgramSignaturesHeightMm,
} from './productionProgramPagination.js';
import { productionProgramSignatureLayout } from './productionProgramPrintLayout.js';

/**
 * Разбивка плана по листам (промт КАРМАНА #876, п.9–10).
 *
 * Правило модуля: разбивку считает ПРОГРАММА, а не браузер. Программа сама режет
 * план на листы и вставляет в документ явные разрывы — поэтому предпросмотр и
 * бумага совпадают по построению.
 */

const PERIOD = { start: Date.UTC(2026, 11, 1, 12), end: Date.UTC(2026, 11, 31, 12) };

function rowsWith(rowCount: number, perContract = 10) {
  const rows = [];
  for (let i = 0; i < rowCount; i += 1) {
    rows.push({
      id: `r${i}`,
      contractId: `c${Math.floor(i / perContract)}`,
      groupLabel: `Заказчик ${Math.floor(i / perContract)} · 1/1`,
      engineId: `e${i}`,
      engineMark: 'Д-245',
      engineNumber: String(i),
    });
  }
  return rows;
}

function modelWith(rowCount: number, perContract = 10) {
  return buildProductionProgramPrintModel({
    title: 'ПП',
    shop: 'Цех № 1',
    period: PERIOD,
    rows: rowsWith(rowCount, perContract),
  });
}

const SIZES = { tableFontSize: 14, headerFontSize: 14, signatureFontSize: 14 };

describe('разбивка производственной программы по листам', () => {
  it('пустой план — один лист', () => {
    const model = buildProductionProgramPrintModel({ title: 'ПП', shop: 'Цех № 1', period: PERIOD, rows: [] });
    const pagination = productionProgramPagination(model, SIZES);
    expect(pagination.pageCount).toBe(1);
    expect(pagination.pages[0]?.signatures).toBe(true);
  });

  it('маленький план умещается в один лист', () => {
    // ОДИН подписник: при семи подписантах по умолчанию (7 строк сетки подписей)
    // на кегле 14 pt план честно занимает ДВА листа — проверено печатью в Chromium
    // (стенд artifacts/verify-print): модель и PDF дают одинаковое число.
    const model = buildProductionProgramPrintModel({
      title: 'ПП',
      shop: 'Цех № 1',
      period: PERIOD,
      rows: rowsWith(5),
      signatureSlots: [{ caption: 'Коммерческий директор', employeeId: null, fullName: 'Беркута А.А.' }],
    });
    const pagination = productionProgramPagination(model, SIZES);
    expect(pagination.pageCount).toBe(1);
    expect(pagination.pages[0]?.rowCount).toBe(5);
  });

  it('подписи по умолчанию (семь) занимают отдельный лист, если не влезают', () => {
    // Кегль 14 pt + семь подписантов: блок подписей не влезает на лист с планом —
    // и модель честно отдаёт ему отдельный лист (раньше считала одну строку сетки
    // и обещала один лист, а печать давала два).
    const pagination = productionProgramPagination(modelWith(5), SIZES);
    expect(pagination.pageCount).toBe(2);
    const withSignatures = pagination.pages.filter((page) => page.signatures);
    expect(withSignatures).toHaveLength(1);
    expect(withSignatures[0]?.rowCount).toBe(0);
  });

  it('большой план делится на листы, и подписи уезжают на последний', () => {
    const pagination = productionProgramPagination(modelWith(400), SIZES);
    expect(pagination.pageCount).toBeGreaterThan(1);
    // Подписи печатаются на последнем листе — и только там.
    const withSignatures = pagination.pages.filter((page) => page.signatures);
    expect(withSignatures).toHaveLength(1);
    expect(withSignatures[0]?.index).toBe(pagination.pageCount);
    // Строк на всех листах — ровно столько, сколько в плане.
    const total = pagination.pages.reduce((sum, page) => sum + page.rowCount, 0);
    expect(total).toBe(400);
  });

  it('кегль влияет на число листов: крупнее шрифт — больше листов', () => {
    const model = modelWith(120);
    const small = productionProgramPagination(model, { ...SIZES, tableFontSize: 8 });
    const big = productionProgramPagination(model, { ...SIZES, tableFontSize: 18 });
    expect(big.pageCount).toBeGreaterThan(small.pageCount);
  });

  it('поля листа учитываются: широкие поля — меньше места на строки', () => {
    const model = modelWith(120);
    const narrow = productionProgramPagination(model, { ...SIZES, marginMm: 6 });
    const wide = productionProgramPagination(model, { ...SIZES, marginMm: 25 });
    expect(wide.pageCount).toBeGreaterThan(narrow.pageCount);
  });

  it('блок договора не рвётся, если он влезает на лист', () => {
    // 10 строк одного договора — влезают в лист целиком.
    const pagination = productionProgramPagination(modelWith(10, 10), SIZES);
    const blocks = pagination.pages.flatMap((page) => page.groups);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.continued).toBe(false);
    expect(blocks[0]?.rowCount).toBe(10);
  });

  it('лист — это полоса A4 альбомной ориентации', () => {
    expect(PRODUCTION_PROGRAM_PAGE_HEIGHT_MM).toBe(210);
    expect(PRODUCTION_PROGRAM_DEFAULT_MARGIN_MM).toBe(12.7);
  });
});

/**
 * Расхождение «предпросмотр показывает 2 листа, печать идёт на 3» (заказ
 * владельца 07.12.2026). Причина — в расчёте разбивки: он резервировал меньше
 * места, чем печать занимает на самом деле. Три недооценки, все — в модели:
 *
 *  1. блок подписей считался одной строкой сетки, а печатается `ceil(N/2)` строк;
 *  2. шапка колонок печатается на каждом листе, а её места в расчёте не было;
 *  3. «Примечание» переносится (единственная колонка с переносом), а строка
 *     всегда считалась однострочной.
 */
describe('разбивка не врёт про число листов', () => {
  it('блок подписей резервирует место по ЧИСЛУ подписантов, а не по одной строке', () => {
    // Раскладка строки подписи — из общего слоя (те же числа, что и в рендере).
    const layout = () => productionProgramSignatureLayout('Главный инженер', 'И.О. Иванов', 10);
    const one = productionProgramSignaturesHeightMm(10, 2, [layout(), layout()]);
    const seven = productionProgramSignaturesHeightMm(
      10,
      7,
      Array.from({ length: 7 }, () => layout()),
    );
    // Семь подписантов = четыре строки сетки ⇒ место заметно больше, чем у двоих.
    expect(seven).toBeGreaterThan(one * 2);
    // Число строк сетки растёт по формуле ceil(N/2): 2 подписанта — одна строка,
    // 3 и 4 — две, 7 — четыре.
    const three = productionProgramSignaturesHeightMm(
      10,
      3,
      Array.from({ length: 3 }, () => layout()),
    );
    const four = productionProgramSignaturesHeightMm(
      10,
      4,
      Array.from({ length: 4 }, () => layout()),
    );
    expect(four).toBeGreaterThan(one);
    expect(three).toBeGreaterThan(one);
    expect(four).toBeCloseTo(three, 5);
  });

  it('пустой блок подписей не занимает место', () => {
    expect(productionProgramSignaturesHeightMm(10, 0)).toBe(0);
  });

  it('шапка колонок резервируется на КАЖДОМ листе', () => {
    // Шапка колонок повторяется на каждом листе таблицы — без её места лист
    // переполнялся, и Chromium разносил его на дополнительную страницу.
    const headerMm = productionProgramColumnHeaderHeightMm(10);
    expect(headerMm).toBeGreaterThan(0);
    const model = buildProductionProgramPrintModel({
      title: 'ПП',
      shop: 'Цех № 1',
      period: PERIOD,
      rows: [],
    });
    const pagination = productionProgramPagination(model, { ...SIZES, tableFontSize: 10 });
    expect(pagination.pageCount).toBe(1);
  });

  it('строка с длинным «Примечанием» занимает больше места, чем строка без него', () => {
    const plain = productionProgramRowHeightForNoteMm(10, '');
    const wrapped = productionProgramRowHeightForNoteMm(
      10,
      'Требует данных: не подтверждён год выпуска, отсрочка согласования с заказчиком до конца месяца',
    );
    expect(wrapped).toBeGreaterThan(plain);
  });

  it('перенос «Примечания» не меняет число строк плана', () => {
    // Перенос появляется у длинных примечаний, но план состоит из тех же строк —
    // меняется лишь высота, а не состав.
    const rows = [
      { id: 'r1', contractId: 'c1', groupLabel: 'Заказчик · 1/1', engineId: 'e1', note: '' },
      {
        id: 'r2',
        contractId: 'c1',
        groupLabel: 'Заказчик · 1/1',
        engineId: 'e2',
        note: 'Требует данных: не подтверждён год выпуска',
      },
    ];
    const model = buildProductionProgramPrintModel({
      title: 'ПП',
      shop: 'Цех № 1',
      period: PERIOD,
      rows,
    });
    const pagination = productionProgramPagination(model, SIZES);
    const total = pagination.pages.reduce((sum, page) => sum + page.rowCount, 0);
    expect(total).toBe(2);
  });
});

/**
 * Сторож на дефект, найденный замером Chromium 07.12.2026: печатный HTML рисует
 * шапку группы для КАЖДОГО блока договора на листе — в том числе для
 * «продолжения» (она называет договор, чьи строки идут дальше). А место под неё
 * резервировалось только для первого блока ⇒ лист недобором переполнялся на
 * 6,61 мм ⇒ Chromium разносил его на дополнительную страницу (лишний лист).
 *
 * Проверка: высота каждого листа, посчитанная «как рисует печатный HTML»,
 * должна влезать в печатную полосу.
 */
describe('лист влезает в печатную полосу (замер Chromium 07.12.2026)', () => {
  /** Печатная полоса A4 альбомной ориентации: 210 − 2 × 12,7, мм. */
  const PRINTABLE_MM = 184.6;
  /** Гриф «УТВЕРЖДАЮ» + название + период (замер Chromium), мм. */
  const HEADER_FIRST_MM = 35.19;
  /** Название + период на листе-продолжении (замер Chromium), мм. */
  const HEADER_CONTINUATION_MM = 13.22;
  /** Шапка колонок (замер Chromium), мм. */
  const COLUMN_HEADER_MM = 6.61;
  /** Шапка группы договора (замер Chromium), мм. */
  const GROUP_HEADER_MM = 6.61;

  it('высота каждого листа влезает в полосу — вместе с шапками «продолжений»', () => {
    const fontSize = 10;
    const model = modelWith(40);
    const pagination = productionProgramPagination(model, {
      ...SIZES,
      tableFontSize: fontSize,
      headerFontSize: fontSize,
      signatureFontSize: fontSize,
    });
    expect(pagination.pageCount).toBeGreaterThan(1);
    const printed = new Map<number, number>();
    for (const page of pagination.pages) {
      let heightMm = page.index === 1 ? HEADER_FIRST_MM : HEADER_CONTINUATION_MM;
      heightMm += COLUMN_HEADER_MM;
      for (const block of page.groups) {
        // Шапка группы — для КАЖДОГО блока на листе, включая «продолжение».
        heightMm += GROUP_HEADER_MM;
        const from = printed.get(block.groupIndex) ?? 0;
        const rows = model.groups[block.groupIndex]!.rows.slice(from, from + block.rowCount);
        printed.set(block.groupIndex, from + block.rowCount);
        heightMm += rows.reduce(
          (sum, row) => sum + productionProgramRowHeightForNoteMm(fontSize, row.note),
          0,
        );
      }
      if (page.signatures) {
        heightMm += productionProgramSignaturesHeightMm(
          fontSize,
          model.signatures.length,
          model.signatures.map((s) => productionProgramSignatureLayout(s.caption, s.name, fontSize)),
        );
      }
      expect(
        heightMm,
        `лист ${page.index} не влезает в печатную полосу (${PRINTABLE_MM} мм)`,
      ).toBeLessThanOrEqual(PRINTABLE_MM);
    }
  });
});
