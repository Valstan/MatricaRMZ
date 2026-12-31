import { LedgerTableName } from '@matricarmz/ledger';
import { SyncTableName, SyncTableRegistry } from '@matricarmz/shared';

import {
  aiChatRequests,
  attributeDefs,
  attributeValues,
  auditLog,
  cardDrafts,
  chatMessages,
  chatReads,
  chatRooms,
  entities,
  entityTypes,
  erpContracts,
  erpCounterparties,
  erpContractPaymentSlots,
  erpContractPayments,
  erpEngineCards,
  erpEngineNumbers,
  erpProductCards,
  erpProductCardNumbers,
  erpEmployeeCards,
  employees,
  erpProductionPrograms,
  erpProductionProgramRows,
  erpEngineReclamations,
  erpEngineVisits,
  erpPartInstances,
  erpPartInstanceEvents,
  erpEmployeeChildren,
  erpOrgEvents,
  erpGiftRecords,
  directoryEngineBrands,
  directoryCategories,
  directoryPositions,
  directoryDepartments,
  uiScreens,
  directoryNomenclatureGroups,
  directoryServices,
  directoryStockWriteOffReasons,
  directoryToolProperties,
  directoryUnits,
  erpToolInstances,
  erpEngineAssemblyBom,
  erpEngineAssemblyBomBrandLinks,
  erpEngineAssemblyBomLines,
  erpEngineInstances,
  erpEngineInventoryLines,
  erpNomenclature,
  erpRegStockBalance,
  erpRegStockMovements,
  ppeAbsences,
  ppeCardNorms,
  ppeCollectiveLines,
  ppeCollectives,
  ppeEmployeeCards,
  ppeGroupMembers,
  ppeGroupNorms,
  ppeGroups,
  ppeIssueCards,
  ppeIssueEntries,
  ppeNormLines,
  ppeNormLineSpecs,
  ppeNormSets,
  ppeOccupationRef,
  ppePrintTemplates,
  signatureDefaults,
  notes,
  noteShares,
  operations,
  userPresence,
  users,
  userSectionAccess,
  warehouseLocations,
} from '../../database/schema.js';

export type PgSyncTableEntry = { drizzle: any; toSyncRow: (r: any) => Record<string, unknown> };

