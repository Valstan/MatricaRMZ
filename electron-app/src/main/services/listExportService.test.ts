import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';

import type { ListExportSpec } from '@matricarmz/shared';

import { buildListDocument, buildListWorkbook, exportFileExtension } from './listExportService.js';

/**
 * Спека файла списка.
 *
 * Раскладка книги (владелец 05.12.2026): название, дата выгрузки, пустая строка,
 * шапка, ДАННЫЕ, и только потом — легенда (описание отбора) и итог. Легенда уехала
 * вниз: она длинная, и сверху съедала ровно то место, ради которого список печатают.
 */
const SPEC: ListExportSpec = {
  title: 'Список двигателей',
  filters: ['Вид работ: Укладка вала', 'Поиск: «вал»'],
  meta: 'Выгружено: 19.10.2026 05:12',
  columnWidthsMm: [8, 60, 40, 40, 40, 40, 45],
  columns: [
    // «№» — счётчик: без разделителя разрядов (владелец 05.12.2026).
    { label: '№', kind: 'counter' },
    { label: 'Двигатель', kind: 'text' },
    { label: 'Дата этапа', kind: 'date' },
    { label: 'Вид работ', kind: 'text' },
    { label: 'Цех', kind: 'text' },
    { label: 'Наряд', kind: 'text' },
    { label: 'Сумма', kind: 'number' },
  ],
  rows: [
    ['1', '41/26', '19.10.2026', 'Укладка вала', 'Сборка', 'СБ-12', '1 234,56'],
    ['2', '42/26', '19.10.2026 14:30', 'Шлифовка', 'Механика', 'СБ-13', '—'],
    ['3', '007', '31.02.2026', 'Контроль', 'ОТК', '—', '980'],
  ],
  fileBaseName: 'Список двигателей',
};

async function sheetXml(buffer: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buffer);
  const sheet = zip.file('xl/worksheets/sheet1.xml');
  if (!sheet) throw new Error('в книге нет листа');
  return sheet.async('string');
}

/**
 * Книга, открытая exceljs заново. Собранный файл обязан читаться тем же движком, что его писал, —
 * это единственная проверка «это правда книга», которую можно сделать без Office.
 */
async function reopenWorkbook(spec: ListExportSpec): Promise<ExcelJS.Worksheet> {
  const bytes = await buildListWorkbook(spec);
  const workbook = new ExcelJS.Workbook();
  // exceljs объявляет Buffer как `interface Buffer extends ArrayBuffer`, а Node-овский Buffer —
  // это view над буфером, поэтому отдаём сам ArrayBuffer.
  const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  await workbook.xlsx.load(arrayBuffer);
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error('лист не открылся');
  return sheet;
}

/** Все тексты книги — чтобы проверить, что блока в ней нет вообще. */
async function workbookTexts(spec: ListExportSpec): Promise<string> {
  const sheet = await reopenWorkbook(spec);
  const texts: string[] = [];
  sheet.eachRow({ includeEmpty: false }, (row) => {
    row.eachCell({ includeEmpty: false }, (cell) => {
      texts.push(String(cell.value ?? ''));
    });
  });
  return texts.join('\n');
}

