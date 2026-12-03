import {
  PRODUCTION_PROGRAM_DEFAULT_FONT_SIZE_PT,
  PRODUCTION_PROGRAM_ITEM_LIST_TITLE,
  PRODUCTION_PROGRAM_STATE_LABELS,
  buildProductionProgramPrintModel,
  formatProductionProgramPeriod,
  parseProductionProgramState,
  productionProgramPagination,
  productionProgramStageText,
  PRODUCTION_PROGRAM_DEFAULT_MARGIN_MM,
  type ProductionProgramPrintInput,
  type ProductionProgramSignatureSlot,
  type ProductionProgramPrintModel,
  type ProductionProgramPrintGroup,
  type ProductionProgramPagination,
} from '@matricarmz/shared';

/**
 * Печатная форма производственной программы (ПП) — по образцу «ПП Цех № 1».
 *
 * Метрики образца: A4 landscape, поля 12,7 мм, Times New Roman, пять колонок
 * шириной 21,0 / 84,0 / 46,0 / 54,0 / 66,0 мм (в сумме — печатная ширина полосы
 * 271 мм при полях 12,7 мм).
 *
 * Оформление строк — инлайном (классы не читаются при выгрузке в Word).
 *
 * РАЗБИВКУ ПО СТРАНИЦАМ РЕШАЕТ ПРОГРАММА, а не браузер
 * (`productionProgramPagination.ts`): страницы режутся по кеглю, высоте строки и
 * полям, и в документ вставляются явные разрывы. Поэтому предпросмотр и бумага
 * совпадают по построению, а оператор видит заранее, сколько листов выйдет и
 * где встанут подписи.
 */

/**
 * Ширины колонок в мм — из образца, пересчитаны после убора колонки «Организация»
 * (промт КАРМАНА #876, п.6).
 *
 * Колонка «Организация» убрана: она дублировала шапку группы (организация и
 * договор написаны там же), и в ней же вылезал КОД договора вместо наименования
 * контрагента, когда заказчик в карточке двигателя не находился.
 *
 * Освободившиеся 58 мм ушли в «Марка и номер / наименование» — теперь там
 * печатается и деталь (номенклатура), у которой наименование длиннее марки, —
 * и в «Примечание» (единственная колонка с переносом).
 *
 * | Колонка | Что в неё влезает | Стало |
 * |---|---|---|
 * | № п/п | составной номер «12 / 3» | **21,0** |
 * | Марка и номер / наименование | шапка (≈72 мм) и наименование детали | **84,0** |
 * | Состояние | «Капитальный ремонт» | **46,0** |
 * | Этап | «Выходной контроль ОТК» | **54,0** |
 * | Примечание | свободный текст — единственная колонка с переносом | **66,0** |
 *
 * Сумма — те же **271 мм** (полоса A4 landscape при полях 12,7 мм): сумма не
 * «примерно», а точно ширина полосы, иначе таблица уезжает на второй лист.
 */
const COL_WIDTHS_MM = [21.0, 84.0, 46.0, 54.0, 66.0] as const;

const HEADERS = [
  '№ п/п',
  'Марка и номер / наименование',
  'Состояние',
  'Этап',
  'Примечание',
] as const;

/**
 * Пояснение к составному номеру в колонке «№ п/п» («12 / 3»).
 *
 * Без пояснения на бумаге пара чисел читается как дробь: на экране рядом стоят
 * две подписанные колонки, а на листе одна. Пояснение стоит в шапке формы —
 * там, где оператор всё равно смотрит при чтении плана.
 */
const NUMBERING_LEGEND = '№ п/п — сквозной / внутри договора';

