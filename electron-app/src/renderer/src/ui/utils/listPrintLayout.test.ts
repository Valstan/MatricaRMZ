import { describe, expect, it } from 'vitest';

import { DEFAULT_PRINT_TYPOGRAPHY, resolvePrintTypography } from '@matricarmz/shared';

import {
  PRINT_FONT_STEPS,
  ROW_NUMBER_COLUMN_MM,
  planListPrintLayout,
  printableWidthMm,
  type PrintColumnSpec,
} from './listPrintLayout.js';

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

describe('раскладка печати списка', () => {
  it('узкий список печатается книжно, крупным кеглем и без потерь', () => {
    const plan = planListPrintLayout({
      columns: [
        { label: 'Двигатель', valueChars: 8 },
        { label: 'Заказчик', valueChars: 14 },
        { label: 'Дата', valueChars: 10 },
      ],
    });
    expect(plan.orientation).toBe('portrait');
    expect(plan.fontSizePt).toBe(12);
    expect(plan.clippedLabels).toEqual([]);
    expect(plan.truncatedLabels).toEqual([]);
    expect(sum(plan.widthsMm)).toBeLessThanOrEqual(printableWidthMm('portrait', plan.marginMm) + 0.01);
  });

  it('первая колонка — «№», её ширина не меньше служебного минимума', () => {
    const plan = planListPrintLayout({ columns: [{ label: 'Дата', valueChars: 10 }] });
    expect(plan.widthsMm).toHaveLength(2);
    expect(plan.widthsMm[0] ?? 0).toBeGreaterThanOrEqual(ROW_NUMBER_COLUMN_MM);
  });

  it('ширина колонки «№» растёт под номер строки: четырёхзначный номер влезает целиком', () => {
    const short = planListPrintLayout({ columns: [{ label: 'Дата', valueChars: 10 }], numberChars: 2 });
    const long = planListPrintLayout({ columns: [{ label: 'Дата', valueChars: 10 }], numberChars: 4 });
    expect(long.widthsMm[0] ?? 0).toBeGreaterThan(short.widthsMm[0] ?? 0);
  });

  it('ширины не вылезают за печатную область листа', () => {
    for (const count of [1, 3, 8, 15]) {
      const columns = Array.from({ length: count }, (_, i) => ({ label: `Колонка ${i + 1}`, valueChars: 30 }));
      for (const orientation of ['auto', 'portrait', 'landscape'] as const) {
        const plan = planListPrintLayout({ columns, orientation });
        expect(sum(plan.widthsMm), `${count} колонок, ${orientation}`).toBeLessThanOrEqual(
          printableWidthMm(plan.orientation, plan.marginMm) + 0.01,
        );
        expect(plan.tableWidthMm).toBe(printableWidthMm(plan.orientation, plan.marginMm));
      }
    }
  });

  it('широкое по числу колонок значение не влезает в книжный лист — ширины считаются по факту', () => {
    const columns = Array.from({ length: 6 }, (_, i) => ({ label: `Поле ${i + 1}`, valueChars: 40 }));
    const plan = planListPrintLayout({ columns, orientation: 'portrait' });
    // Ширина колонки — по самому длинному значению, а не «по среднему»: иначе значение
    // обрезалось бы на бумаге, хотя места на листе ещё вагон.
    expect(sum(plan.widthsMm)).toBeLessThanOrEqual(printableWidthMm('portrait', plan.marginMm) + 0.01);
    expect(plan.truncatedLabels.length).toBeGreaterThan(0);
  });

  it('широкий список поворачивает лист, а не ужимает кегль до нечитаемого', () => {
    const columns = Array.from({ length: 8 }, () => ({ label: 'Наименование', valueChars: 20 }));
    const plan = planListPrintLayout({ columns, orientation: 'auto' });
    expect(plan.orientation).toBe('landscape');
    // Жирная шапка широкая (11 знаков на колонку), поэтому на альбомный лист восемь
    // «Наименований» влезают при 10 pt, а не при 12 — но и не на самом мелком кегле.
    expect(plan.fontSizePt).toBe(10);
    expect(plan.clippedLabels).toEqual([]);
  });

  it('средняя форма тоже печатается альбомно: книжный лист заставил бы ужать кегль', () => {
    const columns = Array.from({ length: 5 }, () => ({ label: 'Наименование', valueChars: 20 }));
    const plan = planListPrintLayout({ columns, orientation: 'auto' });
    expect(plan.orientation).toBe('landscape');
    expect(plan.fontSizePt).toBeGreaterThanOrEqual(10);
  });

  it('книжная ориентация, выбранная руками, не подменяется альбомной', () => {
    const columns = Array.from({ length: 8 }, () => ({ label: 'Наименование', valueChars: 20 }));
    const plan = planListPrintLayout({ columns, orientation: 'portrait' });
    expect(plan.orientation).toBe('portrait');
    expect(plan.fontSizePt).toBeLessThan(12);
    // Восемь «Наименований» на книжный лист не влезают даже мелким кеглем — планировщик
    // называет потери, а не делает вид, что всё уместилось (лист при этом остаётся книжным).
    expect(plan.clippedLabels.length).toBeGreaterThan(0);
    expect(sum(plan.widthsMm)).toBeLessThanOrEqual(printableWidthMm('portrait', plan.marginMm) + 0.01);
  });

  it('когда не влезает даже 8 pt — называет колонки, которым не хватило места', () => {
    const columns = Array.from({ length: 15 }, (_, i) => ({ label: `Характеристика ${i + 1}`, valueChars: 30 }));
    const plan = planListPrintLayout({ columns, orientation: 'auto' });
    expect(plan.fontSizePt).toBe(Math.min(...PRINT_FONT_STEPS));
    expect(plan.clippedLabels.length).toBeGreaterThan(0);
    expect(plan.clippedLabels.length).toBeLessThanOrEqual(columns.length);
    expect(sum(plan.widthsMm)).toBeLessThanOrEqual(printableWidthMm(plan.orientation, plan.marginMm) + 0.01);
  });

  it('пустой список колонок даёт колонку «№» и не падает', () => {
    const plan = planListPrintLayout({ columns: [] });
    expect(plan.widthsMm).toHaveLength(1);
    expect(plan.fontSizePt).toBe(12);
  });

  it('шапка считается жирной: длинному слову заголовка достаётся больше обычного веса', () => {
    // Жирный заголовок шире значений на ~8%: без поправки слово шапки вылезало из колонки
    // на пару пикселей и накладывалось на соседнюю (поймано смоуком на «Номер»).
    const plan = planListPrintLayout({
      columns: [{ label: 'Контрагент', valueChars: 1 }],
      orientation: 'portrait',
      fontSizePt: 12,
    });
    const regularEstimate = 10 * 12 * 0.18 + 4.4;
    expect(plan.widthsMm[1]).toBeGreaterThan(regularEstimate);
    expect(plan.clippedLabels).toEqual([]);
  });

  it('очень длинные значения считаются как потолок, а не растягивают лист', () => {
    const short = planListPrintLayout({ columns: [{ label: 'Комментарий', valueChars: 45 }] });
    const long = planListPrintLayout({ columns: [{ label: 'Комментарий', valueChars: 4000 }] });
    expect(long.widthsMm).toEqual(short.widthsMm);
    expect(long.fontSizePt).toBe(short.fontSizePt);
  });

  it('кегль уменьшается ступенями 12 → 10 → 9 → 8, а не подбирается дробно', () => {
    const columns = Array.from({ length: 6 }, (_, i) => ({ label: `Поле ${i + 1}`, valueChars: 18 }));
    for (const orientation of ['auto', 'portrait', 'landscape'] as const) {
      const plan = planListPrintLayout({ columns, orientation });
      expect(PRINT_FONT_STEPS).toContain(plan.fontSizePt);
    }
  });

  it('прибитый кегль не подменяется: так переключатель в окне предпросмотра пересчитывает ширины', () => {
    const columns = Array.from({ length: 8 }, () => ({ label: 'Наименование', valueChars: 20 }));
    for (const fontSizePt of PRINT_FONT_STEPS) {
      const plan = planListPrintLayout({ columns, orientation: 'landscape', fontSizePt });
      expect(plan.fontSizePt).toBe(fontSizePt);
      expect(plan.orientation).toBe('landscape');
      expect(sum(plan.widthsMm)).toBeLessThanOrEqual(printableWidthMm('landscape', plan.marginMm) + 0.01);
    }
    // Крупный кегль на альбомном листе честно называет то, что перестало влезать, —
    // вместо молчаливой обрезки на печати.
    const big = planListPrintLayout({ columns, orientation: 'landscape', fontSizePt: 12 });
    const small = planListPrintLayout({ columns, orientation: 'landscape', fontSizePt: 8 });
    expect(small.clippedLabels.length).toBeLessThanOrEqual(big.clippedLabels.length);
  });
});

