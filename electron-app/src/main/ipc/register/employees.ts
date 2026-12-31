import { randomUUID } from 'node:crypto';

import { ipcMain } from 'electron';

import type { IpcContext } from '../ipcContext.js';
import { isViewMode, requireAnyPermOrResult, requirePermOrResult, viewModeWriteError } from '../ipcContext.js';
import { getEntityDetails, getEntityTypeIdByCode, softDeleteEntity } from '../../services/entityService.js';
import { listDepartmentsReplica } from '../../services/directoryDepartmentsReplica.js';
import { getEmployeeDetailsReplica } from '../../services/employeeReplica.js';
import { analyzeEmployeeDuplicatesRemote, checkEmployeeCardKeyRemote, deleteEmployeeRemote, findEmployeeDuplicatesRemote, getSectionMembershipByLogin, getSectionMembershipByLoginWithSource, getSectionMembershipByUserId, listEmployeeAttributeDefs, listEmployeesSummary, mergeEmployeeDuplicatesRemote, mergeEmployeesToServer, recordEmployeeDuplicateOverrideRemote, removeDuplicateEmployeeRemote } from '../../services/employeeService.js';
import { saveEmployeeCardGated } from '../../services/employeeCardWrite.js';
import { adminResyncEmployees, viewUserPermissions } from '../../services/adminUsersService.js';
import { EMPLOYEE_SIZE_ATTR_CODES, type SectionMembershipSource } from '@matricarmz/shared';
import {
  createPositionViaDoor,
  listPositionsReplica,
  listPositionsWithAttrsReplica,
  positionTypeId,
} from '../../services/directoryPositionsReplica.js';

/**
 * Ключ сравнения должностей: регистр, ё→е и лишние пробелы не должны плодить дубли
 * («Водитель  погрузчика» и «водитель погрузчика» — одна должность).
 */
function normalizePositionKey(value: string): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s+/g, ' ');
}

