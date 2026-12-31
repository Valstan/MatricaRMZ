// Ledger write authorization policy (RBAC #474, brain #015).
//
// The real write path is /ledger/tx/submit -> applyLedgerTxs, which previously
// authorized by authentication only. This module is the PURE policy layer: it
// maps a ledger write (table + resolved entity_type / operation_type) to the
// capability an operator must hold. Enforcement (resolving the type, checking
// the actor) lives in the backend guard; this stays pure so it is unit-testable
// and shared between server gate and UI caps.
//
// Almost everything is EAV (entities + attribute_values), so the discriminator
// is the entity_type code — NOT the table. Requests/work orders live in
// `operations`, keyed by operation_type.

import { parseRepairHistoryMeta, repairHistoryEntryType, REPAIR_HISTORY_OPERATION_TYPE } from './engineRepairHistory.js';
import { PermissionCode } from './permissions.js';
import { SyncTableName } from '../sync/tables.js';

// Правила видимости атрибутов сотрудника (server-only / credential / HR-чувствительные)
// живут в `./employeeAttrVisibility.ts` — это ЕДИНСТВЕННЫЙ источник для pull-фильтра,
// конструктора отчётов и гейтов записи. Раньше наборы дублировались по файлам и
// разъехались: отчёты считали чувствительность по имени атрибута, а путь правки
// определений не спрашивал про флаг serverOnly вовсе. (аудит 2026-11-29)
export { isServerOnlyAttrCode, isSuperadminOnlyAttrCode, SERVER_ONLY_EMPLOYEE_ATTR_CODES, SUPERADMIN_ONLY_EMPLOYEE_ATTR_CODES } from './employeeAttrVisibility.js';

export type LedgerWriteRequirement =
  | { kind: 'open' } // any authenticated user (per-owner/social/schema metadata)
  | { kind: 'permission'; code: PermissionCode } // operator must hold this permission
  | { kind: 'admin' } // admin/superadmin only (sensitive: contracts/customers)
  | { kind: 'superadmin' } // superadmin only (structural directories)
  | { kind: 'own_employee'; code: PermissionCode } // own employee record, либо держатель кадрового права — PII
  // Своя карточка ЛИБО любое из узких прав (например, только должность).
  | { kind: 'own_employee_any'; code: PermissionCode; alt: PermissionCode[] };

// Server-managed employee auth/security attributes (EAV `attribute_defs.code`) —
// набор живёт в `./employeeAttrVisibility.ts` (единый источник правил видимости).

/**
 * Кто владеет строкой каждой таблицы sync-контракта (brain #015, 2026-09-21).
 *
 * Класс лечился четырежды точечными исключениями (M17, M34/M35, M36, M135): каждая новая
 * таблица попадала в гейт «по имени» и, не будучи размеченной, падала в `?? { kind: 'open' }`.
 * Здесь — механизм вместо восьмого исключения: у КАЖДОЙ таблицы контракта обязательная
 * запись «кто владеет строкой». Карта типизирована `Record<SyncTableName, …>` — новая таблица
 * в `SyncTableName` без записи здесь не проходит typecheck; сторож `syncTableOwnership.guard`
 * сверяет её с `TABLE_REQUIREMENT`, `SERVER_MANAGED_SYNC_TABLES` и построчными проверками.
 *
 * - `server` — клиентский пуш запрещён любой роли, включая суперадмина: у строки свои
 *   серверные двери. Ровно это множество режет backstop в `ledgerAuthzGuard` ДО ветки
 *   `operatorScoped` (см. `SERVER_MANAGED_SYNC_TABLES` ниже — выводится отсюда).
 * - `session` — строку штампует сервер из аутентифицированной сессии; клиентский payload
 *   не читается (`user_presence`: applyPushBatch пишет heartbeat сам).
 * - `append_only` — клиент только добавляет; существующая строка правке и удалению с клиента
 *   не подлежит (`audit_log`: журнал, по которому ловят злоупотребление, нельзя править той
 *   же дверью, что и данные).
 * - `row` — владелец в колонке строки, проверяется построчно в applyPushBatch; `guard` —
 *   буквальная причина отказа, которую сторож ищет в исходнике (проверка обязана существовать).
 * - `type` — требование определяется не таблицей, а кодом типа сущности / операции
 *   (`ENTITY_TYPE_REQUIREMENT` / `OPERATION_TYPE_REQUIREMENT`).
 * - `permission` — требование по таблице в `TABLE_REQUIREMENT` (`kind: 'permission'`).
 * - `schema` — метаданные схемы; данные живут в attribute_values, которые гейтятся.
 */
export type SyncTableOwnership =
  | { owner: 'server'; why: string }
  | { owner: 'session'; why: string }
  | { owner: 'append_only'; why: string }
  | { owner: 'row'; column: string; guard: string }
  | { owner: 'type'; via: 'entity_type' | 'operation_type' }
  | { owner: 'permission' }
  | { owner: 'schema'; why: string };

