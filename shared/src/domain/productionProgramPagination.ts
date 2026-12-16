/**
 * Разбивка производственной программы по страницам (промт КАРМАНА #876, п.9–10).
 *
 * ЗАЧЕМ ЭТОТ МОДУЛЬ. Разбивку по страницам решает ПРОГРАММА, а не браузер:
 * программа сама режет план на листы и вставляет в документ явные разрывы
 * (`break-after: page` между секциями `.pp-page`). Поэтому предпросмотр и
 * бумага совпадают ПО ПОСТРОЕНИЮ — а не «примерно».
 *
 * ⚠️ ПРАВИЛО МОДУЛЯ: **считать ВЕРХНЮЮ границу высоты.**
 *
 * Число листов на бумаге = число секций `.pp-page` + «хвосты» (листы, на которые
 * Chromium разносит секцию, если она не влезла в полосу). Отсюда:
 *   · недобор высоты ⇒ лишний лист на бумаге (предпросмотр врёт) — ДЕФЕКТ;
 *   · перебор высоты ⇒ пустое поле внизу листа — не дефект, лишь недобор места.
 *
 * Значит, оценка обязана быть ВЫШЕ настоящей, иначе расхождение «предпросмотр
 * показывает 2 листа, печать идёт на 3» вернётся. Отсюда и запас в коэффициенте
 * ширины знака (`productionProgramPrintLayout.ts`).
 *
 * ЧТО БЫЛО ЗАБЫТО (дефект владельца 07.12.2026, найдено замером в Chromium):
 *   1. **Шапка колонок** (`<thead>`) печатается в начале КАЖДОЙ секции и её высоты
 *      в расчёте не было вовсе — недобор ≈6,6 мм на лист.
 *   2. **Перенос «Примечания»**: единственная колонка, которой перенос разрешён
 *      (D-246 — причину ошибки строки обрезать нельзя), а модель считала строку
 *      всегда однострочной — недобор до 8,5 мм на такую строку.
 *   3. **Блок подписей**: считалась одна строка сетки подписей, а печатается
 *      `ceil(N/2)` строк (при 7 подписантах по умолчанию — четыре) — недобор ≈48 мм.
 *   4. **Шапка группы на «продолжении»**: печатный HTML рисует её для каждого
 *      блока договора на листе (в том числе для продолжения), а место под неё
 *      резервировалось только для первого блока — недобор 6,61 мм на лист.
 *      (Найдено замером Chromium 07.12.2026 после перехода на семь колонок.)
 *
 * Геометрия берётся из общего слоя раскладки (`productionProgramPrintLayout.ts`):
 * ширины колонок и метрики текста — ОДНО и то же для модели и рендера, иначе
 * расхождение вернётся на другой машине.
 */
import type { ProductionProgramPrintModel } from './productionProgram.js';
import {
  PRODUCTION_PROGRAM_PRINT_COLUMN_HEADER_PADDING_PX,
  PRODUCTION_PROGRAM_PRINT_CELL_PADDING_PX,
  PRODUCTION_PROGRAM_PRINT_BORDER_PX,
  PRINT_MM_PER_PX,
  productionProgramNoteLines,
  productionProgramPrintColumnWidthsMm,
  productionProgramPrintNumberDigits,
  productionProgramSignatureLayout,
  type ProductionProgramSignatureLayout,
} from './productionProgramPrintLayout.js';

/** Лист A4 в альбомной ориентации, мм. */
export const PRODUCTION_PROGRAM_PAGE_HEIGHT_MM = 210;
/** Ширина листа A4 в альбомной ориентации, мм. */
export const PRODUCTION_PROGRAM_PAGE_WIDTH_MM = 297;

/** Пункт в миллиметрах. */
const MM_PER_PT = 25.4 / 72;
/** Межстрочный интервал строки текста. */
const LINE_HEIGHT = 1.2;

/**
 * Поля листа по умолчанию — как в печатной форме ПП (12,7 мм).
 *
 * Совпадают с `@page { margin: 12.7mm }` в печатной форме: разбивка считается
 * по той же полосе, что и лист.
 */
