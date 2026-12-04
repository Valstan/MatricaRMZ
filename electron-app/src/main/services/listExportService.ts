// Выгрузка списка в Excel и Word. Собирается в main-процессе: `exceljs` и `docx` — серверные
// библиотеки, в рендерере им не место. Рендерер отдаёт готовый `ListExportSpec` (колонки,
// строки текстом, отбор), здесь текст превращается в настоящие числа и даты — иначе в Excel
// по колонке «Сумма» не считается СУММ, а «19.10.2026» остаётся строкой и сортируется
// по алфавиту. Word получает ту же раскладку, что печатный лист: ширины приходят из
// планировщика печати (`columnWidthsMm`), а не считаются здесь заново.
import {
  BorderStyle,
  Document,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import ExcelJS from 'exceljs';

import {
  parseExportDate,
  parseExportNumber,
  sanitizeExportFileName,
  type ListExportCellKind,
  type ListExportGroup,
  type ListExportSignature,
  type ListExportSpec,
} from '@matricarmz/shared';

import { APP_NAME, DEFAULT_MARGIN_MM, MM_TO_TWIPS, PAGE_TWIPS, xmlSafe } from './exportCommon.js';

const NUMBER_FORMAT = '#,##0.###';
/** Счётчик строк («№»): число без разделителя разрядов (владелец 05.12.2026). */
const COUNTER_FORMAT = '0';
const DAY_FORMAT = 'dd.mm.yyyy';
const MINUTE_FORMAT = 'dd.mm.yyyy hh:mm';

/** Числа и даты — настоящими значениями, не разобралось — текстом: соврать дороже. */
function typedCell(kind: ListExportCellKind, text: string): { value: string | number | Date; numFmt?: string } {
  const raw = xmlSafe(text);
  if (kind === 'number' || kind === 'counter') {
    const n = parseExportNumber(text);
    if (n !== null) return { value: n, numFmt: kind === 'counter' ? COUNTER_FORMAT : NUMBER_FORMAT };
  }
  if (kind === 'date') {
    const d = parseExportDate(text);
    if (d) return { value: d.date, numFmt: d.hasTime ? MINUTE_FORMAT : DAY_FORMAT };
  }
  return { value: raw };
}

/** Ширина листа Excel считается по содержимому, а не по печатной раскладке: этот файл
 * читают и считают, и обрезанная на экране ячейка врёт сильнее, чем непохожий на лист вид. */
const MAX_COL_WIDTH = 60;
const WIDTH_SAMPLE_ROWS = 500;

/**
 * Заголовки групп — по индексу строки данных, перед которой они стоят
 * (промт КАРМАНА #164: файл повторяет группировку списка, а не плоскую сетку).
 */
function groupRowsByIndex(spec: ListExportSpec): Map<number, ListExportGroup[]> {
  const map = new Map<number, ListExportGroup[]>();
  for (const group of spec.groups ?? []) {
    const list = map.get(group.rowIndex);
    if (list) list.push(group);
    else map.set(group.rowIndex, [group]);
  }
  return map;
}

function sheetName(title: string): string {
  return sanitizeExportFileName(title).slice(0, 31) || 'Список';
}

export async function buildListWorkbook(spec: ListExportSpec): Promise<Buffer> {
  if (spec.columns.length === 0) throw new Error('в списке нет ни одной колонки');

  const wb = new ExcelJS.Workbook();
  wb.creator = APP_NAME;
  const ws = wb.addWorksheet(sheetName(spec.title));
  const width = spec.columns.length;

  // Блок «Название» — как на листе: пустое название значит «галочка снята в печатной
  // форме» (владелец 05.12.2026: снятая галочка убирает блок и с листа, и из файла).
  if (spec.title) {
    const titleRow = ws.addRow([xmlSafe(spec.title)]);
    titleRow.font = { bold: true, size: 14 };
    if (width > 1) ws.mergeCells(titleRow.number, 1, titleRow.number, width);
  }

  if (spec.meta) ws.addRow([xmlSafe(spec.meta)]).font = { color: { argb: 'FF666666' } };
  if (spec.meta) ws.addRow([]);

  const headerRow = ws.addRow(spec.columns.map((c) => xmlSafe(c.label)));
  headerRow.height = 28;
  headerRow.font = { bold: true };
  headerRow.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFEFEF' } };
    cell.border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };
    cell.alignment = { wrapText: true, vertical: 'middle' };
  });

  const groupsByIndex = groupRowsByIndex(spec);
  let lastRowNumber = headerRow.number;
  spec.rows.forEach((row, index) => {
    // Заголовок группы — строка на всю ширину, перед первой строкой своей группы.
    for (const group of groupsByIndex.get(index) ?? []) {
      const groupRow = ws.addRow([xmlSafe(group.label)]);
      groupRow.font = { bold: true };
      groupRow.eachCell((cell) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFEFEF' } };
        cell.alignment = { vertical: 'middle', indent: group.depth };
      });
      if (width > 1) ws.mergeCells(groupRow.number, 1, groupRow.number, width);
    }
    const values = spec.columns.map((col, i) => typedCell(col.kind, row[i] ?? '').value);
    const added = ws.addRow(values);
    lastRowNumber = added.number;
    spec.columns.forEach((col, i) => {
      const cell = added.getCell(i + 1);
      const fmt = typedCell(col.kind, row[i] ?? '').numFmt;
      if (fmt) cell.numFmt = fmt;
    });
  });

  spec.columns.forEach((col, i) => {
    let longest = col.label.length;
    for (const row of spec.rows.slice(0, WIDTH_SAMPLE_ROWS)) {
      longest = Math.max(longest, String(row[i] ?? '').length);
    }
    ws.getColumn(i + 1).width = Math.min(MAX_COL_WIDTH, Math.max(9, longest + 2));
  });

  // ЛЕГЕНДА (описание отбора) — ПОД таблицей (владелец 05.12.2026): она длинная, и сверху
  // съедала ровно то место, ради которого список печатают. На листе — так же.
  for (const line of spec.filters) {
    ws.addRow([xmlSafe(line)]).font = { color: { argb: 'FF666666' } };
  }
  if (spec.total) {
    ws.addRow([`Итого: ${spec.total.rows}`]).font = { bold: true };
  }

  // Блок подписей — как на печатном листе (промт КАРМАНА #876, п.5): две подписи
  // в ряд, должность над линией, расшифровка под линией.
  writeSignatureRows(ws, spec, width);

  // Закреплены и шапка, и строки отбора над ней: без них при прокрутке непонятно, чей это
  // список и по какому отбору он выгружен.
  ws.views = [{ state: 'frozen', ySplit: headerRow.number }];
  ws.autoFilter = {
    from: { row: headerRow.number, column: 1 },
    to: { row: lastRowNumber, column: width },
  };

  return Buffer.from(await wb.xlsx.writeBuffer());
}