export const SYNC_TABLE_OWNERSHIP: Readonly<Record<SyncTableName, SyncTableOwnership>> = {
  [SyncTableName.EntityTypes]: { owner: 'schema', why: 'клиент регистрирует типы при первом открытии раздела (ensureAttributeDefs)' },
  [SyncTableName.AttributeDefs]: { owner: 'schema', why: 'то же; защищённые коды режет backstop по коду атрибута' },
  [SyncTableName.Entities]: { owner: 'type', via: 'entity_type' },
  [SyncTableName.AttributeValues]: { owner: 'type', via: 'entity_type' },
  [SyncTableName.Operations]: { owner: 'type', via: 'operation_type' },
  [SyncTableName.AuditLog]: { owner: 'append_only', why: 'журнал действий: сервер штампует актора, существующую строку не перезаписывает' },
  [SyncTableName.ChatMessages]: { owner: 'row', column: 'sender_user_id', guard: 'sync_policy_denied: chat_message_sender' },
  [SyncTableName.ChatReads]: { owner: 'row', column: 'user_id', guard: 'sync_policy_denied: chat_room_member' },
  [SyncTableName.ChatRooms]: { owner: 'row', column: 'owner_user_id', guard: 'sync_policy_denied: chat_room_owner' },
  [SyncTableName.UserPresence]: { owner: 'session', why: 'heartbeat пишется сервером из сессии пуша; клиентский payload не читается' },
  // B6.1a: HR-карточка — строгая employees, первый шаг pull-only (зеркало EAV,
  // триггеры + публикатор); клиентский push запрещён до флипа B6.1c.
  [SyncTableName.Employees]: { owner: 'server', why: 'триггеры EAV employee + публикатор словарей (B6.1a)' },
  [SyncTableName.Notes]: { owner: 'row', column: 'owner_user_id', guard: 'sync_policy_denied: note_owner' },
  [SyncTableName.NoteShares]: { owner: 'row', column: 'recipient_user_id', guard: 'sync_policy_denied: note_share' },
  [SyncTableName.CardDrafts]: { owner: 'row', column: 'owner_user_id', guard: 'sync_policy_denied: card_draft_owner' },
  [SyncTableName.AiChatRequests]: { owner: 'row', column: 'user_id', guard: 'applyAiChatPushPolicy(' },
  [SyncTableName.ErpNomenclature]: { owner: 'permission' },
  [SyncTableName.ErpEngineAssemblyBom]: { owner: 'permission' },
  [SyncTableName.ErpEngineAssemblyBomLines]: { owner: 'permission' },
  [SyncTableName.ErpEngineAssemblyBomBrandLinks]: { owner: 'permission' },
  [SyncTableName.ErpEngineInstances]: { owner: 'permission' },
  [SyncTableName.ErpRegStockBalance]: { owner: 'server', why: 'регистр считает сервер по проведённым документам' },
  [SyncTableName.ErpRegStockMovements]: { owner: 'server', why: 'регистр считает сервер по проведённым документам' },
  [SyncTableName.ErpEngineInventoryLines]: { owner: 'permission' },
  // Справочник складов ведут только серверные двери (`warehouseLocationsService`), клиент
  // его читает. Без этой строки любой авторизованный клиент мог бы крафтить строку локации
  // и, например, переименовать цех у всего парка.
  [SyncTableName.WarehouseLocations]: { owner: 'server', why: 'warehouseLocationsService + публикатор зеркала' },
  // Словарные зеркала pull-only: пишут их только триггеры EAV-зеркал (0083/0084 + pending-гард
  // 0102), клиент читает реплику. Без этих строк крафт строки договора с клиента ушёл бы в журнал.
  [SyncTableName.ErpCounterparties]: { owner: 'server', why: 'триггер rebuild_erp_counterparty + публикатор словарей' },
  [SyncTableName.ErpContracts]: { owner: 'server', why: 'триггер rebuild_erp_contract + публикатор словарей' },
  [SyncTableName.DirectoryEngineBrands]: { owner: 'server', why: 'триггеры mirror_engine_brand_* + публикатор словарей' },
  // B5a: зеркало услуг — триггеры EAV service → directory_services, публикатор словарей.
  [SyncTableName.DirectoryServices]: { owner: 'server', why: 'триггеры mirror_directory_service_* + публикатор словарей' },
  // B5b: строгие зеркала складских справочников — триггеры EAV + публикатор словарей.
  [SyncTableName.DirectoryNomenclatureGroups]: { owner: 'server', why: 'триггеры mirror_directory_nomenclature_group_* + публикатор словарей' },
  [SyncTableName.DirectoryUnits]: { owner: 'server', why: 'триггеры mirror_directory_unit_* + публикатор словарей' },
  [SyncTableName.DirectoryStockWriteOffReasons]: { owner: 'server', why: 'триггеры mirror_directory_stock_write_off_reason_* + публикатор словарей' },
  // B5d: категории — строгая таблица, пишут только серверная дверь + публикатор словарей.
  [SyncTableName.DirectoryCategories]: { owner: 'server', why: 'дверь /categories + публикатор словарей' },
  // B5d: должности — строгая таблица, пишут только серверная дверь + публикатор словарей.
  [SyncTableName.DirectoryPositions]: { owner: 'server', why: 'дверь /positions + публикатор словарей' },
  // B5d: подразделения — строгая таблица, пишут только серверная дверь + публикатор словарей.
  [SyncTableName.DirectoryDepartments]: { owner: 'server', why: 'дверь /departments + публикатор словарей' },
  // B5d: экран конструктора пишёт клиент; владение — section_id строки, editor раздела
  // проверяет ledgerAuthzGuard и повторно applyPushBatch (как у EAV ui_screen).
  [SyncTableName.UiScreens]: { owner: 'row', column: 'section_id', guard: 'sync_policy_denied: ui_screen_section' },
  // B5c-2: инструмент и справочник свойств — строгие таблицы, клиенты пишут push-ом
  // (офлайн, как было у EAV); требование — masterdata.edit в TABLE_REQUIREMENT.
  [SyncTableName.ErpToolInstances]: { owner: 'permission' },
  [SyncTableName.DirectoryToolProperties]: { owner: 'permission' },
  [SyncTableName.Users]: { owner: 'server', why: 'setEmployeeAuth + публикатор зеркала (B3/R3)' },
  [SyncTableName.UserSectionAccess]: { owner: 'server', why: 'setEmployeeSectionAccess + публикатор зеркала (B3/R3)' },
  // Платежи контрактов (contract-payments-strict-2026-10): клиенты пишут push-ом
  // (бухгалтерия и планшет в цеху — офлайн как был у EAV), требование — в TABLE_REQUIREMENT.
  [SyncTableName.ErpContractPaymentSlots]: { owner: 'permission' },
  [SyncTableName.ErpContractPaymentPayments]: { owner: 'permission' },
  // Карточки двигателей (план engine-cards-strict-2026-10, E3): клиенты пишут push-ом
  // (цех с планшета, офлайн-запись как была у EAV), требование — в TABLE_REQUIREMENT.
  // EAV-след пишет сервер при apply (старые клиенты читают EAV до E5-freeze).
  [SyncTableName.ErpEngineCards]: { owner: 'permission' },
  // Реестр номеров РМЗ (план engine-rmz-numbers-2026-10): номер выдаёт сервер, клиент
  // только читает. Без этой строки крафт «выдать себе RMZ1» с клиента ушёл бы в журнал.
  [SyncTableName.ErpEngineNumbers]: { owner: 'server', why: 'reconcileEngineNumbers + публикатор зеркала' },
  // Кладовщик (СИЗ), MVP: ведут только серверные двери (нормы/карточки/выдачи),
  // клиент читает реплику. Без этих строк крафт строки нормы с клиента ушёл бы в журнал.
  [SyncTableName.PpeNormSets]: { owner: 'server', why: 'ppeService + публикатор зеркала' },
  [SyncTableName.PpeNormLines]: { owner: 'server', why: 'ppeService + публикатор зеркала' },
  [SyncTableName.PpeIssueCards]: { owner: 'server', why: 'ppeService + публикатор зеркала' },
  [SyncTableName.PpeCardNorms]: { owner: 'server', why: 'ppeService + публикатор зеркала' },
  [SyncTableName.PpeIssueEntries]: { owner: 'server', why: 'ppeService + публикатор зеркала' },
  [SyncTableName.PpeAbsences]: { owner: 'server', why: 'ppeService + публикатор зеркала (фаза 2)' },
  [SyncTableName.PpeGroups]: { owner: 'server', why: 'ppeService + публикатор зеркала (фаза 2)' },
  [SyncTableName.PpeGroupMembers]: { owner: 'server', why: 'ppeService + публикатор зеркала (фаза 2)' },
  [SyncTableName.PpeGroupNorms]: { owner: 'server', why: 'ppeService + публикатор зеркала (фаза 2)' },
  [SyncTableName.PpeCollectives]: { owner: 'server', why: 'ppeService + публикатор зеркала (фаза 2)' },
  [SyncTableName.PpeCollectiveLines]: { owner: 'server', why: 'ppeService + публикатор зеркала (фаза 2)' },
  // Сотрудники СИЗ (PR-6): пишет только импорт ЗУП (серверная дверь REST),
  // клиент читает реплику. Без строки крафт карточки сотрудника ушёл бы в журнал.
  [SyncTableName.ErpEmployeeCards]: { owner: 'server', why: 'ppeImportService + публикатор зеркала' },
  // Приказ о СИЗ (Минтруд 767н): ведут серверные двери (REST) + публикатор зеркала,
  // клиент читает реплику. Без строк крафт приказных норм ушёл бы в журнал.
  [SyncTableName.PpeOccupationRef]: { owner: 'server', why: 'ppeOrderNormsService + публикатор зеркала' },
  [SyncTableName.PpeNormLineSpecs]: { owner: 'server', why: 'ppeOrderNormsService + публикатор зеркала' },
  [SyncTableName.PpeEmployeeCards]: { owner: 'server', why: 'ppeOrderNormsService + публикатор зеркала' },
  [SyncTableName.PpePrintTemplates]: { owner: 'server', why: 'ppeOrderNormsService + публикатор зеркала' },
  // Умолчания подписей (PR-5): ведёт только админская дверь (REST), клиент читает
  // реплику. Без строки крафт умолчания с клиента ушёл бы в журнал.
  [SyncTableName.SignatureDefaults]: { owner: 'server', why: 'signatureDefaultsService + публикатор зеркала' },
  // Производственная программа (ПП): ведёт серверная дверь (productionProgramService),
  // клиент читает реплику. Без строк крафт плана ПП с клиента ушёл бы в журнал.
  [SyncTableName.ErpProductionPrograms]: { owner: 'server', why: 'productionProgramService + публикатор зеркала' },
  [SyncTableName.ErpProductionProgramRows]: { owner: 'server', why: 'productionProgramService + публикатор зеркала' },
  // Карточки изделий (заказ владельца 09.12.2026): клиенты пишут push-ом (цех с
  // планшета, офлайн), сервер публикует — ровно как карточки двигателей. Требование
  // — в TABLE_REQUIREMENT (право на изделия), гейт дублей — не здесь, а в
  // pre-sign партиции push.
  [SyncTableName.ErpProductCards]: { owner: 'permission' },
  // Реестр номеров изделий: номер выдаёт сервер, клиент только читает. Без этой
  // строки крафт «выдать себе номер» с клиента ушёл бы в журнал.
  [SyncTableName.ErpProductCardNumbers]: { owner: 'server', why: 'выдача номера изделия сервером + публикатор зеркала' },
  // Рекламации двигателя (очередь заездов): ведёт серверная дверь
  // (engineReclamationService), клиент читает реплику.
  [SyncTableName.ErpEngineReclamations]: { owner: 'server', why: 'engineReclamationService + публикатор зеркала' },
  // Реестр заездов двигателя: ведут триггеры из карточки двигателя и очереди
  // рекламаций, публикатор зеркала доводит строки до журнала. Клиент только читает.
  [SyncTableName.ErpEngineVisits]: { owner: 'server', why: 'триггеры заездов + публикатор зеркала' },
  // Реестр экземпляров деталей: ведёт серверная дверь (partInstanceService) и
  // публикатор зеркала, клиент только читает реплику.
  [SyncTableName.ErpPartInstances]: { owner: 'server', why: 'partInstanceService + публикатор зеркала' },
  [SyncTableName.ErpPartInstanceEvents]: { owner: 'server', why: 'partInstanceService + публикатор зеркала' },
  // Детский модуль: ведёт серверная дверь (childrenService), клиент читает реплику.
  // Без строк крафт карточки ребёнка с клиента ушёл бы в журнал.
  [SyncTableName.ErpEmployeeChildren]: { owner: 'server', why: 'childrenService + публикатор зеркала' },
  // Организационный модуль: ведёт серверная дверь (organizationService).
  [SyncTableName.ErpOrgEvents]: { owner: 'server', why: 'organizationService + публикатор зеркала' },
  [SyncTableName.ErpGiftRecords]: { owner: 'server', why: 'organizationService + публикатор зеркала' },
};

