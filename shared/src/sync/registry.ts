/**
 * SyncTableRegistry -- единый источник правды для всех таблиц синхронизации.
 *
 * Централизует:
 *  - Zod-схему каждой таблицы
 *  - Маппинг camelCase (drizzle) <-> snake_case (DTO/ledger)
 *  - Conflict-target поля для UPSERT
 *  - Граф зависимостей (порядок обработки)
 *  - Маппинг SyncTableName <-> LedgerTableName
 *
 * Используется на сервере и клиенте вместо дублированных TABLE_MAP / SYNC_TABLES / toSyncRow.
 */
import type { z } from 'zod';

import { SyncTableName } from './tables.js';
import {
  entityTypeRowSchema,
  entityRowSchema,
  attributeDefRowSchema,
  attributeValueRowSchema,
  operationRowSchema,
  auditLogRowSchema,
  chatMessageRowSchema,
  chatReadRowSchema,
  chatRoomRowSchema,
  userPresenceRowSchema,
  noteRowSchema,
  noteShareRowSchema,
  cardDraftRowSchema,
  aiChatRequestRowSchema,
  userRowSchema,
  userSectionAccessRowSchema,
  warehouseLocationRowSchema,
  erpCounterpartyRowSchema,
  erpContractRowSchema,
  erpContractPaymentSlotRowSchema,
  erpContractPaymentRowSchema,
  erpEngineCardRowSchema,
  erpEngineNumberRowSchema,
  erpProductCardRowSchema,
  erpProductCardNumberRowSchema,
  ppeNormSetRowSchema,
  ppeNormLineRowSchema,
  ppeIssueCardRowSchema,
  ppeCardNormRowSchema,
  ppeIssueEntryRowSchema,
  ppeAbsenceRowSchema,
  ppeGroupRowSchema,
  ppeGroupMemberRowSchema,
  ppeGroupNormRowSchema,
  ppeCollectiveRowSchema,
  ppeCollectiveLineRowSchema,
  erpEmployeeCardRowSchema,
  employeeRowSchema,
  ppeOccupationRefRowSchema,
  ppeNormLineSpecRowSchema,
  ppeEmployeeCardRowSchema,
  ppePrintTemplateRowSchema,
  signatureDefaultRowSchema,
  directoryEngineBrandRowSchema,
  directoryServiceRowSchema,
  directoryNomenclatureGroupRowSchema,
  directoryUnitRowSchema,
  directoryStockWriteOffReasonRowSchema,
  directoryCategoryRowSchema,
  directoryPositionRowSchema,
  directoryDepartmentRowSchema,
  uiScreenRowSchema,
  erpToolInstanceRowSchema,
  directoryToolPropertyRowSchema,
  erpProductionProgramRowSchema,
  erpProductionProgramLineRowSchema,
  erpEngineReclamationRowSchema,
  erpEngineVisitRowSchema,
  erpPartInstanceRowSchema,
  erpPartInstanceEventRowSchema,
  erpEmployeeChildRowSchema,
  erpOrgEventRowSchema,
  erpGiftRecordRowSchema,
} from './dto.js';
import {
  erpEngineInstanceRowSchema,
  erpEngineAssemblyBomLineRowSchema,
  erpEngineAssemblyBomRowSchema,
  erpEngineAssemblyBomBrandLinkRowSchema,
  erpNomenclatureRowSchema,
  erpRegisterStockBalanceRowSchema,
  erpRegisterStockMovementRowSchema,
  erpEngineInventoryLineRowSchema,
} from './erpDto.js';

// ────────────────────────────────────────────────────────────
// Types
// ────────────────────────────────────────────────────────────

/** A single field mapping: DB column name (camelCase) <-> DTO field name (snake_case). */
export type FieldMapping = {
  db: string;
  dto: string;
};

/** Full registry entry for one sync table. */
export type SyncTableEntry = {
  /** Canonical sync table name (snake_case string). */
  syncName: SyncTableName;
  /** Matching ledger table name (same string value for sync tables). */
  ledgerName: string;
  /** Zod schema for validation. */
  schema: z.ZodTypeAny;
  /** Ordered list of field mappings. */
  fields: readonly FieldMapping[];
  /** DB column names used for ON CONFLICT (conflict target). */
  conflictTarget: readonly string[];
  /** Tables this table depends on (must be processed first). */
  dependsOn: readonly SyncTableName[];
};

// ────────────────────────────────────────────────────────────
// Field mapping definitions
// ────────────────────────────────────────────────────────────

const BASE_FIELDS: readonly FieldMapping[] = [
  { db: 'id', dto: 'id' },
  { db: 'createdAt', dto: 'created_at' },
  { db: 'updatedAt', dto: 'updated_at' },
  { db: 'lastServerSeq', dto: 'last_server_seq' },
  { db: 'deletedAt', dto: 'deleted_at' },
  { db: 'syncStatus', dto: 'sync_status' },
] as const;

function withBase(...extra: FieldMapping[]): readonly FieldMapping[] {
  return [...BASE_FIELDS, ...extra] as const;
}

const ENTITY_TYPE_FIELDS = withBase(
  { db: 'code', dto: 'code' },
  { db: 'name', dto: 'name' },
);

const ENTITY_FIELDS = withBase(
  { db: 'typeId', dto: 'type_id' },
);

const ATTRIBUTE_DEF_FIELDS = withBase(
  { db: 'entityTypeId', dto: 'entity_type_id' },
  { db: 'code', dto: 'code' },
  { db: 'name', dto: 'name' },
  { db: 'dataType', dto: 'data_type' },
  { db: 'isRequired', dto: 'is_required' },
  { db: 'sortOrder', dto: 'sort_order' },
  { db: 'metaJson', dto: 'meta_json' },
);

const ATTRIBUTE_VALUE_FIELDS = withBase(
  { db: 'entityId', dto: 'entity_id' },
  { db: 'attributeDefId', dto: 'attribute_def_id' },
  { db: 'valueJson', dto: 'value_json' },
);

const OPERATION_FIELDS = withBase(
  { db: 'engineEntityId', dto: 'engine_entity_id' },
  { db: 'operationType', dto: 'operation_type' },
  { db: 'status', dto: 'status' },
  { db: 'note', dto: 'note' },
  { db: 'performedAt', dto: 'performed_at' },
  { db: 'performedBy', dto: 'performed_by' },
  { db: 'metaJson', dto: 'meta_json' },
  { db: 'visitId', dto: 'visit_id' },
);

const AUDIT_LOG_FIELDS = withBase(
  { db: 'actor', dto: 'actor' },
  { db: 'action', dto: 'action' },
  { db: 'entityId', dto: 'entity_id' },
  { db: 'tableName', dto: 'table_name' },
  { db: 'payloadJson', dto: 'payload_json' },
);

const CHAT_MESSAGE_FIELDS = withBase(
  { db: 'senderUserId', dto: 'sender_user_id' },
  { db: 'senderUsername', dto: 'sender_username' },
  { db: 'recipientUserId', dto: 'recipient_user_id' },
  { db: 'roomId', dto: 'room_id' },
  { db: 'messageType', dto: 'message_type' },
  { db: 'bodyText', dto: 'body_text' },
  { db: 'payloadJson', dto: 'payload_json' },
);

const CHAT_READ_FIELDS = withBase(
  { db: 'messageId', dto: 'message_id' },
  { db: 'userId', dto: 'user_id' },
  { db: 'readAt', dto: 'read_at' },
);

const CHAT_ROOM_FIELDS = withBase(
  { db: 'ownerUserId', dto: 'owner_user_id' },
  { db: 'title', dto: 'title' },
  { db: 'membersJson', dto: 'members_json' },
);

const USER_PRESENCE_FIELDS = withBase(
  { db: 'userId', dto: 'user_id' },
  { db: 'lastActivityAt', dto: 'last_activity_at' },
);

const NOTE_FIELDS = withBase(
  { db: 'ownerUserId', dto: 'owner_user_id' },
  { db: 'title', dto: 'title' },
  { db: 'bodyJson', dto: 'body_json' },
  { db: 'importance', dto: 'importance' },
  { db: 'dueAt', dto: 'due_at' },
  { db: 'remindersJson', dto: 'reminders_json' },
  { db: 'sortOrder', dto: 'sort_order' },
);

const NOTE_SHARE_FIELDS = withBase(
  { db: 'noteId', dto: 'note_id' },
  { db: 'recipientUserId', dto: 'recipient_user_id' },
  { db: 'hidden', dto: 'hidden' },
  { db: 'sortOrder', dto: 'sort_order' },
);

const CARD_DRAFT_FIELDS = withBase(
  { db: 'ownerUserId', dto: 'owner_user_id' },
  { db: 'cardType', dto: 'card_type' },
  { db: 'cardId', dto: 'card_id' },
  { db: 'kind', dto: 'kind' },
  { db: 'title', dto: 'title' },
  { db: 'payloadJson', dto: 'payload_json' },
  { db: 'baseUpdatedAt', dto: 'base_updated_at' },
);

const AI_CHAT_REQUEST_FIELDS = withBase(
  { db: 'userId', dto: 'user_id' },
  { db: 'username', dto: 'username' },
  { db: 'questionText', dto: 'question_text' },
  { db: 'questionFileJson', dto: 'question_file_json' },
  { db: 'status', dto: 'status' },
  { db: 'answerText', dto: 'answer_text' },
  { db: 'answerFilesJson', dto: 'answer_files_json' },
  { db: 'answeredAt', dto: 'answered_at' },
  { db: 'escalationNote', dto: 'escalation_note' },
  { db: 'verdictText', dto: 'verdict_text' },
  { db: 'answerSource', dto: 'answer_source' },
);