describe('раскладка печати: колонки-номера', () => {
  it('ширина колонки — одна на колонку таблицы, без сдвига', () => {
    // Раньше колонки-номера попадали в расчёт И отдельной колонкой «№» — ширины уезжали
    // на одну колонку вбок, и на листе колонки наезжали друг на друга.
    const fields: PrintColumnSpec[] = [
      { label: 'Двигатель', valueChars: 8 },
      { label: 'Заказчик', valueChars: 14 },
    ];
    const plan = planListPrintLayout({
      columns: fields,
      numberColumns: { number: true, groupNumber: true },
    });
    expect(plan.widthsMm).toHaveLength(2 + fields.length);
  });

  it('без колонок-номеров ширины — только по колонкам данных', () => {
    const fields: PrintColumnSpec[] = [{ label: 'Двигатель', valueChars: 8 }];
    const plan = planListPrintLayout({ columns: fields, numberColumns: { number: false, groupNumber: false } });
    expect(plan.widthsMm).toHaveLength(fields.length);
  });
});

describe('раскладка печати: типографика по ролям', () => {
  it('у каждой роли свой кегль: строки, шапка столбцов, колонка «№»', () => {
    const typography = resolvePrintTypography(DEFAULT_PRINT_TYPOGRAPHY, {
      roles: {
        row: { fontSizePt: 9 },
        columnHeader: { fontSizePt: 12 },
        rowNumber: { fontSizePt: 8 },
        docHeader: { fontSizePt: 18 },
        footer: { fontSizePt: 7 },
      },
    });
    const plan = planListPrintLayout({
      columns: [{ label: 'Двигатель', valueChars: 8 }],
      orientation: 'portrait',
      typography,
    });
    expect(plan.fontSizePt).toBe(9);
    expect(plan.columnHeaderFontSizePt).toBe(12);
    expect(plan.rowNumberFontSizePt).toBe(8);
    expect(plan.docHeaderFontSizePt).toBe(18);
    expect(plan.footerFontSizePt).toBe(7);
  });

  it('кегль строк из настройки не перебивается подбором по ширине', () => {
    const typography = resolvePrintTypography(DEFAULT_PRINT_TYPOGRAPHY, { roles: { row: { fontSizePt: 9 } } });
    const plan = planListPrintLayout({ columns: [{ label: 'Дата', valueChars: 10 }], typography });
    expect(plan.fontSizePt).toBe(9);
  });

  it('поля из настройки попадают в расчёт листа', () => {
    const typography = resolvePrintTypography(DEFAULT_PRINT_TYPOGRAPHY, { marginMm: 20 });
    const plan = planListPrintLayout({ columns: [{ label: 'Дата', valueChars: 10 }], typography });
    expect(plan.marginMm).toBe(20);
    expect(plan.tableWidthMm).toBe(printableWidthMm('portrait', 20));
    expect(sum(plan.widthsMm)).toBeLessThanOrEqual(printableWidthMm('portrait', 20) + 0.01);
  });

  it('ориентация из настройки побеждает «авто»', () => {
    const typography = resolvePrintTypography(DEFAULT_PRINT_TYPOGRAPHY, { orientation: 'landscape' });
    const plan = planListPrintLayout({ columns: [{ label: 'Дата', valueChars: 10 }], typography });
    expect(plan.orientation).toBe('landscape');
  });

  it('жирная шапка столбцов шире обычной — колонка под неё резервирует место', () => {
    const columns: PrintColumnSpec[] = [{ label: 'Контрагент', valueChars: 1 }];
    const bold = planListPrintLayout({
      columns,
      orientation: 'portrait',
      fontSizePt: 12,
      typography: resolvePrintTypography(DEFAULT_PRINT_TYPOGRAPHY, {
        roles: { columnHeader: { fontWeight: 'bold' } },
      }),
    });
    const plain = planListPrintLayout({
      columns,
      orientation: 'portrait',
      fontSizePt: 12,
      typography: resolvePrintTypography(DEFAULT_PRINT_TYPOGRAPHY, {
        roles: { columnHeader: { fontWeight: 'normal' } },
      }),
    });
    expect(bold.widthsMm[1] ?? 0).toBeGreaterThan(plain.widthsMm[1] ?? 0);
  });
});

