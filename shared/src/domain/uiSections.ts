// Единый реестр разделов UI: TabId/MenuTabId и их русские названия.
// Перенесён из electron-app renderer (ui/layout/Tabs.tsx) в shared, чтобы backend
// (еженедельный дайджест, отчёты ИИваныча) переводил технические ключи вкладок в
// человеческие названия тем же словарём, что и меню клиента — без второй копии канона.
// Renderer реэкспортирует всё отсюда (Tabs.tsx), визуальные пресеты остались там.

export type TabId =
  | 'history'
  | 'engines'
  | 'file_search'
  | 'engine_rmz_numbers'
  // Заезды двигателя (этап A): один заезд — одна карточка списка (обычный / повторный /
  // по рекламации); данные — реестр erp_engine_visits.
  | 'engine_visits'
  | 'production_program'
  | 'work_sheets'
  | 'work_sheet'
  | 'assembly_forecast'
  | 'engine'
  | 'engine_brands'
  | 'engine_brand'
  | 'engine_brand_groups'
  | 'engine_brand_group'
  | 'counterparties'
  | 'counterparty'
  | 'products'
  | 'product'
  | 'services'
  | 'services_by_brand'
  | 'service_price_orders'
  | 'service'
  | 'nomenclature'
  | 'nomenclature_item'
  | 'parts_dedupe'
  | 'empty_cards'
  | 'drafts'
  | 'stock_balances'
  | 'stock_receipts'
  | 'stock_issues'
  | 'stock_transfers'
  | 'stock_documents'
  | 'stock_document'
  | 'stock_inventory'
  | 'repair_fund_audit'
  | 'part_instances'
  // Партии деталей по позиции договора (решение владельца 25.12.2026): количественный
  // учёт по этапам, одна карточка на позицию, а не на каждую деталь.
  | 'part_lots'
  | 'warehouse_analytics'
  | 'ppe_cards'
  | 'ppe_card'
  | 'ppe_norms'
  | 'ppe_groups'
  | 'ppe_collective'
  | 'ppe_import'
  | 'ppe_stock'
  | 'ppe_reports'
  | 'ppe_vacations'
  | 'workshop_stats'
  | 'custom_reports'
  | 'report_templates'
  | 'engine_assembly_bom'
  | 'repair_norms'
  | 'engine_assembly_bom_item'
  | 'contracts'
  | 'contract'
  | 'requests'
  | 'request'
  | 'work_orders'
  | 'work_order'
  | 'work_order_templates'
  | 'parts'
  | 'tools'
  | 'tool_accounting'
  | 'tool'
  | 'tool_properties'
  | 'tool_property'
  | 'employees'
  | 'employee'
  | 'children'
  | 'organization'
  | 'print_forms'
  | 'print_documents'
  | 'access_sections'
  | 'timesheets'
  | 'timesheet'
  | 'changes'
  | 'auth'
  | 'reports'
  | 'report_preset'
  | 'masterdata'
  | 'workshops'
  | 'warehouses_admin'
  | 'warehouse_locations'
  | 'admin'
  // Управление пользователями (перенос экрана веб-админа в общий рендерер,
  // этап 6 нити веб-паритета): поиск по людям вместо прокрутки списка —
  // заказ владельца 23.11.2026.
  | 'admin_users'
  // Админ-консоль супер-админа (клиенты парка, диагностика, статистика) —
  // экраны старого веб-админа, перенесённые в общий рендерер 15.12.2026.
  | 'admin_console'
  | 'audit'
  // «Удалённое за 3 дня» (промт КАРМАНА #169): удалённые объекты с восстановлением.
  | 'deleted'
  // `opencode_nodes` — вырезанный раздел (модуль удалён 19.10.2026), ключ остаётся ради
  // старых строк истории визитов: без него оператор увидел бы «opencode_nodes» вместо названия.
  // В меню раздела нет — он убран из DEFAULT_GROUP_TABS.
  | 'opencode_nodes'
  | 'notes'
  | 'settings'
  | 'user_screens'
  | 'user_screen'
  // Изделия (продукция) — заказ владельца 09.12.2026: редукторы, каркасы и прочая
  // продукция ведутся по своим этапам, отдельно от двигателей.
  //
  // ⚠️ Ключи `products`/`product` УЖЕ ЗАНЯТЫ номенклатурой (справочник товаров) —
  // поэтому у изделия свои ключи `product_items`/`product_item`. Переиспользование
  // показало бы изделие под названием «Товары» и смешало бы два разных раздела.
  | 'product_items'
  | 'product_item'
  // Карта функций программы (заказ владельца 10.12.2026): экран-карта — какие в
  // программе разделы, модули, списки, действия и сущности, как они называются в
  // исходниках и как связаны. Данные — `docs/feature-map/modules.json`.
  | 'feature_map';

