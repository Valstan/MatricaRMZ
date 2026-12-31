// Имена таблиц, участвующих в синхронизации.
// Делаем централизованно, чтобы клиент/сервер всегда совпадали.

export const SyncTableName = {
  EntityTypes: 'entity_types',
  Entities: 'entities',
  AttributeDefs: 'attribute_defs',
  AttributeValues: 'attribute_values',
  Operations: 'operations',
  AuditLog: 'audit_log',
  ChatMessages: 'chat_messages',
  ChatReads: 'chat_reads',
  // Комнаты чата (владелец 08.09.2026): личная переписка живёт парой отправитель/получатель,
  // а обсуждение бригадой — комнатой. Участники лежат списком В строке комнаты, отдельной
  // таблицы членства нет: приглашение — это правка одной строки её создателем.
  ChatRooms: 'chat_rooms',
  UserPresence: 'user_presence',
  Notes: 'notes',
  NoteShares: 'note_shares',
  CardDrafts: 'card_drafts',
  AiChatRequests: 'ai_chat_requests',
  ErpNomenclature: 'erp_nomenclature',
  ErpEngineAssemblyBom: 'erp_engine_assembly_bom',
  ErpEngineAssemblyBomLines: 'erp_engine_assembly_bom_lines',
  ErpEngineAssemblyBomBrandLinks: 'erp_engine_assembly_bom_brand_links',
  ErpEngineInstances: 'erp_engine_instances',
  ErpRegStockBalance: 'erp_reg_stock_balance',
  ErpRegStockMovements: 'erp_reg_stock_movements',
  // Список деталей двигателя построчно (план engine-inventory-lines-2026-09). Первая
  // строгая таблица, которую клиенты будут ПИСАТЬ (push) — с E2; в E1 сервер выводит
  // строки из meta_json листа сам, клиенты только читают.
  ErpEngineInventoryLines: 'erp_engine_inventory_lines',
  // B3/R3: аккаунты и доступы по разделам. Обе — server-write / pull-only:
  // клиент их только читает (офлайн-гейт разделов), а любая клиентская запись
  // отбивается табличным backstop'ом в ledgerAuthzGuard. Секрет (user_credentials)
  // и настройки (user_settings) в контракт НЕ входят — это свойство конструкции,
  // а не фильтр, и его стережёт usersStrictContract.guard.test.ts.
  // Справочник складов и цехов: server-write / pull-only, как users. На клиенте он нужен
  // офлайн (разрез отчётов «по цехам» строится по типу локации), а жил только на сервере —
  // отчёт при отсутствии связи не мог отличить цех от склада и отдавал пустоту (M112).
  WarehouseLocations: 'warehouse_locations',
  // Словарные зеркала pull-only (план sync-mirror-dictionaries-2026-10): сервер публикует,
  // клиент читает. EAV остаётся источником правды до cutover.
  ErpCounterparties: 'erp_counterparties',
  ErpContracts: 'erp_contracts',
  DirectoryEngineBrands: 'directory_engine_brands',
  // Зеркало справочника услуг (B5a, план track-b-b5-b6-design-2026-12): триггеры EAV
  // service → directory_services, публикатор словарей. Pull-only: EAV пока источник правды.
  DirectoryServices: 'directory_services',
  // B5b: складские справочники — строгие зеркала EAV nomenclature_group / unit /
  // stock_write_off_reason (pull-only, публикатор словарей; до флипа EAV — источник правды).
  DirectoryNomenclatureGroups: 'directory_nomenclature_groups',
  DirectoryUnits: 'directory_units',
  DirectoryStockWriteOffReasons: 'directory_stock_write_off_reasons',
  // B5c: строгие таблицы инструмента и справочника свойств. С B5c-2 клиенты пишут
  // их push-ом (офлайн, masterdata.edit), EAV-коды tool/tool_property заморожены.
  ErpToolInstances: 'erp_tool_instances',
  DirectoryToolProperties: 'directory_tool_properties',
  // B5d: категории — строгая directory_categories (pull-only, дверь + публикатор словарей);
  // EAV-коды category заморожены.
  DirectoryCategories: 'directory_categories',
  // B5d: должности — строгая directory_positions (pull-only, дверь + публикатор);
  // EAV-коды position_ref заморожены.
  DirectoryPositions: 'directory_positions',
  // B5d: подразделения — строгая directory_departments (pull-only, дверь + публикатор);
  // EAV-коды department заморожены.
  DirectoryDepartments: 'directory_departments',
  // B5d: экраны конструктора — строгая ui_screens (push клиента, editor раздела по section_id);
  // EAV-коды ui_screen заморожены.
  UiScreens: 'ui_screens',
  Users: 'users',
  UserSectionAccess: 'user_section_access',
  // Платежи контрактов (план contract-payments-strict-2026-10): строгие нормализованные
  // таблицы вместо EAV JSON `contract_payments`. Клиенты пишут push-ом (бухгалтерия
  // и планшет в цеху — офлайн-запись как была у EAV), сервер публикует.
  ErpContractPaymentSlots: 'erp_contract_payment_slots',
  ErpContractPaymentPayments: 'erp_contract_payments',
  // Карточки двигателей (план engine-cards-strict-2026-10, E3): одна широкая таблица
  // на карточку (id = entities.id). Клиенты пишут push-ом (цех с планшета, офлайн),
  // сервер публикует; EAV-след пишет сервер при apply (старые клиенты читают EAV).
  ErpEngineCards: 'erp_engine_cards',
  // Сквозной программный номер карточки двигателя `RMZ451` (план engine-rmz-numbers-2026-10).
  // Server-write / pull-only: выдаёт сервер сверкой `reconcileEngineNumbers`, клиент читает
  // реплику. Строки реестра не удаляются никогда — это и история, и гарантия, что номер
  // не выдадут второй раз. Клиентская запись отбивается backstop'ом в ledgerAuthzGuard.
  ErpEngineNumbers: 'erp_engine_numbers',
  // Кладовщик (СИЗ), MVP: нормы выдачи, личные карточки, факты выдачи.
  // Server-write / pull-only, как WarehouseLocations: ведут серверные двери,
  // клиент читает реплику. Выдачи едут складскими документами, здесь — учётный след.
  PpeNormSets: 'ppe_norm_sets',
  PpeNormLines: 'ppe_norm_lines',
  PpeIssueCards: 'ppe_issue_cards',
  PpeCardNorms: 'ppe_card_norms',
  PpeIssueEntries: 'ppe_issue_entries',
  // Кладовщик (СИЗ), фаза 2: отпуска, группы, коллективная выдача.
  // Server-write / pull-only, как MVP: ведут серверные двери + публикатор,
  // клиент читает реплику.
  PpeAbsences: 'ppe_absences',
  PpeGroups: 'ppe_groups',
  PpeGroupMembers: 'ppe_group_members',
  PpeGroupNorms: 'ppe_group_norms',
  PpeCollectives: 'ppe_collectives',
  PpeCollectiveLines: 'ppe_collective_lines',
  // Сотрудники СИЗ (план ppe-kladovshik-phase2, PR-6): строгие карточки
  // erp_employee_cards — единственный вход модуля (импорт ЗУП), им же валидируют
  // отпуска/группы/коллективные выдачи. Server-write / pull-only: пишет импорт,
  // публикатор доводит до журнала, клиент читает реплику (пикеры СИЗ и отчёты
  // резолвят ФИО одним источником). attrs_json в зеркало НЕ входит — там
  // birth/hire-даты, которые pull-фильтр скрывает от операторов.
  ErpEmployeeCards: 'erp_employee_cards',
  // B6.1a: HR-карточка сотрудника — строгая employees (id = entities.id).
  // Первый шаг — pull-only: EAV employee ещё источник правды, зеркало ведут триггеры.
  Employees: 'employees',
  // Приказ о СИЗ (Минтруд 767н): профессии с пунктами приложений, «приказные»
  // строки норм, личная карточка СИЗ по форме приложения №3, шаблоны печатных форм.
  // Server-write / pull-only, как остальные Ppe*: ведут серверные двери, клиент
  // читает реплику (без неё пикер профессий и печатные формы СИЗ пусты).
  PpeOccupationRef: 'ppe_occupation_ref',
  PpeNormLineSpecs: 'ppe_norm_line_specs',
  PpeEmployeeCards: 'ppe_employee_cards',
  PpePrintTemplates: 'ppe_print_templates',
  // Умолчания подписей (план favorites-work-stages-defaults-2026-10, PR-5):
  // ключ поля подписи → сотрудник. Server-write / pull-only, как PPE:
  // пишет админская дверь, клиент читает реплику.
  SignatureDefaults: 'signature_defaults',
  // Производственная программа (ПП): план производства на две недели/месяц по
  // образцу «ПП Цех № 1». Server-write / pull-only, как умолчания подписей:
  // ведёт серверная дверь (REST), клиент читает реплику (офлайн-чтение плана).
  ErpProductionPrograms: 'erp_production_programs',
  ErpProductionProgramRows: 'erp_production_program_rows',
  // Карточки изделий (заказ владельца 09.12.2026): редукторы, каркасы и прочая
  // продукция — отдельная доменная сущность рядом с двигателем. Клиенты пишут
  // push-ом (цех с планшета, офлайн), сервер публикует — как `erp_engine_cards`.
  ErpProductCards: 'erp_product_cards',
  // Реестр выданных номеров изделий: номер выдаёт сервер, клиент только читает.
  // Без этой строки крафт «выдать себе номер» с клиента ушёл бы в журнал.
  ErpProductCardNumbers: 'erp_product_card_numbers',
  // Рекламации двигателя (очередь заездов). Server-write / pull-only: ведёт серверная
  // дверь (engineReclamationService), клиент читает реплику и правит на вкладке
  // «Рекламация». Отдельная таблица, а не EAV-атрибут: EAV под заморозкой.
  ErpEngineReclamations: 'erp_engine_reclamations',
  // Реестр заездов двигателя (этап A плана engine-visits-and-part-instances-2026-12):
  // один заезд — одна учётная единица и одна карточка списка (обычный, повторный,
  // по рекламации). Server-write / pull-only: строки ведут триггеры из карточки
  // двигателя и очереди рекламаций, публикатор зеркала доводит их до журнала.
  ErpEngineVisits: 'erp_engine_visits',
  // Реестр экземпляров деталей (этап B плана engine-visits-and-part-instances-2026-12):
  // номерной экземпляр (nomenclature, serial) + журнал событий. Server-write / pull-only.
  ErpPartInstances: 'erp_part_instances',
  ErpPartInstanceEvents: 'erp_part_instance_events',
  // Детский модуль: карточка ребёнка сотрудника. Server-write / pull-only: ведёт
  // серверная дверь (childrenService), клиент читает реплику. Отдельная таблица, а не
  // EAV-атрибут: EAV под заморозкой, а у ребёнка свои фильтры и отчёты.
  ErpEmployeeChildren: 'erp_employee_children',
  // Организационный модуль: мероприятие (праздник, соревнование) и журнал выдачи
  // подарков, призов и грамот. Server-write / pull-only — ведёт серверная дверь
  // (organizationService).
  ErpOrgEvents: 'erp_org_events',
  ErpGiftRecords: 'erp_gift_records',
} as const;

export type SyncTableName = (typeof SyncTableName)[keyof typeof SyncTableName];
