export const LedgerTableName = {
  EntityTypes: 'entity_types',
  Entities: 'entities',
  AttributeDefs: 'attribute_defs',
  AttributeValues: 'attribute_values',
  Operations: 'operations',
  AuditLog: 'audit_log',
  ChatMessages: 'chat_messages',
  ChatReads: 'chat_reads',
  ChatRooms: 'chat_rooms',
  UserPresence: 'user_presence',
  Notes: 'notes',
  NoteShares: 'note_shares',
  CardDrafts: 'card_drafts',
  AiChatRequests: 'ai_chat_requests',
  ErpPartTemplates: 'erp_part_templates',
  ErpPartCards: 'erp_part_cards',
  ErpToolTemplates: 'erp_tool_templates',
  ErpToolCards: 'erp_tool_cards',
  ErpCounterparties: 'erp_counterparties',
  ErpContracts: 'erp_contracts',
  ErpEmployeeCards: 'erp_employee_cards',
  Employees: 'employees',
  DirectoryEngineBrands: 'directory_engine_brands',
  DirectoryParts: 'directory_parts',
  DirectoryTools: 'directory_tools',
  DirectoryGoods: 'directory_goods',
  DirectoryServices: 'directory_services',
  DirectoryNomenclatureGroups: 'directory_nomenclature_groups',
  DirectoryUnits: 'directory_units',
  DirectoryStockWriteOffReasons: 'directory_stock_write_off_reasons',
  DirectoryCategories: 'directory_categories',
  DirectoryPositions: 'directory_positions',
  DirectoryDepartments: 'directory_departments',
  UiScreens: 'ui_screens',
  ErpToolInstances: 'erp_tool_instances',
  DirectoryToolProperties: 'directory_tool_properties',
  ErpNomenclature: 'erp_nomenclature',
  ErpEngineAssemblyBom: 'erp_engine_assembly_bom',
  ErpEngineAssemblyBomLines: 'erp_engine_assembly_bom_lines',
  ErpEngineAssemblyBomBrandLinks: 'erp_engine_assembly_bom_brand_links',
  ErpEngineInstances: 'erp_engine_instances',
  ErpEngineInventoryLines: 'erp_engine_inventory_lines',
  WarehouseLocations: 'warehouse_locations',
  ErpDocumentHeaders: 'erp_document_headers',
  ErpDocumentLines: 'erp_document_lines',
  ErpRegStockBalance: 'erp_reg_stock_balance',
  ErpRegStockMovements: 'erp_reg_stock_movements',
  ErpRegPartUsage: 'erp_reg_part_usage',
  ErpRegContractSettlement: 'erp_reg_contract_settlement',
  ErpRegEmployeeAccess: 'erp_reg_employee_access',
  ErpJournalDocuments: 'erp_journal_documents',
  // 'users' — легаси-имя от таблицы, снесённой миграцией 0072; с B3/R3 его
  // переиспользует строгая таблица аккаунтов (новое имя не заводим, иначе в
  // enum'е окажутся два имени одной таблицы).
  Users: 'users',
  UserSectionAccess: 'user_section_access',
  ErpContractPaymentSlots: 'erp_contract_payment_slots',
  ErpContractPaymentPayments: 'erp_contract_payments',
  ErpEngineCards: 'erp_engine_cards',
  // Сквозной программный номер карточки двигателя (план engine-rmz-numbers-2026-10):
  // строки реестра тоже едут журналом, чтобы живой клиент получал новый номер синком.
  ErpEngineNumbers: 'erp_engine_numbers',
  PpeNormSets: 'ppe_norm_sets',
  PpeNormLines: 'ppe_norm_lines',
  PpeIssueCards: 'ppe_issue_cards',
  PpeCardNorms: 'ppe_card_norms',
  PpeIssueEntries: 'ppe_issue_entries',
  PpeAbsences: 'ppe_absences',
  PpeGroups: 'ppe_groups',
  PpeGroupMembers: 'ppe_group_members',
  PpeGroupNorms: 'ppe_group_norms',
  PpeCollectives: 'ppe_collectives',
  PpeCollectiveLines: 'ppe_collective_lines',
  // Приказ о СИЗ (Минтруд 767н): профессии с пунктами приложений, «приказные»
  // строки норм, личная карточка СИЗ по форме приложения №3, шаблоны печатных форм.
  PpeOccupationRef: 'ppe_occupation_ref',
  PpeNormLineSpecs: 'ppe_norm_line_specs',
  PpeEmployeeCards: 'ppe_employee_cards',
  PpePrintTemplates: 'ppe_print_templates',
  // Умолчания подписей (PR-5): ключ поля подписи → сотрудник.
  SignatureDefaults: 'signature_defaults',
  // Производственная программа (ПП): шапка программы и строки плана.
  ErpProductionPrograms: 'erp_production_programs',
  ErpProductionProgramRows: 'erp_production_program_rows',
  // Карточки изделий (заказ владельца 09.12.2026): редукторы, каркасы и прочая
  // продукция — отдельная доменная сущность рядом с двигателем.
  ErpProductCards: 'erp_product_cards',
  // Реестр выданных номеров изделий.
  ErpProductCardNumbers: 'erp_product_card_numbers',
  // Рекламации двигателя: очередь заездов по рекламации (1-я, 2-я, 3-я …).
  ErpEngineReclamations: 'erp_engine_reclamations',
  // Реестр заездов двигателя: один заезд — одна карточка списка.
  ErpEngineVisits: 'erp_engine_visits',
  // Реестр экземпляров деталей (этап B) и журнал событий экземпляра.
  ErpPartInstances: 'erp_part_instances',
  ErpPartInstanceEvents: 'erp_part_instance_events',
  // Детский модуль: карточка ребёнка сотрудника.
  ErpEmployeeChildren: 'erp_employee_children',
  // Организационный модуль: мероприятие и журнал выдачи подарков.
  ErpOrgEvents: 'erp_org_events',
  ErpGiftRecords: 'erp_gift_records',
  Permissions: 'permissions',
  UserPermissions: 'user_permissions',
  PermissionDelegations: 'permission_delegations',
  FileAssets: 'file_assets',
  ClientSettings: 'client_settings',
  ReleaseRegistry: 'release_registry',
} as const;

export type LedgerTableName = (typeof LedgerTableName)[keyof typeof LedgerTableName];

export type LedgerTxType =
  | 'upsert'
  | 'delete'
  | 'grant'
  | 'revoke'
  | 'presence'
  | 'chat';

export type LedgerActor = {
  userId: string;
  username: string;
  role: string;
};

export type LedgerTxPayload = {
  type: LedgerTxType;
  table: LedgerTableName;
  row?: Record<string, unknown>;
  row_id?: string;
  actor: LedgerActor;
  ts: number;
};

// Транзакция журнала с выданным номером. `signature`/`public_key` остались от цепочки
// блоков (снята 2026-09, план ledger-journal-in-pg): журнал в PostgreSQL не подписывает.
export type LedgerSignedTx = LedgerTxPayload & {
  seq: number;
  tx_id: string;
  signature?: string;
  public_key?: string;
};


export function canonicalizeTxPayload(payload: LedgerTxPayload): string {
  const stable = {
    type: payload.type,
    table: payload.table,
    row_id: payload.row_id ?? null,
    row: payload.row ?? null,
    actor: payload.actor,
    ts: payload.ts,
  };
  return JSON.stringify(stable);
}
