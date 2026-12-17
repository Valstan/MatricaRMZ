import { Router } from 'express';
import { z } from 'zod';
import { and, eq, isNull } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';

import { isAssignableSystemRole } from '@matricarmz/shared';
import { db } from '../database/db.js';
import { permissionDelegations, permissions, userPermissions } from '../database/schema.js';
import { hashPassword } from '../auth/password.js';
import { requireAuth, requirePermissionForPaths, type AuthenticatedRequest } from '../auth/middleware.js';
import { PermissionCode, defaultPermissionsForRole, getEffectivePermissionsForUser, hasPermission } from '../auth/permissions.js';
import {
  createEmployeeEntity,
  emitEmployeeSyncSnapshot,
  emitEmployeesSyncSnapshotAll,
  ensureEmployeeAuthDefs,
  getEmployeeAuthById,
  setEmployeeSectionAccessOne,
  getEmployeeProfileById,
  getEmployeeTypeId,
  getSuperadminUserId,
  isLoginTaken,
  isSuperadminLogin,
  listEmployeesAuth,
  normalizeRole,
  revokeAccount,
  seedSectionAccessIfMissing,
  setEmployeeAuth,
  setEmployeeDeleteRequest,
  setEmployeeFullName,
  setEmployeeProfile,
} from '../services/employeeAuthService.js';
import { detachIncomingLinksAndSoftDeleteEntity } from '../services/adminMasterdataService.js';
import { reassignUserReferences } from '../services/userDeletionService.js';
import {
  getUserChangeRequest,
  listPendingUserChangeRequests,
  markUserChangeRequestDecided,
  submitUserChangeRequest,
  type UserChangePayload,
} from '../services/userChangeRequestService.js';

export const adminUsersRouter = Router();

adminUsersRouter.use(requireAuth);
// Гейт — только на разделы ЭТОГО роутера. Роутер смонтирован на общем префиксе
// `/admin` (рядом с `/admin/masterdata` и `/admin/clients`), и гейт на весь префикс
// закрывал бы соседние разделы чужим правом: кладовщик с `employees.dedupe` получал
// 403 «forbidden» в диалоге дублей (жалоба владельца 17.11.2026).
adminUsersRouter.use(requirePermissionForPaths(PermissionCode.AdminUsersManage, ['/users', '/permissions', '/delegations']));

function roleLevel(role: string) {
  const r = String(role ?? '').toLowerCase();
  if (r === 'superadmin') return 2;
  if (r === 'admin') return 1;
  return 0;
}

// Admin (level 1) manages only rank-and-file accounts — legacy 'user', operator
// roles, 'pending', no-access 'employee' — never fellow admins. Used to gate
// delete/permissions/manage paths; the old literal `targetRole !== 'user'`
// broke the moment accounts started getting real roles instead of 'user'.
function isAdminManageableTarget(targetRole: string): boolean {
  return roleLevel(targetRole) === 0;
}

function ensureManageAllowed(args: {
  actorId: string;
  actorRole: string;
  targetId: string;
  targetLogin: string;
  targetRole: string;
  allowSelfPasswordOnly?: boolean;
  touchingRoleOrAccess: boolean;
}) {
  const actorLevel = roleLevel(args.actorRole);
  const targetLevel = roleLevel(args.targetRole);

  if (actorLevel < 1) return { ok: false as const, error: 'только для админов' };

  if (args.actorId === args.targetId) {
    if (actorLevel >= 2) return { ok: true as const };
    if (args.allowSelfPasswordOnly && !args.touchingRoleOrAccess) return { ok: true as const };
    return { ok: false as const, error: 'нельзя менять собственный доступ или роль' };
  }

  if (isSuperadminLogin(args.targetLogin) && args.touchingRoleOrAccess && actorLevel < 2) {
    return { ok: false as const, error: 'роль супер-админа неизменна' };
  }

  if (actorLevel === 1 && targetLevel > 0) {
    return { ok: false as const, error: 'администратор не может управлять другими админами' };
  }

  return { ok: true as const };
}

async function requestUserDelete(args: { actor: AuthenticatedRequest['user']; targetId: string }) {
  const actor = args.actor;
  const actorRole = String(actor?.role ?? '').toLowerCase();
  if (!actor?.id) return { ok: false as const, error: 'требуется авторизация' };
  if (actor.id === args.targetId) return { ok: false as const, error: 'нельзя удалить самого себя' };

  const target = await getEmployeeAuthById(args.targetId);
  if (!target) return { ok: false as const, error: 'сотрудник не найден' };
  const targetRole = normalizeRole(target.login, target.systemRole);
  if (targetRole === 'superadmin' || isSuperadminLogin(target.login)) {
    return { ok: false as const, error: 'супер-админ защищен' };
  }
  if (actorRole === 'admin' && !isAdminManageableTarget(targetRole)) {
    return { ok: false as const, error: 'администратор не может удалять админов' };
  }

  await setEmployeeDeleteRequest(args.targetId, {
    requestedAt: Date.now(),
    requestedById: actor.id,
    requestedByUsername: actor.username,
  });
  return { ok: true as const, mode: 'requested' as const };
}

async function cancelUserDelete(args: { actor: AuthenticatedRequest['user']; targetId: string }) {
  if (!args.actor?.id) return { ok: false as const, error: 'требуется авторизация' };
  await setEmployeeDeleteRequest(args.targetId, {
    requestedAt: null,
    requestedById: null,
    requestedByUsername: null,
  });
  return { ok: true as const, mode: 'cancelled' as const };
}