// Таблицы, которые клиент не пишет никогда, — по ТАБЛИЦЕ, а не по коду атрибута (B3/R3).
//
// Backstop по коду атрибута сидит на attribute_values и на строгие таблицы не
// распространяется. Как только users входит в sync-контракт, без этого списка
// любой авторизованный клиент крафтит ledger-tx `upsert users {id: <свой>,
// system_role:'superadmin', access_enabled:true}` — эскалация одной строкой.
// Записи в TABLE_REQUIREMENT недостаточно: для НЕ-operator ролей (admin,
// легаси `user`, pending, employee) гейт requirement'ов обходится целиком
// (ledgerAuthzGuard: `if (!operatorScoped) { allowed.push(inp); continue; }`).
// Поэтому запрет — отдельный, безусловный, ДО ветки operatorScoped.
//
// Множество не пишется руками — выводится из карты владения выше (один источник).
export const SERVER_MANAGED_SYNC_TABLES: ReadonlySet<string> = new Set(
  (Object.keys(SYNC_TABLE_OWNERSHIP) as SyncTableName[]).filter((t) => SYNC_TABLE_OWNERSHIP[t].owner === 'server'),
);

export function isServerManagedSyncTable(table: string | null | undefined): boolean {
  return SERVER_MANAGED_SYNC_TABLES.has((table ?? '').trim());
}

