// Contract sections structure (stored in contract.attributes.contract_sections as JSON).

export type ContractEngineBrandRow = {
  engineBrandId: string;
  qty: number;
  unitPrice: number;
};

export type ContractPartRow = {
  partId: string;
  qty: number;
  unitPrice: number;
};

export type ContractExecutionPartRow = {
  partId: string;
  plannedQty: number;
  completedQty: number;
};

/**
 * Вид контракта: гособоронзаказ (ГОЗ) или гражданский.
 *
 * Просьба владельца 08.09.2026 — по виду фильтруется список. Уточнение 13.11.2026:
 * подпись «Военный» заменена на «ГОЗ» (государственный оборонный заказ), а вид по
 * умолчанию — ГОЗ: забытый переключатель не должен оставлять договор без вида,
 * переключать на гражданский нужно осознанно.
 *
 * Хранимое значение остаётся прежним ('military'/'civil') — миграция данных не
 * нужна; меняются подпись и умолчание.
 *
 * Живёт ВНУТРИ `contract_sections`, а не отдельным EAV-атрибутом: с 2026-08-18
 * действует EAV-freeze (AGENTS.md §EAV), а строгая таблица `erp_contracts` —
 * зеркало EAV, писать в неё напрямую нельзя. Поле в уже существующем JSON не
 * заводит ни атрибута, ни колонки и само доезжает до зеркала (`sections_json`).
 */
export type ContractKind = 'military' | 'civil';

/** Вид по умолчанию: государственный оборонный заказ. */
export const DEFAULT_CONTRACT_KIND: ContractKind = 'military';

export const CONTRACT_KIND_LABELS: Record<ContractKind, string> = {
  military: 'ГОЗ',
  civil: 'Гражданский',
};

export function parseContractKind(raw: unknown): ContractKind | null {
  const value = String(raw ?? '').trim();
  return value === 'military' || value === 'civil' ? value : null;
}

export type ContractPrimarySection = {
  number: string;
  signedAt: number | null;
  dueAt: number | null;
  internalNumber: string;
  customerId: string | null;
  /** Вид договора: по умолчанию — государственный оборонный заказ («ГОЗ»). */
  kind: ContractKind;
  /**
   * Сколько дней даётся на ремонт двигателя с момента приезда на завод (владелец
   * 22.09.2026). Раньше срок был зашит в код одним числом на весь завод, а он у
   * каждого контракта свой. Пусто — значит срок не оговорён, берётся общий по умолчанию.
   *
   * Живёт ВНУТРИ contract_sections, а не отдельным атрибутом: EAV заморожен
   * (AGENTS.md §EAV), а секции едут в зеркало `erp_contracts.sections_json` сами —
   * миграции не нужно. Дополнения наследуют срок основной секции: разный срок на ДС
   * владелец не просил, а лишнее поле в каждом ДС пришлось бы заполнять вручную.
   */
  repairDays?: number;
  /**
   * Ставка НДС раздела, % (20 или 22). Цена по договору считается С НДС — поэтому
   * «без НДС» = цена ÷ (1 + ставка/100), а «в т.ч. НДС» = остаток.
   *
   * Живёт ВНУТРИ contract_sections (как и срок ремонта): EAV заморожен, а секции едут
   * в зеркало `erp_contracts.sections_json` сами — миграция не нужна. Пусто — ставка не
   * оговорена, и сводка показывает «—», а не ноль (ноль означал бы «НДС нет»).
   */
  vatPercent?: number;
  engineBrands: ContractEngineBrandRow[];
  parts: ContractPartRow[];
};

export type ContractAddonSection = {
  number: string;
  /**
   * Стабильный порядковый номер ДС в пределах контракта (1, 2, 3…). Присваивается
   * при создании (`max(seq)+1`), НЕ переиспользуется при удалении — привязки
   * двигателей (`contract_section_number = "ДС {seq}"`) не ломаются. Для легаси-ДС
   * без сохранённого seq парсер подставляет позиционный (idx+1) до первого пересохранения.
   */
  seq: number;
  signedAt: number | null;
  dueAt: number | null;
  /** Когда ДС заведено (ms). null для легаси-ДС → не попадает в напоминание о «новых». */
  createdAt: number | null;
  /** Произвольное примечание оператора к дополнительному соглашению. */
  note: string;
  /** Ставка НДС раздела, % — см. `ContractPrimarySection.vatPercent`. */
  vatPercent?: number;
  engineBrands: ContractEngineBrandRow[];
  parts: ContractPartRow[];
};

export type ContractSections = {
  primary: ContractPrimarySection;
  addons: ContractAddonSection[];
};

export const CONTRACT_EXECUTION_PARTS_ATTR_CODE = 'contract_execution_parts';

export const STATUS_CODES = [
  'status_rework_sent',
  'status_scrap_confirmed',
  'status_repair_started',
  'status_repaired',
  'status_customer_sent',
  'status_customer_accepted',
  'status_storage_received',
  'status_rejected',
] as const;

export type StatusCode = (typeof STATUS_CODES)[number];

export const STATUS_DATE_CODES: Record<StatusCode, `${StatusCode}_date`> = {
  status_rework_sent: 'status_rework_sent_date',
  status_scrap_confirmed: 'status_scrap_confirmed_date',
  status_storage_received: 'status_storage_received_date',
  status_repair_started: 'status_repair_started_date',
  status_repaired: 'status_repaired_date',
  status_customer_sent: 'status_customer_sent_date',
  status_customer_accepted: 'status_customer_accepted_date',
  status_rejected: 'status_rejected_date',
};