/**
 * Блок подписей в Excel — как на листе: две подписи в ряд, должность над линией,
 * расшифровка под линией.
 *
 * Подпись занимает две колонки (две — на вторую подпись). Колонок может быть
 * одна — тогда подпись одна на строку.
 */
function writeSignatureRows(ws: ExcelJS.Worksheet, spec: ListExportSpec, width: number): void {
  const signatures = spec.signatures ?? [];
  if (signatures.length === 0) return;
  const perRow = width >= 4 ? 2 : 1;
  const span = width >= 4 ? 2 : width;
  for (let i = 0; i < signatures.length; i += perRow) {
    const pair = signatures.slice(i, i + perRow);
    const captionValues: string[] = [];
    const nameValues: string[] = [];
    for (let slot = 0; slot < perRow; slot += 1) {
      const signature = pair[slot];
      captionValues.push(signature?.caption ?? '');
      nameValues.push(signature?.name ?? '');
      for (let pad = 1; pad < span; pad += 1) {
        captionValues.push('');
        nameValues.push('');
      }
    }
    const captionRow = ws.addRow(captionValues);
    const nameRow = ws.addRow(nameValues);
    captionRow.eachCell((cell) => {
      cell.alignment = { vertical: 'bottom', wrapText: true };
    });
    nameRow.eachCell((cell) => {
      cell.alignment = { vertical: 'top', wrapText: true };
    });
    for (let slot = 0; slot < perRow; slot += 1) {
      const firstColumn = slot * span + 1;
      const lastColumn = Math.min(width, firstColumn + span - 1);
      if (lastColumn > firstColumn) {
        ws.mergeCells(captionRow.number, firstColumn, captionRow.number, lastColumn);
        ws.mergeCells(nameRow.number, firstColumn, nameRow.number, lastColumn);
      }
      // Линия под расшифровкой — подпись, а не текст.
      nameRow.getCell(firstColumn).border = { bottom: { style: 'thin' } };
    }
  }
}

const MIN_COLUMN_TWIPS = 300;

/**
 * Ширины колонок — твипы, сумма которых РОВНО равна полосе набора.
 *
 * Правило держит таблицу в полосе при любом плане:
 *  - ширины берутся ПРОПОРЦИОНАЛЬНО (как `table-layout: fixed` в браузере), а не
 *    поровну и не «в последнюю колонку»;
 *  - сумма равна полосе набора, поэтому Word не растягивает колонку сам и края
 *    таблицы не срезаются (владелец 05.12.2026);
 *  - минимальная ширина колонки НЕ может сделать таблицу шире полосы: раньше
 *    клампинг поднимал узкие колонки, сумма уезжала за полосу — и Word срезал
 *    правый край именно там, где список и печатают.
 */