async function confirmUserDelete(args: { actor: AuthenticatedRequest['user']; targetId: string }) {
  const actor = args.actor;
  if (!actor?.id) return { ok: false as const, error: 'требуется авторизация' };
  if (actor.id === args.targetId) return { ok: false as const, error: 'нельзя удалить самого себя' };
  const target = await getEmployeeAuthById(args.targetId);
  if (!target) return { ok: false as const, error: 'сотрудник не найден' };
  const targetRole = normalizeRole(target.login, target.systemRole);
  if (targetRole === 'superadmin' || isSuperadminLogin(target.login)) {
    return { ok: false as const, error: 'супер-админ защищен' };
  }

  const superadminId = await getSuperadminUserId();
  if (!superadminId) return { ok: false as const, error: 'супер-админ не найден' };
  const superadmin = await getEmployeeAuthById(superadminId);
  const superadminUsername = superadmin?.fullName || superadmin?.login || superadminId;

  await reassignUserReferences({
    fromUserId: args.targetId,
    toUserId: superadminId,
    toUsername: superadminUsername,
    actor: { id: actor.id, username: actor.username, role: actor.role ?? 'superadmin' },
  });

  const r = await detachIncomingLinksAndSoftDeleteEntity({ id: actor.id, username: actor.username, role: actor.role ?? 'superadmin' }, args.targetId);
  if (!r.ok) return r;
  // Отзыв входа — внутри detach (связка «карточки нет ⇒ входа нет»): soft-delete
  // строки users, снятие логина с уникальности, удаление секрета и настроек.
  return { ok: true as const, mode: 'deleted' as const };
}

/**
 * B3/R4b: дверь полного набора ЗАКРЫТА ГРОМКО.
 *
 * До cutover это была легальная форма для сборок, не знающих о дельте. После
 * cutover клиент строит набор из своей (замороженной) EAV-реплики — один клик
 * молча откатывал бы всё выданное после заморозки. Поэтому отказ с требованием
 * обновить программу, а не тихий откат и не запись. Единственная живая форма —
 * дельта-дверь `/users/:id/section-access/one` (базу считает сервер).
 */
adminUsersRouter.post('/users/:id/section-access', async (_req, res) => {
  return res.status(410).json({ ok: false, error: 'обновите программу: полный набор доступов больше не принимается, выдавайте доступы по одному разделу' });
});

/**
 * B3/R4a: та же дверь, но правкой одного раздела. Клиент присылает ТОЛЬКО
 * правку; базу набора сервер берёт у себя, из строгой таблицы.
 *
 * Зачем вторая дверь вместо переделки первой. Полный набор остаётся легальной
 * формой для сборок в парке, которые о дельте ещё не знают, — сломать их
 * означало бы отобрать у админа единственный способ выдать доступ. А новая
 * форма снимает окно, в котором протухший клиент откатывает чужие правки
 * (подробности — в доке `setEmployeeSectionAccessOne`). На R4b дверь полного
 * набора закрывается ГРОМКО («обновите программу»), а не тихим откатом.
 */
adminUsersRouter.post('/users/:id/section-access/one', async (req, res) => {
  try {
    const actor = (req as unknown as AuthenticatedRequest).user;
    const actorRole = String(actor?.role ?? '').toLowerCase();
    if (actorRole !== 'superadmin') {
      return res.status(403).json({ ok: false, error: 'доступами по разделам управляет только супер-админ' });
    }
    const id = String(req.params.id || '');
    if (!id) return res.status(400).json({ ok: false, error: 'id не указан' });

    const parsed = z
      .object({ sectionId: z.string(), level: z.union([z.literal('viewer'), z.literal('editor'), z.null()]) })
      .safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });

    const r = await setEmployeeSectionAccessOne(id, parsed.data.sectionId, parsed.data.level);
    if (!r.ok) return res.status(400).json(r);
    await emitEmployeeSyncSnapshot(id);
    return res.json({ ok: true, membership: r.membership });
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e) });
  }
});

adminUsersRouter.get('/users', async (_req, res) => {
  try {
    const list = await listEmployeesAuth();
    if (!list.ok) return res.status(500).json({ ok: false, error: list.error });
    const users = list.rows.map((r) => {
      const role = normalizeRole(r.login, r.systemRole);
      const username = r.fullName || r.login || r.id;
      return {
        id: r.id,
        username,
        login: r.login,
        fullName: r.fullName,
        role,
        isActive: r.accessEnabled,
        deleteRequestedAt: r.deleteRequestedAt ?? null,
        deleteRequestedById: r.deleteRequestedById ?? null,
        deleteRequestedByUsername: r.deleteRequestedByUsername ?? null,
      };
    });
    return res.json({ ok: true, users });
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e) });
  }
});

adminUsersRouter.get('/users/access-report', async (_req, res) => {
  try {
    const list = await listEmployeesAuth();
    if (!list.ok) return res.status(500).json({ ok: false, error: list.error });
    const rows = list.rows
      .map((r) => {
        const role = normalizeRole(r.login, r.systemRole);
        const username = r.fullName || r.login || r.id;
        return {
          id: r.id,
          fullName: r.fullName ?? '',
          username,
          login: r.login ?? '',
          role,
          isActive: r.accessEnabled === true,
        };
      })
      .filter((r) => r.isActive && r.role !== 'pending');
    return res.json({ ok: true, rows });
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e) });
  }
});

adminUsersRouter.post('/users/sync-snapshot', async (_req, res) => {
  try {
    const r = await emitEmployeesSyncSnapshotAll();
    return res.json(r);
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e) });
  }
});

