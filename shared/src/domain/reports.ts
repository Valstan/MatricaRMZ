import type { ReportPrintLayout } from './reportPrintLayout.js';
import type { WorkOrderSignatureDecryptions } from './workOrderSignatures.js';
import { WORK_ORDERS_REPORT_COLUMNS, WORK_ORDERS_REPORT_COLUMN_OPTIONS } from './workOrdersReport.js';
import { SUPPLY_REQUEST_STATUS_LABELS } from './supplyRequest.js';

export type ReportPresetId =
  | 'parts_demand'
  | 'engine_stages'
  | 'work_sheets'
  | 'contracts_finance'
  | 'contracts_deadlines'
  | 'contracts_requisites'
  | 'supply_fulfillment'
  | 'work_order_costs'
  | 'work_order_payroll'
  | 'work_order_payroll_summary'
  | 'work_orders_report'
  | 'organization_structure'
  | 'employees_roster'
  | 'children_roster'
  | 'tools_inventory'
  | 'services_pricelist'
  | 'products_catalog'
  | 'parts_compatibility'
  | 'counterparties_summary'
  | 'engines_list'
  | 'engines_contracts_overview'
  | 'engines'
  | 'engine_flow_by_counterparty'
  | 'warehouse_stock_path_audit'
  | 'assembly_forecast_7d'
  | 'part_movement_journal'
  | 'stock_turnover'
  | 'workshop_throughput'
  | 'engine_readiness_to_assemble'
  | 'defect_returns_summary'
  | 'movement_integrity_audit'
  | 'scrap_register'
  | 'engine_kitting'
  | 'supply_receipt_gap'
  | 'norms_purchase_plan'
  | 'repair_fund_reconciliation'
  | 'contract_payments_matrix'
  | 'payments_overview'
  | 'ppe_summary_sheet'
  | 'ppe_issue_by_person'
  | 'ppe_by_size'
  | 'ppe_unissued'
  | 'ppe_stock_list'
  | 'ppe_request_sheet'
  | 'ppe_issued'
  | 'ppe_writeoffs'
  | 'ppe_operations'
  | 'ppe_recipients'
  | 'ppe_coverage'
  | 'ppe_annual_need'
  | 'assembly_composition'
  | 'assembly_consumed_period'
  | 'part_instance_history'
  | 'part_lots_contract'
  | 'repair_fund_reserves';

export type ReportFilterOption = {
  value: string;
  label: string;
  hintText?: string;
  searchText?: string;
  /**
   * Идентификаторы «родителей» опции для каскадных фильтров: у договора — заказчик,
   * у марки — договоры и заказчики, в которых она встречается. Пусто — опция не участвует
   * в каскаде и при выбранном родителе не показывается (см. `cascadeVisibleOptions`).
   */
  linkedIds?: string[];
};

export type ReportOptionSource =
  | 'contracts'
  | 'brands'
  | 'counterparties'
  | 'employees'
  | 'departments'
  | 'workshops'
  | 'warehouses'
  | 'assemblyBrands'
  | 'assemblySleeves'
  /** Двигатели (все, кроме утильных): подпись №/внутр.№/марка, поиск по номерам. */
  | 'engines'
  /** Контракты для режима «По контрактам» в прогнозе сборки: подпись № / внутр. / заказчик и поиск по номерам. */
  | 'assembly_forecast_contracts'
  /** Виды работ для этапов: value — код вида (по нему этап работ себя и называет), подпись — имя. */
  | 'work_sheet_types';

export type ReportFilterSpec =
  | {
      type: 'date_range';
      key: string;
      label: string;
      /** Подсказка при наведении на название фильтра (краткое описание смысла). */
      labelHint?: string;
      startKey: string;
      endKey: string;
      /**
       * По умолчанию период пуст (без границ), а не «текущий месяц». Для отчётов состояния:
       * там месяц по умолчанию отсёк бы почти всё, и отчёт открывался бы пустым.
       */
      unboundedByDefault?: boolean;
    }
  | {
      type: 'multi_select';
      key: string;
      label: string;
      optionsSource?: ReportOptionSource;
      options?: ReportFilterOption[];
      /** Если true — UI предзаполнит фильтр всеми доступными значениями. */
      selectAllByDefault?: boolean;
      /**
       * Ключи фильтров-родителей: пока родитель пуст — видно всё, как только в нём что-то
       * выбрано — остаются только опции, связанные с выбранным (`ReportFilterOption.linkedIds`).
       */
      cascadeFrom?: string[];
      labelHint?: string;
    }
  | {
      type: 'select';
      key: string;
      label: string;
      optionsSource?: ReportOptionSource;
      options?: ReportFilterOption[];
      labelHint?: string;
    }
  | {
      type: 'checkbox';
      key: string;
      label: string;
      labelHint?: string;
      defaultValue?: boolean;
    }
  | {
      /**
       * Блок настройки печатной формы: размеры шрифта (общий, шапка, по каждой колонке)
       * и исключение колонок из отчёта. Значение фильтра — `ReportPrintLayout`.
       */
      type: 'print_layout';
      key: string;
      label: string;
      labelHint?: string;
      /** Колонки, которыми оператор управляет (обычно `columns` пресета). */
      columns: ReportColumn[];
      /** Колонки, на которых держится иерархия печати: шрифт менять можно, исключать — нет. */
      requiredKeys?: string[];
      defaultLayout: ReportPrintLayout;
    }
  | {
      type: 'number';
      key: string;
      label: string;
      min?: number;
      max?: number;
      step?: number;
      defaultValue?: number;
      labelHint?: string;
    }
  | {
      type: 'text';
      key: string;
      label: string;
      placeholder?: string;
      defaultValue?: string;
      labelHint?: string;
    };

export type ReportColumn = {
  key: string;
  label: string;
  kind?: 'text' | 'number' | 'date' | 'datetime';
  align?: 'left' | 'right';
};

export const ENGINE_FLOW_BY_COUNTERPARTY_COLUMNS: ReportColumn[] = [
  { key: 'yearLabel', label: 'Год прихода' },
  { key: 'counterpartyLabel', label: 'Заказчик' },
  { key: 'contractShortLabel', label: 'Договор' },
  { key: 'contractFullLabel', label: 'Договор, полный №' },
  { key: 'engineBrand', label: 'Марка' },
  { key: 'arrivedQty', label: 'Пришло, шт', kind: 'number', align: 'right' },
  { key: 'shippedQty', label: 'Отправлено заказчику, шт', kind: 'number', align: 'right' },
  { key: 'scrapTotalQty', label: 'Утиль всего, шт', kind: 'number', align: 'right' },
  { key: 'scrapAtFactoryQty', label: 'Утиль на заводе, шт', kind: 'number', align: 'right' },
  { key: 'scrapSentQty', label: 'Утиль отправлен, шт', kind: 'number', align: 'right' },
  { key: 'atFactoryQty', label: 'На заводе, шт', kind: 'number', align: 'right' },
  { key: 'inRepairQty', label: 'Из них в ремонте, шт', kind: 'number', align: 'right' },
];

/**
 * Колонки, на которых держится иерархия печатной формы «Движение двигателей»: год и заказчик —
 * заголовки блоков, договор и марка — левые ячейки таблицы. Их шрифт настраивается, но
 * исключить их нельзя: без них строки таблицы теряют подпись.
 */
export const ENGINE_FLOW_REQUIRED_COLUMN_KEYS = ['yearLabel', 'counterpartyLabel', 'contractShortLabel', 'engineBrand'];

/** Печатная форма «Движение двигателей»: крупный текст таблицы, полный номер договора — мелко. */
export const ENGINE_FLOW_DEFAULT_PRINT_LAYOUT: ReportPrintLayout = {
  basePx: 14,
  headerPx: 11,
  hidden: [],
  fontPx: { contractFullLabel: 9 },
};

/**
 * Алиасы пресетов: старые id остаются валидными (сохранённые ссылки, избранное,
 * шаблоны фильтров, история), но резолвятся в объединённый пресет. Каталог
 * показывает только новый.
 *
 * `engine_factory_stages` и `engines_at_plant` — бывшие отчёты «Сейчас на заводе»,
 * снятые из системы 01.12.2026 (промт КАРМАНА #493): срез остался в списке двигателей
 * (режим «Сейчас на заводе» + шаблоны фильтров), а отчётная копия убрана. Старые id
 * ведут на ЖИВОЙ пресет `engines` («Двигатели»), а не в «больше не выпускается»: молчаливый
 * обрыв сохранённой ссылки — это потерянный ярлык и потерянная история.
 */
export const REPORT_PRESET_ALIASES: Partial<Record<string, ReportPresetId>> = {
  engines_list: 'engines',
  engines_contracts_overview: 'engines',
  engine_factory_stages: 'engines',
  engines_at_plant: 'engines',
};

/** Канонический id пресета: алиас → цель, прочее — как есть. */
export function resolveReportPresetId(id: string): string {
  return REPORT_PRESET_ALIASES[id] ?? id;
}

/**
 * Ключи шаблонов фильтров НЕ пресетов отчётов — списки программы (промт КАРМАНА #181).
 *
 * Шаблоны фильтров — ОДИН механизм на программу: именованные наборы живут в профиле
 * пользователя, едут за оператором на другой компьютер и хранят значения фильтров и
 * перечень отключённых фильтров. Список двигателей берёт тот же механизм, а не новую
 * сущность: свой ключ в том же блобе шаблонов.
 */
export const LIST_FILTER_TEMPLATE_KEYS = ['list:engines'] as const;

export type ListFilterTemplateKey = (typeof LIST_FILTER_TEMPLATE_KEYS)[number];

/** Ключ шаблона фильтров: пресет отчёта или список программы. */
export type FilterTemplateKey = ReportPresetId | ListFilterTemplateKey;

/**
 * Ключ шаблона фильтров — канонический: ключ списка программы как есть, иначе id пресета
 * с алиасами (алиас → объединённый пресет, шаблоны под старым id продолжают видеться).
 */
export function resolveFilterTemplateKey(id: string): string {
  const key = String(id ?? '').trim();
  if ((LIST_FILTER_TEMPLATE_KEYS as readonly string[]).includes(key)) return key;
  return resolveReportPresetId(key);
}

/** Суперсет колонок отчёта «Утиль». Порядок = канонический порядок печати. */
export const SCRAP_REPORT_COLUMNS: ReportColumn[] = [
  { key: 'rowKind', label: 'Вид' },
  { key: 'engineNumber', label: '№ двигателя' },
  { key: 'engineInternalNumber', label: 'Внутр. №' },
  { key: 'engineBrand', label: 'Марка' },
  { key: 'contractLabel', label: 'Контракт' },
  { key: 'counterpartyLabel', label: 'Контрагент' },
  { key: 'partName', label: 'Деталь' },
  { key: 'partNumber', label: '№ по чертежу' },
  { key: 'stampedNumber', label: 'Клеймо' },
  { key: 'scrapQty', label: 'Кол-во утиля', kind: 'number', align: 'right' },
  { key: 'scrapReason', label: 'Причина утиля' },
  { key: 'replenishmentBranch', label: 'Замещение' },
  { key: 'scrapDate', label: 'Дата', kind: 'date' },
];

export function selectScrapReportColumns(selectedKeys: ReadonlyArray<string>): ReportColumn[] {
  const set = new Set(selectedKeys.map((k) => String(k).trim()).filter(Boolean));
  if (set.size === 0) return [...SCRAP_REPORT_COLUMNS];
  return SCRAP_REPORT_COLUMNS.filter((c) => set.has(c.key));
}

export const REPLENISHMENT_BRANCH_REPORT_LABELS: Record<string, string> = {
  customer: 'Заказчик (давальческая)',
  repair: 'Свой ремонт',
  purchase: 'Закупка',
};

export type ReportPresetDefinition = {
  id: ReportPresetId;
  title: string;
  description: string;
  filters: ReportFilterSpec[];
  columns: ReportColumn[];
  /**
   * Как отчёт показывается. `table` (по умолчанию) — строится сервисом по фильтрам и
   * рисуется таблицей предпросмотра. `list` — экран-список поверх данных приложения с
   * панелью ступеней, колонками и группировкой (владелец 15.09.2026: «отчёты должны стать
   * такими же списками, как список двигателей»); `filters`/`columns` у него пусты, сервис
   * его не строит — компонент берётся из реестра `LIST_REPORT_PAGES` клиента.
   */
  presentation?: 'table' | 'list';
};

export type ReportThemeId =
  | 'engines'
  | 'contracts'
  | 'supply'
  | 'work_orders'
  | 'payroll'
  | 'warehouse'
  | 'catalogs'
  | 'audit';

export type ReportThemeDefinition = {
  id: ReportThemeId;
  /** Короткое имя для крупной кнопки-темы. */
  title: string;
  /** Одна строка мелким шрифтом под именем. */
  description: string;
  icon: string;
};