function escapeHtml(s: unknown): string {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function stateCell(state: string | null): string {
  // Разбор значения — в домене (там же, где состояние определено): строка из базы
  // может оказаться чем угодно, печатать надо подпись значения, а не саму строку.
  const parsed = parseProductionProgramState(state);
  const label = parsed ? PRODUCTION_PROGRAM_STATE_LABELS[parsed] : '';
  return escapeHtml(label || '—');
}

/** База стиля ячейки строки плана. */
const CELL_STYLE = 'border:1px solid #111827;padding:3px 4px';

/**
 * Ячейка, которая держит **одну строку** (промт #72: «остальные колонки — в одну
 * строку»).
 *
 * Ширины колонок считаются руками (`table-layout: fixed` + `<colgroup>`), поэтому
 * длинное значение либо вылезет за границу ячейки, либо распишет строку на две
 * строки — и «шапка + строки» превратится в кашу. Многоточие честнее молчаливого
 * обрезания: видно, что значение не поместилось.
 */
function oneLineCellStyle(extra?: string): string {
  const base = extra ? `${CELL_STYLE};${extra}` : CELL_STYLE;
  return `${base};white-space:nowrap;overflow:hidden;text-overflow:ellipsis`;
}

/**
 * Правила разрывов страниц (промт #74): шапка группы не отрывается от своих
 * строк.
 *
 * Правила — **инлайном**, как всё оформление формы: при выгрузке в Word классы не
 * читаются, а разрывы страниц должны работать и там.
 *
 * Сам блок договора не рвётся — но рвёт его ТЕПЕРЬ ПРОГРАММА (разбивка по листам
 * считается в `productionProgramPagination`), а не браузер: иначе предпросмотр и
 * бумага разошлись бы по страницам.
 */
const BREAK_AFTER_AVOID = 'break-after:avoid;page-break-after:avoid';
/** Разрыв листа: каждый лист — отдельная страница документа. */
const PAGE_BREAK_AFTER = 'break-after:page;page-break-after:always';

/**
 * Сетка подписей: должность и ФИО из документа или из карточки сотрудника.
 *
 * Подписи идут ВЕРТИКАЛЬНО в два столбца (владелец 10.11.2026: «подписи размещай не
 * в горизонтальном виде, а и в вертикальном, то есть подписи должны идти друг под
 * дружкой… может быть, в два столбца»): все подписи в одну строку занимали
 * половину листа, а в два столбца занимают четверть.
 */
function signaturesHtml(model: ProductionProgramPrintModel, fontSize: number): string {
  const cells = model.signatures.map(
    (s) =>
      `<td style="border:0;padding:0 12px 10px 0;vertical-align:top;width:50%">` +
      `<div style="font-size:${fontSize}pt">${escapeHtml(s.caption)}</div>` +
      `<div style="font-size:${fontSize}pt;border-bottom:1px solid #111827;margin-top:22px">${escapeHtml(s.name)}</div>` +
      `</td>`,
  );
  const rows: string[] = [];
  for (let i = 0; i < cells.length; i += 2) {
    const pair = cells.slice(i, i + 2);
    // Нечётная подпись занимает левую половину — вторая ячейка пустая.
    rows.push(`<tr>${pair.join('')}${pair.length === 1 ? '<td style="border:0"></td>' : ''}</tr>`);
  }
  if (rows.length === 0) return '';
  // Подписи — тоже блок, который нельзя рвать между страницами (промт #74):
  // половина подписей на одном листе и половина на другом — не подпись.
  return `<table style="width:100%;border-collapse:collapse;margin-top:14px;break-inside:avoid;page-break-inside:avoid">${rows.join('')}</table>`;
}

/** Настройки печати формы ПП: кегли и состав подписей. */
export type ProductionProgramPrintOptions = {
  /** Кегль шапки формы (pt). По умолчанию — базовый кегль программы (10). */
  headerFontSize?: number | undefined;
  /** Кегль таблицы строк (pt). По умолчанию — базовый кегль программы (10). */
  tableFontSize?: number | undefined;
  /** Кегль подписей (pt). По умолчанию — базовый кегль программы (10). */
  signatureFontSize?: number | undefined;
  /** Поля листа (мм). По умолчанию 12,7. */
  marginMm?: number | undefined;
  /**
   * Подписи, которые печатаем (слоты целиком). undefined/null — берём из модели.
   * Пустой список — ни одной подписи.
   *
   * Именно слоты, а не должности: должность оператор теперь меняет, и две подписи
   * могут оказаться с одинаковой должностью — фильтр по названию печатал бы не то.
   */
  signatureSlots?: readonly ProductionProgramSignatureSlot[] | null | undefined;
};

/**
 * Кегль программы по умолчанию (pt).
 *
 * Одно значение на печатный HTML, окно предпросмотра и подсчёт листов (в домене):
 * иначе «на экране одно, на бумаге другое» — расхождение, которым уже
 * жаловались (закрытая заявка от 02.12.2026).
 */
const DEFAULT_FONT_SIZE = PRODUCTION_PROGRAM_DEFAULT_FONT_SIZE_PT;
const MIN_FONT_SIZE = 8;
const MAX_FONT_SIZE = 24;

function clampFontSize(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(value)));
}

