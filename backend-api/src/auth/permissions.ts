import { and, eq, gt, isNull, lt } from 'drizzle-orm';

import { PermissionCode as SharedPermissionCode, type PermissionCode as SharedPermissionCodeType, operatorRolePermissions } from '@matricarmz/shared';
import { db } from '../database/db.js';
import { permissionDelegations, userPermissions } from '../database/schema.js';
import { getEmployeeAuthById, isSuperadminLogin, normalizeRole } from '../services/employeeAuthService.js';

export const PermissionCode = SharedPermissionCode;
export type PermissionCode = SharedPermissionCodeType;

export function defaultPermissionsForRole(role: string): Record<string, boolean> {
  const r = String(role || '').toLowerCase();

  // employee: no access to the app
  if (r === 'employee') {
    return {};
  }

  // pending: self-registered, NOT yet approved by an admin → no access until a
  // real role is assigned. Previously fell through to the catch-all below and
  // received every non-admin permission (incl. sync.use / *.view), so anyone who
  // could POST /auth/register obtained a token that pulled the entire dataset via
  // /ledger/state/changes. (security-hardening-2026-06 C1)
  if (r === 'pending') {
    return {};
  }

  // Operator work-area roles (RBAC #474): view base + scoped edit footprint.
  const operator = operatorRolePermissions(r);
  if (operator) return operator;

  // superadmin / admin / user (legacy) / pending — полный доступ (минус admin-only).
  const all: Record<string, boolean> = {};
  for (const code of Object.values(PermissionCode)) all[code] = true;
  if (r !== 'admin' && r !== 'superadmin') {
    all[PermissionCode.ChatAdminView] = false;
    all[PermissionCode.ChatExport] = false;
    all[PermissionCode.WorkshopsManage] = false;
    all[PermissionCode.WorkshopRepairTemplatesEdit] = false;
    all[PermissionCode.WarehouseLocationsManage] = false;
    all[PermissionCode.MovementsRevert] = false;
  }
  // АДМИНСКИЕ ФУНКЦИИ ВЕБ-АДМИНА — ТОЛЬКО СУПЕРАДМИН (решение владельца 15.12.2026:
  // «функции вебадмина доступны только суперадмину»). Две двери, которые держал
  // веб-админ: управление пользователями (добавление и одобрение) и управление
  // клиентами. Роль `admin` больше их не даёт: пока давала, завести пользователя
  // можно было в обход супер-админа, а веб-админ для этого и был.
  all[PermissionCode.AdminUsersManage] = r === 'superadmin';
  all[PermissionCode.ClientsManage] = r === 'superadmin';
  // Журнал действий выдаётся поимённо (решение владельца 2026-08-19: «супер-админ
  // и один названный им сотрудник, пока больше никто»). Поэтому по умолчанию он есть только у
  // супер-админа, а остальным — точечным разрешением в админке; иначе всякий admin
  // получал бы его молча вместе с ролью.
  all[PermissionCode.AuditView] = r === 'superadmin';
  // «Удалённое за 3 дня»: восстановление удалённого меняет данные ⇒ право отдельное,
  // по умолчанию только у супер-админа (поимённое выдание — в админке).
  all[PermissionCode.DeletedRestore] = r === 'superadmin';
  // Этапы работ — тот же уклад (владелец 15.09.2026): строки заполняет и виды работ
  // ведёт узкий круг, названный поимённо. Роль не даёт этих прав даже admin'у и легаси
  // `user`; персональное разрешение в админке (override `allowed=true`) их выдаёт.
  all[PermissionCode.WorkSheetsEdit] = r === 'superadmin';
  all[PermissionCode.WorkSheetTypesEdit] = r === 'superadmin';
  all[PermissionCode.RepairStageTemplatesEdit] = r === 'superadmin';
  // Производственная программа (ПП): тот же уклад — план ведут трое, названные
  // владельцем поимённо (21.11.2026). Роль права не даёт даже admin'у и легаси
  // `user`: иначе «только трое» держалось бы ровно до первого нового администратора.
  // Выдаётся персональным override'ом в админке.
  all[PermissionCode.ProductionProgramEdit] = r === 'superadmin';
  // Шаблон подписей ПП по умолчанию (промт КАРМАНА #120): подставляется в НОВЫЕ
  // программы всего завода — тот же уклад, что и ведение плана: роль не даёт,
  // выдаётся поимённо.
  all[PermissionCode.ProductionProgramSignatureTemplatesEdit] = r === 'superadmin';
  // Дети — данные персональные, и видеть их должен узкий круг (владелец 21.11.2026):
  // суперадмин и хозяин модуля. Ни одна роль, включая admin и легаси `user`, прав
  // на детей не получает — выдаётся поимённо.
  all[PermissionCode.ChildrenView] = r === 'superadmin';
  all[PermissionCode.ChildrenEdit] = r === 'superadmin';
  // Организационный отдел видят все, но ведёт его хозяин модуля — роль (даже admin)
  // права на ведение не даёт.
  all[PermissionCode.OrganizationEdit] = r === 'superadmin';
  return all;
}

export async function getEffectivePermissionsForUser(userId: string): Promise<Record<string, boolean>> {
  const u = await getEmployeeAuthById(userId);
  if (!u || !u.accessEnabled) return {};

  const role = normalizeRole(u.login, u.systemRole);
  if (isSuperadminLogin(u.login)) return defaultPermissionsForRole('superadmin');
  const base = defaultPermissionsForRole(role);

  const overrides = await db
    .select({ permCode: userPermissions.permCode, allowed: userPermissions.allowed })
    .from(userPermissions)
    .where(eq(userPermissions.userId, userId))
    .limit(10_000);

  for (const o of overrides) base[o.permCode] = !!o.allowed;

  // Временные делегирования: если есть активное делегирование permCode -> userId, считаем permCode=true.
  const now = Date.now();
  const delegations = await db
    .select({ permCode: permissionDelegations.permCode })
    .from(permissionDelegations)
    .where(
      and(
        eq(permissionDelegations.toUserId, userId),
        lt(permissionDelegations.startsAt, now + 1),
        gt(permissionDelegations.endsAt, now),
        isNull(permissionDelegations.revokedAt),
      ),
    )
    .limit(10_000);
  for (const d of delegations) base[d.permCode] = true;

  // Политика безопасности: admin-only коды доступны только admin/superadmin.
  if (role !== 'admin' && role !== 'superadmin') {
    base[PermissionCode.ChatAdminView] = false;
    base[PermissionCode.ChatExport] = false;
    base[PermissionCode.WorkshopsManage] = false;
    base[PermissionCode.WorkshopRepairTemplatesEdit] = false;
    base[PermissionCode.WarehouseLocationsManage] = false;
    base[PermissionCode.MovementsRevert] = false;
  } else {
    base[PermissionCode.ChatAdminView] = true;
    base[PermissionCode.ChatExport] = true;
  }
  // Граница по РОЛИ, а не по праву: админские двери веб-админа (пользователи и
  // клиенты) — только супер-админ (решение владельца 15.12.2026). Поимённое
  // выдание права их НЕ обходит: иначе «только суперадмин» держалось бы ровно
  // до первого выданного права, а граница должна быть одна.
  if (role !== 'superadmin') base[PermissionCode.AdminUsersManage] = false;
  if (role !== 'superadmin') base[PermissionCode.ClientsManage] = false;

  return base;
}

export async function hasPermission(userId: string, perm: string): Promise<boolean> {
  const perms = await getEffectivePermissionsForUser(userId);
  return perms[perm] === true;
}


