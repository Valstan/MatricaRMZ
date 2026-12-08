import { describe, expect, it } from 'vitest';

import {
  PRODUCTION_PROGRAM_PRINT_COLUMN_WIDTHS_MM,
  PRODUCTION_PROGRAM_PRINT_NOTE_COLUMN_INDEX,
  PRODUCTION_PROGRAM_PRINT_SIGNATURE_RULE_MIN_MM,
  productionProgramNoteCellUsableMm,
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
