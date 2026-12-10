/**
 * Геометрия листа печати — ОДИН источник правды для всех печатных форм.
 *
 * Зачем отдельный модуль: ширины колонок, предпросмотр и `@page` должны считать
 * лист по одному правилу. Пока каждый считает по-своему, расхождение «предпросмотр
 * показывает 2 листа, печать идёт на 3» возвращается — это уже чинили дважды
 * (см. `productionProgramPrintLayout.ts`, шапка файла).
 *
 * Величины — в миллиметрах: это то же пространство, в котором уже живут
 * `listPrintLayout` (список) и `productionProgramPrintLayout` (производственная
 * программа). Других единиц измерения ширины в программе нет и не появится:
 * проценты (`woPrintModel`), px-веса (`engineTagPrint`) и доли дня
 * (`timesheetPrintHtml`) — это разные пространства, их единый редактор приводит
 * к миллиметрам на границе формы.
 *
 * Поля листа и ориентация — из типографики печати (`printTypography.ts`): тот же
 * контракт читают и раскладка, и CSS предпросмотра, и настройка печати оператора.
 */
import { PRINT_MARGIN_MM, type PrintOrientation } from './printTypography.js';

/** Размер листа A4, мм. */
export const PRINT_PAGE_SIZE_MM: Record<PrintOrientation, { widthMm: number; heightMm: number }> = {
  portrait: { widthMm: 210, heightMm: 297 },
  landscape: { widthMm: 297, heightMm: 210 },
};

/** Пиксель (CSS) в миллиметрах — 96 dpi. */
export const PRINT_MM_PER_PX = 25.4 / 96;
/** Пункт в миллиметрах. */
export const PRINT_MM_PER_PT = 25.4 / 72;

/**
 * Лист печати целиком: размер бумаги, поля и полоса набора.
 *
 * `printableWidthMm` — та ширина, которая реально печатается. Именно её, а не
 * ширину бумаги, должны занимать ширины колонок: иначе таблица уезжает под обрез.
 */
export type PrintSheetSpec = {
  orientation: PrintOrientation;
  /** Ширина бумаги, мм. */
  pageWidthMm: number;
  /** Высота бумаги, мм. */
  pageHeightMm: number;
  /** Поля листа, мм. */
  marginMm: number;
  /** Ширина полосы набора (бумага минус поля), мм. */
  printableWidthMm: number;
  /** Высота полосы набора, мм. */
  printableHeightMm: number;
};

/**
 * Лист по ориентации и полям.
 *
 * Поля по умолчанию — общие настройки печати программы (`PRINT_MARGIN_MM`).
 * Значение вне разумных границ берётся как есть: молча подменять поле на другое —
 * значит печатать не то, что оператор выбрал.
 */
export function resolvePrintSheet(
  orientation: PrintOrientation,
  marginMm: number = PRINT_MARGIN_MM,
): PrintSheetSpec {
  const size = PRINT_PAGE_SIZE_MM[orientation] ?? PRINT_PAGE_SIZE_MM.portrait;
  const margin = Number.isFinite(marginMm) ? marginMm : PRINT_MARGIN_MM;
  return {
    orientation,
    pageWidthMm: size.widthMm,
    pageHeightMm: size.heightMm,
    marginMm: margin,
    printableWidthMm: size.widthMm - 2 * margin,
    printableHeightMm: size.heightMm - 2 * margin,
  };
}

/** Миллиметры → CSS-пиксели (96 dpi). */
export function mmToPx(mm: number): number {
  return (mm * 96) / 25.4;
}

/** CSS-пиксели → миллиметры (96 dpi). */
export function pxToMm(px: number): number {
  return (px * 25.4) / 96;
}

/** Минимальная ширина колонки, мм: ниже — значение нечитаемо, колонка бесполезна. */
export const PRINT_MIN_COLUMN_MM = 4;

/**
 * Вписать ширины колонок в полосу набора.
 *
 * Правило — как у браузера в `table-layout: fixed`: если сумма ширин меньше полосы,
 * лишнее делится ПРОПОРЦИОНАЛЬНО всем колонкам; если больше — излишек снимается
 * сначала с самых широких колонок, и ниже `PRINT_MIN_COLUMN_MM` не опускаемся.
 *
 * Зачем: сумма ширин, отличающаяся от полосы набора, — это и есть «колонка уехала
 * под обрез». Раньше каждая форма считала это по-своему, и ПП держала запас
 * 0,6 мм на всю программу (271 мм колонок против 271,6 мм полосы).
 */
export function fitWidthsToStrip(
  widthsMm: readonly number[],
  stripWidthMm: number,
  minColumnMm: number = PRINT_MIN_COLUMN_MM,
): number[] {
  const widths = widthsMm.map((w) => (Number.isFinite(w) && w > 0 ? w : 0));
  if (widths.length === 0) return [];
  const total = widths.reduce((sum, w) => sum + w, 0);
  if (total <= 0) return widths;
  if (Math.abs(total - stripWidthMm) < 0.01) return [...widths];

  if (total < stripWidthMm) {
    // Не хватает места: долю недостающего добавляем пропорционально ширинам.
    const extra = stripWidthMm - total;
    return widths.map((w) => w + (extra * w) / total);
  }

  // Места больше, чем нужно: снимаем излишек с широких колонок, узкие не трогаем.
  const excess = total - stripWidthMm;
  const reducible = widths.map((w) => Math.max(0, w - minColumnMm));
  const reducibleTotal = reducible.reduce((sum, w) => sum + w, 0);
  if (reducibleTotal <= 0) return [...widths];
  return widths.map((w, i) => {
    const share = (excess * (reducible[i] ?? 0)) / reducibleTotal;
    return Math.max(minColumnMm, w - share);
  });
}

/**
 * Округление ширин до десятых и подгонка суммы под полосу.
 *
 * Округление порознь даёт «лишние полмиллиметра» на восьми колонках — ровно столько,
 * чтобы правый край снова уехал. Поэтому округляем, потом добираем остаток до полосы
 * самой узкой колонкой (она наименее заметна).
 */
export function roundWidthsToStrip(widthsMm: readonly number[], stripWidthMm: number): number[] {
  const rounded = widthsMm.map((w) => Math.floor(w * 10) / 10);
  const total = rounded.reduce((sum, w) => sum + w, 0);
  const diff = stripWidthMm - total;
  if (Math.abs(diff) < 0.01 || rounded.length === 0) return rounded;
  const index = rounded.reduce((minIdx, w, i) => (w < rounded[minIdx]! ? i : minIdx), 0);
  const next = [...rounded];
  next[index] = Math.max(PRINT_MIN_COLUMN_MM, next[index]! + diff);
  return next;
}
