/**
 * Типографика печати: кегль и начертание ПО РОЛЯМ, плюс ориентация и поля листа.
 *
 * Зачем контракт в shared, а не в renderer: настройка — это ДАННЫЕ (что печатать и как),
 * а не код страницы. Её читает клиент (окно предпросмотра, редактор печатной формы),
 * проверяет сервер (шаблон приезжает в `layoutJson`) и переиспользуют все печатные формы
 * программы — от списка двигателей до бирки. Одна копия контракта не даёт им разойтись:
 * раньше кегль жил в раскладке списка, а в предпросмотре был ручной переключатель на
 * один заход, и «настройка печати» не существовала вовсе.
 *
 * Роли — те, что оператор различает глазами на листе:
 *
 *  - `docHeader`    — шапка документа: заголовок и строки отбора;
 *  - `columnHeader` — шапки столбцов (подписи над колонками);
 *  - `row`          — строки данных (двигатели, контракты, реквизиты);
 *  - `rowNumber`    — колонка «№»;
 *  - `footer`       — подвал: подписи, кто и когда печатал.
 *
 * Кегль роли — `null` означает «по ширине»: размер подбирает раскладка листа так, чтобы
 * содержимое влезло. Ручной кегль может не влезть — тогда раскладка честно называет
 * обрезанные колонки (`clippedLabels`), а не молча ломает лист.
 */

/** Роль на листе: за что отвечает свой кусок типографики. */
export type PrintTypographyRole =
  | 'docHeader'
  | 'columnHeader'
  | 'row'
  | 'rowNumber'
  | 'footer';

/** Все роли — в одном месте, чтобы редактор и раскладка брали один и тот же список. */
export const PRINT_TYPOGRAPHY_ROLES: readonly PrintTypographyRole[] = [
  'docHeader',
  'columnHeader',
  'row',
  'rowNumber',
  'footer',
];

/** Название роли глазами оператора. */
export const PRINT_TYPOGRAPHY_ROLE_TITLES: Record<PrintTypographyRole, string> = {
  docHeader: 'Шапка документа',
  columnHeader: 'Шапки столбцов',
  row: 'Строки данных',
  rowNumber: 'Колонка «№»',
  footer: 'Подвал (подписи)',
};

/** Подсказка к роли — что именно ей настраивается. */
export const PRINT_TYPOGRAPHY_ROLE_HINTS: Record<PrintTypographyRole, string> = {
  docHeader: 'Заголовок документа и строки отбора',
  columnHeader: 'Подписи над колонками таблицы',
  row: 'Сами строки: двигатели, контракты, реквизиты',
  rowNumber: 'Колонка с порядковым номером строки',
  footer: 'Подписи, кто и когда печатал',
};

/** Начертание: обычный, полужирный, жирный. */
export type PrintFontWeight = 'normal' | 'medium' | 'bold';

export const PRINT_FONT_WEIGHTS: readonly PrintFontWeight[] = ['normal', 'medium', 'bold'];

export const PRINT_FONT_WEIGHT_TITLES: Record<PrintFontWeight, string> = {
  normal: 'Обычный',
  medium: 'Полужирный',
  bold: 'Жирный',
};

/** CSS-значение начертания (`font-weight`). */
export const PRINT_FONT_WEIGHT_CSS: Record<PrintFontWeight, string> = {
  normal: '400',
  medium: '600',
  bold: '700',
};

/**
 * Насколько начертание шире обычного — из живого замера (смоук 19.10.2026, Segoe UI):
 * обычный текст — 0.184 знака в среднем, жирный — 0.205, худшее слово «Номер» — 0.234.
 * 0.234 / 0.19 ≈ 1.23. Полужирный (600) — между ними.
 */
export const PRINT_FONT_WEIGHT_WIDTH_FACTOR: Record<PrintFontWeight, number> = {
  normal: 1,
  medium: 1.11,
  bold: 1.23,
};

/** Начертание роли: кегль (pt) и вес. `fontSizePt: null` — «по ширине». */
export type PrintRoleStyle = {
  /** Кегль роли в pt; `null` — размер подбирает раскладка листа. */
  fontSizePt: number | null;
  fontWeight: PrintFontWeight;
};