function fitColumnsToBand(widths: readonly number[], bandTwips: number): number[] {
  const count = widths.length;
  if (count === 0) return [];
  // Минимум выбираем так, чтобы он влезал в полосу: `min * count ≤ band`.
  const min = Math.max(1, Math.min(MIN_COLUMN_TWIPS, Math.floor(bandTwips / count)));
  const spare = bandTwips - min * count;
  const weightSum = widths.reduce((sum, w) => sum + Math.max(0, w), 0);
  // Доли — целочисленные: сумма долей ≤ остатка, поэтому сумма ширин никогда
  // не переполняет полосу (в отличие от округления «вверх»).
  const shares = widths.map((w) =>
    weightSum > 0 ? Math.floor((Math.max(0, w) * spare) / weightSum) : Math.floor(spare / count),
  );
  const columns = shares.map((share) => min + share);
  // Остаток (меньше числа колонок) раздаём по одному твипу, начиная с самой
  // широкой колонки — сумма становится ровно равной полосе.
  let rest = bandTwips - columns.reduce((sum, w) => sum + w, 0);
  const order = shares.map((share, index) => index).sort((a, b) => (shares[b] ?? 0) - (shares[a] ?? 0));
  let cursor = 0;
  while (rest > 0 && cursor < order.length) {
    const index = order[cursor] ?? 0;
    columns[index] = (columns[index] ?? 0) + 1;
    rest -= 1;
    cursor += 1;
  }
  return columns;
}

/** Word не понимает ширину таблицы в процентах (`w:tblW type="pct"`) — только твипы (M80). */
export async function buildListDocument(spec: ListExportSpec): Promise<Buffer> {
  if (spec.columns.length === 0) throw new Error('в списке нет ни одной колонки');

  const widthsMm = spec.columnWidthsMm?.length === spec.columns.length ? spec.columnWidthsMm : null;
  const layoutMm = widthsMm ? widthsMm.reduce((sum, mm) => sum + mm, 0) : 186;
  // ГЕОМЕТРИЯ ЛИСТА — из плана печати (владелец 05.12.2026). Раньше документ собирался с
  // жёсткими 12 мм, а ширины колонок считал планировщик по полям оператора: если поля были
  // уже, сумма ширин оказывалась шире полосы набора и Word СРЕЗАЛ края таблицы. Теперь
  // файл повторяет лист — те же поля и та же ориентация.
  const orientation = spec.page?.orientation ?? (layoutMm > 200 ? 'landscape' : 'portrait');
  const marginMm = spec.page?.marginMm ?? DEFAULT_MARGIN_MM;
  // Лист A4. `docx` САМ меняет стороны при альбомной ориентации: ему отдают КНИЖНЫЕ
  // размеры, а он пишет `w=16838 h=11906 orient=landscape`. Полосу набора считаем по
  // той ширине, которая в документе окажется, — иначе таблица шире листа (владелец
  // 05.12.2026: «в Word края обрезает»).
  const pageTwips = orientation === 'landscape' ? PAGE_TWIPS.landscape : PAGE_TWIPS.portrait;
  const marginTwips = Math.round(marginMm * MM_TO_TWIPS);
  const contentTwips = pageTwips.width - marginTwips * 2;

  const rawTwips = widthsMm
    ? widthsMm.map((mm) => Math.max(1, Math.round(mm * MM_TO_TWIPS)))
    : spec.columns.map(() => Math.round(contentTwips / spec.columns.length));
  const columnTwips = fitColumnsToBand(rawTwips, contentTwips);

  const cell = (text: string, options: { bold?: boolean; shaded?: boolean } = {}) =>
    new TableCell({
      ...(options.shaded ? { shading: { fill: 'EFEFEF' } } : {}),
      children: [
        new Paragraph({
          children: [new TextRun({ text: xmlSafe(text), size: 18, ...(options.bold ? { bold: true } : {}) })],
        }),
      ],
    });

  const groupsByIndex = groupRowsByIndex(spec);
  /** Заголовок группы — одна ячейка на всю ширину таблицы, с отступом по вложенности. */
  const groupCell = (group: ListExportGroup) =>
    new TableCell({
      columnSpan: spec.columns.length,
      shading: { fill: 'EFEFEF' },
      children: [
        new Paragraph({
          ...(group.depth > 0 ? { indent: { left: 360 * group.depth } } : {}),
          children: [new TextRun({ text: xmlSafe(group.label), bold: true, size: 18 })],
        }),
      ],
    });
  const bodyRows = spec.rows.flatMap((row, index) => [
    ...(groupsByIndex.get(index) ?? []).map((group) => new TableRow({ children: [groupCell(group)] })),
    new TableRow({ children: spec.columns.map((_, i) => cell(row[i] ?? '')) }),
  ]);

  const table = new Table({
    width: { size: contentTwips, type: WidthType.DXA },
    columnWidths: columnTwips,
    layout: TableLayoutType.FIXED,
    borders: {
      top: { style: BorderStyle.SINGLE, size: 4, color: '000000' },
      bottom: { style: BorderStyle.SINGLE, size: 4, color: '000000' },
      left: { style: BorderStyle.SINGLE, size: 4, color: '000000' },
      right: { style: BorderStyle.SINGLE, size: 4, color: '000000' },
      insideHorizontal: { style: BorderStyle.SINGLE, size: 4, color: '000000' },
      insideVertical: { style: BorderStyle.SINGLE, size: 4, color: '000000' },
    },
    rows: [
      new TableRow({ tableHeader: true, children: spec.columns.map((col) => cell(col.label, { bold: true, shaded: true })) }),
      ...bodyRows,
    ],
  });

  const signatures = signatureBlock(spec, contentTwips);

  const children = [
    // Название — блок печатной формы: снятая галочка убирает его и из файла.
    ...(spec.title
      ? [new Paragraph({ children: [new TextRun({ text: xmlSafe(spec.title), bold: true, size: 28 })] })]
      : []),
    ...(spec.meta ? [new Paragraph({ children: [new TextRun({ text: xmlSafe(spec.meta), size: 18, color: '666666' })] })] : []),
    new Paragraph({ text: '' }),
    table,
    // Пустой абзац после таблицы обязателен: документ, кончающийся таблицей, Word 2007
    // тоже объявляет повреждённым (M80).
    new Paragraph({ text: '' }),
    // ЛЕГЕНДА (описание отбора) — ПОД таблицей (владелец 05.12.2026): сверху она занимала
    // место, ради которого список и выводится.
    ...spec.filters.map(
      (line) => new Paragraph({ children: [new TextRun({ text: xmlSafe(line), size: 18, color: '666666' })] }),
    ),
    ...(spec.total
      ? [new Paragraph({ children: [new TextRun({ text: `Итого: ${spec.total.rows}`, bold: true, size: 18 })] })]
      : []),
    ...(signatures ? [signatures] : []),
  ];

  const doc = new Document({
    creator: APP_NAME,
    sections: [
      {
        properties: {
          page: {
            // Книжные размеры + ориентация: `docx` сам развернёт лист альбомным.
            size: { width: PAGE_TWIPS.portrait.width, height: PAGE_TWIPS.portrait.height, orientation },
            margin: { top: marginTwips, bottom: marginTwips, left: marginTwips, right: marginTwips },
          },
        },
        children,
      },
    ],
  });
  return Packer.toBuffer(doc);
}