export function statusDateCode(code: StatusCode): string {
  return STATUS_DATE_CODES[code];
}

export const STATUS_LABELS: Record<StatusCode, string> = {
  // Переоборудован из «Отправлен заказчику на перекомплектацию» (2026-07-15, на проде
  // флаг не использовался — 0 записей). Утиль: двигатель признан неремонтопригодным,
  // после дефектовки собран обратно и возвращён заказчику без ремонта (или с недоремонтом).
  status_rework_sent: 'Утиль — отправлен заказчику',
  // Ранняя метка утиля: ставится по итогам дефектовки, до сборки и отправки. Снимает
  // блокировку выдачи Assembly-наряда по утильным деталям (для утильного двигателя утиль
  // в дефектовке — ожидаемое состояние): его собирают обратно из чего есть, включая утиль.
  status_scrap_confirmed: 'Признан утильным',
  status_storage_received: 'Принят на хранение',
  status_repair_started: 'Начат ремонт',
  status_repaired: 'Отремонтирован',
  status_customer_sent: 'Отправлен заказчику',
  status_customer_accepted: 'Принято заказчиком',
  status_rejected: 'Забракован',
};

export function statusProgressPct(code: StatusCode | null | undefined): number {
  if (!code) return 0;
  switch (code) {
    case 'status_customer_sent':
    case 'status_rejected':
    case 'status_customer_accepted':
    case 'status_rework_sent': // утиль — терминальный исход: двигатель покинул завод
      return 100;
    case 'status_repaired':
      return 70;
    case 'status_repair_started':
      return 40;
    case 'status_storage_received':
      return 20;
    // `status_scrap_confirmed` — 0: судьба двигателя решена, но он ещё на заводе (его
    // собирают перед возвратом). Прогресс закрывает отправка (`status_rework_sent`).
    default:
      return 0;
  }
}

/**
 * Значение флага статуса из EAV — единственный разбор на весь проект.
 *
 * В базе одно и то же «нет» лежит тремя представлениями: настоящим булевым (так пишет
 * карточка), строкой `'false'` (импорт 11.06.2026) и отсутствием строки вовсе. Простое
 * `Boolean(value)` на строке `'false'` даёт **истину** — и отчёт печатает статус, которого
 * у двигателя нет. Обратная ошибка не менее тиха: строгое `value === true` роняет `'true'`
 * из того же импорта, и гейт пропускает то, что обязан был остановить.
 */
export function isEavFlagSet(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1;
  if (typeof value === 'string') {
    const t = value.trim().toLowerCase();
    return t === 'true' || t === '1';
  }
  return false;
}

/** Снимок всех флагов статуса из EAV-атрибутов сущности. */
export function statusFlagsFromAttrs(
  attrs: Record<string, unknown> | null | undefined,
): Partial<Record<StatusCode, boolean>> {
  const flags: Partial<Record<StatusCode, boolean>> = {};
  if (!attrs) return flags;
  for (const code of STATUS_CODES) flags[code] = isEavFlagSet(attrs[code]);
  return flags;
}

/**
 * Утильный двигатель — признан неремонтопригодным на дефектовке (`status_scrap_confirmed`)
 * либо уже возвращён заказчику как утиль (`status_rework_sent`). Единый источник истины
 * для связки «утиль ⇄ наряд на сборку»: для такого двигателя утильные детали в дефектовке
 * — ожидаемое состояние, поэтому блокировка выдачи Assembly-наряда и авто-отзыв по утилю
 * не применяются (его собирают обратно из чего есть, чтобы вернуть заказчику).
 */
export function isScrapEngine(flags: Partial<Record<StatusCode, boolean>> | null | undefined): boolean {
  if (!flags) return false;
  return flags.status_scrap_confirmed === true || flags.status_rework_sent === true;
}

export function computeObjectProgress(flags: Partial<Record<StatusCode, boolean>>): number {
  let max = 0;
  for (const code of STATUS_CODES) {
    if (flags[code]) {
      const p = statusProgressPct(code);
      if (p > max) max = p;
    }
  }
  return max;
}

export type ProgressLinkedItem = {
  contractId?: string | null;
  statusFlags?: Partial<Record<StatusCode, boolean>> | null;
  /** Последний этап единого списка (шаг 8 плана) — бьёт замороженный флаг. */
  lastStageCode?: string | null;
  /** Дата этапа: без неё этап — план, а не факт, и в счёт не идёт. */
  lastStageAt?: number | null;
};

/** Датированный этап — факт, а не план (бездатые в порядок не входят). */
function datedStageAt(item: Pick<ProgressLinkedItem, 'lastStageAt'>): number | null {
  const at = item.lastStageAt;
  return typeof at === 'number' && Number.isFinite(at) && at > 0 ? at : null;
}

/** Принят заказчиком: флагом (старые двигатели) или датированным этапом. */
function isAcceptedStage(item: Pick<ProgressLinkedItem, 'statusFlags' | 'lastStageCode' | 'lastStageAt'>): boolean {
  if (item.statusFlags?.status_customer_accepted) return true;
  return String(item.lastStageCode ?? '').trim().toLowerCase() === 'accepted' && datedStageAt(item) !== null;
}

