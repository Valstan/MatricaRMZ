import { sql } from 'drizzle-orm';
import { index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

// Временные поля храним как Unix-time в миллисекундах (int),
// чтобы одинаково жить в SQLite и PostgreSQL.

export const entityTypes = sqliteTable(
  'entity_types',
  {
    id: text('id').primaryKey(), // uuid
    code: text('code').notNull(),
    name: text('name').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    lastServerSeq: integer('last_server_seq'),
    deletedAt: integer('deleted_at'),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    codeIdx: uniqueIndex('entity_types_code_uq').on(t.code),
    syncStatusIdx: index('entity_types_sync_status_idx').on(t.syncStatus),
  }),
);

export const entities = sqliteTable(
  'entities',
  {
    id: text('id').primaryKey(), // uuid
    typeId: text('type_id').notNull(), // uuid
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    lastServerSeq: integer('last_server_seq'),
    deletedAt: integer('deleted_at'),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    syncStatusIdx: index('entities_sync_status_idx').on(t.syncStatus),
  }),
);

export const attributeDefs = sqliteTable(
  'attribute_defs',
  {
    id: text('id').primaryKey(), // uuid
    entityTypeId: text('entity_type_id').notNull(), // uuid
    code: text('code').notNull(),
    name: text('name').notNull(),
    dataType: text('data_type').notNull(),
    isRequired: integer('is_required', { mode: 'boolean' }).notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    metaJson: text('meta_json'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    lastServerSeq: integer('last_server_seq'),
    deletedAt: integer('deleted_at'),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    codePerTypeIdx: uniqueIndex('attribute_defs_type_code_uq').on(t.entityTypeId, t.code),
    syncStatusIdx: index('attribute_defs_sync_status_idx').on(t.syncStatus),
  }),
);

export const attributeValues = sqliteTable(
  'attribute_values',
  {
    id: text('id').primaryKey(), // uuid
    entityId: text('entity_id').notNull(), // uuid
    attributeDefId: text('attribute_def_id').notNull(), // uuid
    valueJson: text('value_json'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    lastServerSeq: integer('last_server_seq'),
    deletedAt: integer('deleted_at'),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    perEntityAttrIdx: uniqueIndex('attribute_values_entity_attr_uq').on(t.entityId, t.attributeDefId),
    syncStatusIdx: index('attribute_values_sync_status_idx').on(t.syncStatus),
  }),
);

export const operations = sqliteTable(
  'operations',
  {
    id: text('id').primaryKey(), // uuid
    engineEntityId: text('engine_entity_id').notNull(), // uuid
    operationType: text('operation_type').notNull(),
    status: text('status').notNull(),
    note: text('note'),
    performedAt: integer('performed_at'),
    performedBy: text('performed_by'),
    metaJson: text('meta_json'),
    /** Заезд операции (этап A): акт/история принадлежат заезду; см. миграцию 0153. */
    visitId: text('visit_id'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    lastServerSeq: integer('last_server_seq'),
    deletedAt: integer('deleted_at'),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    syncStatusIdx: index('operations_sync_status_idx').on(t.syncStatus),
    // Все операции лежат в одной таблице, а тяжесть её — акты дефектовки (на проде 2026-07:
    // 79 МБ из 96 МБ meta_json). Без этих индексов выборка «наряды» или «акты этого двигателя»
    // full-scan'ила таблицу, поднимая чужие блобы.
    typeUpdatedIdx: index('operations_type_deleted_updated_idx').on(t.operationType, t.deletedAt, t.updatedAt),
    engineTypeIdx: index('operations_engine_type_idx').on(t.engineEntityId, t.operationType),
    visitIdx: index('operations_visit_idx').on(t.visitId),
  }),
);

export const auditLog = sqliteTable(
  'audit_log',
  {
    id: text('id').primaryKey(), // uuid
    actor: text('actor').notNull(),
    action: text('action').notNull(),
    entityId: text('entity_id'),
    tableName: text('table_name'),
    payloadJson: text('payload_json'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    lastServerSeq: integer('last_server_seq'),
    deletedAt: integer('deleted_at'),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    syncStatusIdx: index('audit_log_sync_status_idx').on(t.syncStatus),
  }),
);

// -----------------------------
// Chat (sync tables)
// -----------------------------
/**
 * Комната чата: создатель + приглашённые (владелец 08.09.2026). Участники — JSON-массивом
 * в строке комнаты; кто не приглашён, тому сервер строку вовсе не отдаёт.
 */
export const chatRooms = sqliteTable(
  'chat_rooms',
  {
    id: text('id').primaryKey(), // uuid
    ownerUserId: text('owner_user_id').notNull(), // uuid
    title: text('title').notNull(),
    membersJson: text('members_json'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    lastServerSeq: integer('last_server_seq'),
    deletedAt: integer('deleted_at'),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    syncStatusIdx: index('chat_rooms_sync_status_idx').on(t.syncStatus),
  }),
);

export const chatMessages = sqliteTable(
  'chat_messages',
  {
    id: text('id').primaryKey(), // uuid
    senderUserId: text('sender_user_id').notNull(), // uuid
    senderUsername: text('sender_username').notNull(),
    recipientUserId: text('recipient_user_id'), // uuid | null (общий чат или комната)
    roomId: text('room_id'), // uuid | null — адрес комнаты
    messageType: text('message_type').notNull(), // text/file/deep_link/text_notify
    bodyText: text('body_text'),
    payloadJson: text('payload_json'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    lastServerSeq: integer('last_server_seq'),
    deletedAt: integer('deleted_at'),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    syncStatusIdx: index('chat_messages_sync_status_idx').on(t.syncStatus),
  }),
);

export const chatReads = sqliteTable(
  'chat_reads',
  {
    id: text('id').primaryKey(), // uuid
    messageId: text('message_id').notNull(), // uuid
    userId: text('user_id').notNull(), // uuid
    readAt: integer('read_at').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    lastServerSeq: integer('last_server_seq'),
    deletedAt: integer('deleted_at'),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    msgUserUq: uniqueIndex('chat_reads_message_user_uq').on(t.messageId, t.userId),
    syncStatusIdx: index('chat_reads_sync_status_idx').on(t.syncStatus),
  }),
);

// -----------------------------
// Notes (sync tables)
// -----------------------------
export const notes = sqliteTable(
  'notes',
  {
    id: text('id').primaryKey(), // uuid
    ownerUserId: text('owner_user_id').notNull(), // uuid
    title: text('title').notNull(),
    bodyJson: text('body_json'),
    importance: text('importance').notNull().default('normal'),
    dueAt: integer('due_at'),
    // Точки напоминания заметки — JSON-массивом. null = «поле не задано» (строка
    // заведена до множественных точек: действует старый due_at как одна точка),
    // '[]' = напоминаний нет, '[ts,…]' = сами точки.
    remindersJson: text('reminders_json'),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    lastServerSeq: integer('last_server_seq'),
    deletedAt: integer('deleted_at'),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    ownerSortIdx: index('notes_owner_sort_idx').on(t.ownerUserId, t.sortOrder),
    syncStatusIdx: index('notes_sync_status_idx').on(t.syncStatus),
  }),
);

export const noteShares = sqliteTable(
  'note_shares',
  {
    id: text('id').primaryKey(), // uuid
    noteId: text('note_id').notNull(), // uuid
    recipientUserId: text('recipient_user_id').notNull(), // uuid
    hidden: integer('hidden', { mode: 'boolean' }).notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    lastServerSeq: integer('last_server_seq'),
    deletedAt: integer('deleted_at'),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    noteRecipientUq: uniqueIndex('note_shares_note_recipient_uq').on(t.noteId, t.recipientUserId),
    recipientSortIdx: index('note_shares_recipient_sort_idx').on(t.recipientUserId, t.sortOrder),
    syncStatusIdx: index('note_shares_sync_status_idx').on(t.syncStatus),
  }),
);