/**
 * Подпись шапки: сколько позиций готовой продукции в плане.
 *
 * Считаются ВСЕ позиции (двигатели и детали): список называется «готовая
 * продукция» (промт КАРМАНА #876, п.15), и называть его «двигателями» больше
 * нельзя — в плане бывают и детали.
 */
function itemsSummaryLabel(model: ProductionProgramPrintModel): string {
  const total = model.itemCount;
  if (model.nomenclatureCount === 0) return `${total} двиг.`;
  if (model.engineCount === 0) return `${total} дет.`;
  return `${total} (двиг.: ${model.engineCount}, детали: ${model.nomenclatureCount})`;
}

/**
 * Печатный HTML производственной программы.
 *
 * Лист — отдельная страница документа: между листами явный разрыв, поэтому
 * предпросмотр (стопка листов) и бумага совпадают по построению.
 */
export function productionProgramPrintHtml(
  input: ProductionProgramPrintInput,
  options?: ProductionProgramPrintOptions,
): string {
  const model = buildProductionProgramPrintModel(
    options?.signatureSlots ? { ...input, signatureSlots: options.signatureSlots } : input,
  );
  const headerSize = clampFontSize(options?.headerFontSize, DEFAULT_FONT_SIZE);
  const tableSize = clampFontSize(options?.tableFontSize, DEFAULT_FONT_SIZE);
  const signatureSize = clampFontSize(options?.signatureFontSize, DEFAULT_FONT_SIZE);
  const marginMm =
    typeof options?.marginMm === 'number' && Number.isFinite(options.marginMm)
      ? options.marginMm
      : PRODUCTION_PROGRAM_DEFAULT_MARGIN_MM;
  const colgroup = `<colgroup>${COL_WIDTHS_MM.map((w) => `<col style="width:${w}mm"/>`).join('')}</colgroup>`;
  const header = HEADERS.map(
    (h, i) =>
      // Заголовок — одна строка (промт #72): ширины колонок рассчитаны под него,
      // а перенос сделал бы шапку выше и сбил «шапка + строки».
      `<th style="border:1px solid #111827;padding:4px 5px;font-size:${tableSize}pt;text-align:center;white-space:nowrap;${i === 4 ? 'text-align:left' : ''}">${escapeHtml(h)}</th>`,
  ).join('');

  const pagination = productionProgramPagination(model, {
    tableFontSize: tableSize,
    headerFontSize: headerSize,
    signatureFontSize: signatureSize,
    marginMm,
  });

  /** Строки группы, попадающие на страницу. */
  const groupRowsOnPage = (group: ProductionProgramPrintGroup, from: number, count: number) =>
    group.rows.slice(from, from + count);

  /**
   * Сколько строк каждой группы уже напечатано.
   *
   * Счётчик ЖИВЁТ МЕЖДУ ЛИСТАМИ: блок договора может разойтись по листам, и его
   * вторая часть начинается не с первой строки. Счётчик на каждый лист заново —
   * это «строки потерялись и задвоились» (ловится сторожем на печать).
   */
  const printedRowsByGroup = new Map<number, number>();

  /** Один лист документа. */
  const pageHtml = (pageIndex: number): string => {
    const page = pagination.pages[pageIndex]!;
    const body: string[] = [];
    for (const block of page.groups) {
      const group = model.groups[block.groupIndex]!;
      const from = printedRowsByGroup.get(block.groupIndex) ?? 0;
      const rows = groupRowsOnPage(group, from, block.rowCount);
      printedRowsByGroup.set(block.groupIndex, from + block.rowCount);
      const groupRows: string[] = [
        `<tr style="background:#f3f4f6;font-weight:700;${BREAK_AFTER_AVOID}">` +
          `<td colspan="${HEADERS.length}" style="border:1px solid #111827;padding:4px 6px">` +
          `${escapeHtml(group.label)}${block.continued ? ' (продолжение)' : ''}` +
          `</td>` +
          `</tr>`,
      ];
      for (const row of rows) {
        const ready = row.highlight === 'ready';
        const bg = ready ? 'background:#dcfce7' : '';
        const stageText = productionProgramStageText(row);
        groupRows.push(
          `<tr style="${[bg, 'break-inside:avoid'].filter(Boolean).join(';')}">` +
            `<td style="${oneLineCellStyle('text-align:center')}">${row.orderNo} / ${row.inContractNo}</td>` +
            `<td style="${oneLineCellStyle()}">${escapeHtml(row.itemTitle)}</td>` +
            `<td style="${oneLineCellStyle()}">${stateCell(row.state)}</td>` +
            `<td style="${oneLineCellStyle()}">${escapeHtml(stageText)}</td>` +
            `<td style="${CELL_STYLE}">${escapeHtml(row.note)}</td>` +
            `</tr>`,
        );
      }
      body.push(`<tbody>${groupRows.join('')}</tbody>`);
    }
    if (body.length === 0) {
      body.push(
        `<tbody><tr><td colspan="${HEADERS.length}" style="border:1px solid #111827;padding:6px;text-align:center">Строк в плане нет</td></tr></tbody>`,
      );
    }
    const isLast = pageIndex === pagination.pages.length - 1;
    const pageStyle = isLast ? '' : `${PAGE_BREAK_AFTER};`;
    // Название и период — на КАЖДОМ листе: лист без названия не сказать, чей он.
    // Гриф «УТВЕРЖДАЮ» и цех — только на первом: они относятся ко всей программе.
    const titleBlock =
      `<div class="pp-title">${escapeHtml(model.title)}</div>` +
      `<div class="pp-period">${escapeHtml(model.periodLabel)} · ${PRODUCTION_PROGRAM_ITEM_LIST_TITLE}: ${escapeHtml(itemsSummaryLabel(model))} · ${escapeHtml(NUMBERING_LEGEND)}</div>`;
    return (
      `<section class="pp-page" style="${pageStyle}">` +
      (pageIndex === 0
        ? `<div class="pp-head">
  <div style="font-size:${headerSize}pt">${escapeHtml(model.shop)}</div>
  <div class="pp-approver">
    <div>${escapeHtml(model.approver.title)}</div>
    <div style="margin-top:20px">${escapeHtml(model.approver.position)}</div>
    <div style="border-bottom:1px solid #111827;margin-top:14px">${escapeHtml(model.approver.fullName)}</div>
  </div>
</div>
${titleBlock}`
        : titleBlock) +
      `<table class="pp-table">
${colgroup}
<thead><tr>${header}</tr></thead>
${body.join('')}
</table>` +
      (page.signatures ? signaturesHtml(model, signatureSize) : '') +
      `</section>`
    );
  };

  return `<!doctype html>
<html><head><meta charset="utf-8"/>
<title>${escapeHtml(model.title)}</title>
<style>
@page { size: A4 landscape; margin: ${marginMm}mm; }
body { margin: 0; font-family: "Times New Roman", Times, serif; font-size: ${tableSize}pt; color: #111827; }
.pp-page { }
.pp-head { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 8px; }
.pp-approver { text-align: right; font-size: ${headerSize}pt; }
.pp-title { text-align: center; font-size: ${headerSize + 2}pt; font-weight: 700; margin: 6px 0 2px 0; }
.pp-period { text-align: center; font-size: ${headerSize}pt; margin-bottom: 8px; }
table.pp-table { width: 100%; border-collapse: collapse; table-layout: fixed; }
table.pp-table th { background: #f3f4f6; }
/* Промт #74: шапка колонок повторяется на каждом листе, строка не рвётся пополам. */
table.pp-table thead { display: table-header-group; }
table.pp-table tr { break-inside: avoid; }
/* На экране лист выглядит листом: белый прямоугольник с тенью. На печати полосы
   задаёт @page (поля), поэтому эти отступы только для экрана. */
@media screen {
  body { background: #f1f5f9; }
  .pp-page { box-sizing: border-box; width: 297mm; min-height: 210mm; margin: 0 auto 12px; padding: 12.7mm; background: #fff; box-shadow: 0 2px 12px rgba(15, 23, 42, 0.18); }
}
</style>
</head><body>
${pagination.pages.map((_page, index) => pageHtml(index)).join('\n')}
</body></html>`;
}