describe('выгрузка списка в Excel', () => {
  it('название и шапка на месте, отбор — ПОД таблицей', async () => {
    const sheet = await reopenWorkbook(SPEC);
    const values = (row: number) =>
      sheet.getRow(row).values instanceof Array ? (sheet.getRow(row).values as unknown[]).slice(1) : [];

    expect(sheet.getCell('A1').value).toBe('Список двигателей');
    expect(sheet.getCell('A2').value).toBe('Выгружено: 19.10.2026 05:12');
    expect(values(4)).toEqual(['№', 'Двигатель', 'Дата этапа', 'Вид работ', 'Цех', 'Наряд', 'Сумма']);
    expect(sheet.getCell('A5').value).toBe(1);
    expect(values(5)[1]).toBe('41/26');
    // ЛЕГЕНДА (описание отбора) — ПОД таблицей: сверху она съедала место, ради которого
    // список и выводят.
    expect(sheet.getCell('A8').value).toBe('Вид работ: Укладка вала');
    expect(sheet.getCell('A9').value).toBe('Поиск: «вал»');
  });

  it('числа и даты уходят значениями, а не текстом', async () => {
    const xml = await sheetXml(await buildListWorkbook(SPEC));
    // Сумма — число: в Excel по колонке считается СУММ, а не склеивается текст.
    expect(xml).toContain('<v>1234.56</v>');
    // 19.10.2026 — дата: порядковый номер Excel, а не строка.
    const dateCell = /<c r="C5"[^>]*>([\s\S]*?)<\/c>/.exec(xml)?.[1] ?? '';
    expect(dateCell).toContain('<v>');
    expect(dateCell).not.toContain('t="s"');
    expect(dateCell).not.toContain('19.10.2026');
  });

  it('нумерация — без разделителя разрядов, суммы — как были', async () => {
    const sheet = await reopenWorkbook(SPEC);
    // Владелец 05.12.2026: «в таблицу выходят цифры с запятыми — запятые не нужно».
    // Счётчик строк — без разделителя; сумма по-прежнему разряжена (там он помогает читать).
    expect(sheet.getCell('A5').numFmt).toBe('0');
    expect(sheet.getCell('G5').numFmt).toBe('#,##0.###');
  });

  it('неразобранное остаётся текстом и не превращается в мусор', async () => {
    const sheet = await reopenWorkbook(SPEC);
    // «Артикул» из одних цифр остаётся текстом — нули не теряются.
    expect(sheet.getCell('B7').value).toBe('007');
    // «31.02.2026» не существует: в дату не превращаем и в соседний день не сдвигаем.
    expect(sheet.getCell('C7').value).toBe('31.02.2026');
    // Прочерк вместо суммы — текст, как и на экране.
    expect(sheet.getCell('G6').value).toBe('—');
  });

  it('форматы чисел и дат описаны в стилях книги', async () => {
    const zip = await JSZip.loadAsync(await buildListWorkbook(SPEC));
    const styles = await zip.file('xl/styles.xml')?.async('string');
    expect(styles).toBeDefined();
    expect(styles).toContain('#,##0.###');
    expect(styles).toContain('dd.mm.yyyy');
  });

  it('шапка закреплена и включён автофильтр', async () => {
    const xml = await sheetXml(await buildListWorkbook(SPEC));
    // Закреплены и шапка, и строки отбора над ней: при прокрутке видно, чей это список.
    expect(xml).toMatch(/<pane[^>]*state="frozen"/);
    expect(xml).toMatch(/<pane[^>]*ySplit="4"/);
    expect(xml).toContain('<autoFilter ref="A4:G7"');
  });

  it('итоговая строка — под легендой, когда блок включён', async () => {
    const sheet = await reopenWorkbook({ ...SPEC, total: { rows: 3 } });
    expect(sheet.getCell('A8').value).toBe('Вид работ: Укладка вала');
    expect(sheet.getCell('A10').value).toBe('Итого: 3');
  });

  it('снятая галочка «Название» убирает название из файла', async () => {
    // Владелец 05.12.2026: снятая галочка убирает блок и с листа, и из файла.
    const texts = await workbookTexts({ ...SPEC, title: '' });
    expect(texts).not.toContain('Список двигателей');
    expect(texts).toContain('Вид работ: Укладка вала');
  });
});

async function documentXml(spec: ListExportSpec): Promise<string> {
  const zip = await JSZip.loadAsync(await buildListDocument(spec));
  const xml = await zip.file('word/document.xml')?.async('string');
  if (!xml) throw new Error('в документе нет word/document.xml');
  return xml;
}