adminUsersRouter.post('/users', async (req, res) => {
  try {
    const schema = z.object({
      employeeId: z.string().uuid().optional(),
      fullName: z.string().max(200).optional(),
      login: z.string().min(1).max(100),
      password: z.string().min(6).max(500),
      role: z.string().min(1).max(50).default('viewer'),
      accessEnabled: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });

    const actor = (req as unknown as AuthenticatedRequest).user;
    const actorRole = String(actor?.role ?? '').toLowerCase();
    const login = parsed.data.login.trim().toLowerCase();
    const role = parsed.data.role.trim().toLowerCase();
    const accessEnabled = parsed.data.accessEnabled ?? true;

    if (await isLoginTaken(login)) return res.status(409).json({ ok: false, error: 'логин уже существует' });

    // 'create' targeting an entity that already HAS credentials would silently
    // overwrite them via setEmployeeAuth (incl. through the approval queue,
    // where the decider can't see the id points at a live account). Creating a
    // login for a credential-less employee card stays allowed.
    if (parsed.data.employeeId) {
      const target = await getEmployeeAuthById(parsed.data.employeeId);
      if (target?.login) return res.status(409).json({ ok: false, error: 'у этого сотрудника уже есть учётная запись' });
    }

    const actorLevel = roleLevel(actorRole);
    if (actorLevel < 1 || !actor?.id) return res.status(403).json({ ok: false, error: 'недостаточно прав' });
    // АДМИНИСТРАТИВНОЕ ДЕЙСТВИЕ — ТОЛЬКО СУПЕРАДМИН (решение владельца 15.12.2026).
    // Граница по РОЛИ, а не по праву: право `admin.users.manage` есть и у роли
    // `admin`, но заводить учётные записи может только супер-админ. Проверка
    // на сервере ⇒ некомпанионный клиент получает отказ, а не «кнопки нет».
    if (actorLevel < 2) {
      return res.status(403).json({ ok: false, error: 'добавление пользователей — только супер-админ' });
    }
    if (isSuperadminLogin(login) && actorLevel < 2) {
      return res.status(403).json({ ok: false, error: 'логин супер-админа зарезервирован' });
    }
    if (!isAssignableSystemRole(actorRole, role)) {
      return res.status(403).json({ ok: false, error: 'эта роль недоступна для назначения' });
    }

    // RBAC #474 M4: a non-superadmin admin proposes the new user; a superadmin
    // (later also the HR-head) approves it. Password is hashed at submit time —
    // never store the plaintext in the request queue.
    if (actorLevel === 1) {
      const newId = parsed.data.employeeId ?? randomUUID();
      const passwordHash = await hashPassword(parsed.data.password);
      const r = await submitUserChangeRequest({
        actor: { id: actor.id, username: actor.username },
        rowId: newId,
        payload: {
          kind: 'create',
          data: {
            employeeId: newId,
            login,
            passwordHash,
            fullName: parsed.data.fullName ?? null,
            role,
            accessEnabled: false,
          },
        },
      });
      return res.json({ ok: true, mode: 'requested', message: r.message });
    }

    const passwordHash = await hashPassword(parsed.data.password);
    let employeeId = parsed.data.employeeId;
    const ts = Date.now();

    if (!employeeId) {
      const employeeTypeId = await getEmployeeTypeId();
      if (!employeeTypeId) return res.status(500).json({ ok: false, error: 'тип сотрудника не найден' });
      employeeId = randomUUID();
      const created = await createEmployeeEntity(employeeId, ts);
      if (!created.ok) return res.status(500).json({ ok: false, error: created.error });
    }

    await ensureEmployeeAuthDefs();
    // Only superadmin reaches here (admins go through the approval queue above).
    await setEmployeeAuth(employeeId, {
      login,
      passwordHash,
      systemRole: role,
      accessEnabled,
    });
    await seedSectionAccessIfMissing(employeeId, role);
    if (parsed.data.fullName) await setEmployeeFullName(employeeId, parsed.data.fullName);

    return res.json({ ok: true, id: employeeId });
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e) });
  }
});

adminUsersRouter.post('/users/:id/delete', async (req, res) => {
  try {
    const actor = (req as unknown as AuthenticatedRequest).user;
    const id = String(req.params.id || '');
    if (!id) return res.status(400).json({ ok: false, error: 'id не указан' });
    if (!actor?.id) return res.status(401).json({ ok: false, error: 'требуется авторизация' });
    const actorRole = String(actor.role ?? '').toLowerCase();
    if (!(await hasPermission(actor.id, PermissionCode.EmployeesCreate))) {
      return res.status(403).json({ ok: false, error: 'доступ запрещен' });
    }
    if (actorRole === 'superadmin') {
      const r = await confirmUserDelete({ actor, targetId: id });
      return res.json(r);
    }
    const r = await requestUserDelete({ actor, targetId: id });
    return res.json(r);
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e) });
  }
});

adminUsersRouter.post('/users/:id/delete-request', async (req, res) => {
  try {
    const actor = (req as unknown as AuthenticatedRequest).user;
    const id = String(req.params.id || '');
    if (!id) return res.status(400).json({ ok: false, error: 'id не указан' });
    if (!actor?.id) return res.status(401).json({ ok: false, error: 'требуется авторизация' });
    if (!(await hasPermission(actor.id, PermissionCode.EmployeesCreate))) {
      return res.status(403).json({ ok: false, error: 'доступ запрещен' });
    }
    const r = await requestUserDelete({ actor, targetId: id });
    return res.json(r);
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e) });
  }
});

