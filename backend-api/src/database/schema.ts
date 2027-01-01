import {
  boolean,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
  bigint,
  doublePrecision,
  index,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

// Временные поля храним как Unix-time в миллисекундах (bigint),
// чтобы одинаково жить в SQLite и PostgreSQL и проще сравниваться при синхронизации.

export const entityTypes = pgTable(
  'entity_types',
  {
    id: uuid('id').primaryKey(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    seqIdx: index('entity_types_seq_idx').on(t.lastServerSeq),
    codeIdx: uniqueIndex('entity_types_code_uq').on(t.code),
  }),
);

export const entities = pgTable('entities', {
  id: uuid('id').primaryKey(),
  typeId: uuid('type_id')
    .notNull()
    .references(() => entityTypes.id),
  createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  deletedAt: bigint('deleted_at', { mode: 'number' }),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  seqIdx: index('entities_seq_idx').on(t.lastServerSeq),
}));

export const attributeDefs = pgTable(
  'attribute_defs',
  {
    id: uuid('id').primaryKey(),
    entityTypeId: uuid('entity_type_id')
      .notNull()
      .references(() => entityTypes.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    dataType: text('data_type').notNull(), // text/number/boolean/date/json/link
    isRequired: boolean('is_required').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    metaJson: text('meta_json'), // JSON-строка (параметры поля, единицы, подсказки)
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    seqIdx: index('attribute_defs_seq_idx').on(t.lastServerSeq),
    codePerTypeIdx: uniqueIndex('attribute_defs_type_code_uq').on(t.entityTypeId, t.code),
  }),
);

export const attributeValues = pgTable(
  'attribute_values',
  {
    id: uuid('id').primaryKey(),
    entityId: uuid('entity_id')
      .notNull()
      .references(() => entities.id),
    attributeDefId: uuid('attribute_def_id')
      .notNull()
      .references(() => attributeDefs.id),
    valueJson: text('value_json'), // JSON-строка значения
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    seqIdx: index('attribute_values_seq_idx').on(t.lastServerSeq),
    perEntityAttrIdx: uniqueIndex('attribute_values_entity_attr_uq').on(t.entityId, t.attributeDefId),
  }),
);

export const operations = pgTable('operations', {
  id: uuid('id').primaryKey(),
  engineEntityId: uuid('engine_entity_id')
    .notNull()
    .references(() => entities.id),
  operationType: text('operation_type').notNull(), // acceptance/kitting/defect/repair/test
  status: text('status').notNull(),
  note: text('note'),
  performedAt: bigint('performed_at', { mode: 'number' }), // когда событие реально произошло (может отличаться от created_at)
  performedBy: text('performed_by'), // кто выполнил (пока строка; позже -> user_id)
  metaJson: text('meta_json'), // JSON-строка (табличные блоки, реквизиты актов, ссылки на файлы)
  /** Заезд операции (этап A): акт/история принадлежат заезду; см. миграцию 0153. */
  visitId: uuid('visit_id'),
  createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  deletedAt: bigint('deleted_at', { mode: 'number' }),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  seqIdx: index('operations_seq_idx').on(t.lastServerSeq),
  visitIdx: index('operations_visit_idx').on(t.visitId),
}));

export const auditLog = pgTable('audit_log', {
  id: uuid('id').primaryKey(),
  actor: text('actor').notNull(),
  action: text('action').notNull(),
  entityId: uuid('entity_id'),
  tableName: text('table_name'),
  payloadJson: text('payload_json'),
  createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  deletedAt: bigint('deleted_at', { mode: 'number' }),
  syncStatus: text('sync_status').notNull().default('synced'),
}, (t) => ({
  seqIdx: index('audit_log_seq_idx').on(t.lastServerSeq),
}));

// -----------------------------
// Ownership & Change Requests (server-side only)
// -----------------------------
// Tracks record "author"/owner on server-side for pre-approval workflow.
export const rowOwners = pgTable(
  'row_owners',
  {
    id: uuid('id').primaryKey(),
    tableName: text('table_name').notNull(),
    rowId: uuid('row_id').notNull(),
    ownerUserId: uuid('owner_user_id').references(() => entities.id),
    ownerUsername: text('owner_username'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (t) => ({
    tableRowUq: uniqueIndex('row_owners_table_row_uq').on(t.tableName, t.rowId),
  }),
);

export const changeRequests = pgTable(
  'change_requests',
  {
    id: uuid('id').primaryKey(),

    status: text('status').notNull().default('pending'), // pending/applied/rejected

    tableName: text('table_name').notNull(),
    rowId: uuid('row_id').notNull(),

    // Optional "root" object (for grouping in UI later).
    rootEntityId: uuid('root_entity_id'),

    beforeJson: text('before_json'),
    afterJson: text('after_json').notNull(),

    recordOwnerUserId: uuid('record_owner_user_id').references(() => entities.id),
    recordOwnerUsername: text('record_owner_username'),

    changeAuthorUserId: uuid('change_author_user_id')
      .notNull()
      .references(() => entities.id),
    changeAuthorUsername: text('change_author_username').notNull(),

    note: text('note'),

    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    decidedAt: bigint('decided_at', { mode: 'number' }),
    decidedByUserId: uuid('decided_by_user_id').references(() => entities.id),
    decidedByUsername: text('decided_by_username'),
  },
  (t) => ({
    statusIdx: uniqueIndex('change_requests_status_id').on(t.status, t.id),
  }),
);


// Индексная проекция ledger для быстрого pull без чтения block-файлов.
// Журнал изменений (план ledger-journal-in-pg, 2026-09): единственная история «кто, что,
// когда». Номер выдаёт SEQUENCE ledger_seq под advisory-lock (ledgerService). Имя таблицы
// историческое — до 2026-09 это был индекс поверх цепочки блоков.
export const ledgerTxIndex = pgTable(
  'ledger_tx_index',
  {
    serverSeq: bigint('server_seq', { mode: 'number' }).primaryKey(),
    tableName: text('table_name').notNull(),
    rowId: uuid('row_id').notNull(),
    op: text('op').notNull(),
    payloadJson: text('payload_json').notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    actorUserId: text('actor_user_id'),
    actorUsername: text('actor_username'),
  },
  (t) => ({
    tableRowIdx: index('ledger_tx_index_table_row_idx').on(t.tableName, t.rowId),
    createdIdx: index('ledger_tx_index_created_idx').on(t.createdAt),
  }),
);

// Реестр выпусков клиента (публикует release:ledger-publish, читает /ledger/releases/latest).
// До 2026-09 жил только в проекции цепочки; бэкфилл из журнала — миграция 0091.
export const releaseRegistry = pgTable('release_registry', {
  id: uuid('id').primaryKey(),
  version: text('version').notNull(),
  notes: text('notes'),
  sha256: text('sha256'),
  fileName: text('file_name'),
  size: bigint('size', { mode: 'number' }),
  payloadJson: text('payload_json'),
  createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  createdByUserId: text('created_by_user_id'),
  createdByUsername: text('created_by_username'),
  updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  deletedAt: bigint('deleted_at', { mode: 'number' }),
});

// Состояние синхронизации по рабочему месту (client_id).
export const syncState = pgTable('sync_state', {
  clientId: text('client_id').primaryKey(),
  lastPulledServerSeq: bigint('last_pulled_server_seq', { mode: 'number' }).notNull().default(0),
  lastPushedAt: bigint('last_pushed_at', { mode: 'number' }),
  lastPulledAt: bigint('last_pulled_at', { mode: 'number' }),
});

export const commandIdempotency = pgTable(
  'command_idempotency',
  {
    id: uuid('id').primaryKey(),
    clientId: text('client_id').notNull(),
    clientOperationId: text('client_operation_id').notNull(),
    commandType: text('command_type').notNull(),
    aggregateId: text('aggregate_id'),
    requestJson: text('request_json'),
    responseJson: text('response_json'),
    status: text('status').notNull().default('applied'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (t) => ({
    clientOpUq: uniqueIndex('command_idempotency_client_operation_uq').on(t.clientId, t.clientOperationId),
    statusIdx: index('command_idempotency_status_idx').on(t.status, t.updatedAt),
  }),
);

// -----------------------------
// Auth (server-side only, не участвует в синхронизации)
// -----------------------------
export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => entities.id),
    tokenHash: text('token_hash').notNull(),
    expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (t) => ({
    tokenHashUq: uniqueIndex('refresh_tokens_token_hash_uq').on(t.tokenHash),
  }),
);

// -----------------------------
// Permissions (server-side only)
// -----------------------------
export const permissions = pgTable(
  'permissions',
  {
    code: text('code').primaryKey(),
    description: text('description').notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (t) => ({
    codeUq: uniqueIndex('permissions_code_uq').on(t.code),
  }),
);

export const userPermissions = pgTable(
  'user_permissions',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => entities.id),
    permCode: text('perm_code')
      .notNull()
      .references(() => permissions.code),
    allowed: boolean('allowed').notNull().default(true),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (t) => ({
    userPermUq: uniqueIndex('user_permissions_user_perm_uq').on(t.userId, t.permCode),
  }),
);

// -----------------------------
// Permission delegations (server-side only)
// -----------------------------
export const permissionDelegations = pgTable(
  'permission_delegations',
  {
    id: uuid('id').primaryKey(),

    // кто делегировал (владелец права по регламенту)
    fromUserId: uuid('from_user_id')
      .notNull()
      .references(() => entities.id),

    // кому делегировали
    toUserId: uuid('to_user_id')
      .notNull()
      .references(() => entities.id),

    // какое право делегировано
    permCode: text('perm_code')
      .notNull()
      .references(() => permissions.code),

    startsAt: bigint('starts_at', { mode: 'number' }).notNull(),
    endsAt: bigint('ends_at', { mode: 'number' }).notNull(),

    note: text('note'),

    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => entities.id),

    revokedAt: bigint('revoked_at', { mode: 'number' }),
    revokedByUserId: uuid('revoked_by_user_id').references(() => entities.id),
    revokeNote: text('revoke_note'),
  },
  (t) => ({
    toUserPermIdx: uniqueIndex('permission_delegations_to_user_perm_uq').on(t.toUserId, t.permCode, t.endsAt),
  }),
);

// -----------------------------
// File storage (server-side only)
// -----------------------------
export const fileAssets = pgTable(
  'file_assets',
  {
    id: uuid('id').primaryKey(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => entities.id),

    name: text('name').notNull(),
    mime: text('mime'),
    size: bigint('size', { mode: 'number' }).notNull(),
    sha256: text('sha256').notNull(),

    // Где лежит единственная надёжная копия: 'yandex' (норма с D-073) или 'local' (файл ещё
    // не уехал на Я.Диск — загрузка при недоступном Яндексе; files:offload-to-yandex доводит).
    storageKind: text('storage_kind').notNull(),
    // Относительный путь внутри uploads. Для 'local' — единственная копия; для 'yandex' —
    // кэш-копия (может отсутствовать: тогда GET прогревает кэш из Я.Диска).
    localRelPath: text('local_rel_path'),
    // For Yandex: full disk path (as used in API calls)
    yandexDiskPath: text('yandex_disk_path'),
    // Когда кэш-копия положена на бокс (для сборщика кэша, services/fileCache.ts).
    localCachedAt: bigint('local_cached_at', { mode: 'number' }),
    // Счётчик обращений (D-073 «замеры-слежка»): по нему подбирается окно кэша.
    accessCount: bigint('access_count', { mode: 'number' }).notNull().default(0),
    lastAccessedAt: bigint('last_accessed_at', { mode: 'number' }),

    // Preview (thumbnail) stored locally on server (so all clients can fetch it).
    previewMime: text('preview_mime'),
    previewSize: bigint('preview_size', { mode: 'number' }),
    previewLocalRelPath: text('preview_local_rel_path'),

    deletedAt: bigint('deleted_at', { mode: 'number' }),
  },
  (t) => ({
    // Unique only for "alive" rows. Soft-deleted files must not block re-upload.
    shaUq: uniqueIndex('file_assets_sha256_uq').on(t.sha256).where(sql`${t.deletedAt} is null`),
  }),
);

// -----------------------------
// Client settings (server-side only)
// -----------------------------
export const clientSettings = pgTable('client_settings', {
  clientId: text('client_id').primaryKey(),

  updatesEnabled: boolean('updates_enabled').notNull().default(true),
  // Раздача установщика соседним машинам цеха. Умолчание — выключено (миграция 0092): фича
  // открывает на машине слушающий порт, а он бесполезен без правила брандмауэра, которое ставится
  // руками админа. «Включено по умолчанию» здесь означало бы порт на каждой новой машине парка.
  torrentEnabled: boolean('torrent_enabled').notNull().default(false),
  loggingEnabled: boolean('logging_enabled').notNull().default(true),
  loggingMode: text('logging_mode').notNull().default('dev'),
  uiGlobalSettingsJson: text('ui_global_settings_json'),
  bomRelationSchemaJson: text('bom_relation_schema_json'),
  uiDefaultsVersion: integer('ui_defaults_version').notNull().default(1),
  // Контакт техподдержки окна приветствия — инстанс-широкий, живёт в строке
  // `__global_ui_defaults__` (D-042). Отдельные колонки, а не ключи в
  // ui_global_settings_json: тот пересобирается санитайзером из дефолтов.
  supportPhone: text('support_phone'),
  supportPerson: text('support_person'),

  syncRequestId: text('sync_request_id'),
  syncRequestType: text('sync_request_type'),
  syncRequestAt: bigint('sync_request_at', { mode: 'number' }),
  syncRequestPayload: text('sync_request_payload'),

  lastSeenAt: bigint('last_seen_at', { mode: 'number' }),
  lastVersion: text('last_version'),
  lastIp: text('last_ip'),
  lastHostname: text('last_hostname'),
  lastPlatform: text('last_platform'),
  lastArch: text('last_arch'),
  lastUsername: text('last_username'),

  createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
});

// -----------------------------
// Statistics: audit analytics (server-side only)
// -----------------------------
export const statisticsAuditEvents = pgTable(
  'statistics_audit_events',
  {
    sourceAuditId: uuid('source_audit_id').primaryKey(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    actor: text('actor').notNull(),
    action: text('action').notNull(),
    actionType: text('action_type').notNull(),
    section: text('section').notNull(),
    actionText: text('action_text').notNull(),
    documentLabel: text('document_label'),
    clientId: text('client_id'),
    tableName: text('table_name'),
    processedAt: bigint('processed_at', { mode: 'number' }).notNull(),
  },
  (t) => ({
    createdIdx: index('statistics_audit_events_created_idx').on(t.createdAt),
    actorCreatedIdx: index('statistics_audit_events_actor_created_idx').on(t.actor, t.createdAt),
    typeCreatedIdx: index('statistics_audit_events_type_created_idx').on(t.actionType, t.createdAt),
    sectionCreatedIdx: index('statistics_audit_events_section_created_idx').on(t.section, t.createdAt),
  }),
);

export const statisticsAuditDaily = pgTable(
  'statistics_audit_daily',
  {
    id: uuid('id').primaryKey(),
    summaryDate: text('summary_date').notNull(), // YYYY-MM-DD
    cutoffHour: integer('cutoff_hour').notNull(),
    login: text('login').notNull(),
    fullName: text('full_name').notNull(),
    onlineMs: bigint('online_ms', { mode: 'number' }).notNull(),
    activeMs: bigint('active_ms', { mode: 'number' }).notNull().default(0),
    createdCount: integer('created_count').notNull(),
    updatedCount: integer('updated_count').notNull(),
    deletedCount: integer('deleted_count').notNull(),
    totalChanged: integer('total_changed').notNull(),
    generatedAt: bigint('generated_at', { mode: 'number' }).notNull(),
  },
  (t) => ({
    summaryLoginUq: uniqueIndex('statistics_audit_daily_summary_login_uq').on(t.summaryDate, t.cutoffHour, t.login),
    summaryDateIdx: index('statistics_audit_daily_summary_date_idx').on(t.summaryDate, t.cutoffHour),
  }),
);

// Серверный аккумулятор «активного» времени (input-based), приходит дельтой на heartbeat'е.
// active_ms — кумулятив за день на клиента (монотонный, server берёт GREATEST → retry-safe).
// Не в sync-registry: серверная аналитика, клиентам не реплицируется.
export const statisticsActiveTime = pgTable(
  'statistics_active_time',
  {
    summaryDate: text('summary_date').notNull(), // YYYY-MM-DD (локальный день клиента)
    clientId: text('client_id').notNull(),
    login: text('login').notNull(),
    activeMs: bigint('active_ms', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.summaryDate, t.clientId] }),
    loginIdx: index('statistics_active_time_login_idx').on(t.summaryDate, t.login),
  }),
);