export type ProgressAggregate = {
  shippedCount: number;
  completedCount: number;
  totalCount: number;
  progress01: number | null;
  progressPct: number | null;
};

export type ContractExecutionProgressAggregate = ProgressAggregate & {
  engineAcceptedCount: number;
  enginePlannedCount: number;
  partCompletedCount: number;
  rawPartCompletedCount: number;
  partPlannedCount: number;
};

function normalizeQty(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n;
}

/**
 * Сумма договора по разделам: строки двигателей и деталей основного договора и всех ДС.
 * Живёт в домене, потому что считают её два экрана — список договоров (колонка «сумма»)
 * и список заказчиков (сводка «сумма по его договорам»); копия расчёта разъехалась бы.
 */
export function contractAmountFromSections(sections: ContractSections | null | undefined): number {
  if (!sections) return 0;
  const sumRows = (rows: Array<{ qty: number; unitPrice: number }>) => {
    let total = 0;
    for (const row of rows) total += normalizeQty(row?.qty) * (Number(row?.unitPrice) || 0);
    return total;
  };
  let total = sumRows(sections.primary.engineBrands);
  total += sumRows(sections.primary.parts);
  for (const addon of sections.addons) {
    total += sumRows(addon.engineBrands);
    total += sumRows(addon.parts);
  }
  return total;
}

export function contractPlannedItemsCount(sections: ContractSections | null | undefined): number {
  if (!sections) return 0;

  let total = 0;
  const addRows = (rows: Array<{ qty: number }>) => {
    for (const row of rows) total += normalizeQty(row?.qty);
  };

  addRows(sections.primary.engineBrands);
  addRows(sections.primary.parts);
  for (const addon of sections.addons) {
    addRows(addon.engineBrands);
    addRows(addon.parts);
  }

  return total;
}

export function contractPlannedEngineItemsCount(sections: ContractSections | null | undefined): number {
  if (!sections) return 0;

  let total = 0;
  const addRows = (rows: Array<{ qty: number }>) => {
    for (const row of rows) total += normalizeQty(row?.qty);
  };

  addRows(sections.primary.engineBrands);
  for (const addon of sections.addons) addRows(addon.engineBrands);

  return total;
}

export function contractPlannedLegacyPartItemsCount(sections: ContractSections | null | undefined): number {
  if (!sections) return 0;

  let total = 0;
  const addRows = (rows: Array<{ qty: number }>) => {
    for (const row of rows) total += normalizeQty(row?.qty);
  };

  addRows(sections.primary.parts);
  for (const addon of sections.addons) addRows(addon.parts);

  return total;
}

export function normalizeContractExecutionParts(rows: unknown): ContractExecutionPartRow[] {
  if (!Array.isArray(rows)) return [];

  const out: ContractExecutionPartRow[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const item = row as Record<string, unknown>;
    const partId = typeof item.partId === 'string' ? item.partId.trim() : '';
    if (!partId) continue;
    out.push({
      partId,
      plannedQty: normalizeQty(item.plannedQty),
      completedQty: normalizeQty(item.completedQty),
    });
  }
  return out;
}

export function parseContractExecutionParts(attrs: Record<string, unknown> | null | undefined): ContractExecutionPartRow[] {
  if (!attrs || typeof attrs !== 'object') return [];
  return normalizeContractExecutionParts(attrs[CONTRACT_EXECUTION_PARTS_ATTR_CODE]);
}

export function contractExecutionPartsPlannedCount(rows: ContractExecutionPartRow[] | null | undefined): number {
  if (!Array.isArray(rows) || rows.length === 0) return 0;
  let total = 0;
  for (const row of rows) total += normalizeQty(row?.plannedQty);
  return total;
}

export function contractExecutionPartsCompletedCount(
  rows: ContractExecutionPartRow[] | null | undefined,
  opts?: { capByPlan?: boolean },
): number {
  if (!Array.isArray(rows) || rows.length === 0) return 0;
  const capByPlan = opts?.capByPlan !== false;
  let total = 0;
  for (const row of rows) {
    const plannedQty = normalizeQty(row?.plannedQty);
    const completedQty = normalizeQty(row?.completedQty);
    total += capByPlan ? Math.min(plannedQty, completedQty) : completedQty;
  }
  return total;
}

export function aggregateProgressWithPlan(
  items: Array<Pick<ProgressLinkedItem, 'statusFlags' | 'lastStageCode' | 'lastStageAt'>>,
  plannedTotalCount?: number | null,
): ProgressAggregate {
  let shippedCount = 0;
  for (const item of items) {
    // Шаг 8 плана: «Принят заказчиком» ставит этап, а не флаг; замороженный флаг —
    // верная история старых двигателей. Отправлен-но-не-принят по-прежнему не в счёт.
    if (isAcceptedStage(item)) shippedCount += 1;
  }

  const hasPlannedTotal = Number.isFinite(plannedTotalCount) && Number(plannedTotalCount) > 0;
  const denominator = hasPlannedTotal ? Number(plannedTotalCount) : items.length;

  return {
    shippedCount,
    completedCount: shippedCount,
    totalCount: denominator,
    progress01: denominator > 0 ? Math.min(1, shippedCount / denominator) : null,
    progressPct: denominator > 0 ? Math.min(100, (shippedCount / denominator) * 100) : null,
  };
}

