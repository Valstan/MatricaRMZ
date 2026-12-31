/**
 * Pull read-authz (RBAC #474 M2b; security-hardening-2026-06 H1-B1a).
 *
 * A single per-row predicate applied to every pull surface (/state/snapshot,
 * /state/changes, /state/query). For employee attribute_values:
 *
 *  - CREDENTIALS (password_hash): dropped for EVERYONE incl. admins — auth is
 *    server-side only (auth.ts verifyPassword), no client ever consumes the hash,
 *    so syncing it to client SQLite is pure credential exposure (offline cracking).
 *  - SENSITIVE PII (salary/passport/inn/snils) + HR-sensitive (birth_date,
 *    hire_date): visible only to the employee's OWN record, for OPERATOR roles.
 *    Non-operator roles (admin/superadmin and legacy `user`) are unaffected —
 *    matching the prior contract; the legacy-`user` clamp is a separate migration
 *    (plan §12 prerequisite), not B1a.
 *  - DELIBERATELY KEPT broadly visible: login (resolves to ФИО client-side),
 *    employment_status AND termination_date (resolveEmploymentStatusCode treats
 *    termination_date as the authoritative "fired" signal — the timekeeper roster
 *    reads it for all employees), ФИО/position/department.
 *  - DEFERRED (not B1a): system_role / access_enabled — withholding them makes the
 *    operator EmployeesPage «Доступ» column read "запрещено" for colleagues; needs
 *    a coordinated renderer fix. delete_requested_* — handle with the same step.
 *
 * Table-level: журнал действий (`audit_log`) оператору виден СВОИМИ строками
 * (по `actor` = свой логин) — решение владельца 26.11.2026. Раньше он был «только
 * для админов» целиком (см. docs/plans/_archive/h1-table-read-authz-2026-06.md §12),
 * и потому операторский клиент никогда не получал свои журнальные строки обратно:
 * потерянный ответ push'а оставлял строку в очереди навсегда (инцидент 26.11.2026).
 * Построчное правило живёт в `syncPrivacy.ts` (`PRIVACY_TABLES`), админский обзор
 * журнала не изменился.
 *
 * Детский модуль: карточки детей — персональные данные, и видеть их должен узкий
 * круг (владелец 21.11.2026): суперадмин и хозяин модуля. Права `children.view` ни одна
 * роль не даёт, поэтому строки таблицы детей не едут в реплику тем, у кого этого права
 * нет — то же отношение к персональным данным, что и для `birth_date`/`hire_date`.
 *
 * Resolution is cheap: an employee attribute's attribute_def_id encodes both the
 * entity type (employee) and the field, so we precompute the def-id sets once
 * (cached) and each per-row check is O(1).
 */
import { and, eq, isNull } from 'drizzle-orm';

import { CREDENTIAL_EMPLOYEE_ATTR_CODES, HR_SENSITIVE_EMPLOYEE_ATTR_CODES, SyncTableName, isOperatorRole, redactHrSensitiveEmployeeColumns } from '@matricarmz/shared';

import { db } from '../../database/db.js';
import { getEffectivePermissionsForUser } from '../../auth/permissions.js';
import { attributeDefs, entityTypes } from '../../database/schema.js';
import { isHiddenAttributeName } from '../ai/sensitiveFilter.js';

type Actor = { id: string; role?: string | null | undefined; username?: string | null | undefined };

// Наборы ПРИХОДЯТ из общего модуля правил видимости (`shared/src/domain/employeeAttrVisibility.ts`),
// а не из локальных копий: своя копия здесь и в конструкторе отчётов разъехалась —
// отчёты считали чувствительность по имени атрибута и выпускали «Дату рождения»
// любому оператору с reports.view. (аудит 2026-11-29, F-C02)

const CACHE_TTL_MS = 60_000;
type DefSets = { credential: Set<string>; restricted: Set<string>; at: number };
let cache: DefSets | null = null;

