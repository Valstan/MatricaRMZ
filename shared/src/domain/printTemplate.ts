import { parsePrintTypographyPatch, type PrintTypographyPatch } from './printTypography.js';
import type { PrintOrientation } from './printTypography.js';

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
   * Лист этой формы: ориентация и поля.
   *
   * Не заданы — берутся из общих настроек печати программы (`printTypography`).
   * Заданы — форма печатается на своём листе: та же бумага, но поля свои.
   */
  sheet?: PrintTemplateSheet;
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
    return {
      ...(Array.isArray(obj.sections) ? { sections: obj.sections } : {}),
      ...(Array.isArray(obj.columns) ? { columns: obj.columns } : {}),
      ...(Array.isArray(obj.rows) ? { rows: obj.rows.filter(isPrintTemplateRowRef) } : {}),
      ...(typeof obj.headerNote === 'string' ? { headerNote: obj.headerNote } : {}),
      ...(typeof obj.footerNote === 'string' ? { footerNote: obj.footerNote } : {}),
      ...(Array.isArray(obj.images) ? { images: obj.images.filter(isPrintTemplateImage) } : {}),
      ...(Array.isArray(obj.fields) ? { fields: obj.fields.filter(isPrintTemplateField) } : {}),
      ...(sheet ? { sheet } : {}),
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