// -----------------------------
// Diagnostics snapshots (server-side only)
// -----------------------------
export const diagnosticsSnapshots = pgTable(
  'diagnostics_snapshots',
  {
    id: uuid('id').primaryKey(),
    scope: text('scope').notNull(), // server | client
    clientId: text('client_id'),
    payloadJson: text('payload_json').notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (t) => ({
    scopeCreatedIdx: index('diagnostics_snapshots_scope_created_idx').on(t.scope, t.createdAt),
    clientScopeCreatedIdx: index('diagnostics_snapshots_client_scope_created_idx').on(t.clientId, t.scope, t.createdAt),
  }),
);

export const diagnosticsEntityDiffs = pgTable(
  'diagnostics_entity_diffs',
  {
    id: uuid('id').primaryKey(),
    clientId: text('client_id').notNull(),
    entityId: uuid('entity_id').notNull(),
    payloadJson: text('payload_json').notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (t) => ({
    clientEntityCreatedIdx: index('diagnostics_entity_diffs_client_entity_created_idx').on(t.clientId, t.entityId, t.createdAt),
  }),
);

export const aiChatHistory = pgTable(
  'ai_chat_history',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => entities.id),
    conversationId: uuid('conversation_id').notNull(),
    role: text('role').notNull(),
    content: text('content').notNull(),
    toolCallsJson: text('tool_calls_json'),
    toolResultsJson: text('tool_results_json'),
    model: text('model'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    contextJson: text('context_json'),
    ts: bigint('ts', { mode: 'number' }).notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (t) => ({
    userConvTsIdx: index('ai_chat_history_user_conv_ts_idx').on(t.userId, t.conversationId, t.ts),
    userTsIdx: index('ai_chat_history_user_ts_idx').on(t.userId, t.ts),
    createdAtIdx: index('ai_chat_history_created_at_idx').on(t.createdAt),
  }),
);

// -----------------------------
// Chat (sync tables)
// -----------------------------
/**
 * Комната чата: создатель + приглашённые. Участники — JSON-массив идентификаторов В строке,
 * чтобы приглашение было правкой одной строки, а не гонкой двух таблиц. Кто не в списке —
 * не видит комнату вовсе (фильтр выдачи в syncPrivacy).
 */
export const chatRooms = pgTable(
  'chat_rooms',
  {
    id: uuid('id').primaryKey(),
    ownerUserId: uuid('owner_user_id')
      .notNull()
      .references(() => entities.id),
    title: text('title').notNull(),
    membersJson: text('members_json'),

    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    seqIdx: index('chat_rooms_seq_idx').on(t.lastServerSeq),
  }),
);

export const chatMessages = pgTable(
  'chat_messages',
  {
    id: uuid('id').primaryKey(),

    senderUserId: uuid('sender_user_id')
      .notNull()
      .references(() => entities.id),
    senderUsername: text('sender_username').notNull(),

    // null => общий чат ИЛИ комната (см. roomId ниже)
    recipientUserId: uuid('recipient_user_id').references(() => entities.id),

    // Комната, если сообщение адресовано ей. Общий чат = обе ссылки пусты.
    roomId: uuid('room_id').references(() => chatRooms.id),

    // text/file/deep_link
    messageType: text('message_type').notNull(),
    bodyText: text('body_text'),
    payloadJson: text('payload_json'),

    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    seqIdx: index('chat_messages_seq_idx').on(t.lastServerSeq),
  }),
);

export const chatReads = pgTable(
  'chat_reads',
  {
    id: uuid('id').primaryKey(),
    messageId: uuid('message_id')
      .notNull()
      .references(() => chatMessages.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => entities.id),
    readAt: bigint('read_at', { mode: 'number' }).notNull(),

    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    seqIdx: index('chat_reads_seq_idx').on(t.lastServerSeq),
    msgUserUq: uniqueIndex('chat_reads_message_user_uq').on(t.messageId, t.userId),
  }),
);

// -----------------------------
// Notes (sync tables)
// -----------------------------
export const notes = pgTable(
  'notes',
  {
    id: uuid('id').primaryKey(),
    ownerUserId: uuid('owner_user_id')
      .notNull()
      .references(() => entities.id),
    title: text('title').notNull(),
    bodyJson: text('body_json'),
    importance: text('importance').notNull().default('normal'),
    dueAt: bigint('due_at', { mode: 'number' }),
    // Точки напоминания заметки — JSON-массивом. null = поле не задано (строка
    // заведена до множественных точек), '[]' = напоминаний нет, '[ts,…]' = точки.
    remindersJson: text('reminders_json'),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    seqIdx: index('notes_seq_idx').on(t.lastServerSeq),
    ownerSortIdx: index('notes_owner_sort_idx').on(t.ownerUserId, t.sortOrder),
  }),
);

export const noteShares = pgTable(
  'note_shares',
  {
    id: uuid('id').primaryKey(),
    noteId: uuid('note_id')
      .notNull()
      .references(() => notes.id),
    recipientUserId: uuid('recipient_user_id')
      .notNull()
      .references(() => entities.id),
    hidden: boolean('hidden').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    seqIdx: index('note_shares_seq_idx').on(t.lastServerSeq),
    noteRecipientUq: uniqueIndex('note_shares_note_recipient_uq').on(t.noteId, t.recipientUserId),
    recipientSortIdx: index('note_shares_recipient_sort_idx').on(t.recipientUserId, t.sortOrder),
  }),
);

// Черновики/recovery-снимки карточек в работе (owner-private, sync). card_id — id целевого
// документа; FK НЕТ намеренно (черновик может относиться к ещё не сохранённой карточке).
export const cardDrafts = pgTable(
  'card_drafts',
  {
    id: uuid('id').primaryKey(),
    ownerUserId: uuid('owner_user_id')
      .notNull()
      .references(() => entities.id),
    cardType: text('card_type').notNull(),
    cardId: uuid('card_id').notNull(),
    kind: text('kind').notNull().default('recovery'),
    title: text('title'),
    payloadJson: text('payload_json'),
    baseUpdatedAt: bigint('base_updated_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    seqIdx: index('card_drafts_seq_idx').on(t.lastServerSeq),
    ownerKindIdx: index('card_drafts_owner_kind_idx').on(t.ownerUserId, t.kind),
    ownerCardIdx: index('card_drafts_owner_card_idx').on(t.ownerUserId, t.cardType, t.cardId),
  }),
);

// Асинхронный AI-чат (sync): одна строка = пара «вопрос → ответ». Вопрос создаёт
// клиент (owner-private, ≤5/час — гейт в aiChatPushGuard), ответ/эскалацию пишет
// облачная рутина через recordSyncChanges (актор ai-agent).
export const aiChatRequests = pgTable(
  'ai_chat_requests',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => entities.id),
    username: text('username').notNull(),
    questionText: text('question_text').notNull(),
    questionFileJson: text('question_file_json'),
    status: text('status').notNull().default('pending'),
    answerText: text('answer_text'),
    answerFilesJson: text('answer_files_json'),
    answeredAt: bigint('answered_at', { mode: 'number' }),
    escalationNote: text('escalation_note'),
    verdictText: text('verdict_text'),
    // Какое звено серверной цепочки посчитало ответ: `engine` | `deepseek`.
    // Пишет только сервер (клиентский push это поле затирает).
    answerSource: text('answer_source'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    seqIdx: index('ai_chat_requests_seq_idx').on(t.lastServerSeq),
    userCreatedIdx: index('ai_chat_requests_user_created_idx').on(t.userId, t.createdAt),
    statusIdx: index('ai_chat_requests_status_idx').on(t.status),
  }),
);

// Служебный key/value AI-чата (НЕ синкается): last_run_at, rules_md и т.п.
// Пишется рутиной через aiChatRoutineIO, читается тонким REST /api/ai-chat/meta.
export const aiChatMeta = pgTable(
  'ai_chat_meta',
  {
    key: text('key').primaryKey(),
    value: text('value').notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (_t) => ({}),
);

// Append-only история правил AI-чата (аудит «конституции ответов»).
export const aiChatRulesHistory = pgTable(
  'ai_chat_rules_history',
  {
    id: uuid('id').primaryKey(),
    rulesMd: text('rules_md').notNull(),
    changedBy: text('changed_by').notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (t) => ({
    createdAtIdx: index('ai_chat_rules_history_created_at_idx').on(t.createdAt),
  }),
);

export const userPresence = pgTable(
  'user_presence',
  {
    // Используем userId как primary key, чтобы на пользователя была ровно одна строка.
    id: uuid('id')
      .primaryKey()
      .references(() => entities.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => entities.id),
    lastActivityAt: bigint('last_activity_at', { mode: 'number' }).notNull(),

    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    seqIdx: index('user_presence_seq_idx').on(t.lastServerSeq),
  }),
);

// -----------------------------
// ERP strict model (phase-in)
// -----------------------------
// erp_part_cards / erp_reg_part_usage removed (migration 0060): dead part-card subsystem, 0 rows on prod.
// erp_part_templates / erp_tool_templates / erp_tool_cards removed (migration 0082, B0):
// dead /erp prototype tables, 0 rows on prod (measured 2026-08-18).

// B2 (migration 0084): canon shape, id = EAV entity id (brain #162). Kept in sync
// with EAV by triggers (rebuild_erp_counterparty); EAV stays the write path until
// CRUD cutover later in stage 2.
export const erpCounterparties = pgTable(
  'erp_counterparties',
  {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    shortName: text('short_name'),
    inn: text('inn'),
    kpp: text('kpp'),
    address: text('address'),
    email: text('email'),
    phone: text('phone'),
    /**
     * Ручной вид двигателя по умолчанию для этого заказчика ('military' | 'civil').
     * Третий источник приоритета вида двигателя: договор → карточка двигателя → контрагент.
     *
     * Живёт в строгой колонке, а не в EAV-атрибуте: EAV заморожен (AGENTS.md §EAV system),
     * а пересборка зеркала из EAV (`rebuild_erp_counterparty`) колонки вне своего списка
     * не трогает — значение переживает правку названия заказчика.
     */
    engineKind: text('engine_kind'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    // Словарь входит в контракт синхронизации (pull-only, миграция 0102): номер журнала
    // проставляет публикатор через writeSyncChanges, по нему клиенты и отбирают изменения.
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    nameIdx: index('erp_counterparties_name_idx').on(t.name),
    seqIdx: index('erp_counterparties_seq_idx').on(t.lastServerSeq),
  }),
);

// B2 (migration 0084): canon shape, id = EAV entity id. No unique on
// number/internal_number — live data holds three different contracts sharing
// «20/ГОЗ-25» (owner decision 2026-10-03: not duplicates, accounting needs it).
// New duplicates are blocked by gate #612; re-saving an unchanged number is
// allowed so the three cards stay editable. Sections/payments JSON migrate
// out on CRUD cutover (plan contract-cutover-2026-10).
export const erpContracts = pgTable(
  'erp_contracts',
  {
    id: uuid('id').primaryKey(),
    number: text('number'),
    internalNumber: text('internal_number'),
    gozName: text('goz_name'),
    gozIgk: text('goz_igk'),
    gozSeparateAccountNumber: text('goz_separate_account_number'),
    gozSeparateAccountBank: text('goz_separate_account_bank'),
    gozSeparateAccount: text('goz_separate_account'),
    signedAt: bigint('signed_at', { mode: 'number' }),
    dueAt: bigint('due_at', { mode: 'number' }),
    customerId: uuid('customer_id').references(() => erpCounterparties.id),
    comment: text('comment'),
    sectionsJson: text('sections_json'),
    executionPartsJson: text('execution_parts_json'),
    paymentsJson: text('payments_json'),
    status: text('status'),
    engineCountTotal: integer('engine_count_total'),
    contractAmountRub: bigint('contract_amount_rub', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    // Словарь входит в контракт синхронизации (pull-only, миграция 0102) — см. erpCounterparties.
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    numberIdx: index('erp_contracts_number_idx').on(t.number),
    internalNumberIdx: index('erp_contracts_internal_number_idx').on(t.internalNumber),
    customerIdx: index('erp_contracts_customer_idx').on(t.customerId),
    seqIdx: index('erp_contracts_seq_idx').on(t.lastServerSeq),
  }),
);

// Платежи контрактов (план contract-payments-strict-2026-10): нормализованные строгие
// таблицы вместо EAV JSON `contract_payments`. id строк = uuid из прежнего JSON
// (бэкфилл 1:1 без remap). Клиенты пишут push-ом (бухгалтерия и планшет в цеху),
// сервер публикует через writeSyncChanges; номер журнала — lastServerSeq.
export const erpContractPaymentSlots = pgTable(
  'erp_contract_payment_slots',
  {
    id: uuid('id').primaryKey(),
    contractId: uuid('contract_id')
      .references(() => erpContracts.id)
      .notNull(),
    sectionKey: text('section_key').notNull(),
    engineBrandId: uuid('engine_brand_id'),
    engineId: uuid('engine_id'),
    contractPriceKop: bigint('contract_price_kop', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    contractIdx: index('erp_contract_payment_slots_contract_idx').on(t.contractId),
    engineIdx: index('erp_contract_payment_slots_engine_idx').on(t.engineId),
    seqIdx: index('erp_contract_payment_slots_seq_idx').on(t.lastServerSeq),
  }),
);

export const erpContractPayments = pgTable(
  'erp_contract_payments',
  {
    id: uuid('id').primaryKey(),
    slotId: uuid('slot_id')
      .references(() => erpContractPaymentSlots.id)
      .notNull(),
    date: text('date').notNull(),
    amountKop: bigint('amount_kop', { mode: 'number' }).notNull(),
    kind: text('kind').notNull(),
    note: text('note'),
    countdownStart: boolean('countdown_start').notNull().default(false),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    slotIdx: index('erp_contract_payments_slot_idx').on(t.slotId),
    seqIdx: index('erp_contract_payments_seq_idx').on(t.lastServerSeq),
  }),
);

// B4/E1 (план engine-cards-strict-2026-10): зеркало карточки двигателя.
// E1 — только зеркало: писатели и читатели не тронуты, в контракт войдёт на E2/E3.
export const erpEngineCards = pgTable(
  'erp_engine_cards',
  {
    id: uuid('id').primaryKey(),
    engineNumber: text('engine_number'),
    engineInternalNumber: text('engine_internal_number'),
    engineInternalNumberYear: bigint('engine_internal_number_year', { mode: 'number' }),
    engineBrandId: uuid('engine_brand_id'),
    engineBrand: text('engine_brand'),
    arrivalDate: bigint('arrival_date', { mode: 'number' }),
    // B6.2-1b: строгие колонки, которых у карточки не было (значения перенесены из EAV
    // миграцией 0179). Пока пишутся через EAV-путь, колонки — источник для серверных
    // чтений (доступ к файлам) и для следующего шага (перевод записи на дверь).
    enginePhase: text('engine_phase'),
    engineReservation: text('engine_reservation'),
    acceptanceAt: bigint('acceptance_at', { mode: 'number' }),
    counterpartyId: uuid('counterparty_id'),
    attachmentsJson: text('attachments_json'),
    passportAttachmentsJson: text('passport_attachments_json'),
    reclamationAttachmentsJson: text('reclamation_attachments_json'),
    customerId: uuid('customer_id'),
    contractId: uuid('contract_id'),
    contractSectionNumber: text('contract_section_number'),
    workshopId: uuid('workshop_id'),
    statusReworkSent: boolean('status_rework_sent').notNull().default(false),
    statusReworkSentDate: bigint('status_rework_sent_date', { mode: 'number' }),
    statusScrapConfirmed: boolean('status_scrap_confirmed').notNull().default(false),
    statusScrapConfirmedDate: bigint('status_scrap_confirmed_date', { mode: 'number' }),
    statusRepairStarted: boolean('status_repair_started').notNull().default(false),
    statusRepairStartedDate: bigint('status_repair_started_date', { mode: 'number' }),
    statusRepaired: boolean('status_repaired').notNull().default(false),
    statusRepairedDate: bigint('status_repaired_date', { mode: 'number' }),
    statusCustomerSent: boolean('status_customer_sent').notNull().default(false),
    statusCustomerSentDate: bigint('status_customer_sent_date', { mode: 'number' }),
    statusCustomerAccepted: boolean('status_customer_accepted').notNull().default(false),
    statusCustomerAcceptedDate: bigint('status_customer_accepted_date', { mode: 'number' }),
    statusStorageReceived: boolean('status_storage_received').notNull().default(false),
    statusStorageReceivedDate: bigint('status_storage_received_date', { mode: 'number' }),
    statusRejected: boolean('status_rejected').notNull().default(false),
    statusRejectedDate: bigint('status_rejected_date', { mode: 'number' }),
    scrapReason: text('scrap_reason'),
    reclamationFlag: boolean('reclamation_flag').notNull().default(false),
    reclamationAcceptedDate: bigint('reclamation_accepted_date', { mode: 'number' }),
    reclamationCustomerReason: text('reclamation_customer_reason'),
    reclamationActualDefect: text('reclamation_actual_defect'),
    reclamationDefectNature: text('reclamation_defect_nature'),
    reclamationActNumber: text('reclamation_act_number'),
    reclamationVerdictDate: bigint('reclamation_verdict_date', { mode: 'number' }),
    reclamationShippedDate: bigint('reclamation_shipped_date', { mode: 'number' }),
    reclamationComment: text('reclamation_comment'),
    reclamationVerdict: text('reclamation_verdict'),
    reclamationRepairStatus: text('reclamation_repair_status'),
    repeatArrivalFlag: boolean('repeat_arrival_flag').notNull().default(false),
    numberCollisionFlag: boolean('number_collision_flag').notNull().default(false),
    previousArrivalId: uuid('previous_arrival_id'),
    mergedInto: uuid('merged_into'),
    arrivalInvoice: text('arrival_invoice'),
    shipmentInvoice: text('shipment_invoice'),
    engineNote: text('engine_note'),
    docsState: text('docs_state'),
    docsAspvrContractorDate: bigint('docs_aspvr_contractor_date', { mode: 'number' }),
    docsVpSentDate: bigint('docs_vp_sent_date', { mode: 'number' }),
    docsVpReturnedDate: bigint('docs_vp_returned_date', { mode: 'number' }),
    docsAspvrCustomerScanDate: bigint('docs_aspvr_customer_scan_date', { mode: 'number' }),
    docsAspvrCustomerOriginalDate: bigint('docs_aspvr_customer_original_date', { mode: 'number' }),
    docsTrackOrAct: text('docs_track_or_act'),
    docsAspvrSignedCustomerDate: bigint('docs_aspvr_signed_customer_date', { mode: 'number' }),
    docsAspvrCustomerReceived: boolean('docs_aspvr_customer_received').notNull().default(false),
    docsReturnScanDate: bigint('docs_return_scan_date', { mode: 'number' }),
    docsReturnOriginalDate: bigint('docs_return_original_date', { mode: 'number' }),
    docsNote: text('docs_note'),
    /**
     * Ручной вид двигателя ('military' | 'civil') — второй источник приоритета:
     * договор → карточка двигателя → контрагент. Живёт, пока у двигателя нет договора.
     *
     * Строгая колонка, а не EAV-атрибут: EAV заморожен (AGENTS.md §EAV system), а
     * пересборка зеркала из EAV (`rebuild_erp_engine_card`) колонки вне своего списка
     * не трогает — значение переживает любую правку карточки.
     */
    engineKind: text('engine_kind'),
    /**
     * Карточка продукции (заказ владельца 17.12.2026): позиция номенклатуры
     * экземпляра — марка двигателя, деталь или изделие. Одна ссылка: отдельных
     * «марка + деталь» не заводим, две двери к одному справочнику разъедутся.
     *
     * Nullable — старые карточки (двигатели) значения не имеют.
     */
    nomenclatureId: uuid('nomenclature_id'),
    /**
     * Вид экземпляра: 'engine' | 'product' | 'part'. Null ⇒ двигатель (карточки,
     * заведённые до 17.12.2026, — двигатели; трактовать их иначе значило бы
     * переписать живую историю завода).
     */
    productType: text('product_type'),
    /**
     * Вид работ по изделию: 'repair' | 'manufacturing'. Переносится из
     * `erp_product_cards.product_kind` при переезде карточек изделий.
     */
    workKind: text('work_kind'),
    /**
     * Наименование изделия (карточка продукции, заказ владельца 17.12.2026).
     *
     * У карточки двигателя поля name нет — двигатель называется маркой
     * (`engine_brand`); изделию (редуктор, каркас, деталь) нужно своё имя,
     * иначе в списке «Продукция» его не отличить от двигателя.
     *
     * Nullable: у карточек двигателей её нет.
     */
    productName: text('product_name'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    numberIdx: index('erp_engine_cards_number_idx').on(t.engineNumber),
    contractIdx: index('erp_engine_cards_contract_idx').on(t.contractId),
    seqIdx: index('erp_engine_cards_seq_idx').on(t.lastServerSeq),
  }),
);