adminUsersRouter.post('/users/:id/delete-confirm', async (req, res) => {
  try {
    const actor = (req as unknown as AuthenticatedRequest).user;
    const id = String(req.params.id || '');
    if (!id) return res.status(400).json({ ok: false, error: 'id не указан' });
    if (!actor?.id) return res.status(401).json({ ok: false, error: 'требуется авторизация' });
    if (!(await hasPermission(actor.id, PermissionCode.EmployeesCreate))) {
      return res.status(403).json({ ok: false, error: 'доступ запрещен' });
    }
    if (String(actor.role ?? '').toLowerCase() !== 'superadmin') {
      return res.status(403).json({ ok: false, error: 'только для супер-админа' });
    }
    const r = await confirmUserDelete({ actor, targetId: id });
    return res.json(r);
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e) });
  }
});

adminUsersRouter.post('/users/:id/delete-cancel', async (req, res) => {
  try {
    const actor = (req as unknown as AuthenticatedRequest).user;
    const id = String(req.params.id || '');
    if (!id) return res.status(400).json({ ok: false, error: 'id не указан' });
    if (!actor?.id) return res.status(401).json({ ok: false, error: 'требуется авторизация' });
    if (!(await hasPermission(actor.id, PermissionCode.EmployeesCreate))) {
      return res.status(403).json({ ok: false, error: 'доступ запрещен' });
    }
    if (String(actor.role ?? '').toLowerCase() !== 'superadmin') {
      return res.status(403).json({ ok: false, error: 'только для супер-админа' });
    }
    const r = await cancelUserDelete({ actor, targetId: id });
    return res.json(r);
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e) });
  }
});

adminUsersRouter.post('/users/pending/approve', async (req, res) => {
  try {
    const schema = z.object({
      pendingUserId: z.string().uuid(),
      action: z.enum(['approve', 'merge']),
      role: z.string().min(1).max(50).optional(),
      targetUserId: z.string().uuid().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });

    const actor = (req as unknown as AuthenticatedRequest).user;
    const actorRole = String(actor?.role ?? '').toLowerCase();
    const actorLevel = roleLevel(actorRole);
    if (actorLevel < 1) return res.status(403).json({ ok: false, error: 'только для админов' });
    // ОДОБРЕНИЕ ПОЛЬЗОВАТЕЛЯ — ТОЛЬКО СУПЕРАДМИН (решение владельца 15.12.2026,
    // отдельное от правила «интерфейс одинаков для всех»): одобрение открывает
    // доступ к программе, а это административное действие. Проверка по роли и на
    // сервере ⇒ некомпанионный клиент получает отказ.
    if (actorLevel < 2) {
      return res.status(403).json({ ok: false, error: 'одобрение пользователей — только супер-админ' });
    }

    const pendingId = parsed.data.pendingUserId;
    const pending = await getEmployeeAuthById(pendingId);
    if (!pending) return res.status(404).json({ ok: false, error: 'пользователь pending не найден' });
    const pendingRole = normalizeRole(pending.login, pending.systemRole);
    if (pendingRole !== 'pending') return res.status(400).json({ ok: false, error: 'пользователь не имеет статуса pending' });

    if (parsed.data.action === 'approve') {
      // Default deliberately read-only: one-click approve used to mint the
      // legacy full-access 'user' — that's how it kept coming back (2026-08-28).
      // The actor check also closes the hole where a plain admin could approve
      // straight to 'admin' via direct API call.
      const role = (parsed.data.role ?? 'viewer').trim().toLowerCase();
      if (!isAssignableSystemRole(actorRole, role)) {
        return res.status(403).json({ ok: false, error: 'эта роль недоступна для назначения' });
      }
      await setEmployeeAuth(pendingId, { systemRole: role, accessEnabled: true });
      await seedSectionAccessIfMissing(pendingId, role);
      await emitEmployeeSyncSnapshot(pendingId);
      return res.json({ ok: true });
    }

    const targetUserId = parsed.data.targetUserId;
    if (!targetUserId) return res.status(400).json({ ok: false, error: 'идентификатор целевого пользователя обязателен для объединения' });
    const target = await getEmployeeAuthById(targetUserId);
    if (!target) return res.status(404).json({ ok: false, error: 'целевой пользователь не найден' });
    // Ветка merge переписывала профиль ЛЮБОГО аккаунта, включая суперадмина, без
    // проверки старшинства — единственная запись в adminUsers мимо
    // ensureManageAllowed. (аудит 2026-08-29)
    const mergeGate = ensureManageAllowed({
      actorId: String(actor.id),
      actorRole,
      targetId: targetUserId,
      targetLogin: target.login,
      targetRole: normalizeRole(target.login, target.systemRole),
      touchingRoleOrAccess: false,
    });
    if (!mergeGate.ok) return res.status(403).json({ ok: false, error: mergeGate.error });

    const pendingProfile = await getEmployeeProfileById(pendingId);
    if (pendingProfile) {
      const patch: { fullName?: string | null; position?: string | null; sectionName?: string | null; chatDisplayName?: string | null } = {};
      if (pendingProfile.fullName?.trim()) patch.fullName = pendingProfile.fullName.trim();
      if (pendingProfile.position?.trim()) patch.position = pendingProfile.position.trim();
      if (pendingProfile.sectionName?.trim()) patch.sectionName = pendingProfile.sectionName.trim();
      if (pendingProfile.chatDisplayName?.trim()) patch.chatDisplayName = pendingProfile.chatDisplayName.trim();
      if (Object.keys(patch).length > 0) {
        const r = await setEmployeeProfile(targetUserId, patch);
        if (!r.ok) return res.status(500).json({ ok: false, error: r.error });
      }
    }

    // B3/R4b: merge-поток гасит поглощённую учётку отзывом, а не ролью 'merged':
    // CHECK каталога ролей её бы отверг, а EAV-маркер после cutover всё равно никто
    // не читает (писатели strict, читатели strict/EAV-сырец для roleReport).
    const revoked = await revokeAccount(pendingId);
    if (!revoked.ok) return res.status(500).json({ ok: false, error: revoked.error });
    return res.json({ ok: true });
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e) });
  }
});