// Черновики/recovery-снимки карточек в работе (owner-private, sync). card_id — id целевого
// документа (может ещё не существовать: черновик новой, не сохранённой карточки).
export const cardDrafts = sqliteTable(
  'card_drafts',
  {
    id: text('id').primaryKey(), // uuid
    ownerUserId: text('owner_user_id').notNull(), // uuid
    cardType: text('card_type').notNull(),
    cardId: text('card_id').notNull(), // uuid целевого документа
    kind: text('kind').notNull().default('recovery'),
    title: text('title'),
    payloadJson: text('payload_json'),
    baseUpdatedAt: integer('base_updated_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    lastServerSeq: integer('last_server_seq'),
    deletedAt: integer('deleted_at'),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    ownerKindIdx: index('card_drafts_owner_kind_idx').on(t.ownerUserId, t.kind),
    ownerCardIdx: index('card_drafts_owner_card_idx').on(t.ownerUserId, t.cardType, t.cardId),
    syncStatusIdx: index('card_drafts_sync_status_idx').on(t.syncStatus),
  }),
);

// Асинхронный AI-чат (sync): одна строка = пара «вопрос → ответ». Вопрос создаёт
// клиент, ответ приезжает pull'ом от серверной рутины.
export const aiChatRequests = sqliteTable(
  'ai_chat_requests',
  {
    id: text('id').primaryKey(), // uuid
    userId: text('user_id').notNull(), // uuid спросившего
    username: text('username').notNull(),
    questionText: text('question_text').notNull(),
    questionFileJson: text('question_file_json'),
    status: text('status').notNull().default('pending'),
    answerText: text('answer_text'),
    answerFilesJson: text('answer_files_json'),
    answeredAt: integer('answered_at'),
    escalationNote: text('escalation_note'),
    verdictText: text('verdict_text'),
    // Какое звено цепочки посчитало ответ: `engine` | `deepseek` (сервер) либо
    // `local_minimax` | `deepseek_client` (локальное звено машины оператора).
    // Имя поля обязано совпадать с реестром sync (shared/src/sync/registry.ts):
    // push клиента собирается общим toSyncRow, и при другом имени источник
    // ответа молча уезжал бы на сервер пустым (D-243/D-244).
    answerSource: text('answer_source'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    lastServerSeq: integer('last_server_seq'),
    deletedAt: integer('deleted_at'),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    userCreatedIdx: index('ai_chat_requests_user_created_idx').on(t.userId, t.createdAt),
    statusIdx: index('ai_chat_requests_status_idx').on(t.status),
    syncStatusIdx: index('ai_chat_requests_sync_status_idx').on(t.syncStatus),
  }),
);

export const userPresence = sqliteTable(
  'user_presence',
  {
    id: text('id').primaryKey(), // uuid (userId)
    userId: text('user_id').notNull(), // uuid
    lastActivityAt: integer('last_activity_at').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    lastServerSeq: integer('last_server_seq'),
    deletedAt: integer('deleted_at'),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    // Не unique: сервер уникальность user_id не гарантирует (там она держится
    // конвенцией id === userId), клиент не имеет права быть строже источника (#086).
    userIdx: index('user_presence_user_idx').on(t.userId),
    syncStatusIdx: index('user_presence_sync_status_idx').on(t.syncStatus),
  }),
);

// -----------------------------
// ERP strict model (phase-in)
// -----------------------------
// B0 (client migration 0021): dead /erp prototype replicas dropped — erp_part_templates,
// erp_part_cards, erp_tool_templates, erp_tool_cards, erp_reg_part_usage,
// erp_reg_contract_settlement, erp_reg_employee_access (never synced, always empty).
// erp_counterparties / erp_contracts ниже — НЕ прототип, а pull-only реплики словарных
// зеркал (план sync-mirror-dictionaries-2026-10), форма — канон сервера (0084).
// Реплика не строже сервера (0020): повторяем ровно серверную nullability, без добавок.
export const erpCounterparties = sqliteTable('erp_counterparties', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  shortName: text('short_name'),
  inn: text('inn'),
  kpp: text('kpp'),
  address: text('address'),
  email: text('email'),
  phone: text('phone'),
  /** Вид двигателя по умолчанию для заказчика: 'military' | 'civil' | '' (снят оператором) | null (не задан). */
  engineKind: text('engine_kind'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  nameIdx: index('erp_counterparties_name_idx').on(t.name),
}));

export const erpContracts = sqliteTable('erp_contracts', {
  id: text('id').primaryKey(),
  number: text('number'),
  internalNumber: text('internal_number'),
  gozName: text('goz_name'),
  gozIgk: text('goz_igk'),
  gozSeparateAccountNumber: text('goz_separate_account_number'),
  gozSeparateAccountBank: text('goz_separate_account_bank'),
  gozSeparateAccount: text('goz_separate_account'),
  signedAt: integer('signed_at'),
  dueAt: integer('due_at'),
  customerId: text('customer_id'),
  comment: text('comment'),
  sectionsJson: text('sections_json'),
  executionPartsJson: text('execution_parts_json'),
  paymentsJson: text('payments_json'),
  /** B6.2-1b-iii: строгие колонки договора (серверная миграция 0180, бэкфилл из EAV). */
  status: text('status'),
  engineCountTotal: integer('engine_count_total'),
  contractAmountRub: integer('contract_amount_rub'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  numberIdx: index('erp_contracts_number_idx').on(t.number),
  customerIdx: index('erp_contracts_customer_idx').on(t.customerId),
}));

// Слоты и строки платежей договоров (план contract-payments-strict-2026-10).
// В отличие от словарей выше — клиент ПИШЕТ (бухгалтерия и планшет в цеху), push-ом.
// countdownStart — boolean-режим integer, как isActive у соседних таблиц.
export const erpContractPaymentSlots = sqliteTable('erp_contract_payment_slots', {
  id: text('id').primaryKey(),
  contractId: text('contract_id').notNull(),
  sectionKey: text('section_key').notNull(),
  engineBrandId: text('engine_brand_id'),
  engineId: text('engine_id'),
  contractPriceKop: integer('contract_price_kop'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  contractIdx: index('erp_contract_payment_slots_contract_idx').on(t.contractId),
  engineIdx: index('erp_contract_payment_slots_engine_idx').on(t.engineId),
}));

export const erpContractPayments = sqliteTable('erp_contract_payments', {
  id: text('id').primaryKey(),
  slotId: text('slot_id').notNull(),
  date: text('date').notNull(),
  amountKop: integer('amount_kop').notNull(),
  kind: text('kind').notNull(),
  note: text('note'),
  countdownStart: integer('countdown_start', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  slotIdx: index('erp_contract_payments_slot_idx').on(t.slotId),
}));