export const PRODUCTION_PROGRAM_DEFAULT_MARGIN_MM = 12.7;

/**
 * Запас на лист, мм.
 *
 * Разбивка режет лист «под ноль» — столько строк, сколько влезает. Но браузер
 * кладёт текст своими метриками, и разница с расчётом (границы рамок, дробные
 * пиксели) даёт доли миллиметра. На пределе лист не влезал в полосу — и Chromium
 * разносил его на дополнительную страницу.
 *
 * Запас в 2 мм съедает эту разницу: раздел всегда короче полосы ⇒ браузер не
 * добавляет листов ⇒ предпросмотр и бумага совпадают.
 */
export const PRODUCTION_PROGRAM_PAGE_SAFETY_MM = 2;

export type ProductionProgramPaginationOptions = {
  /** Кегль строк таблицы (pt). */
  tableFontSize: number;
  /** Кегль шапки документа (pt). */
  headerFontSize: number;
  /** Кегль подписей (pt). */
  signatureFontSize: number;
  /** Поля листа (мм). */
  marginMm?: number;
};

export type ProductionProgramPageGroup = {
  /** Индекс группы в модели печати. */
  groupIndex: number;
  /** Подпись группы (организация и номер договора). */
  label: string;
  /** Сколько строк группы на этой странице. */
  rowCount: number;
  /** Часть группы уехала на следующую страницу (шапка уже была). */
  continued: boolean;
};

export type ProductionProgramPage = {
  /** Номер листа, с единицы. */
  index: number;
  /** Блоки договоров на листе. */
  groups: ProductionProgramPageGroup[];
  /** На листе — блок подписей. */
  signatures: boolean;
  /** Сколько строк на листе. */
  rowCount: number;
};

export type ProductionProgramPagination = {
  pages: ProductionProgramPage[];
  /** Число листов. */
  pageCount: number;
};

function lineHeightMm(fontSizePt: number): number {
  return Math.max(1, fontSizePt) * LINE_HEIGHT * MM_PER_PT;
}

/**
 * Высота строки таблицы: текст + поля ячейки + рамка.
 *
 * `noteLines` — сколько строк занимает «Примечание» в этой строке (перенос
 * разрешён только ему). Одна строка — обычное дело; больше — когда примечание
 * длинное.
 */
export function productionProgramRowHeightMm(fontSizePt: number, noteLines = 1): number {
  const lines = Math.max(1, Math.floor(noteLines));
  return lines * lineHeightMm(fontSizePt) + 2 * PRODUCTION_PROGRAM_PRINT_CELL_PADDING_PX * PRINT_MM_PER_PX + PRODUCTION_PROGRAM_PRINT_BORDER_PX * PRINT_MM_PER_PX;
}

/**
 * Высота строки таблицы с учётом её «Примечания».
 *
 * Считает перенос по ширине колонки — той же, что рисует рендер.
 */
export function productionProgramRowHeightForNoteMm(
  fontSizePt: number,
  note: string | null | undefined,
  widthsMm?: readonly number[],
): number {
  return productionProgramRowHeightMm(fontSizePt, productionProgramNoteLines(note, fontSizePt, widthsMm));
}

/** Высота шапки группы: текст + поля ячейки + рамка. */
export function productionProgramGroupHeaderHeightMm(fontSizePt: number): number {
  return (
    lineHeightMm(fontSizePt) +
    2 * PRODUCTION_PROGRAM_PRINT_COLUMN_HEADER_PADDING_PX * PRINT_MM_PER_PX +
    PRODUCTION_PROGRAM_PRINT_BORDER_PX * PRINT_MM_PER_PX
  );
}

/**
 * Высота ШАПКИ КОЛОНОК (`<thead>`).
 *
 * Печатается в начале КАЖДОЙ секции (таблица повторяет шапку на каждом листе),
 * поэтому её место надо резервировать на каждом листе, а не только на первом.
 */