adminUsersRouter.patch('/users/:id', async (req, res) => {
  try {
    const schema = z.object({
      login: z.string().min(1).max(100).optional(),
      fullName: z.string().max(200).optional(),
      role: z.string().min(1).max(50).optional(),
      accessEnabled: z.boolean().optional(),
      password: z.string().min(6).max(500).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });

    const id = String(req.params.id || '');
    if (!id) return res.status(400).json({ ok: false, error: 'id не указан' });

    const target = await getEmployeeAuthById(id);
    if (!target) return res.status(404).json({ ok: false, error: 'сотрудник не найден' });

    const actor = (req as unknown as AuthenticatedRequest).user;
    const actorId = String(actor?.id ?? '');
    const actorRole = String(actor?.role ?? '').toLowerCase();
    const targetRole = normalizeRole(target.login, target.systemRole);

    const touchingRoleOrAccess = parsed.data.role !== undefined || parsed.data.accessEnabled !== undefined;
    const manageGate = ensureManageAllowed({
      actorId,
      actorRole,
      targetId: id,
      targetLogin: target.login,
      targetRole,
      allowSelfPasswordOnly: true,
      touchingRoleOrAccess,
    });
    if (!manageGate.ok) return res.status(403).json({ ok: false, error: manageGate.error });

    if (parsed.data.login && (await isLoginTaken(parsed.data.login, id))) {
      return res.status(409).json({ ok: false, error: 'логин уже существует' });
    }
    if (parsed.data.login && isSuperadminLogin(parsed.data.login) && roleLevel(actorRole) < 2) {
      return res.status(403).json({ ok: false, error: 'логин супер-админа зарезервирован' });
    }

    // RBAC #474 M4: a non-superadmin admin proposes the edit; a superadmin
    // approves it. Password is hashed at submit — never queue the plaintext.
    if (actorRole !== 'superadmin') {
      if (parsed.data.role !== undefined && !isAssignableSystemRole(actorRole, parsed.data.role.trim().toLowerCase())) {
        return res.status(403).json({ ok: false, error: 'эта роль недоступна для назначения' });
      }
      const data: Record<string, unknown> = {};
      if (parsed.data.login !== undefined) data['login'] = parsed.data.login.trim().toLowerCase();
      if (parsed.data.fullName !== undefined) data['fullName'] = parsed.data.fullName;
      if (parsed.data.role !== undefined) data['role'] = parsed.data.role.trim().toLowerCase();
      if (parsed.data.accessEnabled !== undefined) data['accessEnabled'] = parsed.data.accessEnabled;
      if (parsed.data.password) data['passwordHash'] = await hashPassword(parsed.data.password);
      if (Object.keys(data).length === 0) return res.status(400).json({ ok: false, error: 'нет изменений' });
      const before = JSON.stringify({
        login: target.login,
        fullName: target.fullName ?? null,
        role: targetRole,
        accessEnabled: target.accessEnabled,
      });
      const r = await submitUserChangeRequest({
        actor: { id: actorId, username: actor?.username },
        rowId: id,
        payload: { kind: 'update', data },
        beforeJson: before,
      });
      return res.json({ ok: true, mode: 'requested', message: r.message });
    }

    // Only superadmin reaches here (admins go through the approval queue above).
    if (parsed.data.role !== undefined && !isAssignableSystemRole(actorRole, parsed.data.role.trim().toLowerCase())) {
      return res.status(403).json({ ok: false, error: 'эта роль недоступна для назначения' });
    }
    if (parsed.data.password) {
      await setEmployeeAuth(id, { passwordHash: await hashPassword(parsed.data.password) });
    }
    if (parsed.data.role || parsed.data.accessEnabled !== undefined || parsed.data.login) {
      const patch: { login?: string | null; systemRole?: string | null; accessEnabled?: boolean | null } = {};
      if (parsed.data.login !== undefined) patch.login = parsed.data.login ? parsed.data.login.trim().toLowerCase() : null;
      if (parsed.data.role !== undefined) patch.systemRole = parsed.data.role.trim().toLowerCase();
      if (parsed.data.accessEnabled !== undefined) patch.accessEnabled = parsed.data.accessEnabled;
      await setEmployeeAuth(id, patch);
      if (patch.systemRole) await seedSectionAccessIfMissing(id, patch.systemRole);
    }
    if (parsed.data.fullName) await setEmployeeFullName(id, parsed.data.fullName);

    return res.json({ ok: true });
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e) });
  }
});

