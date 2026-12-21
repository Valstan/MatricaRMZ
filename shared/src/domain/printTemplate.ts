import {
  parsePrintTypographyPatch,
  PRINT_FONT_WEIGHT_CSS,
  PRINT_TYPOGRAPHY_ROLES,
  type PrintTypographyPatch,
  type PrintTypographyRole,
  type ResolvedPrintTypography,
} from './printTypography.js';
import type { PrintOrientation } from './printTypography.js';
import { parsePrintSignatureSlots, type PrintSignatureSlot } from './printSignatures.js';

/**
 * Печатные формы: единая модель шаблона.
 *
 * Зачем модель в shared, а не в renderer: шаблон — это ДАННЫЕ (что печатать), а не
 * код страницы. Клиент их читает, сервер их хранит и проверяет, и одна копия модели
 * не даёт им разойтись. Раньше модель жила только в renderer (`utils/ppePrintTemplate.ts`)
 * и привязывалась к карточке СИЗ; теперь она общая и привязана к виду формы.
 *
 * Устройство шаблона:
 *  - `sections` — блоки формы: `{id, enabled, title}`. Выключенный блок не печатается;
 *  - `columns` — колонки списка: `{id, enabled, order, width}`;
 *  - `headerNote` / `footerNote` — свободный текст в шапке и подвале;
 *  - `images` — картинки на листе: где встаёт (сверху/снизу/слева/справа) и какой ширины;
 *  - `fields` — правила подстановки: какое значение и откуда берётся (объект, подпись по
 *    должности, бригада наряда, свободный текст).
 *
 * Применение шаблона к секциям — чистая функция: порядок и «показывать» остаются
 * от формы, шаблон решает только, что ВЫКЛЮЧИТЬ.
 */

/**
 * Блок печатной формы. Живёт в shared, потому что шаблон (данные) ссылается на
 * блоки формы (структура) — и сервер, проверяющий шаблон, должен знать тот же контракт.
 */
export type PrintSection = {
  id: string;
  title: string;
  html: string;
  checked?: boolean;
  /** Не печатать заголовок секции (<h2>). Чекбокс-переключатель (по title) остаётся. */
  hideTitle?: boolean;
};

/** Куда на листе встаёт картинка шаблона. */
export type PrintImagePlacement = 'top' | 'bottom' | 'left' | 'right';

export const PRINT_IMAGE_PLACEMENTS: readonly PrintImagePlacement[] = ['top', 'bottom', 'left', 'right'];

export const PRINT_IMAGE_PLACEMENT_TITLES: Record<PrintImagePlacement, string> = {
  top: 'Сверху',
  bottom: 'Снизу',
  left: 'Слева',
  right: 'Справа',
};

/** Картинка печатной формы. Вшита в шаблон как data URI — шаблон должен быть самодостаточным. */
export type PrintTemplateImage = {
  id: string;
  /** `data:image/png;base64,…` — картинка целиком внутри шаблона. */
  dataUri: string;
  placement: PrintImagePlacement;
  /** Ширина картинки на листе, мм. */
  widthMm?: number;
  /** Подпись под картинкой. */
  caption?: string;
};

/** Откуда форма берёт значение поля. */
export type PrintFieldSource =
  /** Значение из карточки или списка, к которой открыта форма. */
  | 'object'
  /** Подпись: сотрудник с указанной должностью (и, если нужно, в указанном цехе). */
  | 'signature_role'
  /** Состав бригады, выбранный в наряде. */
  | 'work_order_crew'
  /** Свободный текст — заполняет оператор при создании документа. */
  | 'free_text';

export const PRINT_FIELD_SOURCES: readonly PrintFieldSource[] = [
  'object',
  'signature_role',
  'work_order_crew',
  'free_text',
];

export const PRINT_FIELD_SOURCE_TITLES: Record<PrintFieldSource, string> = {
  object: 'Поле объекта',
  signature_role: 'Подпись по должности',
  work_order_crew: 'Бригада наряда',
  free_text: 'Свободный текст',
};

/**
 * Правило подстановки значения в форму.
 *
 * `requireDepartment` — различает «директор — цех не выбирать» и «подпись начальника
 * цеха — выбрать ещё и номер цеха»: при `true` оператор указывает цех, и подпись
 * подставляется из карточки сотрудника именно этого цеха.
 */