/**
 * Сколько листов выйдет и что на каком — по ТОЙ ЖЕ модели и тем же кеглям, что и
 * печатный HTML.
 *
 * Нужно окну предпросмотра (показать «лист 2 из 3») и списку программы (подсказка
 * «сколько страниц выйдет», промт КАРМАНА #876, п.10). Разбивку считает тот же
 * домен, что строит документ, — иначе предпросмотр и бумага разошлись бы.
 */
export function productionProgramPrintPagination(
  input: ProductionProgramPrintInput,
  options?: ProductionProgramPrintOptions,
): ProductionProgramPagination {
  const model = buildProductionProgramPrintModel(
    options?.signatureSlots ? { ...input, signatureSlots: options.signatureSlots } : input,
  );
  return productionProgramPagination(model, {
    tableFontSize: clampFontSize(options?.tableFontSize, DEFAULT_FONT_SIZE),
    headerFontSize: clampFontSize(options?.headerFontSize, DEFAULT_FONT_SIZE),
    signatureFontSize: clampFontSize(options?.signatureFontSize, DEFAULT_FONT_SIZE),
    marginMm:
      typeof options?.marginMm === 'number' && Number.isFinite(options.marginMm)
        ? options.marginMm
        : PRODUCTION_PROGRAM_DEFAULT_MARGIN_MM,
  });
}

