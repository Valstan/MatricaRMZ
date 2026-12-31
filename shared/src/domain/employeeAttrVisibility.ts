/**
 * Правила видимости атрибутов сотрудника — **один источник** для всех путей чтения и записи.
 *
 * Три набора, и они НЕ взаимозаменяемы:
 *
 * - **SERVER_ONLY** — определением и значением владеет сервер (`login`, `system_role`,
 *   `password_hash`, …). Клиентский путь не может ни переписать такое определение,
 *   ни снять с него флаг `serverOnly`.
 * - **CREDENTIAL** — значение не уходит с сервера **ни под каким именем** (`password_hash`).
 * - **HR_SENSITIVE** — видно только своему сотруднику (`birth_date`, `hire_date`).
 *
 * Правило жило в трёх местах и разъехалось молча: pull-фильтр держал **свою** копию
 * credential-кодов, а конструктор отчётов решал чувствительность **по имени** атрибута
 * (denylist из 9 игл) — «Дата рождения» под них не подходила и уезжала в выгрузку любому
 * оператору с `reports.view`, хотя pull-отдаёт её «только своим».
 * (аудит 2026-11-29, F-B01 / F-C02)
 */

// Server-managed employee auth/security attributes (EAV `attribute_defs.code`).
// These are written ONLY by the server (setEmployeeAuth / admin routes) using a
// 'system' actor, never by a client ledger tx. The own_employee requirement
// below checks WHO owns the row but not WHICH attribute is written, so without
// this list an operator could upsert their own employee's `system_role` to
// `superadmin` (privilege escalation) or set another user's `access_enabled`
// false (lockout). The guard denies any client-submitted write of these,
// regardless of role. (security-hardening-2026-06 C2)
export const SERVER_ONLY_EMPLOYEE_ATTR_CODES: ReadonlySet<string> = new Set([
  'login',
  'password_hash',
  'system_role',
  'access_enabled',
  'delete_requested_at',
  'delete_requested_by_id',
  'delete_requested_by_username',
]);

// Значение никогда не уходит с сервера. Список намеренно узкий: `login`,
// `system_role` и `access_enabled` клиенту НУЖНЫ (офлайн-гейт разделов работает на
// каждой машине) — их доезжает зеркало `users`, а не снапшот EAV.
export const CREDENTIAL_EMPLOYEE_ATTR_CODES: ReadonlySet<string> = new Set(['password_hash']);

// Видно только своему сотруднику. NOT here on purpose: termination_date /
// employment_status (roster authority), login (ФИО resolution), system_role /
// access_enabled (deferred — «Доступ» column).
export const HR_SENSITIVE_EMPLOYEE_ATTR_CODES: ReadonlySet<string> = new Set([
  'birth_date',
  'hire_date',
]);

/**
 * Колонки строгой `employees` с тем же правилом, что у HR-чувствительных атрибутов:
 * оператор видит их только в СВОЕЙ строке. Набор выводится из
 * `HR_SENSITIVE_EMPLOYEE_ATTR_CODES` — второй список не заводим (M283).
 */
export const HR_SENSITIVE_EMPLOYEE_COLUMNS: readonly string[] = [...HR_SENSITIVE_EMPLOYEE_ATTR_CODES];

/**
 * Колонковый редактор строки строгой `employees` для pull-поверхностей (M283).
 *
 * Построчный фильтр тут не годится: строку сотрудника нельзя не отдать целиком —
 * ФИО, статус и `termination_date` нужны всем (табель, чат, подписи). Поэтому
 * чувствительные колонки чужой строки гасятся в `null`, а строка уезжает.
 *
 * Правило то же, что у EAV-атрибутов: не-операторские роли (admin/superadmin и
 * легаси `user`) не затронуты, своя строка видна целиком.
 */
export function redactHrSensitiveEmployeeColumns(
  row: Record<string, unknown>,
  opts: { isOperator: boolean; actorId: string | null | undefined },
): Record<string, unknown> {
  if (!opts.isOperator) return row;
  const own = String(opts.actorId ?? '').trim();
  if (own && String(row['id'] ?? '') === own) return row;
  let out: Record<string, unknown> | null = null;
  for (const column of HR_SENSITIVE_EMPLOYEE_COLUMNS) {
    if (!(column in row) || row[column] == null) continue;
    if (!out) out = { ...row };
    out[column] = null;
  }
  return out ?? row;
}

export function normalizeAttrCode(code: string | null | undefined): string {
  return String(code ?? '')
    .trim()
    .toLowerCase();
}

/**
 * True if a write targets an attribute only the superadmin may set. Тип сущности
 * намеренно не проверяется — см. комментарий у isServerOnlyAttrCode.
 */
export const SUPERADMIN_ONLY_EMPLOYEE_ATTR_CODES: ReadonlySet<string> = new Set(['section_access']);

/**
 * True if the attribute code belongs to the server-managed auth/security set.
 *
 * НЕ сужать по типу сущности. Прежняя версия отсекала запись только при
 * entityTypeCode === 'employee', и это был обход целиком: аутентификация ищет
 * аккаунт по значению атрибута `login` БЕЗ фильтра по типу сущности
 * (employeeAuthService.getEmployeeAuthByLogin), а схема не проверяет, что
 * attribute_def принадлежит типу целевой сущности — только FK на entities и на
 * attribute_defs. Значит запись login/password_hash/system_role на сущность
 * ЛЮБОГО другого типа заводила полноценный скрытый аккаунт, а backstop её
 * пропускал. Вдобавок тип приезжал из клиентского пакета и поддавался спуфу.
 * Коды ниже во всём проекте заведены только на типе employee, так что проверка
 * по одному коду ничего легального не ломает и не зависит от того, что заявил
 * клиент. (аудит 2026-08-29)
 */
export function isServerOnlyAttrCode(attrCode: string | null | undefined): boolean {
  return SERVER_ONLY_EMPLOYEE_ATTR_CODES.has(normalizeAttrCode(attrCode));
}

/** True if only the superadmin may set the attribute (управление доступами). */
export function isSuperadminOnlyAttrCode(attrCode: string | null | undefined): boolean {
  return SUPERADMIN_ONLY_EMPLOYEE_ATTR_CODES.has(normalizeAttrCode(attrCode));
}

/** True if the attribute value is a credential: it never leaves the server. */
export function isCredentialAttrCode(attrCode: string | null | undefined): boolean {
  return CREDENTIAL_EMPLOYEE_ATTR_CODES.has(normalizeAttrCode(attrCode));
}

/** True if the attribute value is visible only to the employee themself. */
export function isHrSensitiveAttrCode(attrCode: string | null | undefined): boolean {
  return HR_SENSITIVE_EMPLOYEE_ATTR_CODES.has(normalizeAttrCode(attrCode));
}

/** Разбор флага `serverOnly` в meta_json определения атрибута. */
export function isServerOnlyMeta(metaJson: string | null | undefined): boolean {
  if (!metaJson) return false;
  try {
    const json = JSON.parse(metaJson);
    return (json as { serverOnly?: unknown } | null)?.serverOnly === true;
  } catch {
    return false;
  }
}

/**
 * Определение под управлением сервера: по коду ИЛИ по флагу в meta_json.
 *
 * Флаг в meta_json можно снять извне (REST-путь правил определения его не
 * спрашивал) — поэтому определение считается серверным и по коду, и по флагу.
 * Код и meta_json у такого определения менять из клиентских путей нельзя.
 */
export function isServerOwnedAttrDef(
  code: string | null | undefined,
  metaJson: string | null | undefined,
): boolean {
  return isServerOnlyAttrCode(code) || isServerOnlyMeta(metaJson);
}