export function aggregateProgress(items: Array<Pick<ProgressLinkedItem, 'statusFlags' | 'lastStageCode' | 'lastStageAt'>>): ProgressAggregate {
  return aggregateProgressWithPlan(items, null);
}

export function aggregateProgressByContract(items: ProgressLinkedItem[]): Record<string, ProgressAggregate> {
  const grouped: Record<string, Array<Pick<ProgressLinkedItem, 'statusFlags' | 'lastStageCode' | 'lastStageAt'>>> = {};
  for (const item of items) {
    const contractId = item.contractId ? String(item.contractId) : '';
    if (!contractId) continue;
    if (!grouped[contractId]) grouped[contractId] = [];
    grouped[contractId].push({ statusFlags: item.statusFlags ?? null, lastStageCode: item.lastStageCode ?? null, lastStageAt: item.lastStageAt ?? null });
  }

  const out: Record<string, ProgressAggregate> = {};
  for (const [contractId, group] of Object.entries(grouped)) {
    out[contractId] = aggregateProgress(group);
  }
  return out;
}

export function aggregateContractExecutionProgress(args: {
  sections: ContractSections | null | undefined;
  engineItems: Array<Pick<ProgressLinkedItem, 'statusFlags' | 'lastStageCode' | 'lastStageAt'>>;
  executionParts: ContractExecutionPartRow[] | null | undefined;
}): ContractExecutionProgressAggregate {
  const engineAcceptedCount = aggregateProgress(args.engineItems).completedCount;
  const enginePlannedCount = contractPlannedEngineItemsCount(args.sections);
  const partPlannedCount = contractExecutionPartsPlannedCount(args.executionParts);
  const rawPartCompletedCount = contractExecutionPartsCompletedCount(args.executionParts, { capByPlan: false });
  const partCompletedCount = contractExecutionPartsCompletedCount(args.executionParts, { capByPlan: true });
  const plannedTotalCount = enginePlannedCount + partPlannedCount;

  if (plannedTotalCount > 0) {
    const completedCount = engineAcceptedCount + (partPlannedCount > 0 ? partCompletedCount : 0);
    return {
      shippedCount: completedCount,
      completedCount,
      totalCount: plannedTotalCount,
      progress01: Math.min(1, completedCount / plannedTotalCount),
      progressPct: Math.min(100, (completedCount / plannedTotalCount) * 100),
      engineAcceptedCount,
      enginePlannedCount,
      partCompletedCount,
      rawPartCompletedCount,
      partPlannedCount,
    };
  }

  const fallbackTotalCount = args.engineItems.length + rawPartCompletedCount;
  const completedCount = engineAcceptedCount + rawPartCompletedCount;
  return {
    shippedCount: completedCount,
    completedCount,
    totalCount: fallbackTotalCount,
    progress01: fallbackTotalCount > 0 ? Math.min(1, completedCount / fallbackTotalCount) : null,
    progressPct: fallbackTotalCount > 0 ? Math.min(100, (completedCount / fallbackTotalCount) * 100) : null,
    engineAcceptedCount,
    enginePlannedCount,
    partCompletedCount,
    rawPartCompletedCount,
    partPlannedCount,
  };
}

/**
 * Срок ремонта по умолчанию, дней, когда контракт его не оговаривает. Прежняя
 * зашитая в код константа: менять её здесь — менять умолчание для всего завода.
 */
export const DEFAULT_CONTRACT_REPAIR_DAYS = 90;

/** Срок из секции: целое от 1 до 3650. Мусор и ноль трактуем как «не оговорён». */
function parseRepairDays(raw: unknown): number | null {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return null;
  const days = Math.trunc(n);
  return days >= 1 && days <= 3650 ? days : null;
}

/**
 * Срок ремонта контракта в днях — столько даётся с даты поступления двигателя на завод.
 * Дополнения наследуют срок основной секции.
 */
export function effectiveRepairDays(sections: ContractSections | null | undefined): number {
  return parseRepairDays(sections?.primary?.repairDays) ?? DEFAULT_CONTRACT_REPAIR_DAYS;
}

/**
 * Ставка НДС раздела: целое от 1 до 100. Мусор и ноль трактуем как «не оговорён» —
 * пустая ставка значит «считать не от чего», а не «НДС нет».
 */
function parseVatPercent(raw: unknown): number | null {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return null;
  const percent = Math.trunc(n);
  return percent >= 1 && percent <= 100 ? percent : null;
}

/**
 * Ставка НДС раздела договора, % — для сводки по оплате. Дополнения наследуют ставку
 * основного договора: у владельца в ведомости ставка стоит у каждого соглашения, но
 * отдельная ставка на каждое ДС без нужды размножает реквизит.
 */
export function effectiveVatPercent(
  sections: ContractSections | null | undefined,
  sectionKey?: string,
): number | null {
  const primary = parseVatPercent(sections?.primary?.vatPercent);
  if (!sectionKey || sectionKey === PRIMARY_CONTRACT_SECTION_KEY) return primary;
  const addon = sections?.addons?.find((a) => contractSectionAddonToken(a.seq) === sectionKey);
  return parseVatPercent(addon?.vatPercent) ?? primary;
}

const defaultPrimary: ContractPrimarySection = {
  number: '',
  signedAt: null,
  dueAt: null,
  internalNumber: '',
  customerId: null,
  kind: DEFAULT_CONTRACT_KIND,
  engineBrands: [],
  parts: [],
};