// Карточки двигателей (план engine-cards-strict-2026-10, E3a): реплика строгой
// таблицы. Nullability — ровно как сервер (миграция 0105), иначе pull уронит
// checkReplicaStrictness. Флаги — boolean-режим integer, как countdownStart выше.
export const erpEngineCards = sqliteTable('erp_engine_cards', {
  id: text('id').primaryKey(),
  engineNumber: text('engine_number'),
  engineInternalNumber: text('engine_internal_number'),
  engineInternalNumberYear: integer('engine_internal_number_year'),
  engineBrandId: text('engine_brand_id'),
  engineBrand: text('engine_brand'),
  arrivalDate: integer('arrival_date'),
  customerId: text('customer_id'),
  contractId: text('contract_id'),
  contractSectionNumber: text('contract_section_number'),
  workshopId: text('workshop_id'),
  statusReworkSent: integer('status_rework_sent', { mode: 'boolean' }).notNull().default(false),
  statusReworkSentDate: integer('status_rework_sent_date'),
  statusScrapConfirmed: integer('status_scrap_confirmed', { mode: 'boolean' }).notNull().default(false),
  statusScrapConfirmedDate: integer('status_scrap_confirmed_date'),
  statusRepairStarted: integer('status_repair_started', { mode: 'boolean' }).notNull().default(false),
  statusRepairStartedDate: integer('status_repair_started_date'),
  statusRepaired: integer('status_repaired', { mode: 'boolean' }).notNull().default(false),
  statusRepairedDate: integer('status_repaired_date'),
  statusCustomerSent: integer('status_customer_sent', { mode: 'boolean' }).notNull().default(false),
  statusCustomerSentDate: integer('status_customer_sent_date'),
  statusCustomerAccepted: integer('status_customer_accepted', { mode: 'boolean' }).notNull().default(false),
  statusCustomerAcceptedDate: integer('status_customer_accepted_date'),
  statusStorageReceived: integer('status_storage_received', { mode: 'boolean' }).notNull().default(false),
  statusStorageReceivedDate: integer('status_storage_received_date'),
  statusRejected: integer('status_rejected', { mode: 'boolean' }).notNull().default(false),
  statusRejectedDate: integer('status_rejected_date'),
  scrapReason: text('scrap_reason'),
  reclamationFlag: integer('reclamation_flag', { mode: 'boolean' }).notNull().default(false),
  reclamationAcceptedDate: integer('reclamation_accepted_date'),
  reclamationCustomerReason: text('reclamation_customer_reason'),
  reclamationActualDefect: text('reclamation_actual_defect'),
  reclamationDefectNature: text('reclamation_defect_nature'),
  reclamationActNumber: text('reclamation_act_number'),
  reclamationVerdictDate: integer('reclamation_verdict_date'),
  reclamationShippedDate: integer('reclamation_shipped_date'),
  reclamationComment: text('reclamation_comment'),
  reclamationVerdict: text('reclamation_verdict'),
  reclamationRepairStatus: text('reclamation_repair_status'),
  repeatArrivalFlag: integer('repeat_arrival_flag', { mode: 'boolean' }).notNull().default(false),
  numberCollisionFlag: integer('number_collision_flag', { mode: 'boolean' }).notNull().default(false),
  previousArrivalId: text('previous_arrival_id'),
  mergedInto: text('merged_into'),
  arrivalInvoice: text('arrival_invoice'),
  shipmentInvoice: text('shipment_invoice'),
  engineNote: text('engine_note'),
  docsState: text('docs_state'),
  docsAspvrContractorDate: integer('docs_aspvr_contractor_date'),
  docsVpSentDate: integer('docs_vp_sent_date'),
  docsVpReturnedDate: integer('docs_vp_returned_date'),
  docsAspvrCustomerScanDate: integer('docs_aspvr_customer_scan_date'),
  docsAspvrCustomerOriginalDate: integer('docs_aspvr_customer_original_date'),
  docsTrackOrAct: text('docs_track_or_act'),
  docsAspvrSignedCustomerDate: integer('docs_aspvr_signed_customer_date'),
  docsAspvrCustomerReceived: integer('docs_aspvr_customer_received', { mode: 'boolean' }).notNull().default(false),
  docsReturnScanDate: integer('docs_return_scan_date'),
  docsReturnOriginalDate: integer('docs_return_original_date'),
  docsNote: text('docs_note'),
  /** Вид двигателя, поставленный руками в карточке: 'military' | 'civil' | '' (снят оператором) | null (не задан). */
  engineKind: text('engine_kind'),
  /**
   * Карточка продукции (заказ владельца 17.12.2026): позиция номенклатуры
   * экземпляра (марка/деталь/изделие), вид экземпляра ('engine'|'product'|'part')
   * и вид работ ('repair'|'manufacturing'). Nullability — ровно как на сервере
   * (миграция 0148), иначе checkReplicaStrictness уронит pull.
   */
  nomenclatureId: text('nomenclature_id'),
  productType: text('product_type'),
  workKind: text('work_kind'),
  /** Наименование изделия (миграция сервера 0149): у двигателя имя — марка. */
  productName: text('product_name'),
  /** B6.2-1b: вложения карточки (JSON-текст списков FileRef; серверная миграция 0179). */
  attachmentsJson: text('attachments_json'),
  passportAttachmentsJson: text('passport_attachments_json'),
  reclamationAttachmentsJson: text('reclamation_attachments_json'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  numberIdx: index('erp_engine_cards_number_idx').on(t.engineNumber),
  contractIdx: index('erp_engine_cards_contract_idx').on(t.contractId),
}));

// Карточки изделий (заказ владельца 09.12.2026): реплика строгой таблицы.
// Nullability — ровно как сервер (миграция 0146), иначе pull уронит
// checkReplicaStrictness.
//
// Принадлежность «ремфонд или заказ» полем НЕ едет: она выводится из
// `contract_id` (null ⇒ на ремфонде) — по домену `shared/src/domain/productItems.ts`.
export const erpProductCards = sqliteTable('erp_product_cards', {
  id: text('id').primaryKey(),
  productNumber: text('product_number'),
  productName: text('product_name'),
  productKind: text('product_kind'),
  nomenclatureId: text('nomenclature_id'),
  contractId: text('contract_id'),
  contractSectionNumber: text('contract_section_number'),
  customerId: text('customer_id'),
  workshopId: text('workshop_id'),
  arrivalDate: integer('arrival_date'),
  shippingDate: integer('shipping_date'),
  currentStageCode: text('current_stage_code'),
  currentStageAt: integer('current_stage_at'),
  productNote: text('product_note'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  numberIdx: index('erp_product_cards_number_idx').on(t.productNumber),
  contractIdx: index('erp_product_cards_contract_idx').on(t.contractId),
}));

// Реестр выданных номеров изделий: server-write / pull-only, как реестр номеров
// РМЗ. Строки не удаляются: локальная реплика — та же история номеров.
export const erpProductCardNumbers = sqliteTable('erp_product_card_numbers', {
  id: text('id').primaryKey(),
  productNumber: text('product_number').notNull(),
  productId: text('product_id'),
  issuedYear: integer('issued_year'),
  issuedBy: text('issued_by'),
  issuedAt: integer('issued_at').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  numberIdx: index('erp_product_card_numbers_number_idx').on(t.productNumber),
}));

// Реестр сквозных номеров РМЗ (план engine-rmz-numbers-2026-10): server-write / pull-only.
// Nullability — ровно как серверная erp_engine_numbers (миграция 0115), иначе pull уронит
// checkReplicaStrictness. Строки не удаляются: локальная реплика — та же история номеров.
export const erpEngineNumbers = sqliteTable('erp_engine_numbers', {
  id: text('id').primaryKey(),
  seq: integer('seq').notNull().unique(),
  status: text('status').notNull().default('active'),
  createdBy: text('created_by'),
  cardDeletedAt: integer('card_deleted_at'),
  cardDeletedBy: text('card_deleted_by'),
  deleteReason: text('delete_reason'),
  snapshotJson: text('snapshot_json'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  statusIdx: index('erp_engine_numbers_status_idx').on(t.status),
}));

// Кладовщик (СИЗ), MVP: реплики строгих таблиц (миграция 0107).
// Фаза 2: условия норм + nullable document_id (миграция 0110).
// Nullability — ровно как сервер, иначе pull уронит checkReplicaStrictness.
export const ppeNormSets = sqliteTable('ppe_norm_sets', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  postTitle: text('post_title'),
  departmentId: text('department_id'),
  gender: text('gender'),
  season: text('season'),
  isDuty: integer('is_duty').notNull().default(0),
  // Приказ о СИЗ: привязка набора к профессии приказа и подпись источника.
  occupationId: text('occupation_id'),
  sourceKind: text('source_kind'),
  sourceLabel: text('source_label'),
  // Вид набора: 'workwear' — спецодежда, 'soap' — мыло (миграция 0131).
  kind: text('kind').notNull().default('workwear'),
  validFrom: integer('valid_from').notNull(),
  validTo: integer('valid_to'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  postGenderSeasonIdx: index('ppe_norm_sets_post_gender_season_idx').on(t.postTitle, t.gender, t.season, t.validFrom),
}));

export const ppeNormLines = sqliteTable('ppe_norm_lines', {
  id: text('id').primaryKey(),
  normSetId: text('norm_set_id').notNull(),
  nomenclatureId: text('nomenclature_id').notNull(),
  qty: integer('qty').notNull(),
  // Приказ о СИЗ: норма без срока («до износа», «срок определяется документами
  // изготовителя») — wear_months пустой. Nullability — ровно как сервер, иначе
  // pull уронит checkReplicaStrictness.
  wearMonths: integer('wear_months'),
  // Приказ о СИЗ: «приказная» строка и форма срока.
  specId: text('spec_id'),
  unit: text('unit'),
  wearKind: text('wear_kind'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  setIdx: index('ppe_norm_lines_set_idx').on(t.normSetId),
  nomenclatureIdx: index('ppe_norm_lines_nomenclature_idx').on(t.nomenclatureId),
}));

