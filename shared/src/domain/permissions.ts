export const PermissionCode = {
  // system / admin
  AdminUsersManage: 'admin.users.manage',
  EmployeesView: 'employees.view',
  EmployeesCreate: 'employees.create',
  /**
   * Узкое право: завести должность и поправить должность у сотрудника.
   * Кладовщику оно нужно, чтобы норма приказа подобралась по должности
   * (приказ Минтруда 767н), и оно НЕ даёт вести кадровую карточку целиком —
   * для этого есть employees.create.
   */
  EmployeesPositionEdit: 'employees.position.edit',
  /**
   * Узкое право: править фактические размеры сотрудника (одежда, обувь, рост).
   * Кладовщик меряет сотрудника при выдаче СИЗ — он и должен вносить размеры
   * (решение владельца 19.11.2026). Кадровую карточку целиком это право не
   * открывает: для неё есть `employees.create`.
   */
  EmployeesSizesEdit: 'employees.sizes.edit',
  /**
   * Узкое право: разбирать дубли сотрудников — анализ, слияние, удаление дубля.
   * Отдельно от employees.create: оператор-кладовщик должен уметь прибрать дубли
   * (решение владельца 09.11.2026), не получая права вести кадровую карточку
   * целиком. Выдаётся ролью `storekeeper` и точечными разрешениями.
   */
  EmployeesDedupe: 'employees.dedupe',
  ClientsManage: 'clients.manage',

  // master-data (EAV справочники)
  MasterDataView: 'masterdata.view',
  MasterDataEdit: 'masterdata.edit',

  // contracts & counterparties (отдельно от справочников — выдаётся точечно)
  ContractsEdit: 'contracts.edit',

  // services (услуги — Снабжение)
  ServicesEdit: 'services.edit',

  // supply requests (заявки в снабжение)
  SupplyRequestsView: 'supply_requests.view',
  SupplyRequestsCreate: 'supply_requests.create',
  SupplyRequestsEdit: 'supply_requests.edit',
  SupplyRequestsSign: 'supply_requests.sign',
  SupplyRequestsDirectorApprove: 'supply_requests.director_approve',
  SupplyRequestsAccept: 'supply_requests.accept',
  SupplyRequestsFulfill: 'supply_requests.fulfill',
  SupplyRequestsPrint: 'supply_requests.print',
  WorkOrdersView: 'work_orders.view',
  WorkOrdersCreate: 'work_orders.create',
  WorkOrdersEdit: 'work_orders.edit',
  WorkOrdersPrint: 'work_orders.print',
  WorkOrdersClose: 'work_orders.close',
  WorkOrdersRevert: 'work_orders.revert',
  WorkOrdersAssemblyShortageApprove: 'work_orders.assembly_shortage_approve',

  // engines & operations
  EnginesView: 'engines.view',
  EnginesEdit: 'engines.edit',
  EnginesDisassembleConfirm: 'engines.disassemble_confirm',
  // Изделия (продукция) — заказ владельца 09.12.2026: редукторы, каркасы и прочая
  // продукция ведутся по своим этапам, отдельно от двигателей. Права ОТДЕЛЬНЫЕ от
  // движковых: иначе изделие правилось бы правом «двигатели» (и наоборот), а
  // отчёт по двигателям рано или поздно впустил бы изделия.
  ProductsView: 'products.view',
  ProductsEdit: 'products.edit',
  OperationsView: 'operations.view',
  OperationsEdit: 'operations.edit',
  // Этапы работ — отдельное право, а не operations.edit: заполняет их узкий круг
  // (решение владельца 15.09.2026), а правка истории ремонта есть у мастеров и бригадиров.
  // Чтение этапов работ остаётся на operations.view, который входит в базу оператора.
  // Два отдельных права (владелец, 15.09.2026, вечер): заполнять строки и вести справочник
  // видов работ — разные люди. Роль не даёт ни того, ни другого даже admin'у: оба
  // выдаются поимённо в админке (см. backend `defaultPermissionsForRole`).
  WorkSheetsEdit: 'work_sheets.edit',
  WorkSheetTypesEdit: 'work_sheet_types.edit',
  // Шаблон единого списка этапов (план unified-repair-stages, шаг 5): вести его —
  // тот же узкий круг, что виды работ. Роль не даёт даже admin'у, только поимённо.
  RepairStageTemplatesEdit: 'repair_stage_templates.edit',

  // workshops (parts-movement module)
  WorkshopsManage: 'workshops.manage',
  WorkshopRepairTemplatesEdit: 'workshop_repair_templates.edit',
  WorkOrderTemplatesEdit: 'work_order_templates.edit',
  EngineActTemplatesEdit: 'engine_act_templates.edit',
  WarehouseLocationsView: 'warehouse_locations.view',
  WarehouseLocationsManage: 'warehouse_locations.manage',

  // warehouse parts-movement
  WarehouseAssemblyReturn: 'warehouse.assembly_return',
  MovementsRevert: 'movements.revert',

  // defect act (будущий модуль)
  DefectActView: 'defect_act.view',
  DefectActEdit: 'defect_act.edit',
  DefectActPrint: 'defect_act.print',

  // reports
  ReportsView: 'reports.view',
  ReportsExport: 'reports.export',
  ReportsPrint: 'reports.print',

  // sync & updates
  SyncUse: 'sync.use',
  UpdatesUse: 'updates.use',

  // files
  FilesView: 'files.view',
  FilesUpload: 'files.upload',
  FilesDelete: 'files.delete',

  // backups
  BackupsView: 'backups.view',
  BackupsRun: 'backups.run',

  // parts (детали)
  PartsView: 'parts.view',
  PartsCreate: 'parts.create',
  PartsEdit: 'parts.edit',
  PartsDelete: 'parts.delete',
  PartsFilesUpload: 'parts.files.upload',
  PartsFilesDelete: 'parts.files.delete',

  // ERP strict layers
  ErpDictionaryView: 'erp.dictionary.view',
  ErpDictionaryEdit: 'erp.dictionary.edit',
  ErpCardsView: 'erp.cards.view',
  ErpCardsEdit: 'erp.cards.edit',
  ErpDocumentsView: 'erp.documents.view',
  ErpDocumentsEdit: 'erp.documents.edit',
  ErpDocumentsPost: 'erp.documents.post',
  ErpRegistersView: 'erp.registers.view',
  ErpJournalsView: 'erp.journals.view',

  // chat
  ChatUse: 'chat.use',
  ChatExport: 'chat.export',
  ChatAdminView: 'chat.admin.view',

  // журнал действий пользователей (кто что смотрел и правил)
  AuditView: 'audit.view',

  // «Удалённое за 3 дня»: восстановление и окончательное удаление (промт КАРМАНА #169).
  // Восстановление меняет данные ⇒ право отдельное; по умолчанию только суперадмин.
  DeletedRestore: 'deleted.restore',

  // timesheet (табель Т-13)
  TimesheetView: 'timesheet.view',
  // Создавать табели может каждый (владелец 13.11.2026: «открой всем пользователям
  // программы разрешение на создание табелей работы»), а вот править — только автор
  // своего табеля (см. timesheetService: canEditTimesheet).
  TimesheetCreate: 'timesheet.create',
  TimesheetEdit: 'timesheet.edit',
  TimesheetPrint: 'timesheet.print',

  // Производственная программа (ПП): план производства на две недели/месяц.
  // Владелец 21.11.2026: план ЧИТАЕТ весь завод — право на просмотр входит в базу
  // оператора; ВЕСТИ его — только трое, названные поимённо: право на ведение не
  // даёт НИ одна роль (в том числе admin и легаси `user`), выдаётся персональным
  // override'ом (см. `defaultPermissionsForRole` в backend).
  ProductionProgramView: 'production_program.view',
  ProductionProgramEdit: 'production_program.edit',
  /**
   * Шаблон подписей ПП по умолчанию (промт КАРМАНА #120, план #121).
   *
   * Отдельное поимённое право: шаблон подставляется в НОВЫЕ программы всего
   * завода, то есть правит его не тот, кто ведёт план, а тот, кому владелец
   * это доверил. Роль его не даёт (как `repair_stage_templates.edit`).
   */
  ProductionProgramSignatureTemplatesEdit: 'production_program.signature_templates.edit',

  // Детский модуль: карточки детей сотрудников. Видеть и вести может только суперадмин
  // и хозяин модуля (владелец 21.11.2026): даты рождения и признаки детей — персональные
  // данные, и видеть их должен узкий круг, а не вся программа. Права выдаются поимённо.
  ChildrenView: 'children.view',
  ChildrenEdit: 'children.edit',
  // Организационный модуль: мероприятия, журнал выдачи подарков, призов и грамот.
  OrganizationView: 'organization.view',
  OrganizationEdit: 'organization.edit',
  // Модуль печатных форм (промты КАРМАНА #4/#5). Смотреть шаблоны печати может
  // всякий, кто печатает; править СВОЙ личный шаблон — тоже (свой блок настроек
  // под себя), а ОБЩИЙ шаблон — как справочник (erp.dictionary.edit).
  PrintFormsView: 'print_forms.view',
  PrintFormsEdit: 'print_forms.edit',
} as const;

