/**
 * Разбивка производственной программы по страницам (промт КАРМАНА #876, п.9–10).
 *
 * ЗАЧЕМ ЭТОТ МОДУЛЬ. Разбивку по страницам решает БРАУЗЕР — правилами разрыва в
 * стилях печатной формы (`break-inside: avoid` и т.п.). Но браузер не говорит
 * оператору, где кончится лист и где встанут подписи: в предпросмотре был ОДИН
 * лист, а оператору нужно знать, сколько страниц выйдет и что на какой.
 *
 * ПРАВИЛО МОДУЛЯ: разбивку считает ПРОГРАММА, а не браузер. Программа сама режет
 * план на листы и вставляет в документ явные разрывы (`page-break-after: always`
 * между листами). Поэтому предпросмотр и бумага совпадают по построению: лист
 * один и тот же, а не «примерно тот же».
 *
 * Геометрия берётся из модели печати: кегль (высота строки), поля листа и высота
 * шапки. Оценка высоты — по типографике печатной формы (`printTypography.ts`):
 * кегль в пунктах, межстрочный интервал 1,2, поля ячеек в пикселях (как в стилях
 * печатной формы).
 */
import type { ProductionProgramPrintModel } from './productionProgram.js';

/** Лист A4 в альбомной ориентации, мм. */
export const PRODUCTION_PROGRAM_PAGE_WIDTH_MM = 297;
export const PRODUCTION_PROGRAM_PAGE_HEIGHT_MM = 210;

/** Пункт в миллиметрах. */
const MM_PER_PT = 25.4 / 72;
/** Пиксель (CSS) в миллиметрах — 96 dpi. */
const MM_PER_PX = 25.4 / 96;
/** Межстрочный интервал строки текста. */
const LINE_HEIGHT = 1.2;

/**
 * Поля листа по умолчанию — как в печатной форме ПП (12,7 мм).
 *
 * Совпадают с `@page { margin: 12.7mm }` в печатной форме: разбивка считается
 * по той же полосе, что и лист.
 */
export const PRODUCTION_PROGRAM_DEFAULT_MARGIN_MM = 12.7;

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

/** Блок группы на странице: часть строк договора. */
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

/** Лист плана: какие блоки на нём. */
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

/** Высота строки таблицы: текст + поля ячейки (3 px сверху и снизу) + рамка. */
export function productionProgramRowHeightMm(fontSizePt: number): number {
  return lineHeightMm(fontSizePt) + 2 * 3 * MM_PER_PX + 1 * MM_PER_PX;
}

/** Высота шапки группы: текст + поля ячейки (4 px) + рамка. */
export function productionProgramGroupHeaderHeightMm(fontSizePt: number): number {
  return lineHeightMm(fontSizePt) + 2 * 4 * MM_PER_PX + 1 * MM_PER_PX;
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
  // Гриф «УТВЕРЖДАЮ»: три строки + отбивки (20 px + 14 px) и рамка под ФИО.
  const approver = 3 * h + 34 * MM_PER_PX + 1 * MM_PER_PX;
  // Подпись цеха, название и период + их отбивки.
  const rest = h + title + h + 16 * MM_PER_PX;
  return approver + rest + 8 * MM_PER_PX;
}

/**
 * Высота шапки ПРОДОЛЖЕНИЯ (название и период) — на всех листах, кроме первого.
 */
export function productionProgramContinuationHeaderHeightMm(headerFontSizePt: number): number {
  const h = lineHeightMm(headerFontSizePt);
  const title = lineHeightMm(headerFontSizePt + 2);
  return title + h + 16 * MM_PER_PX;
}

/**
 * Высота блока подписей.
 *
 * Подписи идут в два столбца (владелец 10.11.2026), значит места занимает
 * вдвое меньше, чем подписей: высота считается по ПАРАМ подписей.
 */
export function productionProgramSignaturesHeightMm(signatureFontSizePt: number): number {
  const h = lineHeightMm(signatureFontSizePt);
  // Подпись: строка должности, отбивка 22 px до линии, строка ФИО, поле снизу 10 px.
  const perSignature = 2 * h + 22 * MM_PER_PX + 10 * MM_PER_PX + 1 * MM_PER_PX;
  return perSignature + 14 * MM_PER_PX;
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
  const contentHeightMm = Math.max(10, PRODUCTION_PROGRAM_PAGE_HEIGHT_MM - 2 * marginMm);
  const rowMm = productionProgramRowHeightMm(options.tableFontSize);
  const groupHeaderMm = productionProgramGroupHeaderHeightMm(options.tableFontSize);
  const signaturesMm = productionProgramSignaturesHeightMm(options.signatureFontSize);

  const pages: ProductionProgramPage[] = [];
  let current: ProductionProgramPage = { index: 1, groups: [], signatures: false, rowCount: 0 };
  // На первом листе — полная шапка (гриф утверждения, цех, название, период),
  // на следующих — только название и период.
  let remainingMm = contentHeightMm - productionProgramHeaderHeightMm(options.headerFontSize);

  const finishPage = () => {
    pages.push(current);
    current = { index: pages.length + 1, groups: [], signatures: false, rowCount: 0 };
    remainingMm = contentHeightMm - productionProgramContinuationHeaderHeightMm(options.headerFontSize);
  };

  for (const [groupIndex, group] of (model.groups ?? []).entries()) {
    const total = group.rows.length;
    if (total === 0) continue;
    let offset = 0;
    while (offset < total) {
      const headMm = offset === 0 ? groupHeaderMm : 0;
      const fits = Math.floor((remainingMm - headMm) / rowMm);
      let take = Math.min(total - offset, Math.max(0, fits));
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
      remainingMm -= headMm + take * rowMm;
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