describe('раскладка печати: строка в одну строку', () => {
  it('значение, которое не помещается, честно называется обрезанным', () => {
    const plan = planListPrintLayout({
      columns: [{ label: 'Комментарий', valueChars: 45 }],
      orientation: 'portrait',
      fontSizePt: 12,
    });
    expect(plan.truncatedLabels).toEqual(['Комментарий']);
  });

  it('колонка с разрешённым переносом обрезанной не считается', () => {
    const plan = planListPrintLayout({
      columns: [{ label: 'Комментарий', valueChars: 45, allowWrap: true }],
      orientation: 'portrait',
      fontSizePt: 12,
    });
    expect(plan.truncatedLabels).toEqual([]);
  });

  it('кегль уменьшается, чтобы значения помещались, а не обрезались многоточием', () => {
    // Шесть колонок по 20 знаков на альбомном листе: при 12 pt значения не влезают, и
    // раскладка берёт тот кегль, при котором они помещаются ЦЕЛИКОМ. Так и просил
    // владелец: «значения помещаются», а не «обрезаются по краю листа».
    const columns = Array.from({ length: 6 }, (_, i) => ({ label: `Поле ${i + 1}`, valueChars: 20 }));
    const plan = planListPrintLayout({ columns, orientation: 'landscape' });
    expect(plan.fontSizePt).toBe(10);
    expect(plan.truncatedLabels).toEqual([]);
    expect(plan.clippedLabels).toEqual([]);
  });

  it('узкая форма остаётся книжной — правило альбомного не срабатывает зря', () => {
    const columns = Array.from({ length: 3 }, (_, i) => ({ label: `Поле ${i + 1}`, valueChars: 20 }));
    const plan = planListPrintLayout({ columns, orientation: 'auto' });
    expect(plan.orientation).toBe('portrait');
    expect(plan.fontSizePt).toBe(12);
    expect(plan.truncatedLabels).toEqual([]);
  });
});