/** Порядок показа плиток в каталоге отчётов. */
export const REPORT_THEMES: ReportThemeDefinition[] = [
  {
    id: 'engines',
    title: 'Двигатели',
    description: 'Ремонтный цикл: стадии, приход и отгрузка, комплектование, утиль',
    icon: '🔧',
  },
  {
    id: 'contracts',
    title: 'Контракты',
    description: 'Заказчики, суммы, сроки и реквизиты ГОЗ',
    icon: '📄',
  },
  {
    id: 'supply',
    title: 'Снабжение',
    description: 'Потребность в деталях, заявки, план закупок, приход',
    icon: '🚚',
  },
  {
    id: 'work_orders',
    title: 'Наряды',
    description: 'Выполнение нарядов, затраты, выработка цехов',
    icon: '🛠',
  },
  {
    id: 'payroll',
    title: 'Зарплата',
    description: 'Начисления по нарядам, своды по сотрудникам и подразделениям',
    icon: '💰',
  },
  {
    id: 'warehouse',
    title: 'Склад',
    description: 'Движения деталей, остатки, оборотка, ремфонд',
    icon: '📦',
  },
  {
    id: 'catalogs',
    title: 'Справочники',
    description: 'Детали, услуги, товары, контрагенты, кадры, инструмент',
    icon: '📚',
  },
  {
    id: 'audit',
    title: 'Проверки',
    description: 'Служебные сверки: где два учёта разъехались и что не сходится',
    icon: '🔍',
  },
];

/**
 * Тематическая приписка шаблонов. Один отчёт живёт сразу в нескольких темах, если задевает обе —
 * это норма, а не дубликат. Record по ReportPresetId: новый пресет без темы не соберётся.
 */
export const REPORT_PRESET_THEMES: Record<ReportPresetId, readonly [ReportThemeId, ...ReportThemeId[]]> = {
  parts_demand: ['supply', 'warehouse'],
  engine_stages: ['engines', 'contracts'],
  work_sheets: ['engines'],
  contracts_finance: ['contracts'],
  contracts_deadlines: ['contracts'],
  contracts_requisites: ['contracts'],
  supply_fulfillment: ['supply'],
  work_order_costs: ['work_orders'],
  work_order_payroll: ['payroll', 'work_orders'],
  work_order_payroll_summary: ['payroll', 'work_orders'],
  work_orders_report: ['work_orders'],
  organization_structure: ['catalogs', 'payroll'],
  employees_roster: ['catalogs', 'payroll'],
  children_roster: ['catalogs', 'payroll'],
  tools_inventory: ['catalogs'],
  services_pricelist: ['catalogs', 'supply'],
  products_catalog: ['catalogs', 'supply'],
  parts_compatibility: ['catalogs', 'engines'],
  counterparties_summary: ['contracts', 'catalogs'],
  engines_list: ['engines', 'contracts'],
  engines_contracts_overview: ['engines', 'contracts'],
  engines: ['engines', 'contracts'],
  engine_flow_by_counterparty: ['engines', 'contracts'],
  warehouse_stock_path_audit: ['audit', 'warehouse'],
  assembly_forecast_7d: ['engines', 'supply'],
  part_movement_journal: ['warehouse'],
  stock_turnover: ['warehouse'],
  workshop_throughput: ['work_orders', 'warehouse'],
  engine_readiness_to_assemble: ['engines', 'warehouse'],
  defect_returns_summary: ['work_orders', 'warehouse'],
  movement_integrity_audit: ['audit'],
  scrap_register: ['engines', 'warehouse'],
  engine_kitting: ['engines', 'warehouse'],
  supply_receipt_gap: ['supply', 'audit'],
  norms_purchase_plan: ['supply', 'warehouse'],
  repair_fund_reconciliation: ['warehouse', 'audit'],
  contract_payments_matrix: ['contracts'],
  payments_overview: ['contracts'],
  ppe_summary_sheet: ['warehouse', 'catalogs'],
  ppe_issue_by_person: ['supply', 'warehouse'],
  ppe_by_size: ['warehouse', 'catalogs'],
  ppe_unissued: ['warehouse', 'catalogs'],
  ppe_stock_list: ['warehouse'],
  ppe_request_sheet: ['supply', 'warehouse'],
  ppe_issued: ['warehouse', 'catalogs'],
  ppe_writeoffs: ['warehouse'],
  ppe_operations: ['warehouse'],
  ppe_recipients: ['warehouse', 'catalogs'],
  ppe_coverage: ['warehouse', 'catalogs'],
  ppe_annual_need: ['supply', 'warehouse'],
  assembly_composition: ['engines', 'warehouse'],
  assembly_consumed_period: ['engines', 'warehouse'],
  part_instance_history: ['warehouse'],
  part_lots_contract: ['warehouse', 'contracts'],
  repair_fund_reserves: ['warehouse'],
};

export function reportPresetThemes(presetId: ReportPresetId): readonly ReportThemeId[] {
  return REPORT_PRESET_THEMES[presetId] ?? [];
}

export function reportPresetsByTheme(
  themeId: ReportThemeId,
  presets: ReportPresetDefinition[] = REPORT_PRESET_DEFINITIONS,
): ReportPresetDefinition[] {
  return presets.filter((preset) => reportPresetThemes(preset.id).includes(themeId));
}

export function reportThemeCounts(
  presets: ReportPresetDefinition[] = REPORT_PRESET_DEFINITIONS,
): Record<ReportThemeId, number> {
  const counts = Object.fromEntries(REPORT_THEMES.map((theme) => [theme.id, 0])) as Record<ReportThemeId, number>;
  for (const preset of presets) {
    for (const themeId of reportPresetThemes(preset.id)) {
      if (themeId in counts) counts[themeId] += 1;
    }
  }
  return counts;
}

export type ReportCellValue = string | number | boolean | null;
export type ReportRow = Record<string, ReportCellValue>;
export type ReportTotals = Record<string, number>;

export type ReportPresetFilters = Record<string, unknown>;

/**
 * Каскад фильтров отбора: заказчик → договор → марка. Пока родитель пуст, показываем всё;
 * как только в родителе что-то выбрано — оставляем опции, связанные хотя бы с одним выбранным.
 *
 * Родители применяются по «И»: марка при выбранных заказчике и договоре обязана встречаться
 * и там, и там. Опция без `linkedIds` при активном родителе выпадает — связи у неё нет,
 * значит и в отобранном она не встречается.
 */
export function cascadeVisibleOptions(
  options: readonly ReportFilterOption[],
  cascadeFrom: readonly string[] | undefined,
  filters: ReportPresetFilters | undefined,
): ReportFilterOption[] {
  const parents = (cascadeFrom ?? [])
    .map((key) => (Array.isArray(filters?.[key]) ? (filters[key] as unknown[]).map(String).filter(Boolean) : []))
    .filter((selected) => selected.length > 0)
    .map((selected) => new Set(selected));
  if (parents.length === 0) return [...options];
  return options.filter((option) => {
    const links = option.linkedIds ?? [];
    return parents.every((selected) => links.some((id) => selected.has(id)));
  });
}

export type ReportPresetListResult =
  | {
      ok: true;
      presets: ReportPresetDefinition[];
      optionSets: Partial<Record<ReportOptionSource, ReportFilterOption[]>>;
    }
  | { ok: false; error: string };

export type ReportPresetPreviewRequest = {
  presetId: ReportPresetId;
  filters?: ReportPresetFilters;
};

/** Строка «видов работ» для печатной формы `work_order_payroll` (не колонки CSV/XML). */
export type WorkOrderPayrollWorkLine = {
  /** Дата строки наряда (дата наряда). */
  orderDateMs: number;
  workOrderNumber: number | null;
  workLabel: string;
  qty: number;
  priceRub: number;
  amountRub: number;
};

export type ReportPresetPreviewResult =
  | {
      ok: true;
      presetId: ReportPresetId;
      title: string;
      subtitle?: string;
      columns: ReportColumn[];
      rows: ReportRow[];
      totals?: ReportTotals;
      totalsByGroup?: Array<{ group: string; totals: ReportTotals }>;
      /** Отчёт «Наряды»: сводка по статусам для подвала (+опциональная разбивка по маркам). */
      workOrdersStatusSummary?: import('./workOrdersReport.js').WorkOrdersStatusSummary;
      /** Доп. блоки текста под таблицей (подсказки, пояснения к фильтрам). */
      footerNotes?: string[];
      /**
       * Раскладка печатной формы, разобранная из фильтров пресета: печать и превью
       * рисуются одной функцией и обязаны видеть одни и те же шрифты/скрытые колонки.
       */
      printLayout?: ReportPrintLayout;
      /**
       * Прогноз сборки: структурированные дефициты по номенклатуре (все марки прогноза).
       * UI строит из них кнопку «Создать заявку в снабжение» (позиции toPurchase > 0).
       */
      assemblyDeficits?: Array<{
        nomenclatureId: string;
        partLabel: string;
        deficit: number;
        repairFundQty: number;
        coverableByRepairFund: number;
        toPurchase: number;
      }>;
      /** Детализация работ по нарядам для печати `work_order_payroll`. */
      payrollWorkLines?: WorkOrderPayrollWorkLine[];
      /** Сумма «Начислено»: Σ amountRub по строкам отчёта (та же база, что итог по начислениям). */
      payrollAccrualTotalRub?: number;
      /** Расшифровки подписей для печати `work_order_payroll` (бригада + 3 роли). */
      payrollSignatures?: WorkOrderSignatureDecryptions;
      generatedAt: number;
    }
  | { ok: false; error: string };

export type ReportPresetExportRequest = ReportPresetPreviewRequest & { fileNameHint?: string };

export type ReportPresetPdfResult =
  | { ok: true; contentBase64: string; fileName: string; mime: string }
  | { ok: false; error: string };

export type ReportPresetCsvResult =
  | { ok: true; csv: string; fileName: string; mime: string }
  | { ok: false; error: string };

export type ReportPreset1cXmlResult =
  | { ok: true; xml: string; fileName: string; mime: string }
  | { ok: false; error: string };

export type ReportPresetPrintResult = { ok: true } | { ok: false; error: string };

export type ReportPresetHistoryEntry = {
  presetId: ReportPresetId;
  title: string;
  generatedAt: number;
  /**
   * Настройки, с которыми отчёт был построен (владелец 12.09.2026: «хотим повторить
   * недавний отчёт и не помним, какие настройки выставляли»). До этого история несла
   * только пресет и время, и повторить прежний отчёт было нечем.
   */
  filters?: ReportPresetFilters;
  /** Ключи фильтров, выключенных на момент построения (кнопка «выкл» у фильтра). */
  disabled?: string[];
  /** Сколько строк дал отчёт — по нему видно, был ли смысл в этом наборе. */
  rowCount?: number;
  /** Сколько раз строили этот же набор; «популярное» — сортировка по этому числу. */
  times?: number;
};

/**
 * Подпись набора настроек: одинаковый пресет с одинаковыми фильтрами — одна строка
 * журнала с растущим счётчиком, а не десять одинаковых записей подряд.
 * Ключи сортируются, иначе один и тот же набор дал бы разные подписи.
 */