// Единая карта «ledger-таблица → PG-таблица + DTO-строка». Ею отвечает /state/snapshot
// (PostgreSQL — источник истины для клиентов) и ею же ledger:resnapshot-state пересобирает
// проекцию state.json. Одна карта на оба пути, чтобы проекция не могла разойтись со снапшотом
// по набору таблиц или форме строки.
export const PG_SYNC_TABLES: Record<string, PgSyncTableEntry> = {
  [SyncTableName.EntityTypes]: { drizzle: entityTypes, toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.EntityTypes, r) },
  [SyncTableName.Entities]: { drizzle: entities, toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.Entities, r) },
  [SyncTableName.AttributeDefs]: { drizzle: attributeDefs, toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.AttributeDefs, r) },
  [SyncTableName.AttributeValues]: { drizzle: attributeValues, toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.AttributeValues, r) },
  [SyncTableName.Operations]: { drizzle: operations, toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.Operations, r) },
  [SyncTableName.AuditLog]: { drizzle: auditLog, toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.AuditLog, r) },
  [SyncTableName.ChatMessages]: { drizzle: chatMessages, toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ChatMessages, r) },
  [SyncTableName.ChatReads]: { drizzle: chatReads, toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ChatReads, r) },
  [SyncTableName.ChatRooms]: { drizzle: chatRooms, toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ChatRooms, r) },
  [SyncTableName.UserPresence]: { drizzle: userPresence, toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.UserPresence, r) },
  [SyncTableName.Notes]: { drizzle: notes, toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.Notes, r) },
  [SyncTableName.NoteShares]: { drizzle: noteShares, toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.NoteShares, r) },
  [SyncTableName.CardDrafts]: { drizzle: cardDrafts, toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.CardDrafts, r) },
  [SyncTableName.AiChatRequests]: { drizzle: aiChatRequests, toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.AiChatRequests, r) },
  [LedgerTableName.ErpNomenclature]: {
    drizzle: erpNomenclature,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ErpNomenclature, r),
  },
  [LedgerTableName.ErpEngineAssemblyBom]: {
    drizzle: erpEngineAssemblyBom,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ErpEngineAssemblyBom, r),
  },
  [LedgerTableName.ErpEngineAssemblyBomLines]: {
    drizzle: erpEngineAssemblyBomLines,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ErpEngineAssemblyBomLines, r),
  },
  [LedgerTableName.ErpEngineAssemblyBomBrandLinks]: {
    drizzle: erpEngineAssemblyBomBrandLinks,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ErpEngineAssemblyBomBrandLinks, r),
  },
  [LedgerTableName.ErpEngineInstances]: {
    drizzle: erpEngineInstances,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ErpEngineInstances, r),
  },
  [LedgerTableName.ErpEngineInventoryLines]: {
    drizzle: erpEngineInventoryLines,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ErpEngineInventoryLines, r),
  },
  [LedgerTableName.ErpRegStockBalance]: {
    drizzle: erpRegStockBalance,
    toSyncRow: (r: any) => ({
      id: String(r.id),
      nomenclature_id: r.nomenclatureId ?? null,
      part_card_id: r.partCardId ?? null,
      warehouse_location_id: r.warehouseLocationId ?? null,
      qty: Number(r.qty ?? 0),
      reserved_qty: Number(r.reservedQty ?? 0),
      updated_at: Number(r.updatedAt),
    }),
  },
  [LedgerTableName.ErpRegStockMovements]: {
    drizzle: erpRegStockMovements,
    toSyncRow: (r: any) => ({
      id: String(r.id),
      nomenclature_id: String(r.nomenclatureId),
      warehouse_location_id: r.warehouseLocationId ?? null,
      document_header_id: r.documentHeaderId ?? null,
      movement_type: String(r.movementType),
      qty: Number(r.qty ?? 0),
      direction: String(r.direction),
      counterparty_id: r.counterpartyId ?? null,
      reason: r.reason ?? null,
      performed_at: Number(r.performedAt),
      performed_by: r.performedBy ?? null,
      created_at: Number(r.createdAt),
    }),
  },
  [LedgerTableName.WarehouseLocations]: {
    drizzle: warehouseLocations,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.WarehouseLocations, r),
  },
  [LedgerTableName.ErpCounterparties]: {
    drizzle: erpCounterparties,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ErpCounterparties, r),
  },
  [LedgerTableName.ErpContracts]: {
    drizzle: erpContracts,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ErpContracts, r),
  },
  [LedgerTableName.ErpContractPaymentSlots]: {
    drizzle: erpContractPaymentSlots,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ErpContractPaymentSlots, r),
  },
  [LedgerTableName.ErpContractPaymentPayments]: {
    drizzle: erpContractPayments,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ErpContractPaymentPayments, r),
  },
  // Карточки двигателей и реестр номеров РМЗ (план engine-rmz-numbers-2026-10).
  // Карточки в контракте с E3, но в карты pull не попали: холодный снапшот отдавал по
  // ним пустоту, и свежая машина получала реплику только из журнала. Закрыто 27.10.2026
  // вместе с реестром номеров — сторож mirrorTables ловит только таблицы SERVER_MIRROR_TABLES,
  // карточки в этот список не входят и провалились между PR серии (brain #166).
  [LedgerTableName.ErpEngineCards]: {
    drizzle: erpEngineCards,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ErpEngineCards, r),
  },
  [LedgerTableName.ErpEngineNumbers]: {
    drizzle: erpEngineNumbers,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ErpEngineNumbers, r),
  },
  // Карточки изделий и реестр номеров изделий (заказ владельца 09.12.2026).
  // Отдельные таблицы от карточек двигателей: изделие не двигатель, и в карту
  // pull они идут своими строками — так реплика изделий не смешивается с
  // репликой двигателей даже на уровне загрузки.
  [LedgerTableName.ErpProductCards]: {
    drizzle: erpProductCards,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ErpProductCards, r),
  },
  [LedgerTableName.ErpProductCardNumbers]: {
    drizzle: erpProductCardNumbers,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ErpProductCardNumbers, r),
  },
  [LedgerTableName.DirectoryEngineBrands]: {
    drizzle: directoryEngineBrands,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.DirectoryEngineBrands, r),
  },
  [LedgerTableName.DirectoryServices]: {
    drizzle: directoryServices,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.DirectoryServices, r),
  },
  [LedgerTableName.DirectoryNomenclatureGroups]: {
    drizzle: directoryNomenclatureGroups,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.DirectoryNomenclatureGroups, r),
  },
  [LedgerTableName.DirectoryUnits]: {
    drizzle: directoryUnits,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.DirectoryUnits, r),
  },
  [LedgerTableName.DirectoryStockWriteOffReasons]: {
    drizzle: directoryStockWriteOffReasons,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.DirectoryStockWriteOffReasons, r),
  },
  [LedgerTableName.DirectoryCategories]: {
    drizzle: directoryCategories,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.DirectoryCategories, r),
  },
  [LedgerTableName.DirectoryPositions]: {
    drizzle: directoryPositions,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.DirectoryPositions, r),
  },
  [LedgerTableName.DirectoryDepartments]: {
    drizzle: directoryDepartments,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.DirectoryDepartments, r),
  },
  [LedgerTableName.UiScreens]: {
    drizzle: uiScreens,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.UiScreens, r),
  },
  [LedgerTableName.DirectoryToolProperties]: {
    drizzle: directoryToolProperties,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.DirectoryToolProperties, r),
  },
  [LedgerTableName.ErpToolInstances]: {
    drizzle: erpToolInstances,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ErpToolInstances, r),
  },
  [LedgerTableName.Users]: { drizzle: users, toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.Users, r) },
  [LedgerTableName.UserSectionAccess]: {
    drizzle: userSectionAccess,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.UserSectionAccess, r),
  },

  // ── Серверные зеркала Кладовщика (СИЗ), умолчаний подписей и сотрудников ──
  // Строки ведут серверные двери обычными insert/update, а публикаторы зеркал
  // (ppeSyncPublisherService, signatureDefaultsSyncPublisherService) доводят
  // их до журнала. В этой карте они обязаны быть — иначе: (а) холодный снапшот
  // отдаёт пусто и реплика клиента остаётся без модуля целиком (тем же путём
  // проект уже терял erp_engine_instances — сторож usersContractDrift), (б)
  // stampRowSeq не ставит last_server_seq, и источник-табличный pull строку
  // не видит вовсе (`NULL > since` в SQL не TRUE).
  // Форму строки держит реестр: у сотрудников attrs_json срезан — в зеркало
  // едут только ФИО/табельный/должность/активность.
  [LedgerTableName.ErpEmployeeCards]: {
    drizzle: erpEmployeeCards,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ErpEmployeeCards, r),
  },
  [LedgerTableName.Employees]: {
    drizzle: employees,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.Employees, r),
  },
  [LedgerTableName.PpeNormSets]: {
    drizzle: ppeNormSets,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.PpeNormSets, r),
  },
  [LedgerTableName.PpeNormLines]: {
    drizzle: ppeNormLines,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.PpeNormLines, r),
  },
  [LedgerTableName.PpeIssueCards]: {
    drizzle: ppeIssueCards,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.PpeIssueCards, r),
  },
  [LedgerTableName.PpeCardNorms]: {
    drizzle: ppeCardNorms,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.PpeCardNorms, r),
  },
  [LedgerTableName.PpeIssueEntries]: {
    drizzle: ppeIssueEntries,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.PpeIssueEntries, r),
  },
  [LedgerTableName.PpeAbsences]: {
    drizzle: ppeAbsences,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.PpeAbsences, r),
  },
  [LedgerTableName.PpeGroups]: {
    drizzle: ppeGroups,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.PpeGroups, r),
  },
  [LedgerTableName.PpeGroupMembers]: {
    drizzle: ppeGroupMembers,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.PpeGroupMembers, r),
  },
  [LedgerTableName.PpeGroupNorms]: {
    drizzle: ppeGroupNorms,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.PpeGroupNorms, r),
  },
  [LedgerTableName.PpeCollectives]: {
    drizzle: ppeCollectives,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.PpeCollectives, r),
  },
  [LedgerTableName.PpeCollectiveLines]: {
    drizzle: ppeCollectiveLines,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.PpeCollectiveLines, r),
  },
  // Приказ о СИЗ (Минтруд 767н): профессии с пунктами приложений, «приказные» строки
  // норм, личная карточка по форме приложения №3, шаблоны печатных форм. Без них в
  // этой карте клиент не получил бы нормы приказа в pull — а реплика без них
  // молчала бы (строки в журнале есть, а таблицы не читаются).
  [LedgerTableName.PpeOccupationRef]: {
    drizzle: ppeOccupationRef,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.PpeOccupationRef, r),
  },
  [LedgerTableName.PpeNormLineSpecs]: {
    drizzle: ppeNormLineSpecs,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.PpeNormLineSpecs, r),
  },
  [LedgerTableName.PpeEmployeeCards]: {
    drizzle: ppeEmployeeCards,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.PpeEmployeeCards, r),
  },
  [LedgerTableName.PpePrintTemplates]: {
    drizzle: ppePrintTemplates,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.PpePrintTemplates, r),
  },
  [LedgerTableName.SignatureDefaults]: {
    drizzle: signatureDefaults,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.SignatureDefaults, r),
  },
  // Производственная программа (ПП): шапка плана и его строки. Ведёт серверная
  // дверь (productionProgramService), клиент читает реплику. Без записей здесь
  // холодный снапшот отдавал по ПП пустоту (на свежей машине программ не было бы
  // никогда), а `stampRowSeq` не ставил строкам `last_server_seq`.
  [LedgerTableName.ErpProductionPrograms]: {
    drizzle: erpProductionPrograms,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ErpProductionPrograms, r),
  },
  [LedgerTableName.ErpProductionProgramRows]: {
    drizzle: erpProductionProgramRows,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ErpProductionProgramRows, r),
  },
  // Рекламации двигателя (очередь заездов): серверная дверь ведёт, клиент читает
  // реплику. Без записи здесь холодный снапшот отдавал бы пустоту.
  [LedgerTableName.ErpEngineReclamations]: {
    drizzle: erpEngineReclamations,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ErpEngineReclamations, r),
  },
  // Реестр заездов двигателя: триггеры ведут, публикатор доводит до журнала, клиент
  // читает реплику. Без записи здесь холодный снапшот отдавал бы пустоту.
  [LedgerTableName.ErpEngineVisits]: {
    drizzle: erpEngineVisits,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ErpEngineVisits, r),
  },
  // Экземпляры деталей (этап B): серверная дверь и миграция 0154 ведут, публикатор
  // доводит до журнала, клиент читает реплику.
  [LedgerTableName.ErpPartInstances]: {
    drizzle: erpPartInstances,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ErpPartInstances, r),
  },
  [LedgerTableName.ErpPartInstanceEvents]: {
    drizzle: erpPartInstanceEvents,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ErpPartInstanceEvents, r),
  },
  // Детский и организационный модуль: серверная дверь ведёт, клиент читает реплику.
  // Без записей здесь холодный снапшот отдавал бы пустоту.
  [LedgerTableName.ErpEmployeeChildren]: {
    drizzle: erpEmployeeChildren,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ErpEmployeeChildren, r),
  },
  [LedgerTableName.ErpOrgEvents]: {
    drizzle: erpOrgEvents,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ErpOrgEvents, r),
  },
  [LedgerTableName.ErpGiftRecords]: {
    drizzle: erpGiftRecords,
    toSyncRow: (r: any) => SyncTableRegistry.toSyncRow(SyncTableName.ErpGiftRecords, r),
  },
};