// RBAC #474 M4: apply an approved user change request (create/update) as superadmin.
async function applyUserChange(payload: UserChangePayload, rowId: string): Promise<{ ok: boolean; error?: string }> {
  const data = payload.data ?? {};
  const login = String(data['login'] ?? '').trim().toLowerCase();

  if (payload.kind === 'create') {
    if (login && (await isLoginTaken(login))) return { ok: false, error: 'логин уже существует' };
    const createRole = String(data['role'] ?? 'viewer').trim().toLowerCase();
    // The decider is a superadmin; legacy queue rows may still carry 'user'.
    if (!isAssignableSystemRole('superadmin', createRole)) {
      return { ok: false, error: `роль «${createRole}» недоступна для назначения — отклоните заявку` };
    }
    const employeeId = String(data['employeeId'] ?? rowId);
    const employeeTypeId = await getEmployeeTypeId();
    if (!employeeTypeId) return { ok: false, error: 'тип сотрудника не найден' };
    const existing = await getEmployeeAuthById(employeeId);
    // Same overwrite guard as at submit — the queue may hold rows crafted
    // before the guard existed.
    if (existing?.login) return { ok: false, error: 'у этого сотрудника уже есть учётная запись — отклоните заявку' };
    if (!existing) {
      const created = await createEmployeeEntity(employeeId, Date.now());
      if (!created.ok) return { ok: false, error: created.error };
    }
    await ensureEmployeeAuthDefs();
    await setEmployeeAuth(employeeId, {
      login,
      passwordHash: String(data['passwordHash'] ?? ''),
      systemRole: createRole,
      accessEnabled: data['accessEnabled'] === true,
    });
    await seedSectionAccessIfMissing(employeeId, createRole);
    if (data['fullName']) await setEmployeeFullName(employeeId, String(data['fullName']));
    return { ok: true };
  }

  // update
  const target = await getEmployeeAuthById(rowId);
  if (!target) return { ok: false, error: 'сотрудник не найден' };
  if (data['login'] !== undefined && login && (await isLoginTaken(login, rowId))) {
    return { ok: false, error: 'логин уже существует' };
  }
  if (data['passwordHash']) await setEmployeeAuth(rowId, { passwordHash: String(data['passwordHash']) });
  const patch: { login?: string | null; systemRole?: string | null; accessEnabled?: boolean | null } = {};
  if (data['login'] !== undefined) patch.login = login || null;
  if (data['role'] !== undefined) {
    const updateRole = String(data['role']).trim().toLowerCase() || 'viewer';
    if (!isAssignableSystemRole('superadmin', updateRole)) {
      return { ok: false, error: `роль «${updateRole}» недоступна для назначения — отклоните заявку` };
    }
    patch.systemRole = updateRole;
  }
  if (data['accessEnabled'] !== undefined) patch.accessEnabled = data['accessEnabled'] === true;
  if (Object.keys(patch).length > 0) await setEmployeeAuth(rowId, patch);
  if (patch.systemRole) await seedSectionAccessIfMissing(rowId, patch.systemRole);
  if (data['fullName'] !== undefined && data['fullName']) await setEmployeeFullName(rowId, String(data['fullName']));
  return { ok: true };
}

adminUsersRouter.get('/users/change-requests', async (_req, res) => {
  try {
    const rows = await listPendingUserChangeRequests();
    return res.json({ ok: true, requests: rows });
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e) });
  }
});

adminUsersRouter.post('/users/change-requests/:id/decide', async (req, res) => {
  try {
    const actor = (req as unknown as AuthenticatedRequest).user;
    if (!actor?.id) return res.status(401).json({ ok: false, error: 'требуется авторизация' });
    if (String(actor.role ?? '').toLowerCase() !== 'superadmin') {
      return res.status(403).json({ ok: false, error: 'одобрение доступно только супер-админу' });
    }
    const schema = z.object({ action: z.enum(['approve', 'reject']), note: z.string().max(1000).optional() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
    const id = String(req.params.id || '');
    const reqRow = await getUserChangeRequest(id);
    if (!reqRow) return res.status(404).json({ ok: false, error: 'заявка не найдена' });
    if (reqRow.status !== 'pending') return res.status(400).json({ ok: false, error: `заявка уже ${reqRow.status}` });

    if (parsed.data.action === 'reject') {
      await markUserChangeRequestDecided({
        id,
        status: 'rejected',
        approver: { id: actor.id, username: actor.username },
        note: parsed.data.note ?? null,
      });
      return res.json({ ok: true, mode: 'rejected' });
    }

    if (!reqRow.payload) return res.status(400).json({ ok: false, error: 'некорректная заявка' });
    const applied = await applyUserChange(reqRow.payload, reqRow.rowId);
    if (!applied.ok) return res.status(400).json({ ok: false, error: applied.error });
    await markUserChangeRequestDecided({ id, status: 'applied', approver: { id: actor.id, username: actor.username } });
    return res.json({ ok: true, mode: 'applied' });
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e) });
  }
});

adminUsersRouter.get('/users/:id/permissions', async (req, res) => {
  try {
    const id = String(req.params.id || '');
    if (!id) return res.status(400).json({ ok: false, error: 'id не указан' });

    const userRow = await getEmployeeAuthById(id);
    if (!userRow) return res.status(404).json({ ok: false, error: 'сотрудник не найден' });
    const role = normalizeRole(userRow.login, userRow.systemRole);
    const username = userRow.fullName || userRow.login || id;

    const allCodes = Object.values(PermissionCode);
    const effective = await getEffectivePermissionsForUser(id);
    const base = defaultPermissionsForRole(role);

    const overrides = await db
      .select({ permCode: userPermissions.permCode, allowed: userPermissions.allowed })
      .from(userPermissions)
      .where(eq(userPermissions.userId, id))
      .limit(10_000);

    const overridesMap: Record<string, boolean> = {};
    for (const o of overrides) overridesMap[o.permCode] = !!o.allowed;

    return res.json({
      ok: true,
      user: { id, username, login: userRow.login, role, isActive: userRow.accessEnabled },
      allCodes,
      base,
      overrides: overridesMap,
      effective,
    });
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e) });
  }
});