export function productionProgramColumnHeaderHeightMm(fontSizePt: number): number {
  return productionProgramGroupHeaderHeightMm(fontSizePt);
}

/**
 * Высота шапки документа ПЕРВОГО листа (гриф «УТВЕРЖДАЮ» + цех + название + период).
 *
 * На первом листе шапка одна, на следующих — только название и период: гриф
 * утверждения и цех относятся ко всей программе, а не к её страницам.
 */
export function productionProgramHeaderHeightMm(headerFontSizePt: number): number {
  const h = lineHeightMm(headerFontSizePt);
  const title = lineHeightMm(headerFontSizePt + 2);
  // Гриф «УТВЕРЖДАЮ»: три строки + отбивки (20 px + 14 px) и рамка.
  const approver = 3 * h + 34 * PRINT_MM_PER_PX + PRODUCTION_PROGRAM_PRINT_BORDER_PX * PRINT_MM_PER_PX;
  // Подпись цеха, название и период + их отбивки.
  const rest = h + title + h + 16 * PRINT_MM_PER_PX;
  return approver + rest + 8 * PRINT_MM_PER_PX;
}

/**
 * Высота шапки ПРОДОЛЖЕНИЯ (название и период) — на всех листах, кроме первого.
 */
export function productionProgramContinuationHeaderHeightMm(headerFontSizePt: number): number {
  const h = lineHeightMm(headerFontSizePt);
  const title = lineHeightMm(headerFontSizePt + 2);
  return title + h + 16 * PRINT_MM_PER_PX;
}

/**
 * Высота блока подписей — ПО ЧИСЛУ подписантов.
 *
 * ⚠️ Раньше здесь считалась ОДНА строка сетки подписей (две подписи в ряд), а
 * печатается `ceil(N/2)` строк. При семи подписантах по умолчанию недобор
 * составлял ≈48 мм — почти треть листа. Из-за этого блок подписей не влезал на
 * последний лист, и Chromium разносил его на ДОПОЛНИТЕЛЬНЫЙ лист: предпросмотр
 * показывал 2 листа, печать идёт на 3.
 *
 * Геометрия строки (заказ владельца 07.12.2026, 17:06) — одна строка:
 * `должность | черта | расшифровка`. Высоту и ширины строки даёт общий слой
 * раскладки (`productionProgramSignatureLayout`) — оттуда же рендер берёт ширины.
 *
 * `signatureCount` — сколько подписей печатается.
 */
export function productionProgramSignaturesHeightMm(
  signatureFontSizePt: number,
  signatureCount = 1,
  layouts: readonly ProductionProgramSignatureLayout[] = [],
): number {
  const count = Math.max(0, Math.floor(signatureCount));
  if (count === 0) return 0;
  const rows = Math.ceil(count / 2);
  let total = 0;
  for (let row = 0; row < rows; row += 1) {
    const a = layouts[row * 2];
    const b = layouts[row * 2 + 1];
    total += Math.max(a?.heightMm ?? 0, b?.heightMm ?? 0);
  }
  return total + 14 * PRINT_MM_PER_PX; // отбивка над блоком подписей
}

/**
 * Разбивка плана по листам — по модели печати и типографике.
 *
 * Правила:
 *  · блок договора не разрывается, если он влезает на лист целиком (запрос
 *    владельца 23.11.2026, промт #74);
 *  · если блок НЕ влезает даже на пустой лист — он делится по строкам, иначе
 *    лист был бы посчитан неверно, а на бумаге блок всё равно разошёлся бы;
 *  · подписи печатаются на последнем листе; если они туда не влезают — на
 *    отдельном.
 */
