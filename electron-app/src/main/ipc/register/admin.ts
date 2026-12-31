import { ipcMain } from 'electron';

import type { IpcContext } from '../ipcContext.js';
import { isViewMode, requirePermOrResult, requirePermOrThrow, viewModeWriteError } from '../ipcContext.js';

import {
  archiveLocalEntityType,
  deleteAttributeDef,
  deleteEntityType,
  getAttributeDefDeleteInfo,
  getEntityTypeDeleteInfo,
  listAttributeDefsByEntityType,
  listEntityTypes,
  upsertAttributeDef,
  upsertEntityType,
} from '../../services/adminService.js';
import {
  createEntity,
  detachIncomingLinksAndSoftDeleteEntity,
  findAllIncomingReferences,
  resolveIncomingReferencesAndSoftDelete,
  type ReferenceResolutionMode,
  findDuplicateEntities,
  getEntityDetails,
  getEntityTypeCodeByEntityId,
  getEntityTypeIdByCode,
  getIncomingLinksForEntity,
  listEntitiesByType,
  listEntitiesByTypeWithAttrs,
  setEntityAttribute,
  softDeleteEntity,
} from '../../services/entityService.js';
import {
  adminCreateDelegation,
  adminCreateUser,
  adminRequestUserDelete,
  adminConfirmUserDelete,
  adminCancelUserDelete,
  adminListUserChangeRequests,
  adminDecideUserChangeRequest,
  adminAccessReport,
  adminResyncEmployees,
  adminGetUserPermissions,
  adminListUserDelegations,
  adminListUsers,
  adminPendingApprove,
  adminRevokeDelegation,
  adminSetUserPermissions,
  adminSetSectionAccess,
  adminSetSectionAccessOne,
  adminUpdateUser,
} from '../../services/adminUsersService.js';
import {
  createCategoryViaDoor,
  deleteCategoryViaDoor,
  getCategoryDetailsReplica,
  isCategoryEntity,
  isCategoryTypeId,
  listCategoriesReplica,
  listCategoriesWithAttrsReplica,
  patchCategoryViaDoor,
} from '../../services/directoryCategoriesReplica.js';
import {
  createPositionViaDoor,
  deletePositionViaDoor,
  getPositionDetailsReplica,
  isPositionEntity,
  isPositionTypeId,
  listPositionsReplica,
  listPositionsWithAttrsReplica,
  patchPositionViaDoor,
} from '../../services/directoryPositionsReplica.js';
import {
  createDepartmentViaDoor,
  deleteDepartmentViaDoor,
  getDepartmentDetailsReplica,
  isDepartmentEntity,
  isDepartmentTypeId,
  listDepartmentsReplica,
  listDepartmentsWithAttrsReplica,
  patchDepartmentViaDoor,
} from '../../services/directoryDepartmentsReplica.js';
import { adminResyncAllMasterdata, adminResyncEntityType } from '../../services/adminMasterdataRemoteService.js';
import { getDirectoryService, listDirectoryServices } from '../../services/directoryServicesReplica.js';
import {
  adminClientsList,
  adminClientsRemove,
  adminClientsSyncRequest,
  adminClientsUpdate,
  adminDiagnosticsClientLastError,
  adminDiagnosticsConsistency,
  adminDiagnosticsPipelineHealth,
  adminDiagnosticsRunConsistency,
  adminStatisticsStatus,
} from '../../services/adminConsoleService.js';
import { adminAuditDailySummary, adminAuditDocument, adminAuditList } from '../../services/adminAuditService.js';
import {
  adminLatestRelease,
  adminLatestUpdateMeta,
  adminPublishRelease,
} from '../../services/adminReleaseService.js';
import { adminDeletedDescribe, adminDeletedList, adminDeletedPurge, adminDeletedRestore } from '../../services/deletedObjectsService.js';
import { checkEmployeeCardKeyRemote } from '../../services/employeeService.js';
import { saveEmployeeCardGated } from '../../services/employeeCardWrite.js';