export function reportHistorySignature(
  presetId: string,
  filters: ReportPresetFilters | undefined,
  disabled: string[] | undefined,
): string {
  const entries = Object.entries(filters ?? {})
    .filter(([, value]) => value !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  const normalizedFilters = entries.map(([key, value]) => `${key}=${JSON.stringify(value ?? null)}`).join('&');
  const normalizedDisabled = [...(disabled ?? [])].map((x) => String(x ?? '').trim()).filter(Boolean).sort().join(',');
  return `${presetId}::${normalizedFilters}::${normalizedDisabled}`;
}

/** Именованный шаблон фильтров отчёта (сохранённый набор значений + отключённые фильтры). */
export type ReportPresetFilterTemplate = {
  id: string;
  name: string;
  createdAt: number;
  filters: ReportPresetFilters;
  disabled: string[];
  /**
   * Какие ступени (фильтры) шаблон ВКЛЮЧАЕТ (промт КАРМАНА #181 — список двигателей):
   * у шаблона списка рядом с значениями лежит перечень включённых ступеней и перечень
   * отключённых, и применение восстанавливает оба. У шаблонов отчётов поле пустое —
   * там «включено/выключено» живёт в `disabled`.
   */
  enabled?: string[];
  /**
   * Режим списка, который шаблон помнит (промт КАРМАНА #493): `all` — весь список,
   * `atPlant` — срез «Сейчас на заводе». У шаблонов отчётов поле пустое — режим есть
   * только у списка двигателей.
   */
  mode?: string;
  /**
   * Подпись владельца своими словами («для сверки с бухгалтерией»). Настройки витрина
   * и так расписывает именами, но зачем этот набор сохранён — знает только тот, кто его
   * сохранил; из перечня фильтров это не выводится.
   */
  description?: string;
};

export type ReportPresetFilterTemplatesListResult =
  | { ok: true; templates: ReportPresetFilterTemplate[] }
  | { ok: false; error: string };
export type ReportPresetFilterTemplateSaveResult =
  | { ok: true; templates: ReportPresetFilterTemplate[] }
  | { ok: false; error: string };

export type ReportPresetFavoritesResult = { ok: true; ids: ReportPresetId[] } | { ok: false; error: string };
/** Избранные шаблоны «Моих отчётов» (B8): id шаблонов, порядок — порядок starring. */
export type ReportTemplateFavoritesResult = { ok: true; ids: string[] } | { ok: false; error: string };
export type ReportPresetHistoryListResult = { ok: true; entries: ReportPresetHistoryEntry[] } | { ok: false; error: string };
export type ReportPresetHistoryAddResult = { ok: true } | { ok: false; error: string };

export const REPORT_PRESET_DEFINITIONS: ReportPresetDefinition[] = [
  {
    id: 'parts_demand',
    title: 'Потребность в деталях',
    description: 'Дефектовка + комплектность с учетом прихода по заявкам.',
    filters: [
      { type: 'date_range', key: 'period', label: 'Период', startKey: 'startMs', endKey: 'endMs' },
      { type: 'multi_select', key: 'brandIds', label: 'Марки двигателей', optionsSource: 'brands' },
      { type: 'multi_select', key: 'contractIds', label: 'Контракты', optionsSource: 'contracts' },
      { type: 'checkbox', key: 'includePurchases', label: 'Учитывать приход закупленных деталей' },
    ],
    columns: [
      { key: 'contractLabel', label: 'Контракт' },
      { key: 'partName', label: 'Деталь' },
      { key: 'partNumber', label: '№ детали/узла' },
      { key: 'scrapQty', label: 'Утиль (шт)', kind: 'number', align: 'right' },
      { key: 'missingQty', label: 'Недокомплект (шт)', kind: 'number', align: 'right' },
      { key: 'deliveredQty', label: 'Привезено (шт)', kind: 'number', align: 'right' },
      { key: 'remainingNeedQty', label: 'Остаточная потребность (шт)', kind: 'number', align: 'right' },
    ],
  },
  {
    id: 'engine_stages',
    title: 'Стадии двигателей по контрактам',
    description: 'Текущий этап ремонта, прогресс и даты операций.',
    filters: [
      { type: 'date_range', key: 'period', label: 'Период', startKey: 'startMs', endKey: 'endMs' },
      { type: 'multi_select', key: 'contractIds', label: 'Контракты', optionsSource: 'contracts' },
      { type: 'multi_select', key: 'brandIds', label: 'Марки двигателей', optionsSource: 'brands' },
      { type: 'multi_select', key: 'counterpartyIds', label: 'Контрагенты', optionsSource: 'counterparties' },
    ],
    columns: [
      { key: 'engineNumber', label: '№ двигателя' },
      { key: 'engineInternalNumber', label: 'Внутр. №' },
      { key: 'engineBrand', label: 'Марка' },
      { key: 'contractLabel', label: 'Контракт' },
      { key: 'counterpartyLabel', label: 'Контрагент' },
      { key: 'currentStage', label: 'Текущая стадия' },
      { key: 'progressPct', label: 'Прогресс, %', kind: 'number', align: 'right' },
      { key: 'arrivalDate', label: 'Дата поступления', kind: 'date' },
      { key: 'lastOperationAt', label: 'Дата последней операции', kind: 'datetime' },
    ],
  },
  {
    id: 'contracts_finance',
    title: 'Финансовая сводка по контрактам',
    description: 'Суммы, объемы, сроки и реквизиты ГОЗ.',
    filters: [
      { type: 'date_range', key: 'period', label: 'Период заключения', startKey: 'startMs', endKey: 'endMs' },
      { type: 'multi_select', key: 'counterpartyIds', label: 'Контрагенты', optionsSource: 'counterparties' },
      { type: 'multi_select', key: 'contractIds', label: 'Контракты', optionsSource: 'contracts' },
      {
        type: 'select',
        key: 'status',
        label: 'Статус',
        options: [
          { value: 'all', label: 'Все' },
          { value: 'active', label: 'Активные' },
          { value: 'overdue', label: 'Просроченные' },
          { value: 'completed', label: 'Завершенные' },
        ],
      },
      {
        type: 'select',
        key: 'dueState',
        label: 'Срок исполнения',
        options: [
          { value: 'all', label: 'Все' },
          { value: 'overdue', label: 'Просроченные' },
          { value: 'due_30', label: 'Срок до 30 дней' },
          { value: 'due_90', label: 'Срок до 90 дней' },
          { value: 'no_due', label: 'Без срока' },
        ],
      },
      {
        type: 'select',
        key: 'igkState',
        label: 'ИГК',
        options: [
          { value: 'all', label: 'Все' },
          { value: 'with', label: 'С ИГК' },
          { value: 'without', label: 'Без ИГК' },
        ],
      },
      {
        type: 'select',
        key: 'separateAccountState',
        label: 'Отдельный счет',
        options: [
          { value: 'all', label: 'Все' },
          { value: 'with', label: 'Есть' },
          { value: 'without', label: 'Нет' },
        ],
      },
    ],
    columns: [
      { key: 'contractLabel', label: 'Контракт' },
      { key: 'internalNumber', label: 'Внутр. номер' },
      { key: 'counterpartyLabel', label: 'Контрагент' },
      { key: 'kindLabel', label: 'Вид договора' },
      { key: 'signedAt', label: 'Дата заключения', kind: 'date' },
      { key: 'dueAt', label: 'Срок исполнения', kind: 'date' },
      { key: 'totalQty', label: 'Кол-во ед.', kind: 'number', align: 'right' },
      { key: 'totalAmountRub', label: 'Сумма (руб)', kind: 'number', align: 'right' },
      { key: 'progressPct', label: 'Прогресс, %', kind: 'number', align: 'right' },
      { key: 'daysLeft', label: 'Дней до окончания', kind: 'number', align: 'right' },
      { key: 'igk', label: 'ИГК' },
      { key: 'separateAccount', label: 'Отдельный счет' },
    ],
  },
  {
    id: 'contract_payments_matrix',
    title: 'Платежи по двигателям контракта',
    description: 'Матрица оплат: стоимость, авансы, окончательный расчёт, переплата/недоплата по каждому двигателю.',
    filters: [
      { type: 'select', key: 'contractId', label: 'Контракт', optionsSource: 'contracts' },
      {
        type: 'text',
        key: 'sectionToken',
        label: 'Раздел (ДС)',
        placeholder: 'например: ДС 2 — пусто = весь контракт',
        labelHint: 'Раздел договора: номер основного договора или «ДС n» для дополнительного соглашения. Пусто — все разделы.',
      },
    ],
    columns: [
      { key: 'engineLabel', label: 'Двигатель / слот' },
      { key: 'brandLabel', label: 'Марка' },
      { key: 'sectionToken', label: 'Раздел' },
      { key: 'priceRub', label: 'Стоимость (руб)', kind: 'number', align: 'right' },
      { key: 'advanceRub', label: 'Аванс (руб)', kind: 'number', align: 'right' },
      { key: 'extraAdvanceRub', label: 'Доавансы (руб)', kind: 'number', align: 'right' },
      { key: 'finalRub', label: 'Оконч. расчёт (руб)', kind: 'number', align: 'right' },
      { key: 'paidRub', label: 'Итого оплачено (руб)', kind: 'number', align: 'right' },
      { key: 'deltaRub', label: 'Переплата/недоплата (руб)', kind: 'number', align: 'right' },
      { key: 'lastPaymentDate', label: 'Последний платёж' },
      { key: 'countdown', label: 'Срок ремонта' },
    ],
  },
  {
    id: 'payments_overview',
    title: 'Платежи по всем контрактам',
    description: 'Журнал платежей: даты, суммы, виды, контракты, заказчики, двигатели.',
    filters: [
      { type: 'date_range', key: 'period', label: 'Период оплат', startKey: 'startMs', endKey: 'endMs' },
      { type: 'multi_select', key: 'counterpartyIds', label: 'Контрагенты', optionsSource: 'counterparties' },
      { type: 'multi_select', key: 'contractIds', label: 'Контракты', optionsSource: 'contracts' },
    ],
    columns: [
      { key: 'paymentDate', label: 'Дата оплаты' },
      { key: 'contractLabel', label: 'Контракт' },
      { key: 'counterpartyLabel', label: 'Контрагент' },
      { key: 'engineLabel', label: 'Двигатель / слот' },
      { key: 'sectionToken', label: 'Раздел' },
      { key: 'kindLabel', label: 'Вид платежа' },
      { key: 'amountRub', label: 'Сумма (руб)', kind: 'number', align: 'right' },
    ],
  },
  {
    id: 'contracts_deadlines',
    title: 'Контракты: сроки и риски',
    description: 'Контроль дедлайнов, риска просрочки и прогресса исполнения.',
    filters: [
      { type: 'date_range', key: 'period', label: 'Период заключения', startKey: 'startMs', endKey: 'endMs' },
      { type: 'multi_select', key: 'counterpartyIds', label: 'Контрагенты', optionsSource: 'counterparties' },
      { type: 'multi_select', key: 'contractIds', label: 'Контракты', optionsSource: 'contracts' },
      {
        type: 'select',
        key: 'dueState',
        label: 'Срок исполнения',
        options: [
          { value: 'all', label: 'Все' },
          { value: 'overdue', label: 'Просроченные' },
          { value: 'due_30', label: 'Срок до 30 дней' },
          { value: 'due_90', label: 'Срок до 90 дней' },
          { value: 'no_due', label: 'Без срока' },
        ],
      },
      {
        type: 'select',
        key: 'progressState',
        label: 'Прогресс',
        options: [
          { value: 'all', label: 'Все' },
          { value: 'no_progress', label: '0%' },
          { value: 'in_progress', label: 'В работе (1-99%)' },
          { value: 'completed', label: '100%' },
        ],
      },
    ],
    columns: [
      { key: 'contractLabel', label: 'Контракт' },
      { key: 'counterpartyLabel', label: 'Контрагент' },
      { key: 'kindLabel', label: 'Вид договора' },
      { key: 'signedAt', label: 'Дата заключения', kind: 'date' },
      { key: 'dueAt', label: 'Срок исполнения', kind: 'date' },
      { key: 'daysLeft', label: 'Дней до окончания', kind: 'number', align: 'right' },
      { key: 'riskLabel', label: 'Риск срока' },
      { key: 'progressPct', label: 'Прогресс, %', kind: 'number', align: 'right' },
      { key: 'totalAmountRub', label: 'Сумма (руб)', kind: 'number', align: 'right' },
    ],
  },
  {
    id: 'contracts_requisites',
    title: 'Контракты: реквизиты для бухгалтерии',
    description: 'ИГК, отдельные счета, сроки и контроль полноты реквизитов.',
    filters: [
      { type: 'date_range', key: 'period', label: 'Период заключения', startKey: 'startMs', endKey: 'endMs' },
      { type: 'multi_select', key: 'counterpartyIds', label: 'Контрагенты', optionsSource: 'counterparties' },
      { type: 'multi_select', key: 'contractIds', label: 'Контракты', optionsSource: 'contracts' },
      {
        type: 'select',
        key: 'igkState',
        label: 'ИГК',
        options: [
          { value: 'all', label: 'Все' },
          { value: 'with', label: 'С ИГК' },
          { value: 'without', label: 'Без ИГК' },
        ],
      },
      {
        type: 'select',
        key: 'separateAccountState',
        label: 'Отдельный счет',
        options: [
          { value: 'all', label: 'Все' },
          { value: 'with', label: 'Есть' },
          { value: 'without', label: 'Нет' },
        ],
      },
    ],
    columns: [
      { key: 'contractLabel', label: 'Контракт' },
      { key: 'internalNumber', label: 'Внутр. номер' },
      { key: 'counterpartyLabel', label: 'Контрагент' },
      { key: 'kindLabel', label: 'Вид договора' },
      { key: 'signedAt', label: 'Дата заключения', kind: 'date' },
      { key: 'dueAt', label: 'Срок исполнения', kind: 'date' },
      { key: 'igk', label: 'ИГК' },
      { key: 'separateAccount', label: 'Отдельный счет' },
      { key: 'requisitesState', label: 'Полнота реквизитов' },
      { key: 'totalAmountRub', label: 'Сумма (руб)', kind: 'number', align: 'right' },
    ],
  },
  {
    id: 'supply_fulfillment',
    title: 'Заявки в снабжение: исполнение',
    description: 'Заказано, привезено, остаток и статус исполнения.',
    filters: [
      { type: 'date_range', key: 'period', label: 'Период', startKey: 'startMs', endKey: 'endMs' },
      {
        type: 'multi_select',
        key: 'statuses',
        label: 'Статусы',
        // Из словаря-владельца. Колонка и фильтр этого отчёта совпадали и раньше — но
        // ровно потому, что обе копии одинаково расходились со списком заявок, где тот же
        // код подписан «Подписана начальником цеха». Теперь источник один на все пять мест.
        options: Object.entries(SUPPLY_REQUEST_STATUS_LABELS).map(([value, label]) => ({ value, label })),
      },
      { type: 'multi_select', key: 'responsibleIds', label: 'Исполнитель', optionsSource: 'employees' },
    ],
    columns: [
      { key: 'requestNumber', label: '№ заявки' },
      { key: 'requestDate', label: 'Дата', kind: 'date' },
      { key: 'statusLabel', label: 'Статус' },
      { key: 'partName', label: 'Деталь' },
      { key: 'orderedQty', label: 'Заказано', kind: 'number', align: 'right' },
      { key: 'deliveredQty', label: 'Доставлено', kind: 'number', align: 'right' },
      { key: 'remainingQty', label: 'Остаток', kind: 'number', align: 'right' },
      { key: 'lastDeliveryAt', label: 'Последняя доставка', kind: 'datetime' },
    ],
  },
  {
    id: 'work_order_costs',
    title: 'Наряды: выполнение и затраты',
    description: 'Свод по работам, суммам и исполнителям.',
    filters: [
      { type: 'date_range', key: 'period', label: 'Период', startKey: 'startMs', endKey: 'endMs' },
      { type: 'multi_select', key: 'brandIds', label: 'Марки двигателей', optionsSource: 'brands' },
      { type: 'multi_select', key: 'employeeIds', label: 'Бригадир/исполнитель', optionsSource: 'employees' },
    ],
    columns: [
      { key: 'workOrderNumber', label: '№ наряда' },
      { key: 'engineNumber', label: 'Двигатель' },
      { key: 'engineBrand', label: 'Марка' },
      { key: 'orderDate', label: 'Дата', kind: 'date' },
      { key: 'workLabel', label: 'Вид работ' },
      { key: 'qty', label: 'Кол-во', kind: 'number', align: 'right' },
      { key: 'amountRub', label: 'Сумма (руб)', kind: 'number', align: 'right' },
      { key: 'crewLabel', label: 'Бригада' },
    ],
  },
  {
    id: 'work_orders_report',
    title: 'Отчёт по нарядам',
    description: 'Журнал нарядов: фильтры по каждому полю, выбор колонок, сортировка (в т.ч. по статусу), красивая печать.',
    filters: [
      { type: 'date_range', key: 'issued', label: 'Дата выдачи', startKey: 'issuedStartMs', endKey: 'issuedEndMs', labelHint: 'Период по дате выдачи наряда' },
      { type: 'date_range', key: 'due', label: 'Срок исполнения', startKey: 'dueStartMs', endKey: 'dueEndMs', labelHint: 'Период по плановой дате исполнения' },
      { type: 'date_range', key: 'completed', label: 'Дата выполнения', startKey: 'completedStartMs', endKey: 'completedEndMs', labelHint: 'Период по фактической дате выполнения' },
      {
        type: 'multi_select',
        key: 'statusCodes',
        label: 'Статус',
        options: [
          { value: 'issued', label: 'Выдан' },
          { value: 'done', label: 'Выполнен' },
          { value: 'overdue', label: 'Просрочен' },
          { value: 'done_late', label: 'Выполнен с просрочкой' },
          { value: 'withdrawn', label: 'Отозван' },
        ],
        labelHint: 'Пусто — все статусы',
      },
      {
        type: 'multi_select',
        key: 'kinds',
        label: 'Тип наряда',
        options: [
          { value: 'regular', label: 'Обычный' },
          { value: 'repair', label: 'Ремонт' },
          { value: 'assembly', label: 'Сборка' },
          { value: 'manufacturing', label: 'Изготовление' },
        ],
        labelHint: 'Пусто — все типы',
      },
      { type: 'multi_select', key: 'responsibleIds', label: 'Ответственный', optionsSource: 'employees', labelHint: 'Первый подписант блока «Выдача наряда»' },
      { type: 'multi_select', key: 'createdByIds', label: 'Кто создал', optionsSource: 'employees' },
      { type: 'multi_select', key: 'departmentIds', label: 'Подразделения автора', optionsSource: 'departments' },
      { type: 'multi_select', key: 'workshopIds', label: 'Цех наряда/автора', optionsSource: 'workshops' },
      { type: 'multi_select', key: 'brandIds', label: 'Марки двигателей', optionsSource: 'brands' },
      { type: 'multi_select', key: 'counterpartyIds', label: 'Контрагент', optionsSource: 'counterparties', labelHint: 'Заказчик из контракта двигателя наряда' },
      { type: 'text', key: 'numberQuery', label: '№ наряда', placeholder: 'напр. 1024', labelHint: 'Фильтр по номеру наряда (вхождение)' },
      { type: 'text', key: 'engineNumberQuery', label: '№ двигателя', labelHint: 'Фильтр по номеру двигателя (вхождение)' },
      { type: 'text', key: 'workTypeQuery', label: 'Виды работ', labelHint: 'Фильтр по названию работ (вхождение)' },
      { type: 'multi_select', key: 'columns', label: 'Колонки отчёта', options: WORK_ORDERS_REPORT_COLUMN_OPTIONS, selectAllByDefault: true, labelHint: 'Какие колонки печатать. Пусто — все.' },
      {
        type: 'select',
        key: 'sortBy',
        label: 'Сортировка',
        options: [
          { value: 'orderDate', label: 'По дате выдачи' },
          { value: 'status', label: 'По статусу' },
          { value: 'workOrderNumber', label: 'По № наряда' },
          { value: 'dueDate', label: 'По сроку' },
          { value: 'completedDate', label: 'По дате выполнения' },
          { value: 'shippedDate', label: 'По дате отгрузки' },
          { value: 'engineBrand', label: 'По марке двигателя' },
          { value: 'amountRub', label: 'По сумме' },
        ],
      },
      {
        type: 'checkbox',
        key: 'summaryByBrand',
        label: 'Сводка по маркам двигателей',
        labelHint: 'Разбить итоговую сводку статусов по маркам двигателей',
      },
      {
        type: 'select',
        key: 'sortDir',
        label: 'Порядок',
        options: [
          { value: 'desc', label: 'По убыванию' },
          { value: 'asc', label: 'По возрастанию' },
        ],
      },
    ],
    columns: WORK_ORDERS_REPORT_COLUMNS,
  },
  {
    id: 'work_order_payroll',
    title: 'Наряды: зарплата сотрудников',
    description:
      'Одна строка на сотрудника и конкретный наряд за выбранный период; печатная форма включает таблицу начислений и перечень видов работ по нарядам.',
    filters: [
      { type: 'date_range', key: 'period', label: 'Период', startKey: 'startMs', endKey: 'endMs' },
      { type: 'multi_select', key: 'employeeIds', label: 'Сотрудники', optionsSource: 'employees' },
    ],
    columns: [
      { key: 'employeeName', label: 'Сотрудник' },
      { key: 'personnelNumber', label: 'Таб. №' },
      { key: 'workOrderNumber', label: '№ наряда', kind: 'number', align: 'right' },
      { key: 'orderDate', label: 'Дата наряда', kind: 'date' },
      { key: 'ktu', label: 'КТУ', kind: 'number', align: 'right' },
      { key: 'amountRub', label: 'Начислено (руб)', kind: 'number', align: 'right' },
    ],
  },
  {
    id: 'work_order_payroll_summary',
    title: 'Наряды: начисления по сотрудникам (свод)',
    description: 'Сводный бухгалтерский срез по сотрудникам, цехам и подразделениям за период.',
    filters: [
      { type: 'date_range', key: 'period', label: 'Период', startKey: 'startMs', endKey: 'endMs' },
      { type: 'multi_select', key: 'employeeIds', label: 'Сотрудники', optionsSource: 'employees' },
      { type: 'multi_select', key: 'departmentIds', label: 'Подразделения', optionsSource: 'departments' },
    ],
    columns: [
      // Разрез — оргединица сотрудника: цех (канон) или подразделение (офисные).
      { key: 'departmentName', label: 'Цех / подразделение' },
      { key: 'employeeName', label: 'Сотрудник' },
      { key: 'personnelNumber', label: 'Таб. №' },
      { key: 'workOrders', label: 'Наряды, шт', kind: 'number', align: 'right' },
      { key: 'lines', label: 'Начисления, шт', kind: 'number', align: 'right' },
      { key: 'totalKtu', label: 'КТУ суммарно', kind: 'number', align: 'right' },
      { key: 'avgKtu', label: 'КТУ средний', kind: 'number', align: 'right' },
      { key: 'amountRub', label: 'Начислено (руб)', kind: 'number', align: 'right' },
      { key: 'avgWorkOrderAmountRub', label: 'Средняя сумма на наряд (руб)', kind: 'number', align: 'right' },
    ],
  },
  {
    id: 'organization_structure',
    title: 'Структура предприятия',
    description: 'Официальный список цехов и подразделений с численностью работников.',
    filters: [
      {
        type: 'select',
        key: 'structureKind',
        label: 'Вид структуры',
        options: [
          { value: 'all', label: 'Цеха и подразделения' },
          { value: 'workshop', label: 'Только цеха' },
          { value: 'department', label: 'Только подразделения' },
        ],
      },
      { type: 'checkbox', key: 'includeInactive', label: 'Показывать неактивные цеха' },
      { type: 'checkbox', key: 'includeEmpty', label: 'Показывать структуры без сотрудников', defaultValue: true },
    ],
    columns: [
      { key: 'structureKind', label: 'Вид' },
      { key: 'code', label: 'Код' },
      { key: 'name', label: 'Наименование' },
      { key: 'employees', label: 'Всего сотрудников', kind: 'number', align: 'right' },
      { key: 'workingEmployees', label: 'Работает', kind: 'number', align: 'right' },
      { key: 'firedEmployees', label: 'Уволено', kind: 'number', align: 'right' },
      { key: 'isActive', label: 'Активно' },
    ],
  },
  {
    id: 'employees_roster',
    title: 'Кадровый реестр сотрудников',
    description: 'Сотрудники, табельные номера, должности и статус занятости с группировкой по подразделениям.',
    filters: [
      { type: 'date_range', key: 'period', label: 'Период (дата приема)', startKey: 'startMs', endKey: 'endMs' },
      { type: 'multi_select', key: 'departmentIds', label: 'Подразделения', optionsSource: 'departments' },
      { type: 'multi_select', key: 'workshopIds', label: 'Цеха', optionsSource: 'workshops' },
      {
        type: 'select',
        key: 'employmentStatus',
        label: 'Статус занятости',
        options: [
          { value: 'all', label: 'Все' },
          { value: 'working', label: 'Работает' },
          { value: 'fired', label: 'Уволен' },
        ],
      },
    ],
    columns: [
      { key: 'fullName', label: 'ФИО' },
      { key: 'personnelNumber', label: 'Табельный номер' },
      { key: 'position', label: 'Должность' },
      { key: 'departmentName', label: 'Подразделение' },
      { key: 'workshopName', label: 'Цех' },
      { key: 'structureKind', label: 'Вид структуры' },
      { key: 'structureName', label: 'Структурная единица' },
      { key: 'birthDate', label: 'Дата рождения', kind: 'date' },
      { key: 'birthday', label: 'День рождения' },
      { key: 'hireDate', label: 'Дата приема', kind: 'date' },
      { key: 'terminationDate', label: 'Дата увольнения', kind: 'date' },
      { key: 'employmentStatus', label: 'Статус' },
    ],
  },
  {
    id: 'children_roster',
    title: 'Дети сотрудников: список и выдача подарков',
    description:
      'Карточки детей: ФИО, родитель, возраст, дата рождения, признаки отбора, состояние и подарки, выданные в этом году.',
    filters: [
      { type: 'date_range', key: 'period', label: 'Период (дата рождения)', startKey: 'startMs', endKey: 'endMs' },
      {
        type: 'select',
        key: 'state',
        label: 'Состояние',
        options: [
          { value: 'all', label: 'Все' },
          { value: 'active', label: 'Участвуют' },
          { value: 'silver', label: 'Серенькие' },
        ],
      },
    ],
    columns: [
      { key: 'fullName', label: 'ФИО ребёнка' },
      { key: 'parentName', label: 'Родитель' },
      { key: 'age', label: 'Возраст' },
      { key: 'birthDate', label: 'Дата рождения', kind: 'date' },
      { key: 'gender', label: 'Пол' },
      { key: 'tags', label: 'Признаки' },
      { key: 'state', label: 'Состояние' },
      { key: 'giftsThisYear', label: 'Подарков в этом году' },
    ],
  },
  {
    id: 'tools_inventory',
    title: 'Инструменты: учет по подразделениям',
    description: 'Реестр инструмента с датами поступления/списания и статусом учета.',
    filters: [
      { type: 'date_range', key: 'period', label: 'Период (дата получения)', startKey: 'startMs', endKey: 'endMs' },
      { type: 'multi_select', key: 'departmentIds', label: 'Подразделения', optionsSource: 'departments' },
      {
        type: 'select',
        key: 'status',
        label: 'Статус',
        options: [
          { value: 'all', label: 'Все' },
          { value: 'in_inventory', label: 'В учете' },
          { value: 'retired', label: 'Списан' },
        ],
      },
    ],
    columns: [
      { key: 'toolNumber', label: 'Табельный номер' },
      { key: 'name', label: 'Наименование' },
      { key: 'serialNumber', label: 'Серийный номер' },
      { key: 'departmentName', label: 'Подразделение' },
      { key: 'receivedAt', label: 'Дата получения', kind: 'date' },
      { key: 'retiredAt', label: 'Дата списания', kind: 'date' },
      { key: 'retireReason', label: 'Причина списания' },
    ],
  },
  {
    id: 'services_pricelist',
    title: 'Услуги: прайс-лист',
    description: 'Актуальный список услуг с ценами и привязкой к деталям.',
    filters: [{ type: 'checkbox', key: 'onlyLinkedParts', label: 'Только услуги с привязкой к деталям' }],
    columns: [
      { key: 'serviceName', label: 'Наименование' },
      { key: 'unit', label: 'Единица измерения' },
      { key: 'priceRub', label: 'Цена (руб)', kind: 'number', align: 'right' },
      { key: 'linkedParts', label: 'Привязанные детали' },
    ],
  },
  {
    id: 'products_catalog',
    title: 'Товары: каталог',
    description: 'Справочник товаров с артикулами, единицами и ценами.',
    filters: [],
    columns: [
      { key: 'productName', label: 'Наименование' },
      { key: 'article', label: 'Артикул' },
      { key: 'unit', label: 'Единица измерения' },
      { key: 'priceRub', label: 'Цена (руб)', kind: 'number', align: 'right' },
    ],
  },
  {
    id: 'parts_compatibility',
    title: 'Детали: совместимость по маркам',
    description: 'Какие детали и в каком количестве применяются по маркам двигателей.',
    filters: [
      { type: 'multi_select', key: 'brandIds', label: 'Марки двигателей', optionsSource: 'brands' },
      { type: 'multi_select', key: 'supplierIds', label: 'Поставщики', optionsSource: 'counterparties' },
    ],
    columns: [
      { key: 'partName', label: 'Деталь' },
      { key: 'article', label: 'Артикул' },
      { key: 'engineBrand', label: 'Марка двигателя' },
      { key: 'assemblyUnitNumber', label: 'Номер сборочной единицы' },
      { key: 'qtyPerEngine', label: 'Количество на двигатель', kind: 'number', align: 'right' },
      { key: 'supplierName', label: 'Поставщик' },
    ],
  },
  {
    id: 'counterparties_summary',
    title: 'Контрагенты: сводка по контрактам',
    description: 'Количество контрактов и двигателей, сумма и средний прогресс по каждому контрагенту.',
    filters: [
      { type: 'date_range', key: 'period', label: 'Период (дата контракта)', startKey: 'startMs', endKey: 'endMs' },
      { type: 'multi_select', key: 'counterpartyIds', label: 'Контрагенты', optionsSource: 'counterparties' },
    ],
    columns: [
      { key: 'counterpartyName', label: 'Контрагент' },
      { key: 'inn', label: 'ИНН' },
      { key: 'contractsCount', label: 'Контрактов, шт.', kind: 'number', align: 'right' },
      { key: 'enginesCount', label: 'Двигателей, шт.', kind: 'number', align: 'right' },
      { key: 'totalAmountRub', label: 'Сумма контрактов (руб)', kind: 'number', align: 'right' },
      { key: 'progressPct', label: 'Прогресс, %', kind: 'number', align: 'right' },
    ],
  },
  {
    id: 'engines',
    title: 'Двигатели',
    description:
      'Все двигатели списком: панель ступеней (заказчик, договор, марка, цех, год и дата прихода, начало и окончание ремонта, отгрузка, состояние, этап на заводе, утиль, рекламация и дата её приёмки, акт комплектности), настройка колонок, группировка по договору / марке / заказчику / месяцу рекламации и печать. Объединяет прежние «Отчёт по двигателям» и «Двигатели и контракты».',
    filters: [],
    columns: [],
    presentation: 'list',
  },
  {
    id: 'engine_flow_by_counterparty',
    title: 'Движение двигателей по заказчикам',
    description:
      'Печатная форма А4: блок на каждый год прихода, внутри — заказчики, договоры и марки двигателей. По каждой строке: сколько пришло на завод, сколько отправлено обратно, сколько признано утилем (лежит на заводе / отправлено) и сколько сейчас на заводе, из них в ремонте. Итоги — по договору, заказчику, марке, году и по всем годам. Состояния считаются на текущий момент; фильтры дат отбирают, какие двигатели попадут в отчёт.',
    filters: [
      {
        type: 'date_range',
        key: 'arrivalPeriod',
        label: 'Дата прихода',
        startKey: 'arrivalStartMs',
        endKey: 'arrivalEndMs',
        unboundedByDefault: true,
        labelHint: 'Оставляет двигатели, приехавшие в этот период. По этой же дате отчёт делится на блоки по годам. Пусто — все годы.',
      },
      {
        type: 'date_range',
        key: 'shippingPeriod',
        label: 'Дата отгрузки',
        startKey: 'shippingStartMs',
        endKey: 'shippingEndMs',
        unboundedByDefault: true,
        labelHint: 'Только двигатели, отгруженные в этот период (двигатели без отгрузки отсеиваются). Пусто — без ограничения.',
      },
      {
        type: 'multi_select',
        key: 'counterpartyIds',
        label: 'Заказчики',
        optionsSource: 'counterparties',
        labelHint: 'Первая ступень отбора: договоры и марки ниже сузятся до выбранных заказчиков. Пусто — все заказчики.',
      },
      {
        type: 'multi_select',
        key: 'contractIds',
        label: 'Договоры',
        optionsSource: 'contracts',
        cascadeFrom: ['counterpartyIds'],
        labelHint: 'Только договоры выбранных заказчиков. Заказчики не выбраны — все договоры.',
      },
      {
        type: 'multi_select',
        key: 'brandIds',
        label: 'Марки двигателей',
        optionsSource: 'brands',
        cascadeFrom: ['counterpartyIds', 'contractIds'],
        labelHint: 'Только марки, встречающиеся в отобранных договорах и у отобранных заказчиков. Ничего не выбрано — все марки.',
      },
      {
        type: 'select',
        key: 'scrapFilter',
        label: 'Утиль',
        options: [
          { value: 'all', label: 'Все' },
          { value: 'yes', label: 'Только утиль' },
          { value: 'no', label: 'Только не утиль' },
        ],
      },
      {
        type: 'select',
        key: 'onSiteFilter',
        label: 'Наличие на заводе',
        options: [
          { value: 'all', label: 'Все' },
          { value: 'yes', label: 'На заводе' },
          { value: 'no', label: 'Покинувшие завод' },
        ],
      },
      {
        type: 'select',
        key: 'repairActiveFilter',
        label: 'Статус «Начат ремонт»',
        options: [
          { value: 'all', label: 'Все' },
          { value: 'yes', label: 'Ремонт начат' },
          { value: 'no', label: 'Ремонт не начат' },
        ],
      },
      {
        type: 'select',
        key: 'contractSectionFilter',
        label: 'Договоры и ДС',
        options: [
          { value: 'all', label: 'Все' },
          { value: 'primary', label: 'Только основные договоры' },
          { value: 'addon', label: 'Только дополнительные соглашения' },
        ],
        labelHint: 'Двигатели, привязанные к ДС, идут в отчёте отдельной строкой договора.',
      },
      {
        type: 'text',
        key: 'engineNumberQuery',
        label: 'Номер двигателя содержит',
        placeholder: 'например 1234',
        labelHint: 'Подстрока номера двигателя или внутреннего номера.',
      },
      {
        type: 'select',
        key: 'yearOrder',
        label: 'Порядок годов',
        options: [
          { value: 'desc', label: 'Новые сверху' },
          { value: 'asc', label: 'Старые сверху' },
        ],
      },
      {
        type: 'checkbox',
        key: 'showBrandSummary',
        label: 'Свод по маркам (за каждый год и общий)',
        defaultValue: true,
      },
      {
        type: 'checkbox',
        key: 'showContractSubtotals',
        label: 'Подытоги по договорам',
        defaultValue: true,
        labelHint: 'Строка «Итого по договору» под марками договора (печатается, когда марок больше одной).',
      },
      {
        type: 'print_layout',
        key: 'printLayout',
        label: 'Печать: колонки и шрифты',
        labelHint: 'Что печатать и каким кеглем. Снятая галочка убирает колонку из печати и из выгрузок.',
        columns: ENGINE_FLOW_BY_COUNTERPARTY_COLUMNS,
        requiredKeys: ENGINE_FLOW_REQUIRED_COLUMN_KEYS,
        defaultLayout: ENGINE_FLOW_DEFAULT_PRINT_LAYOUT,
      },
    ],
    columns: ENGINE_FLOW_BY_COUNTERPARTY_COLUMNS,
  },
  {
    id: 'scrap_register',
    title: 'Утиль: реестр с причинами',
    description:
      'Все утильные позиции завода: детали из дефектовок (кол-во, причина, ветка замещения) и двигатели, признанные утильными целиком. Фильтры по маркам, контрактам, контрагентам, номеру двигателя, датам и замещению.',
    filters: [
      {
        type: 'date_range',
        key: 'period',
        label: 'Период',
        startKey: 'startMs',
        endKey: 'endMs',
        labelHint: 'Дата дефектовки (для деталей) / дата утильного статуса (для двигателей).',
      },
      { type: 'multi_select', key: 'brandIds', label: 'Марки двигателей', optionsSource: 'brands' },
      { type: 'multi_select', key: 'contractIds', label: 'Контракты', optionsSource: 'contracts' },
      { type: 'multi_select', key: 'counterpartyIds', label: 'Контрагенты', optionsSource: 'counterparties' },
      { type: 'text', key: 'engineNumberQuery', label: '№ двигателя', placeholder: 'часть номера или внутр. №' },
      {
        type: 'select',
        key: 'branchFilter',
        label: 'Замещение утиля',
        options: [
          { value: 'all', label: 'Все' },
          { value: 'customer', label: 'Заказчик (давальческая)' },
          { value: 'repair', label: 'Свой ремонт' },
          { value: 'purchase', label: 'Закупка' },
          { value: 'none', label: 'Не выбрано' },
        ],
        labelHint: 'Ветка восполнения из дефектовки: кто замещает утильную деталь.',
      },
      {
        type: 'select',
        key: 'kindFilter',
        label: 'Вид утиля',
        options: [
          { value: 'all', label: 'Детали и двигатели' },
          { value: 'parts', label: 'Только детали' },
          { value: 'engines', label: 'Только двигатели целиком' },
        ],
      },
      {
        type: 'multi_select',
        key: 'columns',
        label: 'Колонки отчёта',
        options: SCRAP_REPORT_COLUMNS.map((c) => ({ value: c.key, label: c.label })),
        selectAllByDefault: true,
        labelHint: 'Какие колонки печатать. Пусто — все.',
      },
    ],
    columns: SCRAP_REPORT_COLUMNS,
  },
  {
    id: 'warehouse_stock_path_audit',
    title: 'Склад: проверка двойного учёта (номенклатура и карточка детали)',
    description:
      'Проверка: одна и та же деталь числится на складе дважды — и по номенклатуре, и по карточке детали, — либо только в одном из двух мест. Отчёт ничего не меняет, только показывает.',
    filters: [{ type: 'multi_select', key: 'warehouseIds', label: 'Склады (пусто = все)', optionsSource: 'warehouses' }],
    columns: [
      { key: 'issueKind', label: 'Тип' },
      { key: 'warehouseId', label: 'Склад (код)' },
      { key: 'partId', label: 'Деталь (код)' },
      { key: 'partLabel', label: 'Деталь' },
      { key: 'nomenclatureQty', label: 'Остаток по номенклатуре', kind: 'number', align: 'right' },
      { key: 'partCardQty', label: 'Остаток по карточке детали', kind: 'number', align: 'right' },
      { key: 'note', label: 'Примечание' },
    ],
  },
  {
    id: 'assembly_forecast_7d',
    title: 'Прогноз сборки двигателей',
    description: 'Что успеваем собрать по маркам на горизонте недели и каких деталей не хватит.',
    filters: [
      {
        type: 'select',
        key: 'assemblyPriorityMode',
        label: 'Приоритет сборки',
        labelHint:
          'Задаёт порядок марок на сборку. «Вручную» — по списку «Приоритетные марки». «По контрактам» — автоматически по непросроченным контрактам с отставанием от линейного графика (просроченные не учитываются). Режимы не смешиваются.',
        options: [
          { value: 'manual', label: 'Вручную' },
          { value: 'contracts', label: 'По контрактам' },
        ],
      },
      {
        type: 'multi_select',
        key: 'assemblyContractIds',
        label: 'Контракты для авто-приоритета',
        labelHint:
          'Доступно в режиме «По контрактам». Среди выбранных контрактов строится приоритет марок по отставанию от графика (самые рискованные — выше). По умолчанию выбраны все контракты; пустой список после загрузки опций означает все контракты.',
        optionsSource: 'assembly_forecast_contracts',
        selectAllByDefault: true,
      },
      {
        type: 'checkbox',
        key: 'assemblyForecastOnSiteOnly',
        label: 'Учитывать только двигатели в статусе ремонта:',
        labelHint:
          'Только в режиме «По контрактам». Включено — в прогнозе по объёму и приоритету учитываются только прикреплённые к контракту двигатели со статусом «Начат ремонт». Выключено — ориентир по суммарным количествам по маркам из первичного договора и всех ДС (остаток к исполнению с учётом уже завершённых единиц).',
      },
      {
        type: 'multi_select',
        key: 'warehouseIds',
        label: 'Склады',
        labelHint: 'Остатки и расход — только по выбранным складам. Пустой список после загрузки опций означает все склады.',
        optionsSource: 'warehouses',
        selectAllByDefault: true,
      },
      {
        type: 'multi_select',
        key: 'engineBrandIds',
        label: 'Марки двигателей',
        labelHint:
          'В расчёт попадают марки с действующей основной спецификацией сборки. Пусто (после загрузки) — все такие марки из справочника.',
        optionsSource: 'brands',
        selectAllByDefault: true,
      },
      {
        type: 'multi_select',
        key: 'priorityEngineBrandIds',
        label: 'Приоритетные марки',
        labelHint:
          'В режиме «Вручную» — в первую очередь на сборку. В режиме «По контрактам» список задаётся автоматически.',
        optionsSource: 'brands',
      },
      {
        type: 'number',
        key: 'targetEnginesPerDay',
        label: 'Количество двигателей в сутки',
        labelHint: 'Целевой общий выпуск за сутки по цеху; при дефиците факт может быть ниже.',
        min: 0,
        max: 500,
        step: 1,
        defaultValue: 4,
      },
      {
        type: 'number',
        key: 'sameBrandBatchSize',
        label: 'Одинаковая марка в сутки',
        labelHint: 'Не больше указанного числа двигателей одной марки за сутки (стараться подряд).',
        min: 1,
        max: 500,
        step: 1,
        defaultValue: 2,
      },
      {
        type: 'number',
        key: 'horizonDays',
        label: 'Горизонт, дней',
        labelHint: 'На сколько суток вперёд строится план.',
        min: 1,
        max: 31,
        step: 1,
        defaultValue: 7,
      },
      {
        type: 'multi_select',
        key: 'workingWeekdays',
        label: 'Рабочие дни недели',
        labelHint:
          'Отмеченные дни считаются рабочими и участвуют в расчёте сборки. Неотмеченные дни считаются выходными: в результате они показываются строкой «Выходной» без расчёта сборки. По умолчанию рабочие понедельник–суббота; воскресенье — выходной (его можно отметить как рабочий).',
        options: [
          { value: '1', label: 'Понедельник' },
          { value: '2', label: 'Вторник' },
          { value: '3', label: 'Среда' },
          { value: '4', label: 'Четверг' },
          { value: '5', label: 'Пятница' },
          { value: '6', label: 'Суббота' },
          { value: '0', label: 'Воскресенье' },
        ],
      },
    ],
    columns: [
      { key: 'dayLabel', label: 'Дата и день недели' },
      { key: 'engineBrand', label: 'Марка двигателя' },
      { key: 'plannedEngines', label: 'Кол-во двигателей', kind: 'number', align: 'right' },
      { key: 'status', label: 'Статус сборки' },
      { key: 'requiredComponentsSummary', label: 'Комплектующие' },
    ],
  },
  {
    id: 'part_movement_journal',
    title: 'Журнал движений деталей',
    description:
      'История всех движений по партиям деталей: разборка → ремфонд → склад цеха → сборка/возврат. Фильтрация по складу, типу движения, документу и двигателю.',
    filters: [
      { type: 'date_range', key: 'period', label: 'Период', startKey: 'startMs', endKey: 'endMs' },
      {
        type: 'multi_select',
        key: 'warehouseIds',
        label: 'Склады',
        labelHint:
          'Ремонтный фонд, цеха 1–7, «в сборке», утиль, основной склад. Пустой список — все места хранения.',
        optionsSource: 'warehouses',
      },
      {
        type: 'multi_select',
        key: 'movementTypes',
        label: 'Типы движений',
        labelHint:
          'Какие движения показать: разборка, ремонт, списание в сборку, возврат из сборки, сторно. Пусто — все движения.',
        options: [
          { value: 'dismantle_in', label: 'Разборка → ремфонд' },
          { value: 'dismantle_scrap_in', label: 'Разборка → утиль' },
          { value: 'repair_out', label: 'Ремонт: списано из ремфонда' },
          { value: 'repair_in', label: 'Ремонт: приход на склад цеха' },
          { value: 'assembly_consumption_out', label: 'Сборка: списание со склада' },
          { value: 'assembly_consumption_in', label: 'Сборка: приход на «в сборке»' },
          { value: 'assembly_return_out', label: 'Возврат из сборки' },
          { value: 'assembly_return_in_rework', label: 'Возврат → ремфонд (доработка)' },
          { value: 'assembly_return_in_scrap', label: 'Возврат → утиль' },
          { value: 'receipt', label: 'Приход (прочий)' },
          { value: 'issue', label: 'Расход (прочий)' },
          { value: 'writeoff', label: 'Списание' },
          { value: 'transfer_in', label: 'Перемещение: приход' },
          { value: 'transfer_out', label: 'Перемещение: расход' },
        ],
      },
      {
        type: 'text',
        key: 'engineId',
        label: 'Двигатель',
        placeholder: '№ двигателя (необязательно)',
        labelHint: 'Показать только движения по одному двигателю. Вводится номер двигателя из его карточки.',
      },
      {
        type: 'text',
        key: 'nomenclatureSearch',
        label: 'Деталь (поиск по названию/коду)',
        placeholder: 'часть имени или кода',
      },
    ],
    columns: [
      { key: 'performedAt', label: 'Дата/время', kind: 'datetime' },
      { key: 'movementTypeLabel', label: 'Тип движения' },
      { key: 'direction', label: 'Направление' },
      { key: 'warehouseLabel', label: 'Локация' },
      { key: 'nomenclatureName', label: 'Деталь' },
      { key: 'nomenclatureCode', label: 'Код' },
      { key: 'qty', label: 'Кол-во', kind: 'number', align: 'right' },
      { key: 'engineLabel', label: '№ двигателя' },
      { key: 'documentDocNo', label: '№ документа' },
      { key: 'documentDocType', label: 'Тип документа' },
      { key: 'performedBy', label: 'Исполнитель' },
      { key: 'reason', label: 'Причина' },
    ],
  },
  {
    id: 'stock_turnover',
    title: 'Оборотная ведомость по складу',
    description:
      'Классическая оборотка по номенклатуре и локации: сальдо на начало периода + приход − расход = сальдо на конец. Сальдо привязаны к текущим остаткам регистра.',
    filters: [
      { type: 'date_range', key: 'period', label: 'Период', startKey: 'startMs', endKey: 'endMs' },
      {
        type: 'multi_select',
        key: 'warehouseIds',
        label: 'Склады',
        labelHint: 'Локации остатков. Пустой список = все.',
        optionsSource: 'warehouses',
      },
      {
        type: 'text',
        key: 'nomenclatureSearch',
        label: 'Деталь (поиск по названию/коду)',
        placeholder: 'часть имени или кода',
      },
      {
        type: 'checkbox',
        key: 'onlyWithMovements',
        label: 'Только с движением за период',
        labelHint: 'Скрыть позиции, у которых за период не было ни прихода, ни расхода (только сальдо).',
      },
    ],
    columns: [
      { key: 'warehouseLabel', label: 'Локация' },
      { key: 'nomenclatureName', label: 'Деталь' },
      { key: 'nomenclatureCode', label: 'Код' },
      { key: 'openingQty', label: 'Сальдо нач.', kind: 'number', align: 'right' },
      { key: 'receiptQty', label: 'Приход', kind: 'number', align: 'right' },
      { key: 'issueQty', label: 'Расход', kind: 'number', align: 'right' },
      { key: 'closingQty', label: 'Сальдо кон.', kind: 'number', align: 'right' },
    ],
  },
  {
    id: 'norms_purchase_plan',
    title: 'План закупок по нормам',
    description:
      'Для экономистов: набор норм замены по марке × процент замены × число двигателей = сколько нужно; минус свободные остатки = сколько закупить. Считается по нормам ремонта, а не по спецификации сборки: спецификация описывает комплект, а не то, как часто деталь меняют. Если процент не задан, деталь считается заменяемой полностью.',
    filters: [
      {
        type: 'select',
        key: 'brandId',
        label: 'Марка двигателя',
        labelHint: 'Марка двигателя: план считается по её действующему набору норм замены.',
        optionsSource: 'assemblyBrands',
      },
      {
        type: 'number',
        key: 'enginesCount',
        label: 'Количество двигателей',
        labelHint: 'Плановое число ремонтов, на которое считается закупка.',
        min: 1,
        max: 10000,
        step: 1,
        defaultValue: 1,
      },
      {
        type: 'checkbox',
        key: 'onlyToPurchase',
        label: 'Только позиции к закупке',
        labelHint: 'Скрыть строки, полностью закрытые свободными остатками.',
      },
    ],
    columns: [
      { key: 'componentName', label: 'Деталь' },
      { key: 'componentCode', label: 'Код' },
      { key: 'qtyPerUnit', label: 'Кол-во на 1 дв.', kind: 'number', align: 'right' },
      { key: 'normPercentLabel', label: 'Норма, %', align: 'right' },
      { key: 'planQty', label: 'План (шт)', kind: 'number', align: 'right' },
      { key: 'availableQty', label: 'Доступно', kind: 'number', align: 'right' },
      { key: 'repairFundQty', label: 'Ремфонд', kind: 'number', align: 'right' },
      { key: 'toPurchaseQty', label: 'К закупке', kind: 'number', align: 'right' },
      { key: 'variantNote', label: 'Примечание' },
    ],
  },
  {
    id: 'repair_fund_reconciliation',
    title: 'Сверка ремонтного фонда: экземпляры и остаток',
    description:
      'Сверка двух учётов ремонтного фонда: клеймёные экземпляры против общего остатка по каждой номенклатуре. Экземпляров больше остатка — расхождение, которое нужно разобрать: ошибка может быть с любой стороны.',
    filters: [
      {
        type: 'text',
        key: 'nomenclatureSearch',
        label: 'Деталь (поиск по названию/коду)',
        placeholder: 'часть имени или кода',
      },
      {
        type: 'checkbox',
        key: 'onlyMismatch',
        label: 'Только расхождения',
        labelHint: 'Показать только позиции, где клеймёных экземпляров числится больше, чем агрегатный остаток фонда.',
      },
    ],
    columns: [
      { key: 'nomenclatureName', label: 'Деталь' },
      { key: 'nomenclatureCode', label: 'Код' },
      { key: 'instancesInFund', label: 'Экземпляров «в ремфонде»', kind: 'number', align: 'right' },
      { key: 'fundQty', label: 'Остаток фонда, всего', kind: 'number', align: 'right' },
      { key: 'unnamedQty', label: 'Без клейма (остаток минус экземпляры)', kind: 'number', align: 'right' },
      { key: 'excessInstances', label: 'Экземпляров сверх остатка ⚠', kind: 'number', align: 'right' },
      { key: 'stampedNumbers', label: 'Личные №' },
    ],
  },
  {
    id: 'workshop_throughput',
    title: 'Выработка цехов',
    description: 'Сколько деталей отремонтировано за период — по цехам и номенклатуре.',
    filters: [
      { type: 'date_range', key: 'period', label: 'Период', startKey: 'startMs', endKey: 'endMs' },
      {
        type: 'multi_select',
        key: 'warehouseIds',
        label: 'Склады цехов',
        labelHint: 'Показать только выбранные цеха. Пусто — все цеха.',
        optionsSource: 'warehouses',
      },
    ],
    columns: [
      { key: 'warehouseLabel', label: 'Цех' },
      { key: 'nomenclatureName', label: 'Деталь' },
      { key: 'nomenclatureCode', label: 'Код' },
      { key: 'qtyRepaired', label: 'Отремонтировано, шт', kind: 'number', align: 'right' },
      { key: 'records', label: 'Записей', kind: 'number', align: 'right' },
    ],
  },
  {
    id: 'work_sheets',
    title: 'Этапы ремонта',
    description:
      'Строки этапов работ по видам (укладка вала, обкатка, сборка, …) — те же записи истории ремонта, что на экране ' +
      '«Этапы ремонта», за всё время. Список с панелью ступеней (вид работ, марка, рекламация, возврат и его причина, заказчик, договор, цех, исполнитель, дата и поля видов работ), ' +
      'настройкой колонок, колонкой «Возврат» (номер прохода), группировкой по виду работ / договору / цеху / заказчику / возвратам / причине возврата с итогами и печатью.',
    filters: [],
    columns: [],
    presentation: 'list',
  },
  {
    id: 'engine_readiness_to_assemble',
    title: 'Готовность двигателей к сборке',
    description:
      'Для каждого принятого или разобранного двигателя — каких деталей не хватает по спецификации сборки: ' +
      'сколько нужно минус то, что уже лежит в цехах и в ремонтном фонде.',
    filters: [
      {
        type: 'multi_select',
        key: 'engineBrandIds',
        label: 'Марки двигателей',
        optionsSource: 'brands',
      },
      {
        type: 'checkbox',
        key: 'showOnlyShortages',
        label: 'Только с дефицитом',
      },
    ],
    columns: [
      { key: 'engineNumber', label: '№ двигателя' },
      { key: 'engineInternalNumber', label: 'Внутр. №' },
      { key: 'engineBrand', label: 'Марка' },
      { key: 'enginePhase', label: 'Фаза' },
      { key: 'totalComponents', label: 'Компонентов', kind: 'number', align: 'right' },
      { key: 'componentsShort', label: 'Дефицитных', kind: 'number', align: 'right' },
      { key: 'totalShortQty', label: 'Дефицит всего, шт', kind: 'number', align: 'right' },
      { key: 'shortageSummary', label: 'Чего не хватает (первые пять)' },
    ],
  },
  {
    id: 'defect_returns_summary',
    title: 'Сводка возвратов брака из сборки',
    description:
      'Детали, вернувшиеся из сборки за период: сколько ушло на доработку, сколько в утиль — по двигателям и номенклатуре.',
    filters: [
      { type: 'date_range', key: 'period', label: 'Период', startKey: 'startMs', endKey: 'endMs' },
      {
        type: 'select',
        key: 'mode',
        label: 'Режим возврата',
        options: [
          { value: 'all', label: 'Все' },
          { value: 'rework', label: 'На доработку' },
          { value: 'scrap', label: 'В утиль' },
        ],
      },
    ],
    columns: [
      { key: 'modeLabel', label: 'Режим' },
      { key: 'engineLabel', label: '№ двигателя' },
      { key: 'nomenclatureName', label: 'Деталь' },
      { key: 'nomenclatureCode', label: 'Код' },
      { key: 'qty', label: 'Кол-во', kind: 'number', align: 'right' },
      { key: 'returns', label: 'Возвратов, шт', kind: 'number', align: 'right' },
      { key: 'reasons', label: 'Причины' },
    ],
  },
  {
    id: 'movement_integrity_audit',
    title: 'Проверка целостности журнала движений',
    description:
      'Проверка журнала складских движений на скрытую правку: у каждой записи есть отпечаток, и он должен ' +
      'совпадать с отпечатком предыдущей. Записи, сделанные до включения проверки, отпечатка не имеют и ' +
      'показываются отдельно.',
    filters: [
      { type: 'date_range', key: 'period', label: 'Период (опц.)', startKey: 'startMs', endKey: 'endMs' },
      {
        type: 'checkbox',
        key: 'includePreChain',
        label: 'Показывать записи, сделанные до включения проверки',
      },
    ],
    columns: [
      { key: 'status', label: 'Статус' },
      { key: 'performedAt', label: 'Дата/время', kind: 'datetime' },
      { key: 'movementId', label: 'Код движения' },
      { key: 'movementType', label: 'Тип движения' },
      // «Склад (код)», а не «Склад»: билдер аудита складскую локацию не резолвит (справочник
      // живёт за REST, а отчёт обязан строиться офлайн), и заголовок без пометки обещал
      // название над идентификатором. Та же форма — в «Проверке двойного учёта» (:1426).
      { key: 'warehouseId', label: 'Склад (код)' },
      { key: 'prevHash', label: 'Отпечаток предыдущей записи' },
      { key: 'selfHash', label: 'Отпечаток записи' },
      { key: 'expectedPrev', label: 'Ожидался отпечаток' },
      { key: 'detail', label: 'Детали' },
    ],
  },
  {
    id: 'engine_kitting',
    title: 'Комплектование двигателя',
    description:
      'Подбор деталей на сборку конкретного двигателя: по BOM его марки — что уже выдано в сборку, ' +
      'что осталось выдать, где лежит доступное (склады/цеха), что можно закрыть ремфондом и чистый дефицит. ' +
      'Печать — пикинг-лист для кладовщика/комплектовщика.',
    filters: [
      {
        type: 'select',
        key: 'engineId',
        label: 'Двигатель',
        optionsSource: 'engines',
        labelHint: 'Двигатель, который комплектуем. По его марке подбирается действующая спецификация сборки.',
      },
      {
        type: 'checkbox',
        key: 'onlyMissing',
        label: 'Только неукомплектованные',
        labelHint: 'Показывать только позиции, по которым ещё осталось выдать детали.',
      },
    ],
    columns: [
      { key: 'componentName', label: 'Деталь' },
      { key: 'componentCode', label: 'Код' },
      { key: 'requiredQty', label: 'Требуется', kind: 'number', align: 'right' },
      { key: 'issuedQty', label: 'Выдано в сборку', kind: 'number', align: 'right' },
      { key: 'remainingQty', label: 'Осталось выдать', kind: 'number', align: 'right' },
      { key: 'availableQty', label: 'Доступно', kind: 'number', align: 'right' },
      { key: 'locationsHint', label: 'Где лежит' },
      { key: 'repairFundQty', label: 'В ремфонде', kind: 'number', align: 'right' },
      { key: 'deficitQty', label: 'Дефицит', kind: 'number', align: 'right' },
      { key: 'variantNote', label: 'Варианты / примечание' },
    ],
  },
  {
    id: 'supply_receipt_gap',
    title: 'Заявки снабжения без прихода на склад',
    description:
      'Контроль разрыва «снабжение → склад»: заявки в исполнении и исполненные — оформлен ли по ним ' +
      'приходный документ (связь через «Источник/ссылка» документа, кнопка «Оформить приход» на карточке заявки). ' +
      'Заявка без прихода = привезённое не оприходовано.',
    filters: [
      {
        type: 'date_range',
        key: 'period',
        label: 'Период',
        startKey: 'startMs',
        endKey: 'endMs',
        labelHint: 'По дате заявки (исполнение / поступление / принятие / составление — первая заполненная).',
      },
      {
        type: 'checkbox',
        key: 'onlyMissing',
        label: 'Только без прихода',
      },
    ],
    columns: [
      { key: 'requestNumber', label: '№ заявки' },
      { key: 'statusLabel', label: 'Статус заявки' },
      { key: 'requestDate', label: 'Дата', kind: 'date' },
      { key: 'itemsCount', label: 'Позиций', kind: 'number', align: 'right' },
      { key: 'orderedQty', label: 'Заказано', kind: 'number', align: 'right' },
      { key: 'deliveredQty', label: 'Привезено', kind: 'number', align: 'right' },
      { key: 'receiptDocNo', label: 'Документ прихода' },
      { key: 'receiptStatusLabel', label: 'Статус документа' },
    ],
  },
  {
    id: 'ppe_summary_sheet',
    title: 'Сводная ведомость СИЗ',
    description: 'Сотрудник → позиция СИЗ: норма, срок носки, выдано всего, последняя и следующая выдачи.',
    filters: [
      { type: 'text', key: 'nameQuery', label: 'Сотрудник или позиция', placeholder: 'часть имени или названия' },
    ],
    columns: [
      { key: 'employee', label: 'Сотрудник' },
      { key: 'nomenclature', label: 'Позиция СИЗ' },
      { key: 'normQty', label: 'Норма (шт)', kind: 'number', align: 'right' },
      { key: 'wearMonths', label: 'Носка (мес)', kind: 'number', align: 'right' },
      { key: 'issuedQty', label: 'Выдано всего (шт)', kind: 'number', align: 'right' },
      { key: 'lastIssued', label: 'Последняя выдача', kind: 'date' },
      { key: 'nextDue', label: 'Следующая выдача', kind: 'date' },
      { key: 'status', label: 'Состояние' },
    ],
  },
  {
    id: 'ppe_issue_by_person',
    title: 'Ведомость по выдаче СИЗ',
    description:
      'По каждому сотруднику: что выдано (набор позиций с размерами) и что не выдано (позиция, причина и количество). Нехватка — та же величина, что и в заявке на закупку.',
    filters: [
      { type: 'text', key: 'nameQuery', label: 'Сотрудник или позиция', placeholder: 'часть имени или названия' },
      { type: 'checkbox', key: 'onlyMissing', label: 'Только с нехваткой' },
    ],
    columns: [
      { key: 'employee', label: 'Сотрудник' },
      { key: 'postTitle', label: 'Должность' },
      { key: 'issued', label: 'Выдано' },
      { key: 'missing', label: 'Не выдано' },
      { key: 'state', label: 'Состояние' },
    ],
  },
  {
    id: 'ppe_by_size',
    title: 'Список СИЗ по размерам',
    description: 'Модель → размеры: сколько сотрудников нуждается, сколько выдано всего.',
    filters: [
      { type: 'text', key: 'nameQuery', label: 'Модель или размер', placeholder: 'часть названия' },
    ],
    columns: [
      { key: 'base', label: 'Модель' },
      { key: 'size', label: 'Размер' },
      { key: 'employeesCount', label: 'Сотрудников', kind: 'number', align: 'right' },
      { key: 'issuedQty', label: 'Выдано всего (шт)', kind: 'number', align: 'right' },
    ],
  },
  {
    id: 'ppe_unissued',
    title: 'Справка по невыданному СИЗ',
    description: 'Кому и что пора выдавать: просрочка и позиции без единой выдачи.',
    filters: [
      { type: 'text', key: 'nameQuery', label: 'Сотрудник или позиция', placeholder: 'часть имени или названия' },
      { type: 'checkbox', key: 'onlyOverdue', label: 'Только невыданное' },
    ],
    columns: [
      { key: 'employee', label: 'Сотрудник' },
      { key: 'nomenclature', label: 'Позиция СИЗ' },
      { key: 'normQty', label: 'Норма (шт)', kind: 'number', align: 'right' },
      { key: 'lastIssued', label: 'Последняя выдача', kind: 'date' },
      { key: 'nextDue', label: 'Срок выдачи', kind: 'date' },
      { key: 'overdueDays', label: 'Дней просрочки', kind: 'number', align: 'right' },
      { key: 'status', label: 'Состояние' },
    ],
  },
  {
    id: 'ppe_stock_list',
    title: 'Складская ведомость СИЗ',
    description: 'Остатки спецодежды по складам: только номенклатура спецодежды.',
    filters: [
      { type: 'text', key: 'nameQuery', label: 'Позиция', placeholder: 'часть названия' },
      { type: 'multi_select', key: 'warehouseIds', label: 'Склады (пусто = все)', optionsSource: 'warehouses' },
    ],
    columns: [
      { key: 'nomenclature', label: 'Позиция СИЗ' },
      { key: 'warehouse', label: 'Склад' },
      { key: 'qty', label: 'Остаток', kind: 'number', align: 'right' },
      { key: 'reservedQty', label: 'Резерв', kind: 'number', align: 'right' },
    ],
  },
  {
    id: 'ppe_request_sheet',
    title: 'Заявка на СИЗ',
    description:
      'Что заказать по позициям и размерам: потребность (не выдано, выдано частично, подошёл срок, сдано) минус остаток склада. Выданное показано отдельно и дважды не вычитается — выдача списывает склад. Где позиции нет на складе, остаток — прочерк, а не ноль.',
    filters: [
      { type: 'text', key: 'nameQuery', label: 'Позиция', placeholder: 'часть названия' },
      { type: 'multi_select', key: 'warehouseIds', label: 'Склады учёта остатков (пусто = все)', optionsSource: 'warehouses' },
    ],
    columns: [
      { key: 'nomenclature', label: 'Позиция СИЗ' },
      { key: 'size', label: 'Размер' },
      { key: 'demandQty', label: 'Нужно (шт)', kind: 'number', align: 'right' },
      { key: 'issuedQty', label: 'Выдано (шт)', kind: 'number', align: 'right' },
      { key: 'stockQty', label: 'На складе (шт)', kind: 'number', align: 'right' },
      { key: 'toBuyQty', label: 'К закупке (шт)', kind: 'number', align: 'right' },
      { key: 'priceRub', label: 'Цена, руб', kind: 'number', align: 'right' },
      { key: 'amountRub', label: 'Сумма, руб', kind: 'number', align: 'right' },
    ],
  },
  {
    id: 'ppe_issued',
    title: 'По выданному СИЗ',
    description: 'Каждая выдача СИЗ за период: кому, что, сколько и по какому документу.',
    filters: [
      { type: 'date_range', key: 'period', label: 'Период выдачи', startKey: 'startMs', endKey: 'endMs', unboundedByDefault: true },
      { type: 'text', key: 'nameQuery', label: 'Сотрудник или позиция', placeholder: 'часть имени или названия' },
      { type: 'multi_select', key: 'employeeIds', label: 'Сотрудники (пусто = все)', optionsSource: 'employees' },
    ],
    columns: [
      { key: 'issuedAt', label: 'Дата выдачи', kind: 'date' },
      { key: 'employee', label: 'Сотрудник' },
      { key: 'nomenclature', label: 'Позиция СИЗ' },
      { key: 'qty', label: 'Кол-во', kind: 'number', align: 'right' },
      { key: 'documentNo', label: 'Документ' },
    ],
  },
  {
    id: 'ppe_writeoffs',
    title: 'Списания СИЗ',
    description: 'Списания спецодежды за период; сторно показано со знаком минус, итог — чистое списание.',
    filters: [
      { type: 'date_range', key: 'period', label: 'Период', startKey: 'startMs', endKey: 'endMs', unboundedByDefault: true },
      { type: 'multi_select', key: 'warehouseIds', label: 'Склады (пусто = все)', optionsSource: 'warehouses' },
      { type: 'text', key: 'nameQuery', label: 'Позиция', placeholder: 'часть названия' },
    ],
    columns: [
      { key: 'performedAt', label: 'Дата', kind: 'date' },
      { key: 'operation', label: 'Операция' },
      { key: 'warehouse', label: 'Склад' },
      { key: 'nomenclature', label: 'Позиция СИЗ' },
      { key: 'qty', label: 'Кол-во', kind: 'number', align: 'right' },
      { key: 'documentNo', label: 'Документ' },
      { key: 'reason', label: 'Причина' },
    ],
  },
  {
    id: 'ppe_operations',
    title: 'Складские операции СИЗ',
    description: 'Все движения по номенклатуре спецодежды: приход, выдача, списание, перемещения — с документом и направлением.',
    filters: [
      { type: 'date_range', key: 'period', label: 'Период', startKey: 'startMs', endKey: 'endMs', unboundedByDefault: true },
      { type: 'multi_select', key: 'warehouseIds', label: 'Склады (пусто = все)', optionsSource: 'warehouses' },
      { type: 'text', key: 'nameQuery', label: 'Позиция', placeholder: 'часть названия' },
    ],
    columns: [
      { key: 'performedAt', label: 'Дата', kind: 'date' },
      { key: 'operation', label: 'Операция' },
      { key: 'direction', label: 'Направление' },
      { key: 'warehouse', label: 'Склад' },
      { key: 'nomenclature', label: 'Позиция СИЗ' },
      { key: 'qty', label: 'Кол-во', kind: 'number', align: 'right' },
      { key: 'documentNo', label: 'Документ' },
    ],
  },
  {
    id: 'ppe_recipients',
    title: 'Получившие СИЗ за период',
    description: 'Сотрудники, которым выдавали СИЗ в выбранном периоде: сколько выдач, позиций и штук.',
    filters: [
      { type: 'date_range', key: 'period', label: 'Период выдачи', startKey: 'startMs', endKey: 'endMs', unboundedByDefault: true },
      { type: 'text', key: 'nameQuery', label: 'Сотрудник', placeholder: 'часть имени' },
    ],
    columns: [
      { key: 'employee', label: 'Сотрудник' },
      { key: 'entriesCount', label: 'Выдач', kind: 'number', align: 'right' },
      { key: 'nomenclaturesCount', label: 'Позиций', kind: 'number', align: 'right' },
      { key: 'totalQty', label: 'Всего (шт)', kind: 'number', align: 'right' },
    ],
  },
  {
    id: 'ppe_coverage',
    title: 'Обеспеченность СИЗ',
    description: 'Формула: сотрудник обеспечен, если по всем позициям его норм есть выдача в срок (нет просроченных и ни разу не выданных). Обеспеченность — доля таких среди сотрудников с карточками.',
    filters: [
      { type: 'text', key: 'nameQuery', label: 'Сотрудник', placeholder: 'часть имени' },
    ],
    columns: [
      { key: 'employee', label: 'Сотрудник' },
      { key: 'normPositions', label: 'Позиций в норме', kind: 'number', align: 'right' },
      { key: 'inTimeCount', label: 'В сроке', kind: 'number', align: 'right' },
      { key: 'overdueCount', label: 'Просрочено', kind: 'number', align: 'right' },
      { key: 'state', label: 'Состояние' },
    ],
  },
  {
    id: 'ppe_annual_need',
    title: 'Среднегодовая потребность в СИЗ',
    description: 'Потребность в год из норм: норма × 12 / срок носки, по каждому сотруднику. Считается из норм, а не из истории выдач.',
    filters: [
      { type: 'text', key: 'nameQuery', label: 'Позиция', placeholder: 'часть названия' },
    ],
    columns: [
      { key: 'nomenclature', label: 'Позиция СИЗ' },
      { key: 'employeesCount', label: 'Сотрудников', kind: 'number', align: 'right' },
      { key: 'perEmployeeQty', label: 'В год на человека (шт)', kind: 'number', align: 'right' },
      { key: 'annualQty', label: 'Итого в год (шт)', kind: 'number', align: 'right' },
      { key: 'priceRub', label: 'Цена, руб', kind: 'number', align: 'right' },
      { key: 'annualAmountRub', label: 'Сумма в год, руб', kind: 'number', align: 'right' },
    ],
  },
  {
    id: 'assembly_composition',
    title: 'Из чего собран двигатель',
    description: 'Строки сборки по двигателям и заездам: деталь, серийный номер, количество, статус, даты установки/снятия, фактическая цена приходной строки и сумма.',
    filters: [
      { type: 'multi_select', key: 'engineIds', label: 'Двигатели (пусто = все)', optionsSource: 'engines' },
      {
        type: 'select',
        key: 'status',
        label: 'Статус строки',
        options: [
          { value: 'all', label: 'Все' },
          { value: 'reserved', label: 'Зарезервирована' },
          { value: 'installed', label: 'Установлена' },
          { value: 'removed', label: 'Снята' },
        ],
      },
      { type: 'text', key: 'partSearch', label: 'Деталь или серийный номер', placeholder: 'часть названия/кода/номера' },
    ],
    columns: [
      { key: 'engineLabel', label: 'Двигатель' },
      { key: 'engineBrand', label: 'Марка' },
      { key: 'visit', label: 'Заезд' },
      { key: 'partName', label: 'Деталь' },
      { key: 'partCode', label: 'Код' },
      { key: 'serialNumber', label: 'Серийный номер' },
      { key: 'qty', label: 'Кол-во', kind: 'number', align: 'right' },
      { key: 'priceRub', label: 'Цена, ₽', kind: 'number', align: 'right' },
      { key: 'amountRub', label: 'Сумма, ₽', kind: 'number', align: 'right' },
      { key: 'statusLabel', label: 'Статус' },
      { key: 'installedAt', label: 'Установлена', kind: 'date' },
      { key: 'removedAt', label: 'Снята', kind: 'date' },
      { key: 'author', label: 'Автор' },
    ],
  },
  {
    id: 'assembly_consumed_period',
    title: 'Детали, ушедшие на двигатели за период',
    description: 'Установленные в сборку детали за выбранный период: двигатель, деталь, серийный номер, количество, дата установки, фактическая цена приходной строки и сумма.',
    filters: [
      { type: 'date_range', key: 'period', label: 'Период установки', startKey: 'startMs', endKey: 'endMs', unboundedByDefault: true },
      { type: 'multi_select', key: 'engineIds', label: 'Двигатели (пусто = все)', optionsSource: 'engines' },
      { type: 'text', key: 'partSearch', label: 'Деталь или серийный номер', placeholder: 'часть названия/кода/номера' },
    ],
    columns: [
      { key: 'installedAt', label: 'Дата установки', kind: 'date' },
      { key: 'engineLabel', label: 'Двигатель' },
      { key: 'engineBrand', label: 'Марка' },
      { key: 'visit', label: 'Заезд' },
      { key: 'partName', label: 'Деталь' },
      { key: 'partCode', label: 'Код' },
      { key: 'serialNumber', label: 'Серийный номер' },
      { key: 'qty', label: 'Кол-во', kind: 'number', align: 'right' },
      { key: 'priceRub', label: 'Цена, ₽', kind: 'number', align: 'right' },
      { key: 'amountRub', label: 'Сумма, ₽', kind: 'number', align: 'right' },
      { key: 'removedAt', label: 'Снята', kind: 'date' },
      { key: 'statusLabel', label: 'Статус' },
      { key: 'author', label: 'Автор' },
    ],
  },
  {
    id: 'part_instance_history',
    title: 'Движение и история детали',
    description: 'Журнал экземпляра: приход, резерв, установка, снятие, утиль и перемещения — с датой, автором, двигателем, документом, фактической ценой приходной строки и суммой (для прихода и установки).',
    filters: [
      { type: 'text', key: 'instanceQuery', label: 'Серийный номер или деталь', placeholder: 'часть номера/названия/кода' },
      { type: 'date_range', key: 'period', label: 'Период события', startKey: 'startMs', endKey: 'endMs', unboundedByDefault: true },
    ],
    columns: [
      { key: 'eventAt', label: 'Дата', kind: 'datetime' },
      { key: 'eventLabel', label: 'Событие' },
      { key: 'partName', label: 'Деталь' },
      { key: 'partCode', label: 'Код' },
      { key: 'serialNumber', label: 'Серийный номер' },
      { key: 'qty', label: 'Кол-во', kind: 'number', align: 'right' },
      { key: 'priceRub', label: 'Цена, ₽', kind: 'number', align: 'right' },
      { key: 'amountRub', label: 'Сумма, ₽', kind: 'number', align: 'right' },
      { key: 'instanceStatusLabel', label: 'Статус экземпляра' },
      { key: 'author', label: 'Кто' },
      { key: 'engineLabel', label: 'Двигатель' },
      { key: 'visit', label: 'Заезд' },
      { key: 'document', label: 'Документ' },
      { key: 'note', label: 'Примечание' },
    ],
  },
  {
    id: 'repair_fund_reserves',
    title: 'Резервы ремфонда',
    description: 'Детали, зарезервированные в ремфонде под сборку заездов: двигатель, деталь, серийный номер, количество, дата резерва, фактическая цена приходной строки и сумма.',
    filters: [
      { type: 'multi_select', key: 'engineIds', label: 'Двигатели (пусто = все)', optionsSource: 'engines' },
      { type: 'text', key: 'partSearch', label: 'Деталь или серийный номер', placeholder: 'часть названия/кода/номера' },
    ],
    columns: [
      { key: 'engineLabel', label: 'Двигатель' },
      { key: 'engineBrand', label: 'Марка' },
      { key: 'visit', label: 'Заезд' },
      { key: 'partName', label: 'Деталь' },
      { key: 'partCode', label: 'Код' },
      { key: 'serialNumber', label: 'Серийный номер' },
      { key: 'qty', label: 'Кол-во', kind: 'number', align: 'right' },
      { key: 'priceRub', label: 'Цена, ₽', kind: 'number', align: 'right' },
      { key: 'amountRub', label: 'Сумма, ₽', kind: 'number', align: 'right' },
      { key: 'reservedAt', label: 'Резерв с', kind: 'date' },
      { key: 'author', label: 'Автор' },
    ],
  },
  {
    id: 'part_lots_contract',
    title: 'Партии деталей по договору',
    description:
      'Позиции договора и их партии: план, поступление, работа, готовность, отгрузка и списание — для отчёта перед руководством.',
    filters: [
      {
        type: 'select',
        key: 'contractId',
        label: 'Договор',
        optionsSource: 'contracts',
        labelHint: 'Отчёт строится по всем позициям выбранного договора. Договор обязателен.',
      },
    ],
    columns: [
      { key: 'partName', label: 'Деталь' },
      { key: 'partCode', label: 'Код' },
      { key: 'plan', label: 'План, шт', kind: 'number', align: 'right' },
      { key: 'received', label: 'Поступило, шт', kind: 'number', align: 'right' },
      { key: 'inWork', label: 'В работе, шт', kind: 'number', align: 'right' },
      { key: 'ready', label: 'Готово, шт', kind: 'number', align: 'right' },
      { key: 'repaired', label: 'Отремонтировано, шт', kind: 'number', align: 'right' },
      { key: 'shipped', label: 'Отгружено, шт', kind: 'number', align: 'right' },
      { key: 'scrapped', label: 'Списано, шт', kind: 'number', align: 'right' },
    ],
  },
];
