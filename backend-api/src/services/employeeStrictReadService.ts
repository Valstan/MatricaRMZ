import { eq, inArray, isNull } from 'drizzle-orm';

import { db } from '../database/db.js';
import { employees } from '../database/schema.js';

/**
 * Чтение HR-карточки сотрудника из строгой `employees` (трек B, B6.1b-3).
 *
 * EAV `employee` остаётся источником правды до флипа B6.1c, зеркало держат триггеры
 * миграции `0177`. Поэтому чтение здесь — основной путь, а EAV у читателя остаётся
 * только переходным фолбэком: строки нет в строгой таблице или таблицы ещё нет
 * (миграция не накатана). Фолбэки снимаются в B6.5 вместе с остальными EAV-ветками.
 *
 * Значения уже декодированы: текст — без JSON-кавычек, даты — `bigint` мс, ссылки — `uuid`,
 * `attachments_json` / `transfers_json` — сырой `value_json`.
 */

export type StrictEmployeeRow = typeof employees.$inferSelect;

/** Точечное чтение по id. `null` — строки нет или строгая таблица недоступна. */
export async function getStrictEmployee(id: string): Promise<StrictEmployeeRow | null> {
  const employeeId = String(id ?? '').trim();
  if (!employeeId) return null;
  try {
    const rows = await db.select().from(employees).where(eq(employees.id, employeeId as any)).limit(1);
    return rows[0] ?? null;
  } catch {
    return null;
  }
}

/**
 * Чтение пачкой по id. `null` — строгая таблица недоступна (тогда читатель идёт в EAV целиком),
 * пустая карта — таблица есть, но строк по этим id нет.
 */
export async function getStrictEmployeesByIds(ids: string[]): Promise<Map<string, StrictEmployeeRow> | null> {
  const unique = Array.from(new Set(ids.map((v) => String(v ?? '').trim()).filter(Boolean)));
  if (unique.length === 0) return new Map();
  try {
    const rows = await db.select().from(employees).where(inArray(employees.id, unique as any));
    return new Map(rows.map((r) => [String(r.id), r]));
  } catch {
    return null;
  }
}

/**
 * Полный скан живых карточек. `null` — строгая таблица недоступна или пуста:
 * в обоих случаях читатель обязан упасть на EAV, иначе миграция/триггер молча
 * спрячут сотрудников.
 */
export async function listLiveStrictEmployees(limit = 50_000): Promise<StrictEmployeeRow[] | null> {
  try {
    const rows = await db.select().from(employees).where(isNull(employees.deletedAt)).limit(limit);
    return rows.length > 0 ? rows : null;
  } catch {
    return null;
  }
}

/** Скан удалённых карточек (id-тождество нужно для гашения ссылок). `null` — таблица недоступна. */
export async function listDeletedStrictEmployeeIds(limit = 50_000): Promise<string[] | null> {
  try {
    const rows = await db
      .select({ id: employees.id, deletedAt: employees.deletedAt })
      .from(employees)
      .limit(limit);
    return rows.filter((r) => r.deletedAt != null).map((r) => String(r.id));
  } catch {
    return null;
  }
}

/** Текстовое представление значения строгой колонки (EAV-читатели ждут строки). */
export function strictText(value: unknown): string {
  if (value == null) return '';
  return String(value).trim();
}

/** HR-коды карточки сотрудника и их колонки в строгой таблице. */
const HR_ATTR_COLUMNS: ReadonlyArray<[code: string, column: keyof StrictEmployeeRow]> = [
  ['last_name', 'lastName'],
  ['first_name', 'firstName'],
  ['middle_name', 'middleName'],
  ['full_name', 'fullName'],
  ['role', 'role'],
  ['employment_status', 'employmentStatus'],
  ['birth_date', 'birthDate'],
  ['hire_date', 'hireDate'],
  ['termination_date', 'terminationDate'],
  ['personnel_number', 'personnelNumber'],
  ['workshop_id', 'workshopId'],
  ['department_id', 'departmentId'],
  ['category_id', 'categoryId'],
  ['section_id', 'sectionId'],
  ['ceh', 'ceh'],
  ['ppe_size_clothes', 'ppeSizeClothes'],
  ['ppe_height', 'ppeHeight'],
  ['ppe_size_shoes', 'ppeSizeShoes'],
  ['telegram_login', 'telegramLogin'],
  ['max_login', 'maxLogin'],
  ['merged_into', 'mergedInto'],
];

/**
 * Наложить HR-значения строгой строки на карту EAV-атрибутов (B6.1b-3b).
 *
 * Читатели, которые работают картой «код → строка» (дедуп сотрудников), получают HR-коды
 * из строгой таблицы; auth-коды (`login`, `password_hash`, `system_role`, `access_enabled`)
 * и custom-атрибуты остаются в EAV до флипа B6.1c. Пустое значение строгой колонки удаляет
 * код из карты — зеркало собирается из живых `attribute_values`, то есть «нет значения»
 * означает «не заполнено».
 */
export function overlayStrictHrAttrs(attrs: Map<string, string>, row: StrictEmployeeRow): void {
  for (const [code, column] of HR_ATTR_COLUMNS) {
    const value = strictText(row[column]);
    if (value) attrs.set(code, value);
    else attrs.delete(code);
  }
}