export function registerEmployeesIpc(ctx: IpcContext) {  // Self-read собственного membership «доступа по разделам» — без permission-гейта
  // (пользователь читает только своё; null = не засеяно → меню работает fail-open).
  ipcMain.handle('access:sections:self', async () => {
    const viewer = await ctx.currentViewer();
    if (!viewer.login) return null;
    if (String(viewer.role ?? '').toLowerCase() === 'superadmin') return null; // bypass — гейтинг не применяется
    return getSectionMembershipByLogin(ctx.dataDb(), viewer.login);
  });

  /**
   * Откуда взят membership — тем же read'ом, что и сам membership.
   *
   * Меню закрывает раздел по членству и обязано сказать ПРАВДУ, почему: «не выдан
   * вашей учётной записи» (ответ из реплики — авторитетен) или «данные о доступах на
   * этом устройстве не обновлены (нужен синх)» (ответ из замороженного EAV-зеркала —
   * не авторитетен: разделов, выданных после миграции 0103, в зеркале нет ни у кого).
   * Без этого источника клиент без налитой реплики врал: раздел «не выдан» — и люди
   * шли искать несуществующую проблему с выдачей прав.
   *
   * Отдельный канал (а не второй элемент ответа `access:sections:self`) — чтобы не
   * менять форму ответа у существующих вызовов (их три, включая редактор экранов).
   */
  ipcMain.handle('access:sections:self:source', async () => {
    const viewer = await ctx.currentViewer();
    if (!viewer.login) return 'none';
    if (String(viewer.role ?? '').toLowerCase() === 'superadmin') return 'none'; // bypass — источник не важен
    const read = await getSectionMembershipByLoginWithSource(ctx.dataDb(), viewer.login).catch(() => ({
      membership: null,
      source: 'none' as SectionMembershipSource,
    }));
    return read.source;
  });

  ipcMain.handle('employees:list', async () => {
    const gate = await requirePermOrResult(ctx, 'employees.view');
    if (!gate.ok) return [];
    return listEmployeesSummary(ctx.dataDb(), ctx.sysDb, ctx.mgr.getApiBaseUrl());
  });

  ipcMain.handle('employees:get', async (_e, id: string) => {
    const gate = await requirePermOrResult(ctx, 'employees.view');
    if (!gate.ok) throw new Error(gate.error);
    // ОДИН путь чтения карточки: EAV + overlay строгой реплики (`getEntityDetails`).
    // Раньше при наличии строки реплики отдавались ТОЛЬКО HR-колонки — `login`,
    // `system_role` и custom-атрибуты пропадали с карточки, а форма писала custom
    // обратно и сохранение затирало его (B6.1c-0, совет 31.12.2026).
    const typeId = await getEntityTypeIdByCode(ctx.dataDb(), 'employee');
    const eav = await getEntityDetails(ctx.dataDb(), id, typeId ?? undefined).catch(() => null);
    if (eav && Object.keys(eav.attributes).length > 0) return eav;
    // Строки EAV нет (или она пустая), а строгая реплика есть — отдаём её.
    const replica = await getEmployeeDetailsReplica(ctx.dataDb(), id, typeId ?? undefined).catch(() => null);
    if (replica) return replica;
    // Not-yet-saved (deferred) employee opens as an empty card.
    if (eav) return eav;
    throw new Error('Сущность не найдена');
  });

  ipcMain.handle('employees:create', async () => {
    if (isViewMode(ctx)) return viewModeWriteError();
    const gate = await requirePermOrResult(ctx, 'employees.create');
    if (!gate.ok) return gate;
    // Deferred create (Phase 2): allocate the id only — the entity row is materialized on the
    // first employees:setAttr, so an abandoned blank employee never persists or syncs.
    return { ok: true as const, id: randomUUID() };
  });

  ipcMain.handle('employees:setAttr', async (_e, employeeId: string, code: string, value: unknown, opts?: { force?: boolean }) => {
    if (isViewMode(ctx)) return viewModeWriteError();
    // Должность — узкое право: кладовщик правит должность сотрудника, чтобы
    // подобралась норма приказа (решение владельца 2026-11-03). Остальные поля
    // карточки остаются за кадровым правом employees.create.
    // Размеры — тоже узкое право (решение владельца 2026-11-19): кладовщик меряет
    // сотрудника при выдаче СИЗ и вносит размеры из карточки СИЗ.
    const attrCode = String(code ?? '').trim().toLowerCase();
    const gate =
      attrCode === 'role'
        ? await requireAnyPermOrResult(ctx, ['employees.create', 'employees.position.edit'])
        : EMPLOYEE_SIZE_ATTR_CODES.includes(attrCode)
          ? await requireAnyPermOrResult(ctx, ['employees.create', 'employees.sizes.edit'])
          : await requirePermOrResult(ctx, 'employees.create');
    if (!gate.ok) return gate;
    // Гейт дублей (просьба владельца 07.11.2026: «дублей сотрудников не мог
    // оператор создавать»). Проверка — в общей двери карточки: ключ личности
    // считается из ВСЕХ полей карточки (текущих + записываемых), а не из одного
    // атрибута. Отдельный путь записи здесь означал бы два разных гейта (класс G363).
    const typeId = await getEntityTypeIdByCode(ctx.dataDb(), 'employee');
    return saveEmployeeCardGated(
      {
        db: ctx.dataDb(),
        typeId,
        checkKey: (args) => checkEmployeeCardKeyRemote(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args),
      },
      employeeId,
      { [String(code ?? '')]: value },
      { force: opts?.force === true },
    );
  });

  /**
   * ЕДИНАЯ ДВЕРЬ ЗАПИСИ КАРТОЧКИ СОТРУДНИКА.
   *
   * Раньше карточка писалась по одному атрибуту через `employees:setAttr`, и гейт
   * дублей проверял ровно ОДИН атрибут за раз: ФИО пишется первым, табельный номер
   * и даты — позже. Проверить по полному ключу «ФИО + табельный номер + должность +
   * дата приёма + ДР» по одному атрибуту нечем — половины ключа ещё нет. Здесь
   * приходит карточка ЦЕЛИКОМ, ключ считается из всех полей сразу, и запись идёт
   * только после того, как гейт её пропустил (аналог `saveEngineCardGated`).
   */
  ipcMain.handle('employees:card:save', async (_e, employeeId: string, fields: Record<string, unknown>, opts?: { force?: boolean }) => {
    if (isViewMode(ctx)) return viewModeWriteError();
    const gate = await requirePermOrResult(ctx, 'employees.create');
    if (!gate.ok) return gate;
    const typeId = await getEntityTypeIdByCode(ctx.dataDb(), 'employee');
    return saveEmployeeCardGated(
      {
        db: ctx.dataDb(),
        typeId,
        checkKey: (args) => checkEmployeeCardKeyRemote(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args),
      },
      employeeId,
      fields ?? {},
      { force: opts?.force === true },
    );
  });

  ipcMain.handle('employees:delete', async (_e, employeeId: string) => {
    if (isViewMode(ctx)) return viewModeWriteError();
    const gate = await requireAnyPermOrResult(ctx, ['employees.create', 'employees.dedupe']);
    if (!gate.ok) return gate;
    // Карточка-дубль гасится СЛИЯНИЕМ: ссылки перевешиваются на настоящую карточку,
    // карточка уходит из списка и из реплики. Настоящую карточку удаляет администратор
    // (запросом) — прежний путь.
    const dup = await removeDuplicateEmployeeRemote(ctx.sysDb, ctx.mgr.getApiBaseUrl(), { employeeId });
    if (dup.ok) {
      const local = await softDeleteEntity(ctx.dataDb(), employeeId);
      if (!local.ok) return local;
      await ctx.mgr.runOnce().catch(() => {});
      return { ok: true as const, mode: 'merged', survivorId: dup.survivorId };
    }
    // Всё, кроме «не дубль», — внятный отказ: молчаливый запрос администратору ничем
    // не кончается (жалоба владельца 08.11 — «запрос уходит, карточка остаётся»).
    if (dup.reason !== 'not_duplicate') return { ok: false as const, error: dup.error };
    const remote = await deleteEmployeeRemote(ctx.sysDb, ctx.mgr.getApiBaseUrl(), employeeId);
    if (!remote.ok) return remote;
    if (remote.mode === 'deleted') {
      const local = await softDeleteEntity(ctx.dataDb(), employeeId);
      if (!local.ok) return local;
      await ctx.mgr.runOnce().catch(() => {});
      return local;
    }
    return { ok: true as const, mode: remote.mode ?? 'requested' };
  });

  ipcMain.handle('employees:merge', async () => {
    if (isViewMode(ctx)) return viewModeWriteError();
    const gate = await requirePermOrResult(ctx, 'employees.create');
    if (!gate.ok) return gate;
    const result = await mergeEmployeesToServer(ctx.dataDb(), ctx.sysDb, ctx.mgr.getApiBaseUrl());
    if (!result.ok) return result;
    await ctx.mgr.runOnce().catch(() => {});
    return result;
  });

  // Дубли сотрудников: анализ читает, слияние правит живые данные. Право — отдельное
  // (`employees.dedupe`): оператор-кладовщик разбирает дубли, не получая права вести
  // кадровую карточку. Кадровик с `employees.create` работает с дублями, как и раньше.
  ipcMain.handle('employees:dedupeAnalyze', async () => {
    const gate = await requireAnyPermOrResult(ctx, ['employees.create', 'employees.dedupe']);
    if (!gate.ok) return gate;
    return analyzeEmployeeDuplicatesRemote(ctx.sysDb, ctx.mgr.getApiBaseUrl());
  });

  ipcMain.handle('employees:dedupeCheck', async (_e, args: { fullName?: string; personnelNumber?: string; excludeId?: string }) => {
    const gate = await requireAnyPermOrResult(ctx, ['employees.create', 'employees.dedupe']);
    if (!gate.ok) return gate;
    return findEmployeeDuplicatesRemote(ctx.sysDb, ctx.mgr.getApiBaseUrl(), {
      ...(args?.fullName ? { fullName: String(args.fullName) } : {}),
      ...(args?.personnelNumber ? { personnelNumber: String(args.personnelNumber) } : {}),
      ...(args?.excludeId ? { excludeId: String(args.excludeId) } : {}),
    });
  });

  ipcMain.handle('employees:dedupeOverride', async (_e, args: { employeeId: string; reason: string }) => {
    const gate = await requireAnyPermOrResult(ctx, ['employees.create', 'employees.dedupe']);
    if (!gate.ok) return gate;
    return recordEmployeeDuplicateOverrideRemote(ctx.sysDb, ctx.mgr.getApiBaseUrl(), {
      employeeId: String(args?.employeeId ?? ''),
      reason: String(args?.reason ?? ''),
    });
  });

  ipcMain.handle('employees:dedupeMerge', async (_e, args: { survivorId: string; loserIds: string[]; dryRun?: boolean }) => {
    if (isViewMode(ctx)) return viewModeWriteError();
    const gate = await requireAnyPermOrResult(ctx, ['employees.create', 'employees.dedupe']);
    if (!gate.ok) return gate;
    const result = await mergeEmployeeDuplicatesRemote(ctx.sysDb, ctx.mgr.getApiBaseUrl(), {
      survivorId: String(args?.survivorId ?? ''),
      loserIds: (args?.loserIds ?? []).map((id) => String(id ?? '')).filter(Boolean),
      ...(args?.dryRun === true ? { dryRun: true } : {}),
    });
    // После боевого слияния подтягиваем изменения: карточка вторичного погашена на сервере.
    if (result.ok && args?.dryRun !== true) await ctx.mgr.runOnce().catch(() => {});
    return result;
  });

  ipcMain.handle('employees:resyncFromServer', async () => {
    if (isViewMode(ctx)) return viewModeWriteError();
    const gate = await requirePermOrResult(ctx, 'employees.view');
    if (!gate.ok) return gate;
    const resync = await adminResyncEmployees(ctx.sysDb, ctx.mgr.getApiBaseUrl());
    if (!resync.ok) return resync;
    const sync = await ctx.mgr.runOnce().catch((e) => ({ ok: false as const, error: String(e) }));
    return { ok: true as const, resync, sync };
  });

  ipcMain.handle('employees:departments:list', async () => {
    const gate = await requirePermOrResult(ctx, 'employees.view');
    if (!gate.ok) return [];
    const typeId = await getEntityTypeIdByCode(ctx.dataDb(), 'department');
    if (!typeId) return [];
    return listDepartmentsReplica(ctx.dataDb(), typeId);
  });

  // Должности. Карточка сотрудника заводит их в справочник `position_ref` сама
  // (кнопка «+Создать» под полем «Должность»). Раньше она шла общей дверью
  // `admin:entities:*`, которая требует masterdata.edit, — и кадровик, вносящий
  // новых сотрудников, упирался в отказ, хотя весь остальной справочник ему не
  // нужен. Выдавать masterdata.edit ради должностей нельзя: та же галочка
  // открывает товары, бренды и услуги. Поэтому у карточки своя узкая дверь на
  // employees.view / employees.create — серверная сторона справочник должностей
  // и так не гейтит (в ledgerAuthz `position_ref` не замаплен → open).
  ipcMain.handle('employees:positions:list', async () => {
    const gate = await requirePermOrResult(ctx, 'employees.view');
    if (!gate.ok) return [];
    const typeId = await positionTypeId(ctx.dataDb());
    if (!typeId) return [];
    return listPositionsReplica(ctx.dataDb(), typeId);
  });

  ipcMain.handle('employees:positions:create', async (_e, label: string) => {
    if (isViewMode(ctx)) return viewModeWriteError();
    // Завести должность в справочнике — можно и по кадровому праву, и по узкому
    // праву на должности (кладовщик, решение владельца 2026-11-03).
    const gate = await requireAnyPermOrResult(ctx, ['employees.create', 'employees.position.edit']);
    if (!gate.ok) return gate;
    const name = String(label ?? '').trim();
    if (!name) return { ok: false as const, error: 'пустое название должности' };
    const typeId = await positionTypeId(ctx.dataDb());
    if (!typeId) return { ok: false as const, error: 'справочник должностей не найден' };
    // Двое кадровиков вводят одну должность — возвращаем существующую, а не
    // вторую строку в справочнике.
    const key = normalizePositionKey(name);
    const existing = await listPositionsWithAttrsReplica(ctx.dataDb());
    const hit = existing.find((row) => normalizePositionKey(String(row.attributes['name'] ?? '')) === key);
    if (hit) return { ok: true as const, id: hit.id, reused: true };
    const created = await createPositionViaDoor(ctx, ctx.dataDb(), { name }, typeId);
    if (!created.ok) return created;
    if (created.existing) return { ok: true as const, id: created.row.id, reused: true };
    return { ok: true as const, id: created.row.id, reused: false };
  });

  ipcMain.handle('employees:defs', async () => {
    const gate = await requirePermOrResult(ctx, 'employees.view');
    if (!gate.ok) return [];
    return listEmployeeAttributeDefs(ctx.dataDb());
  });

  ipcMain.handle('employees:permissionsGet', async (_e, userId: string) => {
    const gate = await requirePermOrResult(ctx, 'employees.view');
    if (!gate.ok) return { ok: false as const, error: gate.error };
    return viewUserPermissions(ctx.sysDb, ctx.mgr.getApiBaseUrl(), userId);
  });

  // B3/R4b: membership ОДНОГО сотрудника из локальной реплики — показ зеркала
  // в карточке. Гейт тот же, что у permissionsGet (employees.view).
  ipcMain.handle('employees:sectionMembershipGet', async (_e, userId: string) => {
    const gate = await requirePermOrResult(ctx, 'employees.view');
    if (!gate.ok) return { ok: false as const, error: gate.error };
    const membership = await getSectionMembershipByUserId(ctx.dataDb(), String(userId ?? ''));
    return { ok: true as const, membership };
  });
}