// B5c-1 (план track-b-b5-b6-design-2026-12): строгое зеркало EAV `tool`.
// id = entities.id, источник правды пока EAV (триггеры 0171); фото/вложения остаются в EAV.
export const erpToolInstances = pgTable(
  'erp_tool_instances',
  {
    id: uuid('id').primaryKey(),
    name: text('name'),
    toolNumber: text('tool_number'),
    serialNumber: text('serial_number'),
    description: text('description'),
    nomenclatureId: uuid('nomenclature_id').references(() => erpNomenclature.id),
    departmentId: uuid('department_id'),
    receivedAt: bigint('received_at', { mode: 'number' }),
    retiredAt: bigint('retired_at', { mode: 'number' }),
    retireReason: text('retire_reason'),
    propertiesJson: text('properties_json'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    toolNumberIdx: index('erp_tool_instances_tool_number_idx').on(t.toolNumber),
    nomenclatureIdx: index('erp_tool_instances_nomenclature_idx').on(t.nomenclatureId),
    seqIdx: index('erp_tool_instances_seq_idx').on(t.lastServerSeq),
  }),
);

// Сквозной программный номер карточки двигателя (план engine-rmz-numbers-2026-10).
// Строка = один выданный номер = одна карточка; не удаляется никогда (это и история,
// и гарантия, что номер не выдадут второй раз). `deleted_at` здесь — штатное поле
// контракта; удаление карточки живёт в card_deleted_at и статусе.
export const erpEngineNumbers = pgTable(
  'erp_engine_numbers',
  {
    id: uuid('id').primaryKey(),
    // Номер выдаёт последовательность engine_rmz_seq (миграция 0115): nextval не
    // транзакционен, поэтому откат «сжигает» номер — ровно как просил владелец.
    seq: integer('seq').notNull().unique(),
    status: text('status').notNull().default('active'),
    createdBy: text('created_by'),
    cardDeletedAt: bigint('card_deleted_at', { mode: 'number' }),
    cardDeletedBy: text('card_deleted_by'),
    deleteReason: text('delete_reason'),
    snapshotJson: text('snapshot_json'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    statusIdx: index('erp_engine_numbers_status_idx').on(t.status),
    seqIdx: index('erp_engine_numbers_seq_idx').on(t.lastServerSeq),
  }),
);

export const erpEmployeeCards = pgTable(
  'erp_employee_cards',
  {
    id: uuid('id').primaryKey(),
    personnelNo: text('personnel_no'),
    fullName: text('full_name').notNull(),
    roleCode: text('role_code'),
    attrsJson: text('attrs_json'),
    // Связь с карточкой справочника сотрудников (EAV `employee`). Заполняет зеркало
    // (ppeEmployeeMirrorService): импорт ЗУП такой связи не знает. Серверная колонка —
    // в зеркальный DTO не входит, клиенту достаточно card id.
    entityId: uuid('entity_id'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    // Транспорт зеркала (0111, PR-6): пишет импорт ЗУП, публикатор доводит
    // строку до журнала (образец — signature_defaults/0108).
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    // Табельный номер занимает только ЖИВАЯ карточка (миграция 0123): мягко удалённая
    // строка номер больше не держит — иначе удалённая карточка блокировала номер
    // живому сотруднику, а зеркало падало на unique-индекс каждую минуту.
    personnelNoUq: uniqueIndex('erp_employee_cards_personnel_no_uq')
      .on(t.personnelNo)
      .where(sql`${t.deletedAt} IS NULL`),
    fullNameIdx: index('erp_employee_cards_full_name_idx').on(t.fullName),
    entityIdUq: uniqueIndex('erp_employee_cards_entity_id_uq')
      .on(t.entityId)
      .where(sql`${t.entityId} IS NOT NULL AND ${t.deletedAt} IS NULL`),
  }),
);

// B6.1a: HR-карточка сотрудника — строгая employees (id = entities.id).
// EAV employee остаётся источником правды до флипа B6.1c; зеркало ведут триггеры 0177.
export const employees = pgTable(
  'employees',
  {
    id: uuid('id').primaryKey(),
    lastName: text('last_name'),
    firstName: text('first_name'),
    middleName: text('middle_name'),
    fullName: text('full_name'),
    role: text('role'),
    employmentStatus: text('employment_status'),
    birthDate: bigint('birth_date', { mode: 'number' }),
    hireDate: bigint('hire_date', { mode: 'number' }),
    terminationDate: bigint('termination_date', { mode: 'number' }),
    personnelNumber: text('personnel_number'),
    workshopId: uuid('workshop_id'),
    departmentId: uuid('department_id'),
    categoryId: uuid('category_id'),
    sectionId: uuid('section_id'),
    ceh: integer('ceh'),
    attachmentsJson: text('attachments_json'),
    transfersJson: text('transfers_json'),
    ppeSizeClothes: text('ppe_size_clothes'),
    ppeHeight: text('ppe_height'),
    ppeSizeShoes: text('ppe_size_shoes'),
    telegramLogin: text('telegram_login'),
    maxLogin: text('max_login'),
    mergedInto: uuid('merged_into'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    personnelIdx: index('employees_personnel_number_idx').on(t.personnelNumber),
    fullNameIdx: index('employees_full_name_idx').on(t.fullName),
    departmentIdx: index('employees_department_idx').on(t.departmentId),
    workshopIdx: index('employees_workshop_idx').on(t.workshopId),
    seqIdx: index('employees_seq_idx').on(t.lastServerSeq),
  }),
);

export const directoryEngineBrands = pgTable(
  'directory_engine_brands',
  {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    metadataJson: text('metadata_json'),
    deprecatedAt: bigint('deprecated_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    // Словарь входит в контракт синхронизации (pull-only, миграция 0102) — см. erpCounterparties.
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    nameIdx: index('directory_engine_brands_name_idx').on(t.name),
    seqIdx: index('directory_engine_brands_seq_idx').on(t.lastServerSeq),
  }),
);

export const directoryParts = pgTable(
  'directory_parts',
  {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    metadataJson: text('metadata_json'),
    // Phase 2 (parts→nomenclature, Variant A): part-spec columns. Additive/NULL.
    // `code` = article/SKU; the others hold the part-only spec fields that are NOT
    // mirrored into erp_nomenclature (see MIGRATION_PARTS_TO_NOMENCLATURE.md).
    // template_id dropped in Phase 3.5 PR-2 (migration 0061) — part-template axis removed.
    code: text('code'),
    dimensionsJson: text('dimensions_json'),
    brandLinksJson: text('brand_links_json'),
    deprecatedAt: bigint('deprecated_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
  },
  (t) => ({
    nameIdx: index('directory_parts_name_idx').on(t.name),
    codeIdx: index('directory_parts_code_idx').on(t.code),
  }),
);

export const directoryTools = pgTable(
  'directory_tools',
  {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    metadataJson: text('metadata_json'),
    deprecatedAt: bigint('deprecated_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
  },
  (t) => ({
    nameIdx: index('directory_tools_name_idx').on(t.name),
  }),
);

export const directoryGoods = pgTable(
  'directory_goods',
  {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    metadataJson: text('metadata_json'),
    deprecatedAt: bigint('deprecated_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
  },
  (t) => ({
    nameIdx: index('directory_goods_name_idx').on(t.name),
  }),
);

export const directoryServices = pgTable(
  'directory_services',
  {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    metadataJson: text('metadata_json'),
    // B6.2-1b: список деталей услуги (EAV-код `part_ids`) — строгая JSON-колонка.
    partIdsJson: text('part_ids_json'),
    legacyServiceEntityId: uuid('legacy_service_entity_id').references(() => entities.id),
    deprecatedAt: bigint('deprecated_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    // B5a (track-b-b5-b6-design-2026-12): зеркало входит в контракт синка (pull-only) —
    // как directory_engine_brands. Номер журнала проставит публикатор словарей.
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
    // B5a-2 часть 1: поля карточки услуги. Источник правды пока EAV — триггеры 0166.
    description: text('description'),
    unit: text('unit'),
    price: doublePrecision('price'),
    engineBrandIdsJson: text('engine_brand_ids_json'),
  },
  (t) => ({
    nameIdx: index('directory_services_name_idx').on(t.name),
    legacyServiceEntityUq: uniqueIndex('directory_services_legacy_service_entity_uq')
      .on(t.legacyServiceEntityId)
      .where(sql`${t.legacyServiceEntityId} is not null`),
    seqIdx: index('directory_services_seq_idx').on(t.lastServerSeq),
  }),
);

export const directoryNomenclatureGroups = pgTable(
  'directory_nomenclature_groups',
  {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    kind: text('kind'),
    isActive: boolean('is_active').notNull().default(true),
    metadataJson: text('metadata_json'),
    deprecatedAt: bigint('deprecated_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    nameIdx: index('directory_nomenclature_groups_name_idx').on(t.name),
    seqIdx: index('directory_nomenclature_groups_seq_idx').on(t.lastServerSeq),
  }),
);

export const directoryUnits = pgTable(
  'directory_units',
  {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    shortCode: text('short_code'),
    isActive: boolean('is_active').notNull().default(true),
    metadataJson: text('metadata_json'),
    deprecatedAt: bigint('deprecated_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    nameIdx: index('directory_units_name_idx').on(t.name),
    seqIdx: index('directory_units_seq_idx').on(t.lastServerSeq),
  }),
);

export const directoryStockWriteOffReasons = pgTable(
  'directory_stock_write_off_reasons',
  {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    code: text('code'),
    reasonClass: text('reason_class'),
    isActive: boolean('is_active').notNull().default(true),
    metadataJson: text('metadata_json'),
    deprecatedAt: bigint('deprecated_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    nameIdx: index('directory_stock_write_off_reasons_name_idx').on(t.name),
    codeIdx: index('directory_stock_write_off_reasons_code_idx').on(t.code),
    seqIdx: index('directory_stock_write_off_reasons_seq_idx').on(t.lastServerSeq),
  }),
);

// B5c-1: строгое зеркало справочника свойств инструмента (EAV `tool_property`).
export const directoryToolProperties = pgTable(
  'directory_tool_properties',
  {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    params: text('params'),
    isActive: boolean('is_active').notNull().default(true),
    metadataJson: text('metadata_json'),
    deprecatedAt: bigint('deprecated_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    nameIdx: index('directory_tool_properties_name_idx').on(t.name),
    seqIdx: index('directory_tool_properties_seq_idx').on(t.lastServerSeq),
  }),
);

// B5d: строгий справочник категорий (EAV category, id = entities.id).
export const directoryCategories = pgTable(
  'directory_categories',
  {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    parentId: uuid('parent_id'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    nameIdx: index('directory_categories_name_idx').on(t.name),
    parentIdx: index('directory_categories_parent_idx').on(t.parentId),
    seqIdx: index('directory_categories_seq_idx').on(t.lastServerSeq),
  }),
);

// B5d: строгий справочник должностей (EAV position_ref, id = entities.id).
export const directoryPositions = pgTable(
  'directory_positions',
  {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    category: text('category'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    nameIdx: index('directory_positions_name_idx').on(t.name),
    seqIdx: index('directory_positions_seq_idx').on(t.lastServerSeq),
  }),
);

// B5d: строгий справочник подразделений (EAV department, id = entities.id).
export const directoryDepartments = pgTable(
  'directory_departments',
  {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    code: text('code'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    nameIdx: index('directory_departments_name_idx').on(t.name),
    seqIdx: index('directory_departments_seq_idx').on(t.lastServerSeq),
  }),
);

// B5d: строгий экран конструктора (EAV ui_screen, id = entities.id); push клиента.
export const uiScreens = pgTable(
  'ui_screens',
  {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    sectionId: text('section_id').notNull(),
    specJson: text('spec_json').notNull().default('{}'),
    createdBy: text('created_by').notNull().default(''),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    sectionIdx: index('ui_screens_section_idx').on(t.sectionId),
    nameIdx: index('ui_screens_name_idx').on(t.name),
    seqIdx: index('ui_screens_seq_idx').on(t.lastServerSeq),
  }),
);

export const directoryWorkshops = pgTable(
  'directory_workshops',
  {
    id: uuid('id').primaryKey(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    displayOrder: integer('display_order').notNull().default(0),
    metadataJson: text('metadata_json'),
    deprecatedAt: bigint('deprecated_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
  },
  (t) => ({
    codeUq: uniqueIndex('directory_workshops_code_uq').on(t.code).where(sql`${t.deletedAt} is null`),
    nameIdx: index('directory_workshops_name_idx').on(t.name),
  }),
);

export const workshopRepairTemplates = pgTable(
  'workshop_repair_templates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workshopId: uuid('workshop_id')
      .notNull()
      .references(() => directoryWorkshops.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    linesJson: text('lines_json').notNull().default('[]'),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    updatedBy: text('updated_by'),
  },
  (t) => ({
    workshopIdx: index('workshop_repair_templates_workshop_idx').on(t.workshopId),
    workshopNameUq: uniqueIndex('workshop_repair_templates_workshop_name_uq').on(t.workshopId, t.name),
  }),
);

// Custom signature captions (roles) typed by operators in the work-order card,
// shared across all clients (D1 hybrid: captions in DB, "recent signers" local).
// Accessed via direct authed HTTP like work_order_templates — NOT a synced table
// (no sync_status/last_server_seq columns), so it stays out of the sync guard.
export const workOrderSignatureCaptions = pgTable(
  'work_order_signature_captions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    text: text('text').notNull(),
    textNorm: text('text_norm').notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    createdBy: text('created_by'),
  },
  (t) => ({
    normUq: uniqueIndex('work_order_signature_captions_norm_uq').on(t.textNorm),
  }),
);

// Universal work-order templates (Stage 1 of work-order-template-system plan).
// JSON columns stored as text for parity with workshop_repair_templates.lines_json
// and erp_document_headers.payload_json — JSON.parse on read, stringify on write.
export const workOrderTemplates = pgTable(
  'work_order_templates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workOrderKind: text('work_order_kind').notNull(),
    name: text('name').notNull(),
    payloadOverridesJson: text('payload_overrides').notNull().default('{}'),
    hiddenFieldsJson: text('hidden_fields').notNull().default('[]'),
    linesJson: text('lines').notNull().default('[]'),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    updatedBy: text('updated_by'),
    archivedAt: bigint('archived_at', { mode: 'number' }),
  },
  (t) => ({
    kindIdx: index('work_order_templates_kind_idx').on(t.workOrderKind),
    kindNameUq: uniqueIndex('work_order_templates_kind_name_uq')
      .on(t.workOrderKind, t.name)
      .where(sql`${t.archivedAt} is null`),
  }),
);

// Этапы работ (15.09.2026): справочник видов работ со своим набором колонок.
// columns_json — WorkSheetColumn[] (shared/domain/workSheets.ts). Вне синка: клиент ходит по
// REST /work-sheet-types, строки этапов работ самоописываемы и живут в `operations`.
export const workSheetTypes = pgTable(
  'work_sheet_types',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    workshopId: text('workshop_id'),
    completesRepair: boolean('completes_repair').notNull().default(false),
    columnsJson: text('columns_json').notNull().default('[]'),
    sortOrder: integer('sort_order').notNull().default(0),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    updatedBy: text('updated_by'),
    archivedAt: bigint('archived_at', { mode: 'number' }),
  },
  (t) => ({
    codeUq: uniqueIndex('work_sheet_types_code_uq').on(t.code).where(sql`${t.archivedAt} is null`),
  }),
);

// Шаблон единого списка этапов ремонта (план unified-repair-stages, шаг 5).
// Живёт только на сервере, как work_sheet_types: клиент ходит по REST
// /repair-stage-templates, в контракт синхронизации не входит.
export const repairStageTemplates = pgTable(
  'repair_stage_templates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    autoFrom: text('auto_from'),
    sideBranch: boolean('side_branch').notNull().default(false),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    updatedBy: text('updated_by'),
    archivedAt: bigint('archived_at', { mode: 'number' }),
  },
  (t) => ({
    codeUq: uniqueIndex('repair_stage_templates_code_uq').on(t.code).where(sql`${t.archivedAt} is null`),
  }),
);

// Именованные шаблоны актов по марке двигателя (editable-engine-acts PR4).
// payload — JSON «шапки» акта (комиссия / гриф / пункты состояния), text как в work_order_templates.
export const engineActTemplates = pgTable(
  'engine_act_templates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    engineBrandId: text('engine_brand_id').notNull(),
    name: text('name').notNull(),
    payloadJson: text('payload').notNull().default('{}'),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    updatedBy: text('updated_by'),
  },
  (t) => ({
    brandIdx: index('engine_act_templates_brand_idx').on(t.engineBrandId),
    brandNameUq: uniqueIndex('engine_act_templates_brand_name_uq').on(t.engineBrandId, t.name),
  }),
);