// Employee attrs that ONLY the superadmin may write from a client (owner decision
// 2026-07-26: управление доступами — в одних руках). Not in the server-only list
// because the superadmin's own client legitimately writes them (AccessSectionsPage /
// employee card mirror) — but the own_employee rule alone would let ANY operator
// grant their own record `section_access: {…: 'editor'}` (privilege escalation).
// Сам набор живёт в `./employeeAttrVisibility.ts` — рядом с server-only и credential.

/** Код атрибута «должность» в карточке сотрудника. */
export const EMPLOYEE_POSITION_ATTR_CODE = 'role';

/** True если строка пишет именно должность сотрудника. */
export function isEmployeePositionAttrCode(attrCode: string | null | undefined): boolean {
  return (attrCode ?? '').trim().toLowerCase() === EMPLOYEE_POSITION_ATTR_CODE;
}

/**
 * Коды атрибутов фактических размеров сотрудника (`ppe_size_clothes`,
 * `ppe_size_shoes`, `ppe_height`). Их правит кладовщик по узкому праву
 * `employees.sizes.edit` — решение владельца 19.11.2026.
 */
export const EMPLOYEE_SIZE_ATTR_CODES: readonly string[] = [
  'ppe_size_clothes',
  'ppe_size_shoes',
  'ppe_height',
];

