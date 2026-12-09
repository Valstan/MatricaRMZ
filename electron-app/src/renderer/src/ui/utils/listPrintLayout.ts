/**
 * Раскладка печати списка: сколько колонок влезает на лист, каким кеглем и в какой
 * ориентации. Считается ДО печати, потому что браузерная раскладка `auto` решает ту же
 * задачу по-своему — и решает плохо: широкий список вылезает за правый край листа, а
 * обрезанные колонки оператор не видит вовсе.
 *
 * `table-layout: fixed` + ширины из `<colgroup>` делают результат предсказуемым: сумма
 * ширин равна печатной области, поэтому «уехать за край» физически нечему. Цена —
 * колонку, которой не хватило места, приходится называть оператору вслух; за это
 * отвечает `clippedLabels` (не поместилась даже шапка) и `truncatedLabels` (значение
 * не влезло целиком и будет обрезано многоточием).
 *
 * Кегль считается ПО РОЛЯМ (промт КАРМАНА #271): строки данных, шапки столбцов и
 * колонка «№» могут иметь разный размер и начертание — настройка приходит из общей
 * типографики печати (`shared/src/domain/printTypography.ts`).
 */
import {
  DEFAULT_PRINT_TYPOGRAPHY,
  PRINT_FONT_WEIGHT_WIDTH_FACTOR,
  PRINT_MARGIN_MM,
  PRINT_TYPOGRAPHY_AUTO_FALLBACK_PT,
  fitColumnWidthsToWidth,
  type PrintFontWeight,
  type PrintOrientation,
  type PrintOrientationChoice,
  type PrintTypography,
} from '@matricarmz/shared';

export type { PrintOrientation, PrintOrientationChoice };
export { PRINT_MARGIN_MM } from '@matricarmz/shared';

export type PrintColumnSpec = {
  /** Идентификатор колонки — по нему шаблон находит колонку и её ширину. */
  id?: string;
  /** Заголовок колонки: по его самому длинному слову считается минимум ширины. */
  label: string;
  /** Самое длинное значение колонки в символах (0 — значений нет). */
  valueChars: number;
  /**
   * Значение в колонке РАЗРЕШЕНО переносить.
   *
   * По умолчанию переноса нет: строка должна помещаться на листе целиком, в одну строку.
   * Перенос разрешают явно и только там, где он нужен (длинное примечание, описание).
   */
  allowWrap?: boolean;
  /**
   * Ширина колонки, ЗАДАННАЯ ОПЕРАТОРОМ (из шаблона печатной формы), мм.
   *
   * Задана — раскладка уступает оператору: ширина такая, какую он вывел мышью, даже
   * если содержимое в неё не влезает (тогда колонка попадёт в «обрезанные» и
   * оператор увидит это в списке). Не задана — ширину считает раскладка, как раньше.
   *
   * Это и есть «универсальный редактор»: правило одно для всех форм, а то, что
   * ширины из шаблона едут в печать, — в одном месте (`applyPrintTemplateColumns`).
   */
  widthMm?: number;
};

/** Колонки-номера на листе: сквозная «№» и «№ в группе». */
export type PrintNumberColumns = { number: boolean; groupNumber: boolean };

export type PrintLayoutPlan = {
  orientation: PrintOrientation;
  /** Кегль строк данных, pt. */
  fontSizePt: number;
  /** Кегль шапок столбцов, pt. */
  columnHeaderFontSizePt: number;
  /** Кегль шапки документа, pt. */
  docHeaderFontSizePt: number;
  /** Кегль колонки «№», pt. */
  rowNumberFontSizePt: number;
  /** Кегль подвала, pt. */
  footerFontSizePt: number;
  /** Ширины колонок в мм — по одной на колонку таблицы, в порядке печати. */
  widthsMm: number[];
  /** Колонки, которым не хватило места даже на шапку. */
  clippedLabels: string[];
  /** Колонки, значение которых не поместилось целиком (на листе будет многоточие). */
  truncatedLabels: string[];
  /**
   * На сколько миллиметров ширины НЕ помещаются в полосу набора, мм.
   *
   * Появляется, когда оператор задал ширины колонок сам (из шаблона) и они не
   * влезают: на бумаге таблица уедет под обрез. Ноль — всё помещается.
   */
  overflowMm: number;
  /** Ширина таблицы в мм — ровно печатная область листа. */
  tableWidthMm: number;
  /** Поля листа, мм. */
  marginMm: number;
};