export type PrintTemplateField = {
  id: string;
  /** Подпись поля в форме. */
  label: string;
  source: PrintFieldSource;
  /** Код поля объекта (для `source: 'object'`). */
  objectKey?: string;
  /** Должность подписанта (для `source: 'signature_role'`). */
  role?: string;
  /** Нужен ли выбор цеха (подразделения) для этой подписи. */
  requireDepartment?: boolean;
};

export type PrintTemplateLayout = {
  /** Блоки формы: включён/выключен. Неизвестный id игнорируется. */
  sections?: Array<{ id: string; enabled?: boolean; title?: string }>;
  /** Колонки списка: включён/выключен, порядок и ширина. */
  columns?: Array<{ id: string; enabled?: boolean; order?: number; width?: number }>;
  /**
   * Сортировка списка, под которой форма печалась: поле и направление.
   *
   * Заказ владельца 10.12.2026: «мастер печати должен запоминать… сортировку» и
   * «все параметры нужно передавать». Форма помнит, как её печатали, — иначе
   * сохранённая форма выглядит как пустая: набор колонок есть, а порядка строк нет.
   */
  sort?: { key: string; dir: 'asc' | 'desc' };
  /**
   * Группировка списка, под которой форма печалась («по этапу», «по заказчику»…).
   *
   * Пусто или отсутствует — печатали без группировки.
   */
  groupBy?: string;
  /**
   * Строки листа: включён/выключен.
   *
   * Что именно «строка» — решает форма: у списка это строки данных (двигатели,
   * детали), у наряда — строки работ, у производственной программы — строки плана.
   * Шаблон задаёт только правило «эту строку не печатать»; идентификатор строки
   * даёт форма (у списка — id записи, у ПП — id строки плана).
   */
  rows?: Array<{ id: string; enabled?: boolean }>;
  /** Примечание к шапке листа. */
  headerNote?: string;
  /** Подпись в подвале листа. */
  footerNote?: string;
  /** Картинки на листе. */
  images?: PrintTemplateImage[];
  /** Правила подстановки значений. */
  fields?: PrintTemplateField[];
  /**
   * Состав блока подписей формы: должность + человек (Э7.3, карточка изделия).
   *
   * Хранится в личном шаблоне печати — тем же механизмом, что ширины колонок: шаблон
   * помнит, что печатать. Пусто — печатаются роли по умолчанию (см.
   * `productCardSignatures.ts`); пустой массив — подписей на листе нет вовсе.
   */
  signatureSlots?: PrintSignatureSlot[];
  /**
   * Лист этой формы: ориентация и поля.
   *
   * Не заданы — берутся из общих настроек печати программы (`printTypography`).
   * Заданы — форма печатается на своём листе: та же бумага, но поля свои.
   */
  sheet?: PrintTemplateSheet;
  /**
   * Типографика по разделам формы: id раздела → кегль и начертание.
   *
   * Заказ владельца 09.12.2026: «задавать шрифты и размеры по разделам шаблона
   * (например, список двигателей одним шрифтом, шапка — другим, подписи — третьим)».
   *
   * Общая типографика (`printTypography`) — это роли для всей программы («строки
   * данных», «шапки столбцов»…). Здесь — то же самое, но ЗАДЕЛЕННОЕ для одного
   * раздела: список двигателей может идти 8 pt, а подписи — 10 pt, и это свойство
   * именно этого шаблона.
   *
   * Незаполненное берётся из общей типографики — как и во всём остальном шаблоне.
   */
  sectionTypography?: Record<string, PrintTypographyPatch>;
  /**
   * Типографика формы: кегль и начертание по ролям, ориентация и поля.
   *
   * Живёт в шаблоне, чтобы ехать вместе с формой: настройка «шапка жирная, строки 9 pt»
   * должна быть свойством этой формы, а не отдельного отчёта. Незаполненные поля
   * берутся из общих настроек печати программы.
   */
  typography?: PrintTypographyPatch;
};

/** Лист печатной формы: ориентация и поля. */
export type PrintTemplateSheet = {
  orientation?: PrintOrientation;
  marginMm?: number;
};