describe('выгрузка списка в Word', () => {
  it('ширины таблицы — в твипах: проценты Word 2007 не понимает (M80)', async () => {
    const xml = await documentXml(SPEC);
    expect(xml).toContain('w:type="dxa"');
    expect(xml).not.toContain('w:type="pct"');
  });

  it('сумма колонок сходится с шириной таблицы', async () => {
    const xml = await documentXml(SPEC);
    const tableWidth = /<w:tblW w:type="dxa" w:w="(\d+)"\/>/.exec(xml)?.[1];
    const columns = [...xml.matchAll(/<w:gridCol w:w="(\d+)"\/>/g)].map((m) => Number(m[1]));
    expect(tableWidth).toBeDefined();
    expect(columns).toHaveLength(SPEC.columns.length);
    expect(columns.reduce((sum, w) => sum + w, 0)).toBe(Number(tableWidth));
    // Ширины берутся от планировщика печати, а не делятся поровну: «№» уже «Двигателя».
    expect(columns[0]).toBeLessThan(columns[1]!);
  });

  it('документ не кончается таблицей — иначе Word объявляет файл повреждённым', async () => {
    const xml = await documentXml(SPEC);
    expect(xml.indexOf('</w:tbl>')).toBeGreaterThan(-1);
    expect(xml.slice(xml.lastIndexOf('</w:tbl>'))).toContain('<w:p');
  });

  it('содержимое списка и отбор попадают в документ', async () => {
    const xml = await documentXml(SPEC);
    expect(xml).toContain('Список двигателей');
    expect(xml).toContain('Поиск: «вал»');
    expect(xml).toContain('41/26');
    expect(xml).toContain('1 234,56');
  });

  it('легенда — ПОД таблицей (владелец 05.12.2026)', async () => {
    const xml = await documentXml(SPEC);
    expect(xml.indexOf('Поиск: «вал»')).toBeGreaterThan(xml.lastIndexOf('</w:tbl>'));
  });

  it('итоговая строка — после таблицы', async () => {
    const xml = await documentXml({ ...SPEC, total: { rows: 3 } });
    expect(xml.indexOf('Итого: 3')).toBeGreaterThan(xml.lastIndexOf('</w:tbl>'));
  });

  it('управляющие символы не доезжают до XML', async () => {
    const xml = await documentXml({
      ...SPEC,
      rows: [['1', 'двигатель\u0001с\u0008 браком', '19.10.2026', 'Укладка', 'Сборка', 'СБ-1', '10']],
    });
    expect(xml).toContain('двигательс браком');
    for (const code of [0x00, 0x01, 0x08, 0x0b, 0x0c, 0x1f]) {
      expect(xml, `в документе остался управляющий символ U+${code.toString(16).padStart(4, '0')}`).not.toContain(
        String.fromCharCode(code),
      );
    }
  });

  it('широкий список печатается альбомной страницей', async () => {
    const xml = await documentXml(SPEC);
    expect(xml).toContain('<w:pgSz w:w="16838" w:h="11906"');
    // Ориентация едет в сам документ: без неё Word считал альбомный лист портретным.
    expect(xml).toContain('w:orient="landscape"');
  });

  it('поля листа — из плана печати: края таблицы не срезаются', async () => {
    // Владелец 05.12.2026: «в Word края обрезает». Причина была одна — документ жил по
    // жёстким 12 мм, а ширины колонок планировщик считал по полям оператора.
    const xml = await documentXml({ ...SPEC, page: { orientation: 'landscape', marginMm: 10 } });
    const margin = /<w:pgMar[^>]*w:right="(\d+)"[^>]*w:left="(\d+)"/.exec(xml);
    const tableWidth = Number(/<w:tblW w:type="dxa" w:w="(\d+)"\/>/.exec(xml)?.[1]);
    expect(margin?.[1]).toBe('567');
    expect(margin?.[2]).toBe('567');
    // Поле 10 мм = 567 твипов; полоса набора — лист минус два поля.
    expect(tableWidth).toBe(16838 - 567 * 2);
  });

  it('рамки таблицы чёрные', async () => {
    // Владелец 05.12.2026: «линии, таблицы нужно сделать чёрными, чтобы их было видно».
    const xml = await documentXml(SPEC);
    const borders = /<w:tblBorders>[\s\S]*?<\/w:tblBorders>/.exec(xml)?.[0] ?? '';
    expect(borders).toContain('w:color="000000"');
    expect(borders).toContain('w:sz="4"');
  });

  it('без ширин от планировщика таблица всё равно собирается', async () => {
    const { columnWidthsMm: _drop, ...noWidths } = SPEC;
    const xml = await documentXml(noWidths);
    expect(xml).toContain('w:type="dxa"');
    expect(xml).not.toContain('w:type="pct"');
  });

  it('узкие колонки на узком поле не вылезают за полосу набора', async () => {
    // Регресс на обрезанный край: раньше минимальная ширина колонки МОГЛА сделать таблицу
    // шире полосы — и Word срезал правый край именно там, где список печатают.
    const columns = Array.from({ length: 20 }, (_, i) => ({ label: `Колонка ${i + 1}`, kind: 'text' as const }));
    const rows = [columns.map((_, i) => `значение ${i + 1}`)];
    const xml = await documentXml({
      ...SPEC,
      columns,
      rows,
      columnWidthsMm: columns.map(() => 20),
      page: { orientation: 'portrait', marginMm: 12 },
    });
    const tableWidth = Number(/<w:tblW w:type="dxa" w:w="(\d+)"\/>/.exec(xml)?.[1]);
    const widths = [...xml.matchAll(/<w:gridCol w:w="(\d+)"\/>/g)].map((m) => Number(m[1]));
    expect(widths).toHaveLength(columns.length);
    expect(widths.reduce((sum, w) => sum + w, 0)).toBe(tableWidth);
    // Полоса набора книжного A4 при полях 12 мм.
    expect(tableWidth).toBe(11906 - Math.round(12 * 56.6929) * 2);
  });

  it('в списке без колонок отказываем честно, а не собираем пустой файл', async () => {
    await expect(buildListDocument({ ...SPEC, columns: [], rows: [] })).rejects.toThrow(/колонк/);
    await expect(buildListWorkbook({ ...SPEC, columns: [], rows: [] })).rejects.toThrow(/колонк/);
  });
});