/** Ориентация листа: `auto` — правило раскладки (широкие формы — альбомные). */
export type PrintOrientation = 'portrait' | 'landscape';
export type PrintOrientationChoice = 'auto' | PrintOrientation;

/**
 * Служебный вид объекта для общих настроек печати программы.
 *
 * Настройки печати хранятся ТАМ ЖЕ, где шаблоны форм (таблица `print_templates`), но
 * отдельной строкой с этим ключом: так они едут за оператором на любую машину, делят
 * права с шаблонами (личную правит оператор, общую — как справочник) и не требуют
 * новой таблицы и миграции. Структура блоков у каждой формы своя — общая у них только
 * типографика.
 */
export const PRINT_SETTINGS_ENTITY_KEY = '__print_settings__';

/** Название общих настроек печати в списке шаблонов. */
export const PRINT_SETTINGS_TEMPLATE_NAME = 'Настройки печати';

export const PRINT_ORIENTATION_CHOICES: readonly PrintOrientationChoice[] = ['auto', 'portrait', 'landscape'];

export const PRINT_ORIENTATION_TITLES: Record<PrintOrientationChoice, string> = {
  auto: 'По ширине (широкое — альбомно)',
  portrait: 'Книжная',
  landscape: 'Альбомная',
};

/** Типографика целиком: ориентация, поля и стили всех ролей. */
export type PrintTypography = {
  orientation: PrintOrientationChoice;
  /** Поля листа, мм. */
  marginMm: number;
  roles: Record<PrintTypographyRole, PrintRoleStyle>;
};

/**
 * Часть типографики — то, что можно задать частично (в шаблоне формы задают одно поле,
 * остальное остаётся от общих настроек печати). Разбор хранится именно в таком виде:
 * заполнять пробелы дефолтами при разборе нельзя — иначе шаблон формы обнулил бы
 * настройку, сделанную оператором один раз для всей программы.
 */
export type PrintTypographyPatch = {
  orientation?: PrintOrientationChoice;
  marginMm?: number;
  roles?: Partial<Record<PrintTypographyRole, Partial<PrintRoleStyle>>>;
};

/** Границы кегля: меньше — нечитаемо, больше — не помещается в колонку. */
export const PRINT_FONT_SIZE_PT_MIN = 6;
export const PRINT_FONT_SIZE_PT_MAX = 24;

/** Поля листа, мм: 12 — то, что было до сих пор. */
export const PRINT_MARGIN_MM = 12;
export const PRINT_MARGIN_MM_MIN = 5;
export const PRINT_MARGIN_MM_MAX = 25;

/**
 * Кегль, который подставляется роли, если она «по ширине» и не участвует в подборе
 * (шапка документа и подвал — они не в колонках таблицы).
 */
export const PRINT_TYPOGRAPHY_AUTO_FALLBACK_PT: Record<PrintTypographyRole, number> = {
  docHeader: 16,
  columnHeader: 12,
  row: 12,
  rowNumber: 12,
  footer: 9,
};