export type MenuTabId = Exclude<
  TabId,
  | 'engine'
  | 'work_sheet'
  | 'request'
  | 'work_order'
  | 'employee'
  | 'contract'
  | 'engine_brand'
  | 'engine_brand_group'
  | 'product'
  // Карточка изделия — детальная вкладка, пункт меню у неё — `product_items`.
  | 'product_item'
  | 'service'  | 'nomenclature_item'
  | 'stock_document'
  | 'counterparty'
  | 'ppe_card'
  | 'tool'
  | 'tool_property'
  | 'tool_properties'
  | 'report_preset'
  | 'engine_assembly_bom_item'
  | 'timesheet'
  | 'user_screen'
>;

/** Maps detail tabs to their parent menu tab so the correct section button stays highlighted. */
const PARENT_TAB: Record<string, MenuTabId> = {
  engine: 'engines',
  work_sheet: 'work_sheets',
  engine_brand: 'engine_brands',
  engine_brand_group: 'engine_brand_groups',
  work_order: 'work_orders',
  // `part` больше не TabId (карточка детали живёт вкладкой номенклатуры), но ключ
  // остаётся: в истории визитов и статистике лежат старые строки с `part`, и без него
  // они показывались бы оператору как «part» вместо «Детали».
  part: 'parts',
  tool: 'tools',
  tool_property: 'tools',
  tool_properties: 'tools',
  employee: 'employees',
  contract: 'contracts',
  counterparty: 'counterparties',
  product: 'nomenclature',
  // Изделие — карточка изделия, а не товар: свой родительский раздел.
  product_item: 'product_items',
  service: 'nomenclature',
  nomenclature_item: 'nomenclature',
  stock_document: 'stock_documents',
  ppe_card: 'ppe_cards',
  engine_assembly_bom_item: 'engine_assembly_bom',
  request: 'requests',
  report_preset: 'reports',
  timesheet: 'timesheets',
  user_screen: 'user_screens',
};

/**
 * Ключи карточек (детальных вкладок) — те, что клиент пишет в журнал при открытии
 * карточки (`ui.card_open`, `payload.label`). Журнал обязан называть раздел для каждого:
 * иначе строка падает в «Прочее» («Выполнил действие»).
 */
export const CARD_TAB_KEYS: readonly string[] = Object.keys(PARENT_TAB);

// Pre-computed set for O(1) lookup
const menuTabSet = new Set<MenuTabId>([
  'history',
  'masterdata',
  'contracts',
  'changes',
  'engines',
  'file_search',
  'engine_rmz_numbers',
  'engine_visits',
  // Изделия (продукция) — свой раздел рядом с двигателями (заказ владельца
  // 09.12.2026). Без записи в реестре раздел не разрешался бы: `resolveMenuTab`
  // вернул бы null, и плитка «Изделия» не подсвечивалась бы активной.
  'product_items',
  'production_program',
  'work_sheets',
  'assembly_forecast',
  'engine_brands',
  'engine_brand_groups',
  'counterparties',
  'requests',
  'work_orders',
  'work_order_templates',
  'parts',
  'tools',
  'tool_accounting',
  'products',
  'services',
  'services_by_brand',
  'service_price_orders',
  'nomenclature',
  'parts_dedupe',
  'stock_balances',
  'stock_documents',
  'stock_receipts',
  'stock_issues',
  'stock_transfers',
  'stock_inventory',
  'repair_fund_audit',
  'part_instances',
  'part_lots',
  'warehouse_analytics',
  'ppe_cards',
  'ppe_norms',
  'ppe_groups',
  'ppe_collective',
  'ppe_import',
  'ppe_stock',
  'ppe_reports',
  'ppe_vacations',
  'workshop_stats',
  'engine_assembly_bom',
  'repair_norms',
  'employees',
  'children',
  'organization',
  'print_forms',
  'print_documents',
  'timesheets',
  'access_sections',
  'reports',
  'custom_reports',
  'report_templates',
  'audit',
  'admin_users',
  'admin_console',
  'deleted',
  // empty_cards/drafts отсутствовали в реестре renderer'а — их визиты оставались бы
  // непереведёнными ключами в статистике, хотя это обычные пункты меню «Контроль».
  'empty_cards',
  'drafts',
  'admin',
  'opencode_nodes',
  'auth',
  'notes',
  'settings',
  'workshops',
  'warehouses_admin',
  'warehouse_locations',
  'user_screens',
  // Карта функций — отдельный раздел: владелец открывает её, чтобы дать точное
  // задание на доработку (как этот раздел называется в исходниках и где лежит).
  'feature_map',
]);