export type PermissionCode = (typeof PermissionCode)[keyof typeof PermissionCode];

export type PermissionMeta = {
  code: PermissionCode;
  group: string;
  titleRu: string;
  descriptionRu?: string;
  adminOnly?: boolean;
};

// Centralized RU labels for permissions shown in Admin UI.
export const PERMISSION_CATALOG: PermissionMeta[] = [
  {
    code: PermissionCode.AdminUsersManage,
    group: 'Администрирование',
    titleRu: 'Управление пользователями и правами',
    descriptionRu: 'Доступ к созданию пользователей, изменению ролей и настройке прав доступа.',
    adminOnly: true,
  },
  {
    code: PermissionCode.ClientsManage,
    group: 'Администрирование',
    titleRu: 'Управление настройками клиентов',
    descriptionRu: 'Удалённое управление обновлениями и логированием клиентов.',
    adminOnly: true,
  },

  { code: PermissionCode.EmployeesView, group: 'Сотрудники', titleRu: 'Просмотр сотрудников' },
  { code: PermissionCode.EmployeesCreate, group: 'Сотрудники', titleRu: 'Добавление/редактирование сотрудников' },
  { code: PermissionCode.EmployeesPositionEdit, group: 'Сотрудники', titleRu: 'Изменение должностей сотрудников' },
  { code: PermissionCode.EmployeesSizesEdit, group: 'Сотрудники', titleRu: 'Изменение размеров сотрудника' },
  { code: PermissionCode.EmployeesDedupe, group: 'Сотрудники', titleRu: 'Обработка дублей сотрудников' },

  { code: PermissionCode.MasterDataView, group: 'Справочники', titleRu: 'Просмотр справочников (мастер-данные)' },
  { code: PermissionCode.MasterDataEdit, group: 'Справочники', titleRu: 'Редактирование справочников (мастер-данные)' },

  {
    code: PermissionCode.ContractsEdit,
    group: 'Договоры и контрагенты',
    titleRu: 'Редактирование договоров и контрагентов',
    descriptionRu: 'Создание/редактирование/удаление контрактов и контрагентов. Выдаётся отдельно от «Редактирования справочников».',
  },

  { code: PermissionCode.ServicesEdit, group: 'Снабжение', titleRu: 'Редактирование услуг' },

  { code: PermissionCode.EnginesView, group: 'Двигатели', titleRu: 'Просмотр двигателей' },
  { code: PermissionCode.EnginesEdit, group: 'Двигатели', titleRu: 'Создание/редактирование двигателей' },

  { code: PermissionCode.ProductsView, group: 'Изделия', titleRu: 'Просмотр изделий (продукции)' },
  { code: PermissionCode.ProductsEdit, group: 'Изделия', titleRu: 'Создание/редактирование изделий' },

  { code: PermissionCode.OperationsView, group: 'Операции', titleRu: 'Просмотр операций (таймлайн)' },
  { code: PermissionCode.OperationsEdit, group: 'Операции', titleRu: 'Создание/редактирование операций (таймлайн)' },
  {
    code: PermissionCode.WorkSheetsEdit,
    group: 'Операции',
    titleRu: 'Этапы работ: заполнение строк',
    descriptionRu: 'Добавлять, править и удалять строки этапов работ. Роль права не даёт — выдаётся поимённо. Смотреть этапы работ могут все, у кого есть просмотр операций.',
  },
  {
    code: PermissionCode.WorkSheetTypesEdit,
    group: 'Операции',
    titleRu: 'Этапы работ: ведение видов работ (справочник)',
    descriptionRu: 'Заводить, править и архивировать виды работ и их колонки. Роль права не даёт — выдаётся поимённо.',
  },
  {
    code: PermissionCode.RepairStageTemplatesEdit,
    group: 'Операции',
    titleRu: 'Этапы ремонта: ведение шаблона (справочник)',
    descriptionRu: 'Заводить этапы, править названия и двигать приоритет. Роль права не даёт — выдаётся поимённо.',
  },

  { code: PermissionCode.DefectActView, group: 'Акт дефектовки', titleRu: 'Просмотр акта дефектовки' },
  { code: PermissionCode.DefectActEdit, group: 'Акт дефектовки', titleRu: 'Редактирование акта дефектовки' },
  { code: PermissionCode.DefectActPrint, group: 'Акт дефектовки', titleRu: 'Печать акта дефектовки' },

  { code: PermissionCode.SupplyRequestsView, group: 'Заявки', titleRu: 'Просмотр заявок в снабжение' },
  { code: PermissionCode.SupplyRequestsCreate, group: 'Заявки', titleRu: 'Создание заявок в снабжение' },
  { code: PermissionCode.SupplyRequestsEdit, group: 'Заявки', titleRu: 'Редактирование заявок в снабжение' },
  { code: PermissionCode.SupplyRequestsSign, group: 'Заявки', titleRu: 'Подпись заявок (руководитель)' },
  { code: PermissionCode.SupplyRequestsDirectorApprove, group: 'Заявки', titleRu: 'Одобрение заявок (директор)' },
  { code: PermissionCode.SupplyRequestsAccept, group: 'Заявки', titleRu: 'Принятие заявок к исполнению (снабжение)' },
  { code: PermissionCode.SupplyRequestsFulfill, group: 'Заявки', titleRu: 'Исполнение заявок (снабжение)' },
  { code: PermissionCode.SupplyRequestsPrint, group: 'Заявки', titleRu: 'Печать заявок' },
  { code: PermissionCode.WorkOrdersView, group: 'Наряды', titleRu: 'Просмотр нарядов' },
  { code: PermissionCode.WorkOrdersCreate, group: 'Наряды', titleRu: 'Создание нарядов' },
  { code: PermissionCode.WorkOrdersEdit, group: 'Наряды', titleRu: 'Редактирование нарядов' },
  { code: PermissionCode.WorkOrdersPrint, group: 'Наряды', titleRu: 'Печать нарядов' },
  {
    code: PermissionCode.WorkOrdersClose,
    group: 'Наряды',
    titleRu: 'Закрытие нарядов (с проводкой движений)',
    descriptionRu: 'Закрытие наряда автоматически создаёт и проводит складской документ (repair_recovery или assembly_consumption).',
  },
  {
    code: PermissionCode.WorkOrdersRevert,
    group: 'Наряды',
    titleRu: 'Сторнирование закрытого наряда',
    descriptionRu: 'Создаёт зеркальную сторнирующую запись для движений, проведённых при закрытии наряда.',
  },
  {
    code: PermissionCode.WorkOrdersAssemblyShortageApprove,
    group: 'Наряды',
    titleRu: 'Согласование выдачи сборочного наряда при дефиците',
    descriptionRu: 'Разрешает начать работу без резерва; отрицательные остатки и проведение без полного наличия по-прежнему запрещены.',
  },

  {
    code: PermissionCode.EnginesDisassembleConfirm,
    group: 'Двигатели',
    titleRu: 'Подтверждение разборки двигателя',
    descriptionRu: 'Проведение документа engine_dismantling — оприходование годных деталей в ремфонд и утиля в утиль.',
  },

  {
    code: PermissionCode.WorkshopsManage,
    group: 'Справочники',
    titleRu: 'Управление справочником цехов',
    adminOnly: true,
  },
  {
    code: PermissionCode.WorkshopRepairTemplatesEdit,
    group: 'Справочники',
    titleRu: 'Редактирование шаблонов ремонта цехов',
    descriptionRu: 'Изменение списка деталей в шаблоне «Ремонт по шаблону цеха». Чтение шаблона доступно всем с правом «Создание нарядов» (нужно для autofill при создании наряда).',
    adminOnly: true,
  },
  {
    code: PermissionCode.WorkOrderTemplatesEdit,
    group: 'Справочники',
    titleRu: 'Редактирование шаблонов нарядов',
    // Не admin-only с 2026-08-12 (решение владельца): шаблон наряда — это цеховая
    // заготовка «как мы обычно выписываем наряд», и собирать её должен тот, кто наряды
    // выписывает. Держать её за админом значило гонять мастера к администратору из-за
    // смены одной подписи.
    descriptionRu: 'Создание/изменение/удаление универсальных шаблонов нарядов (предзаполнение полей и строк, набор подписей, скрытие неактуальных полей). Шаблоны общие на завод — правка видна всем.',
  },
  {
    code: PermissionCode.EngineActTemplatesEdit,
    group: 'Справочники',
    titleRu: 'Редактирование шаблонов актов по маркам',
    descriptionRu: 'Создание/изменение/удаление шаблонов актов комплектности/дефектовки по марке двигателя (состав комиссии, гриф «Утверждаю», пункты «Состояние при поступлении»). Применение шаблона доступно всем с правом «Просмотр операций».',
    adminOnly: true,
  },

  {
    code: PermissionCode.WarehouseLocationsView,
    group: 'Справочники',
    titleRu: 'Просмотр справочника складских локаций',
    descriptionRu: 'Видеть таблицу «Склады и цеха»: системные локации, цеха и пользовательские склады.',
  },
  {
    code: PermissionCode.WarehouseLocationsManage,
    group: 'Справочники',
    titleRu: 'Управление справочником складских локаций',
    descriptionRu: 'Создание/редактирование/удаление пользовательских складов (regular). Системные и цеха правятся через свои разделы.',
    adminOnly: true,
  },

  {
    code: PermissionCode.WarehouseAssemblyReturn,
    group: 'Склад',
    titleRu: 'Возврат деталей из сборки',
    descriptionRu: 'Создание документа assembly_return: возврат в ремфонд (rework) или утиль (scrap).',
  },
  {
    code: PermissionCode.MovementsRevert,
    group: 'Склад',
    titleRu: 'Сторнирование движения склада',
    descriptionRu: 'Сторно проведённого складского документа: авто-документ с зеркальными reversal-движениями по всем строкам.',
    adminOnly: true,
  },

  { code: PermissionCode.ReportsView, group: 'Отчёты', titleRu: 'Просмотр отчётов' },
  { code: PermissionCode.ReportsExport, group: 'Отчёты', titleRu: 'Экспорт отчётов' },
  { code: PermissionCode.ReportsPrint, group: 'Отчёты', titleRu: 'Печать отчётов/карт' },

  { code: PermissionCode.SyncUse, group: 'Синхронизация', titleRu: 'Использование синхронизации' },
  { code: PermissionCode.UpdatesUse, group: 'Изменения', titleRu: 'Доступ к модулю «Изменения»' },

  { code: PermissionCode.FilesView, group: 'Файлы', titleRu: 'Просмотр/скачивание файлов' },
  { code: PermissionCode.FilesUpload, group: 'Файлы', titleRu: 'Загрузка файлов' },
  { code: PermissionCode.FilesDelete, group: 'Файлы', titleRu: 'Удаление файлов' },

  { code: PermissionCode.PartsView, group: 'Детали', titleRu: 'Просмотр деталей' },
  { code: PermissionCode.PartsCreate, group: 'Детали', titleRu: 'Создание деталей' },
  { code: PermissionCode.PartsEdit, group: 'Детали', titleRu: 'Редактирование деталей' },
  { code: PermissionCode.PartsDelete, group: 'Детали', titleRu: 'Удаление деталей' },
  { code: PermissionCode.PartsFilesUpload, group: 'Детали', titleRu: 'Загрузка файлов к деталям' },
  { code: PermissionCode.PartsFilesDelete, group: 'Детали', titleRu: 'Удаление файлов у деталей' },

  { code: PermissionCode.ErpDictionaryView, group: 'ERP', titleRu: 'Просмотр справочников ERP' },
  { code: PermissionCode.ErpDictionaryEdit, group: 'ERP', titleRu: 'Редактирование справочников ERP' },
  { code: PermissionCode.ErpCardsView, group: 'ERP', titleRu: 'Просмотр карточек ERP' },
  { code: PermissionCode.ErpCardsEdit, group: 'ERP', titleRu: 'Редактирование карточек ERP' },
  { code: PermissionCode.ErpDocumentsView, group: 'ERP', titleRu: 'Просмотр документов ERP' },
  { code: PermissionCode.ErpDocumentsEdit, group: 'ERP', titleRu: 'Редактирование документов ERP' },
  { code: PermissionCode.ErpDocumentsPost, group: 'ERP', titleRu: 'Проведение документов ERP' },
  { code: PermissionCode.ErpRegistersView, group: 'ERP', titleRu: 'Просмотр регистров ERP' },
  { code: PermissionCode.ErpJournalsView, group: 'ERP', titleRu: 'Просмотр журналов ERP' },

  { code: PermissionCode.ChatUse, group: 'Чат', titleRu: 'Использование чата' },
  { code: PermissionCode.ChatExport, group: 'Чат', titleRu: 'Экспорт сообщений чата (админ)', adminOnly: true },
  { code: PermissionCode.ChatAdminView, group: 'Чат', titleRu: 'Просмотр всех чатов (включая приватные, админ)', adminOnly: true },

  {
    code: PermissionCode.AuditView,
    group: 'Администрирование',
    titleRu: 'Журнал действий пользователей',
    descriptionRu:
      'Кто что открывал и правил, и история изменений в карточках. У супер-админа есть всегда; остальным выдаётся здесь — программист для этого больше не нужен.',
    adminOnly: true,
  },

  {
    code: PermissionCode.DeletedRestore,
    group: 'Администрирование',
    titleRu: 'Восстановление удалённого',
    descriptionRu:
      'Возвращать удалённые объекты и удалять их окончательно («Удалённое за 3 дня»). У супер-админа есть всегда; остальным выдаётся здесь.',
    adminOnly: true,
  },

  { code: PermissionCode.TimesheetView, group: 'Табель', titleRu: 'Просмотр табеля учёта рабочего времени' },
  {
    code: PermissionCode.TimesheetCreate,
    group: 'Табель',
    titleRu: 'Создание табеля',
    descriptionRu:
      'Заводить свой табель по цеху/подразделению. Входит в базу оператора: табель нужен каждому, кто ведёт учёт рабочего времени.',
  },
  { code: PermissionCode.TimesheetEdit, group: 'Табель', titleRu: 'Ведение табеля (редактирование)' },
  { code: PermissionCode.TimesheetPrint, group: 'Табель', titleRu: 'Печать/экспорт табеля' },

  {
    code: PermissionCode.ProductionProgramView,
    group: 'Производственная программа',
    titleRu: 'Просмотр производственной программы (ПП)',
    descriptionRu: 'Видеть планы производства на две недели/месяц и печатать их. Право есть у всех, кто работает в программе.',
  },
  {
    code: PermissionCode.ProductionProgramEdit,
    group: 'Производственная программа',
    titleRu: 'Ведение производственной программы (ПП)',
    descriptionRu:
      'Создавать и править планы производства: строки плана, состояния, отгрузка, подписи. ' +
      'Роль этого права не даёт никому — производственный план ведут трое, названные владельцем поимённо.',
  },
  {
    code: PermissionCode.ProductionProgramSignatureTemplatesEdit,
    group: 'Производственная программа',
    titleRu: 'Шаблон подписей ПП по умолчанию',
    descriptionRu:
      'Вести общий для завода шаблон подписей производственной программы: заводить, править и ' +
      'выбирать шаблон по умолчанию, который подставляется в новые планы. ' +
      'Роль этого права не даёт никому — выдаётся поимённо.',
  },
  {
    code: PermissionCode.ChildrenView,
    group: 'Детский модуль',
    titleRu: 'Просмотр карточек детей',
    descriptionRu:
      'Видеть список детей сотрудников, их карточки, возраст и признаки отбора. ' +
      'Право не даёт ни одна роль: только суперадмин и хозяин модуля (выдаётся поимённо).',
  },
  {
    code: PermissionCode.ChildrenEdit,
    group: 'Детский модуль',
    titleRu: 'Ведение карточек детей',
    descriptionRu:
      'Заводить и править карточки детей: ФИО, дата рождения, пол, признаки отбора, связь с родителем.',
  },
  {
    code: PermissionCode.OrganizationView,
    group: 'Организационный модуль',
    titleRu: 'Просмотр организационного модуля',
    descriptionRu:
      'Видеть мероприятия, журнал выдачи подарков, призов и грамот. Право есть у всех, кто работает в программе; ' +
      'вести модуль может хозяин (выдаётся поимённо).',
  },
  {
    code: PermissionCode.OrganizationEdit,
    group: 'Организационный модуль',
    titleRu: 'Ведение организационного модуля',
    descriptionRu: 'Заводить мероприятия, вести отборы и записывать выдачу подарков, призов и грамот.',
  },
  {
    code: PermissionCode.PrintFormsView,
    group: 'Печатные формы',
    titleRu: 'Просмотр печатных форм',
    descriptionRu: 'Видеть шаблоны печатных форм и печатать по ним.',
  },
  {
    code: PermissionCode.PrintFormsEdit,
    group: 'Печатные формы',
    titleRu: 'Правка своих шаблонов печати',
    descriptionRu: 'Создавать и править свои личные шаблоны печатных форм. Общие шаблоны правится отдельно — правом на справочники.',
  },
];