/** True если строка пишет один из фактических размеров сотрудника. */
export function isEmployeeSizeAttrCode(attrCode: string | null | undefined): boolean {
  return EMPLOYEE_SIZE_ATTR_CODES.includes((attrCode ?? '').trim().toLowerCase());
}

// entity_type code -> requirement (entities / attribute_values rows).
const ENTITY_TYPE_REQUIREMENT: Record<string, LedgerWriteRequirement> = {
  engine: { kind: 'permission', code: PermissionCode.EnginesEdit },
  engine_node: { kind: 'permission', code: PermissionCode.EnginesEdit },
  // Изделие (продукция) — заказ владельца 09.12.2026. Отдельный тип карточки и
  // отдельное право: изделие ведёт цех, но править его правом «двигатели» нельзя.
  // ⚠️ Запись ОБЯЗАТЕЛЬНА: неизвестный тип сущности открывается (fail open) —
  // без неё строка карточки изделия прошла бы без права.
  product_item: { kind: 'permission', code: PermissionCode.ProductsEdit },

  part: { kind: 'permission', code: PermissionCode.PartsEdit },
  part_template: { kind: 'permission', code: PermissionCode.PartsEdit },
  part_engine_brand: { kind: 'permission', code: PermissionCode.PartsEdit },
  nomenclature: { kind: 'permission', code: PermissionCode.PartsEdit },

  engine_brand: { kind: 'permission', code: PermissionCode.MasterDataEdit },
  product: { kind: 'permission', code: PermissionCode.MasterDataEdit },
  category: { kind: 'permission', code: PermissionCode.MasterDataEdit },
  unit: { kind: 'permission', code: PermissionCode.MasterDataEdit },
  tool: { kind: 'permission', code: PermissionCode.MasterDataEdit },
  tool_property: { kind: 'permission', code: PermissionCode.MasterDataEdit },
  tool_catalog: { kind: 'permission', code: PermissionCode.MasterDataEdit },

  service: { kind: 'permission', code: PermissionCode.ServicesEdit },
  work_order: { kind: 'permission', code: PermissionCode.WorkOrdersEdit },

  // Contracts / counterparties gate on a DEDICATED ContractsEdit permission
  // (not masterdata.edit) so contract access is granted independently of general
  // reference-data editing — a technolog who edits brands/parts does NOT get
  // contracts unless explicitly granted. Matches the UI, where the contract /
  // counterparty edit surfaces gate on caps.canEditContracts.
  contract: { kind: 'permission', code: PermissionCode.ContractsEdit },
  customer: { kind: 'permission', code: PermissionCode.ContractsEdit },
  // Своя карточка — всем (самообслуживание профиля); чужие — только по кадровому
  // праву: без него оператор с доступом к разделу «Персонал» всё равно упирался в
  // отказ синка, и «дайте права» галочками не лечилось (прод 2026-08-12).
  // Служебные поля (логин, системная роль, доступ) остаются закрыты для всех
  // клиентских записей — их режет backstop выше по коду, до этого правила.
  employee: { kind: 'own_employee', code: PermissionCode.EmployeesCreate },

  // structural directories — superadmin only
  workshop: { kind: 'superadmin' },
  section: { kind: 'superadmin' },
  department: { kind: 'superadmin' },
  store: { kind: 'superadmin' },
  link_field_rule: { kind: 'superadmin' },
};

// operation_type code -> requirement (operations rows). Everything except the
// supply request is engine-flow / stock work — one operator enters it all, so
// it gates on OperationsEdit (held by both engineer and master).
const OPERATION_TYPE_REQUIREMENT: Record<string, LedgerWriteRequirement> = {
  supply_request: { kind: 'permission', code: PermissionCode.SupplyRequestsEdit },
};