const ERP_NOMENCLATURE_FIELDS: readonly FieldMapping[] = [
  { db: 'id', dto: 'id' },
  { db: 'code', dto: 'code' },
  { db: 'sku', dto: 'sku' },
  { db: 'name', dto: 'name' },
  { db: 'itemType', dto: 'item_type' },
  { db: 'category', dto: 'category' },
  { db: 'directoryKind', dto: 'directory_kind' },
  { db: 'directoryRefId', dto: 'directory_ref_id' },
  { db: 'groupId', dto: 'group_id' },
  { db: 'unitId', dto: 'unit_id' },
  { db: 'barcode', dto: 'barcode' },
  { db: 'minStock', dto: 'min_stock' },
  { db: 'maxStock', dto: 'max_stock' },
  { db: 'defaultBrandId', dto: 'default_brand_id' },
  { db: 'isSerialTracked', dto: 'is_serial_tracked' },
  { db: 'defaultWarehouseId', dto: 'default_warehouse_id' },
  // Сертификат позиции (миграция 0127): «свой сертификат» — вид СИЗ.
  { db: 'certificate', dto: 'certificate' },
  { db: 'specJson', dto: 'spec_json' },
  { db: 'isActive', dto: 'is_active' },
  { db: 'syncStatus', dto: 'sync_status' },
  { db: 'lastServerSeq', dto: 'last_server_seq' },
  { db: 'createdAt', dto: 'created_at' },
  { db: 'updatedAt', dto: 'updated_at' },
  { db: 'deletedAt', dto: 'deleted_at' },
] as const;

const ERP_ENGINE_INSTANCE_FIELDS: readonly FieldMapping[] = [
  { db: 'id', dto: 'id' },
  { db: 'nomenclatureId', dto: 'nomenclature_id' },
  { db: 'serialNumber', dto: 'serial_number' },
  { db: 'contractId', dto: 'contract_id' },
  { db: 'currentStatus', dto: 'current_status' },
  { db: 'warehouseLocationId', dto: 'warehouse_location_id' },
  { db: 'createdAt', dto: 'created_at' },
  { db: 'updatedAt', dto: 'updated_at' },
  { db: 'deletedAt', dto: 'deleted_at' },
  { db: 'syncStatus', dto: 'sync_status' },
  { db: 'lastServerSeq', dto: 'last_server_seq' },
] as const;

const ERP_ENGINE_ASSEMBLY_BOM_FIELDS: readonly FieldMapping[] = [
  { db: 'id', dto: 'id' },
  { db: 'name', dto: 'name' },
  { db: 'engineNomenclatureId', dto: 'engine_nomenclature_id' },
  { db: 'version', dto: 'version' },
  { db: 'status', dto: 'status' },
  { db: 'isDefault', dto: 'is_default' },
  { db: 'defaultVariantKey', dto: 'default_variant_key' },
  { db: 'executionProfileJson', dto: 'execution_profile_json' },
  { db: 'notes', dto: 'notes' },
  { db: 'createdAt', dto: 'created_at' },
  { db: 'updatedAt', dto: 'updated_at' },
  { db: 'deletedAt', dto: 'deleted_at' },
  { db: 'syncStatus', dto: 'sync_status' },
  { db: 'lastServerSeq', dto: 'last_server_seq' },
] as const;

const ERP_ENGINE_ASSEMBLY_BOM_BRAND_LINK_FIELDS: readonly FieldMapping[] = [
  { db: 'id', dto: 'id' },
  { db: 'bomId', dto: 'bom_id' },
  { db: 'engineBrandId', dto: 'engine_brand_id' },
  { db: 'isPrimary', dto: 'is_primary' },
  { db: 'isDefaultForBrand', dto: 'is_default_for_brand' },
  { db: 'createdAt', dto: 'created_at' },
  { db: 'updatedAt', dto: 'updated_at' },
  { db: 'deletedAt', dto: 'deleted_at' },
  { db: 'syncStatus', dto: 'sync_status' },
  { db: 'lastServerSeq', dto: 'last_server_seq' },
] as const;

const ERP_ENGINE_ASSEMBLY_BOM_LINE_FIELDS: readonly FieldMapping[] = [
  { db: 'id', dto: 'id' },
  { db: 'bomId', dto: 'bom_id' },
  { db: 'componentNomenclatureId', dto: 'component_nomenclature_id' },
  { db: 'componentType', dto: 'component_type' },
  { db: 'qtyPerUnit', dto: 'qty_per_unit' },
  { db: 'variantGroup', dto: 'variant_group' },
  { db: 'isRequired', dto: 'is_required' },
  { db: 'priority', dto: 'priority' },
  { db: 'notes', dto: 'notes' },
  { db: 'positionKey', dto: 'position_key' },
  { db: 'positionLabel', dto: 'position_label' },
  { db: 'isDefaultOption', dto: 'is_default_option' },
  { db: 'createdAt', dto: 'created_at' },
  { db: 'updatedAt', dto: 'updated_at' },
  { db: 'deletedAt', dto: 'deleted_at' },
  { db: 'syncStatus', dto: 'sync_status' },
  { db: 'lastServerSeq', dto: 'last_server_seq' },
] as const;

const ERP_STOCK_BALANCE_FIELDS: readonly FieldMapping[] = [
  { db: 'id', dto: 'id' },
  { db: 'nomenclatureId', dto: 'nomenclature_id' },
  { db: 'partCardId', dto: 'part_card_id' },
  { db: 'warehouseLocationId', dto: 'warehouse_location_id' },
  { db: 'qty', dto: 'qty' },
  { db: 'reservedQty', dto: 'reserved_qty' },
  { db: 'updatedAt', dto: 'updated_at' },
] as const;

const ERP_ENGINE_INVENTORY_LINE_FIELDS: readonly FieldMapping[] = withBase(
  { db: 'operationId', dto: 'operation_id' },
  { db: 'engineEntityId', dto: 'engine_entity_id' },
  { db: 'lineKey', dto: 'line_key' },
  { db: 'sortOrder', dto: 'sort_order' },
  { db: 'partId', dto: 'part_id' },
  { db: 'brandManaged', dto: 'brand_managed' },
  { db: 'partName', dto: 'part_name' },
  { db: 'assemblyUnitNumber', dto: 'assembly_unit_number' },
  { db: 'partNumber', dto: 'part_number' },
  { db: 'stampedNumber', dto: 'stamped_number' },
  { db: 'bomVariantGroup', dto: 'bom_variant_group' },
  { db: 'quantity', dto: 'quantity' },
  { db: 'present', dto: 'present' },
  { db: 'actualQty', dto: 'actual_qty' },
  { db: 'repairableQty', dto: 'repairable_qty' },
  { db: 'scrapQty', dto: 'scrap_qty' },
  { db: 'replaceQty', dto: 'replace_qty' },
  { db: 'replenishmentBranch', dto: 'replenishment_branch' },
  { db: 'scrapReason', dto: 'scrap_reason' },
  { db: 'inCompletenessAct', dto: 'in_completeness_act' },
  { db: 'inDefectAct', dto: 'in_defect_act' },
  { db: 'inCompletenessActOverride', dto: 'in_completeness_act_override' },
  { db: 'inDefectActOverride', dto: 'in_defect_act_override' },
  { db: 'hasOwnNumber', dto: 'has_own_number' },
  { db: 'hasOwnNumberOverride', dto: 'has_own_number_override' },
  { db: 'selected', dto: 'selected' },
  { db: 'photosJson', dto: 'photos_json' },
);

const ERP_STOCK_MOVEMENT_FIELDS: readonly FieldMapping[] = [
  { db: 'id', dto: 'id' },
  { db: 'nomenclatureId', dto: 'nomenclature_id' },
  { db: 'warehouseLocationId', dto: 'warehouse_location_id' },
  { db: 'documentHeaderId', dto: 'document_header_id' },
  { db: 'movementType', dto: 'movement_type' },
  { db: 'qty', dto: 'qty' },
  { db: 'direction', dto: 'direction' },
  { db: 'engineId', dto: 'engine_id' },
  { db: 'counterpartyId', dto: 'counterparty_id' },
  { db: 'reason', dto: 'reason' },
  { db: 'performedAt', dto: 'performed_at' },
  { db: 'performedBy', dto: 'performed_by' },
  { db: 'prevHash', dto: 'prev_hash' },
  { db: 'selfHash', dto: 'self_hash' },
  { db: 'createdAt', dto: 'created_at' },
] as const;

const WAREHOUSE_LOCATION_FIELDS = withBase(
  { db: 'type', dto: 'type' },
  { db: 'code', dto: 'code' },
  { db: 'name', dto: 'name' },
  { db: 'workshopId', dto: 'workshop_id' },
  { db: 'isActive', dto: 'is_active' },
  { db: 'sortOrder', dto: 'sort_order' },
  { db: 'metadataJson', dto: 'metadata_json' },
);

const USER_FIELDS = withBase(
  { db: 'login', dto: 'login' },
  { db: 'systemRole', dto: 'system_role' },
  { db: 'accessEnabled', dto: 'access_enabled' },
  { db: 'deleteRequestedAt', dto: 'delete_requested_at' },
  { db: 'deleteRequestedBy', dto: 'delete_requested_by' },
);

const USER_SECTION_ACCESS_FIELDS = withBase(
  { db: 'userId', dto: 'user_id' },
  { db: 'sectionId', dto: 'section_id' },
  { db: 'level', dto: 'level' },
);