export const PERM_META_BY_CODE: Record<string, PermissionMeta> = Object.fromEntries(
  PERMISSION_CATALOG.map((p) => [p.code, p]),
);

export function permTitleRu(code: string): string {
  return PERM_META_BY_CODE[code]?.titleRu ?? code;
}

export function permGroupRu(code: string): string {
  return PERM_META_BY_CODE[code]?.group ?? 'Прочее';
}

export function permAdminOnly(code: string): boolean {
  return PERM_META_BY_CODE[code]?.adminOnly === true;
}

// ── RBAC roles (level × work-area) ──────────────────────────────────
// Two axes: the LEVEL (how much power: superadmin/admin/operator/none) and,
// for operators, the WORK-AREA (where edit is allowed). View is broad by
// default; edit is scoped to the area. RBAC #474 — docs/plans/operator-rbac.md.

export const SystemRole = {
  Superadmin: 'superadmin',
  Admin: 'admin',
  Engineer: 'engineer',
  Technolog: 'technolog',
  Master: 'master',
  Supply: 'supply',
  Storekeeper: 'storekeeper',
  Timekeeper: 'timekeeper',
  Viewer: 'viewer',
  // Legacy operator tier (≈ full minus admin-only). Kept so migration is
  // additive — existing operators keep working until reassigned per-login.
  User: 'user',
  Pending: 'pending',
  Employee: 'employee',
} as const;
export type SystemRole = (typeof SystemRole)[keyof typeof SystemRole];