/** Настройки по умолчанию: текущий вид печати программы, но уже по ролям. */
export const DEFAULT_PRINT_TYPOGRAPHY: PrintTypography = {
  orientation: 'auto',
  marginMm: 12,
  roles: {
    docHeader: { fontSizePt: 16, fontWeight: 'bold' },
    columnHeader: { fontSizePt: null, fontWeight: 'bold' },
    row: { fontSizePt: null, fontWeight: 'normal' },
    rowNumber: { fontSizePt: null, fontWeight: 'normal' },
    footer: { fontSizePt: 9, fontWeight: 'normal' },
  },
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function clampFontSize(value: unknown): number | null | undefined {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const rounded = Math.round(value * 10) / 10;
  return Math.min(PRINT_FONT_SIZE_PT_MAX, Math.max(PRINT_FONT_SIZE_PT_MIN, rounded));
}

function parseWeight(value: unknown): PrintFontWeight | undefined {
  return typeof value === 'string' && (PRINT_FONT_WEIGHTS as readonly string[]).includes(value)
    ? (value as PrintFontWeight)
    : undefined;
}

/**
 * Разбор сохранённой типографики: битое значение — «не задано», а не падение.
 * Возвращается ПАТЧ: в нём только то, что реально задано.
 */
export function parsePrintTypographyPatch(raw: unknown): PrintTypographyPatch {
  if (!isPlainObject(raw)) return {};
  const patch: PrintTypographyPatch = {};

  const orientation = raw.orientation;
  if (
    typeof orientation === 'string' &&
    (PRINT_ORIENTATION_CHOICES as readonly string[]).includes(orientation)
  ) {
    patch.orientation = orientation as PrintOrientationChoice;
  }

  const marginMm = raw.marginMm;
  if (typeof marginMm === 'number' && Number.isFinite(marginMm)) {
    patch.marginMm = Math.min(PRINT_MARGIN_MM_MAX, Math.max(PRINT_MARGIN_MM_MIN, Math.round(marginMm)));
  }

  const roles = raw.roles;
  if (isPlainObject(roles)) {
    const parsedRoles: PrintTypographyPatch['roles'] = {};
    for (const role of PRINT_TYPOGRAPHY_ROLES) {
      const style = roles[role];
      if (!isPlainObject(style)) continue;
      const size = clampFontSize(style.fontSizePt);
      const weight = parseWeight(style.fontWeight);
      if (size === undefined && weight === undefined) continue;
      parsedRoles[role] = {
        ...(size !== undefined ? { fontSizePt: size } : {}),
        ...(weight !== undefined ? { fontWeight: weight } : {}),
      };
    }
    if (Object.keys(parsedRoles).length > 0) patch.roles = parsedRoles;
  }

  return patch;
}

/**
 * Слияние слоёв типографики: поздний слой перекрывает ранний ПО ПОЛЯМ.
 * `fontSizePt: null` — осмысленное значение («по ширине»), поэтому его нельзя
 * спутать с «не задано».
 */
export function resolvePrintTypography(
  base: PrintTypography = DEFAULT_PRINT_TYPOGRAPHY,
  ...patches: Array<PrintTypographyPatch | null | undefined>
): PrintTypography {
  const roles = { ...base.roles } as Record<PrintTypographyRole, PrintRoleStyle>;
  let orientation = base.orientation;
  let marginMm = base.marginMm;

  for (const patch of patches) {
    if (!patch) continue;
    if (patch.orientation !== undefined) orientation = patch.orientation;
    if (typeof patch.marginMm === 'number') marginMm = patch.marginMm;
    for (const role of PRINT_TYPOGRAPHY_ROLES) {
      const style = patch.roles?.[role];
      if (!style) continue;
      roles[role] = {
        fontSizePt: style.fontSizePt !== undefined ? style.fontSizePt : roles[role].fontSizePt,
        fontWeight: style.fontWeight !== undefined ? style.fontWeight : roles[role].fontWeight,
      };
    }
  }

  return { orientation, marginMm, roles };
}

/**
 * Разница двух типографик — только изменённые поля.
 *
 * Нужна шаблону формы: он должен хранить то, что оператор поменял, а не снимок всей
 * настройки. Иначе форма, сохранённая «просто так», заморозила бы общую настройку
 * печати — и правка, сделанная один раз для всей программы, до неё бы не доехала.
 */
export function diffPrintTypography(base: PrintTypography, next: PrintTypography): PrintTypographyPatch {
  const patch: PrintTypographyPatch = {};
  if (next.orientation !== base.orientation) patch.orientation = next.orientation;
  if (next.marginMm !== base.marginMm) patch.marginMm = next.marginMm;
  const roles: NonNullable<PrintTypographyPatch['roles']> = {};
  for (const role of PRINT_TYPOGRAPHY_ROLES) {
    const before = base.roles[role];
    const after = next.roles[role];
    const style: { fontSizePt?: number | null; fontWeight?: PrintFontWeight } = {};
    if (after.fontSizePt !== before.fontSizePt) style.fontSizePt = after.fontSizePt;
    if (after.fontWeight !== before.fontWeight) style.fontWeight = after.fontWeight;
    if (style.fontSizePt !== undefined || style.fontWeight !== undefined) roles[role] = style;
  }
  if (Object.keys(roles).length > 0) patch.roles = roles;
  return patch;
}

/** Типографика целиком в виде патча — так она хранится в настройках печати. */
export function printTypographyToPatch(typography: PrintTypography): PrintTypographyPatch {
  const roles: NonNullable<PrintTypographyPatch['roles']> = {};
  for (const role of PRINT_TYPOGRAPHY_ROLES) {
    roles[role] = {
      fontSizePt: typography.roles[role].fontSizePt,
      fontWeight: typography.roles[role].fontWeight,
    };
  }
  return { orientation: typography.orientation, marginMm: typography.marginMm, roles };
}

/** Типографика с числами по всем ролям — то, с чем рисует лист. */
export type ResolvedPrintTypography = {
  orientation: PrintOrientationChoice;
  marginMm: number;
  roles: Record<PrintTypographyRole, { fontSizePt: number; fontWeight: PrintFontWeight }>;
};

/**
 * Подставить числа вместо «по ширине».
 *
 * `baseRowSizePt` — размер, который раскладка подобрала для строк данных. Роли таблицы
 * (шапки столбцов, колонка «№») при «по ширине» идут тем же размером: они живут в тех
 * же колонках. Шапка документа и подвал — вне колонок, у них своя замена.
 *
 * `overrides` — размеры, посчитанные раскладкой: они побеждают и настройку, и подбор.
 * Так переключатель кегля в окне предпросмотра меняет размер строк, но не шапки
 * столбцов, если та задана отдельно.
 */
export function resolvePrintTypographySizes(
  typography: PrintTypography,
  baseRowSizePt: number,
  overrides?: Partial<Record<PrintTypographyRole, number>>,
): ResolvedPrintTypography {
  const roles = {} as ResolvedPrintTypography['roles'];
  for (const role of PRINT_TYPOGRAPHY_ROLES) {
    const style = typography.roles[role];
    const fallback = role === 'columnHeader' || role === 'row' || role === 'rowNumber'
      ? baseRowSizePt
      : PRINT_TYPOGRAPHY_AUTO_FALLBACK_PT[role];
    const override = overrides?.[role];
    roles[role] = {
      fontSizePt: override ?? style.fontSizePt ?? fallback,
      fontWeight: style.fontWeight,
    };
  }
  return { orientation: typography.orientation, marginMm: typography.marginMm, roles };
}

/**
 * CSS ролей для листа.
 *
 * Классы — те же, что в печатных формах программы: `.doc-head` (шапка документа),
 * `.doc-filter` (строки отбора), `.doc-meta` (кто и когда печатал), `.doc-footer`
 * (подвал), `table th` (шапки столбцов), `table td` (строки данных),
 * `.print-num` (колонка «№»).
 */
export function printTypographyCss(typography: ResolvedPrintTypography): string {
  const { roles } = typography;
  const weight = (role: PrintTypographyRole) => PRINT_FONT_WEIGHT_CSS[roles[role].fontWeight];
  const size = (role: PrintTypographyRole) => `${roles[role].fontSizePt}pt`;
  return `
    .doc-head h1 { font-size: ${size('docHeader')}; font-weight: ${weight('docHeader')}; }
    .doc-head .doc-filter { font-size: ${size('docHeader')}; font-weight: ${weight('docHeader')}; }
    .doc-meta { font-size: ${size('footer')}; font-weight: ${weight('footer')}; }
    .doc-footer { font-size: ${size('footer')}; font-weight: ${weight('footer')}; }
    table th { font-size: ${size('columnHeader')}; font-weight: ${weight('columnHeader')}; }
    table td { font-size: ${size('row')}; font-weight: ${weight('row')}; }
    table th.print-num, table td.print-num { font-size: ${size('rowNumber')}; font-weight: ${weight('rowNumber')}; }`;
}