export function parseContractSections(attrs: Record<string, unknown> | null | undefined): ContractSections {
  const safeAttrs = attrs && typeof attrs === 'object' ? attrs : {};
  const raw = safeAttrs.contract_sections;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    const primary = obj.primary as ContractPrimarySection | undefined;
    const addons = Array.isArray(obj.addons) ? obj.addons : [];
    return {
      primary: primary && typeof primary.number === 'string'
        ? {
            number: String(primary.number),
            signedAt: typeof primary.signedAt === 'number' ? primary.signedAt : null,
            dueAt: typeof primary.dueAt === 'number' ? primary.dueAt : null,
            internalNumber: String(primary.internalNumber ?? primary.number ?? ''),
            customerId: primary.customerId != null ? String(primary.customerId) : null,
            kind: parseContractKind(primary.kind) ?? DEFAULT_CONTRACT_KIND,
            ...(parseRepairDays(primary.repairDays) != null ? { repairDays: parseRepairDays(primary.repairDays)! } : {}),
            ...(parseVatPercent(primary.vatPercent) != null ? { vatPercent: parseVatPercent(primary.vatPercent)! } : {}),
            engineBrands: Array.isArray(primary.engineBrands) ? primary.engineBrands.filter((r) => r && typeof r.engineBrandId === 'string') : [],
            parts: Array.isArray(primary.parts) ? primary.parts.filter((p) => p && typeof p.partId === 'string') : [],
          }
        : { ...defaultPrimary },
      addons: addons.map((a: unknown, idx: number) => {
        const add = a && typeof a === 'object' ? (a as Record<string, unknown>) : {};
        return {
          number: String(add.number ?? ''),
          // Persisted seq wins; legacy addons fall back to positional (idx+1) so they
          // still display «ДС 1, ДС 2…» before the contract is re-saved (which freezes seq).
          seq: typeof add.seq === 'number' && Number.isFinite(add.seq) ? Number(add.seq) : idx + 1,
          signedAt: typeof add.signedAt === 'number' ? add.signedAt : null,
          dueAt: typeof add.dueAt === 'number' ? add.dueAt : null,
          createdAt: typeof add.createdAt === 'number' ? add.createdAt : null,
          note: typeof add.note === 'string' ? add.note : '',
          ...(parseVatPercent(add.vatPercent) != null ? { vatPercent: parseVatPercent(add.vatPercent)! } : {}),
          engineBrands: Array.isArray(add.engineBrands) ? (add.engineBrands as ContractEngineBrandRow[]).filter((r) => r && typeof r.engineBrandId === 'string') : [],
          parts: Array.isArray(add.parts) ? (add.parts as ContractPartRow[]).filter((p) => p && typeof p.partId === 'string') : [],
        };
      }),
    };
  }
  const primary: ContractPrimarySection = {
    ...defaultPrimary,
    number: String(safeAttrs.number ?? ''),
    signedAt: typeof safeAttrs.date === 'number' ? safeAttrs.date : null,
    dueAt: typeof safeAttrs.due_date === 'number' ? safeAttrs.due_date : null,
    internalNumber: String(safeAttrs.internal_number ?? ''),
    customerId: safeAttrs.customer_id != null ? String(safeAttrs.customer_id) : null,
  };
  return { primary, addons: [] };
}

/** Следующий стабильный seq для нового ДС (max существующих + 1, не переиспользует удалённые). */
export function nextAddonSeq(sections: ContractSections): number {
  let max = 0;
  for (const a of sections.addons) if (typeof a.seq === 'number' && a.seq > max) max = a.seq;
  return max + 1;
}

/** Токен привязки двигателя к ДС (хранится в engine.contract_section_number). */
export function contractSectionAddonToken(seq: number): string {
  return `ДС ${seq}`;
}

/**
 * Стабильный ключ основного договора. Раньше эту роль играл САМ номер договора —
 * редактируемое поле карточки, поэтому его правка молча отвязывала слоты с платежами
 * и привязки двигателей (ключ менялся, а сохранённые значения оставались прежними).
 * Номер остаётся реквизитом для показа; связь держит неизменяемый ключ.
 */
export const PRIMARY_CONTRACT_SECTION_KEY = 'primary';

/**
 * Приводит сохранённый ключ секции к каноническому виду.
 *
 * Видов секций ровно два — основной договор и ДС, — поэтому всё, что не «ДС {seq}»,
 * относится к основному договору. Это чинит и легаси-значения (там лежал номер
 * договора), и уже осиротевшие (номер, который с тех пор успели изменить): угадывать
 * исходную строку не нужно, достаточно знать, что другой секции у неё быть не могло.
 */
export function canonicalContractSectionKey(raw: string | null | undefined): string {
  const key = String(raw ?? '').trim();
  if (!key) return '';
  return isContractAddonToken(key) ? key : PRIMARY_CONTRACT_SECTION_KEY;
}

/** Канонический ключ секции: основной договор → `primary`, ДС → «ДС {seq}». */
export function contractSectionToken(section: ContractPrimarySection | ContractAddonSection): string {
  return 'seq' in section ? contractSectionAddonToken(section.seq) : PRIMARY_CONTRACT_SECTION_KEY;
}

/** Является ли значение `contract_section_number` токеном ДС («ДС {seq}»), а не номером основного договора. */
export function isContractAddonToken(sectionNumber: string | null | undefined): boolean {
  return /^ДС\s/.test(String(sectionNumber ?? '').trim());
}

