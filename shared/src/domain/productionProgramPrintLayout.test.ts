import { describe, expect, it } from 'vitest';

import {
  PRODUCTION_PROGRAM_PRINT_COLUMN_WIDTHS_MM,
  PRODUCTION_PROGRAM_PRINT_NOTE_COLUMN_INDEX,
  PRODUCTION_PROGRAM_PRINT_SIGNATURE_RULE_MIN_MM,
  PRODUCTION_PROGRAM_PRINT_STRIP_WIDTH_MM,
  productionProgramNoteCellUsableMm,
  productionProgramNumberColumnWidthMm,
  productionProgramPrintColumnWidthsMm,
  productionProgramPrintNumberDigits,
  productionProgramSignatureCellUsableMm,
  productionProgramSignatureLayout,
  productionProgramTextWidthMm,
  productionProgramWrappedLines,
} from './productionProgramPrintLayout.js';

/**
 * Общий слой раскладки печатной формы ПП.
 *
 * Это ЕДИНСТВЕННОЕ место, где живут ширины колонок и метрики текста: модель
 * разбивки (`productionProgramPagination`) и печатный HTML (`productionProgramPrintHtml`)
 * обязаны считать одно и то же. Иначе предпросмотр и бумага расходятся по
 * листам — ровно тот дефект, который чинили 07.12.2026.
 */
describe('раскладка печатной формы ПП', () => {
  it('ширины колонок в сумме — печатная полоса (271 мм)', () => {
    // A4 альбомной ориентации (297 мм) минус поля 12,7 мм с двух сторон.
    const sum = PRODUCTION_PROGRAM_PRINT_COLUMN_WIDTHS_MM.reduce((s, w) => s + w, 0);
    expect(sum).toBeCloseTo(271, 5);
    // Семь колонок: № п/п, № в договоре, марка, состояние, этап, дата этапа,
    // примечание (заказ владельца 07.12.2026, 17:06).
    expect(PRODUCTION_PROGRAM_PRINT_COLUMN_WIDTHS_MM).toHaveLength(7);
  });

  it('«Примечание» — последняя колонка и единственная с переносом', () => {
    // Причина ошибки строки обрезать на бумаге нельзя (D-246) ⇒ перенос
    // разрешён только здесь; остальные шесть — одна строка + многоточие.
    expect(PRODUCTION_PROGRAM_PRINT_NOTE_COLUMN_INDEX).toBe(6);
    expect(PRODUCTION_PROGRAM_PRINT_NOTE_COLUMN_INDEX).toBe(
      PRODUCTION_PROGRAM_PRINT_COLUMN_WIDTHS_MM.length - 1,
    );
  });

  it('полезная ширина «Примечания» считается от ширины колонки', () => {
    const usable = productionProgramNoteCellUsableMm();
    expect(usable).toBeLessThan(53);
    expect(usable).toBeGreaterThan(48);
  });

  it('строка подписи: должность — черта — расшифровка', () => {
    const layout = productionProgramSignatureLayout('Главный инженер', 'И.О. Иванов', 10);
    // Черта — место под подпись рукой.
    expect(layout.ruleWidthMm).toBe(PRODUCTION_PROGRAM_PRINT_SIGNATURE_RULE_MIN_MM);
    // Должность — на остаток строки, расшифровка — своя ширина.
    expect(layout.captionWidthMm).toBeGreaterThan(40);
    expect(layout.nameWidthMm).toBeGreaterThan(15);
    // Обе части в одну строку: перенос расшифровки не считается.
    expect(layout.captionLines).toBe(1);
    expect(layout.nameLines).toBe(1);
    // Высота строки = строка текста + отбивка между подписантами.
    expect(layout.heightMm).toBeGreaterThan(8);
    expect(layout.heightMm).toBeLessThan(12);
  });

  it('длинная должность переносится — и строка подписи становится выше', () => {
    const short = productionProgramSignatureLayout('Мастер участка', 'И.О. Иванов', 10);
    const long = productionProgramSignatureLayout(
      'Начальник отдела снабжения и внешней кооперации',
      'И.О. Иванов',
      10,
    );
    expect(long.captionLines).toBeGreaterThan(short.captionLines);
    expect(long.heightMm).toBeGreaterThan(short.heightMm);
  });

  it('части строки подписи в сумме влезают в её ячейку', () => {
    const cellMm = productionProgramSignatureCellUsableMm();
    const layout = productionProgramSignatureLayout(
      'Начальник отдела снабжения и внешней кооперации',
      'В.Н. Кузнецова',
      14,
    );
    const gapsMm = 2 * 10 * (25.4 / 96);
    expect(layout.captionWidthMm + layout.ruleWidthMm + layout.nameWidthMm + gapsMm).toBeLessThanOrEqual(
      cellMm + 0.001,
    );
  });

  it('перенос считается по словам, а одно длинное слово — само по себе', () => {
    expect(productionProgramWrappedLines('', 10, 50)).toBe(1);
    expect(productionProgramWrappedLines('одно слово', 10, 50)).toBe(1);
    expect(productionProgramWrappedLines('одно слово', 10, 5)).toBeGreaterThan(1);
    // Ширина текста — с запасом к замеру (0,45 кегля на знак в Chromium).
    expect(productionProgramTextWidthMm('ООО', 10)).toBeGreaterThan(
      productionProgramTextWidthMm('ООО', 10) * 0.45,
    );
  });
});

