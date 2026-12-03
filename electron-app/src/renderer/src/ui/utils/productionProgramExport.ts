import {
  PRODUCTION_PROGRAM_ITEM_LIST_TITLE,
  PRODUCTION_PROGRAM_STATE_LABELS,
  buildProductionProgramPrintModel,
  formatProductionProgramPeriod,
  productionProgramStageText,
  type ListExportSignature,
  type ProductionProgramPrintInput,
} from '@matricarmz/shared';

import type { ListPrintColumn } from '../components/ListPrintDialog.js';
import { buildListExportSpec } from './listExportSpec.js';
import { planListPrintLayout } from './listPrintLayout.js';
import { formatMomentLabel } from './printPreview.js';
import type { ListPrintItem } from './listPrintTable.js';

/**
 * Выгрузка плана ПП в Word/Excel, письмо и буфер обмена — из ТОЙ ЖЕ модели печати,
 * что и печатный лист (`buildProductionProgramPrintModel`).
 *
 * Своего сборщика файла в модуле нет намеренно: файл собирает общий экспортёр
 * (`window.matrica.exports.list`), а модель строк — общий слой печати списков
 * (`buildListExportSpec`). Второй сборщик в ПП разъехался бы с листом, и чинить
 * пришлось бы дважды.
 *
 * ЧТО ФАЙЛ ПОВТОРЯЕТ (промт КАРМАНА #876, п.5): группировку по договорам, шапку
 * группы, составной номер «12 / 3» и блок подписей. Раньше файл был плоским рядом
 * с колонкой «Организация» — и ни блоков, ни подписей в нём не было.
 */

/** Сколько строк меряем, чтобы предположить ширины колонок в Word: дальше картина не меняется. */
const LAYOUT_SAMPLE_ROWS = 200;

/**
 * Сколько строк уходит в буфер обмена. План может быть на сотни двигателей, а буфер
 * обмена режет такой текст в одних редакторах и не режет в других — лучше сказать
 * оператору, что список обрезан, чем отдать молча половину.
 */
export const CLIPBOARD_ROW_LIMIT = 5000;

/** Строка плана, разложенная для выгрузки: то, что видит оператор, без служебных полей. */
export type ProductionProgramExportRow = {
  /** Сквозной «№ п/п» по программе (шапки групп номер не занимают). */
  orderNo: number;
  /** «№ п/п» внутри своего договора — так же, как на экране. */
  inContractNo: number;
  /**
   * Составной номер строки — «сквозной / внутри договора» («12 / 3»).
   *
   * На листе это одна колонка, и в файле должна быть одна: две отдельные колонки
   * («№» и «№ в группе») читались как дробь и не совпадали с листом.
   */
  number: string;
  /** Наименование готовой продукции: «Д-245 001» у двигателя, наименование детали — у номенклатуры. */
  item: string;
  /** Этап: подпись с датой («Сборка двигателя · 12.11.2026») или «Отгружен». */
  stage: string;
  /** Состояние строки плана — подпись, а не значение из базы. */
  state: string;
  note: string;
};

/**
 * Строка плана для выгрузки — из модели печати.
 *
 * Порядок групп и строк внутри них сохраняется: сквозной «№ п/п» и номер внутри
 * договора на экране считаются ровно так же (`productionProgramNumbering`), поэтому
 * файл и лист не разойдутся ни в одной цифре.
 *
 * Номер внутри договора берётся **из модели печати** (`row.inContractNo`), а не
 * считается здесь заново: своя считалка в выгрузке — это ровно та причина, по
 * которой файл и лист расходились между собой.
 */
export function buildProductionProgramExportRows(input: ProductionProgramPrintInput): ProductionProgramExportRow[] {
  const model = buildProductionProgramPrintModel(input);
  const out: ProductionProgramExportRow[] = [];
  for (const group of model.groups) {
    for (const row of group.rows) {
      out.push({
        orderNo: row.orderNo,
        inContractNo: row.inContractNo,
        number: `${row.orderNo} / ${row.inContractNo}`,
        item: row.itemTitle,
        stage: productionProgramStageText(row),
        state: row.state ? PRODUCTION_PROGRAM_STATE_LABELS[row.state] : '',
        note: row.note,
      });
    }
  }
  return out;
}

/**
 * Ряд для выгрузки: заголовки групп и строки вперемешку, как на листе.
 *
 * Группировка — не украшение: без неё в файле теряется связь «эти строки — под
 * этим договором», а шапка группы (организация и номер) на листе есть.
 */
export function buildProductionProgramExportItems(
  input: ProductionProgramPrintInput,
): ListPrintItem<ProductionProgramExportRow>[] {
  const model = buildProductionProgramPrintModel(input);
  const items: ListPrintItem<ProductionProgramExportRow>[] = [];
  for (const group of model.groups) {
    items.push({ kind: 'group', label: group.label, depth: 0, count: group.rows.length });
    for (const row of group.rows) {
      items.push({
        kind: 'row',
        row: {
          orderNo: row.orderNo,
          inContractNo: row.inContractNo,
          number: `${row.orderNo} / ${row.inContractNo}`,
          item: row.itemTitle,
          stage: productionProgramStageText(row),
          state: row.state ? PRODUCTION_PROGRAM_STATE_LABELS[row.state] : '',
          note: row.note,
        },
        number: row.orderNo,
        groupNumber: row.inContractNo,
      });
    }
  }
  return items;
}