/**
 * Вид значения `contract_section_number` — раздела договора, к которому привязан двигатель.
 *
 * - `empty` — раздела нет;
 * - `addon` — канон ДС («ДС {seq}»);
 * - `primary` — канон основного договора (`primary`);
 * - `bare-number` — легаси старого импорта: номер ДС без слова «ДС» («3»);
 * - `foreign` — мусор импорта: в поле раздела лежит номер договора.
 */
export type ContractSectionTokenKind = 'empty' | 'addon' | 'primary' | 'bare-number' | 'foreign';

export type ContractSectionTokenPlan = {
  kind: ContractSectionTokenKind;
  /** Текущее значение без краёв. */
  current: string;
  /** Каноническое значение; `null` — править нечего. */
  next: string | null;
};

/**
 * План приведения `contract_section_number` к канону — ПРАВИЛО ОДНО.
 *
 * Хранится значение явно, а не выводится: «ДС {seq}» — токен ДС, `primary` — основной
 * договор. Всё, что в поле раздела не ДС-токен, домен уже читает как основной договор
 * (`canonicalContractSectionKey`), поэтому починка — это запись того, что клиент и так
 * считает, а не изменение смысла.
 *
 * Два легаси-вида разбираются по-разному:
 *
 * - **Голое число** («3») — номер ДС без слова «ДС»: это ДС, приводим к «ДС 3»
 *   (решение владельца 13.11.2026). Считать его основным договором нельзя: сдвинуло бы
 *   двигатель с его ДС на основной договор.
 * - **Всё прочее** (номер договора в поле раздела) — другой секции у него быть не могло,
 *   секций ровно две, значит это основной договор: `primary` (решение владельца 13.11.2026).
 *
 * Пустое значение — это «раздела нет», его не заполняем: раздел заводят руками.
 */
export function planContractSectionToken(raw: string | null | undefined): ContractSectionTokenPlan {
  const current = String(raw ?? '').trim();
  if (!current) return { kind: 'empty', current, next: null };

  // Канон ДС: «ДС {seq}». Регистр и лишние пробелы — тот же раздел, приводим к виду.
  const addon = /^дс\s*(\d+)$/iu.exec(current);
  if (addon) {
    const token = contractSectionAddonToken(Number(addon[1]));
    return { kind: 'addon', current, next: token === current ? null : token };
  }

  if (current.toLowerCase() === PRIMARY_CONTRACT_SECTION_KEY) {
    return {
      kind: 'primary',
      current,
      next: current === PRIMARY_CONTRACT_SECTION_KEY ? null : PRIMARY_CONTRACT_SECTION_KEY,
    };
  }

  // Легаси старого импорта: номер ДС без слова «ДС» («3» → «ДС 3»).
  if (/^\d+$/.test(current)) {
    return { kind: 'bare-number', current, next: `ДС ${current}` };
  }

  // Мусор импорта: в поле раздела лежит номер договора — это основной договор.
  return { kind: 'foreign', current, next: PRIMARY_CONTRACT_SECTION_KEY };
}

/**
 * Статус привязки двигателя к контракту для списка двигателей:
 * - `contract` — привязан к основному договору (есть contractId, секция не ДС);
 * - `addon` — привязан к ДС (есть contractId, секция = «ДС {seq}»);
 * - `none` — не привязан (нет contractId).
 */
export type EngineContractBinding = 'contract' | 'addon' | 'none';

export function classifyEngineContractBinding(args: {
  contractId?: string | null;
  contractSectionNumber?: string | null;
}): EngineContractBinding {
  if (!String(args.contractId ?? '').trim()) return 'none';
  return isContractAddonToken(args.contractSectionNumber) ? 'addon' : 'contract';
}

/**
 * Короткий номер договора для печатных форм: «*» + последние три цифры части номера
 * ДО первого «/». Напр. «2325187913551442245231239/27/ГОЗ-24» → «*239».
 *
 * Именно первый сегмент — рабочий номер, по которому договор узнают в цеху; хвосты
 * («/27/ГОЗ-24») у договоров одного года общие. Пустая строка, если цифр в нём нет.
 *
 * Без «/» короткого номера НЕ делаем (владелец 22.09.2026). У части договоров номер
 * другого склада — «Письмо № 15 от 03.09.2026»: слэша нет, «часть до слэша» = вся
 * строка, и правило выдавало «*026» — три цифры года, которые договор не называют.
 * Такой короткий номер хуже отсутствия: он выглядит рабочим и вводит цех в заблуждение.
 * Пустая строка здесь читается как «показывай номер как есть» — так и делает
 * `shortContractSuffixLabel` ниже.
 */
export function shortContractSuffix(contractNumber: string | null | undefined): string {
  const raw = String(contractNumber ?? '');
  if (!raw.includes('/')) return '';
  const beforeSlash = raw.split('/')[0] ?? '';
  const digits = beforeSlash.replace(/\D/g, '');
  const last3 = digits.slice(-3);
  return last3 ? `*${last3}` : '';
}

/**
 * Разбор номера договора на «до», «выделяемое» и «после» (владелец 08.09.2026): те же три
 * цифры, что дают короткий номер `*239`, надо показывать жирным ВНУТРИ полного номера —
 * иначе глаз не находит рабочий номер в двадцати пяти цифрах.
 *
 * Считаем ровно тем же правилом, что и `shortContractSuffix`, чтобы список, карточка и
 * печать называли договор одинаково: последние три цифры части ДО первого «/». Если цифр
 * меньше трёх или «/» вовсе нет — выделять нечего, и весь номер возвращается как «до».
 */