// Словарные зеркала pull-only (план sync-mirror-dictionaries-2026-10).
const ERP_COUNTERPARTY_FIELDS = withBase(
  { db: 'name', dto: 'name' },
  { db: 'shortName', dto: 'short_name' },
  { db: 'inn', dto: 'inn' },
  { db: 'kpp', dto: 'kpp' },
  { db: 'address', dto: 'address' },
  { db: 'email', dto: 'email' },
  { db: 'phone', dto: 'phone' },
  // Ручной вид двигателя по умолчанию для этого заказчика (третий источник приоритета:
  // договор → карточка двигателя → контрагент). Живёт в строгой таблице, а не в EAV:
  // EAV заморожен (AGENTS.md §EAV system), и колонка зеркала переживает пересборку
  // строки из EAV (триггер `rebuild_erp_counterparty` не трогает колонки вне своего списка).
  { db: 'engineKind', dto: 'engine_kind' },
);

const ERP_CONTRACT_FIELDS = withBase(
  { db: 'number', dto: 'number' },
  { db: 'internalNumber', dto: 'internal_number' },
  { db: 'gozName', dto: 'goz_name' },
  { db: 'gozIgk', dto: 'goz_igk' },
  { db: 'gozSeparateAccountNumber', dto: 'goz_separate_account_number' },
  { db: 'gozSeparateAccountBank', dto: 'goz_separate_account_bank' },
  { db: 'gozSeparateAccount', dto: 'goz_separate_account' },
  { db: 'signedAt', dto: 'signed_at' },
  { db: 'dueAt', dto: 'due_at' },
  { db: 'customerId', dto: 'customer_id' },
  { db: 'comment', dto: 'comment' },
  { db: 'sectionsJson', dto: 'sections_json' },
  { db: 'executionPartsJson', dto: 'execution_parts_json' },
  { db: 'paymentsJson', dto: 'payments_json' },
  // B6.2-1b-iii: строгие колонки договора (бэкфилл из EAV — миграция 0180).
  { db: 'status', dto: 'status' },
  { db: 'engineCountTotal', dto: 'engine_count_total' },
  { db: 'contractAmountRub', dto: 'contract_amount_rub' },
);

const DIRECTORY_ENGINE_BRAND_FIELDS = withBase(
  { db: 'name', dto: 'name' },
  { db: 'isActive', dto: 'is_active' },
  { db: 'metadataJson', dto: 'metadata_json' },
  { db: 'deprecatedAt', dto: 'deprecated_at' },
);

const DIRECTORY_SERVICE_FIELDS = withBase(
  { db: 'name', dto: 'name' },
  { db: 'isActive', dto: 'is_active' },
  { db: 'metadataJson', dto: 'metadata_json' },
  { db: 'deprecatedAt', dto: 'deprecated_at' },
  { db: 'description', dto: 'description' },
  { db: 'unit', dto: 'unit' },
  { db: 'price', dto: 'price' },
  { db: 'engineBrandIdsJson', dto: 'engine_brand_ids_json' },
);

const DIRECTORY_NOMENCLATURE_GROUP_FIELDS = withBase(
  { db: 'name', dto: 'name' },
  { db: 'kind', dto: 'kind' },
  { db: 'isActive', dto: 'is_active' },
  { db: 'metadataJson', dto: 'metadata_json' },
  { db: 'deprecatedAt', dto: 'deprecated_at' },
);

const DIRECTORY_UNIT_FIELDS = withBase(
  { db: 'name', dto: 'name' },
  { db: 'shortCode', dto: 'short_code' },
  { db: 'isActive', dto: 'is_active' },
  { db: 'metadataJson', dto: 'metadata_json' },
  { db: 'deprecatedAt', dto: 'deprecated_at' },
);

const DIRECTORY_STOCK_WRITE_OFF_REASON_FIELDS = withBase(
  { db: 'name', dto: 'name' },
  { db: 'code', dto: 'code' },
  { db: 'reasonClass', dto: 'reason_class' },
  { db: 'isActive', dto: 'is_active' },
  { db: 'metadataJson', dto: 'metadata_json' },
  { db: 'deprecatedAt', dto: 'deprecated_at' },
);

const DIRECTORY_CATEGORY_FIELDS = withBase(
  { db: 'name', dto: 'name' },
  { db: 'parentId', dto: 'parent_id' },
);

const DIRECTORY_POSITION_FIELDS = withBase(
  { db: 'name', dto: 'name' },
  { db: 'category', dto: 'category' },
);

const DIRECTORY_DEPARTMENT_FIELDS = withBase(
  { db: 'name', dto: 'name' },
  { db: 'code', dto: 'code' },
);

const UI_SCREEN_FIELDS = withBase(
  { db: 'name', dto: 'name' },
  { db: 'sectionId', dto: 'section_id' },
  { db: 'specJson', dto: 'spec_json' },
  { db: 'createdBy', dto: 'created_by' },
);

const ERP_TOOL_INSTANCE_FIELDS = withBase(
  { db: 'name', dto: 'name' },
  { db: 'toolNumber', dto: 'tool_number' },
  { db: 'serialNumber', dto: 'serial_number' },
  { db: 'description', dto: 'description' },
  { db: 'nomenclatureId', dto: 'nomenclature_id' },
  { db: 'departmentId', dto: 'department_id' },
  { db: 'receivedAt', dto: 'received_at' },
  { db: 'retiredAt', dto: 'retired_at' },
  { db: 'retireReason', dto: 'retire_reason' },
  { db: 'propertiesJson', dto: 'properties_json' },
);

const DIRECTORY_TOOL_PROPERTY_FIELDS = withBase(
  { db: 'name', dto: 'name' },
  { db: 'params', dto: 'params' },
  { db: 'isActive', dto: 'is_active' },
  { db: 'metadataJson', dto: 'metadata_json' },
  { db: 'deprecatedAt', dto: 'deprecated_at' },
);

const ERP_CONTRACT_PAYMENT_SLOT_FIELDS = withBase(
  { db: 'contractId', dto: 'contract_id' },
  { db: 'sectionKey', dto: 'section_key' },
  { db: 'engineBrandId', dto: 'engine_brand_id' },
  { db: 'engineId', dto: 'engine_id' },
  { db: 'contractPriceKop', dto: 'contract_price_kop' },
);

const ERP_CONTRACT_PAYMENT_FIELDS = withBase(
  { db: 'slotId', dto: 'slot_id' },
  { db: 'date', dto: 'date' },
  { db: 'amountKop', dto: 'amount_kop' },
  { db: 'kind', dto: 'kind' },
  { db: 'note', dto: 'note' },
  { db: 'countdownStart', dto: 'countdown_start' },
);

// Карточки двигателей (план engine-cards-strict-2026-10, E3). withBase добавляет
// id/created_at/updated_at/deleted_at/last_server_seq/sync_status сам.
const ERP_ENGINE_CARD_FIELDS = withBase(
  { db: 'engineNumber', dto: 'engine_number' },
  { db: 'engineInternalNumber', dto: 'engine_internal_number' },
  { db: 'engineInternalNumberYear', dto: 'engine_internal_number_year' },
  { db: 'engineBrandId', dto: 'engine_brand_id' },
  { db: 'engineBrand', dto: 'engine_brand' },
  // Карточка продукции (заказ владельца 17.12.2026): позиция номенклатуры
  // экземпляра, вид экземпляра и вид работ. Пусто ⇒ двигатель (старые карточки).
  { db: 'nomenclatureId', dto: 'nomenclature_id' },
  { db: 'productType', dto: 'product_type' },
  { db: 'workKind', dto: 'work_kind' },
  { db: 'productName', dto: 'product_name' },
  { db: 'arrivalDate', dto: 'arrival_date' },
  { db: 'customerId', dto: 'customer_id' },
  { db: 'contractId', dto: 'contract_id' },
  { db: 'contractSectionNumber', dto: 'contract_section_number' },
  { db: 'workshopId', dto: 'workshop_id' },
  { db: 'statusReworkSent', dto: 'status_rework_sent' },
  { db: 'statusReworkSentDate', dto: 'status_rework_sent_date' },
  { db: 'statusScrapConfirmed', dto: 'status_scrap_confirmed' },
  { db: 'statusScrapConfirmedDate', dto: 'status_scrap_confirmed_date' },
  { db: 'statusRepairStarted', dto: 'status_repair_started' },
  { db: 'statusRepairStartedDate', dto: 'status_repair_started_date' },
  { db: 'statusRepaired', dto: 'status_repaired' },
  { db: 'statusRepairedDate', dto: 'status_repaired_date' },
  { db: 'statusCustomerSent', dto: 'status_customer_sent' },
  { db: 'statusCustomerSentDate', dto: 'status_customer_sent_date' },
  { db: 'statusCustomerAccepted', dto: 'status_customer_accepted' },
  { db: 'statusCustomerAcceptedDate', dto: 'status_customer_accepted_date' },
  { db: 'statusStorageReceived', dto: 'status_storage_received' },
  { db: 'statusStorageReceivedDate', dto: 'status_storage_received_date' },
  { db: 'statusRejected', dto: 'status_rejected' },
  { db: 'statusRejectedDate', dto: 'status_rejected_date' },
  { db: 'scrapReason', dto: 'scrap_reason' },
  { db: 'reclamationFlag', dto: 'reclamation_flag' },
  { db: 'reclamationAcceptedDate', dto: 'reclamation_accepted_date' },
  { db: 'reclamationCustomerReason', dto: 'reclamation_customer_reason' },
  { db: 'reclamationActualDefect', dto: 'reclamation_actual_defect' },
  { db: 'reclamationDefectNature', dto: 'reclamation_defect_nature' },
  { db: 'reclamationActNumber', dto: 'reclamation_act_number' },
  { db: 'reclamationVerdictDate', dto: 'reclamation_verdict_date' },
  { db: 'reclamationShippedDate', dto: 'reclamation_shipped_date' },
  { db: 'reclamationComment', dto: 'reclamation_comment' },
  { db: 'reclamationVerdict', dto: 'reclamation_verdict' },
  { db: 'reclamationRepairStatus', dto: 'reclamation_repair_status' },
  { db: 'repeatArrivalFlag', dto: 'repeat_arrival_flag' },
  { db: 'numberCollisionFlag', dto: 'number_collision_flag' },
  { db: 'previousArrivalId', dto: 'previous_arrival_id' },
  { db: 'mergedInto', dto: 'merged_into' },
  { db: 'arrivalInvoice', dto: 'arrival_invoice' },
  { db: 'shipmentInvoice', dto: 'shipment_invoice' },
  { db: 'engineNote', dto: 'engine_note' },
  { db: 'docsState', dto: 'docs_state' },
  { db: 'docsAspvrContractorDate', dto: 'docs_aspvr_contractor_date' },
  { db: 'docsVpSentDate', dto: 'docs_vp_sent_date' },
  { db: 'docsVpReturnedDate', dto: 'docs_vp_returned_date' },
  { db: 'docsAspvrCustomerScanDate', dto: 'docs_aspvr_customer_scan_date' },
  { db: 'docsAspvrCustomerOriginalDate', dto: 'docs_aspvr_customer_original_date' },
  { db: 'docsTrackOrAct', dto: 'docs_track_or_act' },
  { db: 'docsAspvrSignedCustomerDate', dto: 'docs_aspvr_signed_customer_date' },
  { db: 'docsAspvrCustomerReceived', dto: 'docs_aspvr_customer_received' },
  { db: 'docsReturnScanDate', dto: 'docs_return_scan_date' },
  { db: 'docsReturnOriginalDate', dto: 'docs_return_original_date' },
  { db: 'docsNote', dto: 'docs_note' },
  // Ручной вид двигателя (второй источник приоритета: договор → карточка → контрагент).
  // Строгая колонка, а не EAV-атрибут: EAV заморожен (AGENTS.md §EAV system), а
  // пересборка зеркала из EAV (`rebuild_erp_engine_card`) колонки вне своего списка не трогает.
  { db: 'engineKind', dto: 'engine_kind' },
  // B6.2-1b: вложения карточки двигателя (JSON-текст списков FileRef).
  { db: 'attachmentsJson', dto: 'attachments_json' },
  { db: 'passportAttachmentsJson', dto: 'passport_attachments_json' },
  { db: 'reclamationAttachmentsJson', dto: 'reclamation_attachments_json' },
);