// ── Табель учёта рабочего времени (форма Т-13) ───────────────────────────────
// Серверный API-модуль (без client-SQLite sync). См. docs/plans/timesheet-t13.md.

export const timesheetCodes = pgTable('timesheet_codes', {
  code: text('code').primaryKey(),
  numCode: text('num_code').notNull().default(''),
  title: text('title').notNull(),
  countsAsWorked: boolean('counts_as_worked').notNull().default(false),
  defaultHours: numeric('default_hours', { precision: 4, scale: 2 }),
  color: text('color'),
  sort: integer('sort').notNull().default(0),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
});

export const timesheets = pgTable(
  'timesheets',
  {
    id: uuid('id').primaryKey(),
    // Scope = workshop XOR department (migration 0067): a timesheet covers either a цех
    // (directory_workshops) or a подразделение (department entity, e.g. ОПП). Exactly one is
    // set — enforced by the timesheets_scope_xor_chk CHECK constraint in the migration.
    workshopId: uuid('workshop_id').references(() => directoryWorkshops.id),
    departmentId: uuid('department_id').references(() => entities.id),
    year: integer('year').notNull(),
    month: integer('month').notNull(), // 1..12
    status: text('status').notNull().default('draft'), // draft | closed
    weekMode: integer('week_mode').notNull().default(6), // 5 | 6
    normHours: numeric('norm_hours', { precision: 6, scale: 2 }),
    // Автор-создатель (логин). Только он редактирует по умолчанию; null у легаси-табелей.
    createdBy: text('created_by'),
    // Разрешить редактирование другим пользователям (галку меняет только автор).
    allowOthersEdit: boolean('allow_others_edit').notNull().default(false),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
  },
  (t) => ({
    workshopPeriodUq: uniqueIndex('timesheets_workshop_period_uq')
      .on(t.workshopId, t.year, t.month)
      .where(sql`${t.deletedAt} is null`),
    departmentPeriodUq: uniqueIndex('timesheets_department_period_uq')
      .on(t.departmentId, t.year, t.month)
      .where(sql`${t.deletedAt} is null and ${t.departmentId} is not null`),
  }),
);

export const timesheetRows = pgTable(
  'timesheet_rows',
  {
    id: uuid('id').primaryKey(),
    timesheetId: uuid('timesheet_id')
      .notNull()
      .references(() => timesheets.id, { onDelete: 'cascade' }),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => entities.id),
    tabNumber: text('tab_number'),
    position: text('position'),
    sort: integer('sort').notNull().default(0),
  },
  (t) => ({
    timesheetIdx: index('timesheet_rows_timesheet_idx').on(t.timesheetId),
    timesheetEmployeeUq: uniqueIndex('timesheet_rows_timesheet_employee_uq').on(t.timesheetId, t.employeeId),
  }),
);

export const timesheetCells = pgTable(
  'timesheet_cells',
  {
    id: uuid('id').primaryKey(),
    rowId: uuid('row_id')
      .notNull()
      .references(() => timesheetRows.id, { onDelete: 'cascade' }),
    day: integer('day').notNull(), // 1..31
    code: text('code'),
    hours: numeric('hours', { precision: 4, scale: 2 }),
    comment: text('comment'), // расшифровка: где был / что делал (на печать отдельной страницей)
  },
  (t) => ({
    rowDayUq: uniqueIndex('timesheet_cells_row_day_uq').on(t.rowId, t.day),
  }),
);

// Centralized registry of warehouse locations.
// Phase 2.1 (foundation): table exists, regs keep their old text `warehouse_id`.
// Phase 2.2 will add `warehouse_location_id uuid` columns in regs for dual-write.
export const warehouseLocations = pgTable(
  'warehouse_locations',
  {
    id: uuid('id').primaryKey(),
    /** 'system' | 'workshop' | 'regular' — enforced by CHECK constraint on the DB side. */
    type: text('type').notNull(),
    /** warehouseId-string used by registers (e.g. 'default', 'workshop_1', a UUID). */
    code: text('code').notNull(),
    name: text('name').notNull(),
    /** Set when type='workshop' — back-reference to the workshop entity. */
    workshopId: uuid('workshop_id').references(() => directoryWorkshops.id),
    isActive: boolean('is_active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    metadataJson: text('metadata_json'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    // Справочник входит в контракт синхронизации (pull-only, миграция 0093): номер журнала
    // проставляет writeSyncChanges, по нему клиенты и отбирают изменения.
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    codeUq: uniqueIndex('warehouse_locations_code_uq').on(t.code).where(sql`${t.deletedAt} is null`),
    seqIdx: index('warehouse_locations_seq_idx').on(t.lastServerSeq),
    typeIdx: index('warehouse_locations_type_idx').on(t.type),
    workshopIdx: index('warehouse_locations_workshop_id_idx').on(t.workshopId).where(sql`${t.deletedAt} is null`),
  }),
);