// Приказ о СИЗ (Минтруд 767н): справочник профессий с пунктами приложений.
// Путь «должность → норма» строит сервер (ppeOrderNormsService), клиент читает
// реплику и показывает профессии в пикере.
export const ppeOccupationRef = sqliteTable('ppe_occupation_ref', {
  id: text('id').primaryKey(),
  code: text('code').notNull(),
  postTitle: text('post_title').notNull(),
  tonKind: text('ton_kind'),
  tonLabel: text('ton_label'),
  tonYear: integer('ton_year'),
  departmentId: text('department_id'),
  isActive: integer('is_active').notNull().default(1),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  postIdx: index('ppe_occupation_ref_post_idx').on(t.postTitle),
}));

// «Приказная» строка нормы: что написано в приказе (до разбора нормы).
export const ppeNormLineSpecs = sqliteTable('ppe_norm_line_specs', {
  id: text('id').primaryKey(),
  occupationId: text('occupation_id').notNull(),
  name: text('name').notNull(),
  ppeType: text('ppe_type'),
  qty: integer('qty').notNull(),
  unit: text('unit'),
  wearKind: text('wear_kind'),
  wearMonths: integer('wear_months'),
  sortOrder: integer('sort_order').notNull().default(0),
  sourceRef: text('source_ref'),
  sourceKind: text('source_kind'),
  sourceLabel: text('source_label'),
  nomenclatureId: text('nomenclature_id'),
  /** Торговое наименование позиции набора («Костюм МОТОР»). Сервер: миграция 0132. */
  tradeName: text('trade_name'),
  /** Сертификат позиции набора: свой у позиции, внутри набора — разный. Сервер: миграция 0132. */
  certificate: text('certificate'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  occupationIdx: index('ppe_norm_line_specs_occupation_idx').on(t.occupationId),
  nomenclatureIdx: index('ppe_norm_line_specs_nomenclature_idx').on(t.nomenclatureId),
}));

// Личная карточка СИЗ по форме приложения №3. Не путать с ppe_issue_cards —
// карточкой выдачи. Реквизиты — снимок на момент выдачи.
export const ppeEmployeeCards = sqliteTable('ppe_employee_cards', {
  id: text('id').primaryKey(),
  employeeId: text('employee_id').notNull(),
  fullName: text('full_name'),
  lastName: text('last_name'),
  firstName: text('first_name'),
  middleName: text('middle_name'),
  personnelNo: text('personnel_no'),
  departmentId: text('department_id'),
  /** Название подразделения и должность — снимок на момент (в форме приказа №3). */
  departmentName: text('department_name'),
  postTitle: text('post_title'),
  occupationId: text('occupation_id'),
  gender: text('gender'),
  height: text('height'),
  sizeClothes: text('size_clothes'),
  sizeShoes: text('size_shoes'),
  sizeGloves: text('size_gloves'),
  sizeHeadgear: text('size_headgear'),
  sizeRespirator: text('size_respirator'),
  sizeOd: text('size_od'),
  sizeHands: text('size_hands'),
  hireDate: integer('hire_date'),
  positionChangedDate: integer('position_changed_date'),
  occupationNotes: text('occupation_notes'),
  issuedBy: text('issued_by'),
  preparedBy: text('prepared_by'),
  preparedAt: integer('prepared_at'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  occupationIdx: index('ppe_employee_cards_occupation_idx').on(t.occupationId),
}));

// Шаблон печатной формы: включённые/отключённые секции и колонки + подписи.
// Раньше набор колонок жил в localStorage и не переезжал между машинами.
export const ppePrintTemplates = sqliteTable('ppe_print_templates', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull().default('shared'),
  formKey: text('form_key').notNull(),
  name: text('name').notNull(),
  layoutJson: text('layout_json').notNull(),
  isDefault: integer('is_default').notNull().default(0),
  updatedAt: integer('updated_at').notNull(),
  updatedBy: text('updated_by'),
  createdAt: integer('created_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  formIdx: index('ppe_print_templates_form_idx').on(t.formKey),
}));

export const ppeIssueCards = sqliteTable('ppe_issue_cards', {
  id: text('id').primaryKey(),
  employeeId: text('employee_id').notNull(),
  // Вид карточки выдачи: 'workwear' — спецодежда, 'soap' — мыло (миграция 0131).
  kind: text('kind').notNull().default('workwear'),
  openedAt: integer('opened_at').notNull(),
  closedAt: integer('closed_at'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  employeeIdx: index('ppe_issue_cards_employee_idx').on(t.employeeId),
}));

export const ppeCardNorms = sqliteTable('ppe_card_norms', {
  id: text('id').primaryKey(),
  cardId: text('card_id').notNull(),
  normSetId: text('norm_set_id').notNull(),
  assignedAt: integer('assigned_at').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  cardIdx: index('ppe_card_norms_card_idx').on(t.cardId),
}));

export const ppeIssueEntries = sqliteTable('ppe_issue_entries', {
  id: text('id').primaryKey(),
  cardId: text('card_id').notNull(),
  nomenclatureId: text('nomenclature_id').notNull(),
  qty: integer('qty').notNull(),
  issuedAt: integer('issued_at').notNull(),
  documentId: text('document_id'),
  // Возврат СИЗ (миграция 0126): «получил обратно», кто принял, процент износа.
  returnedAt: integer('returned_at'),
  returnedBy: text('returned_by'),
  wearPercent: integer('wear_percent'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  cardIdx: index('ppe_issue_entries_card_idx').on(t.cardId, t.issuedAt),
  nomenclatureIdx: index('ppe_issue_entries_nomenclature_idx').on(t.nomenclatureId, t.issuedAt),
  documentIdx: index('ppe_issue_entries_document_idx').on(t.documentId),
}));

// Кладовщик (СИЗ), фаза 2: отпуска, группы, коллективная выдача (миграция 0110).
// Nullability — ровно как сервер, иначе pull уронит checkReplicaStrictness.
export const ppeAbsences = sqliteTable('ppe_absences', {
  id: text('id').primaryKey(),
  employeeId: text('employee_id').notNull(),
  fromMs: integer('from_ms').notNull(),
  toMs: integer('to_ms').notNull(),
  kind: text('kind').notNull().default('vacation'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  employeeFromIdx: index('ppe_absences_employee_from_idx').on(t.employeeId, t.fromMs),
}));

export const ppeGroups = sqliteTable('ppe_groups', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
});

export const ppeGroupMembers = sqliteTable('ppe_group_members', {
  id: text('id').primaryKey(),
  groupId: text('group_id').notNull(),
  employeeId: text('employee_id').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  groupIdx: index('ppe_group_members_group_idx').on(t.groupId),
}));

export const ppeGroupNorms = sqliteTable('ppe_group_norms', {
  id: text('id').primaryKey(),
  groupId: text('group_id').notNull(),
  normSetId: text('norm_set_id').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  groupIdx: index('ppe_group_norms_group_idx').on(t.groupId),
}));

export const ppeCollectives = sqliteTable('ppe_collectives', {
  id: text('id').primaryKey(),
  departmentId: text('department_id').notNull(),
  warehouseId: text('warehouse_id').notNull(),
  documentId: text('document_id'),
  distributedAt: integer('distributed_at'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  departmentIdx: index('ppe_collectives_department_idx').on(t.departmentId),
}));

export const ppeCollectiveLines = sqliteTable('ppe_collective_lines', {
  id: text('id').primaryKey(),
  collectiveId: text('collective_id').notNull(),
  employeeId: text('employee_id').notNull(),
  nomenclatureId: text('nomenclature_id').notNull(),
  qty: integer('qty').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  collectiveIdx: index('ppe_collective_lines_collective_idx').on(t.collectiveId),
}));

// Умолчания подписей (PR-5): реплика строгой таблицы (миграция 0108).
// Nullability — ровно как сервер, иначе pull уронит checkReplicaStrictness.
export const signatureDefaults = sqliteTable('signature_defaults', {
  id: text('id').primaryKey(),
  fieldKey: text('field_key').notNull(),
  employeeId: text('employee_id'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  fieldKeyUq: index('signature_defaults_field_key_uq').on(t.fieldKey),
  employeeIdx: index('signature_defaults_employee_idx').on(t.employeeId),
}));