// Карточки изделий (заказ владельца 09.12.2026): редукторы, каркасы и прочая
// продукция. Отдельная таблица от `erp_engine_cards` — изделие не двигатель.
// withBase добавляет id/created_at/updated_at/deleted_at/last_server_seq/sync_status сам.
//
// Принадлежность «ремфонд или заказ» полем НЕ везётся: она выводится из
// `contract_id` (null ⇒ на ремфонде). Слово «в ремфонде» приехало бы отдельным
// флагом и разошлось бы с договором при первом же переносе изделия в заказ.
const ERP_PRODUCT_CARD_FIELDS = withBase(
  { db: 'productNumber', dto: 'product_number' },
  { db: 'productName', dto: 'product_name' },
  { db: 'productKind', dto: 'product_kind' },
  { db: 'nomenclatureId', dto: 'nomenclature_id' },
  { db: 'contractId', dto: 'contract_id' },
  { db: 'contractSectionNumber', dto: 'contract_section_number' },
  { db: 'customerId', dto: 'customer_id' },
  { db: 'workshopId', dto: 'workshop_id' },
  { db: 'arrivalDate', dto: 'arrival_date' },
  { db: 'shippingDate', dto: 'shipping_date' },
  { db: 'currentStageCode', dto: 'current_stage_code' },
  { db: 'currentStageAt', dto: 'current_stage_at' },
  { db: 'productNote', dto: 'product_note' },
);

// Реестр выданных номеров изделий — по образцу реестра номеров РМЗ: строка =
// один выданный номер, не удаляется никогда.
const ERP_PRODUCT_CARD_NUMBER_FIELDS = withBase(
  { db: 'productNumber', dto: 'product_number' },
  { db: 'productId', dto: 'product_id' },
  { db: 'issuedYear', dto: 'issued_year' },
  { db: 'issuedBy', dto: 'issued_by' },
  { db: 'issuedAt', dto: 'issued_at' },
);

// Сквозной программный номер карточки двигателя (план engine-rmz-numbers-2026-10).
// withBase добавляет id/created_at/updated_at/deleted_at/last_server_seq/sync_status сам;
// `deleted_at` здесь — штатное поле контракта (строка реестра не удаляется никогда),
// удаление карточки живёт отдельно в card_deleted_at.
const ERP_ENGINE_NUMBER_FIELDS = withBase(
  { db: 'seq', dto: 'seq' },
  { db: 'status', dto: 'status' },
  { db: 'createdBy', dto: 'created_by' },
  { db: 'cardDeletedAt', dto: 'card_deleted_at' },
  { db: 'cardDeletedBy', dto: 'card_deleted_by' },
  { db: 'deleteReason', dto: 'delete_reason' },
  { db: 'snapshotJson', dto: 'snapshot_json' },
);

// Кладовщик (СИЗ), MVP. withBase добавляет
// id/created_at/updated_at/deleted_at/last_server_seq/sync_status сам.
const PPE_NORM_SET_FIELDS = withBase(
  { db: 'name', dto: 'name' },
  { db: 'postTitle', dto: 'post_title' },
  { db: 'departmentId', dto: 'department_id' },
  { db: 'gender', dto: 'gender' },
  { db: 'season', dto: 'season' },
  { db: 'isDuty', dto: 'is_duty' },
  { db: 'occupationId', dto: 'occupation_id' },
  { db: 'sourceKind', dto: 'source_kind' },
  { db: 'sourceLabel', dto: 'source_label' },
  // Вид набора: 'workwear' — спецодежда, 'soap' — мыло (миграция 0131).
  { db: 'kind', dto: 'kind' },
  { db: 'validFrom', dto: 'valid_from' },
  { db: 'validTo', dto: 'valid_to' },
);

const PPE_NORM_LINE_FIELDS = withBase(
  { db: 'normSetId', dto: 'norm_set_id' },
  { db: 'nomenclatureId', dto: 'nomenclature_id' },
  { db: 'qty', dto: 'qty' },
  { db: 'wearMonths', dto: 'wear_months' },
  { db: 'specId', dto: 'spec_id' },
  { db: 'unit', dto: 'unit' },
  { db: 'wearKind', dto: 'wear_kind' },
);

// Приказ о СИЗ: справочник профессий и «приказные» строки норм.
const PPE_OCCUPATION_REF_FIELDS = withBase(
  { db: 'code', dto: 'code' },
  { db: 'postTitle', dto: 'post_title' },
  { db: 'tonKind', dto: 'ton_kind' },
  { db: 'tonLabel', dto: 'ton_label' },
  { db: 'tonYear', dto: 'ton_year' },
  { db: 'departmentId', dto: 'department_id' },
  { db: 'isActive', dto: 'is_active' },
);

const PPE_NORM_LINE_SPEC_FIELDS = withBase(
  { db: 'occupationId', dto: 'occupation_id' },
  { db: 'name', dto: 'name' },
  { db: 'ppeType', dto: 'ppe_type' },
  { db: 'qty', dto: 'qty' },
  { db: 'unit', dto: 'unit' },
  { db: 'wearKind', dto: 'wear_kind' },
  { db: 'wearMonths', dto: 'wear_months' },
  { db: 'sortOrder', dto: 'sort_order' },
  { db: 'sourceRef', dto: 'source_ref' },
  { db: 'sourceKind', dto: 'source_kind' },
  { db: 'sourceLabel', dto: 'source_label' },
  { db: 'nomenclatureId', dto: 'nomenclature_id' },
  // Торговое наименование и сертификат позиции набора (решение владельца 16.11.2026).
  { db: 'tradeName', dto: 'trade_name' },
  { db: 'certificate', dto: 'certificate' },
);

// Личная карточка СИЗ по форме приложения №3. Реквизиты — снимок на момент выдачи.
const PPE_EMPLOYEE_CARD_FIELDS = withBase(
  { db: 'employeeId', dto: 'employee_id' },
  { db: 'fullName', dto: 'full_name' },
  { db: 'lastName', dto: 'last_name' },
  { db: 'firstName', dto: 'first_name' },
  { db: 'middleName', dto: 'middle_name' },
  { db: 'personnelNo', dto: 'personnel_no' },
  { db: 'departmentId', dto: 'department_id' },
  { db: 'departmentName', dto: 'department_name' },
  { db: 'postTitle', dto: 'post_title' },
  { db: 'occupationId', dto: 'occupation_id' },
  { db: 'gender', dto: 'gender' },
  { db: 'height', dto: 'height' },
  { db: 'sizeClothes', dto: 'size_clothes' },
  { db: 'sizeShoes', dto: 'size_shoes' },
  { db: 'sizeGloves', dto: 'size_gloves' },
  { db: 'sizeHeadgear', dto: 'size_headgear' },
  { db: 'sizeRespirator', dto: 'size_respirator' },
  { db: 'sizeOd', dto: 'size_od' },
  { db: 'sizeHands', dto: 'size_hands' },
  { db: 'hireDate', dto: 'hire_date' },
  { db: 'positionChangedDate', dto: 'position_changed_date' },
  { db: 'occupationNotes', dto: 'occupation_notes' },
  { db: 'issuedBy', dto: 'issued_by' },
  { db: 'preparedBy', dto: 'prepared_by' },
  { db: 'preparedAt', dto: 'prepared_at' },
);