// Non-EAV tables. Per-owner/social/schema-metadata rows are open to any
// authenticated user (already owner-checked elsewhere); ERP entity tables map
// to the technolog/engine domain.
const TABLE_REQUIREMENT: Record<string, LedgerWriteRequirement> = {
  [SyncTableName.Notes]: { kind: 'open' },
  [SyncTableName.NoteShares]: { kind: 'open' },
  [SyncTableName.ChatMessages]: { kind: 'open' },
  // AI-чат: owner-checked + rate-limited в push-guard (aiChatPushGuard)
  [SyncTableName.AiChatRequests]: { kind: 'open' },
  [SyncTableName.ChatReads]: { kind: 'open' },
  // Комнаты: право на строку проверяется в push-гарде (правит только создатель).
  [SyncTableName.ChatRooms]: { kind: 'open' },
  // Черновики: owner-private, владелец проверяется в push-гарде (card_draft_owner).
  [SyncTableName.CardDrafts]: { kind: 'open' },
  // Presence: сервер штампует heartbeat сам из сессии, клиентский payload не читается.
  [SyncTableName.UserPresence]: { kind: 'open' },
  // Журнал действий: добавлять может любой аутентифицированный, править существующую
  // строку — никто с клиента (append-only в applyPushBatch).
  [SyncTableName.AuditLog]: { kind: 'open' },
  // schema metadata — not the sensitive surface (data lives in attribute_values, which IS gated)
  [SyncTableName.EntityTypes]: { kind: 'open' },
  [SyncTableName.AttributeDefs]: { kind: 'open' },
  // Регистры склада считает сервер по проведённым документам. До 21.09 стояло `open`:
  // клиент подписывал произвольное движение склада в неизменяемый журнал, а от записи в PG
  // спасало только отсутствие обработчика в applyPushBatch — случайность, не гейт.
  [SyncTableName.ErpRegStockBalance]: { kind: 'superadmin' },
  [SyncTableName.ErpRegStockMovements]: { kind: 'superadmin' },
  // ERP entity tables -> technolog/engine domain
  [SyncTableName.ErpNomenclature]: { kind: 'permission', code: PermissionCode.PartsEdit },
  [SyncTableName.ErpEngineAssemblyBom]: { kind: 'permission', code: PermissionCode.MasterDataEdit },
  [SyncTableName.ErpEngineAssemblyBomLines]: { kind: 'permission', code: PermissionCode.MasterDataEdit },
  [SyncTableName.ErpEngineAssemblyBomBrandLinks]: { kind: 'permission', code: PermissionCode.MasterDataEdit },
  [SyncTableName.ErpEngineInstances]: { kind: 'permission', code: PermissionCode.EnginesEdit },
  // Строки списка деталей пишет тот же оператор, что и лист (IPC checklists:engine:save
  // гейтится operations.edit); построчный гейт по двигателю — вместе с push с клиента (E2).
  [SyncTableName.ErpEngineInventoryLines]: { kind: 'permission', code: PermissionCode.OperationsEdit },
  // B3/R3 — вторая линия к безусловному табличному backstop'у выше. Сам по себе
  // 'superadmin' здесь не защищает (для не-operator ролей гейт обходится), но
  // оставляет верный ответ, если backstop когда-нибудь снимут: fail-open от
  // `?? { kind: 'open' }` для этих таблиц недопустим.
  [SyncTableName.WarehouseLocations]: { kind: 'superadmin' },
  [SyncTableName.Employees]: { kind: 'superadmin' },
  [SyncTableName.ErpCounterparties]: { kind: 'superadmin' },
  [SyncTableName.ErpContracts]: { kind: 'superadmin' },
  [SyncTableName.DirectoryEngineBrands]: { kind: 'superadmin' },
  [SyncTableName.DirectoryServices]: { kind: 'superadmin' },
  [SyncTableName.DirectoryNomenclatureGroups]: { kind: 'superadmin' },
  [SyncTableName.DirectoryUnits]: { kind: 'superadmin' },
  [SyncTableName.DirectoryStockWriteOffReasons]: { kind: 'superadmin' },
  [SyncTableName.DirectoryCategories]: { kind: 'superadmin' },
  [SyncTableName.DirectoryPositions]: { kind: 'superadmin' },
  [SyncTableName.DirectoryDepartments]: { kind: 'superadmin' },
  [SyncTableName.UiScreens]: { kind: 'open' },
  [SyncTableName.ErpToolInstances]: { kind: 'permission', code: PermissionCode.MasterDataEdit },
  [SyncTableName.DirectoryToolProperties]: { kind: 'permission', code: PermissionCode.MasterDataEdit },
  [SyncTableName.Users]: { kind: 'superadmin' },
  [SyncTableName.UserSectionAccess]: { kind: 'superadmin' },
  // Платежи контрактов пишут те же роли, что правят договоры (бухгалтерия/офис).
  [SyncTableName.ErpContractPaymentSlots]: { kind: 'permission', code: PermissionCode.ContractsEdit },
  [SyncTableName.ErpContractPaymentPayments]: { kind: 'permission', code: PermissionCode.ContractsEdit },
  // Карточки двигателей (план engine-cards-strict-2026-10, E3): те же роли, что
  // правят двигатели (цех с планшета, офлайн-push). Гейты дублей — не здесь, а в
  // pre-sign партиции push (engineCardPushGuard): requirement видит только права.
  [SyncTableName.ErpEngineCards]: { kind: 'permission', code: PermissionCode.EnginesEdit },
  // Карточки изделий (заказ владельца 09.12.2026): те же роли, что ведут изделия
  // в цеху, — отдельное право `products.edit`, чтобы изделия не правились тем же
  // правом, что и двигатели (и наоборот).
  [SyncTableName.ErpProductCards]: { kind: 'permission', code: PermissionCode.ProductsEdit },
  // Реестр номеров изделий — вторая линия к безусловному табличному backstop'у выше.
  [SyncTableName.ErpProductCardNumbers]: { kind: 'superadmin' },
  // Реестр номеров РМЗ — вторая линия к безусловному табличному backstop'у выше.
  [SyncTableName.ErpEngineNumbers]: { kind: 'superadmin' },
  // Кладовщик (СИЗ), MVP — вторая линия к безусловному табличному backstop'у выше.
  [SyncTableName.PpeNormSets]: { kind: 'superadmin' },
  [SyncTableName.PpeNormLines]: { kind: 'superadmin' },
  [SyncTableName.PpeIssueCards]: { kind: 'superadmin' },
  [SyncTableName.PpeCardNorms]: { kind: 'superadmin' },
  [SyncTableName.PpeIssueEntries]: { kind: 'superadmin' },
  [SyncTableName.PpeAbsences]: { kind: 'superadmin' },
  [SyncTableName.PpeGroups]: { kind: 'superadmin' },
  [SyncTableName.PpeGroupMembers]: { kind: 'superadmin' },
  [SyncTableName.PpeGroupNorms]: { kind: 'superadmin' },
  [SyncTableName.PpeCollectives]: { kind: 'superadmin' },
  [SyncTableName.PpeCollectiveLines]: { kind: 'superadmin' },
  // Сотрудники СИЗ (PR-6) — вторая линия к безусловному табличному backstop'у выше.
  [SyncTableName.ErpEmployeeCards]: { kind: 'superadmin' },
  // Приказ о СИЗ — вторая линия к безусловному табличному backstop'у выше.
  [SyncTableName.PpeOccupationRef]: { kind: 'superadmin' },
  [SyncTableName.PpeNormLineSpecs]: { kind: 'superadmin' },
  [SyncTableName.PpeEmployeeCards]: { kind: 'superadmin' },
  [SyncTableName.PpePrintTemplates]: { kind: 'superadmin' },
  // Умолчания подписей (PR-5) — вторая линия к безусловному табличному backstop'у выше.
  [SyncTableName.SignatureDefaults]: { kind: 'superadmin' },
  // Производственная программа (ПП) — вторая линия к безусловному табличному
  // backstop'у выше. Сама запись плана идёт серверной дверью REST, где право
  // `production_program.edit`; клиентский push закрыт владением server.
  [SyncTableName.ErpProductionPrograms]: { kind: 'superadmin' },
  [SyncTableName.ErpProductionProgramRows]: { kind: 'superadmin' },
  // Рекламации двигателя — вторая линия к безусловному табличному backstop'у выше.
  // Сама запись идёт серверной дверью REST, где право `engines.edit`.
  [SyncTableName.ErpEngineReclamations]: { kind: 'superadmin' },
  // Реестр заездов — вторая линия к безусловному табличному backstop'у выше.
  [SyncTableName.ErpEngineVisits]: { kind: 'superadmin' },
  // Реестр экземпляров деталей — вторая линия к табличному backstop'у: пишет
  // серверная дверь REST (право erp.documents.post), клиентский push закрыт.
  [SyncTableName.ErpPartInstances]: { kind: 'superadmin' },
  [SyncTableName.ErpPartInstanceEvents]: { kind: 'superadmin' },
  // Детский и организационный модули — вторая линия к безусловному табличному
  // backstop'у выше. Сама запись идёт серверной дверью REST, где право
  // `children.edit` / `organization.edit`; клиентский push закрыт владением server.
  [SyncTableName.ErpEmployeeChildren]: { kind: 'superadmin' },
  [SyncTableName.ErpOrgEvents]: { kind: 'superadmin' },
  [SyncTableName.ErpGiftRecords]: { kind: 'superadmin' },
};