export function registerAdminIpc(ctx: IpcContext) {
  // Master-data: EntityTypes/AttributeDefs/Entities
  ipcMain.handle('admin:entityTypes:list', async () => {
    const gate = await requirePermOrResult(ctx, 'masterdata.view');
    if (!gate.ok) return [];
    return listEntityTypes(ctx.dataDb());
  });
  ipcMain.handle('admin:entityTypes:upsert', async (_e, args: { id?: string; code: string; name: string }) => {
    if (isViewMode(ctx)) return viewModeWriteError();
    const gate = await requirePermOrResult(ctx, 'masterdata.edit');
    if (!gate.ok) return gate;
    return upsertEntityType(ctx.dataDb(), args);
  });
  ipcMain.handle('admin:entityTypes:deleteInfo', async (_e, entityTypeId: string) => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    const gate = await requirePermOrResult(ctx, 'masterdata.edit');
    if (!gate.ok) return gate as any;
    return getEntityTypeDeleteInfo(ctx.dataDb(), entityTypeId);
  });
  ipcMain.handle(
    'admin:entityTypes:delete',
    async (_e, args: { entityTypeId: string; deleteEntities: boolean; deleteDefs: boolean }) => {
      if (isViewMode(ctx)) return viewModeWriteError() as any;
      const gate = await requirePermOrResult(ctx, 'masterdata.edit');
      if (!gate.ok) return gate as any;
      return deleteEntityType(ctx.dataDb(), args.entityTypeId, { deleteEntities: !!args.deleteEntities, deleteDefs: !!args.deleteDefs });
    },
  );
  ipcMain.handle('admin:entityTypes:resyncFromServer', async (_e, entityTypeId: string) => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    const gate = await requirePermOrResult(ctx, 'masterdata.view');
    if (!gate.ok) return gate as any;
    const localTypes = await listEntityTypes(ctx.dataDb());
    const localType = localTypes.find((t) => String(t.id) === String(entityTypeId));
    const resync = await adminResyncEntityType(ctx.sysDb, ctx.mgr.getApiBaseUrl(), entityTypeId, {
      code: localType?.code ?? null,
    });
    if (!resync.ok) return resync;
    if (resync.resolvedId && String(resync.resolvedId) !== String(entityTypeId)) {
      await archiveLocalEntityType(ctx.dataDb(), String(entityTypeId));
    }
    const sync = await ctx.mgr.runOnce().catch((e) => ({ ok: false as const, error: String(e) }));
    return { ok: true as const, resync, sync };
  });
  ipcMain.handle('admin:entityTypes:resyncAllFromServer', async () => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    const gate = await requirePermOrResult(ctx, 'masterdata.view');
    if (!gate.ok) return gate as any;
    const resync = await adminResyncAllMasterdata(ctx.sysDb, ctx.mgr.getApiBaseUrl());
    if (!resync.ok) return resync;
    const sync = await ctx.mgr.runOnce().catch((e) => ({ ok: false as const, error: String(e) }));
    return { ok: true as const, resync, sync };
  });

  ipcMain.handle('admin:attributeDefs:listByEntityType', async (_e, entityTypeId: string) => {
    const gate = await requirePermOrResult(ctx, 'masterdata.view');
    if (!gate.ok) return [];
    return listAttributeDefsByEntityType(ctx.dataDb(), entityTypeId);
  });
  ipcMain.handle(
    'admin:attributeDefs:upsert',
    async (
      _e,
      args: {
        id?: string;
        entityTypeId: string;
        code: string;
        name: string;
        dataType: string;
        isRequired?: boolean;
        sortOrder?: number;
        metaJson?: string | null;
      },
    ) => {
      if (isViewMode(ctx)) return viewModeWriteError();
      const gate = await requirePermOrResult(ctx, 'masterdata.edit');
      if (!gate.ok) return gate;
      return upsertAttributeDef(ctx.dataDb(), args);
    },
  );
  ipcMain.handle('admin:attributeDefs:deleteInfo', async (_e, attributeDefId: string) => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    const gate = await requirePermOrResult(ctx, 'masterdata.edit');
    if (!gate.ok) return gate as any;
    return getAttributeDefDeleteInfo(ctx.dataDb(), attributeDefId);
  });
  ipcMain.handle(
    'admin:attributeDefs:delete',
    async (_e, args: { attributeDefId: string; deleteValues: boolean }) => {
      if (isViewMode(ctx)) return viewModeWriteError() as any;
      const gate = await requirePermOrResult(ctx, 'masterdata.edit');
      if (!gate.ok) return gate as any;
      return deleteAttributeDef(ctx.dataDb(), args.attributeDefId, { deleteValues: !!args.deleteValues });
    },
  );

  ipcMain.handle('admin:services:list', async () => {
    const gate = await requirePermOrResult(ctx, 'masterdata.view');
    if (!gate.ok) return [];
    return listDirectoryServices(ctx.dataDb());
  });
  ipcMain.handle('admin:services:get', async (_e, id: string) => {
    const gate = await requirePermOrResult(ctx, 'masterdata.view');
    if (!gate.ok) return null;
    return getDirectoryService(ctx.dataDb(), id);
  });

  ipcMain.handle('admin:entities:listByEntityType', async (_e, entityTypeId: string) => {
    const gate = await requirePermOrResult(ctx, 'masterdata.view');
    if (!gate.ok) return [];
    if (await isCategoryTypeId(ctx.dataDb(), entityTypeId)) return listCategoriesReplica(ctx.dataDb(), String(entityTypeId));
    if (await isPositionTypeId(ctx.dataDb(), entityTypeId)) return listPositionsReplica(ctx.dataDb(), String(entityTypeId));
    if (await isDepartmentTypeId(ctx.dataDb(), entityTypeId)) return listDepartmentsReplica(ctx.dataDb(), String(entityTypeId));
    return listEntitiesByType(ctx.dataDb(), entityTypeId);
  });
  ipcMain.handle('admin:entities:listByEntityTypeWithAttrs', async (_e, entityTypeId: string) => {
    const gate = await requirePermOrResult(ctx, 'masterdata.view');
    if (!gate.ok) return [];
    if (await isCategoryTypeId(ctx.dataDb(), entityTypeId)) return listCategoriesWithAttrsReplica(ctx.dataDb());
    if (await isPositionTypeId(ctx.dataDb(), entityTypeId)) return listPositionsWithAttrsReplica(ctx.dataDb());
    if (await isDepartmentTypeId(ctx.dataDb(), entityTypeId)) return listDepartmentsWithAttrsReplica(ctx.dataDb());
    return listEntitiesByTypeWithAttrs(ctx.dataDb(), entityTypeId);
  });
  ipcMain.handle('admin:entities:create', async (_e, entityTypeId: string) => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    const gate = await requirePermOrResult(ctx, 'masterdata.edit');
    if (!gate.ok) return gate as any;
    if (await isCategoryTypeId(ctx.dataDb(), entityTypeId)) {
      const r = await createCategoryViaDoor(ctx, ctx.dataDb(), {}, String(entityTypeId));
      return r.ok ? { ok: true as const, id: r.row.id } : { ok: false as const, error: r.error };
    }
    if (await isPositionTypeId(ctx.dataDb(), entityTypeId)) {
      const r = await createPositionViaDoor(ctx, ctx.dataDb(), {}, String(entityTypeId));
      return r.ok ? { ok: true as const, id: r.row.id } : { ok: false as const, error: r.error };
    }
    if (await isDepartmentTypeId(ctx.dataDb(), entityTypeId)) {
      const r = await createDepartmentViaDoor(ctx, ctx.dataDb(), {}, String(entityTypeId));
      return r.ok ? { ok: true as const, id: r.row.id } : { ok: false as const, error: r.error };
    }
    return createEntity(ctx.dataDb(), entityTypeId);
  });
  ipcMain.handle('admin:entities:get', async (_e, id: string, fallbackTypeId?: string) => {
    const gate = await requirePermOrResult(ctx, 'masterdata.view');
    if (!gate.ok) throw new Error('permission denied: masterdata.view');
    const category = await getCategoryDetailsReplica(ctx.dataDb(), id, fallbackTypeId);
    if (category) return category;
    const position = await getPositionDetailsReplica(ctx.dataDb(), id, fallbackTypeId);
    if (position) return position;
    const department = await getDepartmentDetailsReplica(ctx.dataDb(), id, fallbackTypeId);
    if (department) return department;
    return getEntityDetails(ctx.dataDb(), id, fallbackTypeId);
  });
  ipcMain.handle('admin:entities:setAttr', async (_e, entityId: string, code: string, value: unknown, fallbackTypeId?: string) => {
    if (isViewMode(ctx)) return viewModeWriteError();
    // Услуги пишутся дверью `services.edit`; EAV-остатки услуги (attachments/part_ids)
    // тоже должны открываться тому же праву — иначе мастер с `services.edit`, но без
    // `masterdata.edit` правил бы карточку, а вложения получали бы отказ (B5a-2 2b-2b).
    const entityTypeCode = await getEntityTypeCodeByEntityId(ctx.dataDb(), entityId);
    let effectiveTypeCode = entityTypeCode;
    if (!effectiveTypeCode && fallbackTypeId) {
      const serviceTypeId = await getEntityTypeIdByCode(ctx.dataDb(), 'service');
      if (serviceTypeId && String(serviceTypeId) === String(fallbackTypeId)) effectiveTypeCode = 'service';
    }
    const gate = await requirePermOrResult(ctx, effectiveTypeCode === 'service' ? 'services.edit' : 'masterdata.edit');
    if (!gate.ok) return gate;
    if (await isCategoryEntity(ctx.dataDb(), entityId)) {
      const patch =
        code === 'name'
          ? { name: String(value ?? '') }
          : code === 'parent_id'
            ? { parentId: value == null || value === '' ? null : String(value) }
            : null;
      if (!patch) return { ok: false as const, error: `Атрибут «${code}» категории не редактируется` };
      const r = await patchCategoryViaDoor(ctx, ctx.dataDb(), entityId, patch);
      return r.ok ? { ok: true as const } : { ok: false as const, error: r.error };
    }
    if (await isPositionEntity(ctx.dataDb(), entityId)) {
      const patch =
        code === 'name'
          ? { name: String(value ?? '') }
          : code === 'category'
            ? { category: value == null || value === '' ? null : String(value) }
            : null;
      if (!patch) return { ok: false as const, error: `Атрибут «${code}» должности не редактируется` };
      const r = await patchPositionViaDoor(ctx, ctx.dataDb(), entityId, patch);
      return r.ok ? { ok: true as const } : { ok: false as const, error: r.error };
    }
    if (await isDepartmentEntity(ctx.dataDb(), entityId)) {
      if (code === 'name' || code === 'code') {
        const patch = code === 'name'
          ? { name: String(value ?? '') }
          : { code: value == null || value === '' ? null : String(value) };
        const r = await patchDepartmentViaDoor(ctx, ctx.dataDb(), entityId, patch);
        return r.ok ? { ok: true as const } : { ok: false as const, error: r.error };
      }
      // остальные EAV-атрибуты подразделения (вложения) идут общим путём ниже
    }
    // Карточка сотрудника — та же дверь записи, что и у кадровой карточки. Иначе гейт
    // дублей обходится через админ-справочник: право masterdata.edit есть и у ролей,
    // которые не ведут кадровую карточку, а справочник «Сотрудники» открыт на запись
    // (класс brain G363 — один гейт на периметре, два входа = два разных гейта).
    if (entityTypeCode === 'employee') {
      const typeId = await getEntityTypeIdByCode(ctx.dataDb(), 'employee');
      return saveEmployeeCardGated(
        {
          db: ctx.dataDb(),
          typeId,
          checkKey: (args) => checkEmployeeCardKeyRemote(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args),
        },
        entityId,
        { [code]: value },
      );
    }
    return setEntityAttribute(ctx.dataDb(), entityId, code, value, fallbackTypeId);
  });
  ipcMain.handle(
    'admin:entities:findDuplicates',
    async (_e, args: { entityTypeId: string; query: { name?: string; article?: string; inn?: string; price?: number }; excludeEntityId?: string }) => {
      const gate = await requirePermOrResult(ctx, 'masterdata.view');
      if (!gate.ok) return [];
      return findDuplicateEntities(ctx.dataDb(), args.entityTypeId, args.query, args.excludeEntityId);
    },
  );
  ipcMain.handle('admin:entities:deleteInfo', async (_e, entityId: string) => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    const gate = await requirePermOrResult(ctx, 'masterdata.edit');
    if (!gate.ok) return gate as any;
    return getIncomingLinksForEntity(ctx.dataDb(), entityId);
  });
  ipcMain.handle('admin:entities:incomingReferences', async (_e, entityId: string) => {
    const gate = await requirePermOrResult(ctx, 'masterdata.view');
    if (!gate.ok) return gate as any;
    return findAllIncomingReferences(ctx.dataDb(), entityId);
  });
  ipcMain.handle('admin:entities:resolveAndDelete', async (_e, entityId: string, opts: { mode: ReferenceResolutionMode; replacementId?: string }) => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    const gate = await requirePermOrResult(ctx, 'masterdata.edit');
    if (!gate.ok) return gate as any;
    if (await isCategoryEntity(ctx.dataDb(), entityId)) {
      const links = await resolveIncomingReferencesAndSoftDelete(ctx.dataDb(), entityId, {
        ...opts,
        skipTargetSoftDelete: true,
      });
      if (!links.ok) return links;
      const r = await deleteCategoryViaDoor(ctx, ctx.dataDb(), entityId);
      return r.ok ? { ok: true as const, touched: links.touched } : { ok: false as const, error: r.error };
    }
    if (await isPositionEntity(ctx.dataDb(), entityId)) {
      const links = await resolveIncomingReferencesAndSoftDelete(ctx.dataDb(), entityId, {
        ...opts,
        skipTargetSoftDelete: true,
      });
      if (!links.ok) return links;
      const r = await deletePositionViaDoor(ctx, ctx.dataDb(), entityId);
      return r.ok ? { ok: true as const, touched: links.touched } : { ok: false as const, error: r.error };
    }
    if (await isDepartmentEntity(ctx.dataDb(), entityId)) {
      const links = await resolveIncomingReferencesAndSoftDelete(ctx.dataDb(), entityId, {
        ...opts,
        skipTargetSoftDelete: true,
      });
      if (!links.ok) return links;
      const r = await deleteDepartmentViaDoor(ctx, ctx.dataDb(), entityId);
      return r.ok ? { ok: true as const, touched: links.touched } : { ok: false as const, error: r.error };
    }
    return resolveIncomingReferencesAndSoftDelete(ctx.dataDb(), entityId, opts);
  });
  ipcMain.handle('admin:entities:detachLinksAndDelete', async (_e, entityId: string) => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    const gate = await requirePermOrResult(ctx, 'masterdata.edit');
    if (!gate.ok) return gate as any;
    if (await isCategoryEntity(ctx.dataDb(), entityId)) {
      const links = await detachIncomingLinksAndSoftDeleteEntity(ctx.dataDb(), entityId, {
        skipTargetSoftDelete: true,
      });
      if (!links.ok) return links;
      const r = await deleteCategoryViaDoor(ctx, ctx.dataDb(), entityId);
      return r.ok ? { ok: true as const, detached: links.detached } : { ok: false as const, error: r.error };
    }
    if (await isPositionEntity(ctx.dataDb(), entityId)) {
      const links = await detachIncomingLinksAndSoftDeleteEntity(ctx.dataDb(), entityId, {
        skipTargetSoftDelete: true,
      });
      if (!links.ok) return links;
      const r = await deletePositionViaDoor(ctx, ctx.dataDb(), entityId);
      return r.ok ? { ok: true as const, detached: links.detached } : { ok: false as const, error: r.error };
    }
    if (await isDepartmentEntity(ctx.dataDb(), entityId)) {
      const links = await detachIncomingLinksAndSoftDeleteEntity(ctx.dataDb(), entityId, {
        skipTargetSoftDelete: true,
      });
      if (!links.ok) return links;
      const r = await deleteDepartmentViaDoor(ctx, ctx.dataDb(), entityId);
      return r.ok ? { ok: true as const, detached: links.detached } : { ok: false as const, error: r.error };
    }
    return detachIncomingLinksAndSoftDeleteEntity(ctx.dataDb(), entityId);
  });
  ipcMain.handle('admin:entities:softDelete', async (_e, entityId: string) => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    const typeCode = await getEntityTypeCodeByEntityId(ctx.dataDb(), entityId);
    const gate = await requirePermOrResult(ctx, typeCode === 'service' ? 'services.edit' : 'masterdata.edit');
    if (!gate.ok) return gate as any;
    if (await isCategoryEntity(ctx.dataDb(), entityId)) {
      const r = await deleteCategoryViaDoor(ctx, ctx.dataDb(), entityId);
      return r.ok ? { ok: true as const } : { ok: false as const, error: r.error };
    }
    if (await isPositionEntity(ctx.dataDb(), entityId)) {
      const r = await deletePositionViaDoor(ctx, ctx.dataDb(), entityId);
      return r.ok ? { ok: true as const } : { ok: false as const, error: r.error };
    }
    if (await isDepartmentEntity(ctx.dataDb(), entityId)) {
      const r = await deleteDepartmentViaDoor(ctx, ctx.dataDb(), entityId);
      return r.ok ? { ok: true as const } : { ok: false as const, error: r.error };
    }
    return softDeleteEntity(ctx.dataDb(), entityId);
  });

  // Админ-консоль: клиенты парка, диагностика, статистика журнала.
  // Экраны старого веб-админа, перенесённые в общий рендерер (15.12.2026).
  // Дверь серверная, право `clients.manage` — после 15.12.2026 только супер-админ.
  ipcMain.handle('admin:clients:list', async () => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    await requirePermOrThrow(ctx, 'clients.manage');
    return adminClientsList(ctx.sysDb, ctx.mgr.getApiBaseUrl());
  });
  ipcMain.handle(
    'admin:clients:update',
    async (
      _e,
      args: { clientId: string; updatesEnabled?: boolean; torrentEnabled?: boolean; loggingEnabled?: boolean; loggingMode?: string },
    ) => {
      if (isViewMode(ctx)) return viewModeWriteError() as any;
      await requirePermOrThrow(ctx, 'clients.manage');
      return adminClientsUpdate(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args);
    },
  );
  ipcMain.handle('admin:clients:syncRequest', async (_e, args: { clientId: string; type: string; payload?: unknown }) => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    await requirePermOrThrow(ctx, 'clients.manage');
    return adminClientsSyncRequest(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args);
  });
  ipcMain.handle('admin:clients:remove', async (_e, args: { clientId: string }) => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    await requirePermOrThrow(ctx, 'clients.manage');
    return adminClientsRemove(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args);
  });
  ipcMain.handle('admin:diagnostics:consistency', async () => {
    await requirePermOrThrow(ctx, 'clients.manage');
    return adminDiagnosticsConsistency(ctx.sysDb, ctx.mgr.getApiBaseUrl());
  });
  ipcMain.handle('admin:diagnostics:runConsistency', async () => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    await requirePermOrThrow(ctx, 'clients.manage');
    return adminDiagnosticsRunConsistency(ctx.sysDb, ctx.mgr.getApiBaseUrl());
  });
  ipcMain.handle('admin:diagnostics:pipelineHealth', async () => {
    await requirePermOrThrow(ctx, 'clients.manage');
    return adminDiagnosticsPipelineHealth(ctx.sysDb, ctx.mgr.getApiBaseUrl());
  });
  ipcMain.handle('admin:diagnostics:clientLastError', async (_e, args: { clientId: string }) => {
    await requirePermOrThrow(ctx, 'clients.manage');
    return adminDiagnosticsClientLastError(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args);
  });
  ipcMain.handle('admin:statistics:status', async () => {
    await requirePermOrThrow(ctx, 'audit.view');
    return adminStatisticsStatus(ctx.sysDb, ctx.mgr.getApiBaseUrl());
  });

  // Users/permissions/delegations are server-side and require admin.users.manage.
  ipcMain.handle('admin:users:list', async () => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    await requirePermOrThrow(ctx, 'admin.users.manage');
    return adminListUsers(ctx.sysDb, ctx.mgr.getApiBaseUrl());
  });
  ipcMain.handle(
    'admin:users:create',
    async (
      _e,
      args: { login: string; password: string; role: string; fullName?: string; accessEnabled?: boolean; employeeId?: string },
    ) => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    await requirePermOrThrow(ctx, 'admin.users.manage');
    return adminCreateUser(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args);
    },
  );
  ipcMain.handle(
    'admin:users:update',
    async ( _e, userId: string, args: { role?: string; accessEnabled?: boolean; password?: string; login?: string; fullName?: string }) => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    await requirePermOrThrow(ctx, 'admin.users.manage');
    return adminUpdateUser(ctx.sysDb, ctx.mgr.getApiBaseUrl(), userId, args);
    },
  );
  ipcMain.handle('admin:users:deleteRequest', async (_e, userId: string) => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    await requirePermOrThrow(ctx, 'admin.users.manage');
    return adminRequestUserDelete(ctx.sysDb, ctx.mgr.getApiBaseUrl(), userId);
  });
  ipcMain.handle('admin:users:deleteConfirm', async (_e, userId: string) => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    await requirePermOrThrow(ctx, 'admin.users.manage');
    return adminConfirmUserDelete(ctx.sysDb, ctx.mgr.getApiBaseUrl(), userId);
  });
  ipcMain.handle('admin:users:deleteCancel', async (_e, userId: string) => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    await requirePermOrThrow(ctx, 'admin.users.manage');
    return adminCancelUserDelete(ctx.sysDb, ctx.mgr.getApiBaseUrl(), userId);
  });
  // RBAC #474 M4: user-change approval queue.
  ipcMain.handle('admin:users:changeRequestsList', async () => {
    await requirePermOrThrow(ctx, 'admin.users.manage');
    return adminListUserChangeRequests(ctx.sysDb, ctx.mgr.getApiBaseUrl());
  });
  ipcMain.handle(
    'admin:users:changeRequestsDecide',
    async (_e, args: { id: string; action: 'approve' | 'reject'; note?: string }) => {
      if (isViewMode(ctx)) return viewModeWriteError() as any;
      await requirePermOrThrow(ctx, 'admin.users.manage');
      return adminDecideUserChangeRequest(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args.id, args.action, args.note);
    },
  );
  ipcMain.handle(
    'admin:users:pendingApprove',
    async (_e, args: { pendingUserId: string; action: 'approve' | 'merge'; role?: 'user' | 'admin'; targetUserId?: string }) => {
      if (isViewMode(ctx)) return viewModeWriteError() as any;
      await requirePermOrThrow(ctx, 'admin.users.manage');
      return adminPendingApprove(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args);
    },
  );
  ipcMain.handle('admin:users:permissionsGet', async (_e, userId: string) => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    await requirePermOrThrow(ctx, 'admin.users.manage');
    return adminGetUserPermissions(ctx.sysDb, ctx.mgr.getApiBaseUrl(), userId);
  });
  ipcMain.handle('admin:users:permissionsSet', async (_e, userId: string, set: Record<string, boolean>) => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    await requirePermOrThrow(ctx, 'admin.users.manage');
    return adminSetUserPermissions(ctx.sysDb, ctx.mgr.getApiBaseUrl(), userId, set);
  });

  ipcMain.handle('admin:users:sectionAccessSet', async (_e, userId: string, membership: Record<string, string>) => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    await requirePermOrThrow(ctx, 'admin.users.manage');
    return adminSetSectionAccess(ctx.sysDb, ctx.mgr.getApiBaseUrl(), userId, membership);
  });

  ipcMain.handle(
    'admin:users:sectionAccessSetOne',
    async (_e, userId: string, sectionId: string, level: 'viewer' | 'editor' | null) => {
      if (isViewMode(ctx)) return viewModeWriteError() as any;
      await requirePermOrThrow(ctx, 'admin.users.manage');
      return adminSetSectionAccessOne(ctx.sysDb, ctx.mgr.getApiBaseUrl(), userId, sectionId, level);
    },
  );

  ipcMain.handle('admin:users:delegationsList', async (_e, userId: string) => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    await requirePermOrThrow(ctx, 'admin.users.manage');
    return adminListUserDelegations(ctx.sysDb, ctx.mgr.getApiBaseUrl(), userId);
  });
  ipcMain.handle(
    'admin:users:delegationCreate',
    async (_e, args: { fromUserId: string; toUserId: string; permCode: string; startsAt?: number; endsAt: number; note?: string }) => {
      if (isViewMode(ctx)) return viewModeWriteError() as any;
      await requirePermOrThrow(ctx, 'admin.users.manage');
      return adminCreateDelegation(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args);
    },
  );
  ipcMain.handle('admin:users:delegationRevoke', async (_e, args: { id: string; note?: string }) => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    await requirePermOrThrow(ctx, 'admin.users.manage');
    return adminRevokeDelegation(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args.id, args.note);
  });

  // Отчёт о доступах и пересинхронизация сотрудников — из веб-админа они шли
  // REST-запросом. Теперь веб-админ — оболочка над общим рендерером, и оба
  // вызова идут через мост: тело то же, идёт из главного процесса.
  ipcMain.handle('admin:users:accessReport', async () => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    await requirePermOrThrow(ctx, 'admin.users.manage');
    return adminAccessReport(ctx.sysDb, ctx.mgr.getApiBaseUrl());
  });

  ipcMain.handle('admin:users:resyncEmployees', async () => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    await requirePermOrThrow(ctx, 'admin.users.manage');
    return adminResyncEmployees(ctx.sysDb, ctx.mgr.getApiBaseUrl());
  });

  // Публикация релиза, последний выпуск и метаданные обновления — из веб-админа
  // они шли REST-запросом. Теперь веб-админ — оболочка над общим рендерером, и
  // запросы идут через мост: адреса и тела те же, летят из главного процесса.
  ipcMain.handle(
    'admin:releases:publish',
    async (_e, args: { version: string; notes?: string; sha256?: string; fileName?: string; size?: number; metadata?: Record<string, unknown> }) => {
      if (isViewMode(ctx)) return viewModeWriteError() as any;
      await requirePermOrThrow(ctx, 'admin.users.manage');
      return adminPublishRelease(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args);
    },
  );

  ipcMain.handle('admin:releases:latest', async () => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    await requirePermOrThrow(ctx, 'admin.users.manage');
    return adminLatestRelease(ctx.sysDb, ctx.mgr.getApiBaseUrl());
  });

  ipcMain.handle('admin:updates:latestMeta', async () => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    await requirePermOrThrow(ctx, 'admin.users.manage');
    return adminLatestUpdateMeta(ctx.sysDb, ctx.mgr.getApiBaseUrl());
  });

  ipcMain.handle(
    'admin:audit:list',
    async (_e, args?: { limit?: number; fromMs?: number; toMs?: number; actor?: string; actionType?: string }) => {
      if (isViewMode(ctx)) return viewModeWriteError() as any;
      await requirePermOrThrow(ctx, 'admin.users.manage');
      return adminAuditList(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args);
    },
  );

  // История документа гейтится правом `audit.view` (у супер-админа оно есть по
  // умолчанию, остальным выдаётся в админке) — а НЕ «управлением пользователями»:
  // карточку открывает обычный работник, и такого права у него быть не должно.
  ipcMain.handle('admin:audit:document', async (_e, args: { entityId: string; limit?: number }) => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    await requirePermOrThrow(ctx, 'audit.view');
    return adminAuditDocument(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args);
  });

  ipcMain.handle('admin:audit:dailySummary', async (_e, args?: { date?: string; cutoffHour?: number }) => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    await requirePermOrThrow(ctx, 'admin.users.manage');
    return adminAuditDailySummary(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args);
  });

  // «Удалённое за 3 дня» (промт КАРМАНА #169). Восстановление и окончательное удаление
  // меняют данные ⇒ право `deleted.restore` (по умолчанию суперадмин, остальным — поимённо).
  ipcMain.handle('admin:deleted:list', async (_e, args?: { days?: number }) => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    await requirePermOrThrow(ctx, 'deleted.restore');
    return adminDeletedList(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args);
  });

  ipcMain.handle('admin:deleted:describe', async (_e, args: { kind: string; id: string }) => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    await requirePermOrThrow(ctx, 'deleted.restore');
    return adminDeletedDescribe(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args);
  });

  ipcMain.handle('admin:deleted:restore', async (_e, args: { kind: string; id: string }) => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    await requirePermOrThrow(ctx, 'deleted.restore');
    return adminDeletedRestore(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args);
  });

  ipcMain.handle('admin:deleted:purge', async (_e, args: { kind: string; id: string }) => {
    if (isViewMode(ctx)) return viewModeWriteError() as any;
    await requirePermOrThrow(ctx, 'deleted.restore');
    return adminDeletedPurge(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args);
  });
}
