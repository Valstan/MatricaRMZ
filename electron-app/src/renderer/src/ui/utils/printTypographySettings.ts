/**
 * Настройки печати программы: одна типографика на все печатные формы.
 *
 * Где они живут:
 *  - **общие настройки печати** — строка в таблице шаблонов форм (`print_templates`) со
 *    служебным видом объекта `PRINT_SETTINGS_ENTITY_KEY`. Отсюда они едут за оператором
 *    на любую машину и делят права с шаблонами: личные правит оператор
 *    (`print_forms.edit`), общие — как справочник (`erp.dictionary.edit`);
 *  - **типографика конкретной формы** — в `layoutJson` её шаблона. Ею форма перекрывает
 *    общую настройку, но только теми полями, которые в шаблоне заданы.
 *
 * Порядок применения: дефолты → общие настройки → личные настройки → форма.
 */
import {
  DEFAULT_PRINT_TYPOGRAPHY,
  PRINT_SETTINGS_ENTITY_KEY,
  parsePrintTemplateLayout,
  resolvePrintTypography,
  type PrintTemplateRow,
  type PrintTypography,
  type PrintTypographyPatch,
} from '@matricarmz/shared';

/** Текущая настройка печати в памяти окна. */
let cached: PrintTypography = DEFAULT_PRINT_TYPOGRAPHY;
let loaded = false;
let pending: Promise<PrintTypography> | null = null;

function asRow(value: unknown): PrintTemplateRow | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Partial<PrintTemplateRow>;
  if (typeof row.id !== 'string' || typeof row.layoutJson !== 'string') return null;
  return {
    id: row.id,
    ownerId: String(row.ownerId ?? ''),
    entityKey: String(row.entityKey ?? ''),
    formKey: String(row.formKey ?? ''),
    name: String(row.name ?? ''),
    layoutJson: row.layoutJson,
    isDefault: row.isDefault === true,
    updatedAt: Number(row.updatedAt ?? 0),
    updatedBy: row.updatedBy == null ? null : String(row.updatedBy),
  };
}

/** Патч типографики из строки шаблона (пустой — если строки нет или JSON битый). */
export function printTypographyPatchFromRow(row: PrintTemplateRow | null | undefined): PrintTypographyPatch {
  if (!row) return {};
  try {
    return parsePrintTemplateLayout(row.layoutJson).typography ?? {};
  } catch {
    return {};
  }
}

/**
 * Свести строки настроек в одну типографику: общая → личная.
 *
 * Личная перекрывает общую ПО ПОЛЯМ: оператор, сделавший себе кегль 9 pt, не теряет
 * общую ориентацию и поля, потому что его шаблон задаёт только кегль.
 */
export function resolvePrintTypographyFromRows(rows: readonly PrintTemplateRow[]): PrintTypography {
  const personal = rows.filter((r) => r.ownerId !== 'shared');
  const shared = rows.filter((r) => r.ownerId === 'shared');
  const personalPatch = printTypographyPatchFromRow(personal[0]);
  const sharedPatch = printTypographyPatchFromRow(shared[0]);
  return resolvePrintTypography(DEFAULT_PRINT_TYPOGRAPHY, sharedPatch, personalPatch);
}

/**
 * Загрузить общие настройки печати.
 *
 * Ошибка — не повод ломать печать: остаются значения по умолчанию. Права `print_forms.view`
 * может не быть у оператора — печать у него всё равно должна работать.
 */
export async function loadPrintTypography(): Promise<PrintTypography> {
  if (pending) return pending;
  pending = (async () => {
    try {
      const res = await window.matrica.printForms.templates.list({ entityKey: PRINT_SETTINGS_ENTITY_KEY });
      if (!res.ok || !Array.isArray(res.rows)) {
        loaded = true;
        return cached;
      }
      const rows = res.rows.map(asRow).filter((r): r is PrintTemplateRow => r !== null);
      cached = resolvePrintTypographyFromRows(rows);
      loaded = true;
      return cached;
    } catch {
      loaded = true;
      return cached;
    } finally {
      pending = null;
    }
  })();
  return pending;
}

/** Настройка печати, уже загруженная (без ожидания сети). */
export function getPrintTypography(): PrintTypography {
  return cached;
}

/** Загружена ли настройка хотя бы раз. */
export function isPrintTypographyLoaded(): boolean {
  return loaded;
}

/**
 * Обновить настройку в памяти — после сохранения, чтобы следующая печать не ждала сервер.
 */
export function setPrintTypography(typography: PrintTypography): void {
  cached = typography;
  loaded = true;
}

/**
 * Типографика для конкретной печатной формы: общая настройка, перекрытая шаблоном формы.
 */
export function resolvePrintTypographyForTemplate(
  template: PrintTemplateRow | null | undefined,
  base?: PrintTypography,
): PrintTypography {
  return resolvePrintTypography(base ?? cached, printTypographyPatchFromRow(template));
}