/**
 * Ширины колонок под конкретную полосу набора и конкретные номера.
 *
 * Это починка жалобы владельца: «колонка нумерации не помещается и цифры
 * заменяются точками/многоточиями». Причина — ширина колонки была константой
 * (16 мм), а номер и кегль живые.
 */
describe('ширины колонок под полосу набора и под номер', () => {
  const base = {
    stripWidthMm: PRODUCTION_PROGRAM_PRINT_STRIP_WIDTH_MM,
    fontSizePt: 10,
    orderNoDigits: 3,
    inContractNoDigits: 3,
  };

  it('сумма ширин равна полосе набора', () => {
    const widths = productionProgramPrintColumnWidthsMm(base);
    expect(widths).toHaveLength(7);
    expect(widths.reduce((s, w) => s + w, 0)).toBeCloseTo(base.stripWidthMm, 5);
  });

  it('колонка номера растёт вместе с числом знаков', () => {
    // На 10 pt базовых 16 мм хватает на шесть знаков — дальше колонка растёт.
    const short = productionProgramPrintColumnWidthsMm({ ...base, orderNoDigits: 2 });
    const long = productionProgramPrintColumnWidthsMm({ ...base, orderNoDigits: 8 });
    expect(long[0]!).toBeGreaterThan(short[0]!);
  });

  it('колонка номера растёт вместе с кеглем', () => {
    const small = productionProgramPrintColumnWidthsMm({ ...base, fontSizePt: 8 });
    const big = productionProgramPrintColumnWidthsMm({ ...base, fontSizePt: 24 });
    expect(big[0]!).toBeGreaterThan(small[0]!);
  });

  it('колонка номера всегда не меньше базовой', () => {
    const widths = productionProgramPrintColumnWidthsMm({ ...base, orderNoDigits: 1, fontSizePt: 8 });
    expect(widths[0]!).toBeGreaterThanOrEqual(PRODUCTION_PROGRAM_PRINT_COLUMN_WIDTHS_MM[0]);
  });

  it('полоса уже — сумма всё равно равна полосе', () => {
    const widths = productionProgramPrintColumnWidthsMm({ ...base, stripWidthMm: 247 });
    expect(widths.reduce((s, w) => s + w, 0)).toBeCloseTo(247, 5);
  });

  it('полоса шире — «Примечание» тоже шире (перенос считается по этой колонке)', () => {
    const narrow = productionProgramPrintColumnWidthsMm({ ...base, stripWidthMm: 247 });
    const wide = productionProgramPrintColumnWidthsMm({ ...base, stripWidthMm: 271.6 });
    expect(wide[PRODUCTION_PROGRAM_PRINT_NOTE_COLUMN_INDEX]!).toBeGreaterThan(
      narrow[PRODUCTION_PROGRAM_PRINT_NOTE_COLUMN_INDEX]!,
    );
  });

  it('ширина под номер считается от текста, а не от константы', () => {
    const one = productionProgramNumberColumnWidthMm(1, 10);
    const five = productionProgramNumberColumnWidthMm(5, 10);
    expect(five).toBeGreaterThan(one * 2);
    // Прибавка за четыре лишних знака — не меньше ширины этих знаков.
    expect(five - one).toBeGreaterThan(productionProgramTextWidthMm('0000', 10));
  });
});

describe('сколько знаков в номерах программы', () => {
  it('берётся самый длинный номер', () => {
    const digits = productionProgramPrintNumberDigits({
      groups: [
        { rows: [{ orderNo: '1', inContractNo: '7' }] },
        { rows: [{ orderNo: '128', inContractNo: '2' }] },
      ],
    });
    expect(digits.orderNoDigits).toBe(3);
    expect(digits.inContractNoDigits).toBe(1);
  });

  it('пустая программа — один знак (колонка не схлопывается)', () => {
    expect(productionProgramPrintNumberDigits({})).toEqual({ orderNoDigits: 1, inContractNoDigits: 1 });
  });
});