// Производственная программа (ПП): реплика шапки плана и его строк. Server-write /
// pull-only: сервер ведёт двери, клиент читает реплику. Nullability — ровно как
// сервер, иначе pull уронит checkReplicaStrictness.
export const erpProductionPrograms = sqliteTable('erp_production_programs', {
  id: text('id').primaryKey(),
  periodStart: integer('period_start').notNull(),
  periodEnd: integer('period_end').notNull(),
  shop: text('shop').notNull(),
  // Цех программы по id справочника `directory_workshops` (связь). Nullable — ровно
  // как на сервере: у программ, заведённых до связи, её нет (миграция сервера 0140).
  workshopId: text('workshop_id'),
  title: text('title').notNull(),
  status: text('status').notNull().default('draft'),
  signatureSlots: text('signature_slots'),
  // Шаблон подписей, из которого взят состав (промт КАРМАНА #120). ССЫЛКА, а не
  // содержимое: `signature_slots` остаётся трёхзначным (null — «оператор не трогал
  // блок», [] — «снял всё»), и по этой ссылке видно, что состав пришёл из шаблона.
  // null — шаблон не применялся.
  signatureTemplateId: text('signature_template_id'),
  // Фото и документы программы: перечень файлов (JSON-текст со ссылками FileRef).
  // Заказ владельца 04.12.2026. Nullable — ровно как на сервере, иначе
  // checkReplicaStrictness уронит pull.
  attachments: text('attachments'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  periodIdx: index('erp_production_programs_period_idx').on(t.periodStart),
  shopIdx: index('erp_production_programs_shop_idx').on(t.shop),
}));

export const erpProductionProgramRows = sqliteTable('erp_production_program_rows', {
  id: text('id').primaryKey(),
  programId: text('program_id').notNull(),
  orderNo: integer('order_no').notNull(),
  contractId: text('contract_id'),
  groupLabel: text('group_label').notNull(),
  contractKind: text('contract_kind'),
  engineId: text('engine_id'),
  engineMark: text('engine_mark').notNull(),
  engineNumber: text('engine_number').notNull(),
  /**
   * Позиция номенклатуры (деталь) — промт КАРМАНА #876, п.13.
   *
   * null — строка про двигателя (как у всех строк, заведённых до миграции).
   * Не null — строка-деталь: `engine_id` у неё пуст, а наименование детали
   * лежит в `nomenclature_name`. Nullability — ровно как на сервере, иначе
   * checkReplicaStrictness уронит pull.
   */
  nomenclatureId: text('nomenclature_id'),
  /** Наименование позиции номенклатуры — снимок на момент добавления в план. */
  nomenclatureName: text('nomenclature_name').notNull().default(''),
  /**
   * Карточка изделия — заказ владельца 09.12.2026 (третий вид позиции
   * готовой продукции). Nullability — ровно как на сервере (миграция 0146),
   * иначе checkReplicaStrictness уронит pull.
   */
  productId: text('product_id'),
  /** Наименование изделия — снимок на момент добавления в план. */
  productName: text('product_name').notNull().default(''),
  /** Номер изделия — снимок на момент добавления в план. */
  productNumber: text('product_number').notNull().default(''),
  state: text('state'),
  shippingPlanAt: integer('shipping_plan_at'),
  factors: text('factors').notNull(),
  note: text('note').notNull(),
  /** Ручная отметка оператора ('attention') — свой фон строки; null — отметки нет. */
  operatorNote: text('operator_note'),
  /** Пометка переноса строки на следующую половину месяца (подпись периода). */
  carriedFrom: text('carried_from').notNull().default(''),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  programIdx: index('erp_production_program_rows_program_idx').on(t.programId),
  orderIdx: index('erp_production_program_rows_order_idx').on(t.programId, t.orderNo),
}));

// Рекламации двигателя: очередь заездов по рекламации (1-я, 2-я, 3-я …).
// Server-write / pull-only: ведёт серверная дверь, клиент читает реплику.
export const erpEngineReclamations = sqliteTable('erp_engine_reclamations', {
  id: text('id').primaryKey(),
  engineId: text('engine_id').notNull(),
  queueNo: integer('queue_no').notNull(),
  acceptedAt: integer('accepted_at'),
  shippedAt: integer('shipped_at'),
  /** Договор заезда — свой у каждого заезда (владелец 19.11.2026). */
  contractId: text('contract_id'),
  /** Контрагент заезда (заказчик/поставщик) — запасной путь, если договора нет. */
  customerId: text('customer_id'),
  /** Накладная прихода по заезду (номер). */
  arrivalInvoice: text('arrival_invoice'),
  /** Накладная отгрузки по заезду (номер). */
  shipmentInvoice: text('shipment_invoice'),
  customerReason: text('customer_reason'),
  actualDefect: text('actual_defect'),
  defectNature: text('defect_nature'),
  actNumber: text('act_number'),
  actDate: integer('act_date'),
  comment: text('comment'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  engineIdx: index('erp_engine_reclamations_engine_idx').on(t.engineId),
}));

// Реестр заездов двигателя (этап A плана engine-visits-and-part-instances-2026-12):
// один заезд — одна карточка списка (обычный / повторный / по рекламации).
// Server-write / pull-only: строки ведут триггеры на сервере и публикатор зеркала,
// клиент читает реплику. Общий конверт заезда; подробности рекламации — в своей
// таблице под тем же id.
export const erpEngineVisits = sqliteTable('erp_engine_visits', {
  id: text('id').primaryKey(),
  engineId: text('engine_id').notNull(),
  kind: text('kind').notNull(),
  seq: integer('seq').notNull().default(1),
  engineNumber: text('engine_number'),
  engineBrand: text('engine_brand'),
  arrivalDate: integer('arrival_date'),
  shippingDate: integer('shipping_date'),
  contractId: text('contract_id'),
  customerId: text('customer_id'),
  arrivalInvoice: text('arrival_invoice'),
  shipmentInvoice: text('shipment_invoice'),
  source: text('source').notNull().default('engine_card'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  engineIdx: index('erp_engine_visits_engine_idx').on(t.engineId),
  engineSeqIdx: index('erp_engine_visits_engine_seq_idx').on(t.engineId, t.seq),
}));

// Реестр экземпляров деталей (этап B): server-write / pull-only реплика.
export const erpPartInstances = sqliteTable('erp_part_instances', {
  id: text('id').primaryKey(),
  nomenclatureId: text('nomenclature_id').notNull(),
  serialNumber: text('serial_number').notNull(),
  partId: text('part_id'),
  partLabel: text('part_label'),
  sourceVisitId: text('source_visit_id'),
  sourceEngineEntityId: text('source_engine_entity_id'),
  lotId: text('lot_id'),
  classification: text('classification'),
  status: text('status').notNull().default('in_fund'),
  location: text('location').notNull().default('repair_fund'),
  createdBy: text('created_by'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  nomenclatureIdx: index('erp_part_instances_nomenclature_idx').on(t.nomenclatureId),
  serialIdx: index('erp_part_instances_serial_idx').on(t.serialNumber),
  statusIdx: index('erp_part_instances_status_idx').on(t.status),
  visitIdx: index('erp_part_instances_visit_idx').on(t.sourceVisitId),
  engineIdx: index('erp_part_instances_engine_idx').on(t.sourceEngineEntityId),
  lotIdx: index('erp_part_instances_lot_idx').on(t.lotId),
}));

export const erpPartInstanceEvents = sqliteTable('erp_part_instance_events', {
  id: text('id').primaryKey(),
  instanceId: text('instance_id').notNull(),
  eventType: text('event_type').notNull(),
  visitId: text('visit_id'),
  engineEntityId: text('engine_entity_id'),
  note: text('note'),
  payloadJson: text('payload_json'),
  createdBy: text('created_by'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  instanceIdx: index('erp_part_instance_events_instance_idx').on(t.instanceId),
  visitIdx: index('erp_part_instance_events_visit_idx').on(t.visitId),
}));


export const erpEmployeeCards = sqliteTable(
  'erp_employee_cards',
  {
    id: text('id').primaryKey(),
    personnelNo: text('personnel_no'),
    fullName: text('full_name').notNull(),
    roleCode: text('role_code'),
    attrsJson: text('attrs_json'),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    lastServerSeq: integer('last_server_seq'),
    deletedAt: integer('deleted_at'),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    // Табельный номер в реплике уникален среди ЖИВЫХ карточек — так же, как на
    // сервере (миграция 0123). Удалённая карточка номер не держит, иначе зеркало
    // привозит две строки с одним табельным, и апсерт падает на уникальном индексе.
    personnelNoUq: uniqueIndex('erp_employee_cards_personnel_no_uq')
      .on(t.personnelNo)
      .where(sql`${t.deletedAt} IS NULL`),
    fullNameIdx: index('erp_employee_cards_full_name_idx').on(t.fullName),
  }),
);

