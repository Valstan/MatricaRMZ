import { useEffect } from 'react';

import {
  fitColumnWidthsToWidth,
  isNumericText,
  screenColumnBounds,
  type ListColumnWidthCandidate,
  type ListColumnWidthKind,
} from '@matricarmz/shared';

import { perfTrace } from '../utils/perfTrace.js';
import { planTabletFit, type FitColumn, type FitColumnKind } from '../utils/tabletListFit.js';
import {
  RECALC_DELAY_MS,
  SCROLL_QUIET_MS,
  shouldDeferScan,
  shouldRecalcListTables,
  shouldWriteValue,
} from './domScanGating.js';

const LIST_COLUMNS_MODE_STORAGE_KEY = 'matrica:listColumnsMode';
const LIST_COLUMNS_MODE_CHANGED_EVENT = 'matrica:list-columns-mode-changed';

/** Сколько строк берём для замера содержимого колонки. */
const MEASURE_ROW_SAMPLE = 60;
/** Сколько строк читаем из таблицы всего (быстрее, чем весь список). */
const MEASURE_ROW_LIMIT = 240;
/** Сколько колонок правило описывает (стили глобальной таблицы — на двадцать). */
const COLUMN_SLOTS = 20;
/** Минимум для колонки с кнопками/полями: значение должно остаться кликабельным. */
const INTERACTIVE_MIN_CH = 22;

