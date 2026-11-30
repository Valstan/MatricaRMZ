import { describe, expect, it } from 'vitest';

import { fileListHtml, keyValueTable } from './printPreview.js';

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