describe('расширение файла', () => {
  it('соответствует формату', () => {
    expect(exportFileExtension('xlsx')).toBe('.xlsx');
    expect(exportFileExtension('docx')).toBe('.docx');
  });
});

/**
 * Выгрузка с группировкой (промт КАРМАНА #164): файл повторяет раскладку списка — заголовок
 * группы стоит ПЕРЕД первой строкой своей группы, и строки идут внутри своих групп. Раньше
 * файл был плоской сеткой, и связь «эти строки — под этим заказчиком» терялась.
 */
const GROUPED_SPEC: ListExportSpec = {
  ...SPEC,
  groups: [
    { rowIndex: 0, label: 'Альфа', depth: 0 },
    { rowIndex: 2, label: '12/2024', depth: 1 },
  ],
};

describe('выгрузка списка с группировкой', () => {
  it('в книге — заголовок группы строкой перед первой строкой своей группы', async () => {
    const sheet = await reopenWorkbook(GROUPED_SPEC);
    expect(sheet.getCell('A5').value).toBe('Альфа');
    expect(sheet.getCell('A8').value).toBe('12/2024');
    // Строки данных сдвинулись: первая — в строке 6, вторая — в 7, третья — в 9.
    expect(sheet.getCell('B6').value).toBe('41/26');
    expect(sheet.getCell('B7').value).toBe('42/26');
    expect(sheet.getCell('B9').value).toBe('007');
  });

  it('в документе Word — заголовок группы ячейкой на всю ширину таблицы', async () => {
    const xml = await documentXml(GROUPED_SPEC);
    expect(xml).toContain('Альфа');
    expect(xml).toContain('12/2024');
    expect(xml).toContain(`<w:gridSpan w:val="${GROUPED_SPEC.columns.length}"/>`);
  });
});