export function splitContractNumberAccent(contractNumber: string | null | undefined): {
  before: string;
  accent: string;
  after: string;
} {
  const raw = String(contractNumber ?? '');
  const slash = raw.indexOf('/');
  // Без «/» рабочего номера в строке нет — выделять жирным нечего (см. shortContractSuffix).
  if (slash < 0) return { before: raw, accent: '', after: '' };
  const head = raw.slice(0, slash);
  const tail = raw.slice(slash);
  const digitPositions: number[] = [];
  for (let i = 0; i < head.length; i += 1) {
    const ch = head[i] ?? '';
    if (ch >= '0' && ch <= '9') digitPositions.push(i);
  }
  if (digitPositions.length < 3) return { before: raw, accent: '', after: '' };
  const start = digitPositions[digitPositions.length - 3] as number;
  return { before: head.slice(0, start), accent: head.slice(start), after: tail };
}

/**
 * Короткая метка договора для печатных таблиц: `*239` либо `*239 / ДС 2`.
 * Полный номер в бумаге печатается рядом мелким шрифтом, поэтому совпадение
 * коротких меток у двух договоров читателя не путает.
 */
export function shortContractSuffixLabel(
  contractNumber: string | null | undefined,
  sectionNumber?: string | null,
): string {
  const raw = String(contractNumber ?? '').trim();
  const head = shortContractSuffix(raw) || raw || '(без номера)';
  return isContractAddonToken(sectionNumber) ? `${head} / ${String(sectionNumber).trim()}` : head;
}

/**
 * Короткий номер договора для отдельной колонки списка (владелец 09.12.2026):
 * «в номерах контрактов нужно сокращать до трёх цифр… показывать в колонке именно эти
 * три цифры, а при наведении мышки на него показывать целиком весь номер контракта».
 *
 * Три цифры — те же, что у `shortContractSuffix` и `splitContractNumberAccent`: последние
 * три цифры части номера ДО первого «/». Своего разбора номера здесь нет: правило одно
 * на программу, иначе список, карточка и печать назовут договор по-разному.
 *
 * Номер без «/» сократить нельзя (владелец 22.09.2026): «*026» — это три цифры года,
 * и договор они не называют. Такой номер показывается целиком, сокращённого нет.
 */
export function shortContractDigits(contractNumber: string | null | undefined): string {
  return shortContractSuffix(contractNumber).replace(/^\*/, '');
}

/**
 * Подпись привязки двигателя для списка (владелец 12.11.2026, промт КАРМАНА #8).
 *
 * В колонке «Привязка» вместо слова «договор» — рабочий номер: последние три цифры
 * части номера ДО первого «/». Для привязки к ДС — ещё и «/N» (номер ДС, без слова «ДС»).
 *
 * - привязки нет → пустая строка: в ячейке остаётся только красный кружок, без слов;
 * - номер выделить нельзя (номер другого вида или его нет) → «Договор»;
 * - ДС без договора → пусто: привязки к договору нет, значит и «/2» показывать не к чему.
 *
 * Цифры берутся из `shortContractSuffix` — то же правило, что у печатной метки
 * `shortContractSuffixLabel`, поэтому список, карточка и печать называют договор
 * одинаково. Свой разбор номера здесь был бы вторым правилом в проекте.
 */
export function engineBindingLabel(args: {
  contractId?: string | null | undefined;
  contractNumber?: string | null | undefined;
  contractSectionNumber?: string | null | undefined;
}): string {
  if (!String(args.contractId ?? '').trim()) return '';
  const digits = shortContractSuffix(args.contractNumber).replace(/^\*/, '');
  if (!digits) return 'Договор';
  if (!isContractAddonToken(args.contractSectionNumber)) return digits;
  // Номер ДС — из того же токена «ДС N», каким его признаёт `isContractAddonToken`.
  const seq = String(args.contractSectionNumber ?? '').replace(/^ДС\s*/, '').trim();
  return seq ? `${digits}/${seq}` : digits;
}