async function employeeDefSets(): Promise<DefSets> {
  const now = Date.now();
  if (cache && now - cache.at < CACHE_TTL_MS) return cache;
  const credential = new Set<string>();
  const restricted = new Set<string>(); // PII + HR-sensitive (own-or-admin only)
  const empType = await db
    .select({ id: entityTypes.id })
    .from(entityTypes)
    .where(and(eq(entityTypes.code, 'employee'), isNull(entityTypes.deletedAt)))
    .limit(1);
  if (empType[0]) {
    const defs = await db
      .select({ id: attributeDefs.id, code: attributeDefs.code, name: attributeDefs.name })
      .from(attributeDefs)
      .where(and(eq(attributeDefs.entityTypeId, empType[0].id), isNull(attributeDefs.deletedAt)));
    for (const d of defs) {
      const code = String(d.code ?? '').trim().toLowerCase();
      if (CREDENTIAL_EMPLOYEE_ATTR_CODES.has(code)) credential.add(String(d.id));
      else if (HR_SENSITIVE_EMPLOYEE_ATTR_CODES.has(code)) restricted.add(String(d.id));
      else if (isHiddenAttributeName(d.code) || isHiddenAttributeName(d.name)) restricted.add(String(d.id));
    }
  }
  cache = { credential, restricted, at: now };
  return cache;
}

/** Drops the cache (call after attribute-def changes if immediacy is needed). */
export function resetPullReadFilterCache(): void {
  cache = null;
}

function isAdminRole(role: string | null | undefined): boolean {
  const r = String(role ?? '').toLowerCase();
  return r === 'admin' || r === 'superadmin';
}

/**
 * False if `role` must not receive `table` at all on pull (skip the fetch).
 *
 * Таблиц «целиком только админу» сейчас нет: журнал действий оператору виден своими
 * строками (решение владельца 26.11.2026), остальное — по правилам приватности
 * построчно (`syncPrivacy.ts`). Функция остаётся: её зовут все pull-поверхности, и
 * место для будущих админских таблиц должно быть одно.
 */
export function isPullTableAllowedForRole(_table: string, _role: string | null | undefined): boolean {
  return true;
}

/**
 * Per-row visibility predicate for the actor, applied at every pull surface.
 * The predicate takes a table name and the row object (sync row OR parsed
 * payload — both carry `entity_id` / `attribute_def_id`). Always returns a
 * predicate (never null) so credential stripping applies to admins too.
 */
export async function makePullReadFilter(
  actor: Actor,
): Promise<(table: string, row: Record<string, unknown>) => boolean> {
  const sets = await employeeDefSets();
  const isAdmin = isAdminRole(actor.role);
  const isOperator = isOperatorRole(String(actor.role ?? '').toLowerCase());
  // Право на детей — поимённое (ни одна роль его не даёт), поэтому спрашиваем
  // эффективные права актора, а не роль.
  const effective = await getEffectivePermissionsForUser(String(actor.id ?? ''));
  const canSeeChildren = effective?.['children.view'] === true;
  return (table, row) => {
    // Журнал действий: оператор видит свои строки (по логину автора), админ — все.
    // Правило повторено и в syncPrivacy.ts (там оно ещё и в SQL) — здесь оно закрывает
    // поверхности, где приватность живёт построчно (/row-history в том числе).
    if (table === SyncTableName.AuditLog && !isAdmin) {
      const username = String(actor.username ?? '').trim();
      if (!username) return false;
      return String(row['actor'] ?? '') === username;
    }
    if (table === SyncTableName.ErpEmployeeChildren && !canSeeChildren) return false;
    if (table !== SyncTableName.AttributeValues) return true;
    const defId = String(row['attribute_def_id'] ?? '');
    if (sets.credential.has(defId)) return false; // credential — drop for everyone
    if (isOperator && sets.restricted.has(defId)) {
      // sensitive PII / HR — operators see only their OWN record
      return String(row['entity_id'] ?? '') === actor.id;
    }
    return true;
  };
}

/**
 * Колонковый редактор строки для pull-поверхностей (M283).
 *
 * Строгая `employees` едет на клиент целиком — построчный фильтр её не касается
 * (`makePullReadFilter` пропускает любую таблицу, кроме `attribute_values`), поэтому
 * HR-чувствительные колонки чужой строки (`birth_date`, `hire_date`) гасятся здесь.
 * Правило — общее (`shared/src/domain/employeeAttrVisibility.ts`), не локальная копия.
 *
 * Возвращает ту же строку, если редактировать нечего, — вызывающий может сравнить
 * ссылку и не пересобирать payload.
 */
export async function makePullRowRedactor(
  actor: Actor,
): Promise<(table: string, row: Record<string, unknown>) => Record<string, unknown>> {
  const isOperator = isOperatorRole(String(actor.role ?? '').toLowerCase());
  const actorId = String(actor.id ?? '');
  return (table, row) => {
    if (table !== SyncTableName.Employees) return row;
    return redactHrSensitiveEmployeeColumns(row, { isOperator, actorId });
  };
}