/**
 * Разделы, которые лежат в левой панели у ВСЕХ операторов по умолчанию (владелец
 * 13.11.2026: «многие клиенты так и сидят с пустой колонкой слева»). Список двигателей,
 * список контрактов и табель рабочего времени — самые востребованные экраны, и они
 * должны быть в руке у каждого. Это НЕ личный выбор: дефолт живёт в реестре разделов,
 * а снятие оператора запоминается отдельно (см. `sectionFavorites.ts` в main) — иначе
 * «по умолчанию» означало бы «до первого перезапуска».
 */
export const DEFAULT_SECTION_FAVORITES: readonly MenuTabId[] = ['engines', 'contracts', 'timesheets'];

export function resolveMenuTab(tab: string): MenuTabId | null {
  const parent = PARENT_TAB[tab];
  if (parent) return parent;
  return menuTabSet.has(tab as MenuTabId) ? (tab as MenuTabId) : null;
}

export type MenuGroupId =
  | 'history'
  | 'production'
  | 'supply'
  | 'warehouse'
  | 'workwear'
  | 'business'
  | 'people'
  | 'control';

export const GROUP_LABELS: Record<MenuGroupId, string> = {
  history: 'Мой круг',
  production: 'Производство',
  supply: 'Снабжение',
  warehouse: 'Склад',
  workwear: 'Кладовщик',
  business: 'Договоры и контрагенты',
  people: 'Персонал и доступ',
  control: 'Контроль и аналитика',
};

export const MENU_TAB_LABELS: Record<MenuTabId, string> = {
  history: 'Мой круг',
  user_screens: 'Мои экраны',
  masterdata: 'Справочники',
  contracts: 'Контракты',
  changes: 'Изменения',
  engines: 'Двигатели',
  file_search: 'Поиск по файлам',
  engine_rmz_numbers: 'Номера РМЗ',
  engine_visits: 'Заезды',
  production_program: 'Производственная программа',
  work_sheets: 'Этапы ремонта',
  assembly_forecast: 'Прогноз сборки',
  engine_brands: 'Марки двигателей',
  engine_brand_groups: 'Группы марок',
  counterparties: 'Контрагенты',
  requests: 'Заявки',
  work_orders: 'Наряды',
  work_order_templates: 'Шаблоны нарядов',
  parts: 'Детали',
  tools: 'Инструменты',
  tool_accounting: 'Учёт инструментов',
  products: 'Товары',
  // Изделия (продукция) — заказ владельца 09.12.2026. Отдельный раздел от
  // «Товаров» (номенклатуры): изделие ведётся по своим этапам, а товар — это
  // складская позиция.
  product_items: 'Изделия',
  services: 'Услуги',
  services_by_brand: 'Услуги по маркам',
  service_price_orders: 'Приказы о ценах',
  nomenclature: 'Номенклатура',
  parts_dedupe: 'Дубли номенклатуры',
  engine_assembly_bom: 'BOM двигателей',
  repair_norms: 'Нормы ремонта',
  stock_balances: 'Остатки',
  stock_documents: 'Документы',
  stock_receipts: 'Приход',
  stock_issues: 'Расход',
  stock_transfers: 'Перемещения',
  stock_inventory: 'Инвентаризация',
  repair_fund_audit: 'Ревизия ремфонда',
  part_instances: 'Экземпляры деталей',
  part_lots: 'Партии деталей',
  warehouse_analytics: 'Аналитика выпуска',
  ppe_cards: 'Карточки СИЗ',
  ppe_norms: 'Нормы выдачи',
  ppe_groups: 'Группы',
  ppe_collective: 'Коллективная выдача',
  ppe_import: 'Импорт СИЗ',
  ppe_stock: 'Склад СИЗ',
  ppe_reports: 'Отчёты СИЗ',
  ppe_vacations: 'График отпусков',
  workshop_stats: 'Статистика цехов',
  employees: 'Сотрудники',
  children: 'Дети',
  organization: 'Организационное',
  print_forms: 'Печатные формы',
  print_documents: 'Документы и заявки',
  timesheets: 'Табель',
  access_sections: 'Доступы по разделам',
  reports: 'Отчёты',
  custom_reports: 'Мои отчёты',
  report_templates: 'Готовые отчёты',
  audit: 'Журнал',
  admin_users: 'Пользователи',
  admin_console: 'Администрирование',
  deleted: 'Удалённое',
  empty_cards: 'Пустые карточки',
  drafts: 'Черновики',
  admin: 'Админ',
  opencode_nodes: 'OpenCode-узлы',
  auth: 'Вход',
  notes: 'Заметки',
  settings: 'Настройки',
  workshops: 'Цеха',
  warehouses_admin: 'Склады и цеха',
  warehouse_locations: 'Локации',
  // Карта функций: как называются разделы, модули, списки, действия и сущности
  // программы — в меню это обычный раздел «Контроль и аналитика».
  feature_map: 'Карта функций',
};