adminUsersRouter.put('/users/:id/permissions', async (req, res) => {
  try {
    const schema = z.object({
      // map permCode -> allowed(true/false)
      set: z.record(z.boolean()),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });

    const id = String(req.params.id || '');
    if (!id) return res.status(400).json({ ok: false, error: 'id не указан' });

    const actor = (req as unknown as AuthenticatedRequest).user;
    const actorId = String(actor?.id ?? '');
    const actorRole = String(actor?.role ?? '').toLowerCase();

    const target = await getEmployeeAuthById(id);
    if (!target) return res.status(404).json({ ok: false, error: 'сотрудник не найден' });
    const targetRole = normalizeRole(target.login, target.systemRole);

    const manageGate = ensureManageAllowed({
      actorId,
      actorRole,
      targetId: id,
      targetLogin: target.login,
      targetRole,
      allowSelfPasswordOnly: false,
      touchingRoleOrAccess: true,
    });
    if (!manageGate.ok) return res.status(403).json({ ok: false, error: manageGate.error });

    // policy: `admin.users.manage` только для role=admin/superadmin
    if (Object.prototype.hasOwnProperty.call(parsed.data.set, PermissionCode.AdminUsersManage)) {
      if (targetRole !== 'admin' && targetRole !== 'superadmin' && parsed.data.set[PermissionCode.AdminUsersManage] === true) {
        return res.status(400).json({ ok: false, error: 'admin.users.manage доступен только для роли admin' });
      }
    }
    // policy: chat admin permissions only for admin/superadmin
    if (Object.prototype.hasOwnProperty.call(parsed.data.set, PermissionCode.ChatAdminView)) {
      const next = parsed.data.set[PermissionCode.ChatAdminView];
      if ((targetRole === 'admin' || targetRole === 'superadmin') && next === false) {
        return res.status(400).json({ ok: false, error: 'для ролей админа требуется chat.admin.view' });
      }
      if (targetRole !== 'admin' && targetRole !== 'superadmin' && next === true) {
        return res.status(400).json({ ok: false, error: 'chat.admin.view доступен только для роли admin' });
      }
    }
    if (Object.prototype.hasOwnProperty.call(parsed.data.set, PermissionCode.ChatExport)) {
      const next = parsed.data.set[PermissionCode.ChatExport];
      if ((targetRole === 'admin' || targetRole === 'superadmin') && next === false) {
        return res.status(400).json({ ok: false, error: 'для ролей админа требуется chat.export' });
      }
      if (targetRole !== 'admin' && targetRole !== 'superadmin' && next === true) {
        return res.status(400).json({ ok: false, error: 'chat.export доступен только для роли admin' });
      }
    }

    if (actorRole === 'admin' && !isAdminManageableTarget(targetRole)) {
      return res.status(403).json({ ok: false, error: 'администратор не может управлять правами других админов' });
    }

    const ts = Date.now();
    const entries = Object.entries(parsed.data.set);
    for (const [permCode, allowed] of entries) {
      await db
        .insert(userPermissions)
        .values({ id: randomUUID(), userId: id, permCode, allowed: !!allowed, createdAt: ts })
        .onConflictDoUpdate({
          target: [userPermissions.userId, userPermissions.permCode],
          set: { allowed: !!allowed, createdAt: ts },
        });
    }
    return res.json({ ok: true });
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e) });
  }
});

adminUsersRouter.post('/permissions/seed', async (_req, res) => {
  try {
    const ts = Date.now();
    const codes: [string, string][] = Object.values(PermissionCode).map((c) => [c, c]);
    for (const [code, description] of codes) {
      await db
        .insert(permissions)
        .values({ code, description, createdAt: ts })
        .onConflictDoNothing();
    }
    return res.json({ ok: true, count: codes.length });
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e) });
  }
});

// -----------------------------
// Permission delegations (временные делегирования прав)
// -----------------------------

adminUsersRouter.get('/users/:id/delegations', async (req, res) => {
  try {
    const id = String(req.params.id || '');
    if (!id) return res.status(400).json({ ok: false, error: 'id не указан' });

    const actor = (req as unknown as AuthenticatedRequest).user;
    const actorId = String(actor?.id ?? '');
    const actorRole = String(actor?.role ?? '');

    const target = await getEmployeeAuthById(id);
    if (!target) return res.status(404).json({ ok: false, error: 'сотрудник не найден' });
    const targetRole = normalizeRole(target.login, target.systemRole);
    const gate = ensureManageAllowed({
      actorId,
      actorRole,
      targetId: id,
      targetLogin: target.login,
      targetRole,
      allowSelfPasswordOnly: false,
      touchingRoleOrAccess: true,
    });
    if (!gate.ok) return res.status(403).json({ ok: false, error: gate.error });

    const rows = await db
      .select({
        id: permissionDelegations.id,
        fromUserId: permissionDelegations.fromUserId,
        toUserId: permissionDelegations.toUserId,
        permCode: permissionDelegations.permCode,
        startsAt: permissionDelegations.startsAt,
        endsAt: permissionDelegations.endsAt,
        note: permissionDelegations.note,
        createdAt: permissionDelegations.createdAt,
        createdByUserId: permissionDelegations.createdByUserId,
        revokedAt: permissionDelegations.revokedAt,
        revokedByUserId: permissionDelegations.revokedByUserId,
        revokeNote: permissionDelegations.revokeNote,
      })
      .from(permissionDelegations)
      .where(eq(permissionDelegations.toUserId, id))
      .limit(2000);

    return res.json({ ok: true, delegations: rows });
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e) });
  }
});