// Шаблон печатной формы: включённые/отключённые секции и колонки + подписи.
const PPE_PRINT_TEMPLATE_FIELDS = withBase(
  { db: 'ownerId', dto: 'owner_id' },
  { db: 'formKey', dto: 'form_key' },
  { db: 'name', dto: 'name' },
  { db: 'layoutJson', dto: 'layout_json' },
  { db: 'isDefault', dto: 'is_default' },
  { db: 'updatedAt', dto: 'updated_at' },
  { db: 'updatedBy', dto: 'updated_by' },
);

const PPE_ISSUE_CARD_FIELDS = withBase(
  { db: 'employeeId', dto: 'employee_id' },
  // Вид карточки выдачи: 'workwear' — спецодежда, 'soap' — мыло (миграция 0131).
  { db: 'kind', dto: 'kind' },
  { db: 'openedAt', dto: 'opened_at' },
  { db: 'closedAt', dto: 'closed_at' },
);

const PPE_CARD_NORM_FIELDS = withBase(
  { db: 'cardId', dto: 'card_id' },
  { db: 'normSetId', dto: 'norm_set_id' },
  { db: 'assignedAt', dto: 'assigned_at' },
);

const PPE_ISSUE_ENTRY_FIELDS = withBase(
  { db: 'cardId', dto: 'card_id' },
  { db: 'nomenclatureId', dto: 'nomenclature_id' },
  { db: 'qty', dto: 'qty' },
  { db: 'issuedAt', dto: 'issued_at' },
  { db: 'documentId', dto: 'document_id' },
  // Возврат СИЗ (миграция 0126): «получил обратно» + кто принял + процент износа.
  { db: 'returnedAt', dto: 'returned_at' },
  { db: 'returnedBy', dto: 'returned_by' },
  { db: 'wearPercent', dto: 'wear_percent' },
);

// Кладовщик (СИЗ), фаза 2.
const PPE_ABSENCE_FIELDS = withBase(
  { db: 'employeeId', dto: 'employee_id' },
  { db: 'fromMs', dto: 'from_ms' },
  { db: 'toMs', dto: 'to_ms' },
  { db: 'kind', dto: 'kind' },
);

const PPE_GROUP_FIELDS = withBase({ db: 'name', dto: 'name' });

const PPE_GROUP_MEMBER_FIELDS = withBase(
  { db: 'groupId', dto: 'group_id' },
  { db: 'employeeId', dto: 'employee_id' },
);

const PPE_GROUP_NORM_FIELDS = withBase(
  { db: 'groupId', dto: 'group_id' },
  { db: 'normSetId', dto: 'norm_set_id' },
);

const PPE_COLLECTIVE_FIELDS = withBase(
  { db: 'departmentId', dto: 'department_id' },
  { db: 'warehouseId', dto: 'warehouse_id' },
  { db: 'documentId', dto: 'document_id' },
  { db: 'distributedAt', dto: 'distributed_at' },
);

const PPE_COLLECTIVE_LINE_FIELDS = withBase(
  { db: 'collectiveId', dto: 'collective_id' },
  { db: 'employeeId', dto: 'employee_id' },
  { db: 'nomenclatureId', dto: 'nomenclature_id' },
  { db: 'qty', dto: 'qty' },
);

// Сотрудники СИЗ (PR-6). withBase добавляет
// id/created_at/updated_at/deleted_at/last_server_seq/sync_status сам.
// attrs_json намеренно НЕ мапится: в зеркало едут только поля, которые EAV-политика
// видимости и так держит открытыми (ФИО/должность/табельный).
const ERP_EMPLOYEE_CARD_FIELDS = withBase(
  { db: 'personnelNo', dto: 'personnel_no' },
  { db: 'fullName', dto: 'full_name' },
  { db: 'roleCode', dto: 'role_code' },
  { db: 'isActive', dto: 'is_active' },
);

const EMPLOYEE_FIELDS = withBase(
  { db: 'lastName', dto: 'last_name' },
  { db: 'firstName', dto: 'first_name' },
  { db: 'middleName', dto: 'middle_name' },
  { db: 'fullName', dto: 'full_name' },
  { db: 'role', dto: 'role' },
  { db: 'employmentStatus', dto: 'employment_status' },
  { db: 'birthDate', dto: 'birth_date' },
  { db: 'hireDate', dto: 'hire_date' },
  { db: 'terminationDate', dto: 'termination_date' },
  { db: 'personnelNumber', dto: 'personnel_number' },
  { db: 'workshopId', dto: 'workshop_id' },
  { db: 'departmentId', dto: 'department_id' },
  { db: 'categoryId', dto: 'category_id' },
  { db: 'sectionId', dto: 'section_id' },
  { db: 'ceh', dto: 'ceh' },
  { db: 'attachmentsJson', dto: 'attachments_json' },
  { db: 'transfersJson', dto: 'transfers_json' },
  { db: 'ppeSizeClothes', dto: 'ppe_size_clothes' },
  { db: 'ppeHeight', dto: 'ppe_height' },
  { db: 'ppeSizeShoes', dto: 'ppe_size_shoes' },
  { db: 'telegramLogin', dto: 'telegram_login' },
  { db: 'maxLogin', dto: 'max_login' },
  { db: 'mergedInto', dto: 'merged_into' },
);

// Умолчания подписей (PR-5). withBase добавляет
// id/created_at/updated_at/deleted_at/last_server_seq/sync_status сам.
const SIGNATURE_DEFAULT_FIELDS = withBase(
  { db: 'fieldKey', dto: 'field_key' },
  { db: 'employeeId', dto: 'employee_id' },
);

// Производственная программа (ПП): шапка программы и строки плана.
const ERP_PRODUCTION_PROGRAM_FIELDS = withBase(
  { db: 'periodStart', dto: 'period_start' },
  { db: 'periodEnd', dto: 'period_end' },
  { db: 'shop', dto: 'shop' },
  // Цех из справочника: связь по id (по ней ищут, фильтруют и считают статистику
  // по цехам). `shop` рядом — снимок имени для печати.
  { db: 'workshopId', dto: 'workshop_id' },
  { db: 'title', dto: 'title' },
  { db: 'status', dto: 'status' },
  { db: 'signatureSlots', dto: 'signature_slots' },
  // Ссылка на шаблон подписей ПП (промт КАРМАНА #120): по ней видно, что состав
  // пришёл из шаблона, а не правлен руками.
  { db: 'signatureTemplateId', dto: 'signature_template_id' },
  // Фото и документы программы: перечень файлов (JSON-текст). Без этой строки
  // колонка молча терялась бы по дороге в реплику — сервер её отдаёт, а клиент
  // её не видит, и никакой тест не краснеет.
  { db: 'attachments', dto: 'attachments' },
);

const ERP_PRODUCTION_PROGRAM_ROW_FIELDS = withBase(
  { db: 'programId', dto: 'program_id' },
  { db: 'orderNo', dto: 'order_no' },
  { db: 'contractId', dto: 'contract_id' },
  { db: 'groupLabel', dto: 'group_label' },
  { db: 'contractKind', dto: 'contract_kind' },
  { db: 'engineId', dto: 'engine_id' },
  { db: 'engineMark', dto: 'engine_mark' },
  { db: 'engineNumber', dto: 'engine_number' },
  // Позиция номенклатуры (деталь) в строке плана — промт КАРМАНА #876, п.13.
  // null — строка про двигателя, как у всех строк, заведённых до миграции 0143.
  { db: 'nomenclatureId', dto: 'nomenclature_id' },
  { db: 'nomenclatureName', dto: 'nomenclature_name' },
  // Карточка изделия в строке плана — заказ владельца 09.12.2026: третий вид
  // позиции готовой продукции. null — строка про двигателя или деталь.
  { db: 'productId', dto: 'product_id' },
  { db: 'productName', dto: 'product_name' },
  { db: 'productNumber', dto: 'product_number' },
  { db: 'state', dto: 'state' },
  { db: 'shippingPlanAt', dto: 'shipping_plan_at' },
  { db: 'factors', dto: 'factors' },
  { db: 'note', dto: 'note' },
  // Ручная отметка оператора ('attention') — свой фон строки плана. Строгая
  // колонка, а не EAV-атрибут (EAV заморожен). Значение — ПРИЗНАК, цвет
  // выводится из него в домене.
  { db: 'operatorNote', dto: 'operator_note' },
  // Пометка переноса строки на следующую половину месяца: подпись периода,
  // из которого строку перенесли. Пустая строка — строка не переносилась.
  { db: 'carriedFrom', dto: 'carried_from' },
);