export function exportFileExtension(format: 'xlsx' | 'docx'): string {
  return format === 'xlsx' ? '.xlsx' : '.docx';
}

/**
 * Блок подписей в Word — как на печатном листе (промт КАРМАНА #876, п.5).
 *
 * Таблица без рамок: две подписи в ряд, должность над линией, расшифровка под
 * линией. Подпись без сотрудника печатается пустой строкой — под неё подписывают
 * от руки (так же, как на листе).
 */
function signatureBlock(spec: ListExportSpec, contentTwips: number): Table | null {
  const signatures = spec.signatures ?? [];
  if (signatures.length === 0) return null;
  const cell = (signature: ListExportSignature | undefined) =>
    new TableCell({
      children: [
        new Paragraph({ children: [new TextRun({ text: xmlSafe(signature?.caption ?? ''), size: 18 })] }),
        new Paragraph({
          spacing: { before: 240 },
          border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: '999999' } },
          children: [new TextRun({ text: xmlSafe(signature?.name ?? ''), size: 18 })],
        }),
      ],
    });
  const rows: TableRow[] = [];
  for (let i = 0; i < signatures.length; i += 2) {
    const pair = signatures.slice(i, i + 2);
    const children = pair.length === 2 ? [cell(pair[0]), cell(pair[1])] : [cell(pair[0]), cell(undefined)];
    rows.push(new TableRow({ children }));
  }
  return new Table({
    width: { size: contentTwips, type: WidthType.DXA },
    columnWidths: [Math.round(contentTwips / 2), Math.round(contentTwips / 2)],
    layout: TableLayoutType.FIXED,
    borders: {
      top: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
      bottom: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
      left: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
      right: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
      insideHorizontal: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
      insideVertical: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
    },
    rows,
  });
}