/** Колонка «№» — минимум: номер не длиннее пяти знаков даже в большом списке. */
export const ROW_NUMBER_COLUMN_MM = 8;
export const PRINT_FONT_STEPS = [12, 10, 9, 8] as const;

const PAGE_WIDTH_MM: Record<PrintOrientation, number> = { portrait: 210, landscape: 297 };
const PAGE_HEIGHT_MM: Record<PrintOrientation, number> = { portrait: 297, landscape: 210 };
/**
 * Средняя ширина знака ≈ 0.5em; в мм при кегле pt: pt × 0.3528 × 0.5. Замер вживую
 * (canvas, Segoe UI, смоук 19.10.2026): обычный текст — 0.167…0.203, в среднем 0.184;
 * берём 0.19 — с запасом на цифры и латиницу в верхнем регистре («TEST-BRAND» — 0.203).
 */
const CHAR_MM_PER_PT = 0.19;
/** Горизонтальные отступы ячейки (6px 8px) плюс запас на границу. */
const CELL_PADDING_MM = 4.4;
const MIN_COLUMN_MM = 6;
const MAX_COLUMN_MM = 90;
/** Длиннее значения в расчёт не берём: такая ячейка всё равно обрежется многоточием. */
const MAX_VALUE_CHARS = 45;
/** Минимум по заголовку: самое длинное слово должно влезть, иначе шапка нечитаема. */
const MAX_LABEL_WORD_CHARS = 14;
/** Сколько знаков в номере строки, пока оператор не задал иначе. */
const DEFAULT_NUMBER_CHARS = 3;

export function printableWidthMm(orientation: PrintOrientation, marginMm: number = PRINT_MARGIN_MM): number {
  return PAGE_WIDTH_MM[orientation] - 2 * marginMm;
}

export function printableHeightMm(orientation: PrintOrientation, marginMm: number = PRINT_MARGIN_MM): number {
  return PAGE_HEIGHT_MM[orientation] - 2 * marginMm;
}

function longestWord(label: string): number {
  return String(label ?? '')
    .split(/\s+/)
    .reduce((max, word) => Math.max(max, word.length), 0);
}

/** Ширина по значениям колонки: сколько знаков бывает в самой длинной ячейке. */
function valueMm(spec: PrintColumnSpec, pt: number, factor: number): number {
  const chars = Math.max(3, Math.min(MAX_VALUE_CHARS, spec.valueChars));
  return chars * pt * CHAR_MM_PER_PT * factor + CELL_PADDING_MM;
}

/** Ширина по самому длинному слову заголовка. */
function headerMm(spec: PrintColumnSpec, pt: number, maxChars: number, factor: number): number {
  const chars = Math.max(3, Math.min(maxChars, longestWord(spec.label)));
  return chars * pt * CHAR_MM_PER_PT * factor + CELL_PADDING_MM;
}

/**
 * Желаемая ширина колонки.
 *
 * Обычная колонка обязана вместить своё самое длинное значение ЦЕЛИКОМ (строка не
 * переносится) и самое длинное слово шапки. Колонка с разрешённым переносом может
 * быть уже: значение ляжет в несколько строк, поэтому берём половину его ширины.
 */
function desiredMm(spec: PrintColumnSpec, rowPt: number, headerPt: number, rowFactor: number, headerFactor: number): number {
  const value = valueMm(spec, rowPt, rowFactor);
  const header = headerMm(spec, headerPt, MAX_LABEL_WORD_CHARS, headerFactor);
  const base = spec.allowWrap ? Math.max(header, value / 2) : Math.max(value, header);
  return Math.min(MAX_COLUMN_MM, base);
}