// Рекламации двигателя (очередь заездов). Даты приёма и отправки — nullable:
// рекламация может быть заведена, но ещё не принята или ещё не отправлена.
const ERP_ENGINE_RECLAMATION_FIELDS = withBase(
  { db: 'engineId', dto: 'engine_id' },
  { db: 'queueNo', dto: 'queue_no' },
  { db: 'acceptedAt', dto: 'accepted_at' },
  { db: 'shippedAt', dto: 'shipped_at' },
  // Свой договор и контрагент заезда (владелец 19.11.2026) — у каждого заезда свои.
  { db: 'contractId', dto: 'contract_id' },
  { db: 'customerId', dto: 'customer_id' },
  // Накладные заезда (владелец 20.11.2026).
  { db: 'arrivalInvoice', dto: 'arrival_invoice' },
  { db: 'shipmentInvoice', dto: 'shipment_invoice' },
  { db: 'customerReason', dto: 'customer_reason' },
  { db: 'actualDefect', dto: 'actual_defect' },
  { db: 'defectNature', dto: 'defect_nature' },
  { db: 'actNumber', dto: 'act_number' },
  { db: 'actDate', dto: 'act_date' },
  { db: 'comment', dto: 'comment' },
);

// Реестр заездов двигателя: общий конверт заезда (см. erp_engine_visits).
const ERP_ENGINE_VISIT_FIELDS = withBase(
  { db: 'engineId', dto: 'engine_id' },
  { db: 'kind', dto: 'kind' },
  { db: 'seq', dto: 'seq' },
  { db: 'engineNumber', dto: 'engine_number' },
  { db: 'engineBrand', dto: 'engine_brand' },
  { db: 'arrivalDate', dto: 'arrival_date' },
  { db: 'shippingDate', dto: 'shipping_date' },
  { db: 'contractId', dto: 'contract_id' },
  { db: 'customerId', dto: 'customer_id' },
  { db: 'arrivalInvoice', dto: 'arrival_invoice' },
  { db: 'shipmentInvoice', dto: 'shipment_invoice' },
  { db: 'source', dto: 'source' },
);

// Реестр экземпляров деталей (этап B): экземпляр и журнал его событий.
const ERP_PART_INSTANCE_FIELDS = withBase(
  { db: 'nomenclatureId', dto: 'nomenclature_id' },
  { db: 'serialNumber', dto: 'serial_number' },
  { db: 'partId', dto: 'part_id' },
  { db: 'partLabel', dto: 'part_label' },
  { db: 'sourceVisitId', dto: 'source_visit_id' },
  { db: 'sourceEngineEntityId', dto: 'source_engine_entity_id' },
  { db: 'lotId', dto: 'lot_id' },
  { db: 'classification', dto: 'classification' },
  { db: 'status', dto: 'status' },
  { db: 'location', dto: 'location' },
  { db: 'createdBy', dto: 'created_by' },
);

const ERP_PART_INSTANCE_EVENT_FIELDS = withBase(
  { db: 'instanceId', dto: 'instance_id' },
  { db: 'eventType', dto: 'event_type' },
  { db: 'visitId', dto: 'visit_id' },
  { db: 'engineEntityId', dto: 'engine_entity_id' },
  { db: 'note', dto: 'note' },
  { db: 'payloadJson', dto: 'payload_json' },
  { db: 'createdBy', dto: 'created_by' },
);

// Карточка ребёнка сотрудника. Дата рождения nullable: без неё возраст неизвестен,
// но карточка остаётся (оператор допишет). Признаки отбора — JSON-текстом.
const ERP_EMPLOYEE_CHILD_FIELDS = withBase(
  { db: 'employeeId', dto: 'employee_id' },
  { db: 'fullName', dto: 'full_name' },
  { db: 'birthDate', dto: 'birth_date' },
  { db: 'gender', dto: 'gender' },
  { db: 'tagsJson', dto: 'tags_json' },
  { db: 'note', dto: 'note' },
);

// Мероприятие организационного модуля. Решения по отбору — JSON-текстом.
const ERP_ORG_EVENT_FIELDS = withBase(
  { db: 'title', dto: 'title' },
  { db: 'kind', dto: 'kind' },
  { db: 'eventDate', dto: 'event_date' },
  { db: 'description', dto: 'description' },
  { db: 'selectionsJson', dto: 'selections_json' },
);

// Журнал выдачи подарков, призов и грамот.
const ERP_GIFT_RECORD_FIELDS = withBase(
  { db: 'eventId', dto: 'event_id' },
  { db: 'recipientKind', dto: 'recipient_kind' },
  { db: 'recipientEmployeeId', dto: 'recipient_employee_id' },
  { db: 'recipientChildId', dto: 'recipient_child_id' },
  { db: 'kind', dto: 'kind' },
  { db: 'title', dto: 'title' },
  { db: 'place', dto: 'place' },
  { db: 'givenAt', dto: 'given_at' },
  { db: 'note', dto: 'note' },
);

// ────────────────────────────────────────────────────────────
// Registry entries
// ────────────────────────────────────────────────────────────