export const erpDocumentHeaders = pgTable(
  'erp_document_headers',
  {
    id: uuid('id').primaryKey(),
    docType: text('doc_type').notNull(),
    docNo: text('doc_no').notNull(),
    docDate: bigint('doc_date', { mode: 'number' }).notNull(),
    status: text('status').notNull().default('draft'),
    authorId: uuid('author_id').references(() => erpEmployeeCards.id),
    departmentId: text('department_id'),
    workshopId: uuid('workshop_id').references(() => directoryWorkshops.id),
    payloadJson: text('payload_json'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    postedAt: bigint('posted_at', { mode: 'number' }),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
  },
  (t) => ({
    docNoUq: uniqueIndex('erp_document_headers_doc_no_uq').on(t.docNo),
    docTypeDateIdx: index('erp_document_headers_type_date_idx').on(t.docType, t.docDate),
    statusIdx: index('erp_document_headers_status_idx').on(t.status),
    workshopIdx: index('erp_document_headers_workshop_idx').on(t.workshopId).where(sql`${t.workshopId} is not null`),
  }),
);

export const erpDocumentLines = pgTable(
  'erp_document_lines',
  {
    id: uuid('id').primaryKey(),
    headerId: uuid('header_id')
      .notNull()
      .references(() => erpDocumentHeaders.id),
    lineNo: integer('line_no').notNull(),
    partCardId: uuid('part_card_id'),
    nomenclatureId: uuid('nomenclature_id').references(() => erpNomenclature.id),
    qty: integer('qty').notNull().default(0),
    price: bigint('price', { mode: 'number' }),
    payloadJson: text('payload_json'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
  },
  (t) => ({
    headerLineUq: uniqueIndex('erp_document_lines_header_line_uq').on(t.headerId, t.lineNo),
    partIdx: index('erp_document_lines_part_idx').on(t.partCardId),
    nomenclatureIdx: index('erp_document_lines_nomenclature_idx').on(t.nomenclatureId),
  }),
);

export const erpNomenclature = pgTable(
  'erp_nomenclature',
  {
    id: uuid('id').primaryKey(),
    code: text('code').notNull(),
    sku: text('sku'),
    name: text('name').notNull(),
    itemType: text('item_type').notNull().default('material'),
    category: text('category'),
    directoryKind: text('directory_kind'),
    directoryRefId: uuid('directory_ref_id'),
    // B5b-2 (миграция 0170): ссылки перевешены с entities(id) на строгие справочники.
    groupId: uuid('group_id').references(() => directoryNomenclatureGroups.id),
    unitId: uuid('unit_id').references(() => directoryUnits.id),
    barcode: text('barcode'),
    minStock: integer('min_stock'),
    maxStock: integer('max_stock'),
    // B1 (migration 0083): entities → directory_engine_brands.
    defaultBrandId: uuid('default_brand_id').references(() => directoryEngineBrands.id),
    isSerialTracked: boolean('is_serial_tracked').notNull().default(false),
    defaultWarehouseId: text('default_warehouse_id'),
    specJson: text('spec_json'),
    /** Block C of v1.22.0: dedicated column for BOM component type id (migration 0053).
     * Read path during transition: column → spec_json fallback → heuristic.
     * Backfill from spec_json: pnpm -F @matricarmz/backend-api warehouse:migrate-component-type --apply */
    componentTypeId: text('component_type_id'),
    /** Обобщённая позиция (migration 0096): родитель без артикула, эта строка — его вариант. Один уровень. */
    parentNomenclatureId: uuid('parent_nomenclature_id').references((): AnyPgColumn => erpNomenclature.id),
    /**
     * Сертификат позиции (миграция 0127): «свой сертификат» (решение владельца
     * 09.11.2026). Идентификатор группы — вид СИЗ (спецодежда / обувь / защита от
     * механических воздействий): общий для нескольких позиций и РАЗНЫЙ внутри одного
     * набора норм. Живёт на позиции номенклатуры, а не EAV-атрибутом (EAV заморожен).
     */
    certificate: text('certificate'),
    isActive: boolean('is_active').notNull().default(true),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
  },
  (t) => ({
    seqIdx: index('erp_nomenclature_seq_idx').on(t.lastServerSeq),
    // Partial: a soft-deleted row must NOT keep holding its code, otherwise a
    // dedupe-merge (which soft-deletes the loser, leaving two rows that share the
    // pre-merge code) makes a full replayLedgerToDb / cold-rebuild collide on this
    // index. Matches the convention of the other code/identity uniques in this file
    // (directory_workshops_code_uq, warehouse_locations_code_uq, users_username_uq…).
    // Also excludes '' (deep-dedup Ф1, migration 0075): parts without a real article
    // carry an empty code instead of a synthetic DET- placeholder — alive rows share ''.
    codeUq: uniqueIndex('erp_nomenclature_code_uq').on(t.code).where(sql`${t.deletedAt} is null and ${t.code} <> ''`),
    skuUq: uniqueIndex('erp_nomenclature_sku_uq').on(t.sku).where(sql`${t.sku} is not null`),
    itemTypeIdx: index('erp_nomenclature_item_type_idx').on(t.itemType),
    categoryIdx: index('erp_nomenclature_category_idx').on(t.category),
    directoryKindIdx: index('erp_nomenclature_directory_kind_idx').on(t.directoryKind),
    directoryRefIdx: index('erp_nomenclature_directory_ref_idx').on(t.directoryRefId),
    groupIdx: index('erp_nomenclature_group_idx').on(t.groupId),
    defaultBrandIdx: index('erp_nomenclature_default_brand_idx').on(t.defaultBrandId),
    nameIdx: index('erp_nomenclature_name_idx').on(t.name),
    parentIdx: index('erp_nomenclature_parent_idx').on(t.parentNomenclatureId).where(sql`${t.deletedAt} is null`),
    componentTypeIdx: index('erp_nomenclature_component_type_idx')
      .on(t.componentTypeId)
      .where(sql`${t.deletedAt} is null`),
  }),
);

export const erpPlannedIncoming = pgTable(
  'erp_planned_incoming',
  {
    /** Server-side read model for forecast incoming; intentionally not part of client sync tables. */
    id: uuid('id').primaryKey(),
    documentHeaderId: uuid('document_header_id')
      .notNull()
      .references(() => erpDocumentHeaders.id),
    expectedDate: bigint('expected_date', { mode: 'number' }).notNull(),
    warehouseLocationId: uuid('warehouse_location_id').references(() => warehouseLocations.id),
    nomenclatureId: uuid('nomenclature_id')
      .notNull()
      .references(() => erpNomenclature.id),
    qty: integer('qty').notNull().default(0),
    unit: text('unit'),
    sourceType: text('source_type').notNull(),
    sourceRef: text('source_ref'),
    note: text('note'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
  },
  (t) => ({
    docNomenclatureLocationUq: uniqueIndex('erp_planned_incoming_doc_nomenclature_location_uq')
      .on(t.documentHeaderId, t.nomenclatureId, t.warehouseLocationId)
      .where(sql`${t.deletedAt} is null`),
    expectedDateIdx: index('erp_planned_incoming_expected_date_idx').on(t.expectedDate),
    warehouseLocationDateIdx: index('erp_planned_incoming_warehouse_location_date_idx').on(t.warehouseLocationId, t.expectedDate),
    nomenclatureDateIdx: index('erp_planned_incoming_nomenclature_date_idx').on(t.nomenclatureId, t.expectedDate),
    warehouseLocationIdx: index('erp_planned_incoming_warehouse_location_idx').on(t.warehouseLocationId),
  }),
);

export const erpEngineAssemblyBom = pgTable(
  'erp_engine_assembly_bom',
  {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    /** Устарело: раньше привязка к номенклатуре «двигатель»; оставлено для данных до миграции / отладки. */
    engineNomenclatureId: uuid('engine_nomenclature_id').references(() => erpNomenclature.id),
    version: integer('version').notNull().default(1),
    status: text('status').notNull().default('draft'),
    isDefault: boolean('is_default').notNull().default(false),
    defaultVariantKey: text('default_variant_key'),
    executionProfileJson: text('execution_profile_json'),
    notes: text('notes'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    seqIdx: index('erp_engine_assembly_bom_seq_idx').on(t.lastServerSeq),
    statusIdx: index('erp_engine_assembly_bom_status_idx').on(t.status),
  }),
);

/** Связь BOM ↔ марки двигателей (M:N). Один BOM может покрывать несколько марок. */
export const erpEngineAssemblyBomBrandLinks = pgTable(
  'erp_engine_assembly_bom_brand_links',
  {
    id: uuid('id').primaryKey(),
    bomId: uuid('bom_id')
      .notNull()
      .references(() => erpEngineAssemblyBom.id),
    // B1 (migration 0083): brand FKs re-pointed entities → directory_engine_brands.
    engineBrandId: uuid('engine_brand_id')
      .notNull()
      .references(() => directoryEngineBrands.id),
    isPrimary: boolean('is_primary').notNull().default(false),
    isDefaultForBrand: boolean('is_default_for_brand').notNull().default(false),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    seqIdx: index('erp_engine_assembly_bom_brand_links_seq_idx').on(t.lastServerSeq),
    bomBrandUq: uniqueIndex('erp_eabbl_bom_brand_uq')
      .on(t.bomId, t.engineBrandId)
      .where(sql`${t.deletedAt} is null`),
    defaultBrandUq: uniqueIndex('erp_eabbl_default_brand_uq')
      .on(t.engineBrandId)
      .where(sql`${t.isDefaultForBrand} = true and ${t.deletedAt} is null`),
    bomIdx: index('erp_eabbl_bom_idx').on(t.bomId),
    brandIdx: index('erp_eabbl_brand_idx').on(t.engineBrandId),
  }),
);

export const erpEngineAssemblyBomLines = pgTable(
  'erp_engine_assembly_bom_lines',
  {
    id: uuid('id').primaryKey(),
    bomId: uuid('bom_id')
      .notNull()
      .references(() => erpEngineAssemblyBom.id),
    componentNomenclatureId: uuid('component_nomenclature_id')
      .notNull()
      .references(() => erpNomenclature.id),
    componentType: text('component_type').notNull().default('other'),
    qtyPerUnit: integer('qty_per_unit').notNull().default(1),
    variantGroup: text('variant_group'),
    isRequired: boolean('is_required').notNull().default(true),
    priority: integer('priority').notNull().default(100),
    notes: text('notes'),
    /** Группирует строки-варианты в одну позицию спецификации (в рамках bomId + variantGroup). null = позиция-одиночка. */
    positionKey: text('position_key'),
    /** Человекочитаемое имя позиции («Картер верхний»), отдельно от имени детали. */
    positionLabel: text('position_label'),
    /** Основной вариант позиции — идёт в прогноз и сборку. Ровно один true на позицию. */
    isDefaultOption: boolean('is_default_option').notNull().default(true),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    seqIdx: index('erp_engine_assembly_bom_lines_seq_idx').on(t.lastServerSeq),
    bomIdx: index('erp_engine_assembly_bom_lines_bom_idx').on(t.bomId),
    componentIdx: index('erp_engine_assembly_bom_lines_component_idx').on(t.componentNomenclatureId),
    bomVariantComponentUq: uniqueIndex('erp_engine_assembly_bom_lines_variant_component_uq')
      .on(t.bomId, t.variantGroup, t.componentNomenclatureId, t.componentType)
      .where(sql`${t.deletedAt} is null`),
  }),
);

export const repairNormSets = pgTable(
  'repair_norm_sets',
  {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    version: integer('version').notNull().default(1),
    status: text('status').notNull().default('draft'),
    sourceKind: text('source_kind'),
    sourceKey: text('source_key'),
    sourceImportedAt: bigint('source_imported_at', { mode: 'number' }),
    sourceContentHash: text('source_content_hash'),
    notes: text('notes'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
  },
  (t) => ({
    statusIdx: index('repair_norm_sets_status_idx').on(t.status),
    sourceKeyIdx: index('repair_norm_sets_source_key_idx').on(t.sourceKey),
  }),
);

export const repairNormSetBrandLinks = pgTable(
  'repair_norm_set_brand_links',
  {
    id: uuid('id').primaryKey(),
    normSetId: uuid('norm_set_id')
      .notNull()
      .references(() => repairNormSets.id),
    // B1 (migration 0083): entities → directory_engine_brands.
    engineBrandId: uuid('engine_brand_id')
      .notNull()
      .references(() => directoryEngineBrands.id),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
  },
  (t) => ({
    setBrandUq: uniqueIndex('repair_norm_set_brand_uq')
      .on(t.normSetId, t.engineBrandId)
      .where(sql`${t.deletedAt} is null`),
    setIdx: index('repair_norm_set_brand_set_idx').on(t.normSetId),
    brandIdx: index('repair_norm_set_brand_brand_idx').on(t.engineBrandId),
  }),
);

export const repairNormLines = pgTable(
  'repair_norm_lines',
  {
    id: uuid('id').primaryKey(),
    normSetId: uuid('norm_set_id')
      .notNull()
      .references(() => repairNormSets.id),
    nomenclatureId: uuid('nomenclature_id')
      .notNull()
      .references(() => erpNomenclature.id),
    qtyPerEngine: numeric('qty_per_engine', { precision: 14, scale: 4 }).notNull(),
    replacementPercent: numeric('replacement_percent', { precision: 7, scale: 4 }).notNull(),
    groupName: text('group_name'),
    sourceRowKey: text('source_row_key'),
    sourceMetaJson: text('source_meta_json'),
    position: integer('position').notNull().default(0),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
  },
  (t) => ({
    setIdx: index('repair_norm_lines_set_idx').on(t.normSetId),
    nomenclatureIdx: index('repair_norm_lines_nomenclature_idx').on(t.nomenclatureId),
    setSourceRowUq: uniqueIndex('repair_norm_lines_set_source_row_uq')
      .on(t.normSetId, t.sourceRowKey)
      .where(sql`${t.deletedAt} is null and ${t.sourceRowKey} is not null`),
  }),
);

export const erpEngineInstances = pgTable(
  'erp_engine_instances',
  {
    id: uuid('id').primaryKey(),
    nomenclatureId: uuid('nomenclature_id')
      .notNull()
      .references(() => erpNomenclature.id),
    serialNumber: text('serial_number').notNull(),
    contractId: uuid('contract_id').references(() => erpContracts.id),
    contractSectionNumber: text('contract_section_number'),
    currentStatus: text('current_status').notNull().default('in_stock'),
    warehouseLocationId: uuid('warehouse_location_id').references(() => warehouseLocations.id),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    seqIdx: index('erp_engine_instances_seq_idx').on(t.lastServerSeq),
    nomenclatureSerialUq: uniqueIndex('erp_engine_instances_nomenclature_serial_uq')
      .on(t.nomenclatureId, t.serialNumber)
      .where(sql`${t.deletedAt} is null`),
    serialIdx: index('erp_engine_instances_serial_idx').on(t.serialNumber),
    contractIdx: index('erp_engine_instances_contract_idx').on(t.contractId),
    contractSectionIdx: index('erp_engine_instances_contract_section_idx').on(t.contractSectionNumber),
    warehouseLocationIdx: index('erp_engine_instances_warehouse_location_idx').on(t.warehouseLocationId),
    statusIdx: index('erp_engine_instances_status_idx').on(t.currentStatus),
  }),
);

export const erpRegStockBalance = pgTable(
  'erp_reg_stock_balance',
  {
    id: uuid('id').primaryKey(),
    nomenclatureId: uuid('nomenclature_id').references(() => erpNomenclature.id),
    partCardId: uuid('part_card_id'),
    warehouseLocationId: uuid('warehouse_location_id').references(() => warehouseLocations.id),
    qty: integer('qty').notNull().default(0),
    reservedQty: integer('reserved_qty').notNull().default(0),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (t) => ({
    partLocationUq: uniqueIndex('erp_reg_stock_balance_part_location_uq').on(t.partCardId, t.warehouseLocationId).where(sql`${t.partCardId} is not null`),
    nomenclatureLocationUq: uniqueIndex('erp_reg_stock_balance_nomenclature_location_uq')
      .on(t.nomenclatureId, t.warehouseLocationId)
      .where(sql`${t.nomenclatureId} is not null`),
    warehouseLocationIdx: index('erp_reg_stock_balance_warehouse_location_idx').on(t.warehouseLocationId),
  }),
);

export const erpStockReservations = pgTable(
  'erp_stock_reservations',
  {
    id: uuid('id').primaryKey(),
    documentHeaderId: uuid('document_header_id').notNull().references(() => erpDocumentHeaders.id),
    documentLineId: uuid('document_line_id').notNull().references(() => erpDocumentLines.id),
    nomenclatureId: uuid('nomenclature_id').notNull().references(() => erpNomenclature.id),
    warehouseLocationId: uuid('warehouse_location_id').notNull().references(() => warehouseLocations.id),
    qty: integer('qty').notNull(),
    status: text('status').notNull().default('active'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    releasedAt: bigint('released_at', { mode: 'number' }),
    consumedAt: bigint('consumed_at', { mode: 'number' }),
  },
  (t) => ({
    activeDocumentLineUq: uniqueIndex('erp_stock_reservations_active_doc_line_uq')
      .on(t.documentHeaderId, t.documentLineId)
      .where(sql`${t.status} = 'active'`),
    documentIdx: index('erp_stock_reservations_document_idx').on(t.documentHeaderId),
    balanceKeyIdx: index('erp_stock_reservations_balance_key_idx').on(t.nomenclatureId, t.warehouseLocationId),
  }),
);

export const assemblyShortageApprovals = pgTable(
  'assembly_shortage_approvals',
  {
    id: uuid('id').primaryKey(),
    operationId: uuid('operation_id').notNull().references(() => operations.id),
    materialHash: text('material_hash').notNull(),
    shortageJson: text('shortage_json').notNull(),
    status: text('status').notNull().default('requested'),
    requestReason: text('request_reason').notNull(),
    requestedBy: uuid('requested_by').notNull(),
    requestedAt: bigint('requested_at', { mode: 'number' }).notNull(),
    decidedBy: uuid('decided_by'),
    decidedAt: bigint('decided_at', { mode: 'number' }),
    decisionReason: text('decision_reason'),
    invalidatedAt: bigint('invalidated_at', { mode: 'number' }),
  },
  (t) => ({
    operationIdx: index('assembly_shortage_approvals_operation_idx').on(t.operationId, t.requestedAt),
    activeOperationUq: uniqueIndex('assembly_shortage_approvals_active_operation_uq')
      .on(t.operationId)
      .where(sql`${t.status} in ('requested', 'approved')`),
  }),
);

export const defectConductedVersions = pgTable(
  'defect_conducted_versions',
  {
    id: uuid('id').primaryKey(),
    engineId: uuid('engine_id').notNull().references(() => entities.id),
    version: integer('version').notNull(),
    operationId: uuid('operation_id').notNull(),
    draftRevision: text('draft_revision').notNull(),
    snapshotHash: text('snapshot_hash').notNull(),
    snapshotJson: text('snapshot_json').notNull(),
    documentHeaderId: uuid('document_header_id').references(() => erpDocumentHeaders.id),
    status: text('status').notNull().default('active'),
    replacesVersionId: uuid('replaces_version_id'),
    conductedBy: uuid('conducted_by').notNull(),
    conductedAt: bigint('conducted_at', { mode: 'number' }).notNull(),
    reversedAt: bigint('reversed_at', { mode: 'number' }),
  },
  (t) => ({
    operationUq: uniqueIndex('defect_conducted_versions_operation_uq').on(t.operationId),
    engineVersionUq: uniqueIndex('defect_conducted_versions_engine_version_uq').on(t.engineId, t.version),
    activeEngineUq: uniqueIndex('defect_conducted_versions_active_engine_uq').on(t.engineId).where(sql`${t.status} = 'active'`),
  }),
);

export const defectPartInstances = pgTable(
  'defect_part_instances',
  {
    id: uuid('id').primaryKey(),
    nomenclatureId: uuid('nomenclature_id').notNull().references(() => erpNomenclature.id),
    serialNormalized: text('serial_normalized').notNull(),
    serialDisplay: text('serial_display').notNull(),
    sourceEngineId: uuid('source_engine_id').notNull().references(() => entities.id),
    currentLocationId: uuid('current_location_id').references(() => warehouseLocations.id),
    currentStatus: text('current_status').notNull(),
    currentVersionId: uuid('current_version_id').notNull().references(() => defectConductedVersions.id),
    reservedDocumentId: uuid('reserved_document_id').references(() => erpDocumentHeaders.id),
    reservedAt: bigint('reserved_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (t) => ({
    nomenclatureSerialUq: uniqueIndex('defect_part_instances_nom_serial_uq').on(t.nomenclatureId, t.serialNormalized),
    engineIdx: index('defect_part_instances_engine_idx').on(t.sourceEngineId),
    locationIdx: index('defect_part_instances_location_idx').on(t.currentLocationId),
    reservedDocumentIdx: index('defect_part_instances_reserved_document_idx')
      .on(t.reservedDocumentId)
      .where(sql`${t.reservedDocumentId} is not null`),
  }),
);

export const defectPartEvents = pgTable(
  'defect_part_events',
  {
    id: uuid('id').primaryKey(),
    engineId: uuid('engine_id').notNull().references(() => entities.id),
    conductedVersionId: uuid('conducted_version_id').notNull().references(() => defectConductedVersions.id),
    sourceLineId: text('source_line_id').notNull(),
    nomenclatureId: uuid('nomenclature_id').notNull().references(() => erpNomenclature.id),
    instanceId: uuid('instance_id').references(() => defectPartInstances.id),
    eventType: text('event_type').notNull(),
    qty: integer('qty').notNull(),
    payloadJson: text('payload_json'),
    occurredAt: bigint('occurred_at', { mode: 'number' }).notNull(),
    occurredBy: uuid('occurred_by').notNull(),
  },
  (t) => ({
    engineTimeIdx: index('defect_part_events_engine_time_idx').on(t.engineId, t.occurredAt),
    versionIdx: index('defect_part_events_version_idx').on(t.conductedVersionId),
    instanceIdx: index('defect_part_events_instance_idx').on(t.instanceId).where(sql`${t.instanceId} is not null`),
  }),
);

export const erpRegStockMovements = pgTable(
  'erp_reg_stock_movements',
  {
    id: uuid('id').primaryKey(),
    nomenclatureId: uuid('nomenclature_id')
      .notNull()
      .references(() => erpNomenclature.id),
    warehouseLocationId: uuid('warehouse_location_id').references(() => warehouseLocations.id),
    documentHeaderId: uuid('document_header_id').references(() => erpDocumentHeaders.id),
    movementType: text('movement_type').notNull(),
    qty: integer('qty').notNull().default(0),
    direction: text('direction').notNull(),
    engineId: uuid('engine_id').references(() => entities.id),
    counterpartyId: uuid('counterparty_id').references(() => erpCounterparties.id),
    /**
     * Договор, по которому позиция пришла на склад (промт КАРМАНА #877, п.11).
     *
     * null — движение вне договора (приход от поставщика, выпуск, разборка).
     * Не null — движение прихода по договору или списания позиции, пришедшей по договору.
     * Ссылка намеренно без FK: договор — зеркало EAV, и мягкое удаление строки не должно
     * ломать историю движений.
     */
    contractId: uuid('contract_id'),
    reason: text('reason'),
    performedAt: bigint('performed_at', { mode: 'number' }).notNull(),
    performedBy: text('performed_by'),
    prevHash: text('prev_hash'),
    selfHash: text('self_hash'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (t) => ({
    nomenclatureLocationIdx: index('erp_reg_stock_movements_nomenclature_warehouse_location_idx').on(t.nomenclatureId, t.warehouseLocationId),
    headerIdx: index('erp_reg_stock_movements_header_idx').on(t.documentHeaderId),
    performedAtIdx: index('erp_reg_stock_movements_performed_at_idx').on(t.performedAt),
    engineIdx: index('erp_reg_stock_movements_engine_idx').on(t.engineId).where(sql`${t.engineId} is not null`),
    warehouseLocationIdx: index('erp_reg_stock_movements_warehouse_location_idx').on(t.warehouseLocationId),
    contractIdx: index('erp_reg_stock_movements_contract_idx').on(t.contractId).where(sql`${t.contractId} is not null`),
  }),
);

// erp_reg_part_usage removed (migration 0060): dead part-card register, 0 rows on prod.

// erp_reg_contract_settlement / erp_reg_employee_access removed (migration 0082, B0):
// dead /erp prototype registers, 0 rows on prod (measured 2026-08-18).

export const erpJournalDocuments = pgTable(
  'erp_journal_documents',
  {
    id: uuid('id').primaryKey(),
    documentHeaderId: uuid('document_header_id')
      .notNull()
      .references(() => erpDocumentHeaders.id),
    eventType: text('event_type').notNull(),
    eventPayloadJson: text('event_payload_json'),
    eventAt: bigint('event_at', { mode: 'number' }).notNull(),
  },
  (t) => ({
    headerEventAtIdx: index('erp_journal_documents_header_event_at_idx').on(t.documentHeaderId, t.eventAt),
    eventAtIdx: index('erp_journal_documents_event_at_idx').on(t.eventAt),
  }),
);

export const servicePriceOrders = pgTable(
  'service_price_orders',
  {
    id: uuid('id').primaryKey(),
    orderNumber: text('order_number').notNull(),
    orderDate: bigint('order_date', { mode: 'number' }).notNull(),
    title: text('title').notNull(),
    notes: text('notes'),
    documentLink: text('document_link'),
    issuedByEmployeeId: uuid('issued_by_employee_id'),
    effectiveFrom: bigint('effective_from', { mode: 'number' }).notNull(),
    status: text('status').notNull().default('active'),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
  },
  (t) => ({
    orderNumberUq: uniqueIndex('service_price_orders_number_uq').on(t.orderNumber).where(sql`${t.deletedAt} is null`),
    effectiveFromIdx: index('service_price_orders_effective_from_idx').on(t.effectiveFrom),
  }),
);

export const servicePriceHistory = pgTable(
  'service_price_history',
  {
    id: uuid('id').primaryKey(),
    // Ключ строки приказа — id карточки услуги. `nomenclature_id` остаётся у строк,
    // созданных до перехода (B5a-2 2b-2): номенклатура услуг с карточками не связана.
    nomenclatureId: uuid('nomenclature_id').references(() => erpNomenclature.id),
    serviceId: uuid('service_id').references(() => directoryServices.id),
    orderId: uuid('order_id')
      .notNull()
      .references(() => servicePriceOrders.id),
    price: integer('price').notNull(),
    priceCurrency: text('price_currency').notNull().default('RUB'),
    effectiveFrom: bigint('effective_from', { mode: 'number' }).notNull(),
    notes: text('notes'),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
  },
  (t) => ({
    nomenclatureEffectiveIdx: index('service_price_history_nomenclature_effective_idx').on(t.nomenclatureId, t.effectiveFrom),
    serviceEffectiveIdx: index('service_price_history_service_effective_idx').on(t.serviceId, t.effectiveFrom),
    orderIdx: index('service_price_history_order_idx').on(t.orderId),
    uniqueNomOrder: uniqueIndex('service_price_history_nomenclature_order_uq')
      .on(t.nomenclatureId, t.orderId)
      .where(sql`${t.deletedAt} is null`),
    uniqueServiceOrder: uniqueIndex('service_price_history_service_order_uq')
      .on(t.serviceId, t.orderId)
      .where(sql`${t.deletedAt} is null and ${t.serviceId} is not null`),
  }),
);

export const updatePeers = pgTable(
  'update_peers',
  {
    kind: text('kind').notNull(),
    scope: text('scope').notNull(),
    ip: text('ip').notNull(),
    port: integer('port').notNull(),
    lastSeenAt: bigint('last_seen_at', { mode: 'number' }).notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.kind, t.scope, t.ip, t.port] }),
    lookupIdx: index('update_peers_lookup_idx').on(t.kind, t.scope, t.lastSeenAt),
  }),
);

// ============================================================================
// B3/R1 (миграция 0086) — аккаунты, креды, доступы, настройки.
// Источник правды пока в EAV, эти таблицы держатся триггерами (см. 0086).
// Читатели переезжают на них в R2, sync-контракт — в R3.
// ============================================================================

/** Каталог-якорь разделов доступа. Мета (titleRu/menuTabs) живёт в shared-коде. */
export const accessSections = pgTable('access_sections', {
  id: text('id').primaryKey(),
});

/** Аккаунты: строка ⟺ логин. Карточка сотрудника без логина строки здесь НЕ имеет. */
// Список деталей двигателя построчно (план docs/plans/engine-inventory-lines-2026-09.md).
// Родитель — лист operations(operation_type='engine_inventory'); engine_entity_id дублируется
// ради фильтра по двигателю без join. part_id без FK сознательно: legacy-строки ссылаются
// на детали разных эпох справочника (entities до Phase 3, directory_parts/erp_nomenclature после).
export const erpEngineInventoryLines = pgTable(
  'erp_engine_inventory_lines',
  {
    id: uuid('id').primaryKey(),
    operationId: uuid('operation_id')
      .notNull()
      .references(() => operations.id),
    engineEntityId: uuid('engine_entity_id')
      .notNull()
      .references(() => entities.id),
    lineKey: text('line_key').notNull(),
    sortOrder: integer('sort_order').notNull(),
    partId: text('part_id'),
    brandManaged: boolean('brand_managed').notNull().default(false),
    partName: text('part_name').notNull().default(''),
    assemblyUnitNumber: text('assembly_unit_number').notNull().default(''),
    partNumber: text('part_number').notNull().default(''),
    stampedNumber: text('stamped_number').notNull().default(''),
    bomVariantGroup: text('bom_variant_group'),
    quantity: integer('quantity').notNull().default(0),
    present: boolean('present').notNull().default(false),
    actualQty: integer('actual_qty').notNull().default(0),
    repairableQty: integer('repairable_qty').notNull().default(0),
    scrapQty: integer('scrap_qty').notNull().default(0),
    replaceQty: integer('replace_qty').notNull().default(0),
    replenishmentBranch: text('replenishment_branch'),
    scrapReason: text('scrap_reason').notNull().default(''),
    inCompletenessAct: boolean('in_completeness_act'),
    inDefectAct: boolean('in_defect_act'),
    inCompletenessActOverride: boolean('in_completeness_act_override'),
    inDefectActOverride: boolean('in_defect_act_override'),
    // «Свой номер» (22.09.2026) — эффективное значение строки и операторский per-engine override.
    // nullable, как и флаги актов: NULL = legacy-строка без флага.
    hasOwnNumber: boolean('has_own_number'),
    hasOwnNumberOverride: boolean('has_own_number_override'),
    selected: boolean('selected').notNull().default(false),
    photosJson: text('photos_json'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
  },
  (t) => ({
    operationOrderIdx: index('erp_engine_inventory_lines_operation_order_idx').on(t.operationId, t.sortOrder),
    operationKeyIdx: index('erp_engine_inventory_lines_operation_key_idx').on(t.operationId, t.lineKey),
    engineIdx: index('erp_engine_inventory_lines_engine_idx').on(t.engineEntityId),
    partIdx: index('erp_engine_inventory_lines_part_idx').on(t.partId),
    seqIdx: index('erp_engine_inventory_lines_seq_idx').on(t.lastServerSeq),
  }),
);

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey(),
    login: text('login').notNull(),
    systemRole: text('system_role').notNull(),
    accessEnabled: boolean('access_enabled').notNull().default(false),
    deleteRequestedAt: bigint('delete_requested_at', { mode: 'number' }),
    deleteRequestedBy: uuid('delete_requested_by'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    // Логин освобождается при отзыве аккаунта — unique только среди живых (M12).
    loginLiveUq: uniqueIndex('users_login_live_uq')
      .on(t.login)
      .where(sql`${t.deletedAt} is null`),
    seqIdx: index('users_seq_idx').on(t.lastServerSeq),
    roleIdx: index('users_role_idx').on(t.systemRole),
  }),
);