/**
 * Применение шаблона к колонкам: что включить, в каком порядке и какой ширины.
 *
 * Ширина — в миллиметрах, как и вся геометрия печати (`printSheet.ts`). Шаблон
 * ПЕРЕКРЫВАЕТ ширину, посчитанную раскладкой, но не заменяет её: если ширины в
 * шаблоне нет, колонка остаётся той, что посчитала раскладка.
 *
 * Порядок: колонки без `order` идут после колонок с порядком, в порядке исходного
 * списка. Шаблон не должен ломать форму: неизвестный id колонки игнорируется.
 */
export function applyPrintTemplateColumns<T extends { id: string }>(
  columns: readonly T[],
  layout: PrintTemplateLayout,
): T[] {
  const specs = layout.columns ?? [];
  if (specs.length === 0) return [...columns];

  const byId = new Map(specs.map((c) => [String(c.id), c]));
  const kept = columns.filter((c) => byId.get(String(c.id))?.enabled !== false);

  const withOrder = kept.map((column, index) => {
    const spec = byId.get(String(column.id));
    const order = typeof spec?.order === 'number' && Number.isFinite(spec.order) ? spec.order : null;
    return { column, index, order };
  });
  withOrder.sort((a, b) => {
    if (a.order === null && b.order === null) return a.index - b.index;
    if (a.order === null) return 1;
    if (b.order === null) return -1;
    if (a.order === b.order) return a.index - b.index;
    return a.order - b.order;
  });

  return withOrder.map(({ column }) => {
    const spec = byId.get(String(column.id));
    const width = spec?.width;
    if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) return column;
    return { ...column, width } as T;
  });
}

/**
 * Колонки, снятые печатной формой: их нет ни на листе, ни в файле.
 *
 * Форма может колонку убрать — но не может ни добавить, ни переставить: порядок и
 * состав — это раскладка СПИСКА оператора (правило владельца 10.12.2026: «что видит
 * оператор на экране, то и должно выводиться»), и перестановка мышью в списке доезжает
 * до печати.
 */
export function printTemplateDisabledColumns(layout: PrintTemplateLayout): string[] {
  const specs = layout.columns ?? [];
  if (specs.length === 0) return [];
  return specs.filter((c) => c.enabled === false).map((c) => String(c.id));
}

/**
 * Применение шаблона к строкам: снятые строки не печатаются.
 *
 * Форма отдаёт строки с идентификаторами; шаблон говорит, какие из них убрать.
 * Строка, которой нет в шаблоне, печатается как есть — шаблон убирает, а не
 * прячет по умолчанию.
 */
export function applyPrintTemplateRows<T extends { id: string }>(
  rows: readonly T[],
  layout: PrintTemplateLayout,
): T[] {
  const disabled = new Set(
    (layout.rows ?? []).filter((r) => r.enabled === false).map((r) => String(r.id)),
  );
  if (disabled.size === 0) return [...rows];
  return rows.filter((r) => !disabled.has(String(r.id)));
}

/** Потолок картинки в шаблоне: data URI едет в каждый клиент, поэтому он не должен быть безразмерным. */
export const MAX_PRINT_TEMPLATE_IMAGE_BYTES = 512 * 1024;

/**
 * Разбор сохранённого JSON шаблона. Сломанный JSON — пустой шаблон, а не падение:
 * шаблон не должен ронять печать из-за одной испорченной строки.
 */
export function parsePrintTemplateLayout(raw: string | null | undefined): PrintTemplateLayout {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const obj = parsed as PrintTemplateLayout;
    const sheet = obj.sheet ? parsePrintTemplateSheet(obj.sheet) : undefined;
    const sectionTypography = parseSectionTypography(obj.sectionTypography);
    const printSort = parsePrintTemplateSort(obj.sort);
    return {
      ...(Array.isArray(obj.sections) ? { sections: obj.sections } : {}),
      ...(Array.isArray(obj.columns) ? { columns: obj.columns } : {}),
      ...(Array.isArray(obj.rows) ? { rows: obj.rows.filter(isPrintTemplateRowRef) } : {}),
      ...(printSort ? { sort: printSort } : {}),
      ...(typeof obj.groupBy === 'string' && obj.groupBy.trim() ? { groupBy: obj.groupBy.trim() } : {}),
      ...(typeof obj.headerNote === 'string' ? { headerNote: obj.headerNote } : {}),
      ...(typeof obj.footerNote === 'string' ? { footerNote: obj.footerNote } : {}),
      ...(Array.isArray(obj.images) ? { images: obj.images.filter(isPrintTemplateImage) } : {}),
      ...(Array.isArray(obj.fields) ? { fields: obj.fields.filter(isPrintTemplateField) } : {}),
      ...(obj.signatureSlots !== undefined ? { signatureSlots: parsePrintSignatureSlots(obj.signatureSlots) } : {}),
      ...(sheet ? { sheet } : {}),
      ...(sectionTypography ? { sectionTypography } : {}),
      ...(obj.typography ? { typography: parsePrintTypographyPatch(obj.typography) } : {}),
    };
  } catch {
    return {};
  }
}