/**
 * Строка единого списка этапов в батче синка: `operations` типа `repair_history_entry`,
 * чья meta классифицируется как `stage` (шаг 8/2+ плана unified-repair-stages).
 *
 * Права — шире, чем у строк этапов работ: отметку ставит и узкий круг вручную
 * (`work_sheets.edit`, шлюз IPC `workSheets:stages:save`), и мастера автоматами
 * (`advanceEngineStatusForWorkOrder`, обкатка, проведение актов — идут как текущий
 * пользователь с `operations.edit`). Конъюнкция здесь роняла бы чужую половину:
 * требовать только `work_sheets.edit` — глушить авто-метки мастеров без именного
 * права; требовать только `operations.edit` — глушить ручные метки круга без
 * мастерской роли. Поэтому дизъюнкция — в backstop'е гарда, см.
 * `partitionLedgerInputsByAuthz`.
 */
export function isRepairStageRowWrite(args: {
  table: string;
  operationType?: string | null;
  operationMetaJson?: string | null;
}): boolean {
  if (args.table !== SyncTableName.Operations) return false;
  const op = (args.operationType ?? '').trim();
  if (op !== REPAIR_HISTORY_OPERATION_TYPE) return false;
  const meta = parseRepairHistoryMeta(args.operationMetaJson ?? null);
  return meta != null && repairHistoryEntryType(meta, op) === 'stage';
}

/**
 * Строка этапа работ в батче синка: `operations` типа `repair_history_entry`, чья meta
 * классифицируется как `sheet`. Этапы работ заполняет поимённый круг (`work_sheets.edit`),
 * а `operations.edit` есть у мастеров — поэтому у этих строк своё требование, и гейд
 * применяет его КО ВСЕМ ролям, кроме суперадмина (в отличие от прочих requirement'ов,
 * которые admin / легаси `user` обходят).
 */
export function isWorkSheetRowWrite(args: {
  table: string;
  operationType?: string | null;
  operationMetaJson?: string | null;
}): boolean {
  if (args.table !== SyncTableName.Operations) return false;
  const op = (args.operationType ?? '').trim();
  if (op !== REPAIR_HISTORY_OPERATION_TYPE) return false;
  const meta = parseRepairHistoryMeta(args.operationMetaJson ?? null);
  return meta != null && repairHistoryEntryType(meta, op) === 'sheet';
}