const ENTRIES: readonly SyncTableEntry[] = [
  {
    syncName: SyncTableName.EntityTypes,
    ledgerName: SyncTableName.EntityTypes,
    schema: entityTypeRowSchema,
    fields: ENTITY_TYPE_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.Entities,
    ledgerName: SyncTableName.Entities,
    schema: entityRowSchema,
    fields: ENTITY_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.EntityTypes],
  },
  {
    syncName: SyncTableName.AttributeDefs,
    ledgerName: SyncTableName.AttributeDefs,
    schema: attributeDefRowSchema,
    fields: ATTRIBUTE_DEF_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.EntityTypes],
  },
  {
    syncName: SyncTableName.AttributeValues,
    ledgerName: SyncTableName.AttributeValues,
    schema: attributeValueRowSchema,
    fields: ATTRIBUTE_VALUE_FIELDS,
    conflictTarget: ['entityId', 'attributeDefId'],
    dependsOn: [SyncTableName.Entities, SyncTableName.AttributeDefs],
  },
  {
    syncName: SyncTableName.Operations,
    ledgerName: SyncTableName.Operations,
    schema: operationRowSchema,
    fields: OPERATION_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.Entities],
  },
  {
    syncName: SyncTableName.AuditLog,
    ledgerName: SyncTableName.AuditLog,
    schema: auditLogRowSchema,
    fields: AUDIT_LOG_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.ChatMessages,
    ledgerName: SyncTableName.ChatMessages,
    schema: chatMessageRowSchema,
    fields: CHAT_MESSAGE_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.ChatReads,
    ledgerName: SyncTableName.ChatReads,
    schema: chatReadRowSchema,
    fields: CHAT_READ_FIELDS,
    conflictTarget: ['messageId', 'userId'],
    dependsOn: [SyncTableName.ChatMessages],
  },
  {
    syncName: SyncTableName.ChatRooms,
    ledgerName: SyncTableName.ChatRooms,
    schema: chatRoomRowSchema,
    fields: CHAT_ROOM_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.UserPresence,
    ledgerName: SyncTableName.UserPresence,
    schema: userPresenceRowSchema,
    fields: USER_PRESENCE_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.Notes,
    ledgerName: SyncTableName.Notes,
    schema: noteRowSchema,
    fields: NOTE_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.NoteShares,
    ledgerName: SyncTableName.NoteShares,
    schema: noteShareRowSchema,
    fields: NOTE_SHARE_FIELDS,
    conflictTarget: ['noteId', 'recipientUserId'],
    dependsOn: [SyncTableName.Notes],
  },
  {
    syncName: SyncTableName.CardDrafts,
    ledgerName: SyncTableName.CardDrafts,
    schema: cardDraftRowSchema,
    fields: CARD_DRAFT_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.AiChatRequests,
    ledgerName: SyncTableName.AiChatRequests,
    schema: aiChatRequestRowSchema,
    fields: AI_CHAT_REQUEST_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.ErpNomenclature,
    ledgerName: SyncTableName.ErpNomenclature,
    schema: erpNomenclatureRowSchema,
    fields: ERP_NOMENCLATURE_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.Entities],
  },
  {
    syncName: SyncTableName.ErpEngineAssemblyBom,
    ledgerName: SyncTableName.ErpEngineAssemblyBom,
    schema: erpEngineAssemblyBomRowSchema,
    fields: ERP_ENGINE_ASSEMBLY_BOM_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.Entities, SyncTableName.ErpNomenclature],
  },
  {
    syncName: SyncTableName.ErpEngineAssemblyBomLines,
    ledgerName: SyncTableName.ErpEngineAssemblyBomLines,
    schema: erpEngineAssemblyBomLineRowSchema,
    fields: ERP_ENGINE_ASSEMBLY_BOM_LINE_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.ErpEngineAssemblyBom, SyncTableName.ErpNomenclature],
  },
  {
    syncName: SyncTableName.ErpEngineAssemblyBomBrandLinks,
    ledgerName: SyncTableName.ErpEngineAssemblyBomBrandLinks,
    schema: erpEngineAssemblyBomBrandLinkRowSchema,
    fields: ERP_ENGINE_ASSEMBLY_BOM_BRAND_LINK_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.ErpEngineAssemblyBom, SyncTableName.Entities],
  },
  {
    syncName: SyncTableName.ErpEngineInstances,
    ledgerName: SyncTableName.ErpEngineInstances,
    schema: erpEngineInstanceRowSchema,
    fields: ERP_ENGINE_INSTANCE_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.ErpNomenclature],
  },
  {
    syncName: SyncTableName.ErpRegStockBalance,
    ledgerName: SyncTableName.ErpRegStockBalance,
    schema: erpRegisterStockBalanceRowSchema,
    fields: ERP_STOCK_BALANCE_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.ErpNomenclature],
  },
  {
    syncName: SyncTableName.ErpRegStockMovements,
    ledgerName: SyncTableName.ErpRegStockMovements,
    schema: erpRegisterStockMovementRowSchema,
    fields: ERP_STOCK_MOVEMENT_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.ErpNomenclature],
  },
  // Список деталей двигателя построчно. Зависит от листа (operations.id — родитель) и от
  // двигателя; строгой FK на деталь нет сознательно (legacy-строки ссылаются на детали
  // разных эпох справочника), поэтому в dependsOn её и нет.
  {
    syncName: SyncTableName.ErpEngineInventoryLines,
    ledgerName: SyncTableName.ErpEngineInventoryLines,
    schema: erpEngineInventoryLineRowSchema,
    fields: ERP_ENGINE_INVENTORY_LINE_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.Operations, SyncTableName.Entities],
  },
  // B3/R3. conflictTarget у доступов — ['id'], НЕ ['userId','sectionId']: синк
  // ключует строку по row_id (0086 §доступы). dependsOn задаёт и порядок таблиц
  // в холодном full-state: доступы обязаны ехать ПОСЛЕ аккаунтов, иначе
  // клиентская чистка FK-сирот снесёт их как строки без родителя.
  // users НЕ зависит от entities: FK на entities в 0086 сознательно нет.
  {
    syncName: SyncTableName.WarehouseLocations,
    ledgerName: SyncTableName.WarehouseLocations,
    schema: warehouseLocationRowSchema,
    fields: WAREHOUSE_LOCATION_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  // Словарные зеркала pull-only: контракты после контрагентов (FK customer_id) —
  // тот же приём, что доступы после аккаунтов: иначе чистка FK-сирот снесёт строки.
  {
    syncName: SyncTableName.ErpCounterparties,
    ledgerName: SyncTableName.ErpCounterparties,
    schema: erpCounterpartyRowSchema,
    fields: ERP_COUNTERPARTY_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.ErpContracts,
    ledgerName: SyncTableName.ErpContracts,
    schema: erpContractRowSchema,
    fields: ERP_CONTRACT_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.ErpCounterparties],
  },
  {
    syncName: SyncTableName.DirectoryEngineBrands,
    ledgerName: SyncTableName.DirectoryEngineBrands,
    schema: directoryEngineBrandRowSchema,
    fields: DIRECTORY_ENGINE_BRAND_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.DirectoryServices,
    ledgerName: SyncTableName.DirectoryServices,
    schema: directoryServiceRowSchema,
    fields: DIRECTORY_SERVICE_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.DirectoryNomenclatureGroups,
    ledgerName: SyncTableName.DirectoryNomenclatureGroups,
    schema: directoryNomenclatureGroupRowSchema,
    fields: DIRECTORY_NOMENCLATURE_GROUP_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.DirectoryUnits,
    ledgerName: SyncTableName.DirectoryUnits,
    schema: directoryUnitRowSchema,
    fields: DIRECTORY_UNIT_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.DirectoryStockWriteOffReasons,
    ledgerName: SyncTableName.DirectoryStockWriteOffReasons,
    schema: directoryStockWriteOffReasonRowSchema,
    fields: DIRECTORY_STOCK_WRITE_OFF_REASON_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.DirectoryToolProperties,
    ledgerName: SyncTableName.DirectoryToolProperties,
    schema: directoryToolPropertyRowSchema,
    fields: DIRECTORY_TOOL_PROPERTY_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.DirectoryCategories,
    ledgerName: SyncTableName.DirectoryCategories,
    schema: directoryCategoryRowSchema,
    fields: DIRECTORY_CATEGORY_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.DirectoryPositions,
    ledgerName: SyncTableName.DirectoryPositions,
    schema: directoryPositionRowSchema,
    fields: DIRECTORY_POSITION_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.DirectoryDepartments,
    ledgerName: SyncTableName.DirectoryDepartments,
    schema: directoryDepartmentRowSchema,
    fields: DIRECTORY_DEPARTMENT_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.UiScreens,
    ledgerName: SyncTableName.UiScreens,
    schema: uiScreenRowSchema,
    fields: UI_SCREEN_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.Users,
    ledgerName: SyncTableName.Users,
    schema: userRowSchema,
    fields: USER_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.UserSectionAccess,
    ledgerName: SyncTableName.UserSectionAccess,
    schema: userSectionAccessRowSchema,
    fields: USER_SECTION_ACCESS_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.Users],
  },
  // Платежи контрактов (contract-payments-strict-2026-10): слоты после контрактов
  // (FK contract_id), строки платежей после слотов — порядок холодного full-state.
  {
    syncName: SyncTableName.ErpContractPaymentSlots,
    ledgerName: SyncTableName.ErpContractPaymentSlots,
    schema: erpContractPaymentSlotRowSchema,
    fields: ERP_CONTRACT_PAYMENT_SLOT_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.ErpContracts],
  },
  {
    syncName: SyncTableName.ErpContractPaymentPayments,
    ledgerName: SyncTableName.ErpContractPaymentPayments,
    schema: erpContractPaymentRowSchema,
    fields: ERP_CONTRACT_PAYMENT_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.ErpContractPaymentSlots],
  },
  // Карточки двигателей (план engine-cards-strict-2026-10, E3). Ссылки — uuid без
  // жёстких FK (наследие E1): dependsOn пуст, сирот не чистим, отсутствующий
  // справочник — прочерк в UI, а не снос строки.
  {
    syncName: SyncTableName.ErpEngineCards,
    ledgerName: SyncTableName.ErpEngineCards,
    schema: erpEngineCardRowSchema,
    fields: ERP_ENGINE_CARD_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  // B5c: инструмент — строгое зеркало EAV `tool`. Ссылка на номенклатуру: применяем
  // после неё, чтобы строка приезжала уже с именем позиции.
  {
    syncName: SyncTableName.ErpToolInstances,
    ledgerName: SyncTableName.ErpToolInstances,
    schema: erpToolInstanceRowSchema,
    fields: ERP_TOOL_INSTANCE_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.ErpNomenclature],
  },
  // Реестр номеров РМЗ (план engine-rmz-numbers-2026-10). Ссылок нет: id — это id
  // карточки, но жёсткого FK нет (как у карточек выше), и номер приходит первым
  // синком, не дожидаясь строки карточки.
  {
    syncName: SyncTableName.ErpEngineNumbers,
    ledgerName: SyncTableName.ErpEngineNumbers,
    schema: erpEngineNumberRowSchema,
    fields: ERP_ENGINE_NUMBER_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  // Карточки изделий (заказ владельца 09.12.2026). Ссылки — uuid без жёстких FK,
  // как у карточек двигателей: dependsOn пуст, сирот не чистим, отсутствующий
  // справочник — прочерк в UI, а не снос строки.
  {
    syncName: SyncTableName.ErpProductCards,
    ledgerName: SyncTableName.ErpProductCards,
    schema: erpProductCardRowSchema,
    fields: ERP_PRODUCT_CARD_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  // Реестр номеров изделий: номер приходит первым синком, не дожидаясь строки
  // карточки, — поэтому dependsOn пуст.
  {
    syncName: SyncTableName.ErpProductCardNumbers,
    ledgerName: SyncTableName.ErpProductCardNumbers,
    schema: erpProductCardNumberRowSchema,
    fields: ERP_PRODUCT_CARD_NUMBER_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  // Кладовщик (СИЗ), MVP. Порядок холодного full-state: строки после наборов,
  // привязки после карточек и наборов, факты выдачи после карточек.
  {
    syncName: SyncTableName.PpeNormSets,
    ledgerName: SyncTableName.PpeNormSets,
    schema: ppeNormSetRowSchema,
    fields: PPE_NORM_SET_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.PpeOccupationRef],
  },
  {
    syncName: SyncTableName.PpeNormLines,
    ledgerName: SyncTableName.PpeNormLines,
    schema: ppeNormLineRowSchema,
    fields: PPE_NORM_LINE_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.PpeNormSets],
  },
  // Приказ о СИЗ (Минтруд 767н): справочник профессий и «приказные» строки норм.
  // Порядок холодного full-state: профессии → строки приказа → наборы норм.
  {
    syncName: SyncTableName.PpeOccupationRef,
    ledgerName: SyncTableName.PpeOccupationRef,
    schema: ppeOccupationRefRowSchema,
    fields: PPE_OCCUPATION_REF_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.PpeNormLineSpecs,
    ledgerName: SyncTableName.PpeNormLineSpecs,
    schema: ppeNormLineSpecRowSchema,
    fields: PPE_NORM_LINE_SPEC_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.PpeOccupationRef],
  },
  // Личная карточка СИЗ по форме приложения №3.
  {
    syncName: SyncTableName.PpeEmployeeCards,
    ledgerName: SyncTableName.PpeEmployeeCards,
    schema: ppeEmployeeCardRowSchema,
    fields: PPE_EMPLOYEE_CARD_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.PpeOccupationRef],
  },
  // Шаблон печатной формы: секции и колонки, включённые или отключённые.
  {
    syncName: SyncTableName.PpePrintTemplates,
    ledgerName: SyncTableName.PpePrintTemplates,
    schema: ppePrintTemplateRowSchema,
    fields: PPE_PRINT_TEMPLATE_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.PpeIssueCards,
    ledgerName: SyncTableName.PpeIssueCards,
    schema: ppeIssueCardRowSchema,
    fields: PPE_ISSUE_CARD_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.PpeCardNorms,
    ledgerName: SyncTableName.PpeCardNorms,
    schema: ppeCardNormRowSchema,
    fields: PPE_CARD_NORM_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.PpeIssueCards, SyncTableName.PpeNormSets],
  },
  {
    syncName: SyncTableName.PpeIssueEntries,
    ledgerName: SyncTableName.PpeIssueEntries,
    schema: ppeIssueEntryRowSchema,
    fields: PPE_ISSUE_ENTRY_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.PpeIssueCards],
  },
  // Кладовщик (СИЗ), фаза 2. Порядок холодного full-state: члены и привязки
  // после групп, строки распределения после шапок коллективов.
  {
    syncName: SyncTableName.PpeAbsences,
    ledgerName: SyncTableName.PpeAbsences,
    schema: ppeAbsenceRowSchema,
    fields: PPE_ABSENCE_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.PpeGroups,
    ledgerName: SyncTableName.PpeGroups,
    schema: ppeGroupRowSchema,
    fields: PPE_GROUP_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.PpeGroupMembers,
    ledgerName: SyncTableName.PpeGroupMembers,
    schema: ppeGroupMemberRowSchema,
    fields: PPE_GROUP_MEMBER_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.PpeGroups],
  },
  {
    syncName: SyncTableName.PpeGroupNorms,
    ledgerName: SyncTableName.PpeGroupNorms,
    schema: ppeGroupNormRowSchema,
    fields: PPE_GROUP_NORM_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.PpeGroups, SyncTableName.PpeNormSets],
  },
  {
    syncName: SyncTableName.PpeCollectives,
    ledgerName: SyncTableName.PpeCollectives,
    schema: ppeCollectiveRowSchema,
    fields: PPE_COLLECTIVE_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.PpeCollectiveLines,
    ledgerName: SyncTableName.PpeCollectiveLines,
    schema: ppeCollectiveLineRowSchema,
    fields: PPE_COLLECTIVE_LINE_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.PpeCollectives],
  },
  // Сотрудники СИЗ (PR-6): строгие карточки erp_employee_cards. dependsOn пуст —
  // id — собственный uuid-корень таблицы, жёстких FK нет; строки СИЗ ссылаются
  // на сотрудника по uuid без FK (как signature_defaults.employee_id).
  {
    syncName: SyncTableName.ErpEmployeeCards,
    ledgerName: SyncTableName.ErpEmployeeCards,
    schema: erpEmployeeCardRowSchema,
    fields: ERP_EMPLOYEE_CARD_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.Employees,
    ledgerName: SyncTableName.Employees,
    schema: employeeRowSchema,
    fields: EMPLOYEE_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  // Умолчания подписей (план favorites-work-stages-defaults-2026-10, PR-5):
  // ни на что не ссылаются жёстко (сотрудник — uuid без FK), сирот не чистим.
  {
    syncName: SyncTableName.SignatureDefaults,
    ledgerName: SyncTableName.SignatureDefaults,
    schema: signatureDefaultRowSchema,
    fields: SIGNATURE_DEFAULT_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  // Производственная программа (ПП): план производства. Server-write / pull-only:
  // ведёт серверная дверь (productionProgramService), клиент читает реплику.
  // Строка плана ссылается на программу (uuid) — жёсткой FK нет, порядок
  // обработки задан dependsOn.
  {
    syncName: SyncTableName.ErpProductionPrograms,
    ledgerName: SyncTableName.ErpProductionPrograms,
    schema: erpProductionProgramRowSchema,
    fields: ERP_PRODUCTION_PROGRAM_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.ErpProductionProgramRows,
    ledgerName: SyncTableName.ErpProductionProgramRows,
    schema: erpProductionProgramLineRowSchema,
    fields: ERP_PRODUCTION_PROGRAM_ROW_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.ErpProductionPrograms],
  },
  // Рекламации двигателя: очередь заездов по рекламации. Server-write / pull-only:
  // ведёт серверная дверь (engineReclamationService), клиент читает реплику.
  // Строка ссылается на двигателя по uuid без жёсткой FK — как остальные строки
  // контракта; порядок обработки задан dependsOn (карточка двигателя идёт первой).
  {
    syncName: SyncTableName.ErpEngineReclamations,
    ledgerName: SyncTableName.ErpEngineReclamations,
    schema: erpEngineReclamationRowSchema,
    fields: ERP_ENGINE_RECLAMATION_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  // Реестр заездов двигателя: один заезд — одна карточка списка. Server-write /
  // pull-only: строки ведут триггеры (из карточки двигателя и очереди рекламаций),
  // публикатор зеркала доводит их до журнала; клиент читает реплику.
  {
    syncName: SyncTableName.ErpEngineVisits,
    ledgerName: SyncTableName.ErpEngineVisits,
    schema: erpEngineVisitRowSchema,
    fields: ERP_ENGINE_VISIT_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  // Реестр экземпляров деталей (этап B): номерной экземпляр + журнал событий.
  // Server-write / pull-only: пишет серверная дверь (partInstanceService) и миграция
  // 0154, публикатор зеркала доводит строки до журнала, клиент читает реплику.
  {
    syncName: SyncTableName.ErpPartInstances,
    ledgerName: SyncTableName.ErpPartInstances,
    schema: erpPartInstanceRowSchema,
    fields: ERP_PART_INSTANCE_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.ErpPartInstanceEvents,
    ledgerName: SyncTableName.ErpPartInstanceEvents,
    schema: erpPartInstanceEventRowSchema,
    fields: ERP_PART_INSTANCE_EVENT_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.ErpPartInstances],
  },
  // Детский модуль: карточка ребёнка. Server-write / pull-only: ведёт серверная дверь
  // (childrenService), клиент читает реплику. Ребёнок ссылается на сотрудника по uuid
  // без жёсткой FK — как остальные строки контракта.
  {
    syncName: SyncTableName.ErpEmployeeChildren,
    ledgerName: SyncTableName.ErpEmployeeChildren,
    schema: erpEmployeeChildRowSchema,
    fields: ERP_EMPLOYEE_CHILD_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  // Организационный модуль: мероприятие и журнал выдачи. Строка выдачи ссылается на
  // мероприятие — порядок обработки задан dependsOn.
  {
    syncName: SyncTableName.ErpOrgEvents,
    ledgerName: SyncTableName.ErpOrgEvents,
    schema: erpOrgEventRowSchema,
    fields: ERP_ORG_EVENT_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [],
  },
  {
    syncName: SyncTableName.ErpGiftRecords,
    ledgerName: SyncTableName.ErpGiftRecords,
    schema: erpGiftRecordRowSchema,
    fields: ERP_GIFT_RECORD_FIELDS,
    conflictTarget: ['id'],
    dependsOn: [SyncTableName.ErpOrgEvents, SyncTableName.ErpEmployeeChildren],
  },
] as const;

// ────────────────────────────────────────────────────────────
// Lookup maps (built once, cached)
// ────────────────────────────────────────────────────────────

const bySyncName = new Map<SyncTableName, SyncTableEntry>(
  ENTRIES.map((e) => [e.syncName, e]),
);

const byLedgerName = new Map<string, SyncTableEntry>(
  ENTRIES.map((e) => [e.ledgerName, e]),
);

// ────────────────────────────────────────────────────────────
// Row conversion helpers (pure, no DB dependency)
// ────────────────────────────────────────────────────────────

/**
 * Convert a DB row (camelCase keys) to a sync DTO row (snake_case keys).
 * Unknown fields in the source that are not in the mapping are dropped.
 */
export function toSyncRow(tableName: SyncTableName, dbRow: Record<string, unknown>): Record<string, unknown> {
  const entry = bySyncName.get(tableName);
  if (!entry) throw new Error(`Unknown sync table: ${tableName}`);
  const result: Record<string, unknown> = {};
  for (const f of entry.fields) {
    const val = dbRow[f.db];
    if (val !== undefined) {
      result[f.dto] = val;
    }
  }
  return result;
}

/**
 * Convert a sync DTO row (snake_case keys) to a DB row (camelCase keys).
 * Unknown fields in the source that are not in the mapping are dropped.
 */
export function toDbRow(tableName: SyncTableName, dtoRow: Record<string, unknown>): Record<string, unknown> {
  const entry = bySyncName.get(tableName);
  if (!entry) throw new Error(`Unknown sync table: ${tableName}`);
  const result: Record<string, unknown> = {};
  for (const f of entry.fields) {
    const val = dtoRow[f.dto];
    if (val !== undefined) {
      result[f.db] = val;
    }
  }
  return result;
}

// ────────────────────────────────────────────────────────────
// SyncTableRegistry API
// ────────────────────────────────────────────────────────────

export const SyncTableRegistry = {
  /** All entries in topological (dependency-safe) order. */
  entries(): readonly SyncTableEntry[] {
    return ENTRIES;
  },

  /** All SyncTableName values in dependency-safe order. */
  tableNames(): readonly SyncTableName[] {
    return ENTRIES.map((e) => e.syncName);
  },

  /** Lookup by SyncTableName. */
  get(name: SyncTableName): SyncTableEntry | undefined {
    return bySyncName.get(name);
  },

  /** Lookup by ledger table name string. */
  getByLedgerName(name: string): SyncTableEntry | undefined {
    return byLedgerName.get(name);
  },

  /** Check if a table name is a known sync table. */
  isSyncTable(name: string): name is SyncTableName {
    return bySyncName.has(name as SyncTableName);
  },

  /** Map SyncTableName -> LedgerTableName (string). */
  toLedgerName(syncName: SyncTableName): string {
    const entry = bySyncName.get(syncName);
    if (!entry) throw new Error(`Unknown sync table: ${syncName}`);
    return entry.ledgerName;
  },

  /** Validate a DTO row against the table's Zod schema. */
  validate(tableName: SyncTableName, row: unknown): boolean {
    const entry = bySyncName.get(tableName);
    if (!entry) return false;
    return entry.schema.safeParse(row).success;
  },

  /** Convert DB row (camelCase) -> DTO row (snake_case). */
  toSyncRow,

  /** Convert DTO row (snake_case) -> DB row (camelCase). */
  toDbRow,
} as const;