/** Подпись плана отдельной строкой — для заголовка окна печати. */
export function productionProgramPrintTitle(input: ProductionProgramPrintInput): string {
  const period = formatProductionProgramPeriod(input.period);
  return `${input.title} — ${period}`;
}

/**
 * Печать формы ПП: окно с готовым документом и `print()` из открывающего окна
 * (inline-скрипты в document.write-окне Electron не исполняются — тот же приём,
 * что в `printSectionsDirect`).
 *
 * Это ПРЯМАЯ печать без превью. Оператору нужен промежуточный этап (владелец
 * 10.11.2026: «нужен промежуточный этап, чтобы можно было редактировать форму
 * печати галочками»), поэтому кнопка «Печать» открывает окно превью
 * (`ProductionProgramPrintPreview`), а сюда попадают уже утверждённые настройки.
 */
export function openProductionProgramPrint(
  input: ProductionProgramPrintInput,
  options?: ProductionProgramPrintOptions,
): boolean {
  const html = productionProgramPrintHtml(input, options);
  const w = window.open('', '_blank');
  if (!w) return false;
  w.document.open();
  w.document.write(html);
  w.document.close();
  setTimeout(() => {
    w.addEventListener('afterprint', () => w.close());
    w.focus();
    w.print();
  }, 100);
  return true;
}