export function productionProgramPagination(
  model: ProductionProgramPrintModel,
  options: ProductionProgramPaginationOptions,
): ProductionProgramPagination {
  const marginMm = Number.isFinite(options.marginMm) ? Number(options.marginMm) : PRODUCTION_PROGRAM_DEFAULT_MARGIN_MM;
  const contentHeightMm = Math.max(
    10,
    PRODUCTION_PROGRAM_PAGE_HEIGHT_MM - 2 * marginMm - PRODUCTION_PROGRAM_PAGE_SAFETY_MM,
  );
  const groupHeaderMm = productionProgramGroupHeaderHeightMm(options.tableFontSize);
  // Шапка колонок печатается на каждом листе — её место резервируем везде.
  const columnHeaderMm = productionProgramColumnHeaderHeightMm(options.tableFontSize);
  // Ширины колонок — под РЕАЛЬНУЮ полосу набора этого листа (поля оператора могут
  // отличаться от 12,7 мм) и под фактические номера программы. Рендер берёт те же
  // ширины, поэтому перенос «Примечания» считается по той же колонке, что рисуется.
  const columnWidthsMm = productionProgramPrintColumnWidthsMm({
    stripWidthMm: PRODUCTION_PROGRAM_PAGE_WIDTH_MM - 2 * marginMm,
    fontSizePt: options.tableFontSize,
    ...productionProgramPrintNumberDigits(model),
  });
  const signaturesMm = productionProgramSignaturesHeightMm(
    options.signatureFontSize,
    model.signatures.length,
    model.signatures.map((s) =>
      productionProgramSignatureLayout(s.caption, s.name, options.signatureFontSize),
    ),
  );

  const pages: ProductionProgramPage[] = [];
  let current: ProductionProgramPage = { index: 1, groups: [], signatures: false, rowCount: 0 };
  // На первом листе — полная шапка (гриф утверждения, цех, название, период) и
  // шапка колонок; на следующих — только название, период и шапка колонок.
  let remainingMm = contentHeightMm - productionProgramHeaderHeightMm(options.headerFontSize) - columnHeaderMm;

  const finishPage = () => {
    pages.push(current);
    current = { index: pages.length + 1, groups: [], signatures: false, rowCount: 0 };
    remainingMm = contentHeightMm - productionProgramContinuationHeaderHeightMm(options.headerFontSize) - columnHeaderMm;
  };

  for (const [groupIndex, group] of (model.groups ?? []).entries()) {
    const total = group.rows.length;
    if (total === 0) continue;
    let offset = 0;
    while (offset < total) {
      // Шапка группы рисуется для КАЖДОГО блока договора на листе — в том числе
      // для «продолжения» (она называет договор, чьи строки идут дальше). Значит,
      // место под неё надо резервировать всегда: без этого лист недобором
      // переполнялся (замер Chromium: недобор 6,61 мм на лист «продолжения»).
      const headMm = groupHeaderMm;
      // Строки группы могут быть разной высоты (перенос «Примечания»), поэтому
      // вместо «сколько строк влезет» считаем строки до заполнения полосы.
      let take = 0;
      let usedMm = headMm;
      while (offset + take < total) {
        const rowMm = productionProgramRowHeightForNoteMm(
          options.tableFontSize,
          group.rows[offset + take]?.note,
          columnWidthsMm,
        );
        if (usedMm + rowMm > remainingMm) break;
        usedMm += rowMm;
        take += 1;
      }
      if (take <= 0) {
        if (current.rowCount > 0) {
          finishPage();
          continue;
        }
        // Пустой лист, а строка не влезает: берём её всё равно — лист переполнен,
        // но иначе расчёт ушёл бы в бесконечный цикл.
        take = 1;
      }
      current.groups.push({
        groupIndex,
        label: group.label,
        rowCount: take,
        continued: offset > 0,
      });
      current.rowCount += take;
      remainingMm -= usedMm;
      offset += take;
      if (offset < total) finishPage();
    }
  }

  // Подписи — на последнем листе; если не влезают, им достаётся свой лист.
  if (signaturesMm > remainingMm && current.rowCount > 0) finishPage();
  current.signatures = true;
  remainingMm -= signaturesMm;
  if (remainingMm < 0) remainingMm = 0;

  pages.push(current);

  return { pages, pageCount: pages.length };
}