export const DEFAULT_GROUP_ORDER: MenuGroupId[] = ['history', 'production', 'supply', 'warehouse', 'workwear', 'business', 'people', 'control'];
export const DEFAULT_GROUP_TABS: Record<MenuGroupId, MenuTabId[]> = {
  history: ['history', 'user_screens'],
  production: ['engines', 'product_items', 'file_search', 'engine_rmz_numbers', 'production_program', 'work_sheets', 'assembly_forecast', 'engine_brands', 'engine_brand_groups', 'parts', 'engine_assembly_bom', 'repair_norms', 'tools', 'engine_visits', 'part_lots'],
  supply: ['requests', 'work_orders', 'work_order_templates', 'services', 'services_by_brand', 'service_price_orders', 'tool_accounting'],
  warehouse: ['nomenclature', 'parts_dedupe', 'stock_balances', 'warehouse_locations', 'stock_documents', 'stock_receipts', 'stock_issues', 'stock_transfers', 'stock_inventory', 'repair_fund_audit', 'part_instances', 'warehouse_analytics'],
  workwear: ['ppe_cards', 'ppe_norms', 'ppe_groups', 'ppe_collective', 'ppe_import', 'ppe_stock', 'ppe_reports', 'ppe_vacations'],
  business: ['contracts', 'counterparties'],
  people: ['employees', 'children', 'organization', 'timesheets', 'access_sections', 'admin_users', 'admin_console'],
  control: ['reports', 'custom_reports', 'report_templates', 'print_forms', 'print_documents', 'changes', 'audit', 'deleted', 'notes', 'masterdata', 'workshops', 'workshop_stats', 'warehouses_admin', 'empty_cards', 'drafts', 'admin', 'feature_map'],
};

export function groupForTab(tab: MenuTabId): MenuGroupId {
  for (const groupId of DEFAULT_GROUP_ORDER) {
    if (DEFAULT_GROUP_TABS[groupId].includes(tab)) return groupId;
  }
  return 'control';
}

/**
 * Человеческое название раздела по техническому ключу вкладки (включая detail-вкладки
 * через PARENT_TAB). Незнакомый ключ возвращается в кавычках как есть — оператор из
 * статистики не должен пропадать молча, даже если ключ ещё не в словаре.
 */
export function sectionLabelForTabKey(key: string): string {
  const raw = String(key ?? '').trim();
  if (!raw) return '—';
  const menuTab = resolveMenuTab(raw);
  if (menuTab) return MENU_TAB_LABELS[menuTab];
  return `«${raw}»`;
}