/** Ссылка на строку листа: id обязателен, `enabled` — «печатать / не печатать». */
function isPrintTemplateRowRef(value: unknown): value is { id: string; enabled?: boolean } {
  if (!value || typeof value !== 'object') return false;
  const row = value as { id?: unknown; enabled?: unknown };
  if (typeof row.id !== 'string' || !row.id) return false;
  if (row.enabled !== undefined && typeof row.enabled !== 'boolean') return false;
  return true;
}

/** Лист формы: ориентация и поля. Сломанные значения — тело без листа. */
function parsePrintTemplateSheet(value: unknown): PrintTemplateSheet | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const sheet = value as { orientation?: unknown; marginMm?: unknown };
  const out: PrintTemplateSheet = {};
  if (sheet.orientation === 'portrait' || sheet.orientation === 'landscape') {
    out.orientation = sheet.orientation as PrintOrientation;
  }
  if (typeof sheet.marginMm === 'number' && Number.isFinite(sheet.marginMm) && sheet.marginMm > 0) {
    out.marginMm = sheet.marginMm;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Типографика по разделам: id раздела → патч типовографики. */
function parseSectionTypography(value: unknown): Record<string, PrintTypographyPatch> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const out: Record<string, PrintTypographyPatch> = {};
  for (const [id, patch] of Object.entries(value as Record<string, unknown>)) {
    if (!id) continue;
    const parsed = parsePrintTypographyPatch(patch);
    if (parsed && Object.keys(parsed).length) out[id] = parsed;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Селектор роли внутри раздела формы — тот же, что у общей типографики. */
const PRINT_ROLE_SELECTORS: Record<PrintTypographyRole, string> = {
  docHeader: '.doc-head h1, .doc-head .doc-filter',
  columnHeader: 'table th',
  row: 'table td',
  rowNumber: 'table th.print-num, table td.print-num',
  footer: '.doc-footer',
};

/**
 * CSS типографики по разделам формы.
 *
 * ПравилаScope'ятся на `[data-print-section="<id>"]` — разметка разделов уже
 * помечена этим атрибутом (`printPreview.ts`, `renderSectionsHtml`), поэтому
 * «кегль этого блока» ложится прямо на нужный кусок листа, а не на всю форму.
 *
 * Что не названо — остаётся от общей типографики (`base`): правило раздела
 * перекрывает только то, что в нём задано.
 */
export function printSectionTypographyCss(
  layout: PrintTemplateLayout,
  base: ResolvedPrintTypography,
): string {
  const sections = layout.sectionTypography ?? {};
  const rules: string[] = [];
  for (const [id, patch] of Object.entries(sections)) {
    const roles = patch.roles ?? {};
    const selector = `[data-print-section="${escapeCssString(id)}"]`;
    for (const role of PRINT_TYPOGRAPHY_ROLES) {
      const patchRole = roles[role];
      if (!patchRole) continue;
      const baseRole = base.roles[role];
      const size = patchRole.fontSizePt ?? baseRole?.fontSizePt ?? null;
      const weight = patchRole.fontWeight ?? baseRole?.fontWeight ?? 'normal';
      const parts: string[] = [];
      if (size !== null && size !== undefined) parts.push(`font-size: ${size}pt`);
      parts.push(`font-weight: ${PRINT_FONT_WEIGHT_CSS[weight]}`);
      rules.push(`${selector} ${PRINT_ROLE_SELECTORS[role]} { ${parts.join('; ')}; }`);
    }
  }
  return rules.join('\n    ');
}

/**
 * Сортировка в шаблоне: поле и направление. Сломанные значения — сортировки нет.
 */
function parsePrintTemplateSort(value: unknown): { key: string; dir: 'asc' | 'desc' } | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as { key?: unknown; dir?: unknown };
  const key = typeof raw.key === 'string' ? raw.key.trim() : '';
  if (!key) return undefined;
  return { key, dir: raw.dir === 'desc' ? 'desc' : 'asc' };
}

/** Экранирование id раздела для CSS-селектора (кавычки и обратный слэш). */
function escapeCssString(value: string): string {
  return String(value ?? '').replaceAll('\\', '\\\\').replaceAll('"', '\\"');
}

function isPrintTemplateImage(value: unknown): value is PrintTemplateImage {
  if (!value || typeof value !== 'object') return false;
  const img = value as Partial<PrintTemplateImage>;
  if (typeof img.id !== 'string' || !img.id) return false;
  if (typeof img.dataUri !== 'string' || !img.dataUri.startsWith('data:image/')) return false;
  if (!PRINT_IMAGE_PLACEMENTS.includes(img.placement as PrintImagePlacement)) return false;
  return true;
}

function isPrintTemplateField(value: unknown): value is PrintTemplateField {
  if (!value || typeof value !== 'object') return false;
  const field = value as Partial<PrintTemplateField>;
  if (typeof field.id !== 'string' || !field.id) return false;
  if (typeof field.label !== 'string') return false;
  return PRINT_FIELD_SOURCES.includes(field.source as PrintFieldSource);
}

/**
 * Применение шаблона к секциям формы: выключенные в шаблоне блоки снимаются,
 * остальные идут в своём порядке (порядок задаёт форма — он совпадает с приказом).
 */
export function applyPrintTemplate(sections: PrintSection[], layout: PrintTemplateLayout): PrintSection[] {
  const disabled = new Set(
    (layout.sections ?? []).filter((s) => s.enabled === false).map((s) => String(s.id)),
  );
  if (disabled.size === 0) return sections;
  return sections.filter((s) => !disabled.has(s.id));
}

/** Сборка шаблона из текущего состояния формы — кнопка «Сохранить как шаблон». */
export function buildPrintTemplateLayout(args: {
  sections: PrintSection[];
  columns?: PrintTemplateLayout['columns'];
  rows?: PrintTemplateLayout['rows'];
  headerNote?: string;
  footerNote?: string;
  images?: PrintTemplateImage[];
  fields?: PrintTemplateField[];
  sheet?: PrintTemplateSheet;
  typography?: PrintTypographyPatch;
  /** Сортировка списка, под которой форма печаталась. */
  sort?: { key: string; dir: 'asc' | 'desc' };
  /** Группировка списка, под которой форма печаталась. */
  groupBy?: string;
}): PrintTemplateLayout {
  return {
    sections: args.sections.map((s) => ({ id: s.id, enabled: s.checked !== false, title: s.title })),
    ...(args.columns?.length ? { columns: args.columns } : {}),
    ...(args.rows?.length ? { rows: args.rows } : {}),
    ...(args.headerNote ? { headerNote: args.headerNote } : {}),
    ...(args.footerNote ? { footerNote: args.footerNote } : {}),
    ...(args.images?.length ? { images: args.images } : {}),
    ...(args.fields?.length ? { fields: args.fields } : {}),
    ...(args.sheet ? { sheet: args.sheet } : {}),
    ...(args.typography ? { typography: args.typography } : {}),
    ...(args.sort ? { sort: args.sort } : {}),
    ...(args.groupBy ? { groupBy: args.groupBy } : {}),
  };
}

/** Строка шаблона в том виде, как её отдаёт сервер. */
export type PrintTemplateRow = {
  id: string;
  ownerId: string;
  entityKey: string;
  formKey: string;
  name: string;
  layoutJson: string;
  isDefault: boolean;
  updatedAt: number;
  updatedBy: string | null;
};

/**
 * Какой шаблон печатать «по умолчанию»: личный перекрывает общий (владелец настроил
 * под себя — его форма и печатается), внутри одного уровня — помеченный `isDefault`,
 * иначе первый по списку. Сервер отдаёт личные первыми, но порядок не должен быть
 * единственным правилом выбора.
 */
export function resolvePrintTemplate<T extends PrintTemplateRow>(rows: readonly T[] | null | undefined): T | null {
  const list = Array.isArray(rows) ? rows : [];
  if (list.length === 0) return null;
  const personal = list.filter((r) => r.ownerId !== 'shared');
  const pool = personal.length > 0 ? personal : list;
  return pool.find((r) => r.isDefault) ?? pool[0];
}