/** Секрет отделён структурно: таблицы нет в sync-контракте — это её свойство, не фильтр. */
export const userCredentials = pgTable('user_credentials', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  passwordHash: text('password_hash').notNull(),
  createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
});

/** Доступы по разделам — junction вместо JSON. Снятие раздела = soft-delete строки. */
export const userSectionAccess = pgTable(
  'user_section_access',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    sectionId: text('section_id')
      .notNull()
      .references(() => accessSections.id),
    level: text('level').notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    // ПОЛНЫЙ unique, не частичный: снятый раздел оживает той же строкой.
    pairUq: uniqueIndex('user_section_access_pair_uq').on(t.userId, t.sectionId),
    userIdx: index('user_section_access_user_idx').on(t.userId),
    seqIdx: index('user_section_access_seq_idx').on(t.lastServerSeq),
  }),
);

/** Дом изгнанных serverOnly-EAV. Не канон и НЕ синкается. */
export const userSettings = pgTable('user_settings', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  uiSettings: jsonb('ui_settings'),
  uiProfile: jsonb('ui_profile'),
  loggingEnabled: boolean('logging_enabled'),
  loggingMode: text('logging_mode'),
  createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
});

/** Кладовщик (СИЗ), MVP: нормы выдачи, личные карточки, факты выдачи. Миграция 0107.
 * Фаза 2: условия норм (пол/сезон/дежурные), отпуска, группы, коллективная выдача. Миграция 0110.
 * Приказ о СИЗ: профессии с пунктами приложений, «приказные» строки норм, личная карточка
 * по форме приложения №3, шаблоны печатных форм. Миграция 0117. */
export const ppeOccupationRef = pgTable(
  'ppe_occupation_ref',
  {
    id: uuid('id').primaryKey(),
    code: text('code').notNull(),
    postTitle: text('post_title').notNull(),
    tonKind: text('ton_kind').notNull().default('ton'),
    tonLabel: text('ton_label'),
    tonYear: integer('ton_year'),
    departmentId: uuid('department_id'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    codeUq: uniqueIndex('ppe_occupation_ref_code_uq').on(t.code).where(sql`${t.deletedAt} is null`),
    postIdx: index('ppe_occupation_ref_post_idx').on(t.postTitle),
  }),
);

/** «Приказная» строка нормы: наименование СИЗ по приказу, количество, единица, форма срока.
 * Ссылка на позицию номенклатуры — ключ подстановки: привязал позицию один раз, и карточка
 * сама подставляет наименование, единицу, количество и пункт приложения. */
export const ppeNormLineSpecs = pgTable(
  'ppe_norm_line_specs',
  {
    id: uuid('id').primaryKey(),
    occupationId: uuid('occupation_id')
      .notNull()
      .references(() => ppeOccupationRef.id),
    name: text('name').notNull(),
    ppeType: text('ppe_type'),
    qty: integer('qty').notNull().default(1),
    unit: text('unit').notNull().default('шт.'),
    wearKind: text('wear_kind').notNull().default('months'),
    wearMonths: integer('wear_months'),
    sortOrder: integer('sort_order').notNull().default(0),
    sourceRef: text('source_ref'),
    /** Источник строки приказа: 'ton' — ЕТН 767н, 'order766' — приказ 766н Прил.4. */
    sourceKind: text('source_kind').notNull().default('ton'),
    /** Подпись источника для печати: «Пункт № 1511», «№ 766н Прил.4». */
    sourceLabel: text('source_label'),
    nomenclatureId: uuid('nomenclature_id').references(() => erpNomenclature.id),
    /**
     * Торговое наименование позиции набора — из должностной карточки выдачи
     * («Костюм МОТОР»). Решение владельца 16.11.2026: своя номенклатура на позицию;
     * между наборами наименование может совпадать (вещь одна и та же).
     */
    tradeName: text('trade_name'),
    /**
     * Сертификат позиции набора. Решение владельца 16.11.2026: сертификат живёт
     * у позиции, а не у номенклатуры — один и тот же товар по разным профессиям
     * имеет разные сертификаты. Внутри набора — разный.
     */
    certificate: text('certificate'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    occupationIdx: index('ppe_norm_line_specs_occupation_idx').on(t.occupationId),
    nomenclatureIdx: index('ppe_norm_line_specs_nomenclature_idx').on(t.nomenclatureId),
  }),
);

export const ppeNormSets = pgTable(
  'ppe_norm_sets',
  {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    postTitle: text('post_title'),
    departmentId: uuid('department_id'),
    gender: text('gender'),
    season: text('season'),
    isDuty: boolean('is_duty').notNull().default(false),
    occupationId: uuid('occupation_id').references(() => ppeOccupationRef.id),
    sourceKind: text('source_kind'),
    sourceLabel: text('source_label'),
    /**
     * Вид набора: 'workwear' — спецодежда, 'soap' — мыло (промты КАРМАНА #21/#26).
     * Наборы разных видов не смешиваются: у мыла своя норма, своя выдача и свой журнал,
     * а набор из карточки заводится без правки приказа.
     */
    kind: text('kind').notNull().default('workwear'),
    validFrom: bigint('valid_from', { mode: 'number' }).notNull(),
    validTo: bigint('valid_to', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    postGenderSeasonIdx: index('ppe_norm_sets_post_gender_season_idx').on(t.postTitle, t.gender, t.season, t.validFrom),
    departmentIdx: index('ppe_norm_sets_department_idx').on(t.departmentId),
    occupationIdx: index('ppe_norm_sets_occupation_idx').on(t.occupationId),
  }),
);

export const ppeNormLines = pgTable(
  'ppe_norm_lines',
  {
    id: uuid('id').primaryKey(),
    normSetId: uuid('norm_set_id')
      .notNull()
      .references(() => ppeNormSets.id),
    nomenclatureId: uuid('nomenclature_id')
      .notNull()
      .references(() => erpNomenclature.id),
    qty: integer('qty').notNull(),
    wearMonths: integer('wear_months'),
    specId: uuid('spec_id').references(() => ppeNormLineSpecs.id),
    unit: text('unit'),
    wearKind: text('wear_kind').notNull().default('months'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    setNomenclatureUq: uniqueIndex('ppe_norm_lines_set_nomenclature_uq')
      .on(t.normSetId, t.nomenclatureId)
      .where(sql`${t.deletedAt} is null`),
    setIdx: index('ppe_norm_lines_set_idx').on(t.normSetId),
    nomenclatureIdx: index('ppe_norm_lines_nomenclature_idx').on(t.nomenclatureId),
    specIdx: index('ppe_norm_lines_spec_idx').on(t.specId),
  }),
);

/** Личная карточка СИЗ по форме приложения №3. Не путать с `ppe_issue_cards` — карточкой выдачи.
 * Реквизиты — снимок на момент выдачи (приказ п. 12): ФИО и должность фиксируются так,
 * как они были, даже если карточка сотрудника изменится задним числом. */
export const ppeEmployeeCards = pgTable(
  'ppe_employee_cards',
  {
    id: uuid('id').primaryKey(),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => erpEmployeeCards.id),
    fullName: text('full_name'),
    /** Фамилия, имя и отчество — раздельно: форма приложения №3 требует три поля. */
    lastName: text('last_name'),
    firstName: text('first_name'),
    middleName: text('middle_name'),
    personnelNo: text('personnel_no'),
    departmentId: uuid('department_id'),
    /** Название подразделения и должность — снимок на момент (форма приложения №3). */
    departmentName: text('department_name'),
    postTitle: text('post_title'),
    occupationId: uuid('occupation_id').references(() => ppeOccupationRef.id),
    gender: text('gender'),
    height: text('height'),
    sizeClothes: text('size_clothes'),
    sizeShoes: text('size_shoes'),
    sizeGloves: text('size_gloves'),
    sizeHeadgear: text('size_headgear'),
    sizeRespirator: text('size_respirator'),
    sizeOd: text('size_od'),
    sizeHands: text('size_hands'),
    hireDate: bigint('hire_date', { mode: 'number' }),
    positionChangedDate: bigint('position_changed_date', { mode: 'number' }),
    occupationNotes: text('occupation_notes'),
    issuedBy: text('issued_by'),
    preparedBy: text('prepared_by'),
    preparedAt: bigint('prepared_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    employeeUq: uniqueIndex('ppe_employee_cards_employee_uq').on(t.employeeId).where(sql`${t.deletedAt} is null`),
    occupationIdx: index('ppe_employee_cards_occupation_idx').on(t.occupationId),
  }),
);

/** Шаблон печатной формы: секции и колонки (включить/отключить), примечание к шапке и
 * подписи в подвале. Раньше набор колонок жил в localStorage клиента и не переезжал
 * между машинами — теперь он в БД и доступен кладовщику с любой машины. */
export const ppePrintTemplates = pgTable(
  'ppe_print_templates',
  {
    id: uuid('id').primaryKey(),
    ownerId: text('owner_id').notNull().default('shared'),
    formKey: text('form_key').notNull(),
    name: text('name').notNull(),
    layoutJson: text('layout_json').notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    updatedBy: text('updated_by'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    ownerFormNameUq: uniqueIndex('ppe_print_templates_owner_form_name_uq')
      .on(t.ownerId, t.formKey, t.name)
      .where(sql`${t.deletedAt} is null`),
    formIdx: index('ppe_print_templates_form_idx').on(t.formKey),
  }),
);

export const ppeIssueCards = pgTable(
  'ppe_issue_cards',
  {
    id: uuid('id').primaryKey(),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => erpEmployeeCards.id),
    /**
     * Вид карточки выдачи: 'workwear' — спецодежда, 'soap' — мыло (промты КАРМАНА
     * #21/#26: «отдельная карточка на мыло, выдаётся отдельно от карточки по спецодежде»).
     * Открытая карточка — одна на вид: у сотрудника их может быть две.
     */
    kind: text('kind').notNull().default('workwear'),
    openedAt: bigint('opened_at', { mode: 'number' }).notNull(),
    closedAt: bigint('closed_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    employeeOpenUq: uniqueIndex('ppe_issue_cards_employee_kind_open_uq')
      .on(t.employeeId, t.kind)
      .where(sql`${t.closedAt} is null and ${t.deletedAt} is null`),
    employeeIdx: index('ppe_issue_cards_employee_idx').on(t.employeeId),
  }),
);

export const ppeCardNorms = pgTable(
  'ppe_card_norms',
  {
    id: uuid('id').primaryKey(),
    cardId: uuid('card_id')
      .notNull()
      .references(() => ppeIssueCards.id),
    normSetId: uuid('norm_set_id')
      .notNull()
      .references(() => ppeNormSets.id),
    assignedAt: bigint('assigned_at', { mode: 'number' }).notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    cardSetUq: uniqueIndex('ppe_card_norms_card_set_uq')
      .on(t.cardId, t.normSetId)
      .where(sql`${t.deletedAt} is null`),
    cardIdx: index('ppe_card_norms_card_idx').on(t.cardId),
  }),
);

export const ppeIssueEntries = pgTable(
  'ppe_issue_entries',
  {
    id: uuid('id').primaryKey(),
    cardId: uuid('card_id')
      .notNull()
      .references(() => ppeIssueCards.id),
    nomenclatureId: uuid('nomenclature_id')
      .notNull()
      .references(() => erpNomenclature.id),
    qty: integer('qty').notNull(),
    issuedAt: bigint('issued_at', { mode: 'number' }).notNull(),
    documentId: uuid('document_id').references(() => erpDocumentHeaders.id),
    // Возврат СИЗ (миграция 0126): кладовщик отмечает «получил обратно» — отработал
    // меньше года или уволился. Состояние самой строки выдачи, а не новая таблица:
    // факт возврата относится к конкретной выданной вещи. returned_by — логин
    // принявшего (клиент по правилу AGENTS.md показывает логин + ФИО), wear_percent —
    // процент износа (значение вносит кладовщик; правило пересчёта не выводится без
    // карточки СИЗ от владельца).
    returnedAt: bigint('returned_at', { mode: 'number' }),
    returnedBy: text('returned_by'),
    wearPercent: integer('wear_percent'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    cardIdx: index('ppe_issue_entries_card_idx').on(t.cardId, t.issuedAt),
    nomenclatureIdx: index('ppe_issue_entries_nomenclature_idx').on(t.nomenclatureId, t.issuedAt),
    documentIdx: index('ppe_issue_entries_document_idx').on(t.documentId),
  }),
);

/** Кладовщик (СИЗ), фаза 2: отпуска (строгая таблица — по ним идёт расчёт),
 * группы (поперечные подразделениям), коллективная выдача. Миграция 0110. */
export const ppeAbsences = pgTable(
  'ppe_absences',
  {
    id: uuid('id').primaryKey(),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => erpEmployeeCards.id),
    fromMs: bigint('from_ms', { mode: 'number' }).notNull(),
    toMs: bigint('to_ms', { mode: 'number' }).notNull(),
    kind: text('kind').notNull().default('vacation'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    employeeFromIdx: index('ppe_absences_employee_from_idx').on(t.employeeId, t.fromMs),
  }),
);

export const ppeGroups = pgTable('ppe_groups', {
  id: uuid('id').primaryKey(),
  name: text('name').notNull(),
  createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  deletedAt: bigint('deleted_at', { mode: 'number' }),
  syncStatus: text('sync_status').notNull().default('synced'),
  lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
});

export const ppeGroupMembers = pgTable(
  'ppe_group_members',
  {
    id: uuid('id').primaryKey(),
    groupId: uuid('group_id')
      .notNull()
      .references(() => ppeGroups.id),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => erpEmployeeCards.id),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    groupEmployeeUq: uniqueIndex('ppe_group_members_group_employee_uq')
      .on(t.groupId, t.employeeId)
      .where(sql`${t.deletedAt} is null`),
    groupIdx: index('ppe_group_members_group_idx').on(t.groupId),
  }),
);

export const ppeGroupNorms = pgTable(
  'ppe_group_norms',
  {
    id: uuid('id').primaryKey(),
    groupId: uuid('group_id')
      .notNull()
      .references(() => ppeGroups.id),
    normSetId: uuid('norm_set_id')
      .notNull()
      .references(() => ppeNormSets.id),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    groupSetUq: uniqueIndex('ppe_group_norms_group_set_uq')
      .on(t.groupId, t.normSetId)
      .where(sql`${t.deletedAt} is null`),
    groupIdx: index('ppe_group_norms_group_idx').on(t.groupId),
  }),
);

export const ppeCollectives = pgTable(
  'ppe_collectives',
  {
    id: uuid('id').primaryKey(),
    departmentId: uuid('department_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    documentId: uuid('document_id'),
    distributedAt: bigint('distributed_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    departmentIdx: index('ppe_collectives_department_idx').on(t.departmentId),
  }),
);

export const ppeCollectiveLines = pgTable(
  'ppe_collective_lines',
  {
    id: uuid('id').primaryKey(),
    collectiveId: uuid('collective_id')
      .notNull()
      .references(() => ppeCollectives.id),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => erpEmployeeCards.id),
    nomenclatureId: uuid('nomenclature_id')
      .notNull()
      .references(() => erpNomenclature.id),
    qty: integer('qty').notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    collectiveIdx: index('ppe_collective_lines_collective_idx').on(t.collectiveId),
  }),
);