export type SystemRoleMeta = {
  key: SystemRole;
  titleRu: string;
  kind: 'admin' | 'operator' | 'system';
};

export const SYSTEM_ROLE_CATALOG: SystemRoleMeta[] = [
  { key: 'superadmin', titleRu: 'Суперадминистратор', kind: 'admin' },
  { key: 'admin', titleRu: 'Администратор', kind: 'admin' },
  { key: 'engineer', titleRu: 'Двигателист', kind: 'operator' },
  { key: 'technolog', titleRu: 'Технолог', kind: 'operator' },
  { key: 'master', titleRu: 'Мастер (наряды)', kind: 'operator' },
  { key: 'supply', titleRu: 'Снабжение/ПЭО', kind: 'operator' },
  { key: 'storekeeper', titleRu: 'Кладовщик', kind: 'operator' },
  { key: 'timekeeper', titleRu: 'Табельщик', kind: 'operator' },
  { key: 'viewer', titleRu: 'Наблюдатель', kind: 'operator' },
  { key: 'user', titleRu: 'Пользователь (полный доступ, устар.)', kind: 'system' },
  { key: 'pending', titleRu: 'Ожидает подтверждения', kind: 'system' },
  { key: 'employee', titleRu: 'Сотрудник (без доступа)', kind: 'system' },
];