function clamp(n: number, min: number, max: number) {
  if (!Number.isFinite(n)) return min;
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

function quantile(sorted: number[], q: number) {
  if (sorted.length === 0) return 0;
  const idx = Math.floor(clamp(q, 0, 1) * (sorted.length - 1));
  return sorted[idx] ?? 0;
}

function normalizeText(value: string) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function readNumberCssVar(root: HTMLElement, name: string, fallback: number): number {
  const raw = getComputedStyle(root).getPropertyValue(name).trim();
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function isSingleListMode() {
  try {
    return window?.localStorage?.getItem(LIST_COLUMNS_MODE_STORAGE_KEY) !== 'multi';
  } catch {
    return true;
  }
}

/**
 * Планшетный режим (data-ui-mode='tablet' на :root, ставит App.tsx). Тот же
 * признак, по которому global.css перестраивает списки, — чтобы вёрстка и
 * раскладка колонок решали одно и то же.
 */
function isTabletLayout(): boolean {
  // 'compact' — тот же планшетный контур (данные перестраиваются под экран), только
  // мельче (владелец 24.11.2026). Признак прежний — data-ui-mode на :root.
  return (
    document?.documentElement?.dataset?.uiMode === 'tablet' ||
    document?.documentElement?.dataset?.uiMode === 'compact'
  );
}

let chMeasureCtx: CanvasRenderingContext2D | null = null;

/**
 * Ширина цифры «0» шрифтом ЯЧЕЙКИ — единица, в которой живут границы колонок
 * (минимум/максимум заданы в «знаках» содержимого).
 *
 * Меряем canvas'ом по шрифту ячейки, а не по шрифту таблицы и не по шрифту
 * заголовка: заголовок нарисован жирным, и его «ch» шире на 6-7% — если считать
 * план в его единицах, а кап применять в единицах ячейки, сумма ширин разъезжается
 * с шириной окна и список уезжает вбок (жалоба владельца 09.12.2026).
 *
 * Поэтому кап в CSS кладём в ПИКСЕЛЯХ (`--ui-list-col-N-max-px`): единица плана
 * и единица, в которой CSS ограничивает ячейку, тогда совпадают всегда.
 */
function measureChPx(table: HTMLTableElement): number {
  const cell = table.querySelector('tbody td') ?? table;
  const cs = getComputedStyle(cell);
  const fontSize = Number.parseFloat(cs.fontSize) || 14;
  try {
    chMeasureCtx = chMeasureCtx ?? document.createElement('canvas').getContext('2d');
    if (chMeasureCtx) {
      chMeasureCtx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const w = chMeasureCtx.measureText('0').width;
      if (w > 0) return w;
    }
  } catch {
    // ignore — падаем на грубую оценку
  }
  return Math.max(4, fontSize * 0.5);
}

/** Шрифт ячейки — по нему меряем текст содержимого. */
function tableFont(table: HTMLTableElement): string {
  const cell = table.querySelector('tbody td') ?? table;
  const cs = getComputedStyle(cell);
  return `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
}

/** Шрифт заголовка — он жирнее, и подпись в нём шире, чем в ячейке. */
function headerFontOf(table: HTMLTableElement): string {
  const th = table.querySelector('thead th') ?? table;
  const cs = getComputedStyle(th);
  return `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
}

/** Реальная ширина строки текста, px (canvas по шрифту таблицы). */
function measureTextPx(text: string, font: string): number {
  if (!text) return 0;
  try {
    chMeasureCtx = chMeasureCtx ?? document.createElement('canvas').getContext('2d');
    if (!chMeasureCtx) return 0;
    chMeasureCtx.font = font;
    return chMeasureCtx.measureText(text).width;
  } catch {
    return 0;
  }
}

/** Горизонтальные отступы ячейки, px — к ширине текста их надо прибавить. */
function cellPaddingPx(table: HTMLTableElement): number {
  const cell = table.querySelector('tbody td');
  if (!cell) return 16;
  const cs = getComputedStyle(cell);
  const left = Number.parseFloat(cs.paddingLeft) || 0;
  const right = Number.parseFloat(cs.paddingRight) || 0;
  return left + right + 2;
}

/** Горизонтальные отступы заголовка, px. */
function headerPaddingPx(table: HTMLTableElement): number {
  const th = table.querySelector('thead th');
  if (!th) return 16;
  const cs = getComputedStyle(th);
  const left = Number.parseFloat(cs.paddingLeft) || 0;
  const right = Number.parseFloat(cs.paddingRight) || 0;
  return left + right + 2;
}

/**
 * Прокручиваемый бокс списка — тот, в котором живёт горизонтальная прокрутка.
 * Его ширина — бюджет колонок: сумма ширин не должна превысить её, иначе список
 * уедет вбок (жалоба владельца 09.12.2026).
 */
function scrollContainerOf(table: HTMLTableElement): HTMLElement | null {
  let el = table.parentElement;
  while (el && el !== document.body && el !== document.documentElement) {
    const cs = getComputedStyle(el);
    if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && el.clientWidth > 0) return el;
    el = el.parentElement;
  }
  return null;
}

/**
 * Минимальная ширина филлер-колонки (пустая хвостовая ячейка, забирает остаток
 * места). В план она не входит, но место под неё в бюджете оставить надо: иначе
 * сумма капов колонок съедает всю ширину окна, а филлер добавляет свои пиксели —
 * и список снова уезжает вбок.
 */
function fillerReservePx(table: HTMLTableElement): number {
  const filler = table.querySelector('thead th.list-col-filler');
  if (!filler) return 0;
  const cs = getComputedStyle(filler);
  return (
    (Number.parseFloat(cs.paddingLeft) || 0) +
    (Number.parseFloat(cs.paddingRight) || 0) +
    (Number.parseFloat(cs.borderLeftWidth) || 0) +
    (Number.parseFloat(cs.borderRightWidth) || 0)
  );
}

/** Ширина, доступная списку, в пикселях. */
function availableWidthPx(table: HTMLTableElement): number {
  const container = scrollContainerOf(table);
  if (!container) return 0;
  const cs = getComputedStyle(container);
  const padding = (Number.parseFloat(cs.paddingLeft) || 0) + (Number.parseFloat(cs.paddingRight) || 0);
  let available = container.clientWidth - padding;
  // Обёртка между прокручиваемым боксом и таблицей: её рамки и отступы тоже съедают
  // ширину. На планшете обёртка сама является прокручиваемым боксом — тогда её
  // собственные рамки уже учтены в clientWidth, вычитать их второй раз нельзя.
  const wrap = table.parentElement;
  if (wrap && wrap !== container) {
    const wcs = getComputedStyle(wrap);
    const chrome =
      (Number.parseFloat(wcs.borderLeftWidth) || 0) +
      (Number.parseFloat(wcs.borderRightWidth) || 0) +
      (Number.parseFloat(wcs.paddingLeft) || 0) +
      (Number.parseFloat(wcs.paddingRight) || 0);
    available -= chrome;
  }
  available -= fillerReservePx(table);
  return Math.max(0, available);
}

/**
 * Записать переменную ширины на таблицу. Значение, равное текущему, не пишем:
 * каждая лишняя запись в `style` гасит раскладку таблицы целиком.
 */
function writeTableVar(table: HTMLTableElement, name: string, next: string) {
  if (!shouldWriteValue(table.style.getPropertyValue(name), next)) return;
  if (next) table.style.setProperty(name, next);
  else table.style.removeProperty(name);
}

function columnKindOf(headerCell: Element | undefined): ListColumnWidthKind {
  const kind = headerCell?.getAttribute('data-col-kind');
  if (kind === 'flag' || kind === 'num' || kind === 'date' || kind === 'name' || kind === 'text' || kind === 'thumbs' || kind === 'rownum') {
    return kind;
  }
  return 'other';
}

/** Замер одной колонки: типичная ширина содержимого в ch + признак «цифровая». */
type MeasuredColumn = {
  index: number;
  kind: ListColumnWidthKind;
  contentCh: number;
  numeric: boolean;
  headerText: string;
  /** Тексты ячеек выборки — для подсказок при обрезке. */
  texts: string[];
  /** В колонке есть кнопка или поле — ей нужен больший минимум, чтобы не схлопнуться. */
  interactive: boolean;
};

/**
 * План ширин для одной таблицы под заданный бюджет (в ch).
 *
 * Две политики: экранная (колонки ужимаются, важные получают больше места) и
 * планшетная (та же самая ужимка плюс сворачивание лишних колонок). Сжатие,
 * минимумы и приоритет — общие, из доменного модуля.
 */
function planForTable(
  table: HTMLTableElement,
  availableCh: number,
  textMaxCh: number,
  tabletLayout: boolean,
  measured: MeasuredColumn[],
): Map<number, number> {
  const plannedMaxCh = new Map<number, number>();
  const fitColumns: FitColumn[] = measured.map((col) => ({
    index: col.index,
    kind: col.kind as FitColumnKind,
    contentCh: col.contentCh,
  }));

  if (tabletLayout) {
    // Планшетная укладка: колонки, которым не хватило места, ещё и СВОРАЧИВАЮТСЯ.
    const plan = planTabletFit(fitColumns, availableCh);
    for (let col = 1; col <= COLUMN_SLOTS; col += 1) {
      plannedMaxCh.set(col, plan.widthsCh[col] ?? 0);
    }
    // Свёрнутые колонки прячет CSS по номеру (data-list-fit-hide): правило живёт
    // в стилях, а не в разметке, — поэтому работает и с виртуализированными
    // строками, которые перерисовываются на ходу.
    if (plan.collapsed.length > 0) table.setAttribute('data-list-fit-hide', plan.collapsed.join(' '));
    else table.removeAttribute('data-list-fit-hide');
  } else {
    // Экранный план (владелец 09.12.2026): ширина колонки — по содержимому, а
    // сумма ширин не превышает ширину окна, поэтому горизонтальной прокрутки нет.
    // Раньше на десктопе план НЕ считался вовсе (только на планшете) — отсюда был
    // выезд списка за край окна.
    const candidates: ListColumnWidthCandidate[] = measured.map((col) => {
      const bounds = screenColumnBounds(col.kind, col.numeric);
      return {
        index: col.index,
        natural: col.contentCh,
        // Кнопка или поле в ячейке: минимум выше — иначе колонка схлопнется и
        // оператор не нажмёт (владелец 09.12.2026: значение не должно исчезать).
        min: col.interactive ? Math.max(bounds.min, INTERACTIVE_MIN_CH) : bounds.min,
        max: bounds.max,
        eagerness: bounds.eagerness,
        surplusPriority: bounds.surplusPriority,
      };
    });
    const plan = fitColumnWidthsToWidth(candidates, availableCh, {
      // Экран: если по минимумам не влезает (узкое окно при многих колонках) —
      // минимумы ужимаются пропорционально. Список должен помещаться в окно:
      // горизонтальная прокрутка и есть жалоба владельца (09.12.2026).
      scaleMinimums: true,
    });
    for (const [index, width] of Object.entries(plan.widths)) {
      plannedMaxCh.set(Number(index), width);
    }
  }
  // Метка: ширины посчитаны по содержимому — стили берут их из переменных таблицы.
  table.setAttribute('data-list-width-plan', '1');
  return plannedMaxCh;
}

/**
 * Пересчитать ширины колонок видимой панели.
 *
 * `observeBox` — подписка на размер прокручиваемого бокса: когда панель только
 * открылась, ширины ещё нет, и план считать не по чему. В этом случае переменные
 * НЕ трогаем (иначе таблица получит естественные ширины и уедет за край), а
 * пересчёт придёт по сигналу наблюдателя, когда бокс получит свою ширину.
 */
function recalcAdaptiveTableColumns(observeBox?: (box: Element) => void) {
  const root = document.documentElement;
  const singleMode = isSingleListMode();
  const tabletLayout = isTabletLayout();
  const textMaxCh = clamp(readNumberCssVar(root, '--ui-list-text-max-ch', 100), 24, 100);
  const modeAttr = singleMode ? 'single' : 'multi';
  if (root.dataset.uiListColumnsMode !== modeAttr) root.dataset.uiListColumnsMode = modeAttr;
  // Только видимая панель: замер строк × колонки по каждой таблице слишком дорог,
  // чтобы гонять его ещё и по скрытым вкладкам keep-alive.
  const scope = document.querySelector('.v3-tab-pane[data-pane-active="1"]') ?? document;
  const tables = Array.from(scope.querySelectorAll('table.list-table')) as HTMLTableElement[];
  for (const table of tables) {
    const wrapper = table.parentElement;
    if (wrapper) {
      wrapper.classList.add('list-table-wrap');
      wrapper.classList.toggle('list-table-wrap--single', singleMode);
    }
    table.classList.toggle('list-table--single-mode', singleMode);

    const box = scrollContainerOf(table);
    if (box && observeBox) observeBox(box);

    // Ширина бокса может устояться уже после расчёта (панель перерисовалась,
    // появился скроллбар). Поэтому план считаем до двух раз: второй — под ту
    // ширину, которая получилась после первой записи. Иначе список остаётся
    // шире окна (жалоба владельца 09.12.2026).
    const chPx = measureChPx(table);
    if (!(chPx > 0)) continue;
    const measured = measureTableColumns(table, textMaxCh);
    for (let pass = 0; pass < 2; pass += 1) {
      const availablePx = availableWidthPx(table);
      // Ширина бокса ещё неизвестна — план не считаем (нечего подгонять) и
      // переменные не трогаем: старый план лучше, чем никакого.
      if (!(availablePx > 0)) break;
      const plannedMaxCh = planForTable(table, availablePx / chPx, textMaxCh, tabletLayout, measured);
      // Кладём ширины в переменные таблицы: в ch (для чтения и совместимости) и в px
      // (авторитетная величина для CSS — кап в ch зависит от метрик шрифта заголовка,
      // и сумма колонок разъезжалась с шириной окна).
      for (let col = 1; col <= COLUMN_SLOTS; col += 1) {
        const widthCh = plannedMaxCh.get(col) ?? 0;
        writeTableVar(table, `--ui-list-col-${col}-max-ch`, widthCh > 0 ? String(widthCh) : '');
        const widthPx = Math.round(widthCh * chPx * 10) / 10;
        writeTableVar(table, `--ui-list-col-${col}-max-px`, widthPx > 0 ? `${widthPx}px` : '');
      }
      // Последняя колонка больше не «жадная»: её ширину тоже задаёт содержимое, а
      // остаток экрана распределяется по колонкам, а не уходит в пустоту справа.
      const lastHeaderIndex = table.querySelectorAll('thead tr:last-child > th').length;
      const lastWidthCh = lastHeaderIndex > 0 ? (plannedMaxCh.get(lastHeaderIndex) ?? 0) : 0;
      writeTableVar(
        table,
        '--ui-list-last-col-max-px',
        lastWidthCh > 0 ? `${Math.round(lastWidthCh * chPx * 10) / 10}px` : '',
      );
      applyTruncationTitles(table, measured, plannedMaxCh);
      // Ширина бокса после записи плана могла измениться — тогда считаем заново.
      if (Math.abs(availableWidthPx(table) - availablePx) <= 1) break;
    }
  }
}

/**
 * Замер колонок по содержимому строк.
 *
 * Ширина колонки — типичная ширина её ЗНАЧЕНИЙ, а не длина подписи в шапке
 * (владелец 08.09.2026: «Дата поступления» раздувала колонку с датами вдвое против
 * самих дат). Выборка строк ограничена: весь список мерять долго (владелец
 * 09.12.2026: «по выборке строк, не по всему объёму»).
 */
function measureTableColumns(table: HTMLTableElement, textMaxCh: number): MeasuredColumn[] {
  const headerCells = Array.from(table.querySelectorAll('thead th'));
  const allRows = Array.from(table.querySelectorAll('tbody tr')) as HTMLTableRowElement[];
  const bodyRows = allRows.slice(0, MEASURE_ROW_LIMIT);
  const font = tableFont(table);
  const paddingPx = cellPaddingPx(table);
  const chPx = measureChPx(table);
  if (chPx <= 0) return [];

  // Ячейки и их нормализованный текст — по одному разу на строку. Прежде на каждую ячейку
  // приходился свой querySelectorAll('td,th'), и дважды: в проходе замера и в проходе подсказок.
  const rowCells: HTMLTableCellElement[][] = [];
  const rowTexts: string[][] = [];
  for (const row of bodyRows) {
    const cells = Array.from(row.cells);
    rowCells.push(cells);
    rowTexts.push(cells.map((cell) => normalizeText(cell.textContent ?? '')));
  }
  const colCount = Math.max(headerCells.length, ...rowCells.map((cells) => cells.length));
  if (colCount <= 0) return [];

  // Строки для замера — равномерная выборка: первые и последние видны, середина тоже.
  const step = Math.max(1, Math.floor(bodyRows.length / MEASURE_ROW_SAMPLE));
  const sampleRows = bodyRows.filter((_, i) => i % step === 0).slice(0, MEASURE_ROW_SAMPLE);

  const measured: MeasuredColumn[] = [];
  for (let col = 0; col < colCount; col += 1) {
    const headerCell = headerCells[col];
    // Колонка «№» (data-col-kind="rownum") живёт на своей переменной ширины
    // (--ui-list-rownum-w), поэтому замер ей только вредит: она получила бы
    // --ui-list-col-1-max-ch «имени» и title на каждой ячейке. В план укладки она
    // входит: свернуть служебную «№» нельзя, а трёх-четырёхзначный номер должен
    // оставаться видимым.
    const kind = columnKindOf(headerCell);
    if (headerCell?.getAttribute('data-col-kind') === 'rownum') {
      measured.push({
        index: col + 1,
        kind,
        contentCh: 4,
        numeric: false,
        headerText: '',
        texts: [],
        interactive: false,
      });
      continue;
    }
    // Филлер (пустая колонка-распорка в конце) места не занимает: его ширина — 100%.
    if (headerCell?.classList.contains('list-col-filler')) continue;

    const headerText = normalizeText(headerCell?.textContent ?? '');
    const widthsPx: number[] = [];
    const texts: string[] = [];
    let numericVotes = 0;
    let textVotes = 0;
    let interactive = false;

    for (const row of sampleRows) {
      const cell = row.cells[col];
      if (!cell) continue;
      // Полноширинная ячейка (полка редактора, `colSpan` на всю строку) не принадлежит
      // ни одной колонке: её кнопки взводили чужой минимум, а текст уходил в чужую выборку.
      if (cell.colSpan > 1) continue;
      const text = normalizeText(cell.textContent ?? '');
      if (!text) continue;
      texts.push(text);
      if (isNumericText(text)) numericVotes += 1;
      else textVotes += 1;
      const widthPx = measureTextPx(text, font);
      if (widthPx > 0) widthsPx.push(widthPx);
      // querySelector по ячейке дороже её текста, поэтому спрашиваем только пока интерактив
      // не найден и только у ячеек, внутри которых вообще есть элементы.
      if (!interactive && cell.firstElementChild) {
        interactive = cell.querySelector('button,input,select,textarea') !== null;
      }
    }

    if (widthsPx.length === 0) {
      // Пустая колонка (в видимых строках данных нет) — узкая, но место в бюджете
      // экрана она занимает: без неё план посчитал бы ширину неверно.
      measured.push({
        index: col + 1,
        kind,
        contentCh: 8,
        numeric: false,
        headerText,
        texts: [],
        interactive,
      });
      continue;
    }

    widthsPx.sort((a, b) => a - b);
    // Типичная ширина: восьмидесятый процентиль — длинные единичные значения
    // (выбросы) не раздувают колонку, а обычные помещаются.
    const typicalPx = quantile(widthsPx, 0.8);
    // Потолок текстовой колонки (`--ui-list-text-max-ch`) — настройка программы: одна
    // длинная колонка не должна забрать весь экран.
    const contentCh = Math.min(textMaxCh, (typicalPx + paddingPx) / chPx);
    const numeric = numericVotes > textVotes;
    measured.push({ index: col + 1, kind, contentCh, numeric, headerText, texts, interactive });
  }
  return measured;
}

/**
 * Подсказки на обрезанном: заголовок всегда однострочный, поэтому полная подпись
 * нужна в title, если она длиннее колонки; значение — тоже, если оно не влезло.
 */
function applyTruncationTitles(
  table: HTMLTableElement,
  measured: MeasuredColumn[],
  plannedMaxCh: Map<number, number>,
) {
  const headerCells = Array.from(table.querySelectorAll('thead th'));
  const bodyCells = Array.from(table.querySelectorAll('tbody tr td')) as HTMLTableCellElement[];
  const cellFont = tableFont(table);
  const headerFont = headerFontOf(table);
  const cellPadding = cellPaddingPx(table);
  const headerPadding = headerPaddingPx(table);
  for (const col of measured) {
    const widthCh = Number(plannedMaxCh.get(col.index) ?? 0);
    if (!Number.isFinite(widthCh) || widthCh <= 0) continue;
    const widthPx = widthCh * measureChPx(table);
    const headerText = col.headerText;
    const headerCell = headerCells[col.index - 1] as HTMLElement | undefined;
    // Подпись обрезана — вешаем полный текст в подсказку. Сравнение по пикселям,
    // а не по числу знаков: «Превью» — шесть знаков, но в жирном шрифте заголовка
    // оно шире своей колонки.
    if (headerCell && headerText && !headerCell.getAttribute('title')) {
      const headerPx = measureTextPx(headerText, headerFont) + headerPadding;
      if (headerPx > widthPx) headerCell.setAttribute('title', headerText);
    }
    if (col.texts.length === 0) continue;
    for (const cell of bodyCells) {
      if (cell.colSpan > 1) continue;
      const text = normalizeText(cell.textContent ?? '');
      if (!text) continue;
      // Дешёвый отбор кандидатов по числу знаков, точная проверка — по пикселям.
      if (text.length <= widthCh + 2) continue;
      if (cell.getAttribute('title')) continue;
      const textPx = measureTextPx(text, cellFont) + cellPadding;
      if (textPx > widthPx) cell.setAttribute('title', text);
    }
  }
}

export function useAdaptiveListTables() {
  useEffect(() => {
    let timerId = 0;
    let lastScrollAt = 0;
    let observedScope: Element | null = null;

    // Содержимое слушаем только на активной панели: правка текста в чате или в поле ввода
    // не должна заказывать пересчёт таблиц. Плюс отбрасываем мутации вне таблиц списка.
    const contentObserver = new MutationObserver((records) => {
      if (!shouldRecalcListTables(records)) {
        perfTrace.count('adaptiveListTables.mutationsDropped');
        return;
      }
      schedule();
    });

    // data-pane-active — сигнал смены активной вкладки: без него пересчёт не запустился бы
    // (сам по себе показ панели не меняет ни childList, ни characterData). Ради него одного
    // держим наблюдателя на body, но уже без childList/characterData по всему документу.
    const paneObserver = new MutationObserver((records) => {
      const rescoped = attachContentObserver();
      if (!rescoped && !shouldRecalcListTables(records)) return;
      schedule();
    });

    // Смена масштаба интерфейса (пресет размера, владелец 24.11.2026) меняет шрифт
    // списка — а с ним и ширины колонок. Признак — стиль на :root, где живёт
    // --ui-scale и --ui-list-font-size.
    const scaleObserver = new MutationObserver(() => {
      schedule();
    });

    // Размер прокручиваемого бокса списка. Он меняется не только при изменении
    // окна: панель может открыться позже (keep-alive), и тогда ширины ещё нет —
    // без этого сигнала план остался бы «естественным», и список уехал бы вбок
    // (жалоба владельца 09.12.2026).
    const sizeObserver = new ResizeObserver(() => {
      perfTrace.count('adaptiveListTables.boxResized');
      schedule();
    });
    const observedBoxes = new WeakSet<Element>();
    const observeBox = (box: Element) => {
      if (observedBoxes.has(box)) return;
      observedBoxes.add(box);
      sizeObserver.observe(box);
    };

    /** Переподключает наблюдателя содержимого на активную панель; true — панель сменилась. */
    const attachContentObserver = (): boolean => {
      const pane = document.querySelector('.v3-tab-pane[data-pane-active="1"]');
      const scope = pane ?? document.body;
      // Закрытие активной вкладки не меняет ни одного атрибута: панель просто исчезает
      // вместе с наблюдателем на ней. Поэтому childList контейнера панелей — тоже сигнал,
      // и сигнал редкий: панели добавляются и убираются вкладками, а не прокруткой.
      const host = pane?.parentElement;
      if (host) paneObserver.observe(host, { childList: true });
      if (!scope || scope === observedScope) return false;
      contentObserver.disconnect();
      observedScope = scope;
      contentObserver.observe(scope, { subtree: true, childList: true, characterData: true });
      return true;
    };

    const run = () => {
      timerId = 0;
      if (shouldDeferScan(lastScrollAt, Date.now())) {
        // Прокрутка виртуального списка — непрерывный поток мутаций строк: пересчёт посреди
        // неё и дорог, и бесполезен, через кадр строки уже другие. Ждём тишины.
        perfTrace.count('adaptiveListTables.deferredByScroll');
        timerId = window.setTimeout(run, SCROLL_QUIET_MS);
        return;
      }
      attachContentObserver();
      perfTrace.measure('adaptiveListTables.recalc', () => recalcAdaptiveTableColumns(observeBox));
    };

    // Trailing-задержка вместо rAF: при непрерывных мутациях rAF вырождался в пересчёт
    // каждый кадр, а здесь таймер перезапускается и пересчёт случается один раз в конце.
    const schedule = () => {
      perfTrace.count('adaptiveListTables.requested');
      if (timerId) window.clearTimeout(timerId);
      timerId = window.setTimeout(run, RECALC_DELAY_MS);
    };

    paneObserver.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ['data-pane-active'],
    });
    scaleObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
    attachContentObserver();
    schedule();

    const onScroll = () => {
      lastScrollAt = Date.now();
    };
    // capture: scroll с внутреннего контейнера не всплывает до window.
    const scrollOptions: AddEventListenerOptions = { capture: true, passive: true };
    window.addEventListener('scroll', onScroll, scrollOptions);
    window.addEventListener('resize', schedule);
    const onModeChanged = () => schedule();
    const onStorage = (event: StorageEvent) => {
      if (!event.key || event.key === LIST_COLUMNS_MODE_STORAGE_KEY) schedule();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener(LIST_COLUMNS_MODE_CHANGED_EVENT, onModeChanged);

    return () => {
      if (timerId) window.clearTimeout(timerId);
      window.removeEventListener('scroll', onScroll, scrollOptions);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(LIST_COLUMNS_MODE_CHANGED_EVENT, onModeChanged);
      contentObserver.disconnect();
      paneObserver.disconnect();
      scaleObserver.disconnect();
      sizeObserver.disconnect();
    };
  }, []);
}