/** Дата в формате ДД.ММ.ГГГГ для человекочитаемых лейблов секций контракта. */
export function formatContractDate(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${dd}.${mm}.${d.getFullYear()}`;
}

export type ContractSectionOption = { id: string; label: string; isPrimary: boolean };

/**
 * Опции выбора секции контракта (основной договор + каждое ДС) для дропдауна привязки
 * в карточке двигателя. Лейбл ДС — «ДС {N} — от ДД.ММ.ГГГГ»; id — стабильный токен
 * привязки. Раньше дропдаун показывал просто номер контракта у всех ДС → оператор
 * не различал, какое ДС выбрать.
 */
export function buildContractSectionOptions(sections: ContractSections): ContractSectionOption[] {
  const out: ContractSectionOption[] = [];
  const primaryNumber = String(sections.primary.number ?? '').trim();
  // id — стабильный ключ, а не номер: номер правится и раньше уносил с собой привязки.
  // Опция основного договора есть всегда: пока номер не заполнен, двигатель тоже надо
  // куда-то привязывать (раньше секция просто пропадала из выбора).
  out.push({
    id: PRIMARY_CONTRACT_SECTION_KEY,
    label: primaryNumber ? `Договор ${primaryNumber}` : 'Основной договор',
    isPrimary: true,
  });
  for (const addon of sections.addons) {
    const date = formatContractDate(addon.signedAt);
    out.push({
      id: contractSectionAddonToken(addon.seq),
      label: date ? `ДС ${addon.seq} — от ${date}` : `ДС ${addon.seq} — без даты`,
      isPrimary: false,
    });
  }
  return out;
}

/** Окно «новизны» контракта/ДС для напоминания — 3 дня. */
export const CONTRACT_ACTIVITY_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

export type ContractActivityAlert = {
  kind: 'contract' | 'addon';
  contractId: string;
  contractNumber: string;
  /** Номер ДС (только для kind='addon'). */
  seq?: number;
  createdAt: number;
};

/**
 * Собирает напоминания «заведён новый контракт/ДС» по одному контракту: контракт
 * считается новым, если его createdAt в окне; ДС — если его createdAt в окне.
 * Чисто по данным (createdAt), поэтому гаснет автоматически через окно — без отдельного
 * состояния «прочитано». Легаси-ДС без createdAt не алармят.
 */
export function collectContractActivityAlerts(args: {
  contractId: string;
  contractNumber: string;
  contractCreatedAt: number | null;
  sections: ContractSections;
  now: number;
  windowMs?: number;
}): ContractActivityAlert[] {
  const { contractId, contractNumber, contractCreatedAt, sections, now } = args;
  const windowMs = args.windowMs ?? CONTRACT_ACTIVITY_WINDOW_MS;
  const inWindow = (ts: number | null | undefined): ts is number =>
    ts != null && Number.isFinite(ts) && now - ts >= 0 && now - ts <= windowMs;
  const out: ContractActivityAlert[] = [];
  if (inWindow(contractCreatedAt)) {
    out.push({ kind: 'contract', contractId, contractNumber, createdAt: contractCreatedAt });
  }
  for (const addon of sections.addons) {
    if (inWindow(addon.createdAt)) {
      out.push({ kind: 'addon', contractId, contractNumber, seq: addon.seq, createdAt: addon.createdAt });
    }
  }
  return out;
}

export function effectiveContractDueAt(sections: ContractSections): number | null {
  let dueAt: number | null = sections.primary.dueAt ?? null;
  for (const addon of sections.addons) {
    if (addon.dueAt != null) dueAt = addon.dueAt;
  }
  return dueAt;
}

export function contractSectionsToLegacy(
  sections: ContractSections,
): { number: string; internal_number: string; date: number | null; due_date: number | null } {
  const p = sections.primary;
  return {
    number: p.number,
    internal_number: p.internalNumber,
    date: p.signedAt,
    due_date: effectiveContractDueAt(sections),
  };
}

/** Марки двигателей из всех секций контракта (основная + допсоглашения), порядок — как в данных. */
export function collectEngineBrandIdsFromContractSections(sections: ContractSections | null | undefined): string[] {
  if (!sections) return [];
  const out: string[] = [];
  const add = (rows: ContractEngineBrandRow[]) => {
    for (const r of rows) {
      const id = String(r.engineBrandId ?? '').trim();
      if (id) out.push(id);
    }
  };
  add(sections.primary.engineBrands);
  for (const addon of sections.addons) add(addon.engineBrands);
  return out;
}

/** Сумма количеств по каждой марке (первичный договор и все ДС). */
export function sumEngineBrandQtyByBrandFromContractSections(sections: ContractSections | null | undefined): Map<string, number> {
  const m = new Map<string, number>();
  if (!sections) return m;
  const add = (rows: ContractEngineBrandRow[]) => {
    for (const r of rows) {
      const id = String(r.engineBrandId ?? '').trim();
      if (!id) continue;
      const q = normalizeQty(r.qty);
      if (q <= 0) continue;
      m.set(id, (m.get(id) ?? 0) + q);
    }
  };
  add(sections.primary.engineBrands);
  for (const addon of sections.addons) add(addon.engineBrands);
  return m;
}

/**
 * Ожидаемый % исполнения по линейному графику от даты подписания до срока.
 * Возвращает null, если нет осмысленного интервала дат.
 */
export function linearScheduleExpectedProgressPct(args: { signedAt: number | null; dueAt: number | null; now: number }): number | null {
  const { signedAt, dueAt, now } = args;
  if (signedAt == null || dueAt == null) return null;
  const total = dueAt - signedAt;
  if (total <= 0) return null;
  const elapsed = now - signedAt;
  const p = (elapsed / total) * 100;
  return Math.max(0, Math.min(100, p));
}

export type ContractScheduleLagInput = {
  actualProgressPct: number;
  signedAt: number | null;
  dueAt: number | null;
  now: number;
  /** Минимальный разрыв «ожидаемое − факт», % (по графику подписание→срок). */
  minGapPct?: number;
};

/**
 * Контракт «отстаёт от графика»: просрочен при неполном исполнении или факт существенно ниже линейного ожидания.
 */
export function isContractLaggingVsSchedule(input: ContractScheduleLagInput): boolean {
  const { actualProgressPct, signedAt, dueAt, now, minGapPct = 10 } = input;
  if (actualProgressPct >= 99.5) return false;
  if (dueAt != null && now > dueAt) return true;
  const expected = linearScheduleExpectedProgressPct({ signedAt, dueAt, now });
  if (expected == null) return false;
  return expected - actualProgressPct >= minGapPct;
}