export function systemRoleTitleRu(role: string): string {
  const r = String(role || '').toLowerCase();
  return SYSTEM_ROLE_CATALOG.find((x) => x.key === r)?.titleRu ?? r;
}

// Read-only footprint shared by every operator role (view + harmless print/sync/chat).
const OPERATOR_BASE_PERMISSIONS: PermissionCode[] = [
  PermissionCode.MasterDataView,
  PermissionCode.SupplyRequestsView,
  PermissionCode.SupplyRequestsPrint,
  PermissionCode.WorkOrdersView,
  PermissionCode.WorkOrdersPrint,
  PermissionCode.EnginesView,
  // Просмотр изделий — в базу оператора наравне с двигателями: изделие видно
  // всем, кто видит производство (заказ владельца 09.12.2026).
  PermissionCode.ProductsView,
  PermissionCode.OperationsView,
  PermissionCode.DefectActView,
  PermissionCode.DefectActPrint,
  PermissionCode.WarehouseLocationsView,
  PermissionCode.ReportsView,
  PermissionCode.ReportsExport,
  PermissionCode.ReportsPrint,
  PermissionCode.PartsView,
  PermissionCode.ErpDictionaryView,
  PermissionCode.ErpCardsView,
  PermissionCode.ErpDocumentsView,
  PermissionCode.ErpRegistersView,
  PermissionCode.ErpJournalsView,
  PermissionCode.EmployeesView,
  // Шаблоны нарядов правит тот, кто наряды выписывает (решение владельца 2026-08-12):
  // право входит в базу оператора, а не выдаётся админом поштучно.
  PermissionCode.WorkOrderTemplatesEdit,
  PermissionCode.FilesView,
  PermissionCode.TimesheetView,
  PermissionCode.TimesheetPrint,
  // Табель заводит и ведёт каждый, кто работает в программе (владелец 13.11.2026):
  // свой табель по своему цеху/подразделению. Право само по себе безопасно: границу
  // «чужие табели только смотреть» держит АВТОРСТВО на сервере
  // (timesheetService.canEditTimesheet), а не право роли.
  PermissionCode.TimesheetCreate,
  PermissionCode.TimesheetEdit,
  PermissionCode.SyncUse,
  PermissionCode.UpdatesUse,
  PermissionCode.ChatUse,
  // Производственная программа (ПП): план читает весь завод — это документ, по
  // которому видно, что делает цех (владелец 21.11.2026: «доступ у всех, то есть
  // как у наблюдателя»). Право на ВЕДЕНИЕ плана ни одной роли не достаётся — выдаётся
  // поимённо (см. `defaultPermissionsForRole` в backend).
  PermissionCode.ProductionProgramView,
  // Организационный отдел (мероприятия, журнал выдачи подарков, призов и грамот) видят
  // ВСЕ, кто работает в программе, — право на просмотр в базе оператора. А вот «Дети»
  // и данные о детях — только суперадмин и хозяин модуля (владелец 21.11.2026): права
  // на детей в базе оператора НЕТ, они выдаются поимённо.
  PermissionCode.OrganizationView,
  // Модуль печатных форм: шаблоны нужны всем, кто печатает, — иначе печать выпадала бы
  // из правды «у кого-то есть свой шаблон, у кого-то нет».
  PermissionCode.PrintFormsView,
];