// B6.1a: HR-карточка сотрудника — строгая реплика employees (серверная 0177).
export const employees = sqliteTable(
  'employees',
  {
    id: text('id').primaryKey(),
    lastName: text('last_name'),
    firstName: text('first_name'),
    middleName: text('middle_name'),
    fullName: text('full_name'),
    role: text('role'),
    employmentStatus: text('employment_status'),
    birthDate: integer('birth_date'),
    hireDate: integer('hire_date'),
    terminationDate: integer('termination_date'),
    personnelNumber: text('personnel_number'),
    workshopId: text('workshop_id'),
    departmentId: text('department_id'),
    categoryId: text('category_id'),
    sectionId: text('section_id'),
    ceh: integer('ceh'),
    attachmentsJson: text('attachments_json'),
    transfersJson: text('transfers_json'),
    ppeSizeClothes: text('ppe_size_clothes'),
    ppeHeight: text('ppe_height'),
    ppeSizeShoes: text('ppe_size_shoes'),
    telegramLogin: text('telegram_login'),
    maxLogin: text('max_login'),
    mergedInto: text('merged_into'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    lastServerSeq: integer('last_server_seq'),
    deletedAt: integer('deleted_at'),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    personnelIdx: index('employees_personnel_number_idx').on(t.personnelNumber),
    fullNameIdx: index('employees_full_name_idx').on(t.fullName),
    departmentIdx: index('employees_department_idx').on(t.departmentId),
    workshopIdx: index('employees_workshop_idx').on(t.workshopId),
  }),
);