adminUsersRouter.post('/delegations', async (req, res) => {
  try {
    const schema = z.object({
      fromUserId: z.string().uuid(),
      toUserId: z.string().uuid(),
      permCode: z.string().min(1).max(200),
      // ms epoch
      startsAt: z.number().int().optional(),
      endsAt: z.number().int(),
      note: z.string().max(2000).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });

    const actor = (req as unknown as AuthenticatedRequest).user;
    if (!actor?.id) return res.status(401).json({ ok: false, error: 'пользователь не найден' });
    const actorId = String(actor.id);
    const actorRole = String(actor.role ?? '').toLowerCase();

    const now = Date.now();
    const startsAt = parsed.data.startsAt ?? now;
    const endsAt = parsed.data.endsAt;
    if (endsAt <= startsAt) return res.status(400).json({ ok: false, error: 'дата окончания должна быть позже даты начала' });
    if (endsAt <= now) return res.status(400).json({ ok: false, error: 'дата окончания должна быть в будущем' });
    if (parsed.data.fromUserId === parsed.data.toUserId) return res.status(400).json({ ok: false, error: 'нельзя делегировать самому себе' });
    if (parsed.data.fromUserId === actorId || parsed.data.toUserId === actorId) {
      return res.status(403).json({ ok: false, error: 'нельзя изменить собственные разрешения' });
    }

    const fromUser = await getEmployeeAuthById(parsed.data.fromUserId);
    const toUser = await getEmployeeAuthById(parsed.data.toUserId);
    if (!fromUser || !toUser) return res.status(404).json({ ok: false, error: 'сотрудник не найден' });
    const fromRole = normalizeRole(fromUser.login, fromUser.systemRole);
    const toRole = normalizeRole(toUser.login, toUser.systemRole);

    const gateFrom = ensureManageAllowed({
      actorId,
      actorRole,
      targetId: parsed.data.fromUserId,
      targetLogin: fromUser.login,
      targetRole: fromRole,
      allowSelfPasswordOnly: false,
      touchingRoleOrAccess: true,
    });
    if (!gateFrom.ok) return res.status(403).json({ ok: false, error: gateFrom.error });
    const gateTo = ensureManageAllowed({
      actorId,
      actorRole,
      targetId: parsed.data.toUserId,
      targetLogin: toUser.login,
      targetRole: toRole,
      allowSelfPasswordOnly: false,
      touchingRoleOrAccess: true,
    });
    if (!gateTo.ok) return res.status(403).json({ ok: false, error: gateTo.error });

    // разрешаем делегировать только существующие permissions.code
    const permRow = await db
      .select({ code: permissions.code })
      .from(permissions)
      .where(eq(permissions.code, parsed.data.permCode))
      .limit(1);
    if (!permRow[0]) return res.status(400).json({ ok: false, error: 'неизвестный код permCode' });

    // sanity: делегирующий должен иметь это право сейчас (effective)
    const fromEffective = await getEffectivePermissionsForUser(parsed.data.fromUserId);
    if (fromEffective[parsed.data.permCode] !== true) {
      return res.status(400).json({ ok: false, error: 'у fromUser нет нужного разрешения' });
    }

    const id = randomUUID();
    await db.insert(permissionDelegations).values({
      id,
      fromUserId: parsed.data.fromUserId,
      toUserId: parsed.data.toUserId,
      permCode: parsed.data.permCode,
      startsAt,
      endsAt,
      note: parsed.data.note ?? null,
      createdAt: now,
      createdByUserId: actor.id,
      revokedAt: null,
      revokedByUserId: null,
      revokeNote: null,
    });

    return res.json({ ok: true, id });
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e) });
  }
});

adminUsersRouter.post('/delegations/:id/revoke', async (req, res) => {
  try {
    const schema = z.object({ note: z.string().max(2000).optional() });
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });

    const id = String(req.params.id || '');
    if (!id) return res.status(400).json({ ok: false, error: 'id не указан' });

    const actor = (req as unknown as AuthenticatedRequest).user;
    if (!actor?.id) return res.status(401).json({ ok: false, error: 'пользователь не найден' });
    const actorId = String(actor.id);
    const actorRole = String(actor.role ?? '').toLowerCase();

    const existing = await db
      .select({
        id: permissionDelegations.id,
        fromUserId: permissionDelegations.fromUserId,
        toUserId: permissionDelegations.toUserId,
        revokedAt: permissionDelegations.revokedAt,
      })
      .from(permissionDelegations)
      .where(eq(permissionDelegations.id, id))
      .limit(1);
    const delegation = existing[0];
    if (!delegation) return res.status(404).json({ ok: false, error: 'делегация не найдена' });
    if (delegation.revokedAt) return res.json({ ok: true });
    if (String(delegation.fromUserId) === actorId || String(delegation.toUserId) === actorId) {
      return res.status(403).json({ ok: false, error: 'нельзя изменить собственные разрешения' });
    }

    const fromUser = await getEmployeeAuthById(String(delegation.fromUserId));
    const toUser = await getEmployeeAuthById(String(delegation.toUserId));
    if (!fromUser || !toUser) return res.status(404).json({ ok: false, error: 'сотрудник не найден' });
    const fromRole = normalizeRole(fromUser.login, fromUser.systemRole);
    const toRole = normalizeRole(toUser.login, toUser.systemRole);

    const gateFrom = ensureManageAllowed({
      actorId,
      actorRole,
      targetId: String(delegation.fromUserId),
      targetLogin: fromUser.login,
      targetRole: fromRole,
      allowSelfPasswordOnly: false,
      touchingRoleOrAccess: true,
    });
    if (!gateFrom.ok) return res.status(403).json({ ok: false, error: gateFrom.error });
    const gateTo = ensureManageAllowed({
      actorId,
      actorRole,
      targetId: String(delegation.toUserId),
      targetLogin: toUser.login,
      targetRole: toRole,
      allowSelfPasswordOnly: false,
      touchingRoleOrAccess: true,
    });
    if (!gateTo.ok) return res.status(403).json({ ok: false, error: gateTo.error });

    const now = Date.now();
    await db
      .update(permissionDelegations)
      .set({ revokedAt: now, revokedByUserId: actor.id, revokeNote: parsed.data.note ?? null })
      .where(and(eq(permissionDelegations.id, id), isNull(permissionDelegations.revokedAt)));

    return res.json({ ok: true });
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e) });
  }
});


