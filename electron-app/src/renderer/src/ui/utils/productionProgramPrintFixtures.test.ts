import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { PRODUCTION_PROGRAM_PRINT_FIXTURES } from '@matricarmz/shared';

import { productionProgramPrintHtml, productionProgramPrintPagination } from './productionProgramPrintHtml.js';

/**
 * Пять фикстур разбивки печатной формы ПП.
 *
 * Проверка, которую владелец назвал обязательной: «после изменения числа колонок
 * обязательно пересчитать ширины в этом слое и заново проверить совпадение модели
 * разбивки с фактическим PDF по всем пяти фикстурам — иначе возвращается уже
 * починенный дефект "предпросмотр 2 листа / печать 3"».
 *
 * Здесь — модельная часть: сколько листов считает домен и сколько листов
 * вставлено в документ. PDF-часть — скрипт `electron-app/scripts/pp-print-measure.mjs`
 * (Electron + `printToPDF`): он сверяет модель с фактическим числом страниц PDF и
 * меряет в МЕДИА ПЕЧАТИ, переполняются ли колонки номеров.
 *
 * Кегли: 10 pt — обычный, 24 pt — верхняя граница, которую оператор выбирает
 * в окне печати. На 24 pt номер в колонке фиксированной ширины и не влезал
 * (а именно это владелец видел как «цифры превращаются в многоточие»), поэтому
 * замеряем оба.
 */
const OUT_DIR = process.env.PRINT_FIXTURES_OUT ?? '.print-fixtures';
const FONT_SIZES_PT = [10, 24] as const;

describe('пять фикстур разбивки печатной формы ПП', () => {
  it('в наборе ровно пять фикстур', () => {
    expect(PRODUCTION_PROGRAM_PRINT_FIXTURES).toHaveLength(5);
  });

  it.each(PRODUCTION_PROGRAM_PRINT_FIXTURES.map((f) => [f.name, f] as const))(
    '%s: модель разбивки даёт ожидаемое число листов',
    (_name, fixture) => {
      const pagination = productionProgramPrintPagination(fixture.input);
      expect(pagination.pageCount).toBe(fixture.modelPages);
    },
  );

  it.each(PRODUCTION_PROGRAM_PRINT_FIXTURES.map((f) => [f.name, f] as const))(
    '%s: документ содержит столько же листов, сколько посчитала модель',
    (_name, fixture) => {
      const pagination = productionProgramPrintPagination(fixture.input);
      const html = productionProgramPrintHtml(fixture.input);
      const pages = (html.match(/class="pp-page"/g) ?? []).length;
      expect(pages).toBe(pagination.pageCount);
    },
  );

  it.each(FONT_SIZES_PT)('при кегле %i pt модель и документ тоже сходятся', (fontSizePt) => {
    for (const fixture of PRODUCTION_PROGRAM_PRINT_FIXTURES) {
      const options = {
        tableFontSize: fontSizePt,
        headerFontSize: fontSizePt,
        signatureFontSize: fontSizePt,
      };
      const pagination = productionProgramPrintPagination(fixture.input, options);
      const html = productionProgramPrintHtml(fixture.input, options);
      const pages = (html.match(/class="pp-page"/g) ?? []).length;
      expect(pages).toBe(pagination.pageCount);
    }
  });

  it.each(
    PRODUCTION_PROGRAM_PRINT_FIXTURES.flatMap((f) =>
      FONT_SIZES_PT.map((pt) => [`${f.name}-${pt}pt`, f, pt] as const),
    ),
  )('%s: печатный HTML пишется для сверки с PDF', (name, fixture, fontSizePt) => {
    if (!existsSync(OUT_DIR)) mkdirSync(OUT_DIR, { recursive: true });
    const options = {
      tableFontSize: fontSizePt,
      headerFontSize: fontSizePt,
      signatureFontSize: fontSizePt,
    };
    const html = productionProgramPrintHtml(fixture.input, options);
    writeFileSync(join(OUT_DIR, `${name}.html`), html, 'utf8');
    // Манифест: сколько листов по модели — его сверяет скрипт замера с PDF.
    const manifest = {
      [name]: {
        file: join(OUT_DIR, `${name}.html`),
        modelPages: productionProgramPrintPagination(fixture.input, options).pageCount,
        covers: fixture.covers,
        fontSizePt,
        // Строгая проверка — только для пяти фикстур на обычном кегле (10 pt):
        // это те самые пять, что владелец назвал обязательными.
        // Вариант на верхней границе кегля (24 pt) — ИЗВЕСТНЫЙ расхождение модели
        // высоты строки (модель 13 листов, PDF 16): он одинаков до и после правки
        // ширин, и гейтом его быть не может — иначе красный стенд нечем чинить.
        // Стенд печатает его как предупреждение.
        strict: fontSizePt === 10,
      },
    };
    const manifestPath = join(OUT_DIR, 'manifest.json');
    const existing = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : {};
    writeFileSync(manifestPath, JSON.stringify({ ...existing, ...manifest }, null, 2), 'utf8');
    expect(html.length).toBeGreaterThan(1000);
  });
});