export const erpDocumentHeaders = sqliteTable(
  'erp_document_headers',
  {
    id: text('id').primaryKey(),
    docType: text('doc_type').notNull(),
    docNo: text('doc_no').notNull(),
    docDate: integer('doc_date').notNull(),
    status: text('status').notNull().default('draft'),
    authorId: text('author_id'),
    departmentId: text('department_id'),
    workshopId: text('workshop_id'),
    payloadJson: text('payload_json'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    postedAt: integer('posted_at'),
    deletedAt: integer('deleted_at'),
  },
  (t) => ({
    docNoUq: uniqueIndex('erp_document_headers_doc_no_uq').on(t.docNo),
    typeDateIdx: index('erp_document_headers_type_date_idx').on(t.docType, t.docDate),
    statusIdx: index('erp_document_headers_status_idx').on(t.status),
  }),
);

export const erpDocumentLines = sqliteTable(
  'erp_document_lines',
  {
    id: text('id').primaryKey(),
    headerId: text('header_id').notNull(),
    lineNo: integer('line_no').notNull(),
    partCardId: text('part_card_id'),
    nomenclatureId: text('nomenclature_id'),
    qty: integer('qty').notNull().default(0),
    price: integer('price'),
    payloadJson: text('payload_json'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    deletedAt: integer('deleted_at'),
  },
  (t) => ({
    headerLineUq: uniqueIndex('erp_document_lines_header_line_uq').on(t.headerId, t.lineNo),
    partIdx: index('erp_document_lines_part_idx').on(t.partCardId),
    nomenclatureIdx: index('erp_document_lines_nomenclature_idx').on(t.nomenclatureId),
  }),
);

export const erpNomenclature = sqliteTable(
  'erp_nomenclature',
  {
    id: text('id').primaryKey(),
    code: text('code').notNull(),
    sku: text('sku'),
    name: text('name').notNull(),
    itemType: text('item_type').notNull().default('material'),
    category: text('category'),
    directoryKind: text('directory_kind'),
    directoryRefId: text('directory_ref_id'),
    groupId: text('group_id'),
    unitId: text('unit_id'),
    barcode: text('barcode'),
    minStock: integer('min_stock'),
    maxStock: integer('max_stock'),
    defaultBrandId: text('default_brand_id'),
    isSerialTracked: integer('is_serial_tracked', { mode: 'boolean' }).notNull().default(false),
    defaultWarehouseId: text('default_warehouse_id'),
    specJson: text('spec_json'),
    /** Обобщённая позиция (сервер: migration 0096; реплика: 0026 / шаг 12→13). Без FK — реплика не строже сервера. */
    parentNomenclatureId: text('parent_nomenclature_id'),
    /** Сертификат позиции (сервер: migration 0127). Вид СИЗ: общий для нескольких позиций, разный внутри набора норм. */
    certificate: text('certificate'),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: integer('last_server_seq'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    deletedAt: integer('deleted_at'),
  },
  (t) => ({
    // Partial (deep-dedup Ф1, client migration 0016 / step 10→11): excludes '' (parts
    // without a real article sync with an empty code) and soft-deleted rows (merge
    // leaves survivor + deleted loser sharing a code — server went partial in 0066).
    codeUq: uniqueIndex('erp_nomenclature_code_uq').on(t.code).where(sql`${t.code} <> '' AND ${t.deletedAt} IS NULL`),
    skuUq: uniqueIndex('erp_nomenclature_sku_uq').on(t.sku),
    itemTypeIdx: index('erp_nomenclature_item_type_idx').on(t.itemType),
    categoryIdx: index('erp_nomenclature_category_idx').on(t.category),
    directoryKindIdx: index('erp_nomenclature_directory_kind_idx').on(t.directoryKind),
    groupIdx: index('erp_nomenclature_group_idx').on(t.groupId),
    defaultBrandIdx: index('erp_nomenclature_default_brand_idx').on(t.defaultBrandId),
    nameIdx: index('erp_nomenclature_name_idx').on(t.name),
  }),
);

export const erpEngineAssemblyBom = sqliteTable(
  'erp_engine_assembly_bom',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    /** Устарело: привязка к номенклатуре «двигатель»; марки BOM теперь в erp_engine_assembly_bom_brand_links. */
    engineNomenclatureId: text('engine_nomenclature_id'),
    version: integer('version').notNull().default(1),
    status: text('status').notNull().default('draft'),
    isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
    defaultVariantKey: text('default_variant_key'),
    executionProfileJson: text('execution_profile_json'),
    notes: text('notes'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    deletedAt: integer('deleted_at'),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: integer('last_server_seq'),
  },
  (t) => ({
    statusIdx: index('erp_engine_assembly_bom_status_idx').on(t.status),
  }),
);

/** Связь BOM ↔ марки двигателей (M:N). */
export const erpEngineAssemblyBomBrandLinks = sqliteTable(
  'erp_engine_assembly_bom_brand_links',
  {
    id: text('id').primaryKey(),
    bomId: text('bom_id').notNull(),
    engineBrandId: text('engine_brand_id').notNull(),
    isPrimary: integer('is_primary', { mode: 'boolean' }).notNull().default(false),
    isDefaultForBrand: integer('is_default_for_brand', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    deletedAt: integer('deleted_at'),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: integer('last_server_seq'),
  },
  (t) => ({
    bomBrandUq: uniqueIndex('erp_eabbl_bom_brand_uq')
      .on(t.bomId, t.engineBrandId)
      .where(sql`${t.deletedAt} is null`),
    defaultBrandUq: uniqueIndex('erp_eabbl_default_brand_uq')
      .on(t.engineBrandId)
      .where(sql`${t.isDefaultForBrand} = 1 AND ${t.deletedAt} IS NULL`),
    bomIdx: index('erp_eabbl_bom_idx').on(t.bomId),
    brandIdx: index('erp_eabbl_brand_idx').on(t.engineBrandId),
  }),
);

export const erpEngineAssemblyBomLines = sqliteTable(
  'erp_engine_assembly_bom_lines',
  {
    id: text('id').primaryKey(),
    bomId: text('bom_id').notNull(),
    componentNomenclatureId: text('component_nomenclature_id').notNull(),
    componentType: text('component_type').notNull().default('other'),
    qtyPerUnit: integer('qty_per_unit').notNull().default(1),
    variantGroup: text('variant_group'),
    isRequired: integer('is_required', { mode: 'boolean' }).notNull().default(true),
    priority: integer('priority').notNull().default(100),
    notes: text('notes'),
    positionKey: text('position_key'),
    positionLabel: text('position_label'),
    isDefaultOption: integer('is_default_option', { mode: 'boolean' }).notNull().default(true),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    deletedAt: integer('deleted_at'),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: integer('last_server_seq'),
  },
  (t) => ({
    bomIdx: index('erp_engine_assembly_bom_lines_bom_idx').on(t.bomId),
    componentIdx: index('erp_engine_assembly_bom_lines_component_idx').on(t.componentNomenclatureId),
    bomVariantComponentUq: uniqueIndex('erp_engine_assembly_bom_lines_variant_component_uq')
      .on(t.bomId, t.variantGroup, t.componentNomenclatureId, t.componentType)
      .where(sql`${t.deletedAt} is null`),
  }),
);

export const erpEngineInstances = sqliteTable(
  'erp_engine_instances',
  {
    id: text('id').primaryKey(),
    nomenclatureId: text('nomenclature_id').notNull(),
    serialNumber: text('serial_number').notNull(),
    contractId: text('contract_id'),
    currentStatus: text('current_status').notNull().default('in_stock'),
    warehouseLocationId: text('warehouse_location_id'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    deletedAt: integer('deleted_at'),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: integer('last_server_seq'),
  },
  (t) => ({
    nomenclatureSerialUq: uniqueIndex('erp_engine_instances_nomenclature_serial_uq')
      .on(t.nomenclatureId, t.serialNumber)
      .where(sql`${t.deletedAt} is null`),
    serialIdx: index('erp_engine_instances_serial_idx').on(t.serialNumber),
    contractIdx: index('erp_engine_instances_contract_idx').on(t.contractId),
    warehouseLocationIdx: index('erp_engine_instances_warehouse_location_idx').on(t.warehouseLocationId),
    statusIdx: index('erp_engine_instances_status_idx').on(t.currentStatus),
  }),
);

export const erpRegStockBalance = sqliteTable(
  'erp_reg_stock_balance',
  {
    id: text('id').primaryKey(),
    nomenclatureId: text('nomenclature_id'),
    partCardId: text('part_card_id'),
    warehouseLocationId: text('warehouse_location_id'),
    qty: integer('qty').notNull().default(0),
    reservedQty: integer('reserved_qty').notNull().default(0),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    partLocationUq: uniqueIndex('erp_reg_stock_balance_part_location_uq').on(t.partCardId, t.warehouseLocationId),
    nomenclatureLocationUq: uniqueIndex('erp_reg_stock_balance_nomenclature_location_uq').on(t.nomenclatureId, t.warehouseLocationId),
    warehouseLocationIdx: index('erp_reg_stock_balance_warehouse_location_idx').on(t.warehouseLocationId),
  }),
);

export const erpRegStockMovements = sqliteTable(
  'erp_reg_stock_movements',
  {
    id: text('id').primaryKey(),
    nomenclatureId: text('nomenclature_id').notNull(),
    warehouseLocationId: text('warehouse_location_id'),
    documentHeaderId: text('document_header_id'),
    movementType: text('movement_type').notNull(),
    qty: integer('qty').notNull().default(0),
    direction: text('direction').notNull(),
    engineId: text('engine_id'),
    counterpartyId: text('counterparty_id'),
    reason: text('reason'),
    performedAt: integer('performed_at').notNull(),
    performedBy: text('performed_by'),
    prevHash: text('prev_hash'),
    selfHash: text('self_hash'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => ({
    nomenclatureLocationIdx: index('erp_reg_stock_movements_nomenclature_warehouse_location_idx').on(t.nomenclatureId, t.warehouseLocationId),
    warehouseLocationIdx: index('erp_reg_stock_movements_warehouse_location_idx').on(t.warehouseLocationId),
    headerIdx: index('erp_reg_stock_movements_header_idx').on(t.documentHeaderId),
    performedAtIdx: index('erp_reg_stock_movements_performed_at_idx').on(t.performedAt),
    engineIdx: index('erp_reg_stock_movements_engine_idx').on(t.engineId),
  }),
);

export const erpJournalDocuments = sqliteTable(
  'erp_journal_documents',
  {
    id: text('id').primaryKey(),
    documentHeaderId: text('document_header_id').notNull(),
    eventType: text('event_type').notNull(),
    eventPayloadJson: text('event_payload_json'),
    eventAt: integer('event_at').notNull(),
  },
  (t) => ({
    headerEventAtIdx: index('erp_journal_documents_header_event_at_idx').on(t.documentHeaderId, t.eventAt),
    eventAtIdx: index('erp_journal_documents_event_at_idx').on(t.eventAt),
  }),
);

export const warehouseCommandOutbox = sqliteTable(
  'warehouse_command_outbox',
  {
    id: text('id').primaryKey(),
    clientOperationId: text('client_operation_id').notNull(),
    commandType: text('command_type').notNull(),
    aggregateType: text('aggregate_type').notNull().default('warehouse_document'),
    aggregateId: text('aggregate_id'),
    payloadJson: text('payload_json').notNull(),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextRetryAt: integer('next_retry_at').notNull().default(0),
    lastError: text('last_error'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    clientOperationIdUq: uniqueIndex('warehouse_command_outbox_client_operation_id_uq').on(t.clientOperationId),
    statusNextRetryIdx: index('warehouse_command_outbox_status_next_retry_idx').on(t.status, t.nextRetryAt),
    aggregateIdx: index('warehouse_command_outbox_aggregate_idx').on(t.aggregateType, t.aggregateId),
  }),
);

// Реплика справочника складов и цехов (pull-only, 07.09.2026): тип локации решает, цех это или
// склад, а отчёты обязаны отвечать на это и без связи с сервером (M112).
export const warehouseLocations = sqliteTable('warehouse_locations', {
  id: text('id').primaryKey(),
  type: text('type').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  workshopId: text('workshop_id'),
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  metadataJson: text('metadata_json'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
});

// Реплика словаря марок двигателей (pull-only, план sync-mirror-dictionaries-2026-10).
// Реплика не строже сервера (0020): повторяем ровно серверную nullability, без добавок.
export const directoryEngineBrands = sqliteTable('directory_engine_brands', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
  metadataJson: text('metadata_json'),
  deprecatedAt: integer('deprecated_at'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
});

// Реплика справочника услуг (B5a, план track-b-b5-b6-design-2026-12): pull-only,
// зеркало EAV service → directory_services. Не строже сервера (0020).
export const directoryServices = sqliteTable('directory_services', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
  metadataJson: text('metadata_json'),
  deprecatedAt: integer('deprecated_at'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
  // B5a-2 часть 1: поля карточки услуги (зеркало EAV, 0166 на сервере).
  description: text('description'),
  unit: text('unit'),
  price: real('price'),
  engineBrandIdsJson: text('engine_brand_ids_json'),
});

// B5c: строгие реплики инструмента и справочника свойств (зеркало EAV, серверная 0171).
export const erpToolInstances = sqliteTable('erp_tool_instances', {
  id: text('id').primaryKey(),
  name: text('name'),
  toolNumber: text('tool_number'),
  serialNumber: text('serial_number'),
  description: text('description'),
  nomenclatureId: text('nomenclature_id'),
  departmentId: text('department_id'),
  receivedAt: integer('received_at'),
  retiredAt: integer('retired_at'),
  retireReason: text('retire_reason'),
  propertiesJson: text('properties_json'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
});

export const directoryToolProperties = sqliteTable('directory_tool_properties', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  params: text('params'),
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
  metadataJson: text('metadata_json'),
  deprecatedAt: integer('deprecated_at'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
});

// B5d: строгая реплика категорий (серверная 0173; EAV category остаётся архивом).
export const directoryCategories = sqliteTable('directory_categories', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  parentId: text('parent_id'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
});

// B5d: строгая реплика должностей (серверная 0174; EAV position_ref остаётся архивом).
export const directoryPositions = sqliteTable('directory_positions', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  category: text('category'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
});

// B5d: строгая реплика подразделений (серверная 0176; EAV department остаётся архивом).
export const directoryDepartments = sqliteTable('directory_departments', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  code: text('code'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
});

// B5d: строгая реплика экранов конструктора (серверная 0175; EAV ui_screen — архив).
export const uiScreens = sqliteTable('ui_screens', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  sectionId: text('section_id').notNull(),
  specJson: text('spec_json').notNull().default('{}'),
  createdBy: text('created_by').notNull().default(''),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
});

// B5b: строгие реплики складских справочников (зеркало EAV, серверные миграции 0169+).
export const directoryNomenclatureGroups = sqliteTable('directory_nomenclature_groups', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  kind: text('kind'),
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
  metadataJson: text('metadata_json'),
  deprecatedAt: integer('deprecated_at'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
});

export const directoryUnits = sqliteTable('directory_units', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  shortCode: text('short_code'),
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
  metadataJson: text('metadata_json'),
  deprecatedAt: integer('deprecated_at'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
});

export const directoryStockWriteOffReasons = sqliteTable('directory_stock_write_off_reasons', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  code: text('code'),
  reasonClass: text('reason_class'),
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
  metadataJson: text('metadata_json'),
  deprecatedAt: integer('deprecated_at'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
});

export const syncState = sqliteTable('sync_state', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: integer('updated_at').notNull(),
});



// ============================================================================
// B3/R3 — реплика аккаунтов и доступов по разделам (pull-only).
//
// Реплика НЕ строже сервера. Это правило, а не вкус: клиентская миграция 0020
// так и называется — `0020_replica_not_stricter`, а прецедент `NOT NULL` на
// erp_engine_assembly_bom.engine_nomenclature_id валил pull у ВСЕГО парка.
// Поэтому здесь нет ни NOT NULL сверх серверного набора, ни FK на
// access_sections (её в контракте нет и не будет — это серверный каталог-якорь).
//
// Уникальность логина — ЧАСТИЧНАЯ, только среди живых: на сервере логин
// освобождается при отзыве аккаунта, и глобальный unique на клиенте заставил бы
// ремонт реплики снести отозванного, делящего логин с живым. Полный/частичный
// перекос между сторонами валит гейт #086 (checkReplicaStrictness).
// ============================================================================

// Реплика списка деталей двигателя построчно (план engine-inventory-lines-2026-09).
// E1/E2.1: pull-only, читатели пока на meta_json; запись с клиента — E2.3.
// Реплика не строже сервера (0020): CHECK'и сервера здесь не повторяем.
export const erpEngineInventoryLines = sqliteTable(
  'erp_engine_inventory_lines',
  {
    id: text('id').primaryKey(),
    operationId: text('operation_id').notNull(),
    engineEntityId: text('engine_entity_id').notNull(),
    lineKey: text('line_key').notNull(),
    sortOrder: integer('sort_order').notNull(),
    partId: text('part_id'),
    brandManaged: integer('brand_managed', { mode: 'boolean' }).notNull().default(false),
    partName: text('part_name').notNull().default(''),
    assemblyUnitNumber: text('assembly_unit_number').notNull().default(''),
    partNumber: text('part_number').notNull().default(''),
    stampedNumber: text('stamped_number').notNull().default(''),
    bomVariantGroup: text('bom_variant_group'),
    quantity: integer('quantity').notNull().default(0),
    present: integer('present', { mode: 'boolean' }).notNull().default(false),
    actualQty: integer('actual_qty').notNull().default(0),
    repairableQty: integer('repairable_qty').notNull().default(0),
    scrapQty: integer('scrap_qty').notNull().default(0),
    replaceQty: integer('replace_qty').notNull().default(0),
    replenishmentBranch: text('replenishment_branch'),
    scrapReason: text('scrap_reason').notNull().default(''),
    inCompletenessAct: integer('in_completeness_act', { mode: 'boolean' }),
    inDefectAct: integer('in_defect_act', { mode: 'boolean' }),
    inCompletenessActOverride: integer('in_completeness_act_override', { mode: 'boolean' }),
    inDefectActOverride: integer('in_defect_act_override', { mode: 'boolean' }),
    // «Свой номер» (22.09.2026): пара «эффективное значение + override», как у флагов актов.
    hasOwnNumber: integer('has_own_number', { mode: 'boolean' }),
    hasOwnNumberOverride: integer('has_own_number_override', { mode: 'boolean' }),
    selected: integer('selected', { mode: 'boolean' }).notNull().default(false),
    photosJson: text('photos_json'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    lastServerSeq: integer('last_server_seq'),
    deletedAt: integer('deleted_at'),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    operationOrderIdx: index('erp_engine_inventory_lines_operation_order_idx').on(t.operationId, t.sortOrder),
    engineIdx: index('erp_engine_inventory_lines_engine_idx').on(t.engineEntityId),
    partIdx: index('erp_engine_inventory_lines_part_idx').on(t.partId),
    operationVersionIdx: index('erp_engine_inventory_lines_operation_version_idx').on(t.operationId, t.deletedAt, t.updatedAt),
    flagCoverIdx: index('erp_engine_inventory_lines_flag_cover_idx').on(t.operationId, t.deletedAt, t.present, t.scrapQty, t.replaceQty),
  }),
);

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(), // uuid, совпадает с entities.id карточки сотрудника
    login: text('login').notNull(),
    systemRole: text('system_role').notNull(),
    accessEnabled: integer('access_enabled', { mode: 'boolean' }).notNull().default(false),
    deleteRequestedAt: integer('delete_requested_at'),
    deleteRequestedBy: text('delete_requested_by'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    lastServerSeq: integer('last_server_seq'),
    deletedAt: integer('deleted_at'),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    loginLiveUq: uniqueIndex('users_login_live_uq')
      .on(t.login)
      .where(sql`deleted_at is null`),
    roleIdx: index('users_role_idx').on(t.systemRole),
  }),
);

export const userSectionAccess = sqliteTable(
  'user_section_access',
  {
    id: text('id').primaryKey(), // uuid; синк ключует строку по нему, а не по паре
    userId: text('user_id').notNull(),
    sectionId: text('section_id').notNull(),
    level: text('level').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    lastServerSeq: integer('last_server_seq'),
    deletedAt: integer('deleted_at'),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    // Полный unique — как на сервере: снятый раздел оживает той же строкой.
    pairUq: uniqueIndex('user_section_access_pair_uq').on(t.userId, t.sectionId),
    userIdx: index('user_section_access_user_idx').on(t.userId),
  }),
);

// Детский модуль: реплика карточки ребёнка (миграция сервера 0130). Server-write /
// pull-only: сервер ведёт двери, клиент читает реплику. Nullability — ровно как
// сервер, иначе pull уронит checkReplicaStrictness.
export const erpEmployeeChildren = sqliteTable('erp_employee_children', {
  id: text('id').primaryKey(),
  employeeId: text('employee_id'),
  fullName: text('full_name').notNull(),
  birthDate: integer('birth_date'),
  gender: text('gender').notNull().default(''),
  tagsJson: text('tags_json'),
  note: text('note').notNull().default(''),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  employeeIdx: index('erp_employee_children_employee_idx').on(t.employeeId),
  birthIdx: index('erp_employee_children_birth_idx').on(t.birthDate),
}));

// Организационный модуль: реплика мероприятия (решения по отбору — JSON-текстом)
// и реплика журнала выдачи подарков, призов и грамот.
export const erpOrgEvents = sqliteTable('erp_org_events', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  kind: text('kind').notNull().default('other'),
  eventDate: integer('event_date'),
  description: text('description').notNull().default(''),
  selectionsJson: text('selections_json'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  dateIdx: index('erp_org_events_date_idx').on(t.eventDate),
}));

export const erpGiftRecords = sqliteTable('erp_gift_records', {
  id: text('id').primaryKey(),
  eventId: text('event_id'),
  recipientKind: text('recipient_kind').notNull().default('child'),
  recipientEmployeeId: text('recipient_employee_id'),
  recipientChildId: text('recipient_child_id'),
  kind: text('kind').notNull().default('gift'),
  title: text('title').notNull().default(''),
  place: text('place').notNull().default(''),
  givenAt: integer('given_at'),
  note: text('note').notNull().default(''),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastServerSeq: integer('last_server_seq'),
  deletedAt: integer('deleted_at'),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  eventIdx: index('erp_gift_records_event_idx').on(t.eventId),
  childIdx: index('erp_gift_records_child_idx').on(t.recipientChildId),
  employeeIdx: index('erp_gift_records_employee_idx').on(t.recipientEmployeeId),
}));