/** Умолчания подписей (PR-5): ключ поля подписи → сотрудник. Миграция 0108. */
export const signatureDefaults = pgTable(
  'signature_defaults',
  {
    id: uuid('id').primaryKey(),
    fieldKey: text('field_key').notNull(),
    employeeId: uuid('employee_id'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    fieldKeyUq: uniqueIndex('signature_defaults_field_key_uq')
      .on(t.fieldKey)
      .where(sql`${t.deletedAt} is null`),
    employeeIdx: index('signature_defaults_employee_idx').on(t.employeeId),
  }),
);

/**
 * Производственная программа (ПП): шапка плана производства и его строки.
 * Миграция 0124. Ведёт серверная дверь (`productionProgramService`), клиент читает
 * реплику (server-write / pull-only — см. `shared/domain/ledgerAuthz`).
 */
export const erpProductionPrograms = pgTable(
  'erp_production_programs',
  {
    id: uuid('id').primaryKey(),
    /** Начало периода плана (мс) — как в Word-форме «01.11-15.11». */
    periodStart: bigint('period_start', { mode: 'number' }).notNull(),
    periodEnd: bigint('period_end', { mode: 'number' }).notNull(),
    /** Цех: «Цех № 1» из образца. Это СНИМОК имени цеха — ради печати и выгрузки. */
    shop: text('shop').notNull(),
    /**
     * Цех программы по id справочника `directory_workshops`.
     *
     * Связь живёт здесь, а не в тексте: по тексту искать, фильтровать и считать
     * статистику по цехам нельзя (владелец 24.11.2026). `shop` рядом остаётся
     * снимком имени — на печати он идёт как в образце («Цех № 1»), даже если цех
     * переименуют.
     *
     * null — программа заведена до появления связи (или цех в справочнике не
     * найден): такие строки бэкфиллим ТОЛЬКО при однозначном совпадении, неоднозначные
     * не угадываем.
     */
    workshopId: uuid('workshop_id'),
    title: text('title').notNull(),
    /** `draft` — черновик, `approved` — утверждён. */
    status: text('status').notNull().default('draft'),
    /** Слоты подписей (должность + ФИО + сотрудник) JSON-строкой: текстовый DTO-контракт. */
    signatureSlots: text('signature_slots'),
    /**
     * Шаблон подписей, из которого взят состав (промт КАРМАНА #120).
     *
     * ССЫЛКА, а не содержимое: `signature_slots` остаётся трёхзначным
     * (`null` — «оператор не трогал блок», `[]` — «снял всё»), и по этой
     * ссылке видно, что состав пришёл из шаблона, а не правлен руками.
     * null — шаблон не применялся.
     */
    signatureTemplateId: uuid('signature_template_id'),
    /**
     * Фото и документы программы: перечень файлов (JSON-строка со ссылками
     * `FileRef` — id, имя, размер, mime, sha256, дата).
     *
     * Те же ссылки и те же байты, что во вложениях карточек двигателя и
     * договора; здесь — привязка к программе (заказ владельца 04.12.2026).
     * Отдельной таблицы нет: перечень файлов у объекта живёт в самом объекте
     * (у карточек — атрибут EAV, у строгих таблиц — текстовая колонка, как
     * `signature_slots` рядом).
     */
    attachments: text('attachments'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    periodIdx: index('erp_production_programs_period_idx').on(t.periodStart),
    shopIdx: index('erp_production_programs_shop_idx').on(t.shop),
    workshopIdx: index('erp_production_programs_workshop_idx').on(t.workshopId),
    signatureTemplateIdx: index('erp_production_programs_signature_template_idx').on(t.signatureTemplateId),
  }),
);

/**
 * Шаблон подписей производственной программы (промт КАРМАНА #120, план #121).
 *
 * Заказ владельца: доработанный набор подписей должен приходить уже в СЛЕДУЮЩИЕ
 * программы, а не оставаться в одной. Поэтому набор подписей вынесен в
 * справочник-шаблон, а программа помнит, ИЗ КАКОГО шаблона взяла состав
 * (`erp_production_programs.signature_template_id`).
 *
 * Таблица ВНЕ sync-контракта (как `print_templates`): её ведёт только серверная
 * дверь REST, клиент ходит по ней запросом. Иначе шаблон разъехался бы по
 * репликам и «общий для парка» шаблон стал бы набором разных шаблонов.
 *
 * Владелец — `ownerId`: 'shared' — общий для завода шаблон (подставляется в
 * новые программы), иначе id оператора. Личные шаблоны в первый шаг не заводим.
 */
export const productionProgramSignatureTemplates = pgTable(
  'production_program_signature_templates',
  {
    id: uuid('id').primaryKey(),
    /** 'shared' — общий шаблон (виден всему заводу); иначе id оператора-владельца. */
    ownerId: text('owner_id').notNull().default('shared'),
    name: text('name').notNull(),
    /** Состав шаблона: JSON-строка со слотами (тот же контракт, что у программы). */
    slots: text('slots').notNull(),
    /** Шаблон по умолчанию — его подставляют в новые программы. */
    isDefault: boolean('is_default').notNull().default(false),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    updatedBy: text('updated_by'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
  },
  (t) => ({
    ownerNameUq: uniqueIndex('production_program_signature_templates_owner_name_uq')
      .on(t.ownerId, t.name)
      .where(sql`${t.deletedAt} is null`),
  }),
);

/** Строка плана ПП: № п/п, договор (шапка группы), двигатель и состояние строки. */
export const erpProductionProgramRows = pgTable(
  'erp_production_program_rows',
  {
    id: uuid('id').primaryKey(),
    programId: uuid('program_id').notNull(),
    /** № п/п в печатной форме. */
    orderNo: integer('order_no').notNull(),
    contractId: uuid('contract_id'),
    /** Шапка группы: организация + номер договора. */
    groupLabel: text('group_label').notNull(),
    /** Снимок вида договора на момент добавления строки: `military` | `civil` | ''. */
    contractKind: text('contract_kind'),
    engineId: uuid('engine_id'),
    engineMark: text('engine_mark').notNull(),
    engineNumber: text('engine_number').notNull(),
    /**
     * Позиция номенклатуры (деталь) — промт КАРМАНА #876, п.13.
     *
     * null — строка про двигателя (как у всех строк, заведённых до миграции).
     * Не null — строка-деталь: `engine_id` у неё пуст, а наименование детали
     * лежит в `nomenclature_name`.
     *
     * Отдельного поля «вид позиции» нет: вид выводится из наличия
     * `nomenclature_id` (домен `productionProgramItemKind`).
     */
    nomenclatureId: uuid('nomenclature_id'),
    /** Наименование позиции номенклатуры — снимок на момент добавления в план. */
    nomenclatureName: text('nomenclature_name').notNull().default(''),
    /**
     * Карточка изделия — заказ владельца 09.12.2026 (третий вид позиции
     * готовой продукции).
     *
     * null — строка про двигателя (как у всех строк, заведённых до миграции) или
     * про деталь. Не null — строка-изделие: `engine_id` и `nomenclature_id` у неё
     * пуст, а наименование и номер изделия лежат в `product_name`/`product_number`.
     *
     * Отдельного поля «вид позиции» нет: вид выводится из наличия ссылок
     * (домен `productionProgramItemKind`).
     */
    productId: uuid('product_id'),
    /** Наименование изделия — снимок на момент добавления в план. */
    productName: text('product_name').notNull().default(''),
    /** Номер изделия — снимок на момент добавления в план. */
    productNumber: text('product_number').notNull().default(''),
    /** Состояние строки плана: `restoration` | `repairable` | `capital_repair` (в статусы двигателей не пишется). */
    state: text('state'),
    /** Плановая отгрузка (мс) — ставится вручную, факт отгрузки берётся из карточки двигателя. */
    shippingPlanAt: bigint('shipping_plan_at', { mode: 'number' }),
    /** Факторы, влияющие на выполнение плана. */
    factors: text('factors').notNull(),
    note: text('note').notNull(),
    /**
     * Ручная отметка оператора ('attention') — свой фон строки плана.
     *
     * ПРИЗНАК, а не цвет (цвет выводится в домене). На порядок строк не
     * влияет и живёт своей дверью: полная замена набора строк эту колонку не
     * трогает, иначе правка, собранная по устаревшей реплике, затирала бы
     * чужую отметку.
     */
    operatorNote: text('operator_note'),
    /** Пометка переноса строки на следующую половину месяца (подпись периода). */
    carriedFrom: text('carried_from').notNull().default(''),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    programIdx: index('erp_production_program_rows_program_idx').on(t.programId),
    orderUq: uniqueIndex('erp_production_program_rows_order_uq')
      .on(t.programId, t.orderNo)
      .where(sql`${t.deletedAt} is null`),
  }),
);

/**
 * Карточка изделия (продукции) — новая доменная сущность рядом с двигателем
 * (заказ владельца 09.12.2026).
 *
 * ИЗДЕЛИЕ — ЭТО НЕ ДВИГАТЕЛЬ: редуктор или каркас, который заводят на ремонт
 * или изготовление по заказу. Сейчас такие заводят как двигатели, и они попадают
 * в отчёты по двигателям. Здесь — своя карточка, отдельная от `erp_engine_cards`.
 *
 * Почему отдельная таблица, а не признак у карточки двигателя:
 *  · отчёты по двигателям отбирают карточки ПО ТИПУ СУЩНОСТИ
 *    (`electron-app/src/main/services/reports/presets/engines.ts:313-314`), поэтому
 *    изделие в них не попадает по построению — без правок в каждом отчёте;
 *  · EAV под заморожкой (AGENTS.md §EAV) ⇒ новые данные идут в строгие таблицы;
 *  · `id` = `entities.id` карточки типа `product_item` — как у `erp_engine_cards`,
 *    чтобы журнал `operations` (этапы, наряды) работал с изделием без правок
 *    протокола синка.
 *
 * Принадлежность «ремфонд или заказ» ХРАНИТЬ НЕЛЬЗЯ — она выводится из
 * `contractId`: договора нет ⇒ изделие на ремфонде, договор есть ⇒ по заказу
 * (домен `shared/src/domain/productItems.ts`).
 */
export const erpProductCards = pgTable(
  'erp_product_cards',
  {
    id: uuid('id').primaryKey(),
    /** Номер изделия — свой, не путать с заводским номером двигателя. */
    productNumber: text('product_number'),
    /** Наименование изделия («Редуктор Р-100»). */
    productName: text('product_name'),
    /**
     * Вид изделия: `repair` (ремонт по заказу) | `manufacturing` (изготовление).
     * Те же два слова, что у видов нарядов (`shared/src/domain/workOrder.ts`).
     */
    productKind: text('product_kind'),
    /**
     * Позиция номенклатуры изделия — nullable: изделие может быть и без складской
     * позиции (штучная работа по чертежу). Ссылка мягкая, как у `contract_id`
     * в движениях: удаление позиции не должно ломать карточку.
     */
    nomenclatureId: uuid('nomenclature_id'),
    /**
     * Договор заказа. NULL — изделие числится НА РЕМФОНДЕ (складской фонд),
     * задан — по заказу. Это и есть «к чему оно относится» (владелец 09.12.2026).
     */
    contractId: uuid('contract_id'),
    /** Раздел договора («ДС 1»), как у карточки двигателя. */
    contractSectionNumber: text('contract_section_number'),
    /** Заказчик (контрагент). */
    customerId: uuid('customer_id'),
    /** Цех исполнения. */
    workshopId: uuid('workshop_id'),
    /** Дата приёмки изделия на завод (ms). */
    arrivalDate: bigint('arrival_date', { mode: 'number' }),
    /** Дата отгрузки изделия заказчику (ms). */
    shippingDate: bigint('shipping_date', { mode: 'number' }),
    /**
     * Текущий этап изделия — снимок на момент последней отметки.
     *
     * Источник истины — этапы в журнале (`operations`, код операции
     * `product_stage`); здесь денормализованное значение для быстрых списков,
     * как `current_stage_code` в других карточках программы.
     */
    currentStageCode: text('current_stage_code'),
    /** Дата текущего этапа (ms). */
    currentStageAt: bigint('current_stage_at', { mode: 'number' }),
    /** Примечание оператора. */
    productNote: text('product_note'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    numberIdx: index('erp_product_cards_number_idx').on(t.productNumber),
    contractIdx: index('erp_product_cards_contract_idx').on(t.contractId),
    nomenclatureIdx: index('erp_product_cards_nomenclature_idx').on(t.nomenclatureId),
    seqIdx: index('erp_product_cards_seq_idx').on(t.lastServerSeq),
  }),
);

/**
 * Реестр выданных номеров изделий.
 *
 * По образцу `erp_engine_numbers` (`schema.ts:1036`): строка = один выданный
 * номер, не удаляется никогда. Это и история, и гарантия, что номер не выдадут
 * второй раз. `deleted_at` — штатное поле контракта; удаление карточки живёт в
 * карточке и статусе.
 */
export const erpProductCardNumbers = pgTable(
  'erp_product_card_numbers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Номер изделия. */
    productNumber: text('product_number').notNull(),
    /** Карточка изделия, которой выдан номер (uuid). */
    productId: uuid('product_id'),
    /** Год выдачи — номер уникален в пределах года, как у двигателей. */
    issuedYear: integer('issued_year'),
    /** Кто выдал. */
    issuedBy: text('issued_by'),
    /** Когда выдали (ms). */
    issuedAt: bigint('issued_at', { mode: 'number' }).notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    numberYearUq: uniqueIndex('erp_product_card_numbers_number_year_uq')
      .on(t.productNumber, t.issuedYear)
      .where(sql`${t.deletedAt} is null`),
    // «Ровно один номер у карточки»: двух живых строк реестра на одну карточку быть
    // не может (миграция 0150).
    productIdUq: uniqueIndex('erp_product_card_numbers_product_id_uq')
      .on(t.productId)
      .where(sql`${t.deletedAt} is null`),
    seqIdx: index('erp_product_card_numbers_seq_idx').on(t.lastServerSeq),
  }),
);

/**
 * Линейка этапов изделия — справочник (данные, а не код).
 *
 * По образцу `repair_stage_templates` (`schema.ts:1302`): живёт только на
 * сервере, клиент ходит по REST. Набор этапов изделия отличается от движкового
 * (у изделия нет разборки и обкатки двигателя), поэтому это ОТДЕЛЬНЫЙ
 * справочник, а не строки в движковом: смешивать линейки нельзя — отчёт по
 * двигателям читает этапы по коду операции.
 */
export const productStageTemplates = pgTable(
  'product_stage_templates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    sideBranch: boolean('side_branch').notNull().default(false),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    updatedBy: text('updated_by'),
    archivedAt: bigint('archived_at', { mode: 'number' }),
  },
  (t) => ({
    codeUq: uniqueIndex('product_stage_templates_code_uq').on(t.code).where(sql`${t.archivedAt} is null`),
  }),
);

/**
 * Рекламации двигателя: очередь заездов по рекламации (миграция 0125).
 *
 * Одна строка — один заезд по рекламации. `queue_no` — порядок (1, 2, 3 …):
 * основной цикл карточки — заезд №1, рекламация №1 — заезд №2 и так далее.
 * Отдельная строгая таблица, а не EAV-атрибут: EAV под заморожкой (AGENTS.md §EAV),
 * а рекламаций у одного двигателя может быть несколько.
 */
export const erpEngineReclamations = pgTable(
  'erp_engine_reclamations',
  {
    id: uuid('id').primaryKey(),
    /** Двигатель (uuid карточки). Жёсткой FK нет — как в остальных строгах контракта. */
    engineId: uuid('engine_id').notNull(),
    /** Порядок рекламации в очереди заездов: 1, 2, 3 … */
    queueNo: integer('queue_no').notNull(),
    /** Дата приёма по рекламации (мс). */
    acceptedAt: bigint('accepted_at', { mode: 'number' }),
    /** Дата отправки заказчику после рекламации (мс). */
    shippedAt: bigint('shipped_at', { mode: 'number' }),
    /**
     * Договор заезда (uuid). Свой у каждого заезда: движок мог вернуться по рекламации
     * уже по другому договору (владелец 19.11.2026). Nullable — заезд, заведённый до
     * миграции, договора не знает.
     */
    contractId: uuid('contract_id'),
    /**
     * Контрагент заезда (заказчик/поставщик) — запасной путь: если договора нет,
     * заказчик берётся отсюда. При договоре главный источник — договор.
     */
    customerId: uuid('customer_id'),
    /**
     * Накладная прихода по заезду (номер). У основного цикла накладные лежат в карточке
     * двигателя, у заезда по рекламации — свои (владелец 20.11.2026: «какой номер
     * накладных был» — по заезду).
     */
    arrivalInvoice: text('arrival_invoice'),
    /** Накладная отгрузки по заезду (номер). */
    shipmentInvoice: text('shipment_invoice'),
    /** Описание дефекта изделия (что заявил заказчик). */
    customerReason: text('customer_reason'),
    /** Фактически установленный дефект (что увидели при разборе). */
    actualDefect: text('actual_defect'),
    /** Установленный характер дефекта. */
    defectNature: text('defect_nature'),
    /** Номер акта исследования. */
    actNumber: text('act_number'),
    /** Дата акта исследования (мс). */
    actDate: bigint('act_date', { mode: 'number' }),
    /** Комментарий по рекламации. */
    comment: text('comment'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    engineIdx: index('erp_engine_reclamations_engine_idx').on(t.engineId),
    queueUq: uniqueIndex('erp_engine_reclamations_queue_uq')
      .on(t.engineId, t.queueNo)
      .where(sql`${t.deletedAt} is null`),
  }),
);

/**
 * Реестр заездов двигателя (этап A плана engine-visits-and-part-instances-2026-12).
 *
 * Один заезд — одна учётная единица и одна карточка списка: обычный (main),
 * повторный (repeat) или по рекламации (reclamation). Общий конверт заезда —
 * вид, номер по порядку, даты, договор/контрагент, накладные, номер и марка;
 * подробности рекламации остаются в erp_engine_reclamations под тем же id.
 *
 * Строки ведут триггеры (из erp_engine_cards и erp_engine_reclamations) — клиент
 * только читает реплику. Публикатор зеркала доводит изменённые строки до журнала.
 */