/**
 * Required capability for a single ledger write. `entityTypeCode` must be the
 * resolved entity_type code for entities/attribute_values rows; `operationType`
 * the operation_type for operations rows. Unknown/unmapped entity TYPES fail OPEN
 * (availability over strictness — migration safety; sensitive types are mapped
 * explicitly; переворот — вместе с B6 и прогретой офлайн-очередью парка). Adding a
 * new sensitive entity_type REQUIRES a map entry here.
 *
 * Unknown TABLES fail CLOSED (с 21.09): каждая таблица контракта размечена в
 * `SYNC_TABLE_OWNERSHIP` и `TABLE_REQUIREMENT` (сторож это держит), а всё, чего нет
 * в `SyncTableName`, отвергает `ensureSyncTable` ещё до гейта — так что сюда
 * попадает только строка, которую забыли разметить, и она не должна быть открытой.
 */
export function ledgerWriteRequirement(args: {
  table: string;
  entityTypeCode?: string | null;
  operationType?: string | null;
  /**
   * `meta_json` строки operations. Строка этапа работ — та же запись истории ремонта
   * (`repair_history_entry`), что и ручная запись мастера; отличает их только meta
   * (`entryType: 'sheet'` / `sheet`). Без meta (легаси-очередь) — прежний фолбэк.
   */
  operationMetaJson?: string | null;
  /** Код атрибута строки (для attribute_values) — нужен для узких прав по полям карточки. */
  attrCode?: string | null;
}): LedgerWriteRequirement {
  const { table } = args;

  if (table === SyncTableName.Entities || table === SyncTableName.AttributeValues) {
    const code = (args.entityTypeCode ?? '').trim();
    if (!code) return { kind: 'open' };
    // Должность сотрудника — узкое право: кладовщик правит должность, чтобы
    // подобралась норма приказа, но кадровую карточку целиком не ведёт.
    if (code === 'employee' && table === SyncTableName.AttributeValues && isEmployeePositionAttrCode(args.attrCode)) {
      return {
        kind: 'own_employee_any',
        code: PermissionCode.EmployeesCreate,
        alt: [PermissionCode.EmployeesPositionEdit],
      };
    }
    // Размеры сотрудника — тоже узкое право (решение владельца 19.11.2026):
    // кладовщик меряет сотрудника при выдаче СИЗ и вносит размеры сам.
    if (code === 'employee' && table === SyncTableName.AttributeValues && isEmployeeSizeAttrCode(args.attrCode)) {
      return {
        kind: 'own_employee_any',
        code: PermissionCode.EmployeesCreate,
        alt: [PermissionCode.EmployeesSizesEdit],
      };
    }
    return ENTITY_TYPE_REQUIREMENT[code] ?? { kind: 'open' };
  }

  if (table === SyncTableName.Operations) {
    if (isWorkSheetRowWrite(args)) return { kind: 'permission', code: PermissionCode.WorkSheetsEdit };
    // Строка единого списка этапов (шаг 8/4): дизъюнкцию прав (`work_sheets.edit`
    // ИЛИ `operations.edit`) держит backstop в `partitionLedgerInputsByAuthz` — он
    // строже и работает для всех ролей, кроме суперадмина. Здесь `open`, чтобы
    // прошедших backstop не резало второе требование: ни одно одиночное право
    // обе половины (ручные метки узкого круга + авто-метки мастеров) не покрывает.
    if (isRepairStageRowWrite(args)) return { kind: 'open' };
    const op = (args.operationType ?? '').trim();
    return OPERATION_TYPE_REQUIREMENT[op] ?? { kind: 'permission', code: PermissionCode.OperationsEdit };
  }

  return TABLE_REQUIREMENT[table] ?? { kind: 'superadmin' };
}

/**
 * Does an operator satisfy a requirement? Only called for operator roles — the
 * backend bypasses the gate entirely for superadmin/admin/legacy-user (so today's
 * behavior is preserved and no one breaks until reassigned a scoped role).
 *
 * `perms` is the actor's effective permission map; `ownerEntityId` is the entity
 * the row belongs to (row id for entities, entity_id for attribute_values).
 */
export function operatorMeetsRequirement(
  req: LedgerWriteRequirement,
  ctx: { perms: Record<string, boolean>; actorId: string; ownerEntityId?: string | null },
): boolean {
  switch (req.kind) {
    case 'open':
      return true;
    case 'permission':
      return ctx.perms[req.code] === true;
    case 'own_employee':
      if (ctx.perms[req.code] === true) return true;
      return !!ctx.ownerEntityId && ctx.ownerEntityId === ctx.actorId;
    case 'own_employee_any':
      if (ctx.perms[req.code] === true) return true;
      if (req.alt.some((code) => ctx.perms[code] === true)) return true;
      return !!ctx.ownerEntityId && ctx.ownerEntityId === ctx.actorId;
    case 'admin':
    case 'superadmin':
      // operators are neither — these are reachable only by the bypassed roles
      return false;
  }
}