// Edit footprint per operator role, added on top of the read-only base.
// Includes legitimate cascade ops (e.g. technolog edits engines too) so a
// closed area doesn't break the operator's own scenario (brain #015).
const OPERATOR_ROLE_EDIT: Record<string, PermissionCode[]> = {
  engineer: [
    PermissionCode.EnginesEdit,
    PermissionCode.EnginesDisassembleConfirm,
    // Изделия ведёт цех наравне с двигателями: редуктор и каркас по заказу —
    // та же работа мастера (заказ владельца 09.12.2026).
    PermissionCode.ProductsEdit,
    PermissionCode.OperationsEdit,
    PermissionCode.DefectActEdit,
    PermissionCode.FilesUpload,
    // Свой шаблон печати — под себя: свой набор блоков на карточке двигателя.
    PermissionCode.PrintFormsEdit,
  ],
  technolog: [
    PermissionCode.PartsCreate,
    PermissionCode.PartsEdit,
    PermissionCode.PartsDelete,
    PermissionCode.PartsFilesUpload,
    PermissionCode.PartsFilesDelete,
    PermissionCode.MasterDataEdit,
    PermissionCode.EnginesEdit,
    PermissionCode.FilesUpload,
    PermissionCode.FilesDelete,
    PermissionCode.PrintFormsEdit,
  ],
  master: [
    PermissionCode.WorkOrdersCreate,
    PermissionCode.WorkOrdersEdit,
    PermissionCode.WorkOrdersClose,
    PermissionCode.WorkOrdersRevert,
    PermissionCode.WarehouseAssemblyReturn,
    // Изделия — мастер ведёт их этапы и приходы/расходы (заказ владельца 09.12.2026).
    PermissionCode.ProductsEdit,
    PermissionCode.OperationsEdit,
    PermissionCode.ServicesEdit,
    PermissionCode.FilesUpload,
    PermissionCode.PrintFormsEdit,
  ],
  supply: [
    PermissionCode.SupplyRequestsCreate,
    PermissionCode.SupplyRequestsEdit,
    PermissionCode.FilesUpload,
    PermissionCode.PrintFormsEdit,
  ],
  // Складские документы (приход/расход/перемещение/инвентаризация) с проведением
  // и номенклатура; заявки в снабжение — кладовщик заказывает пополнение.
  // Ячейки склада (warehouse_locations.manage) намеренно НЕ здесь — admin-only clamp.
  storekeeper: [
    PermissionCode.ErpDocumentsEdit,
    PermissionCode.ErpDocumentsPost,
    PermissionCode.ErpDictionaryEdit,
    PermissionCode.SupplyRequestsCreate,
    PermissionCode.SupplyRequestsEdit,
    PermissionCode.FilesUpload,
    // Должность сотрудника — по решению владельца (2026-11-03): кладовщик
    // правит должности, чтобы норма приказа подбиралась по должности. Кадровую
    // карточку целиком это право не открывает.
    PermissionCode.EmployeesPositionEdit,
    // Размеры сотрудника (решение владельца 19.11.2026): кладовщик меряет при выдаче СИЗ
    // и вносит их сам — из карточки СИЗ, где они и живут.
    PermissionCode.EmployeesSizesEdit,
    // Дубли сотрудников — по решению владельца (09.11.2026): кладовщик разбирает
    // дубли одной кнопкой (анализ, слияние, удаление дубля). Право узкое:
    // кадровую карточку целиком оно не открывает.
    PermissionCode.EmployeesDedupe,
    // Свой шаблон печати СИЗ — под свой бланк выдачи.
    PermissionCode.PrintFormsEdit,
  ],
  // Табельщик — по должности: он заводит и ведёт табели первым, но отдельного права
  // сверх общей базы у него нет — границу «чужие табели только смотреть» держит авторство.
  timekeeper: [PermissionCode.TimesheetEdit, PermissionCode.PrintFormsEdit],
  viewer: [],
};