export const erpEngineVisits = pgTable(
  'erp_engine_visits',
  {
    id: uuid('id').primaryKey(),
    /** Двигатель-владелец (карточка двигателя); у рекламации — её двигатель. */
    engineId: uuid('engine_id').notNull(),
    /** Вид заезда: main | repeat | reclamation. */
    kind: text('kind').notNull(),
    /** Порядковый номер заезда в пределах двигателя: 1 — основной/повторный, 2+ — рекламации. */
    seq: integer('seq').notNull().default(1),
    /** Номер двигателя — снимок с карточки (списку заездов не нужен join). */
    engineNumber: text('engine_number'),
    /** Марка двигателя — снимок с карточки. */
    engineBrand: text('engine_brand'),
    arrivalDate: bigint('arrival_date', { mode: 'number' }),
    shippingDate: bigint('shipping_date', { mode: 'number' }),
    contractId: uuid('contract_id'),
    customerId: uuid('customer_id'),
    arrivalInvoice: text('arrival_invoice'),
    shipmentInvoice: text('shipment_invoice'),
    /** Какая дверь ведёт строку: engine_card | reclamation. */
    source: text('source').notNull().default('engine_card'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    engineIdx: index('erp_engine_visits_engine_idx').on(t.engineId),
    engineSeqIdx: index('erp_engine_visits_engine_seq_idx').on(t.engineId, t.seq),
    seqIdx: index('erp_engine_visits_seq_idx').on(t.lastServerSeq),
  }),
);

/**
 * Реестр экземпляров деталей (этап B плана engine-visits-and-part-instances-2026-12).
 *
 * Физический номерной экземпляр: уникальность (nomenclature_id, serial_number) среди
 * живых; статус/место/провенанс. Детали без номера остаются количественным учётом.
 * Строки пишет серверная дверь (partInstanceService) и миграция 0154; публикатор
 * зеркала доводит их до журнала, клиент читает реплику.
 */
export const erpPartInstances = pgTable(
  'erp_part_instances',
  {
    id: uuid('id').primaryKey(),
    nomenclatureId: uuid('nomenclature_id').notNull(),
    serialNumber: text('serial_number').notNull(),
    /** Исходный partId (directory_parts или номенклатура) — для трассировки. */
    partId: text('part_id'),
    partLabel: text('part_label'),
    /** Заезд-источник (откуда деталь пришла) и карточка двигателя-источника. */
    sourceVisitId: uuid('source_visit_id'),
    sourceEngineEntityId: uuid('source_engine_entity_id'),
    /** Партия, внутри которой числится номерной экземпляр (ярлык; количество ведёт партия). */
    lotId: uuid('lot_id'),
    /** Классификация дефектовки: repairable | scrap | replace. */
    classification: text('classification'),
    status: text('status').notNull().default('in_fund'),
    location: text('location').notNull().default('repair_fund'),
    createdBy: text('created_by'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    nomenclatureSerialUq: uniqueIndex('erp_part_instances_nomenclature_serial_uq')
      .on(t.nomenclatureId, t.serialNumber)
      .where(sql`${t.deletedAt} is null`),
    nomenclatureIdx: index('erp_part_instances_nomenclature_idx').on(t.nomenclatureId),
    serialIdx: index('erp_part_instances_serial_idx').on(t.serialNumber),
    statusIdx: index('erp_part_instances_status_idx').on(t.status),
    visitIdx: index('erp_part_instances_visit_idx').on(t.sourceVisitId),
    engineIdx: index('erp_part_instances_engine_idx').on(t.sourceEngineEntityId),
    lotIdx: index('erp_part_instances_lot_idx').on(t.lotId).where(sql`${t.lotId} is not null`),
    seqIdx: index('erp_part_instances_seq_idx').on(t.lastServerSeq),
  }),
);

/**
 * Журнал событий экземпляра детали (этап B): приход, классификация, ремонт, резерв,
 * установка/снятие, перемещение, утиль. Каждое событие — строка с датой, автором,
 * заездом и документом (payload_json).
 */
export const erpPartInstanceEvents = pgTable(
  'erp_part_instance_events',
  {
    id: uuid('id').primaryKey(),
    instanceId: uuid('instance_id').notNull(),
    /** receipt | classification | reserve | install | uninstall | repair_start | repair_done | transfer | scrap. */
    eventType: text('event_type').notNull(),
    visitId: uuid('visit_id'),
    engineEntityId: uuid('engine_entity_id'),
    note: text('note'),
    payloadJson: text('payload_json'),
    createdBy: text('created_by'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    instanceIdx: index('erp_part_instance_events_instance_idx').on(t.instanceId),
    visitIdx: index('erp_part_instance_events_visit_idx').on(t.visitId),
    seqIdx: index('erp_part_instance_events_seq_idx').on(t.lastServerSeq),
  }),
);

/**
 * Строки сборки заезда (этап C): что зарезервировано/установлено/снято. Номерная
 * деталь ссылается на экземпляр, количественная — на номенклатуру и qty. Серверная
 * таблица (ведёт assemblyLineService); клиент читает через REST/IPC.
 */
export const erpAssemblyLines = pgTable(
  'erp_assembly_lines',
  {
    id: uuid('id').primaryKey(),
    visitId: uuid('visit_id').notNull(),
    engineEntityId: uuid('engine_entity_id').notNull(),
    nomenclatureId: uuid('nomenclature_id').notNull(),
    partInstanceId: uuid('part_instance_id'),
    qty: integer('qty').notNull().default(1),
    status: text('status').notNull().default('reserved'),
    note: text('note'),
    /** Когда строка установлена и когда снята; причина снятия (cancelled/uninstalled/scrapped). */
    installedAt: bigint('installed_at', { mode: 'number' }),
    removedAt: bigint('removed_at', { mode: 'number' }),
    removedReason: text('removed_reason'),
    createdBy: text('created_by'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
  },
  (t) => ({
    visitIdx: index('erp_assembly_lines_visit_idx').on(t.visitId),
    engineIdx: index('erp_assembly_lines_engine_idx').on(t.engineEntityId),
    instanceIdx: index('erp_assembly_lines_instance_idx').on(t.partInstanceId),
    statusIdx: index('erp_assembly_lines_status_idx').on(t.status),
    activeInstanceUq: uniqueIndex('erp_assembly_lines_active_instance_uq')
      .on(t.partInstanceId)
      .where(sql`${t.deletedAt} is null and ${t.partInstanceId} is not null and ${t.status} in ('reserved', 'installed')`),
  }),
);

/**
 * Партии деталей по позиции договора (решение владельца 25.12.2026).
 *
 * Партия = позиция договора: «люлька 1 — 24 шт» — одна карточка, приходы копятся
 * в ней. Количество по этапам ведёт журнал `erp_part_lot_movements`; карточка на
 * каждую деталь не заводится. Таблица серверная (ведёт partLotService, клиент
 * читает через REST/IPC) — в sync-контракт не входит, как строки сборки.
 */
export const erpPartLots = pgTable(
  'erp_part_lots',
  {
    id: uuid('id').primaryKey(),
    /** Внутренний номер партии, `П-000001` (выдаёт последовательность). */
    lotNo: text('lot_no').notNull(),
    contractId: uuid('contract_id'),
    contractSection: text('contract_section'),
    nomenclatureId: uuid('nomenclature_id').notNull(),
    plannedQty: integer('planned_qty').notNull().default(0),
    note: text('note'),
    createdBy: text('created_by'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
  },
  (t) => ({
    lotNoUq: uniqueIndex('erp_part_lots_lot_no_uq').on(t.lotNo).where(sql`${t.deletedAt} is null`),
    contractNomenclatureUq: uniqueIndex('erp_part_lots_contract_nomenclature_uq')
      .on(t.contractId, t.nomenclatureId)
      .where(sql`${t.deletedAt} is null and ${t.contractId} is not null`),
    nomenclatureIdx: index('erp_part_lots_nomenclature_idx').on(t.nomenclatureId),
    contractIdx: index('erp_part_lots_contract_idx').on(t.contractId),
  }),
);

/**
 * Журнал движений партии: приход (from_state NULL) и переводы количества между
 * этапами. Баланс по состояниям считается из этих строк (см. `computePartLotBalance`).
 */
export const erpPartLotMovements = pgTable(
  'erp_part_lot_movements',
  {
    id: uuid('id').primaryKey(),
    lotId: uuid('lot_id').notNull(),
    /** receipt | move | scrap. */
    movementType: text('movement_type').notNull(),
    /** Складской документ-источник (приход по договору): одна живая строка на (документ, партия). */
    sourceDocumentId: uuid('source_document_id'),
    qty: integer('qty').notNull(),
    fromState: text('from_state'),
    toState: text('to_state').notNull(),
    occurredAt: bigint('occurred_at', { mode: 'number' }).notNull(),
    documentRef: text('document_ref'),
    note: text('note'),
    createdBy: text('created_by'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
  },
  (t) => ({
    lotIdx: index('erp_part_lot_movements_lot_idx').on(t.lotId),
    occurredIdx: index('erp_part_lot_movements_occurred_idx').on(t.occurredAt),
    sourceDocumentIdx: index('erp_part_lot_movements_source_document_idx').on(t.sourceDocumentId),
    sourceDocumentLotStateUq: uniqueIndex('erp_part_lot_movements_source_document_lot_state_uq')
      .on(t.sourceDocumentId, t.lotId, sql`coalesce(${t.fromState}, '')`, t.toState)
      .where(sql`${t.sourceDocumentId} is not null and ${t.deletedAt} is null`),
  }),
);

/**
 * Карточка ребёнка сотрудника (миграция 0130).
 *
 * Отдельная строгая таблица, а не EAV-атрибут: EAV под заморожкой (AGENTS.md §EAV),
 * а у ребёнка свои фильтры и свои отчёты (решение владельца 15.11.2026).
 *
 * Возраст НЕ хранится — он считается от `birth_date` в домене (`shared/domain/children.ts`).
 * Статус «серенький» тоже не хранится: он выводится из статуса занятости родителя,
 * иначе кадровый статус и статус ребёнка разъедутся.
 */
export const erpEmployeeChildren = pgTable(
  'erp_employee_children',
  {
    id: uuid('id').primaryKey(),
    /** Сотрудник-родитель (id EAV-сущности сотрудника). Жёсткой FK нет — как в остальных строгах. */
    employeeId: uuid('employee_id'),
    /** ФИО ребёнка. */
    fullName: text('full_name').notNull(),
    /** Дата рождения (мс). Nullable: без неё возраст неизвестен, карточка остаётся. */
    birthDate: bigint('birth_date', { mode: 'number' }),
    /** Пол: `male` | `female` | '' (не указан). */
    gender: text('gender').notNull().default(''),
    /** Признаки отбора JSON-строкой: `["svo","treatment"]`. */
    tagsJson: text('tags_json'),
    note: text('note').notNull().default(''),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    employeeIdx: index('erp_employee_children_employee_idx').on(t.employeeId),
    birthIdx: index('erp_employee_children_birth_idx').on(t.birthDate),
  }),
);

/**
 * Мероприятие организационного модуля (миграция 0130): праздник, соревнование,
 * день рождения. Решения оператора по отбору — JSON-строкой: результат фильтра
 * не хранится (он зависит от состава), хранится только решение «приглашён / не приглашён».
 */
export const erpOrgEvents = pgTable(
  'erp_org_events',
  {
    id: uuid('id').primaryKey(),
    title: text('title').notNull(),
    /** `holiday` | `competition` | `birthday` | `other`. */
    kind: text('kind').notNull().default('other'),
    /** Дата мероприятия (мс). */
    eventDate: bigint('event_date', { mode: 'number' }),
    description: text('description').notNull().default(''),
    /** Решения по отбору: `[{ childId, invited, reason }]`. */
    selectionsJson: text('selections_json'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    dateIdx: index('erp_org_events_date_idx').on(t.eventDate),
  }),
);

/**
 * Журнал выдачи подарков, призов и грамот (миграция 0130).
 *
 * Получатель — ССЫЛКА (сотрудник или ребёнок), а не свободный текст с ФИО: свободный
 * текст завёл бы в журнале дубли, а отчёт «кому что подарили» разъехался бы с карточкой.
 */
export const erpGiftRecords = pgTable(
  'erp_gift_records',
  {
    id: uuid('id').primaryKey(),
    /** Мероприятие-мотив; null — подарок вне мероприятия (например, на день рождения). */
    eventId: uuid('event_id'),
    /** `employee` | `child`. */
    recipientKind: text('recipient_kind').notNull().default('child'),
    recipientEmployeeId: uuid('recipient_employee_id'),
    recipientChildId: uuid('recipient_child_id'),
    /** `gift` | `prize` | `certificate` | `money`. */
    kind: text('kind').notNull().default('gift'),
    /** Что подарили (наименование). */
    title: text('title').notNull().default(''),
    /** Место/ранг («1 место», «за 2 место»). */
    place: text('place').notNull().default(''),
    /** Дата выдачи (мс). */
    givenAt: bigint('given_at', { mode: 'number' }),
    note: text('note').notNull().default(''),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastServerSeq: bigint('last_server_seq', { mode: 'number' }),
  },
  (t) => ({
    eventIdx: index('erp_gift_records_event_idx').on(t.eventId),
    childIdx: index('erp_gift_records_child_idx').on(t.recipientChildId),
    employeeIdx: index('erp_gift_records_employee_idx').on(t.recipientEmployeeId),
  }),
);

/**
 * Шаблон печатной формы — модуль «Печатные формы» (промты КАРМАНА #4/#5).
 *
 * Зачем отдельная таблица, а не переименование `ppe_print_templates`: та таблица
 * в sync-контракте, её имя живёт в `SyncTableName`, `syncService.ts` и `errorRecovery.ts` —
 * переименование тронет контур доставки, который работает каждый день. Здесь новая
 * таблица с привязкой к ВИДУ ОБЪЕКТА (`entity_key`): карточка СИЗ, карточка двигателя,
 * наряд, списки — и отдельные документы.
 *
 * Таблица живёт ВНЕ sync-контракта (как «Приказ о ценах на услуги»): шаблоны читает и
 * пишет серверная дверь, клиент ходит по REST — ровно так же, как уже устроены
 * шаблоны печати СИЗ (`ppe:printTemplates:list` → REST).
 */
export const printTemplates = pgTable(
  'print_templates',
  {
    id: uuid('id').primaryKey(),
    /** 'shared' — общий шаблон (виден всем); иначе id оператора-владельца (личный). */
    ownerId: text('owner_id').notNull().default('shared'),
    /** Вид объекта, к которому привязан шаблон: 'ppe_card' | 'engine_card' | 'work_order' | … */
    entityKey: text('entity_key').notNull(),
    /** Ключ формы внутри вида объекта. */
    formKey: text('form_key').notNull(),
    name: text('name').notNull(),
    /** Раскладка: секции, колонки, картинки, правила подстановки, примечания. */
    layoutJson: text('layout_json').notNull(),
    /** Шаблон по умолчанию для своей пары (вид объекта + форма). */
    isDefault: boolean('is_default').notNull().default(false),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    updatedBy: text('updated_by'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
  },
  (t) => ({
    ownerEntityFormNameUq: uniqueIndex('print_templates_owner_entity_form_name_uq')
      .on(t.ownerId, t.entityKey, t.formKey, t.name)
      .where(sql`${t.deletedAt} is null`),
    entityIdx: index('print_templates_entity_idx').on(t.entityKey),
  }),
);

/**
 * Документ, созданный по печатной форме (служебная записка, заявление на отпуск).
 *
 * Шаблоны и документы хранятся ОТДЕЛЬНО — как карточки двигателей и карточки деталей:
 * шаблон описывает форму, документ — заполненный экземпляр. Документ хранит СНИМОК
 * раскладки на момент заполнения: правка шаблона не должна переписывать уже
 * заполненный документ, который оператор уже отправил.
 *
 * Состояния приёмки: `draft` → `sent` → `accepted` | `rejected`. Приёмка — явное
 * действие получателя; сама синхронизация строк её не заменяет.
 */
export const printDocuments = pgTable(
  'print_documents',
  {
    id: uuid('id').primaryKey(),
    /** Вид документа: 'document_service_note' | 'document_vacation_request' | … */
    entityKey: text('entity_key').notNull(),
    /** Ключ формы документа. */
    formKey: text('form_key').notNull(),
    /** Шаблон, из которого документ создан (шаблон могут удалить — документ останется). */
    templateId: uuid('template_id'),
    title: text('title').notNull(),
    /** Заполненные значения полей: `{ fieldId: value }`. */
    valuesJson: text('values_json').notNull().default('{}'),
    /** Снимок раскладки шаблона на момент заполнения. */
    layoutJson: text('layout_json').notNull().default('{}'),
    /** 'draft' | 'sent' | 'accepted' | 'rejected'. */
    status: text('status').notNull().default('draft'),
    /** Автор документа (оператор, который создал). */
    authorId: text('author_id').notNull(),
    authorUsername: text('author_username').notNull().default(''),
    /** Получатель, которому документ отправлен. */
    recipientId: text('recipient_id'),
    recipientUsername: text('recipient_username'),
    /** Текст документа (для видов, где заполняется свободный текст). */
    note: text('note').notNull().default(''),
    /** Комментарий получателя при отклонении. */
    decisionNote: text('decision_note').notNull().default(''),
    decidedAt: bigint('decided_at', { mode: 'number' }),
    decidedBy: text('decided_by'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
  },
  (t) => ({
    recipientStatusIdx: index('print_documents_recipient_status_idx').on(t.recipientId, t.status),
    authorIdx: index('print_documents_author_idx').on(t.authorId),
  }),
);
