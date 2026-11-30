import { describe, expect, it } from 'vitest';

import { DEFAULT_PRINT_TYPOGRAPHY, resolvePrintTypography, resolvePrintTypographySizes } from '@matricarmz/shared';

import { buildPrintPreviewDocumentHtml, fileListHtml, keyValueTable, printSheetCss } from './printPreview.js';

// Печатные блоки карточек («поле — значение» и список файлов) раньше были написаны в
// каждой карточке отдельно: пять и четыре копии. Теперь это один модуль, и тест
// фиксирует его вывод — чтобы правка формы печати не поехала по новым карточкам.

describe('таблица «поле — значение» печатной секции', () => {
  it('рисует строки в порядке карточки', () => {
    const html = keyValueTable([
      ['Номер', 'Д-12'],
      ['Дата', '15.06.2026'],
    ]);
    expect(html).toContain('<table><tbody>');
    expect(html).toContain('<tr><th>Номер</th><td>Д-12</td></tr>');
    expect(html).toContain('<tr><th>Дата</th><td>15.06.2026</td></tr>');
  });

  it('пустое значение — тире', () => {
    expect(keyValueTable([['Контрагент', '']])).toContain('<td>—</td>');
  });

  it('значения экранируются — HTML в печать не попадает', () => {
    const html = keyValueTable([['<b>Ж</b>', 'A & B']]);
    expect(html).toContain('&lt;b&gt;Ж&lt;/b&gt;');
    expect(html).toContain('A &amp; B');
    expect(html).not.toContain('<b>');
  });

  it('пустой набор строк даёт пустую таблицу, а не «Нет данных»', () => {
    expect(keyValueTable([])).toBe('<table><tbody></tbody></table>');
  });
});

describe('список файлов печатной секции', () => {
  it('пустой список — подпись «Нет файлов»', () => {
    expect(fileListHtml([])).toBe('<div class="muted">Нет файлов</div>');
    expect(fileListHtml(undefined)).toBe('<div class="muted">Нет файлов</div>');
    expect(fileListHtml('не список')).toBe('<div class="muted">Нет файлов</div>');
  });

  it('файлы печатаются списком, имя экранируется', () => {
    const html = fileListHtml([{ name: 'акт.pdf' }, { name: '<script>x</script>' }]);
    expect(html).toContain('<li>акт.pdf</li>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>');
  });

  it('устаревшая версия помечается бейджем', () => {
    const html = fileListHtml([{ name: 'акт.pdf', isObsolete: true }]);
    expect(html).toContain('Устаревшая версия');
    expect(html).toContain('<li>акт.pdf');
  });

  it('записи без имени (не файлы) молча пропускаются', () => {
    expect(fileListHtml([{ id: 'x' }, null, 'строка'])).toBe('<div class="muted">Нет файлов</div>');
  });
});

describe('предпросмотр: лист как на бумаге (промт КАРМАНА #271)', () => {
  const sections = [{ id: 'list', title: 'Список', html: '<table><tbody><tr><td>Д-12</td></tr></tbody></table>' }];

  it('лист A4 книжный — 210×297 мм, поля настоящие', () => {
    const css = printSheetCss({ orientation: 'portrait', marginMm: 12 });
    expect(css).toContain('width: 210mm');
    expect(css).toContain('min-height: 297mm');
    expect(css).toContain('padding: 12mm');
  });

  it('альбомный лист — 297×210 мм, поля те же', () => {
    const css = printSheetCss({ orientation: 'landscape', marginMm: 12 });
    expect(css).toContain('width: 297mm');
    expect(css).toContain('min-height: 210mm');
    expect(css).toContain('padding: 12mm');
  });

  it('поля из настройки доезжают до листа и до страницы печати', () => {
    const html = buildPrintPreviewDocumentHtml({
      title: 'Список',
      sections,
      orientation: 'portrait',
      fontSizePt: 10,
      marginMm: 18,
    });
    expect(html).toContain('@page { size: A4 portrait; margin: 18mm; }');
    expect(html).toContain('padding: 18mm');
  });

  it('документ лежит на листе, а не льётся по окну', () => {
    const html = buildPrintPreviewDocumentHtml({
      title: 'Список',
      sections,
      orientation: 'portrait',
      fontSizePt: 10,
    });
    expect(html).toContain('<div class="print-sheet">');
  });

  it('кегли по ролям попадают в CSS листа', () => {
    const typography = resolvePrintTypography(DEFAULT_PRINT_TYPOGRAPHY, {
      roles: {
        row: { fontSizePt: 9, fontWeight: 'normal' },
        columnHeader: { fontSizePt: 12, fontWeight: 'bold' },
        rowNumber: { fontSizePt: 8, fontWeight: 'medium' },
      },
    });
    const html = buildPrintPreviewDocumentHtml({
      title: 'Список',
      sections,
      orientation: 'portrait',
      fontSizePt: 9,
      typography: resolvePrintTypographySizes(typography, 9),
    });
    expect(html).toContain('table th { font-size: 12pt; font-weight: 700; }');
    expect(html).toContain('table td { font-size: 9pt; font-weight: 400; }');
    expect(html).toContain('table th.print-num, table td.print-num { font-size: 8pt; font-weight: 600; }');
  });

  it('без типографики остаётся один кегль на таблицу — как было до правки', () => {
    const html = buildPrintPreviewDocumentHtml({
      title: 'Список',
      sections,
      orientation: 'portrait',
      fontSizePt: 10,
    });
    expect(html).toContain('table th, table td { font-size: 10pt; }');
  });

  it('подвал печатается отдельной ролью', () => {
    const html = buildPrintPreviewDocumentHtml({
      title: 'Список',
      sections,
      orientation: 'portrait',
      fontSizePt: 10,
      printHeader: { title: 'Список', footer: 'Печать: 30.11.2026 11:00 · Оператор' },
    });
    expect(html).toContain('<div class="doc-footer">Печать: 30.11.2026 11:00 · Оператор</div>');
  });

  it('подвал без текста не рисуется', () => {
    const html = buildPrintPreviewDocumentHtml({
      title: 'Список',
      sections,
      orientation: 'portrait',
      fontSizePt: 10,
      printHeader: { title: 'Список' },
    });
    expect(html).not.toContain('doc-footer');
  });
});