export function isOperatorRole(role: string): boolean {
  return Object.prototype.hasOwnProperty.call(OPERATOR_ROLE_EDIT, String(role || '').toLowerCase());
}

/**
 * Which roles an actor may ASSIGN to an account (create / edit / approve
 * pending). Single source for the backend validation and both admin UIs.
 * Operator roles and no-access 'employee' — any admin tier; 'admin' — only the
 * superadmin. Never assignable: 'user' (legacy full access, retired from
 * assignment), 'pending' (registration state, not a grant), 'superadmin'
 * (bootstrap-only, bound to the owner login).
 */
export function isAssignableSystemRole(actorRole: string, role: string): boolean {
  const r = String(role || '').toLowerCase();
  if (isOperatorRole(r) || r === 'employee') return true;
  if (r === 'admin') return String(actorRole || '').toLowerCase() === 'superadmin';
  return false;
}

// Permission map for an operator role (view base + its edit footprint), or
// null for non-operator roles (superadmin/admin/user/pending/employee — the
// backend handles those with its full/none logic and admin-only clamping).
export function operatorRolePermissions(role: string): Record<string, boolean> | null {
  const r = String(role || '').toLowerCase();
  const edit = OPERATOR_ROLE_EDIT[r];
  if (!edit) return null;
  const out: Record<string, boolean> = {};
  for (const code of OPERATOR_BASE_PERMISSIONS) out[code] = true;
  for (const code of edit) out[code] = true;
  return out;
}