function minimumMm(
  spec: PrintColumnSpec,
  headerPt: number,
  headerFactor: number,
  desired: number,
): number {
  return Math.min(desired, headerMm(spec, headerPt, 12, headerFactor));
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

/**
 * Вниз, а не к ближайшему: ширины округляются порознь, и «ближайшее» на восьми колонках
 * даёт лишние полмиллиметра — ровно то, из-за чего правый край снова уезжает.
 */
function roundWidths(widths: readonly number[]): number[] {
  return widths.map((w) => Math.floor(w * 10) / 10);
}

/** После округления сумма может вылезти за лист на десятые — возвращаем её в границы. */
function fitToWidth(widths: readonly number[], availableMm: number): number[] {
  const excess = sum(widths) - availableMm;
  if (excess <= 0.05) return [...widths];
  const reducible = widths.map((w) => Math.max(0, w - MIN_COLUMN_MM));
  const totalReducible = sum(reducible);
  if (totalReducible <= 0) return [...widths];
  return widths.map((w, i) => w - (excess * (reducible[i] ?? 0)) / totalReducible);
}

/** Размеры ролей, по которым считается одна конкретная раскладка. */
type RoleSizes = {
  rowPt: number;
  headerPt: number;
  numberPt: number;
  rowFactor: number;
  headerFactor: number;
  numberFactor: number;
};

function weightFactor(weight: PrintFontWeight): number {
  return PRINT_FONT_WEIGHT_WIDTH_FACTOR[weight];
}

/**
 * Разложить колонки по доступной ширине.
 *
 * Распределение — общее ядро (`shared/src/domain/listColumnWidths.ts`), то же, что
 * на экране: ширина колонки — по её содержимому, сумма ширин ≤ ширины контейнера
 * (листа), и при нехватке места ужимаются в первую очередь те, кто готов уступить.
 * Единицы свои (мм вместо ch), правило одно — иначе «предпросмотр vs печать»
 * разошлись бы (исходная жалоба владельца 09.12.2026).
 *
 * Отличия печати от экрана: свободное место не раздаётся (лист печатается как
 * есть), а если даже по минимумам не влезает — всё сжимается пропорционально,
 * и урезанные колонки называются вслух (на экране в такой редкий случай
 * остаётся горизонтальная прокрутка, на бумаге прокрутки нет).
 */
function fitColumnsCore(
  columns: readonly PrintColumnSpec[],
  sizes: RoleSizes,
  availableMm: number,
): { widths: number[]; clippedLabels: string[]; truncatedLabels: string[] } {
  const desired = columns.map((c) =>
    desiredMm(c, sizes.rowPt, sizes.headerPt, sizes.rowFactor, sizes.headerFactor),
  );
  const minimum = columns.map((c, i) => minimumMm(c, sizes.headerPt, sizes.headerFactor, desired[i] ?? 0));

  // Ядро распределения: natural — желаемая ширина по содержимому, min — минимум по
  // заголовку (его самое длинное слово должно влезть, иначе шапка нечитаема),
  // max — потолок колонки. Eagerness 1 — на бумаге все колонки равны в готовности
  // уступить место; приоритет раздачи свободного места не нужен: лист печатается как есть.
  const plan = fitColumnWidthsToWidth(
    columns.map((_, i) => ({
      index: i + 1,
      natural: desired[i] ?? 0,
      min: minimum[i] ?? 0,
      max: MAX_COLUMN_MM,
      eagerness: 1,
    })),
    availableMm,
    // Лист печатается как есть: свободное место не раздаётся, колонки не растягиваются
    // ради ровной сетки — иначе бумага и экран считались бы по-разному.
    { distributeSurplus: false },
  );

  const widths = Object.values(plan.widths).map((w) => w);
  if (!plan.overflow) {
    return { widths, clippedLabels: [], truncatedLabels: truncatedBy(columns, widths, sizes) };
  }

  // Даже минимумы не влезли — сжимаем всё пропорционально, чтобы лист не вышел за край,
  // и называем вслух колонки, которым места не хватило.
  const scale = availableMm / sum(minimum);
  const scaled = minimum.map((m) => Math.max(MIN_COLUMN_MM, m * scale));
  const scaledSum = sum(scaled);
  const fitted = scaledSum > availableMm ? scaled.map((w) => (w * availableMm) / scaledSum) : scaled;
  const clippedLabels = columns
    .map((c, i) => ({ label: c.label, width: fitted[i] ?? 0, minimum: minimum[i] ?? 0 }))
    .filter((column) => column.width + 0.01 < column.minimum)
    .map((column) => column.label);
  return { widths: fitted, clippedLabels, truncatedLabels: truncatedBy(columns, fitted, sizes) };
}

/**
 * Разложить колонки по доступной ширине, УЧИТЫВАЯ ширины, заданные оператором.
 *
 * Ширина оператора (из шаблона) — главная: раскладка не может её тихо урезать,
 * иначе «перетащил мышью — а на бумаге опять не то». Остальные колонки получают
 * оставшееся место по обычному правилу.
 *
 * Если заданные ширины в полосу не помещаются — честно возвращаем `overflowMm`:
 * на бумаге таблица уедет под обрез, и оператор должен это увидеть ДО печати.
 */
function fitColumns(
  columns: readonly PrintColumnSpec[],
  sizes: RoleSizes,
  availableMm: number,
): { widths: number[]; clippedLabels: string[]; truncatedLabels: string[]; overflowMm: number; hasManual: boolean } {
  const manualIndexes: number[] = [];
  columns.forEach((c, i) => {
    if (typeof c.widthMm === 'number' && Number.isFinite(c.widthMm) && c.widthMm > 0) manualIndexes.push(i);
  });

  if (manualIndexes.length === 0) {
    const fit = fitColumnsCore(columns, sizes, availableMm);
    return { ...fit, overflowMm: 0, hasManual: false };
  }

  const manualSet = new Set(manualIndexes);
  const autoIndexes = columns.map((_, i) => i).filter((i) => !manualSet.has(i));
  const manualTotal = manualIndexes.reduce((sum, i) => sum + (columns[i]!.widthMm ?? 0), 0);
  const autoAvailableMm = Math.max(0, availableMm - manualTotal);
  const autoSpecs = autoIndexes.map((i) => columns[i]!);
  const autoFit = fitColumnsCore(autoSpecs, sizes, autoAvailableMm);
  // Остаток места (если колонки-автоматики не забрали всё) раздаём им же — таблица
  // должна занимать всю полосу набора, иначе справа останется пустое поле.
  const autoWidths = [...autoFit.widths];
  const autoSum = sum(autoWidths);
  if (autoWidths.length > 0 && autoSum < autoAvailableMm - 0.01) {
    const extra = autoAvailableMm - autoSum;
    autoWidths.forEach((w, i) => {
      autoWidths[i] = w + (extra * w) / autoSum;
    });
  }

  const widths = new Array<number>(columns.length).fill(0);
  manualIndexes.forEach((i) => {
    widths[i] = columns[i]!.widthMm ?? 0;
  });
  autoIndexes.forEach((i, k) => {
    widths[i] = autoWidths[k] ?? 0;
  });

  const total = sum(widths);
  return {
    widths,
    clippedLabels: autoFit.clippedLabels,
    truncatedLabels: truncatedBy(columns, widths, sizes),
    overflowMm: Math.max(0, Math.round((total - availableMm) * 100) / 100),
    hasManual: true,
  };
}
/**
 * Колонки, значение которых не влезло целиком: на листе будет многоточие.
 *
 * Их надо назвать вслух — иначе оператор увидит «двигатель 1234…» и не поймёт, что
 * данные обрезаны. Колонки с разрешённым переносом сюда не попадают: там значение
 * переносится, а не теряется.
 */
function truncatedBy(
  columns: readonly PrintColumnSpec[],
  widths: readonly number[],
  sizes: RoleSizes,
): string[] {
  return columns
    .map((c, i) => ({
      label: c.label,
      allowWrap: c.allowWrap === true,
      width: widths[i] ?? 0,
      need: valueMm(c, sizes.rowPt, sizes.rowFactor),
    }))
    .filter((column) => !column.allowWrap && column.width + 0.01 < column.need)
    .map((column) => column.label);
}

/** Ширина колонки-номера: под своё начертание и число знаков номера. */
function numberColumnWidthMm(chars: number, pt: number, factor: number): number {
  const text = Math.max(1, Math.min(6, chars)) * pt * CHAR_MM_PER_PT * factor + CELL_PADDING_MM;
  return Math.max(ROW_NUMBER_COLUMN_MM, Math.floor(text * 10) / 10);
}

/** Ширина колонки «№ в группе»: и заголовок, и номер должны поместиться. */
function groupNumberColumnWidthMm(pt: number, factor: number): number {
  const spec: PrintColumnSpec = { label: '№ в группе', valueChars: 5 };
  return Math.floor(
    Math.max(valueMm(spec, pt, factor), headerMm(spec, pt, MAX_LABEL_WORD_CHARS, factor)) * 10,
  ) / 10;
}

function planFor(
  orientation: PrintOrientation,
  columns: readonly PrintColumnSpec[],
  sizes: RoleSizes,
  args: {
    marginMm: number;
    numberColumns: PrintNumberColumns;
    numberChars: number;
    docHeaderFontSizePt: number;
    footerFontSizePt: number;
    /** Ширины колонок-номеров, заданные оператором (из шаблона), мм. */
    numberWidths?: { number?: number; groupNumber?: number };
  },
): PrintLayoutPlan {
  const tableWidthMm = printableWidthMm(orientation, args.marginMm);
  const numberWidths = [
    ...(args.numberColumns.number
      ? [
          args.numberWidths?.number ??
            numberColumnWidthMm(args.numberChars, sizes.numberPt, sizes.numberFactor),
        ]
      : []),
    ...(args.numberColumns.groupNumber
      ? [args.numberWidths?.groupNumber ?? groupNumberColumnWidthMm(sizes.numberPt, sizes.numberFactor)]
      : []),
  ];
  const availableMm = tableWidthMm - sum(numberWidths);
  const fit = fitColumns(columns, sizes, availableMm);
  // Ширины, заданные оператором, не ужимаем: он вывел их мышью — значит, так и должно
  // быть на бумаге (а если не влезает — об этом говорит `overflowMm`).
  const fieldWidths = fit.hasManual ? fit.widths : roundWidths(fitToWidth(fit.widths, availableMm));
  return {
    orientation,
    fontSizePt: sizes.rowPt,
    columnHeaderFontSizePt: sizes.headerPt,
    docHeaderFontSizePt: args.docHeaderFontSizePt,
    rowNumberFontSizePt: sizes.numberPt,
    footerFontSizePt: args.footerFontSizePt,
    widthsMm: [...numberWidths, ...fieldWidths],
    clippedLabels: fit.clippedLabels,
    truncatedLabels: fit.truncatedLabels,
    overflowMm: fit.overflowMm,
    tableWidthMm,
    marginMm: args.marginMm,
  };
}
/** Лучший план среди fitting: самый крупный кегль (шапка и строки крупнее — читаемее). */
function bestFitting(plans: readonly PrintLayoutPlan[]): PrintLayoutPlan | null {
  const fitting = plans.filter((plan) => plan.clippedLabels.length === 0);
  if (fitting.length === 0) return null;
  return fitting.reduce((best, plan) => (plan.fontSizePt > best.fontSizePt ? plan : best));
}

/**
 * Лучший план, в котором ЗНАЧЕНИЯ помещаются целиком (ничего не обрезано).
 *
 * Это предпочтительный выбор: кегль уменьшается, чтобы значения влезли, — а не
 * раскладка берёт крупный кегль и потом жмёт колонки, обрезая содержимое многоточием.
 * Владелец просил ровно этого: «значения помещаются» (промт КАРМАНА #271).
 */
function bestClean(plans: readonly PrintLayoutPlan[]): PrintLayoutPlan | null {
  const clean = plans.filter((plan) => plan.clippedLabels.length === 0 && plan.truncatedLabels.length === 0);
  if (clean.length === 0) return null;
  return clean.reduce((best, plan) => (plan.fontSizePt > best.fontSizePt ? plan : best));
}

/**
 * Подбор ориентации и кегля.
 *
 * Правило «авто» (промт КАРМАНА #271): **широкая форма печатается альбомно**.
 * Узкая — та, что влезает в книжный лист крупным кеглем: она остаётся книжной, иначе
 * лист с half-empty. Широкая — та, что в книжном листе требует ужать кегль: её выгодно
 * повернуть, и на альбомном листе кегль выходит крупнее, а лист используется целиком.
 *
 * `fontSizePt` прибивает кегль строк: так переключатель кегля в окне предпросмотра
 * пересчитывает ширины той же раскладкой, а не оставляет колонки от прежнего размера.
 */
export function planListPrintLayout(opts: {
  columns: readonly PrintColumnSpec[];
  /** Колонки-номера на листе (по умолчанию — сквозная «№», как печатали все списки). */
  numberColumns?: PrintNumberColumns;
  /** Сколько знаков в номере строки — по нему считается ширина колонки «№». */
  numberChars?: number;
  /**
   * Ширины колонок-номеров, заданные оператором (из шаблона печатной формы), мм.
   *
   * Нужны для редактора ширин: колонка «№» — та, на которой оператор чаще всего
   * видит «цифры превратились в многоточие», и подвинуть её он должен сам.
   */
  numberWidths?: { number?: number; groupNumber?: number };
  orientation?: PrintOrientationChoice;
  /** Зафиксированный кегль строк, pt (переключатель окна предпросмотра). */
  fontSizePt?: number;
  /** Типографика печати: кегль и начертание по ролям, ориентация, поля. */
  typography?: PrintTypography;
}): PrintLayoutPlan {
  const typography = opts.typography ?? DEFAULT_PRINT_TYPOGRAPHY;
  const marginMm = typography.marginMm;
  const choice = opts.orientation ?? typography.orientation;
  const numberColumns = opts.numberColumns ?? { number: true, groupNumber: false };
  const numberChars = Math.max(1, Math.trunc(opts.numberChars ?? DEFAULT_NUMBER_CHARS));

  const rowFactor = weightFactor(typography.roles.row.fontWeight);
  const headerFactor = weightFactor(typography.roles.columnHeader.fontWeight);
  const numberFactor = weightFactor(typography.roles.rowNumber.fontWeight);

  // Зафиксированный кегль: из настроек типографики или из переключателя окна предпросмотра.
  const pinnedRowPt = opts.fontSizePt ?? typography.roles.row.fontSizePt ?? null;
  const pinnedHeaderPt = typography.roles.columnHeader.fontSizePt ?? null;
  const pinnedNumberPt = typography.roles.rowNumber.fontSizePt ?? null;

  const rowSizes: number[] = pinnedRowPt != null ? [pinnedRowPt] : [...PRINT_FONT_STEPS];

  const sizesFor = (rowPt: number): RoleSizes => ({
    rowPt,
    headerPt: pinnedHeaderPt ?? rowPt,
    numberPt: pinnedNumberPt ?? rowPt,
    rowFactor,
    headerFactor,
    numberFactor,
  });

  const planArgs = {
    marginMm,
    numberColumns,
    numberChars,
    docHeaderFontSizePt: typography.roles.docHeader.fontSizePt ?? PRINT_TYPOGRAPHY_AUTO_FALLBACK_PT.docHeader,
    footerFontSizePt: typography.roles.footer.fontSizePt ?? PRINT_TYPOGRAPHY_AUTO_FALLBACK_PT.footer,
    ...(opts.numberWidths ? { numberWidths: opts.numberWidths } : {}),
  };
  const orientations: PrintOrientation[] = choice === 'auto' ? ['portrait', 'landscape'] : [choice];
  const candidates = orientations.flatMap((orientation) =>
    rowSizes.map((rowPt) => planFor(orientation, opts.columns, sizesFor(rowPt), planArgs)),
  );
  const largestRowPt = Math.max(...rowSizes);
  const inOrientation = (orientation: PrintOrientation) =>
    candidates.filter((plan) => plan.orientation === orientation);

  if (choice !== 'auto') {
    const plans = inOrientation(choice);
    // Сначала — кегль, при котором значения помещаются целиком; потом — тот, при котором
    // помещаются хотя бы шапки (значения будут обрезаны, и мы скажем об этом вслух).
    return (
      bestClean(plans) ??
      bestFitting(plans) ??
      fallbackPlan(candidates)
    );
  }

  const portraitPlans = inOrientation('portrait');
  const landscapePlans = inOrientation('landscape');

  // Узкая форма: в книжном листе помещается крупным кеглем — печатаем книжно.
  const narrowPortrait = bestClean(portraitPlans.filter((plan) => plan.fontSizePt === largestRowPt));
  if (narrowPortrait) return narrowPortrait;

  // Широкая форма: книжный лист требует ужать кегль — поворачиваем лист, и на нём ищем
  // самый крупный кегль, при котором значения ещё помещаются.
  return (
    bestClean(landscapePlans) ??
    bestFitting(landscapePlans) ??
    bestFitting(portraitPlans) ??
    fallbackPlan(candidates)
  );
}

/**
 * Ни один вариант не влез: показываем самый мелкий кегль (при равных потерях он покажет
 * больше знаков), а при равном кегле — альбомный лист: колонки шире, читать легче.
 */
function fallbackPlan(candidates: readonly PrintLayoutPlan[]): PrintLayoutPlan {
  return candidates.reduce((best, plan) => {
    if (plan.clippedLabels.length !== best.clippedLabels.length) {
      return plan.clippedLabels.length < best.clippedLabels.length ? plan : best;
    }
    if (plan.truncatedLabels.length !== best.truncatedLabels.length) {
      return plan.truncatedLabels.length < best.truncatedLabels.length ? plan : best;
    }
    if (plan.fontSizePt !== best.fontSizePt) return plan.fontSizePt < best.fontSizePt ? plan : best;
    return plan.orientation === 'landscape' ? plan : best;
  });
}