/**
 * Ширины, заданные оператором (из шаблона печатной формы).
 *
 * Это то, что владелец просил уметь двигать мышью (09.12.2026): ширина оператора
 * — главная, раскладка её не тихо урезает. А если она не помещается в полосу —
 * программа говорит об этом вслух (`overflowMm`), а не молча уезжает под обрез.
 */
describe('ширины колонок, заданные оператором', () => {
  const columns = [
    { id: 'mark', label: 'Марка', valueChars: 20 },
    { id: 'state', label: 'Состояние', valueChars: 20 },
    { id: 'note', label: 'Примечание', valueChars: 20, allowWrap: true },
  ];
  /** Без колонок-номеров: иначе «№» идёт первой и сдвигает индексы. */
  const noNumbers = { number: false, groupNumber: false };

  it('без ручных ширин поведение прежнее', () => {
    const plan = planListPrintLayout({ columns, orientation: 'portrait', fontSizePt: 10 });
    expect(plan.overflowMm).toBe(0);
  });

  it('заданная ширина выигрывает у ширины раскладки', () => {
    const auto = planListPrintLayout({
      columns,
      numberColumns: noNumbers,
      orientation: 'portrait',
      fontSizePt: 10,
    });
    const manual = planListPrintLayout({
      columns: columns.map((c) => (c.id === 'mark' ? { ...c, widthMm: 90 } : c)),
      numberColumns: noNumbers,
      orientation: 'portrait',
      fontSizePt: 10,
    });
    expect(manual.widthsMm[0]).toBeCloseTo(90, 5);
    expect(manual.widthsMm[0]).toBeGreaterThan(auto.widthsMm[0]!);
  });

  it('сумма ширин равна полосе набора', () => {
    const plan = planListPrintLayout({
      columns: columns.map((c) => (c.id === 'mark' ? { ...c, widthMm: 90 } : c)),
      numberColumns: noNumbers,
      orientation: 'portrait',
      fontSizePt: 10,
    });
    const sum = plan.widthsMm.reduce((s, w) => s + w, 0);
    expect(sum).toBeCloseTo(plan.tableWidthMm, 1);
    expect(plan.overflowMm).toBe(0);
  });

  it('ширины не помещаются — программа говорит об этом вслух', () => {
    const plan = planListPrintLayout({
      columns: columns.map((c) => (c.id === 'mark' ? { ...c, widthMm: 400 } : c)),
      numberColumns: noNumbers,
      orientation: 'portrait',
      fontSizePt: 10,
    });
    expect(plan.overflowMm).toBeGreaterThan(0);
  });

  it('узкая колонка попадает в «обрезанные» — на листе будет многоточие', () => {
    const plan = planListPrintLayout({
      columns: columns.map((c) => (c.id === 'state' ? { ...c, widthMm: 5 } : c)),
      numberColumns: noNumbers,
      orientation: 'portrait',
      fontSizePt: 10,
    });
    expect(plan.truncatedLabels).toContain('Состояние');
  });

  it('колонка-номер тоже берёт ширину из шаблона', () => {
    const plan = planListPrintLayout({
      columns,
      orientation: 'portrait',
      fontSizePt: 10,
      numberWidths: { number: 24 },
    });
    // Первая колонка листа — сквозной «№».
    expect(plan.widthsMm[0]).toBeCloseTo(24, 5);
  });
});