/**
 * Колонки выгрузки — те же, что на листе печати.
 *
 * Сквозного «№ п/п» среди них нет: он идёт ПЕРВОЙ колонкой и составной («12 / 3»),
 * ровно как на листе. Колонки-номера общего сборщика отключены — иначе в файле
 * появились бы ещё две колонки с номерами, которых на листе нет.
 */
export function productionProgramExportFields(): ListPrintColumn<ProductionProgramExportRow>[] {
  return [
    { id: 'number', label: '№ п/п', printValue: (row) => row.number },
    { id: 'item', label: PRODUCTION_PROGRAM_ITEM_LIST_TITLE, printValue: (row) => row.item },
    { id: 'state', label: 'Состояние', printValue: (row) => row.state },
    { id: 'stage', label: 'Этап', printValue: (row) => row.stage },
    { id: 'note', label: 'Примечание', printValue: (row) => row.note },
  ];
}

/** Блок подписей файла — как на листе: должность и расшифровка. */
export function productionProgramExportSignatures(input: ProductionProgramPrintInput): ListExportSignature[] {
  const model = buildProductionProgramPrintModel(input);
  return model.signatures.map((signature) => ({ caption: signature.caption, name: signature.name }));
}

/** Название файла: план и период — иначе в папке «Планы» лежит десяток «План.docx». */
export function productionProgramFileBaseName(input: ProductionProgramPrintInput): string {
  return `${input.title} ${formatProductionProgramPeriod(input.period)}`;
}

/**
 * Спека для общего экспортёра (`window.matrica.exports.list`).
 *
 * Ширины колонок считает планировщик печати — тот же, что у списков: документ в Word
 * повторяет раскладку листа, а не раскладывается заново по-своему.
 */
export function buildProductionProgramExportSpec(input: ProductionProgramPrintInput): {
  spec: ReturnType<typeof buildListExportSpec>;
  rows: ProductionProgramExportRow[];
  fields: ListPrintColumn<ProductionProgramExportRow>[];
} {
  const rows = buildProductionProgramExportRows(input);
  const items = buildProductionProgramExportItems(input);
  const fields = productionProgramExportFields();
  const sample = rows.slice(0, LAYOUT_SAMPLE_ROWS);
  const plan = planListPrintLayout({
    columns: fields.map((field) => ({
      label: field.label,
      valueChars: sample.reduce((max, row) => Math.max(max, field.printValue(row).length), 0),
    })),
  });

  const spec = buildListExportSpec({
    title: productionProgramFileBaseName(input),
    fields,
    rows,
    // Группировка и шапки групп — как на листе (промт КАРМАНА #876, п.5).
    items,
    // Колонки-номера общего сборщика выключены: свой составной номер «12 / 3»
    // идёт первой колонкой, а вторая пара номеров на листе отсутствует.
    numberColumns: { number: false, groupNumber: false },
    filters: [
      `Цех: ${String(input.shop ?? '').trim() || '—'}`,
      `Период: ${formatProductionProgramPeriod(input.period)}`,
      `${PRODUCTION_PROGRAM_ITEM_LIST_TITLE} в плане: ${rows.length}`,
    ],
    columnWidthsMm: plan.widthsMm,
    fileBaseName: productionProgramFileBaseName(input),
    meta: `Выгружено: ${formatMomentLabel(new Date())}`,
  });

  return {
    spec: {
      ...spec,
      // Блок подписей — как на листе (промт КАРМАНА #876, п.5).
      signatures: productionProgramExportSignatures(input),
    },
    rows,
    fields,
  };
}

/**
 * Текст плана для буфер обмена: шапка и строки через табуляцию.
 *
 * Такой текст вставляется в Excel и в Word таблицей одним движением — в отличие от
 * «Колонка: значение | Колонка: значение», который разбирать пришлось бы руками.
 *
 * Заголовки групп идут между строками — как на листе и в файле.
 */
export function buildProductionProgramClipboardText(
  input: ProductionProgramPrintInput,
  limit = CLIPBOARD_ROW_LIMIT,
): string {
  const items = buildProductionProgramExportItems(input);
  const fields = productionProgramExportFields();
  const clean = (value: string): string => String(value ?? '').replace(/[\t\r\n]+/g, ' ').trim();
  const lines: string[] = [fields.map((field) => field.label).join('\t')];
  let count = 0;
  for (const item of items) {
    if (item.kind === 'group') {
      if (count >= limit) break;
      lines.push(`— ${item.label} —`);
      continue;
    }
    if (count >= limit) break;
    lines.push(fields.map((field) => clean(field.printValue(item.row))).join('\t'));
    count += 1;
  }
  const total = items.filter((item) => item.kind === 'row').length;
  if (total > limit) {
    lines.push(`… и ещё ${total - limit} строк — полный список в файле выгрузки`);
  }
  return lines.join('\n');
}
