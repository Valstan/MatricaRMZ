import React, { useCallback, useEffect, useState, useMemo, useRef } from 'react';

import { Button } from '../components/Button.js';
// Кнопка «ИИваныч» в разделе — одна на всю программу (промт КАРМАНА #176, разрез 4).
import { AiSectionButton } from '../ai/AiSectionButton.js';
import { ContractNumberText } from '../components/ContractNumberText.js';
import { EntityReferenceField } from '../components/EntityReferenceField.js';
import { useConfirm } from '../components/ConfirmContext.js';
import { CardActionBar } from '../components/CardActionBar.js';
import { buildCardActions } from '../utils/objectActions.js';
import { CardTabs, type CardTab } from '../components/CardTabs.js';
import type { CardCloseActions } from '../cardCloseTypes.js';
import { Input } from '../components/Input.js';
import { FormGrid } from '../components/FormGrid.js';
import { FormField } from '../components/FormField.js';
import { NumericField } from '../components/NumericField.js';
import { EntityCardShell } from '../components/EntityCardShell.js';
import { RowActions } from '../components/RowActions.js';
import { SectionCard } from '../components/SectionCard.js';

type ContractCardTab = 'contract' | 'engines' | 'finance' | 'parts' | 'accounting' | 'files';
const CONTRACT_CARD_TABS: CardTab<ContractCardTab>[] = [
  { key: 'contract', label: 'Контракт и ДС' },
  { key: 'engines', label: 'Двигатели' },
  { key: 'finance', label: 'Авансы и расчёт' },
  { key: 'parts', label: 'Детали' },
  { key: 'accounting', label: 'Бухгалтерия' },
  { key: 'files', label: 'Фото и документы' },
];

/**
 * Вид позиции в единой кнопке «Добавить позицию» (промт КАРМАНА #877, п.1).
 *
 * Двигатель добавляется как раньше — привязкой к договору, секции и слоту марки.
 * Деталь и изделие — приходом на склад по этому же контракту.
 */
type ContractPositionKind = 'engine' | 'part' | 'assembly';

const CONTRACT_POSITION_KIND_LABELS: Record<ContractPositionKind, string> = {
  engine: 'Двигатель',
  part: 'Деталь',
  assembly: 'Изделие',
};

/** Складские документы, которые уменьшают остаток по контракту (списания). */
const CONTRACT_WRITEOFF_DOC_TYPES = new Set(['stock_writeoff', 'assembly_consumption']);
import { CardTable } from '../components/CardTable.js';
import { AttachmentsPanel } from '../components/AttachmentsPanel.js';
import { DocumentHistoryPanel } from '../components/DocumentHistoryPanel.js';
import { ListReorderHandle } from '../components/ListReorderHandle.js';
import { useListReorder } from '../hooks/useListReorder.js';
import { ListCount } from '../components/ListCount.js';
import { DistributeToSelectedForm } from '../components/DistributeToSelectedForm.js';
import { ContractEngineFinance } from '../components/ContractEngineFinance.js';
import { RowNumberCell, RowNumberHeaderCell } from '../components/RowNumberCell.js';
import {
  parseContractSections,
  parseContractExecutionParts,
  normalizeContractExecutionParts,
  contractSectionsToLegacy,
  effectiveContractDueAt,
  effectiveRepairDays,
  DEFAULT_CONTRACT_REPAIR_DAYS,
  nextAddonSeq,
  contractSectionAddonToken,
  canonicalContractSectionKey,
  buildContractSectionOptions,
  PRIMARY_CONTRACT_SECTION_KEY,
  aggregateContractExecutionProgress,
  CONTRACT_EXECUTION_PARTS_ATTR_CODE,
  CONTRACT_PAYMENTS_ATTR_CODE,
  PAYMENT_KIND_LABELS,
  attachEngineToSlot,
  detachEngineFromSlot,
  applyBulkEnginePlacement,
  countdownStatus,
  distributeAmountToSlots,
  distributePercentToSlots,
  emptyContractPayments,
  effectiveVatPercent,
  findSlotForEngine,
  formatKopMoney,
  isEngineDoneForCountdown,
  planBulkEnginePlacement,
  planSlotForEngine,
  removePayment,
  slotTotals,
  syncSlotsWithPlan,
  engineStateLabel,
  type AttachedEngineRef,
  type BulkEngineInput,
  type BulkPlacementPlan,
  type ContractPayments,
  type PaymentKind,
  type PaymentSlot,
  type PlannedSectionBrand,
  type ContractExecutionProgressAggregate,
  type ContractSections,
  CONTRACT_KIND_LABELS,
  type ContractKind,
  counterpartyKindFilterNote,
  type ContractPrimarySection,
  type ContractAddonSection,
  type ContractEngineBrandRow,
  type ContractPartRow,
  type ContractExecutionPartRow,
  type EngineListItem,
  type QuickCreateRequest,
  type QuickCreateResult,
  type ContractStrictRow,
  type WarehouseContractDocumentRow,
} from '@matricarmz/shared';
import {
  CONTRACT_POSITION_RECEIPT_STATE_LABELS,
  WAREHOUSE_INCOMING_SOURCE_LABELS,
  contractPositionReceiptState,
} from '@matricarmz/shared';
import { escapeHtml, fileListHtml, keyValueTable, openPrintPreview } from '../utils/printPreview.js';
import { formatMoscowDateTime, formatRuMoney, formatRuNumber, fromInputDateValue } from '../utils/dateUtils.js';
import { quickCreateEntity } from '../utils/quickCreateEntity.js';
import { ensureAttributeDefs, type AttributeDefRow } from '../utils/fieldOrder.js';
import { useLiveDataRefresh } from '../hooks/useLiveDataRefresh.js';
import { invalidateListAllPartSpecsCache, listAllPartSpecs } from '../utils/partsPagination.js';
import { getContractProgressVisual } from '../utils/contractProgressVisual.js';
import { emojiAttrs } from '../utils/labelEmoji.js';
import { mutateContractPayments, readContractPayments } from '../utils/contractPaymentsStore.js';
import { paymentCountdownVisual } from '../utils/paymentCountdownVisual.js';
import { buildServiceMemoSections } from '../utils/serviceMemo.js';
import { buildAdvanceMemoSections } from '../utils/advanceMemo.js';
import { CollapsibleSection } from '../components/CollapsibleSection.js';
import { SearchSelect, type SearchSelectOption } from '../components/SearchSelect.js';
import { mapEntityRowsToSearchOptions, mapPartRowsToSearchOptions } from '../utils/selectOptions.js';
import {
  filterCounterpartyOptionsByContractKind,
  loadCounterpartySearchOptions,
  type CounterpartySearchOption,
} from '../utils/counterpartyOptions.js';
import { compareEngineOptions, engineOptionLabel } from '../utils/engineOptionLabel.js';
import { warehouseDocTypeLabel, warehouseDocumentStatusLabel } from '../utils/warehouseUi.js';
import { useDraftWriteGuard } from '../hooks/useDraftWriteGuard.js';
import { BRAND_LABEL_TEXTS, lookupLabel } from '../utils/lookupLabel.js';

type AttributeDef = {
  id: string;
  code: string;
  name: string;
  dataType: string;
  isRequired: boolean;
  sortOrder: number;
  metaJson?: unknown;
};

type ContractEntity = {
  id: string;
  typeId: string;
  createdAt: number;
  updatedAt: number;
  attributes: Record<string, unknown>;
};

type LinkOpt = SearchSelectOption;

type ContractAccountingForm = {
  gozName: string;
  igk: string;
  hasFiles: boolean;
  separateAccountRaw: string;
  separateAccountNumber: string;
  separateAccountBank: string;
  comment: string;
};

const EMPTY_ACCOUNTING_FORM: ContractAccountingForm = {
  gozName: '',
  igk: '',
  hasFiles: false,
  separateAccountRaw: '',
  separateAccountNumber: '',
  separateAccountBank: '',
  comment: '',
};

const CONTRACT_ACCOUNTING_FIELDS: Array<{ code: string; name: string; dataType: string; sortOrder: number; metaJson?: string | null }> = [
  { code: 'contract_sections', name: 'Секции контракта', dataType: 'json', sortOrder: 5 },
  { code: CONTRACT_EXECUTION_PARTS_ATTR_CODE, name: 'Детали исполнения контракта', dataType: 'json', sortOrder: 6 },
  { code: CONTRACT_PAYMENTS_ATTR_CODE, name: 'Платежи по двигателям', dataType: 'json', sortOrder: 7 },
  { code: 'goz_name', name: 'Наименование (ГОЗ)', dataType: 'text', sortOrder: 10 },
  { code: 'number', name: 'Номер контракта', dataType: 'text', sortOrder: 20 },
  { code: 'goz_igk', name: 'ИГК', dataType: 'text', sortOrder: 30 },
  { code: 'has_files', name: 'Есть файлы', dataType: 'boolean', sortOrder: 40 },
  { code: 'date', name: 'Дата заключения контракта', dataType: 'date', sortOrder: 50 },
  { code: 'due_date', name: 'Плановая дата исполнения контракта', dataType: 'date', sortOrder: 60 },
  { code: 'goz_separate_account_number', name: 'Отдельный счет (номер)', dataType: 'text', sortOrder: 70 },
  { code: 'goz_separate_account_bank', name: 'Отдельный счет (банк)', dataType: 'text', sortOrder: 80 },
  { code: 'goz_separate_account', name: 'Отдельный счет (реквизиты)', dataType: 'text', sortOrder: 90 },
  { code: 'internal_number', name: 'Внутренний номер', dataType: 'text', sortOrder: 100 },
  { code: 'customer_id', name: 'Контрагент', dataType: 'link', sortOrder: 110, metaJson: JSON.stringify({ linkTargetTypeCode: 'customer' }) },
  { code: 'comment', name: 'Комментарий', dataType: 'text', sortOrder: 120 },
];

// Дата подписания/сдачи контракта показывается «как есть»: метка 0 — это 1970-01-01,
// и пустое поле здесь хуже даты. Поэтому этот вариант формата живёт локально, а общий
// `toInputDateValue` (пустое значение вместо нулевой метки) используют остальные экраны.
function toInputDate(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function parseMetaJson(meta: unknown): Record<string, unknown> | null {
  if (!meta) return null;
  if (typeof meta === 'object') return meta as Record<string, unknown>;
  if (typeof meta === 'string') {
    try {
      const parsed = JSON.parse(meta);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

function toTextValue(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  return String(value);
}

function toBoolValue(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value > 0;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    return v === '1' || v === 'true' || v === 'да' || v === 'yes' || v === '+';
  }
  return false;
}

function parseSeparateAccount(rawValue: string): { number: string; bank: string } {
  const raw = toTextValue(rawValue).trim();
  if (!raw) return { number: '', bank: '' };
  const parts = raw.split(',');
  const first = parts[0]?.trim() ?? '';
  const tail = parts.slice(1).join(',').trim();
  const numberMatch = first.match(/\d{10,32}/) ?? raw.match(/\d{10,32}/);
  const number = numberMatch?.[0] ? numberMatch[0] : '';
  const bank = tail || (number ? raw.replace(number, '').replace(/^,\s*/, '').trim() : '');
  return { number, bank };
}

function buildAccountingForm(attrs: Record<string, unknown>): ContractAccountingForm {
  const separateAccountRaw = toTextValue(attrs.goz_separate_account);
  const parsed = parseSeparateAccount(separateAccountRaw);
  return {
    gozName: toTextValue(attrs.goz_name),
    igk: toTextValue(attrs.goz_igk),
    hasFiles: toBoolValue(attrs.has_files),
    separateAccountRaw,
    separateAccountNumber: toTextValue(attrs.goz_separate_account_number) || parsed.number,
    separateAccountBank: toTextValue(attrs.goz_separate_account_bank) || parsed.bank,
    comment: toTextValue(attrs.comment),
  };
}

function rowSum(qty: number, unitPrice: number): number {
  return (qty || 0) * (unitPrice || 0);
}

function computeSectionTotals(sections: ContractSections): { totalQty: number; totalSum: number; dueAt: number | null } {
  let totalQty = 0;
  let totalSum = 0;

  const addRows = (eb: ContractEngineBrandRow[], parts: ContractPartRow[]) => {
    for (const r of eb) {
      totalQty += r.qty || 0;
      totalSum += rowSum(r.qty || 0, r.unitPrice || 0);
    }
    for (const p of parts) {
      totalQty += p.qty || 0;
      totalSum += rowSum(p.qty || 0, p.unitPrice || 0);
    }
  };

  addRows(sections.primary.engineBrands, sections.primary.parts);
  for (const addon of sections.addons) {
    addRows(addon.engineBrands, addon.parts);
  }
  return { totalQty, totalSum, dueAt: effectiveContractDueAt(sections) };
}

type ContractExecutionState = 'не исполнен' | 'исполнен частично' | 'исполнен полностью';

function getExecutionState(progressPct: number | null): { state: ContractExecutionState; color: string; background: string } {
  if (progressPct == null || progressPct <= 0) {
    return { state: 'не исполнен', color: '#6b7280', background: '#f3f4f6' };
  }
  if (progressPct < 100) {
    return { state: 'исполнен частично', color: '#b45309', background: '#fffbeb' };
  }
  return { state: 'исполнен полностью', color: '#15803d', background: '#ecfdf5' };
}

function normalizeContractNumber(value: unknown): string {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function collectProgressContractNumbers(sections: ContractSections | null): Set<string> {
  const out = new Set<string>();
  if (!sections) return out;
  const primary = normalizeContractNumber(sections.primary.number);
  if (primary) out.add(primary);
  for (const addon of sections.addons) {
    const addonNumber = normalizeContractNumber(addon.number);
    if (addonNumber) out.add(addonNumber);
  }
  return out;
}

function toggleExpanded(prev: Record<string, boolean>, key: string): Record<string, boolean> {
  return { ...prev, [key]: prev[key] === false };
}

/**
 * План договора по секциям и маркам. Берётся из КОММИТНЫХ секций, а не из редактируемого
 * стейта — иначе несохранённые правки qty плодили бы места. Одно место и для сверки слотов,
 * и для предпросмотра раскладки пачки — иначе предпросмотр считал бы по одному плану,
 * а запись — по другому.
 */
function plannedSectionsOf(sections: ContractSections): PlannedSectionBrand[] {
  const planned: PlannedSectionBrand[] = [];
  const push = (token: string, rows: ContractEngineBrandRow[]) => {
    if (!token) return;
    for (const row of rows) {
      if (!row.engineBrandId || !(row.qty > 0)) continue;
      planned.push({ sectionKey: token, engineBrandId: row.engineBrandId, qty: row.qty, unitPrice: row.unitPrice });
    }
  };
  push(PRIMARY_CONTRACT_SECTION_KEY, sections.primary.engineBrands);
  for (const addon of sections.addons) push(contractSectionAddonToken(addon.seq), addon.engineBrands);
  return planned;
}

/**
 * Статус двигателя в договоре — по истории ремонта (промты КАРМАНА #133/#135).
 *
 * Раньше подпись считалась по замороженным флагам карточки: их никто не пишет с 01.08
 * (шаг 8 плана unified-stages), и подпись отставала от факта. Теперь это доменное правило
 * `engineStateLabel` — ровно то, что показывает отчёт «Сейчас на заводе» (решение
 * владельца 25.11.2026: один словарь на оба экрана). Тонкая обёртка над общим правилом,
 * а не своя копия статуса: по реестру глобальных модулей такая копия запрещена.
 *
 * Источник тот же, что у прогресса исполнения договора (`aggregateProgress` →
 * `lastStageCode`/`lastStageAt`), поэтому статус и прогресс не расходятся.
 */
function currentEngineStatusLabel(engine: EngineListItem): string {
  return engineStateLabel(engine);
}

function renderCompactTableHtml(headers: string[], rows: string[][]) {
  if (rows.length === 0) return '<div class="muted">Нет данных</div>';
  const head = headers.map((header) => `<th>${escapeHtml(header)}</th>`).join('');
  const body = rows
    .map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell || '—')}</td>`).join('')}</tr>`)
    .join('');
  return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

function isoDateRu(iso?: string): string {
  if (!iso) return '—';
  const [y, m, d] = iso.split('-');
  return y && m && d ? `${d}.${m}.${y}` : iso;
}

const TD_HEAD = { textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid var(--border)' } as const;
const TD_CELL = { padding: '6px 8px', borderBottom: '1px solid var(--border)' } as const;

function todayIsoDate(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Строка списка секции: слот и занявший его двигатель (если приехал). */
type SectionSlotRow = { slot: PaymentSlot; engine?: EngineListItem };




function SectionBlock(props: {
  title: string;
  section: ContractPrimarySection | ContractAddonSection;
  isPrimary: boolean;
  engineBrandOptions: LinkOpt[];
  partOptions: LinkOpt[];
  /** Подсказки поля «Контрагент» — с видом заказчика (префиксом) для отбора по виду договора. */
  customerOptions?: CounterpartySearchOption[];
  onChange: (section: ContractPrimarySection | ContractAddonSection) => void;
  onRemove?: () => void;
  canEdit: boolean;
  canEditMasterData: boolean;
  createMasterDataItem: (typeCode: string, label: string) => Promise<string | null>;
  quickCreateMasterDataItem: (request: QuickCreateRequest) => Promise<QuickCreateResult | null>;
  onOpenCounterparty?: (counterpartyId: string) => void;
  onOpenPart?: (partId: string) => void;
  onOpenEngineBrand?: (engineBrandId: string) => void;
  // C-#6: двигатели, привязанные к этой ДС, + привязка существующего двигателя.
  relatedEngines?: EngineListItem[];
  engineOptions?: LinkOpt[];
  onOpenEngine?: (engineId: string) => void | Promise<void>;
  onAttachEngineToSection?: (engineId: string, sectionToken: string) => void | Promise<void>;
  /**
   * Снять привязку двигателя к договору (промт КАРМАНА #1062). Место освобождается,
   * деньги на нём остаются — «деньги без двигателя».
   */
  onDetachEngine?: (engineId: string) => void | Promise<void>;
  // Перенос двигателя в другую секцию прямо из строки (двунаправленно с карточкой двигателя).
  onMoveEngineToSection?: (engineId: string, sectionToken: string) => void | Promise<void>;
  /** Опции секций для переноса — по КОММИТНЫМ секциям (id = стабильный токен привязки). */
  sectionMoveOptions?: SearchSelectOption[];
  /**
   * Срок ремонта по контракту, дней — им считается отсчёт в строках слотов. У ДС он тот же,
   * что у основного договора (срок живёт в основной секции), поэтому приходит извне готовым.
   */
  repairDays: number;
  /** Для гарда резервирования: чужой advisory-резерв блокирует перенос. */
  currentUserId?: string;
  // Платежи (план engine-payments-2026-07, этап 2): слоты секции + распределение аванса.
  contractPayments?: ContractPayments | undefined;
  canEditPayments?: boolean;
  /**
   * Отбор СЛОТОВ (а не двигателей) — один набор галочек на два действия: разнести аванс
   * и собрать служебную записку. Ключ слота, а не двигателя, потому что отмечать нужно и
   * пустые слоты: деньги часто приходят раньше двигателей.
   */
  slotSelection?: ReadonlySet<string>;
  /**
   * Выбранные слоты ПО ВСЕМ секциям (страница считает по общему slotSelection).
   * «Разнести аванс» работает по этому списку: галочки в соседней секции/ДС раньше
   * молча выпадали из разнесения — секция-скоуп был иллюзией одного набора галочек.
   */
  globalSelectedSlotIds?: readonly string[];
  onToggleSlots?: (slotIds: readonly string[], checked: boolean) => void;
  onDistributeToSlots?: (slotIds: readonly string[], amountKop: number, kind: PaymentKind, date: string, note: string) => void | Promise<void>;
  /** Аванс по проценту от стоимости двигателя (владелец 13.11.2026). */
  onDistributePercentToSlots?: (slotIds: readonly string[], percent: number, kind: PaymentKind, date: string, note: string) => void | Promise<void>;
  onRemoveSlotPayment?: (slotId: string, paymentId: string) => void | Promise<void>;
}) {
  const { confirm } = useConfirm();
  const {
    title,
    section,
    isPrimary,
    engineBrandOptions,
    partOptions,
    customerOptions = [],
    onChange,
    onRemove,
    canEdit,
    canEditMasterData,
    createMasterDataItem,
    quickCreateMasterDataItem,
    onOpenCounterparty,
    onOpenPart,
    onOpenEngineBrand,
    relatedEngines = [],
    engineOptions = [],
    onOpenEngine,
    onAttachEngineToSection,
    onDetachEngine,
    onMoveEngineToSection,
    sectionMoveOptions = [],
    repairDays,
  } = props;

  // C-#6: токен привязки этой секции — то, что хранит engine.contract_section_number.
  // Оба вида ключа стабильны: основной договор → `primary` (номер правится и раньше
  // уносил с собой привязки), ДС → addon-токен по неизменяемому seq.
  const sectionToken = isPrimary
    ? PRIMARY_CONTRACT_SECTION_KEY
    : contractSectionAddonToken((section as ContractAddonSection).seq);
  const sectionEngines = sectionToken
    ? relatedEngines.filter((e) => canonicalContractSectionKey(e.contractSectionNumber) === sectionToken)
    : [];
  const sectionEngineIds = new Set(sectionEngines.map((e) => e.id));
  const engineOptionsForSection = engineOptions.filter((o) => !sectionEngineIds.has(o.id));
  const [addEngineOpen, setAddEngineOpen] = useState(false);
  const [distributeOpen, setDistributeOpen] = useState(false);
  // Отвергнутый ввод срока ремонта: держим его в поле вместе с причиной. Молча вернуть
  // прежнее число нельзя — оператор решит, что срок сохранён, а сохранён он не был.
  const [repairDaysRejected, setRepairDaysRejected] = useState<string | null>(null);
  // Ставка НДС раздела: тот же закон, что у срока ремонта, — пустое поле УДАЛЯЕТ ключ.
  const [vatRejected, setVatRejected] = useState<string | null>(null);
  const sectionSlots = sectionToken
    ? (props.contractPayments?.slots ?? []).filter((s) => s.sectionKey === sectionToken)
    : [];
  const paymentsToday = todayIsoDate();

  // Отбор подсказок поля «Контрагент» по виду договора (промт КАРМАНА #147).
  //
  // Правило живёт в домене (`filterCounterpartiesByContractKind`): заказчик чужого вида в
  // этом договоре не предлагается, заказчик без вида предлагается всегда (но с пометкой
  // «Вид не задан» в подсказке). Поле «Контрагент» есть только у основного договора —
  // вид берём из его секции.
  //
  // Выбранный контрагент остаётся в поле в любом случае: иначе смена вида договора
  // выглядела бы как «значение удалено», а это неправда.
  const contractKind = isPrimary ? (section as ContractPrimarySection).kind : null;
  const selectedCustomerId = isPrimary ? ((section as ContractPrimarySection).customerId ?? null) : null;
  const customerOptionsByKind = useMemo(() => {
    const visible = filterCounterpartyOptionsByContractKind(customerOptions, contractKind, {
      keepIds: selectedCustomerId ? [selectedCustomerId] : [],
    });
    return { visible, hidden: Math.max(0, customerOptions.length - visible.length) };
  }, [customerOptions, contractKind, selectedCustomerId]);
  // Вид выбранного контрагента не совпал с видом договора — предупреждаем: иначе смена
  // вида договора тихо оставила бы в поле «чужого» заказчика.
  const selectedCustomerKind = selectedCustomerId
    ? (customerOptions.find((o) => o.id === selectedCustomerId)?.engineKind ?? null)
    : null;
  const selectedCustomerKindMismatch =
    contractKind != null && selectedCustomerKind != null && selectedCustomerKind !== contractKind;

  // Единый список секции: строка = слот. Двигатель садится в слот СВОЕЙ марки, поэтому
  // список слотов и есть список двигателей — разводить их по двум таблицам («Двигатели»
  // и «Платежи по слотам») было ошибкой: занятый слот и занявший его двигатель рисовались
  // в разных местах листа (владелец, 31.07).
  const engineById = new Map(sectionEngines.map((e) => [e.id, e] as const));
  const brandLabelById = (id: string | undefined) =>
    lookupLabel(id, (key) => engineBrandOptions.find((o) => o.id === key)?.label, BRAND_LABEL_TEXTS);
  const slotRows: SectionSlotRow[] = sectionSlots.map((slot) => {
    const engine = slot.engineId ? engineById.get(slot.engineId) : undefined;
    return { slot, ...(engine ? { engine } : {}) };
  });
  // Двигатель секции без слота: сверка с планом идёт при открытии карточки, так что это
  // либо гонка, либо признак проблемы. Показываем отдельной группой, а не прячем.
  const slotEngineIds = new Set(sectionSlots.map((s) => s.engineId).filter(Boolean) as string[]);
  const orphanEngines = sectionEngines.filter((e) => !slotEngineIds.has(e.id));
  const brandGroups = (() => {
    const byBrand = new Map<string, SectionSlotRow[]>();
    for (const row of slotRows) {
      const key = row.slot.engineBrandId ?? '';
      const list = byBrand.get(key);
      if (list) list.push(row);
      else byBrand.set(key, [row]);
    }
    // Марки плана этой секции: слоты марки, которой в плане нет, — «вне плана» (двигатель
    // привязан, а марку в плане поменяли — или двигатель чужой марки). Их видно, но помечено.
    const planBrandIds = new Set(section.engineBrands.map((r) => r.engineBrandId));
    return [...byBrand.entries()]
      .map(([key, rows]) => ({
        key,
        label: brandLabelById(key || undefined),
        outsidePlan: Boolean(key) && !planBrandIds.has(key),
        rows: [...rows].sort((a, b) => {
          if (Boolean(a.engine) !== Boolean(b.engine)) return a.engine ? -1 : 1;
          return String(a.engine?.engineNumber ?? '').localeCompare(String(b.engine?.engineNumber ?? ''), 'ru');
        }),
      }))
      .sort((a, b) => a.label.localeCompare(b.label, 'ru'));
  })();
  // Пустые слоты (свободные места под двигатели) в основной таблице загромождают лист
  // (владелец 13.11.2026: «пустые слоты не надо показывать… лучше скрыть под спойлер»).
  // Места создаются как раньше, но показываются свёрнутым списком: оператор развернул —
  // увидел, сколько мест свободно по каждой марке, и привязал двигатель.
  // Занятость места определяется по САМОМУ слоту (engineId), а не по загруженной карточке
  // двигателя: не подгрузившаяся карточка не должна превращать занятое место в свободное.
  const occupiedBrandGroups = brandGroups
    .map((group) => ({ ...group, rows: group.rows.filter((row) => Boolean(row.slot.engineId)) }))
    .filter((group) => group.rows.length > 0);
  const freeSlotGroups = brandGroups
    .map((group) => ({ ...group, rows: group.rows.filter((row) => !row.slot.engineId) }))
    .filter((group) => group.rows.length > 0);
  // Строки kind='contract_price' — это стоимость по контракту, у неё своя колонка.
  const slotPayments = (slot: PaymentSlot) => slot.payments.filter((p) => p.kind !== 'contract_price');
  const paymentColumnCount = slotRows.reduce((max, r) => Math.max(max, slotPayments(r.slot).length), 0);
  const selectedSlotIds = slotRows.filter((r) => props.slotSelection?.has(r.slot.id)).map((r) => r.slot.id);
  // Для разнесения — общий выбор по всем секциям (fallback на секционный для старых вызовов).
  const distributeSlotIds = props.globalSelectedSlotIds ?? selectedSlotIds;

  // Компактный дропдаун переноса двигателя в другую секцию. Текущий токен, если его нет
  // среди коммитных опций (несохранённое/удалённое ДС), подмешивается синтетической
  // опцией — как в карточке двигателя: значение не должно «пропадать», а уехать с него можно.
  const renderMoveEngineSelect = (engine: EngineListItem, currentToken: string) => {
    if (!canEdit || !onMoveEngineToSection || sectionMoveOptions.length === 0) return null;
    const reservedByOther = Boolean(engine.reservedByUserId && engine.reservedByUserId !== (props.currentUserId ?? ''));
    const options =
      currentToken && !sectionMoveOptions.some((o) => o.id === currentToken)
        ? [{ id: currentToken, label: currentToken }, ...sectionMoveOptions]
        : sectionMoveOptions;
    return (
      <div
        style={{ maxWidth: 200 }}
        title={reservedByOther ? 'Двигатель взят в работу другим оператором' : 'Перенести двигатель в другую секцию контракта'}
      >
        <SearchSelect
          value={currentToken || null}
          options={options}
          placeholder="Секция…"
          disabled={reservedByOther}
          showAllWhenEmpty
          onChange={(next) => {
            const target = String(next ?? '').trim();
            if (target && target !== currentToken) void onMoveEngineToSection(engine.id, target);
          }}
        />
      </div>
    );
  };

  const update = (patch: Partial<ContractPrimarySection | ContractAddonSection>) => {
    onChange({ ...section, ...patch });
  };

  const addEngineBrand = () => {
    // Марку НЕ предзаполняем прошлой строкой: «➕ Строка» с копией марки массово плодила
    // дубли одной марки в плане, и сверка слотов вела себя «по последней строке».
    const next: ContractEngineBrandRow = { engineBrandId: '', qty: 1, unitPrice: 0 };
    update({ engineBrands: [...section.engineBrands, next] });
  };

  const removeEngineBrand = async (idx: number) => {
    const row = section.engineBrands[idx];
    const label = row ? engineBrandOptions.find((o) => o.id === row.engineBrandId)?.label ?? row.engineBrandId : '';
    const ok = await confirm({
      detail: `Будет удалена строка марки двигателя в разделе «${title}»${label ? ` (марка «${label}»)` : ''}.`,
    });
    if (!ok) return;
    const next = section.engineBrands.filter((_, i) => i !== idx);
    update({ engineBrands: next });
  };

  // ПЕРЕСТАНОВКА СТРОК РАЗДЕЛА — по общему киту (промт КАРМАНА #67): ручка «⠿»,
  // перетаскивание мышью и стрелки. Два списка — две границы: перетаскивание в одном
  // не должно целить в строки другого.
  const engineBrandReorder = useListReorder({
    rows: section.engineBrands,
    canReorder: canEdit,
    onReorder: (rows) => update({ engineBrands: rows }),
  });

  const partsReorder = useListReorder({
    rows: section.parts,
    canReorder: canEdit,
    onReorder: (rows) => update({ parts: rows }),
  });

  const updateEngineBrand = (idx: number, patch: Partial<ContractEngineBrandRow>) => {
    const next = [...section.engineBrands];
    const current = next[idx] ?? { engineBrandId: '', qty: 1, unitPrice: 0 };
    next[idx] = { ...current, ...patch };
    update({ engineBrands: next });
  };

  const addPart = () => {
    const last = section.parts[section.parts.length - 1];
    const next: ContractPartRow = {
      partId: last?.partId ?? '',
      qty: last?.qty ?? 1,
      unitPrice: last?.unitPrice ?? 0,
    };
    update({ parts: [...section.parts, next] });
  };

  const removePart = async (idx: number) => {
    const row = section.parts[idx];
    const label = row ? partOptions.find((o) => o.id === row.partId)?.label ?? row.partId : '';
    const ok = await confirm({
      detail: `Будет удалена строка детали в разделе «${title}»${label ? ` (деталь «${label}»)` : ''}.`,
    });
    if (!ok) return;
    const next = section.parts.filter((_, i) => i !== idx);
    update({ parts: next });
  };

  const updatePart = (idx: number, patch: Partial<ContractPartRow>) => {
    const next = [...section.parts];
    const current = next[idx] ?? { partId: '', qty: 1, unitPrice: 0 };
    next[idx] = { ...current, ...patch };
    update({ parts: next });
  };

  const primarySection = isPrimary ? (section as ContractPrimarySection) : null;

  /**
   * Срок ремонта: пустое поле УДАЛЯЕТ ключ, а не пишет 0 — «не оговорён» и «ноль дней»
   * разные вещи, и через `update` (слияние патча) ключ не убрать. Значение вне 1..3650
   * не применяется вовсе: парсер его всё равно отбросит, и молча съеденное число
   * оператор считал бы сохранённым — поэтому вместо записи показываем ошибку.
   */
  const changeRepairDays = (raw: string) => {
    if (!primarySection) return;
    const { repairDays: _drop, ...withoutDays } = primarySection;
    const text = raw.trim();
    if (!text) {
      setRepairDaysRejected(null);
      onChange(withoutDays);
      return;
    }
    const days = Number(text);
    if (!Number.isInteger(days) || days < 1 || days > 3650) {
      setRepairDaysRejected(text);
      return;
    }
    setRepairDaysRejected(null);
    onChange({ ...withoutDays, repairDays: days });
  };

  /**
   * Ставка НДС раздела, %: пустое поле УДАЛЯЕТ ключ («не оговорён» и «0 %» — разные вещи),
   * значение вне 1..100 не применяется вовсе: парсер его всё равно отбросит, а оператор
   * считал бы съеденное число сохранённым.
   */
  const changeVatPercent = (raw: string) => {
    if (!primarySection) return;
    const { vatPercent: _drop, ...withoutVat } = primarySection;
    const text = raw.trim();
    if (!text) {
      setVatRejected(null);
      onChange(withoutVat);
      return;
    }
    const percent = Number(text);
    if (!Number.isInteger(percent) || percent < 1 || percent > 100) {
      setVatRejected(text);
      return;
    }
    setVatRejected(null);
    onChange({ ...withoutVat, vatPercent: percent });
  };

  // C-#6: пустые под-разделы не показывают таблицу — только компактную «➕ Добавить…».
  const hasBrands = section.engineBrands.length > 0;
  const hasParts = section.parts.length > 0;
  const hasEngines = sectionEngines.length > 0;

  return (
    <SectionCard
      title={title}
      style={{ borderRadius: 0, padding: 16, minWidth: 0, overflow: 'hidden' }}
      actions={
        onRemove && canEdit ? (
          <Button
            variant="ghost"
            tone="danger"
            size="sm"
            onClick={() => {
              void (async () => {
                const ok = await confirm({ detail: `Будет удалено дополнительное соглашение «${title}» из карточки контракта.` });
                if (!ok) return;
                onRemove();
              })();
            }}
          >
            Удалить ДС
          </Button>
        ) : undefined
      }
    >

      <div style={{ display: 'grid', gap: 12, minWidth: 0 }}>
        <FormGrid columns="repeat(2, minmax(220px, 1fr))" gap={10}>
          {isPrimary ? (
            <FormField label="Номер контракта">
              <Input
                value={section.number}
                disabled={!canEdit}
                onChange={(e) => update({ number: e.target.value })}
                style={{ width: '100%' }}
              />
              {/* Внутри поля ввода выделить три цифры нечем, поэтому под ним стоит эхо номера
                  с подсветкой — те же цифры, по которым договор зовут в цеху. */}
              {String(section.number ?? '').trim() ? (
                <div style={{ fontSize: 12, color: 'var(--subtle)', marginTop: 4 }}>
                  <ContractNumberText value={section.number} />
                </div>
              ) : null}
            </FormField>
          ) : null}
          <FormField label="Дата заключения">
            <Input
              type="date"
              value={toInputDate(section.signedAt)}
              disabled={!canEdit}
              onChange={(e) => update({ signedAt: fromInputDateValue(e.target.value) })}
              style={{ width: '100%' }}
            />
          </FormField>
          <FormField label="Дата исполнения">
            <Input
              type="date"
              value={toInputDate(section.dueAt)}
              disabled={!canEdit}
              onChange={(e) => update({ dueAt: fromInputDateValue(e.target.value) })}
              style={{ width: '100%' }}
            />
          </FormField>
          {isPrimary && primarySection && (
            <>
              <FormField label="Срок ремонта, дней">
                <Input
                  type="number"
                  min={1}
                  max={3650}
                  step={1}
                  value={repairDaysRejected ?? primarySection.repairDays ?? ''}
                  disabled={!canEdit}
                  placeholder={String(DEFAULT_CONTRACT_REPAIR_DAYS)}
                  onChange={(e) => changeRepairDays(e.target.value)}
                  style={{ width: '100%', textAlign: 'right', ...(repairDaysRejected ? { borderColor: 'var(--danger)' } : {}) }}
                />
                <div style={{ fontSize: 12, color: repairDaysRejected ? 'var(--danger)' : 'var(--subtle)', marginTop: 4 }}>
                  {repairDaysRejected
                    ? 'Допустимо целое число от 1 до 3650 — значение не сохранено.'
                    : `Считается с даты поступления двигателя на завод. Пусто — общий срок ${DEFAULT_CONTRACT_REPAIR_DAYS} дн.`}
                </div>
              </FormField>
              <FormField label="Ставка НДС, %">
                <Input
                  type="number"
                  min={1}
                  max={100}
                  step={1}
                  value={vatRejected ?? primarySection.vatPercent ?? ''}
                  disabled={!canEdit}
                  placeholder="20"
                  onChange={(e) => changeVatPercent(e.target.value)}
                  style={{ width: '100%', textAlign: 'right', ...(vatRejected ? { borderColor: 'var(--danger)' } : {}) }}
                />
                <div style={{ fontSize: 12, color: vatRejected ? 'var(--danger)' : 'var(--subtle)', marginTop: 4 }}>
                  {vatRejected
                    ? 'Допустимо целое число от 1 до 100 — значение не сохранено.'
                    : 'Цена по договору указана с НДС: «без НДС» считается от неё. Пусто — ставка не оговорена.'}
                </div>
              </FormField>
              <FormField label="Внутренний номер">
                <Input
                  value={primarySection.internalNumber}
                  disabled={!canEdit}
                  onChange={(e) => update({ internalNumber: e.target.value })}
                  style={{ width: '100%' }}
                />
              </FormField>
              <FormField label="Вид контракта">
                {/* Переключатель двух видов: по умолчанию «ГОЗ» (государственный оборонный
                    заказ), на гражданский переключают осознанно (владелец 13.11.2026).
                    Состояния «не указан» больше нет — забытый переключатель не оставляет
                    договор без вида. */}
                <div style={{ display: 'flex', gap: 6 }} data-contract-kind>
                  {(Object.keys(CONTRACT_KIND_LABELS) as ContractKind[]).map((kind) => {
                    const on = primarySection.kind === kind;
                    return (
                      <button
                        key={kind}
                        type="button"
                        data-contract-kind-option={kind}
                        disabled={!canEdit}
                        onClick={() => update({ kind })}
                        title={on ? `Вид договора — «${CONTRACT_KIND_LABELS[kind]}»` : `Отметить договор как «${CONTRACT_KIND_LABELS[kind]}»`}
                        style={{
                          flex: 1,
                          padding: '6px 10px',
                          borderRadius: 8,
                          border: '1px solid var(--border)',
                          background: on ? 'rgba(37, 99, 235, 0.15)' : 'var(--surface)',
                          fontWeight: on ? 700 : 400,
                          cursor: canEdit ? 'pointer' : 'default',
                        }}
                      >
                        {CONTRACT_KIND_LABELS[kind]}
                      </button>
                    );
                  })}
                </div>
              </FormField>
              <FormField label="Контрагент" fullWidth>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 8, alignItems: 'start', minWidth: 0 }}>
                  <EntityReferenceField
                    target="customer"
                    targetLabel="Контрагент"
                    value={primarySection.customerId ?? null}
                    options={customerOptionsByKind.visible}
                    disabled={!canEdit}
                    canCreate={canEditMasterData}
                    createLabel="Новый контрагент"
                    onChange={(next) => update({ customerId: next ?? null })}
                    onCreate={async (label) => {
                      const id = await createMasterDataItem('customer', label);
                      if (id) update({ customerId: id });
                      return id;
                    }}
                    onQuickCreate={quickCreateMasterDataItem}
                    {...(onOpenCounterparty ? { onOpen: onOpenCounterparty } : {})}
                  />
                </div>
                {/* Отбор по виду должен быть ВИДЕН оператору (промт #147, п.6): иначе
                    «заказчик пропал из подсказок» читается как поломка, а не как отбор. */}
                <div style={{ fontSize: 12, color: 'var(--subtle)', marginTop: 4 }} data-counterparty-kind-note>
                  {counterpartyKindFilterNote({ contractKind, hiddenCount: customerOptionsByKind.hidden })}
                </div>
                {selectedCustomerKindMismatch && (
                  <div style={{ fontSize: 12, color: 'var(--danger)', marginTop: 4 }} data-counterparty-kind-mismatch>
                    Выбранный контрагент — вид «{CONTRACT_KIND_LABELS[selectedCustomerKind]}», а договор — «
                    {CONTRACT_KIND_LABELS[contractKind]}». Он оставлен в поле, но в новых договорах такого вида
                    не предлагается.
                  </div>
                )}
              </FormField>
            </>
          )}
        </FormGrid>

        {!isPrimary && (
          <FormField label="Примечание" fullWidth>
            <textarea
              value={(section as ContractAddonSection).note ?? ''}
              disabled={!canEdit}
              rows={3}
              placeholder="Примечание к дополнительному соглашению…"
              onChange={(e) => update({ note: e.target.value })}
              style={{
                width: '100%',
                padding: 'var(--ui-input-padding, 4px 6px)',
                border: '1px solid var(--input-border)',
                outline: 'none',
                background: canEdit ? 'var(--input-bg)' : 'var(--input-bg-disabled)',
                color: 'var(--text)',
                fontSize: 'var(--ui-input-font-size, 13px)',
                lineHeight: 1.35,
                minHeight: 72,
                resize: 'vertical',
                boxShadow: 'var(--input-shadow)',
              }}
            />
          </FormField>
        )}

        {/* C-#6: компактные «➕ …» для пустых под-разделов — в один ряд.
            Это ПЛАН раздела (строки договора), а не добавление позиции: добавление
            позиции в контракт — одна кнопка «Добавить позицию» в шапке карточки
            (промт КАРМАНА #877, п.1). Поэтому подписи здесь про план, а не про
            «добавить деталь/двигатель». */}
        {canEdit && (!hasBrands || !hasParts || (Boolean(sectionToken) && !hasEngines && !addEngineOpen)) && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {!hasBrands && (
              <Button variant="outline" tone="neutral" size="sm" onClick={addEngineBrand}>
                ➕ Добавить марку
              </Button>
            )}
            {!hasParts && (
              <Button variant="outline" tone="neutral" size="sm" onClick={addPart}>
                ➕ Строка детали
              </Button>
            )}
            {Boolean(sectionToken) && !hasEngines && !addEngineOpen && (
              <Button variant="outline" tone="neutral" size="sm" onClick={() => setAddEngineOpen(true)}>
                ➕ Привязать двигатель
              </Button>
            )}
          </div>
        )}

        {hasBrands && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <label className="ui-muted" {...emojiAttrs('Марки двигателей')}>Марки двигателей</label>
            {canEdit && (
              <Button variant="ghost" size="sm" onClick={addEngineBrand}>
                + Добавить марку двигателя
              </Button>
            )}
          </div>
          <ListCount total={section.engineBrands.length} shown={section.engineBrands.length} />
          <CardTable className="list-table" scopeRef={engineBrandReorder.scopeRef}>
              <colgroup>
                <col />
                <col />
                <col style={{ width: 110 }} />
                <col style={{ width: 130 }} />
                <col style={{ width: 140 }} />
                {canEdit && <col style={{ width: 124 }} />}
              </colgroup>
              <thead>
                <tr>
                  <RowNumberHeaderCell style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)' }} />
                  <th style={{ textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid var(--border)' }} data-col-kind="name">Марка</th>
                  <th className="num" data-col-kind="num" title="Кол-во">Кол-во</th>
                  <th className="num" data-col-kind="num" title="Цена">Цена</th>
                  <th className="num" data-col-kind="num" title="Сумма">Сумма</th>
                  {canEdit && <th style={{ textAlign: 'center', width: 120 }}>Действия</th>}
                </tr>
              </thead>
              <tbody>
                {section.engineBrands.map((row, idx) => {
                  const resolved = engineBrandOptions.find((o) => o.id === row.engineBrandId)?.label ?? null;
                  const dangling = !resolved && Boolean(row.engineBrandId) && engineBrandOptions.length > 0;
                  const label = resolved ?? (row.engineBrandId ? '⚠ марка удалена' : '—');
                  return (
                    <tr
                      key={idx}
                      // Маркер строки для кита перестановки (промт КАРМАНА #67).
                      data-list-row="true"
                      data-list-row-key={engineBrandReorder.keys[idx] ?? ''}
                      style={engineBrandReorder.rowStyle(engineBrandReorder.keys[idx] ?? '')}
                      onDragOver={engineBrandReorder.onDragOver}
                      onDrop={engineBrandReorder.onDrop}
                    >
                      <RowNumberCell n={idx + 1} style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)' }} />
                      <td data-col-kind="name" style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)' }}>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 8, alignItems: 'start' }}>
                          {canEdit ? (
                            <EntityReferenceField
                              target="engine_brand"
                              targetLabel="Марка двигателя"
                              value={row.engineBrandId || null}
                              options={engineBrandOptions}
                              disabled={!canEdit}
                              canCreate={canEditMasterData}
                              createLabel="Новая марка"
                              onChange={(id) => updateEngineBrand(idx, { engineBrandId: id ?? '' })}
                              onCreate={async (l) => {
                                const id = await createMasterDataItem('engine_brand', l);
                                if (id) updateEngineBrand(idx, { engineBrandId: id });
                                return id;
                              }}
                              onQuickCreate={quickCreateMasterDataItem}
                              {...(onOpenEngineBrand ? { onOpen: onOpenEngineBrand } : {})}
                            />
                          ) : (
                            <span style={dangling ? { color: 'var(--danger, #b91c1c)' } : undefined}>{label}</span>
                          )}
                        </div>
                      </td>
                      <td className="num" data-col-kind="num">
                        <NumericField
                          min={0}
                          value={row.qty}
                          disabled={!canEdit}
                          onChange={(next) => updateEngineBrand(idx, { qty: next })}
                          width={90}
                        />
                      </td>
                      <td className="num" data-col-kind="num">
                        <NumericField
                          min={0}
                          value={row.unitPrice}
                          disabled={!canEdit}
                          onChange={(next) => updateEngineBrand(idx, { unitPrice: next })}
                          width={110}
                        />
                      </td>
                      <td className="num" data-col-kind="num" style={{ fontWeight: 700 }}>
                        {formatRuNumber(rowSum(row.qty, row.unitPrice))}
                      </td>
                      {canEdit && (
                        <td style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)', textAlign: 'center' }}>
                          <div style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                            <ListReorderHandle
                              {...engineBrandReorder.handleProps(engineBrandReorder.keys[idx] ?? '', {
                                label: `марка ${idx + 1}`,
                              })}
                            />
                            <Button variant="ghost" tone="danger" size="sm" onClick={() => void removeEngineBrand(idx)}>
                              ×
                            </Button>
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
          </CardTable>
        </div>
        )}

        {hasParts && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <label className="ui-muted" {...emojiAttrs('Детали')}>Детали</label>
            {canEdit && (
              <Button variant="ghost" size="sm" onClick={addPart}>
                + Строка
              </Button>
            )}
          </div>
          <ListCount total={section.parts.length} shown={section.parts.length} />
          <CardTable className="list-table" scopeRef={partsReorder.scopeRef}>
              <colgroup>
                <col />
                <col />
                <col style={{ width: 110 }} />
                <col style={{ width: 130 }} />
                <col style={{ width: 140 }} />
                {canEdit && <col style={{ width: 124 }} />}
              </colgroup>
              <thead>
                <tr>
                  <RowNumberHeaderCell style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)' }} />
                  <th style={{ textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid var(--border)' }} data-col-kind="name">Деталь</th>
                  <th className="num" data-col-kind="num" title="Кол-во">Кол-во</th>
                  <th className="num" data-col-kind="num" title="Цена">Цена</th>
                  <th className="num" data-col-kind="num" title="Сумма">Сумма</th>
                  {canEdit && <th style={{ textAlign: 'center', width: 120 }}>Действия</th>}
                </tr>
              </thead>
              <tbody>
                {section.parts.map((row, idx) => {
                  const label = partOptions.find((o) => o.id === row.partId)?.label ?? (row.partId || '—');
                  return (
                    <tr
                      key={idx}
                      // Маркер строки для кита перестановки (промт КАРМАНА #67).
                      data-list-row="true"
                      data-list-row-key={partsReorder.keys[idx] ?? ''}
                      style={partsReorder.rowStyle(partsReorder.keys[idx] ?? '')}
                      onDragOver={partsReorder.onDragOver}
                      onDrop={partsReorder.onDrop}
                    >
                      <RowNumberCell n={idx + 1} style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)' }} />
                      <td data-col-kind="name" style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)' }}>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 8, alignItems: 'start' }}>
                          {canEdit ? (
                            <EntityReferenceField
                              target="part"
                              targetLabel="Деталь"
                              value={row.partId || null}
                              options={partOptions}
                              disabled={!canEdit}
                              canCreate={canEditMasterData}
                              createLabel="Новая деталь"
                              onChange={(id) => updatePart(idx, { partId: id ?? '' })}
                              onCreate={async (label) => {
                                const id = await createMasterDataItem('part', label);
                                if (id) updatePart(idx, { partId: id });
                                return id;
                              }}
                              onQuickCreate={quickCreateMasterDataItem}
                              {...(onOpenPart ? { onOpen: onOpenPart } : {})}
                            />
                          ) : (
                            <span>{label}</span>
                          )}
                        </div>
                      </td>
                      <td className="num" data-col-kind="num">
                        <NumericField
                          min={0}
                          value={row.qty}
                          disabled={!canEdit}
                          onChange={(next) => updatePart(idx, { qty: next })}
                          width={90}
                        />
                      </td>
                      <td className="num" data-col-kind="num">
                        <NumericField
                          min={0}
                          value={row.unitPrice}
                          disabled={!canEdit}
                          onChange={(next) => updatePart(idx, { unitPrice: next })}
                          width={110}
                        />
                      </td>
                      <td className="num" data-col-kind="num" style={{ fontWeight: 700 }}>
                        {formatRuNumber(rowSum(row.qty, row.unitPrice))}
                      </td>
                      {canEdit && (
                        <td style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)', textAlign: 'center' }}>
                          <div style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                            <ListReorderHandle
                              {...partsReorder.handleProps(partsReorder.keys[idx] ?? '', {
                                label: `деталь ${idx + 1}`,
                              })}
                            />
                            <Button variant="ghost" tone="danger" size="sm" onClick={() => void removePart(idx)}>
                              ×
                            </Button>
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </CardTable>
        </div>
        )}

        {/* Единый список секции: строка = слот (плановое место под двигатель своей марки).
            До 2026-07-31 это были ТРИ таблицы — двигатели секции, пустые слоты и общий
            список прикреплённых, — из-за чего занятый слот и занявший его двигатель
            рисовались в разных местах. Галочки выбирают слоты, в том числе пустые:
            деньги часто приходят раньше двигателей. */}
        {Boolean(sectionToken) && (slotRows.length > 0 || orphanEngines.length > 0 || addEngineOpen) && (
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 8, flexWrap: 'wrap' }}>
              <label
                className="ui-muted"
                title="Слоты создаются по плановому количеству двигателей секции; приехавший двигатель занимает слот СВОЕЙ марки вместе с лежащими на нём деньгами"
              >
                Двигатели и платежи{selectedSlotIds.length > 0 ? ` — отмечено: ${selectedSlotIds.length}` : ''}
              </label>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {props.canEditPayments && props.onDistributeToSlots && !distributeOpen && slotRows.length > 0 ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={distributeSlotIds.length === 0}
                    title={distributeSlotIds.length === 0 ? 'Отметьте галочками, на какие двигатели разнести аванс' : undefined}
                    onClick={() => setDistributeOpen(true)}
                  >
                    Разнести аванс…
                  </Button>
                ) : null}
                {canEdit && !addEngineOpen ? (
                  <Button variant="ghost" size="sm" onClick={() => setAddEngineOpen(true)}>
                    + Привязать
                  </Button>
                ) : null}
              </div>
            </div>
            {distributeOpen && props.onDistributeToSlots ? (
              <DistributeToSelectedForm
                selectedCount={distributeSlotIds.length}
                contractPayments={props.contractPayments}
                slotIds={distributeSlotIds}
                onApply={(payload, kind, date, note) => {
                  if (payload.mode === 'percent') {
                    void props.onDistributePercentToSlots?.(distributeSlotIds, payload.percent, kind, date, note);
                  } else {
                    void props.onDistributeToSlots?.(distributeSlotIds, payload.amountKop, kind, date, note);
                  }
                  setDistributeOpen(false);
                }}
                onCancel={() => setDistributeOpen(false)}
              />
            ) : null}
            {slotRows.length > 0 || orphanEngines.length > 0 ? (
              <>
              <ListCount total={slotRows.length + orphanEngines.length} shown={slotRows.length + orphanEngines.length} />
              <CardTable className="list-table">
                <colgroup>
                  <col style={{ width: 42 }} />
                  {props.onToggleSlots ? <col style={{ width: 34 }} /> : null}
                  <col style={{ width: '16%' }} />
                  <col style={{ width: '16%' }} />
                  <col style={{ width: '14%' }} />
                  <col style={{ width: '13%' }} />
                  <col style={{ width: 110 }} />
                  <col style={{ width: 110 }} />
                  <col style={{ width: 110 }} />
                  {Array.from({ length: paymentColumnCount }, (_, i) => (
                    <col key={i} style={{ width: 140 }} />
                  ))}
                </colgroup>
                <thead>
                  <tr>
                    <RowNumberHeaderCell style={TD_HEAD} />
                    {props.onToggleSlots ? (
                      <th style={{ borderBottom: '1px solid var(--border)' }} title="Отметить для разнесения аванса и служебной записки" />
                    ) : null}
                    <th style={TD_HEAD} data-col-kind="name">Марка</th>
                    <th style={TD_HEAD} data-col-kind="name">Двигатель</th>
                    <th style={TD_HEAD} data-col-kind="text">Статус</th>
                    <th
                      style={TD_HEAD}
                      data-col-kind="text"
                      title={`Отсчёт ${repairDays} дн. ремонта с даты поступления двигателя на завод`}
                    >
                      Отсчёт ремонта
                    </th>
                    <th className="num" data-col-kind="num" title="Стоимость по контракту">Стоимость, ₽</th>
                    <th className="num" data-col-kind="num">Оплачено, ₽</th>
                    <th
                      className="num"
                      data-col-kind="num"
                      title="Авансовые платежи по двигателю — отдельной колонкой, общая сумма не затирается"
                    >
                      Аванс, ₽
                    </th>
                    {Array.from({ length: paymentColumnCount }, (_, i) => (
                      <th key={i} style={TD_HEAD} data-col-kind="text">
                        Платёж {i + 1}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {occupiedBrandGroups.map((group, groupIdx) => {
                    const groupOffset = occupiedBrandGroups.slice(0, groupIdx).reduce((acc, g) => acc + g.rows.length, 0);
                    const groupIds = group.rows.map((r) => r.slot.id);
                    const allChecked = groupIds.every((id) => props.slotSelection?.has(id));
                    const occupied = group.rows.filter((r) => r.engine).length;
                    return (
                      <React.Fragment key={group.key || 'no-brand'}>
                        <tr style={{ background: 'var(--surface-2, rgba(127,127,127,0.08))' }}>
                          <td style={TD_CELL} />
                          {props.onToggleSlots ? (
                            <td style={{ borderBottom: '1px solid var(--border)', textAlign: 'center' }}>
                              <input
                                type="checkbox"
                                checked={allChecked}
                                onChange={(e) => props.onToggleSlots?.(groupIds, e.target.checked)}
                                title={`Отметить всю марку «${group.label}»`}
                              />
                            </td>
                          ) : null}
                          <td colSpan={7 + paymentColumnCount} style={{ ...TD_CELL, fontWeight: 700 }}>
                            {group.label}{' '}
                            <span style={{ color: 'var(--subtle)', fontWeight: 400 }}>
                              — {occupied} из {group.rows.length}
                            </span>
                            {group.outsidePlan ? (
                              <span
                                style={{ color: 'var(--warning, #b45309)', fontWeight: 400, marginLeft: 8 }}
                                title="Марки этой группы нет в плане договора: марку в плане поменяли или двигатель привязан другой марки"
                              >
                                — вне плана
                              </span>
                            ) : null}
                          </td>
                        </tr>
                        {group.rows.map((row, idx) => {
                          const { slot, engine } = row;
                          const totals = slotTotals(slot);
                          const repaired = engine ? isEngineDoneForCountdown(engine) : false;
                          // Отсчёт идёт от приезда двигателя на завод: пока слот пуст или дата
                          // прихода не проставлена, считать не от чего — статус будет «none».
                          // Дата последней работы гасит тревогу у забытых карточек: без неё
                          // строка снова загорится незакрытым учётом, а не просрочкой.
                          const visual = paymentCountdownVisual(
                            countdownStatus(slot, paymentsToday, repaired, {
                              arrivalIso: toInputDate(engine?.arrivalDate ?? null),
                              lastActivityIso: toInputDate(engine?.lastActivityAt ?? null),
                              days: repairDays,
                            }),
                          );
                          const payments = slotPayments(slot);
                          return (
                            <tr key={slot.id} style={visual.rowBackground ? { background: visual.rowBackground } : undefined}>
                              <RowNumberCell n={groupOffset + idx + 1} style={TD_CELL} />
                              {props.onToggleSlots ? (
                                <td style={{ borderBottom: '1px solid var(--border)', textAlign: 'center' }}>
                                  <input
                                    type="checkbox"
                                    checked={props.slotSelection?.has(slot.id) === true}
                                    onChange={(e) => props.onToggleSlots?.([slot.id], e.target.checked)}
                                  />
                                </td>
                              ) : null}
                              <td data-col-kind="name" style={TD_CELL}>
                                {group.label}
                                {/* Марка двигателя — живая (из базы). Если она разошлась с
                                    планом договора, говорим об этом прямо: слот привязан к
                                    марке плана, и движок другой марки сюда не сядет. */}
                                {engine?.engineBrand && engine.engineBrand !== group.label ? (
                                  <span
                                    style={{ color: 'var(--warning, #b45309)', display: 'block', fontSize: 12 }}
                                    title="Марка двигателя в карточке двигателя отличается от марки плана договора"
                                  >
                                    ⚠ по двигателю: {engine.engineBrand}
                                  </span>
                                ) : null}
                              </td>
                              <td data-col-kind="name" style={TD_CELL}>
                                {engine ? (
                                  <div style={{ display: 'grid', gap: 4, justifyItems: 'start' }}>
                                    {onOpenEngine ? (
                                      <button
                                        type="button"
                                        onClick={() => void onOpenEngine(engine.id)}
                                        style={{ padding: 0, border: 'none', background: 'transparent', color: 'var(--info)', cursor: 'pointer', font: 'inherit' }}
                                      >
                                        {engine.engineNumber || '—'}
                                      </button>
                                    ) : (
                                      engine.engineNumber || '—'
                                    )}
                                    {renderMoveEngineSelect(engine, sectionToken)}
                                    {/* Отвязка двигателя от договора (промт КАРМАНА #1062).
                                        Кнопка — только с правом править договор: без права её нет. */}
                                    {canEdit && onDetachEngine ? (
                                      <Button
                                        variant="ghost"
                                        tone="neutral"
                                        size="sm"
                                        onClick={() => void onDetachEngine(engine.id)}
                                        title="Снять привязку двигателя к договору: место освободится, деньги на месте останутся"
                                      >
                                        Отвязать
                                      </Button>
                                    ) : null}
                                  </div>
                                ) : slot.engineId ? (
                                  <span style={{ color: 'var(--warning, #b45309)' }} title="Двигатель привязан к месту, но его карточка не подгрузилась">
                                    ⚠ двигатель не загружен
                                  </span>
                                ) : (
                                  <span style={{ color: 'var(--subtle)' }}>— свободно —</span>
                                )}
                              </td>
                              <td data-col-kind="text" style={TD_CELL}>
                                {engine ? currentEngineStatusLabel(engine) : '—'}
                              </td>
                              <td
                                data-col-kind="text"
                                // Жирным выделяем только тревогу (она же с заливкой): у забытой
                                // карточки цвет тоже задан, но кричать ей не о чем.
                                style={{ ...TD_CELL, color: visual.textColor ?? 'inherit', fontWeight: visual.rowBackground ? 700 : 400 }}
                              >
                                {visual.label}
                              </td>
                              <td className="num" data-col-kind="num">
                                {totals.priceKop > 0 ? formatKopMoney(totals.priceKop) : '—'}
                              </td>
                              <td
                                className="num"
                                data-col-kind="num"
                                style={{ fontWeight: totals.paidKop > 0 ? 700 : 400 }}
                                title={
                                  totals.priceKop > 0
                                    ? `${totals.deltaKop >= 0 ? 'переплата' : 'недоплата'} ${formatKopMoney(Math.abs(totals.deltaKop))} ₽`
                                    : undefined
                                }
                              >
                                {totals.paidKop > 0 ? formatKopMoney(totals.paidKop) : '—'}
                              </td>
                              <td
                                className="num"
                                data-col-kind="num"
                                title={totals.firstAdvanceDate ? `Дата аванса: ${isoDateRu(totals.firstAdvanceDate)}` : undefined}
                              >
                                {totals.advanceKop > 0 ? (
                                  <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-end' }}>
                                    <span style={{ fontWeight: 700 }}>{formatKopMoney(totals.advanceKop)}</span>
                                    {totals.firstAdvanceDate ? (
                                      <span style={{ color: 'var(--subtle)', fontSize: 12, whiteSpace: 'nowrap' }}>
                                        {isoDateRu(totals.firstAdvanceDate)}
                                      </span>
                                    ) : null}
                                  </span>
                                ) : (
                                  <span style={{ color: 'var(--subtle)' }}>—</span>
                                )}
                              </td>
                              {Array.from({ length: paymentColumnCount }, (_, i) => {
                                const p = payments[i];
                                return (
                                  <td key={i} data-col-kind="text" style={TD_CELL}>
                                    {p ? (
                                      <span
                                        title={`${PAYMENT_KIND_LABELS[p.kind]} от ${isoDateRu(p.date)}${p.note ? ` — ${p.note}` : ''}${
                                          p.countdownStart ? ' — старт отсчёта' : ''
                                        }`}
                                        style={{ display: 'inline-flex', alignItems: 'baseline', gap: 6 }}
                                      >
                                        <span style={{ whiteSpace: 'nowrap' }}>
                                          {formatKopMoney(p.amountKop)} ₽{p.countdownStart ? ' ⏱' : ''}
                                        </span>
                                        <span style={{ color: 'var(--subtle)', fontSize: 12, whiteSpace: 'nowrap' }}>{isoDateRu(p.date)}</span>
                                        {props.canEditPayments && props.onRemoveSlotPayment ? (
                                          <button
                                            type="button"
                                            onClick={() => void props.onRemoveSlotPayment?.(slot.id, p.id)}
                                            title="Удалить платёж"
                                            style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--danger)', padding: 0, font: 'inherit' }}
                                          >
                                            ×
                                          </button>
                                        ) : null}
                                      </span>
                                    ) : (
                                      <span style={{ color: 'var(--subtle)' }}>—</span>
                                    )}
                                  </td>
                                );
                              })}
                            </tr>
                          );
                        })}
                      </React.Fragment>
                    );
                  })}
                  {orphanEngines.map((engine, orphanIdx) => (
                    <tr key={`orphan-${engine.id}`}>
                      <RowNumberCell n={occupiedBrandGroups.reduce((sum, g) => sum + g.rows.length, 0) + orphanIdx + 1} style={TD_CELL} />
                      {props.onToggleSlots ? <td style={{ borderBottom: '1px solid var(--border)' }} /> : null}
                      <td data-col-kind="name" style={TD_CELL}>
                        <span style={{ color: 'var(--warning, #b45309)' }} title="Двигатель привязан к секции, но слот ему ещё не назначен">⚠</span>{' '}
                        {engine.engineBrand || '—'}
                      </td>
                      <td data-col-kind="name" style={TD_CELL}>
                        <div style={{ display: 'grid', gap: 4, justifyItems: 'start' }}>
                          {onOpenEngine ? (
                            <button
                              type="button"
                              onClick={() => void onOpenEngine(engine.id)}
                              style={{ padding: 0, border: 'none', background: 'transparent', color: 'var(--info)', cursor: 'pointer', font: 'inherit' }}
                            >
                              {engine.engineNumber || '—'}
                            </button>
                          ) : (
                            engine.engineNumber || '—'
                          )}
                          {renderMoveEngineSelect(engine, sectionToken)}
                          {/* Отвязка доступна и тут: движок в разделе есть, места у него нет —
                              снимать привязку всё равно можно (промт КАРМАНА #1062). */}
                          {canEdit && onDetachEngine ? (
                            <Button
                              variant="ghost"
                              tone="neutral"
                              size="sm"
                              onClick={() => void onDetachEngine(engine.id)}
                              title="Снять привязку двигателя к договору: место освободится, деньги на месте останутся"
                            >
                              Отвязать
                            </Button>
                          ) : null}
                        </div>
                      </td>
                      <td data-col-kind="text" style={TD_CELL}>
                        {currentEngineStatusLabel(engine)}
                      </td>
                      <td colSpan={4 + paymentColumnCount} style={{ ...TD_CELL, color: 'var(--subtle)' }}>
                        слот не назначен — переоткройте карточку контракта
                      </td>
                    </tr>
                  ))}
                </tbody>
              </CardTable>
              {/* Свободные места (пустые слоты) — свёрнуты: в основной таблице они только
                  загромождали карточку (владелец 13.11.2026). Места создаются как раньше,
                  оператор разворачивает список и привязывает двигатель. Галочки здесь
                  обязательны: деньги часто приходят РАНЬШЕ двигателей, и аванс разносится
                  именно по отмеченным местам — без отметки в развернутом списке аванс
                  было бы некуда положить. */}
              {freeSlotGroups.length > 0 ? (
                <div style={{ marginTop: 8 }}>
                  <CollapsibleSection
                    title="Свободные места под двигатели"
                    count={freeSlotGroups.reduce((sum, g) => sum + g.rows.length, 0)}
                  >
                    <div style={{ display: 'grid', gap: 4 }}>
                      {freeSlotGroups.map((group) => (
                        <div key={group.key || 'no-brand'}>
                          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                            <span style={{ fontWeight: 600 }}>{group.label}</span>
                            <span style={{ color: 'var(--subtle)', fontSize: 12 }}>
                              свободно {group.rows.length}
                              {group.outsidePlan ? ' — вне плана договора' : ''}
                            </span>
                          </div>
                          {props.onToggleSlots ? (
                            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 2 }}>
                              {group.rows.map((row, idx) => (
                                <label key={row.slot.id} style={{ display: 'flex', gap: 4, alignItems: 'center', fontSize: 12 }}>
                                  <input
                                    type="checkbox"
                                    checked={props.slotSelection?.has(row.slot.id) === true}
                                    onChange={(e) => props.onToggleSlots?.([row.slot.id], e.target.checked)}
                                    title="Отметить место — сюда можно разнести аванс (двигатель придёт позже)"
                                  />
                                  <span style={{ color: 'var(--subtle)' }}>место {idx + 1}</span>
                                </label>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </CollapsibleSection>
                </div>
              ) : null}
              </>
            ) : null}
            {canEdit && addEngineOpen && (
              <div style={{ display: 'grid', gap: 8, marginTop: slotRows.length > 0 ? 8 : 0 }}>
                <EntityReferenceField
                  target="engine"
                  targetLabel="Двигатель"
                  value={null}
                  options={engineOptionsForSection}
                  placeholder="Найти двигатель по номеру или марке"
                  onChange={(engineId) => {
                    if (engineId && onAttachEngineToSection) void onAttachEngineToSection(engineId, sectionToken);
                    setAddEngineOpen(false);
                  }}
                />
                <div>
                  <Button variant="ghost" tone="neutral" size="sm" onClick={() => setAddEngineOpen(false)}>
                    Отмена
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

      </div>
    </SectionCard>
  );
}

export function ContractDetailsPage(props: {
  contractId: string;
  /** Право «Журнал действий» — открывает историю изменений этой карточки. */
  canViewAudit?: boolean;
  canEdit: boolean;
  canEditMasterData: boolean;
  canViewFiles: boolean;
  canUploadFiles: boolean;
  /** Для гарда резервирования при переносе двигателя между секциями. */
  currentUserId?: string;
  onClose: () => void;
  onOpenCounterparty: (counterpartyId: string) => void;
  onOpenEngine?: (engineId: string) => void | Promise<void>;
  onOpenPart?: (partId: string) => void;
  onOpenEngineBrand?: (engineBrandId: string) => void;
  registerCardCloseActions?: (actions: CardCloseActions | null) => void;
  requestClose?: () => void;
}) {
  const { confirm, pickChoice } = useConfirm();
  const [contract, setContract] = useState<ContractEntity | null>(null);
  const [status, setStatus] = useState<string>('');
  const [activeTab, setActiveTab] = useState<ContractCardTab>('contract');
  const [sections, setSections] = useState<ContractSections | null>(null);
  const [entityTypes, setEntityTypes] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [engineBrandOptions, setEngineBrandOptions] = useState<LinkOpt[]>([]);
  const [customerOptions, setCustomerOptions] = useState<CounterpartySearchOption[]>([]);
  const [partOptions, setPartOptions] = useState<LinkOpt[]>([]);
  const [allEngineOptions, setAllEngineOptions] = useState<LinkOpt[]>([]);
  // Марка по id для ЛЮБОГО двигателя системы: при привязке двигатель ещё не в
  // relatedEngines, а марка нужна, чтобы посадить его в слот своей марки.
  const engineBrandByIdRef = React.useRef<Map<string, string>>(new Map());
  const [relatedEngines, setRelatedEngines] = useState<EngineListItem[]>([]);
  // Каталог двигателей для прогресса (09.10.2026): `engines.list()` — тяжёлый IPC на
  // тысячи строк, а эффект ниже дёргался на каждый keystroke секций. Каталог грузим
  // редко, прогресс выводим из кэша; setState — только при смене состава, иначе
  // каждая печать заново будила бы эффект сверки слотов.
  const [enginesCache, setEnginesCache] = useState<EngineListItem[]>([]);
  const [executionParts, setExecutionParts] = useState<ContractExecutionPartRow[]>([]);
  // Платежи по двигателям (contract_payments) — отдельный от черновика контур: пишется
  // сразу (как привязка двигателей), не через save-on-close.
  const [contractPayments, setContractPayments] = useState<ContractPayments>(emptyContractPayments());
  const paymentsSyncKeyRef = useRef('');
  // Отбор двигателей в служебную записку (этап 4): локальный, не персистится.
  // Один набор галочек на два действия — разнести аванс и собрать служебную записку.
  // Ключ СЛОТА, а не двигателя: отмечать нужно и пустые слоты (деньги приходят раньше).
  const [slotSelection, setSlotSelection] = useState<ReadonlySet<string>>(new Set());
  const [defs, setDefs] = useState<AttributeDef[]>([]);
  const [contractProgress, setContractProgress] = useState<ContractExecutionProgressAggregate | null>(null);
  const [accountingForm, setAccountingForm] = useState<ContractAccountingForm>(EMPTY_ACCOUNTING_FORM);
  const [expandedBlocks, setExpandedBlocks] = useState<Record<string, boolean>>({
    contractParts: true,
  });
  const [addPositionOpen, setAddPositionOpen] = useState(false);
  /**
   * Подсказка в первой вкладке: привязка двигателя — здесь (промт КАРМАНА #1062).
   * Ставится кнопкой из сводки «Двигатели»: та ведёт сюда, а не привязывает сама.
   */
  const [attachLeadHint, setAttachLeadHint] = useState(false);
  /** Вид позиции в едином диалоге добавления: двигатель, деталь или изделие. */
  const [addPositionKind, setAddPositionKind] = useState<ContractPositionKind>('engine');
  const [positionStatus, setPositionStatus] = useState('');
  /** Складские документы по контракту — обратный след (промт КАРМАНА #877, п.10). */
  const [contractDocuments, setContractDocuments] = useState<WarehouseContractDocumentRow[]>([]);
  /** Позиции складской номенклатуры для вида «изделие» (сборочная единица, полуфабрикат). */
  const [assemblyPositions, setAssemblyPositions] = useState<Array<{ id: string; label: string }>>([]);
  const [engineAttachStatus, setEngineAttachStatus] = useState('');
  const [partsExecutionStatus, setPartsExecutionStatus] = useState('');
  const dirtyRef = useRef(false);
  const skipNextEngineAttachIdRef = useRef('');
  // Phase 3d: recovery-draft движок пилота. Снимок = локальный несохранённый стейт редактора
  // (sections/executionParts/accountingForm); привязки двигателей и файлы пишутся сразу.
  const draftTimerRef = useRef<number | null>(null);
  const draftRestoredRef = useRef(false);
  const { guardDraftWrite, clearDraftSafely } = useDraftWriteGuard();
  const DRAFT_CARD_TYPE = 'contract';

  type ContractDraftSnapshot = {
    sections: ContractSections | null;
    executionParts: ContractExecutionPartRow[];
    accountingForm: ContractAccountingForm;
  };

  function currentDraftSnapshot(): ContractDraftSnapshot {
    return { sections, executionParts, accountingForm };
  }

  function buildDraftTitle(s: ContractDraftSnapshot): string {
    const number = String(s.sections?.primary.number ?? '').trim();
    return `Контракт «${number || 'без номера'}»`;
  }

  async function saveDraftNow(s: ContractDraftSnapshot, kind: 'recovery' | 'explicit' = 'recovery') {
    if (!props.canEdit) return false;
    return guardDraftWrite(async () => {
      try {
        const r = await window.matrica.drafts.save({
          cardType: DRAFT_CARD_TYPE,
          cardId: props.contractId,
          kind,
          title: buildDraftTitle(s),
          payloadJson: JSON.stringify(s),
          baseUpdatedAt: null,
        });
        return Boolean(r?.ok);
      } catch {
        // autosave is best-effort — a write failure must never block editing
        return false;
      }
    });
  }

  async function clearDraft() {
    // Порядок снятия черновика — общий (`useDraftWriteGuard.clearDraftSafely`):
    // сессия чистая → таймер автосейва снят → дождались записей в полёте → сняли
    // черновик. Иначе поздний автосейв воскресит черновик, и он снова появится в
    // панели «Черновики» после сохранения карточки (инцидент 03.12.2026).
    await clearDraftSafely({
      markSessionClean: () => {
        dirtyRef.current = false;
      },
      cancelTimer: cancelPendingDraftSave,
      clear: () => window.matrica.drafts.clear({ cardType: DRAFT_CARD_TYPE, cardId: props.contractId }),
    });
  }

  function cancelPendingDraftSave() {
    if (draftTimerRef.current != null) {
      window.clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
  }

  function applyDraftSnapshot(s: Partial<ContractDraftSnapshot>) {
    if (s.sections && typeof s.sections === 'object') setSections(s.sections as ContractSections);
    if (Array.isArray(s.executionParts)) setExecutionParts(s.executionParts as ContractExecutionPartRow[]);
    if (s.accountingForm && typeof s.accountingForm === 'object') {
      setAccountingForm({ ...EMPTY_ACCOUNTING_FORM, ...(s.accountingForm as ContractAccountingForm) });
    }
  }

  const contractTypeId = useMemo(() => entityTypes.find((t) => String(t.code) === 'contract')?.id ?? '', [entityTypes]);
  // Deferred-create: pass the contract type as fallbackTypeId so the first write to a
  // not-yet-saved card materializes the row. For an existing contract it is ignored.
  // Ядро — серверной дверью (create-or-patch по id, deferred покрыт); остальное —
  // прежним EAV-путём (вложения, произвольные дефы).
  const setContractAttr = React.useCallback(
    async (code: string, value: unknown) => {
      const mapped = doorFieldFor(code, value);
      if (mapped) {
        const r = await saveContractFields({ [mapped[0]]: mapped[1] });
        if (!r.ok) return { ok: false as const, error: r.error };
        return { ok: true as const };
      }
      return window.matrica.admin.entities.setAttr(props.contractId, code, value, contractTypeId || undefined);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- saveContractFields/doorFieldFor are recreated every render; depending on them would recreate the callback (and its consumers) each render
    [props.contractId, contractTypeId],
  );

  /** Строгая строка → EAV-коды атрибутов: downstream карточки не трогаем. */
  function strictToAttrs(row: ContractStrictRow): Record<string, unknown> {
    const out: Record<string, unknown> = {
      number: row.number ?? null,
      internal_number: row.internal_number ?? null,
      date: row.signed_at ?? null,
      due_date: row.due_at ?? null,
      goz_name: row.goz_name ?? null,
      goz_igk: row.goz_igk ?? null,
      goz_separate_account: row.goz_separate_account ?? null,
      goz_separate_account_number: row.goz_separate_account_number ?? null,
      goz_separate_account_bank: row.goz_separate_account_bank ?? null,
      comment: row.comment ?? null,
      customer_id: row.customer_id ?? null,
    };
    for (const [code, raw] of [
      ['contract_sections', row.sections_json],
      [CONTRACT_EXECUTION_PARTS_ATTR_CODE, row.execution_parts_json],
    ] as const) {
      if (raw == null) continue;
      try {
        out[code] = JSON.parse(String(raw));
      } catch {
        // битый JSON зеркала — карточка покажет пусто, а не упадёт
      }
    }
    return out;
  }

  /** Код атрибута → поле двери. null = не ядро, пишется прежним EAV-путём. */
  function doorFieldFor(code: string, value: unknown): [string, unknown] | null {
    switch (code) {
      case 'number':
      case 'internal_number':
      case 'goz_name':
      case 'goz_igk':
      case 'goz_separate_account':
      case 'goz_separate_account_number':
      case 'goz_separate_account_bank':
      case 'comment':
      case 'customer_id':
        return [code, value];
      case 'date':
        return ['signed_at', value];
      case 'due_date':
        return ['due_at', value];
      case 'contract_sections':
        return ['sections_json', JSON.stringify(value ?? null)];
      default:
        if (code === CONTRACT_EXECUTION_PARTS_ATTR_CODE) return ['execution_parts_json', JSON.stringify(value ?? null)];
        return null;
    }
  }

  async function saveContractFields(fields: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> {
    const r = (await window.matrica.contracts.contract.save({ id: props.contractId, fields })) as {
      ok: boolean;
      row?: ContractStrictRow;
      error?: string;
    } | null;
    if (!r?.ok) return { ok: false, error: String((r as { error?: string } | null)?.error ?? 'unknown') };
    if (r.row) applyStrictContractRow(r.row, new Set(Object.keys(fields)));
    return { ok: true };
  }

  /**
   * Код атрибута → поле двери, чьей записью он приехал. Нужно, чтобы частичное
   * сохранение обновляло только свои срезы стейта.
   */
  function doorFieldForAttrCode(code: string): string | null {
    switch (code) {
      case 'number':
      case 'internal_number':
      case 'customer_id':
      case 'comment':
        return code;
      case 'date':
        return 'signed_at';
      case 'due_date':
        return 'due_at';
      case 'contract_sections':
        return 'sections_json';
      default:
        if (code.startsWith('goz_')) return code;
        if (code === CONTRACT_EXECUTION_PARTS_ATTR_CODE) return 'execution_parts_json';
        return null;
    }
  }

  /** Поля двери, обслуживающие вкладку «Бухгалтерия» (её ресид — только по ним). */
  const ACCOUNTING_DOOR_FIELDS: ReadonlySet<string> = new Set([
    'goz_name',
    'goz_igk',
    'goz_separate_account',
    'goz_separate_account_number',
    'goz_separate_account_bank',
    'comment',
  ]);

  /**
   * Применить ответ двери к стейту без перезагрузки (реплика уже write-through).
   * Только присланные поля: общий ресид всего стейта из строки затирал
   * несохранённые вкладки (баг 10.10.2026 — «Сохранить реквизиты ГОЗ» стирал
   * заполненное «Контракт и ДС» у новой карточки, и наоборот).
   */
  function applyStrictContractRow(row: ContractStrictRow, sent: ReadonlySet<string>) {
    const patch = strictToAttrs(row);
    const keep: Record<string, unknown> = {};
    for (const [code, value] of Object.entries(patch)) {
      const doorField = doorFieldForAttrCode(code);
      if (doorField && sent.has(doorField)) keep[code] = value;
    }
    // updatedAt бампим только когда ехала бухгалтерия: иначе эффект-ресид
    // accountingForm срабатывает на каждое сохранение секций и трёт
    // несохранённые реквизиты (симметричная половина того же бага).
    const bump = [...sent].some((k) => ACCOUNTING_DOOR_FIELDS.has(k));
    setContract((prev) => {
      if (!prev) return prev;
      return { ...prev, attributes: { ...prev.attributes, ...keep }, updatedAt: bump ? Date.now() : prev.updatedAt };
    });
    if (sent.has('sections_json') && keep.contract_sections !== undefined) {
      setSections(parseContractSections({ contract_sections: keep.contract_sections }));
    }
    if (sent.has('execution_parts_json') && keep[CONTRACT_EXECUTION_PARTS_ATTR_CODE] !== undefined) {
      setExecutionParts(
        parseContractExecutionParts({ [CONTRACT_EXECUTION_PARTS_ATTR_CODE]: keep[CONTRACT_EXECUTION_PARTS_ATTR_CODE] }),
      );
    }
  }

  async function loadContract(opts?: { keepUnsavedEdits?: boolean }) {
    try {
      setStatus('Загрузка…');
      const types = (await window.matrica.admin.entityTypes.list()) as Array<{ id: string; code: string; name: string }>;
      setEntityTypes(types);
      const contractType = types.find((t) => String(t.code) === 'contract') ?? null;
      if (!contractType?.id) {
        setContract(null);
        setSections(null);
        setStatus('Справочник «Контракты» не найден (contract).');
        return;
      }
      // fallbackTypeId: a not-yet-saved (deferred-create) contract has no row — synthesize an
      // empty card so it opens instead of throwing.
      const d = (await window.matrica.admin.entities.get(props.contractId, contractType.id)) as ContractEntity;
      // Ядро — из строгой реплики; если её нет (холодный pull / запись старого
      // клиента ещё не дозеркалена) — из EAV. Вложения и произвольные дефы из EAV.
      let attrs = d.attributes ?? {};
      try {
        const s = (await window.matrica.contracts.contract.get(props.contractId)) as {
          ok: boolean;
          row?: ContractStrictRow | null;
        } | null;
        if (s?.ok && s.row) attrs = { ...attrs, ...strictToAttrs(s.row) };
      } catch {
        // мост недоступен — остаёмся на EAV
      }
      const merged = { ...d, attributes: attrs };
      setContract(merged);
      // Частичная перезагрузка (вложения) поверх грязной карточки несохранённые
      // срезы не трогает; полный ресид — только чистой карточке и «Сбросу»
      // (он гасит dirty заранее). Без флага вело к потере введённого.
      const keepDirtyEdits = opts?.keepUnsavedEdits === true && dirtyRef.current;
      setSections(keepDirtyEdits && sections ? sections : parseContractSections(attrs));
      setExecutionParts(keepDirtyEdits ? executionParts : parseContractExecutionParts(attrs));
      setContractPayments(await readContractPayments(props.contractId));
      let defsList = (await window.matrica.admin.attributeDefs.listByEntityType(contractType.id)) as AttributeDef[];
      defsList = (await ensureAttributeDefs(contractType.id, CONTRACT_ACCOUNTING_FIELDS, defsList as AttributeDefRow[])) as AttributeDef[];
      setDefs(defsList);
      dirtyRef.current = false;
      setStatus('');
    } catch (e) {
      setStatus(`Ошибка: ${String(e)}`);
    }
  }

  async function loadEngineBrands() {
    try {
      const type = entityTypes.find((t) => String(t.code) === 'engine_brand') ?? null;
      if (!type?.id) {
        setEngineBrandOptions([]);
        return;
      }
      const rows = await window.matrica.admin.entities.listByEntityType(type.id);
      setEngineBrandOptions(mapEntityRowsToSearchOptions(rows, { fallbackToShortId: true }));
    } catch {
      setEngineBrandOptions([]);
    }
  }

  async function loadCustomers() {
    try {
      const type = entityTypes.find((t) => String(t.code) === 'customer') ?? null;
      if (!type?.id) {
        setCustomerOptions([]);
        return;
      }
      // Один источник со списком контрагентов (промт #146): поле выбора читает строгую
      // таблицу ПЛЮС легаси-EAV тем же мержем, что и список. Раньше поле читало только
      // EAV — и контрагент, чьи значения-атрибуты ещё не доехали до реплики, был в
      // подсказках без подписи (и ненаходим по названию), хотя в списке он был.
      setCustomerOptions(await loadCounterpartySearchOptions(String(type.id)));
    } catch {
      setCustomerOptions([]);
    }
  }

  async function loadParts() {
    try {
      const r = await listAllPartSpecs();
      if (!r?.ok || !r.parts) {
        setPartOptions([]);
        return;
      }
      setPartOptions(mapPartRowsToSearchOptions(r.parts as { id: string; name?: string; article?: string; templateName?: string }[]));
    } catch {
      setPartOptions([]);
    }
  }

  async function resolveRelatedContractIds(currentSections: ContractSections | null): Promise<Set<string>> {
    const relatedContractIds = new Set<string>([String(props.contractId)]);
    const relatedNumbers = collectProgressContractNumbers(currentSections);
    if (relatedNumbers.size === 0) return relatedContractIds;

    // Родственные договоры ищем по ОСНОВНОМУ номеру в строгой реплике — том же источнике,
    // что читает поле выбора договора. Раньше здесь был только EAV-справочник, и у строгого
    // договора без EAV-строки подпись пустая: состав двигателей договора зависел от того,
    // доехала ли EAV-копия, и на двух машинах карточка показывала разное (29.12.2026).
    const strictResult = (await window.matrica.contracts.contract.list().catch(() => null)) as
      | { ok?: boolean; rows?: unknown }
      | null;
    const strictRows =
      strictResult && strictResult.ok && Array.isArray(strictResult.rows)
        ? (strictResult.rows as Array<{ id?: string; number?: string | null }>)
        : [];
    if (strictRows.length > 0) {
      for (const row of strictRows) {
        const id = row?.id ? String(row.id) : '';
        if (!id) continue;
        const numberKey = normalizeContractNumber(row?.number ?? '');
        if (numberKey && relatedNumbers.has(numberKey)) relatedContractIds.add(id);
      }
      return relatedContractIds;
    }

    // Запасной путь — легаси-EAV (клиент без реплики строгой таблицы).
    const contractTypeId = entityTypes.find((t) => String(t.code) === 'contract')?.id ?? '';
    if (!contractTypeId) return relatedContractIds;
    const contractRows = await window.matrica.admin.entities.listByEntityType(contractTypeId).catch(() => []);
    if (!Array.isArray(contractRows)) return relatedContractIds;

    for (const row of contractRows as Array<{ id?: string; displayName?: string }>) {
      const id = row?.id ? String(row.id) : '';
      if (!id) continue;
      const numberKey = normalizeContractNumber(row?.displayName ?? '');
      if (numberKey && relatedNumbers.has(numberKey)) relatedContractIds.add(id);
    }
    return relatedContractIds;
  }

  // Свежесть каталога двигателей: сравниваем не только состав, но и СОДЕРЖИМОЕ строк.
  // Раньше сравнение шло по id — и правка марки (или номера) на двигателе не доезжала до
  // открытой карточки контракта: список «не изменился» (те же id), и контракт продолжал
  // показывать старую марку (владелец 13.11.2026: «в контракте марка не обновилась»).
  const engineSignature = (e: EngineListItem) =>
    [
      e.id,
      e.engineNumber ?? '',
      e.engineBrand ?? '',
      e.engineBrandId ?? '',
      e.contractSectionNumber ?? '',
      e.arrivalDate ?? '',
      e.lastActivityAt ?? '',
      e.updatedAt ?? 0,
    ].join('|');

  const sameEngines = (a: ReadonlyArray<EngineListItem>, b: ReadonlyArray<EngineListItem>) =>
    a.length === b.length && a.every((x, i) => engineSignature(x) === engineSignature(b[i]!));

  async function loadEnginesCatalog(): Promise<EngineListItem[]> {
    try {
      const engines = await window.matrica.engines.list();
      const next = Array.isArray(engines) ? engines : [];
      setEnginesCache((prev) => (sameEngines(prev, next) ? prev : next));
      return next;
    } catch {
      setEnginesCache([]);
      return [];
    }
  }

  // Свежий каталог + вывод: точки мутаций, рефреш, сброс. На keystroke — только refreshProgress.
  async function loadProgress() {
    const fresh = await loadEnginesCatalog();
    await refreshProgress(fresh);
  }

  async function refreshProgress(engines?: EngineListItem[]) {
    try {
      const catalog = engines ?? enginesCache;
      const relatedContractIds = await resolveRelatedContractIds(sections);
      const engineItems = catalog.filter((e) => relatedContractIds.has(String(e.contractId ?? '')));
      const sortedEngineItems = [...engineItems].sort((a, b) => {
        const byNumber = String(a.engineNumber ?? '').localeCompare(String(b.engineNumber ?? ''), 'ru');
        if (byNumber !== 0) return byNumber;
        return b.updatedAt - a.updatedAt;
      });
      setRelatedEngines((prev) => (sameEngines(prev, sortedEngineItems) ? prev : sortedEngineItems));
      engineBrandByIdRef.current = new Map(
        catalog.flatMap((e) =>
          e.engineBrandId ? [[String(e.id), String(e.engineBrandId)] as const] : [],
        ),
      );
      // Сортируем двигатели, а не готовые подписи: по алфавиту пометка «архивный заезд»
      // встала бы выше «свежего», а первым под пальцем должен быть свежий заезд.
      const engineOptionSource = [...catalog];
      engineOptionSource.sort(compareEngineOptions);
      const engineOpts = engineOptionSource.map((engine) => ({
        id: engine.id,
        label: engineOptionLabel(engine),
      }));
      // Подписи опций движка тоже живые: марка в подписи меняется вместе с маркой на карточке.
      setAllEngineOptions((prev) =>
        prev.length === engineOpts.length && prev.every((x, i) => x.id === engineOpts[i]?.id && x.label === engineOpts[i]?.label)
          ? prev
          : engineOpts,
      );
      const aggregate = aggregateContractExecutionProgress({
        sections,
        engineItems: sortedEngineItems,
        executionParts,
      });
      setContractProgress((prev) => (JSON.stringify(prev) === JSON.stringify(aggregate) ? prev : aggregate));
    } catch {
      setContractProgress(null);
      setRelatedEngines([]);
      setAllEngineOptions([]);
    }
  }

  useEffect(() => {
    void loadContract();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loadContract is recreated every render; the load is intentionally keyed to contractId only, re-running per render would refetch in a loop (loadContract sets state it reads)
  }, [props.contractId]);

  // Промт КАРМАНА #877, п.10: обратный след — складские документы по этому контракту.
  useEffect(() => {
    void loadContractDocuments();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loadContractDocuments recreated per render; load keyed to contractId only
  }, [props.contractId]);

  useEffect(() => {
    if (entityTypes.length === 0) return;
    void loadEngineBrands();
    void loadCustomers();
    void loadParts();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loadCustomers/loadEngineBrands are recreated every render; directories are intentionally refetched only when entityTypes first arrive, not on every entityTypes identity change
  }, [entityTypes.length]);

  useEffect(() => {
    void loadEnginesCatalog();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- каталог редко: на keystroke вывод идёт из кэша через эффект ниже
  }, [contract?.id, entityTypes.length]);

  useEffect(() => {
    if (contract) void refreshProgress();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- вывод из кэша без engines.list; refreshProgress пересоздаётся каждый рендер, в депах только данные
  }, [contract?.id, contract?.updatedAt, sections, executionParts, enginesCache, entityTypes.length]);

  useEffect(() => {
    if (!contract) {
      setAccountingForm(EMPTY_ACCOUNTING_FORM);
      return;
    }
    // Перезагрузка поверх несохранённых правок запрещена: иначе частичное
    // сохранение одной вкладки затирало введённое в другой (баг 10.10.2026).
    // «Сброс» гасит dirty заранее и проходит; черновик применяется ниже.
    if (dirtyRef.current) return;
    setAccountingForm(buildAccountingForm(contract.attributes ?? {}));
    // Phase 3d: несохранённый снимок (крах / «оставить черновик») побеждает committed-копию.
    // Один раз на маунт (draftRestoredRef) — «Сброс» перезагружает committed. Восстановление
    // именно здесь: этот эффект — последний, кто заполняет стейт из contract, и иначе
    // перетёр бы применённый снимок.
    if (props.canEdit && !draftRestoredRef.current) {
      void (async () => {
        try {
          const d = await window.matrica.drafts.get({ cardType: DRAFT_CARD_TYPE, cardId: props.contractId });
          if (d.ok && d.draft?.payloadJson) {
            applyDraftSnapshot(JSON.parse(d.draft.payloadJson) as Partial<ContractDraftSnapshot>);
            dirtyRef.current = true;
            draftRestoredRef.current = true;
          }
        } catch {
          // битый/отсутствующий черновик → остаёмся на committed-копии
        }
      })();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- state is seeded only when contract id/version changes; depending on the contract object or the render-scoped applyDraftSnapshot would re-seed on every reload and clobber user edits
  }, [contract?.id, contract?.updatedAt]);

  // Phase 3d: debounced recovery-автосейв (~1.5с после последней правки, пока карточка dirty).
  useEffect(() => {
    if (!props.canEdit || !dirtyRef.current) return;
    const snapshot = currentDraftSnapshot();
    const timer = window.setTimeout(() => {
      void saveDraftNow(snapshot);
    }, 1500);
    draftTimerRef.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (draftTimerRef.current === timer) draftTimerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- debounce is keyed to the edited form state; currentDraftSnapshot/saveDraftNow are recreated every render and adding them would reset the 1.5s timer on every render
  }, [sections, executionParts, accountingForm, props.canEdit]);

  useLiveDataRefresh(
    async () => {
      if (dirtyRef.current) return;
      await loadContract();
      await loadProgress();
    },
    { intervalMs: 20000, domains: ['contracts', 'directories', 'engines', 'drafts'] },
  );

  useEffect(() => {
    if (!props.registerCardCloseActions) return;
    props.registerCardCloseActions({
      isDirty: () => dirtyRef.current,
      saveAndClose: async () => {
        if (!(await saveAllAndClose())) throw new Error('сохранение не удалось — панель оставлена открытой');
      },
      reset: async () => {
        // dirty гасим ДО перезагрузки: иначе guard эффекта сочтёт сброс
        // «несохранёнными правками» и ресид не произойдёт. Черновик чистим,
        // чтобы следующий маунт не восстановил сброшенное поверх коммита.
        dirtyRef.current = false;
        await clearDraft();
        await loadContract();
        await loadProgress();
      },
      closeWithoutSave: () => {
        dirtyRef.current = false;
        void clearDraft();
      },
      keepDraft: async () => {
        cancelPendingDraftSave();
        if (props.canEdit) await saveDraftNow(currentDraftSnapshot());
        dirtyRef.current = false;
      },
      copyToNew: async () => {
        if (!sections) return;
        const copied = { ...sections, primary: { ...sections.primary, number: `${sections.primary.number ?? ''} (копия)` } };
        const r = (await window.matrica.contracts.contract.create({
          fields: {
            sections_json: JSON.stringify(copied),
            execution_parts_json: JSON.stringify(normalizeContractExecutionParts(executionParts)),
            number: `${sections.primary.number ?? ''} (копия)`,
          },
        })) as { ok: boolean; error?: string } | null;
        if (!r?.ok) setStatus(`Ошибка: ${(r as { error?: string } | null)?.error ?? 'unknown'}`);
      },
    });
    return () => { props.registerCardCloseActions?.(null); };
    // accountingForm в deps: keepDraft/saveAndClose читают его из замыкания — без него
    // зарегистрированные actions видели бы устаревшие реквизиты ГОЗ.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the registered closures capture render-scoped helpers (saveAllAndClose, saveDraftNow, ...) recreated every render; adding them would re-register on every render, deps list the actual data the actions must see fresh
  }, [sections, executionParts, accountingForm, entityTypes, props.registerCardCloseActions]);

  async function createMasterDataItem(typeCode: string, label: string): Promise<string | null> {
    if (!props.canEditMasterData) return null;
    if (typeCode === 'part') {
      const created = await window.matrica.warehouse.nomenclatureDirectoryPartCreate({ name: label });
      if (!created?.ok || !created?.part?.id) {
        throw new Error(!created?.ok && created ? created.error : 'Не удалось создать деталь');
      }
      invalidateListAllPartSpecsCache();
      await loadParts();
      return created.part.id;
    }
    if (typeCode === 'customer') {
      const created = (await window.matrica.contracts.counterparty.create({ fields: { name: label } })) as {
        ok: boolean;
        row?: { id: string };
        error?: string;
      } | null;
      if (!created?.ok || !created?.row?.id) {
        throw new Error(String((created as { error?: string } | null)?.error ?? 'Не удалось создать контрагента'));
      }
      await loadCustomers();
      return String(created.row.id);
    }
    const typeId = entityTypes.find((t) => String(t.code) === typeCode)?.id ?? null;
    if (!typeId) throw new Error(`Не найден справочник ${typeCode}`);
    const created = await window.matrica.admin.entities.create(typeId);
    if (!created?.ok || !created?.id) {
      throw new Error(!created?.ok && created ? created.error : 'Не удалось создать элемент');
    }
    const attrByType: Record<string, string> = { engine_brand: 'name', customer: 'name' };
    const attr = attrByType[typeCode] ?? 'name';
    await window.matrica.admin.entities.setAttr(created.id, attr, label);
    await loadEngineBrands();
    await loadCustomers();
    return created.id;
  }

  async function quickCreateMasterDataItem(request: QuickCreateRequest): Promise<QuickCreateResult | null> {
    if (request.target === 'part') {
      const article = request.fields?.article == null ? '' : String(request.fields.article).trim();
      const created = await window.matrica.warehouse.nomenclatureDirectoryPartCreate({
        name: request.label,
        code: article || null,
      });
      if (!created?.ok || !created.part?.id) throw new Error(!created?.ok && created ? created.error : 'Не удалось создать деталь');
      invalidateListAllPartSpecsCache();
      await loadParts();
      return { id: created.part.id, label: request.label, existing: false };
    }
    const result = await quickCreateEntity(request);
    if (result) {
      await loadEngineBrands();
      await loadCustomers();
    }
    return result;
  }

  async function saveSections(): Promise<boolean> {
    if (!props.canEdit || !sections) return true;
    // Номер договора больше не служит ключом привязки (ключ — стабильный `primary`),
    // поэтому здесь ничего не рвётся. Но компьютеры со СТАРОЙ версией программы всё ещё
    // считают ключом сам номер, и до их обновления смена номера спрячет от них двигатели
    // и платежи этой секции — про это оператора и предупреждаем, с точными числами.
    const committedNumber = String(parseContractSections(contract?.attributes ?? {}).primary.number ?? '').trim();
    const nextNumber = String(sections.primary.number ?? '').trim();
    if (committedNumber && nextNumber !== committedNumber) {
      const primarySlots = (contractPayments?.slots ?? []).filter(
        (slot) => canonicalContractSectionKey(slot.sectionKey) === PRIMARY_CONTRACT_SECTION_KEY,
      );
      const paidKop = primarySlots.reduce((sum, slot) => sum + slotTotals(slot).paidKop, 0);
      const enginesCount = relatedEngines.filter(
        (e) => canonicalContractSectionKey(e.contractSectionNumber) === PRIMARY_CONTRACT_SECTION_KEY,
      ).length;
      const ok = await confirm({
        title: 'Сменить номер договора?',
        detail:
          `Номер «${committedNumber}» → «${nextNumber}». К основному договору привязано двигателей: ${enginesCount}, ` +
          `оплачено по ним: ${formatKopMoney(paidKop)}. На этом компьютере связи сохранятся, но на компьютерах, ` +
          'где программа ещё не обновилась, эти двигатели и платежи временно не будут видны в карточке контракта.',
        confirmLabel: 'Сменить номер',
      });
      if (!ok) return false;
    }
    try {
      setStatus('Сохранение…');
      const normalizedSections: ContractSections = {
        ...sections,
        addons: sections.addons.map((addon) => ({ ...addon, number: sections.primary.number })),
      };
      const legacy = contractSectionsToLegacy(normalizedSections);
      // Один патч в дверь вместо семи setAttr: секции, детали исполнения и
      // legacy-зеркала уезжают атомарно (раньше обрыв между записями оставлял
      // карточку в полусостоянии). EAV-след пишет сама дверь.
      const r = await saveContractFields({
        sections_json: JSON.stringify(normalizedSections),
        execution_parts_json: JSON.stringify(normalizeContractExecutionParts(executionParts)),
        number: legacy.number,
        internal_number: legacy.internal_number,
        signed_at: legacy.date,
        due_at: legacy.due_date,
        customer_id: normalizedSections.primary.customerId ?? null,
      });
      if (!r.ok) {
        setStatus(`Ошибка: ${r.error}`);
        return false;
      }
      setStatus('Сохранено');
      setTimeout(() => setStatus(''), 1200);
      return true;
    } catch (e) {
      setStatus(`Ошибка: ${String(e)}`);
      return false;
    }
  }

  /**
   * Подпись секции для оператора. Ключ (`primary`) — служебный, в документы и списки
   * идёт номер договора; у ДС ключ и подпись совпадают.
   */
  const sectionLabelOf = useCallback(
    (raw: string | null | undefined): string => {
      const key = canonicalContractSectionKey(raw);
      if (!key) return '';
      if (key !== PRIMARY_CONTRACT_SECTION_KEY) return key;
      return String(sections?.primary.number ?? '').trim() || 'Основной договор';
    },
    [sections],
  );

  /**
   * Подпись раздела для предпросмотра раскладки. Основной договор здесь называем
   * словами, а не его номером: в колонке «Куда» номер договора читался бы как имя
   * секции, в которую едет двигатель.
   */
  const sectionLabelForPreview = useCallback(
    (raw: string | null | undefined): string => {
      const key = canonicalContractSectionKey(raw);
      if (!key) return '';
      return key === PRIMARY_CONTRACT_SECTION_KEY ? 'основной договор' : key;
    },
    [],
  );

  /** Токены секций контракта в порядке предпочтения: основной договор, затем ДС. */
  const sectionKeys = useMemo(() => {
    const committed = parseContractSections(contract?.attributes ?? {});
    return [
      PRIMARY_CONTRACT_SECTION_KEY,
      ...committed.addons.map((addon) => contractSectionAddonToken(addon.seq)),
    ];
  }, [contract]);

  /**
   * Опции переноса двигателя между секциями — по КОММИТНЫМ секциям (несохранённое ДС
   * ещё не существует для других компьютеров, переносить в него рано).
   */
  const sectionMoveOptions = useMemo<SearchSelectOption[]>(() => {
    const committed = parseContractSections(contract?.attributes ?? {});
    return buildContractSectionOptions(committed).map((o) => ({ id: o.id, label: o.label }));
  }, [contract]);

  /**
   * Посадить двигатель в слот ЕГО марки и вернуть выбранную секцию.
   *
   * Оператор выбирает двигатель, а не слот: слот определяется маркой из карточки
   * двигателя. Если плановых мест под эту марку не осталось — спрашиваем явно, потому
   * что «сверх плана» это либо ошибка марки в карточке, либо недобитый план контракта,
   * и решать за оператора нельзя.
   */
  async function placeEngineIntoSlot(
    engineId: string,
    preferredSectionKey?: string,
    opts?: { strict?: boolean },
  ): Promise<{ sectionKey: string; overPlan: boolean } | null> {
    const engineBrandId = engineBrandByIdRef.current.get(engineId);
    const strict = opts?.strict === true;
    const preview = planSlotForEngine({
      cp: await readContractPayments(props.contractId),
      sectionKeys,
      ...(engineBrandId ? { engineBrandId } : {}),
      ...(preferredSectionKey ? { preferredSectionKey } : {}),
      ...(strict ? { strict: true } : {}),
    });
    if (preview.overPlan) {
      const brandLabel = engineBrandId
        ? engineBrandOptions.find((o) => o.id === engineBrandId)?.label ?? 'этой марки'
        : 'без указанной марки';
      const ok = await confirm({
        title: 'Нет свободного места под эту марку',
        detail:
          `В контракте не осталось плановых мест под марку «${brandLabel}». ` +
          'Двигатель можно добавить сверх плана — тогда проверьте план контракта или марку в карточке двигателя.',
        confirmLabel: 'Добавить сверх плана',
        confirmTone: 'warn',
      });
      if (!ok) return null;
    }
    let placed: { sectionKey: string; overPlan: boolean } | null = null;
    const r = await mutateContractPayments(
      props.contractId,
      (current) => {
        const placement = planSlotForEngine({
          cp: current,
          sectionKeys,
          ...(engineBrandId ? { engineBrandId } : {}),
          ...(preferredSectionKey ? { preferredSectionKey } : {}),
          ...(strict ? { strict: true } : {}),
        });
        placed = { sectionKey: placement.sectionKey, overPlan: placement.overPlan };
        return attachEngineToSlot(current, placement, engineId, () => crypto.randomUUID(), engineBrandId);
      },
      contractTypeId || undefined,
    );
    if (!r.ok) {
      setEngineAttachStatus(`Ошибка: ${r.error}`);
      return null;
    }
    setContractPayments(r.next);
    return placed;
  }

  async function attachEngineToContract(engineId: string) {
    const normalizedId = String(engineId ?? '').trim();
    if (!normalizedId) return;
    if (relatedEngines.some((engine) => engine.id === normalizedId)) {
      setEngineAttachStatus('Этот двигатель уже прикреплен к контракту.');
      setAddPositionOpen(false);
      return;
    }
    // Промт КАРМАНА #877, п.4: гейт «двигатель уже в другом контракте». Раньше проверялось
    // только, что двигатель НЕ в этом контракте, а список движков брался из всего каталога —
    // и двигатель из чужого договора молча переезжал в этот. Перенос между договорами —
    // осознанное отдельное действие, а не побочный эффект привязки.
    const catalogEngine = enginesCache.find((engine) => String(engine.id) === normalizedId);
    const otherContractId = String(catalogEngine?.contractId ?? '').trim();
    if (otherContractId && otherContractId !== String(props.contractId)) {
      setEngineAttachStatus('Этот двигатель уже заведён в другом договоре — добавьте его там или перенесите отдельной командой.');
      setAddPositionOpen(false);
      return;
    }
    await attachEngineToSection(normalizedId, '');
    setAddPositionOpen(false);
  }

  /**
   * Привязка существующего двигателя (из карточки контракта). Пишет contract_id,
   * contract_section_number выбранной секции и сажает двигатель в слот его марки.
   *
   * Раньше «Добавить двигатель» общего блока ставил ТОЛЬКО contract_id — такой двигатель
   * не попадал ни в одну секцию и не получал слот никогда.
   */
  async function attachEngineToSection(engineId: string, sectionToken: string) {
    const normalizedId = String(engineId ?? '').trim();
    if (!normalizedId) return;
    const token = String(sectionToken ?? '').trim();
    try {
      setEngineAttachStatus('Привязка двигателя…');
      const placed = await placeEngineIntoSlot(normalizedId, token || undefined);
      if (!placed) {
        setEngineAttachStatus('');
        return;
      }
      // E4: привязка пишется strict-путём (реплика + push), setAttr для полей
      // карточки закрыт в E3b.
      const cardApi = (
        window as unknown as {
          matrica?: { engines?: { card?: { save?: (a: unknown) => Promise<unknown> } } };
        }
      ).matrica;
      const saved = (await cardApi?.engines?.card?.save?.({
        id: normalizedId,
        fields: {
          contract_id: props.contractId,
          ...(placed.sectionKey ? { contract_section_number: placed.sectionKey } : {}),
        },
      })) as { ok?: boolean; error?: string } | null;
      if (!saved?.ok) {
        setEngineAttachStatus(`Ошибка: ${String(saved?.error ?? 'неизвестно')}`);
        return;
      }
      await loadProgress();
      setEngineAttachStatus(
        placed.overPlan ? '⚠ Двигатель добавлен СВЕРХ плана — проверьте план контракта или марку.' : 'Двигатель привязан.',
      );
      setTimeout(() => setEngineAttachStatus(''), placed.overPlan ? 6000 : 1500);
    } catch (e) {
      setEngineAttachStatus(`Ошибка: ${String(e)}`);
    }
  }

  /**
   * Перенос двигателя в другую секцию из строки карточки контракта. В отличие от
   * привязки выбор секции здесь ЯВНЫЙ, поэтому planSlotForEngine работает в strict-режиме:
   * никакого fallback в соседние секции — свободный слот марки в целевой, иначе over-plan
   * там же (после подтверждения). Деньги за двигателем не едут — остаются на старом слоте.
   */
  /**
   * Примечание по двигателю из сводки оплаты. Пишется тем же полем `engine_note`, что и
   * в карточке двигателя, и той же дверью `engines:card:save` — одна запись, одно место.
   */
  async function saveEngineNote(engineId: string, note: string) {
    const normalizedId = String(engineId ?? '').trim();
    if (!normalizedId) return;
    const cardApi = (
      window as unknown as {
        matrica?: { engines?: { card?: { save?: (a: unknown) => Promise<unknown> } } };
      }
    ).matrica;
    const saved = (await cardApi?.engines?.card?.save?.({
      id: normalizedId,
      fields: { engine_note: note },
    })) as { ok?: boolean; error?: string } | null;
    if (!saved?.ok) {
      setBulkReport(`Ошибка сохранения примечания: ${String(saved?.error ?? 'неизвестно')}`);
      return;
    }
    await loadProgress();
  }

  async function moveEngineToSection(engineId: string, targetToken: string) {

    const normalizedId = String(engineId ?? '').trim();
    const target = String(targetToken ?? '').trim();
    if (!normalizedId || !target) return;
    const engine = relatedEngines.find((e) => e.id === normalizedId);
    if (canonicalContractSectionKey(engine?.contractSectionNumber) === target) return;
    try {
      setEngineAttachStatus('Перенос двигателя…');
      const oldSlot = findSlotForEngine(contractPayments, normalizedId);
      const hadMoney = (oldSlot?.payments ?? []).some((p) => p.kind !== 'contract_price');
      const placed = await placeEngineIntoSlot(normalizedId, target, { strict: true });
      if (!placed) {
        setEngineAttachStatus('');
        return;
      }
      // E4: перенос пишется strict-путём (реплика + push), setAttr для полей
      // карточки закрыт в E3b.
      const cardApi = (
        window as unknown as {
          matrica?: { engines?: { card?: { save?: (a: unknown) => Promise<unknown> } } };
        }
      ).matrica;
      // Промт КАРМАНА #877, п.4: перенос НЕ забирает двигатель из чужого договора.
      // Раньше move дописывал contract_id сам, и двигатель из другого контракта молча
      // становился этим. Между договорами — отдельная осознанная команда.
      if (String(engine?.contractId ?? '') !== String(props.contractId) && String(engine?.contractId ?? '').trim()) {
        setEngineAttachStatus('Двигатель заведён в другом договоре — перенос между договорами отдельной командой.');
        setTimeout(() => setEngineAttachStatus(''), 6000);
        return;
      }
      const moveFields: Record<string, unknown> = { contract_section_number: placed.sectionKey };
      const moved = (await cardApi?.engines?.card?.save?.({
        id: normalizedId,
        fields: moveFields,
      })) as { ok?: boolean; error?: string } | null;
      if (!moved?.ok) {
        setEngineAttachStatus(`Ошибка: ${String(moved?.error ?? 'неизвестно')}`);
        return;
      }
      await loadProgress();
      const message = [
        placed.overPlan
          ? `⚠ Двигатель перенесён в «${sectionLabelOf(placed.sectionKey)}» СВЕРХ плана — проверьте план контракта или марку.`
          : `Двигатель перенесён в «${sectionLabelOf(placed.sectionKey)}».`,
        ...(hadMoney ? ['Платежи остаются на прежнем слоте.'] : []),
      ].join(' ');
      setEngineAttachStatus(message);
      setTimeout(() => setEngineAttachStatus(''), placed.overPlan || hadMoney ? 6000 : 1500);
    } catch (e) {
      setEngineAttachStatus(`Ошибка: ${String(e)}`);
    }
  }

  /**
   * Снять привязку двигателя к договору (промт КАРМАНА #1062, п.4–6).
   *
   * Правила:
   * — снимать можно только двигатель, заведённый в ЭТОМ договоре (гейт на чужой);
   * — место освобождается, деньги на нём остаются («деньги без двигателя»);
   * — удаление места — только по явному выбору оператора и только после подтверждения;
   * — след не стирается: примечание в карточке двигателя и строка в журнале действий.
   */
  async function detachEngineFromContract(engineId: string) {
    const normalizedId = String(engineId ?? '').trim();
    if (!normalizedId) return;
    const engine = relatedEngines.find((e) => e.id === normalizedId);
    // Гейт на чужой двигатель: из карточки одного договора нельзя снять привязку
    // двигателя, заведённого в другом (промт КАРМАНА #1062, п.6).
    if (!engine || String(engine.contractId ?? '') !== String(props.contractId)) {
      setEngineAttachStatus('Этот двигатель заведён в другом договоре — снимать привязку нужно там, где он заведён.');
      setTimeout(() => setEngineAttachStatus(''), 6000);
      return;
    }
    const slot = findSlotForEngine(contractPayments, normalizedId);
    const moneyKop = (slot?.payments ?? [])
      .filter((p) => p.kind !== 'contract_price')
      .reduce((sum, p) => sum + (Number(p.amountKop) || 0), 0);
    const moneyText = moneyKop > 0 ? `${formatKopMoney(moneyKop)} ₽` : 'денег нет';
    const contractNumber = String(sections?.primary.number ?? '').trim() || 'без номера';
    const sectionKey = canonicalContractSectionKey(engine.contractSectionNumber);
    const sectionText = sectionLabelOf(sectionKey) || 'без раздела';
    const engineText = engine.engineNumber || normalizedId;

    const choice = await pickChoice({
      title: 'Отвязать двигатель от договора?',
      detail: [
        `Двигатель «${engineText}» (${sectionText}).`,
        'Место освободится. Деньги, аванс и платежи по нему останутся на месте — «деньги без двигателя».',
        `На месте сейчас: ${moneyText}.`,
        'В карточке двигателя договор и раздел будут сняты; след останется в примечании и в журнале действий.',
      ].join('\n'),
      choices: [
        { id: 'keep', label: 'Отвязать, место оставить' },
        {
          id: 'remove',
          label: moneyKop > 0 ? `Отвязать и удалить место с деньгами (${moneyText})` : 'Отвязать и удалить место',
        },
      ],
    });
    if (!choice) return;
    const removePlace = choice === 'remove';
    if (removePlace) {
      const ok = await confirm({
        title: 'Удалить место вместе с деньгами?',
        detail: [
          'Место и все платежи на нём будут удалены безвозвратно.',
          `На месте сейчас: ${moneyText}.`,
          'Двигатель останется в каталоге, но без договора и раздела.',
        ].join('\n'),
        confirmLabel: 'Удалить место и деньги',
        confirmTone: 'danger',
      });
      if (!ok) return;
    }
    try {
      setEngineAttachStatus('Снимаем привязку…');
      // 1. Карточка двигателя: договор и раздел сняты (null = «значения нет» —
      //    пустая строка здесь была бы невалидным uuid на сервере), след — в примечании.
      const cardApi = (
        window as unknown as {
          matrica?: { engines?: { card?: { save?: (a: unknown) => Promise<unknown> } } };
        }
      ).matrica;
      const note = [
        String(engine.engineNote ?? '').trim(),
        `Отвязан от договора №${contractNumber} (${sectionText}).`,
      ]
        .filter(Boolean)
        .join('\n');
      const saved = (await cardApi?.engines?.card?.save?.({
        id: normalizedId,
        fields: { contract_id: null, contract_section_number: null, engine_note: note },
      })) as { ok?: boolean; error?: string } | null;
      if (!saved?.ok) {
        setEngineAttachStatus(`Ошибка: ${String(saved?.error ?? 'неизвестно')}`);
        return;
      }
      // 1a. E5 (D-281): EAV-запись карточки двигателя закрыта; отвязка и примечание
      //     ушли одним строгим сохранением карточки выше (contract_id/section/note).
      // 2. Каталог перечитываем ДО правки мест: снятый двигатель должен уйти из
      //    договора, иначе сверка плана успеет вернуть его в слот.
      await loadProgress();
      // 3. Место: слот освобождается, деньги на нём остаются (доменное правило).
      await mutatePayments((current) => detachEngineFromSlot(current, normalizedId, { removePlace }).payments);
      // 4. След в журнале действий: отвязка не должна стирать след.
      await window.matrica.audit
        .add({
          action: 'ui.contract.engine_detach',
          entityId: normalizedId,
          tableName: 'entities',
          payload: {
            contractId: props.contractId,
            contractNumber,
            sectionKey,
            moneyLeftKop: moneyKop,
            placeRemoved: removePlace,
          },
        })
        .catch(() => null);
      setEngineAttachStatus(
        removePlace
          ? `Двигатель «${engineText}» отвязан от договора, место удалено вместе с деньгами.`
          : `Двигатель «${engineText}» отвязан от договора. Место свободно, деньги на месте${
              moneyKop > 0 ? ` (${moneyText})` : ''
            }.`,
      );
      setTimeout(() => setEngineAttachStatus(''), 6000);
    } catch (e) {
      setEngineAttachStatus(`Ошибка: ${String(e)}`);
    }
  }

  // --- Платежи (contract_payments): сверка слотов с планом + запись изменений. ---

  /**
   * Любая правка платежей — через пере-чтение (см. utils/contractPaymentsStore.ts).
   * Писать сюда весь атрибут из React-стейта нельзя: вкладка «Платежи» карточки двигателя
   * пишет в тот же JSON, и стейт карточки контракта устаревает молча.
   */
  async function mutatePayments(mutate: (current: ContractPayments) => ContractPayments) {
    const r = await mutateContractPayments(props.contractId, mutate, contractTypeId || undefined);
    if (!r.ok) {
      setStatus(`Ошибка сохранения платежей: ${r.error}`);
      return;
    }
    setContractPayments(r.next);
  }

  // Сверка слотов с КОММИТНЫМ планом (attributes.contract_sections, не редактируемым
  // стейтом — иначе несохранённые правки qty плодили бы слоты). Идемпотентна; пишем
  // только при реальном diff. Ключ-гард: один прогон на (контракт, версия, состав двигателей).
  useEffect(() => {
    if (!contract) return;
    const committedSections = parseContractSections(contract.attributes ?? {});
    const planned = plannedSectionsOf(committedSections);
    const attached: AttachedEngineRef[] = relatedEngines
      .filter((e) => canonicalContractSectionKey(e.contractSectionNumber))
      .map((e) => ({
        engineId: e.id,
        sectionKey: canonicalContractSectionKey(e.contractSectionNumber),
        ...(e.engineBrandId ? { engineBrandId: e.engineBrandId } : {}),
      }));
    const syncKey = `${contract.id}:${contract.updatedAt}:${attached.map((a) => `${a.engineId}@${a.sectionKey}`).sort().join(',')}`;
    if (paymentsSyncKeyRef.current === syncKey) return;
    paymentsSyncKeyRef.current = syncKey;
    // База сверки — свежепрочитанное strict-состояние, а не EAV-атрибут: EAV-копия
    // платежей отстаёт от strict-правок (зеркала strict→EAV нет).
    void readContractPayments(props.contractId).then((current) => {
      // Автоматическая сверка НЕ отвязывает двигателей, которых карточка не видит: «не
      // вижу» не значит «уехал», а две машины с разными снимками реплики иначе
      // переписывают одну строку слота попеременно (шторм 29.12.2026, клиент sapegin).
      // Отвязка — явное действие человека.
      const next = syncSlotsWithPlan(current, planned, attached, () => crypto.randomUUID(), { detachMissing: false });
      setContractPayments(next);
      // Сверка идемпотентна, поэтому её можно (и нужно) прогонять по свежепрочитанному
      // состоянию: mutateContractPayments сам увидит «ничего не изменилось» и не запишет.
      if (props.canEdit && JSON.stringify(next) !== JSON.stringify(current)) {
        void mutateContractPayments(
          props.contractId,
          (fresh) => syncSlotsWithPlan(fresh, planned, attached, () => crypto.randomUUID(), { detachMissing: false }),
          contractTypeId || undefined,
        ).then((r) => {
          if (!r.ok) setStatus(`Ошибка сохранения платежей: ${r.error}`);
          else setContractPayments(r.next);
        });
      }
    });
    // syncKey-гард выше делает лишние прогоны no-op — деп на пересоздаваемый contractTypeId безопасен.
  }, [contract, relatedEngines, props.canEdit, props.contractId, contractTypeId]);

  // Выбранные слоты по ВСЕМ секциям (для «Разнести аванс»): один набор галочек — одно
  // действие; фильтр против живых слотов отсеивает устаревшие id после сверки плана.
  const globalSelectedSlotIds = React.useMemo(() => {
    if (slotSelection.size === 0) return [] as string[];
    return contractPayments.slots.filter((s) => slotSelection.has(s.id)).map((s) => s.id);
  }, [contractPayments, slotSelection]);

  async function distributeToSlots(
    slotIds: readonly string[],
    amountKop: number,
    kind: PaymentKind,
    date: string,
    note: string,
  ) {
    if (slotIds.length === 0) return;
    await mutatePayments((current) =>
      distributeAmountToSlots(current, slotIds, amountKop, kind, date, () => crypto.randomUUID(), note),
    );
    // Сброс галочек: иначе повторный клик «Разнести» молча кладёт деньги на те же слоты.
    setSlotSelection(new Set());
  }

  /** Аванс по проценту от стоимости двигателя: 50% от суммы по отмеченным двигателям. */
  async function distributePercentToSelectedSlots(
    slotIds: readonly string[],
    percent: number,
    kind: PaymentKind,
    date: string,
    note: string,
  ) {
    if (slotIds.length === 0) return;
    await mutatePayments((current) =>
      distributePercentToSlots(current, slotIds, percent, kind, date, () => crypto.randomUUID(), note),
    );
    setSlotSelection(new Set());
  }

  async function removeSlotPayment(slotId: string, paymentId: string) {
    await mutatePayments((current) => removePayment(current, slotId, paymentId));
  }

  function toggleSlots(slotIds: readonly string[], checked: boolean) {
    setSlotSelection((prev) => {
      const next = new Set(prev);
      for (const id of slotIds) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  /** Двигатели отмеченных слотов — пустые слоты в записку не попадают, там нечего запускать. */
  const selectedMemoEngines = React.useMemo(() => {
    const engineIds = new Set(
      contractPayments.slots.filter((s) => slotSelection.has(s.id) && s.engineId).map((s) => s.engineId as string),
    );
    return relatedEngines.filter((e) => engineIds.has(e.id));
  }, [contractPayments, slotSelection, relatedEngines]);

  function printServiceMemo() {
    const today = todayIsoDate();
    const repairDays = effectiveRepairDays(sections);
    const selected = selectedMemoEngines;
    if (selected.length === 0) return;
    const customerName = sections?.primary.customerId
      ? customerOptions.find((o) => o.id === sections.primary.customerId)?.label ?? ''
      : '';
    const engines = selected.map((e) => {
      const slot = findSlotForEngine(contractPayments, e.id);
      const totals = slot ? slotTotals(slot) : null;
      const visual = paymentCountdownVisual(
        slot
          ? countdownStatus(slot, today, isEngineDoneForCountdown(e), {
              arrivalIso: toInputDate(e.arrivalDate ?? null),
              lastActivityIso: toInputDate(e.lastActivityAt ?? null),
              days: repairDays,
            })
          : { state: 'none' },
      );
      return {
        engineNumber: String(e.engineNumber ?? ''),
        brand: String(e.engineBrand ?? ''),
        sectionToken: sectionLabelOf(e.contractSectionNumber),
        paidLabel: totals && totals.paidKop > 0 ? formatKopMoney(totals.paidKop) : '—',
        countdownLabel: visual.label,
      };
    });
    openPrintPreview({
      title: 'Служебная записка',
      subtitle: `Контракт № ${String(sections?.primary.number ?? '').trim() || '—'} — запуск двигателей в ремонт`,
      sections: buildServiceMemoSections({
        contractNumber: String(sections?.primary.number ?? '').trim(),
        customerName,
        engines,
      }),
    });
  }

  /**
   * Строки формы «Авансы по договору»: по каким двигателям внесён аванс, сколько и когда.
   * Отмеченные галочками двигатели — если галочек нет, берём все, по которым аванс есть.
   */
  const advanceMemoRows = React.useMemo(() => {
    const engineById = new Map(relatedEngines.map((e) => [e.id, e] as const));
    const selectedIds = new Set(slotSelection);
    return contractPayments.slots
      .filter((slot) => (selectedIds.size > 0 ? selectedIds.has(slot.id) : slotTotals(slot).advanceKop > 0))
      .map((slot) => {
        const totals = slotTotals(slot);
        const engine = slot.engineId ? engineById.get(slot.engineId) : undefined;
        const brand = engine?.engineBrand
          ? String(engine.engineBrand)
          : engineBrandOptions.find((o) => o.id === slot.engineBrandId)?.label ?? '—';
        return {
          engineNumber: String(engine?.engineNumber ?? '—'),
          brand,
          sectionToken: sectionLabelOf(slot.sectionKey),
          advanceLabel: totals.advanceKop > 0 ? formatKopMoney(totals.advanceKop) : '—',
          advanceDateLabel: totals.firstAdvanceDate ? isoDateRu(totals.firstAdvanceDate) : '',
          priceLabel: totals.priceKop > 0 ? formatKopMoney(totals.priceKop) : '—',
          advanceKop: totals.advanceKop,
        };
      })
      .filter((row) => row.advanceKop > 0);
  }, [contractPayments, slotSelection, relatedEngines, engineBrandOptions, sectionLabelOf]);

  /** Печатная форма «Авансы по договору» — для директора: по каким двигателям аванс и когда. */
  function printAdvanceMemo() {
    const rows = advanceMemoRows;
    if (rows.length === 0) return;
    const contractNumber = String(sections?.primary.number ?? '').trim();
    const customerName = sections?.primary.customerId
      ? customerOptions.find((o) => o.id === sections.primary.customerId)?.label ?? ''
      : '';
    const totalKop = rows.reduce((sum, row) => sum + row.advanceKop, 0);
    openPrintPreview({
      title: 'Авансы по договору',
      subtitle: `Контракт № ${contractNumber || '—'}`,
      sections: buildAdvanceMemoSections({
        contractNumber,
        customerName,
        rows,
        totalLabel: formatKopMoney(totalKop),
      }),
    });
  }

  async function createAndOpenEngine(label: string): Promise<string | null> {
    if (!props.canEdit) return null;
    const nextLabel = String(label ?? '').trim();
    try {
      setEngineAttachStatus('Создание двигателя…');
      const created = await window.matrica.engines.create();
      if (!created?.id) return null;
      // E4: создание пишется strict-путём (реплика + push).
      const cardApi = (
        window as unknown as {
          matrica?: { engines?: { card?: { save?: (a: unknown) => Promise<unknown> } } };
        }
      ).matrica;
      const createdFields: Record<string, unknown> = { contract_id: props.contractId };
      if (nextLabel) createdFields.engine_number = nextLabel;
      const createdSaved = (await cardApi?.engines?.card?.save?.({
        id: created.id,
        fields: createdFields,
      })) as { ok?: boolean; error?: string } | null;
      if (!createdSaved?.ok) {
        setEngineAttachStatus(`Ошибка: ${String(createdSaved?.error ?? 'неизвестно')}`);
        return null;
      }
      await loadProgress();
      setAddPositionOpen(false);
      setEngineAttachStatus('Двигатель создан.');
      setTimeout(() => setEngineAttachStatus(''), 1500);
      skipNextEngineAttachIdRef.current = created.id;
      if (props.onOpenEngine) await props.onOpenEngine(created.id);
      return created.id;
    } catch (e) {
      setEngineAttachStatus(`Ошибка: ${String(e)}`);
      return null;
    }
  }

  function updateExecutionPart(idx: number, patch: Partial<ContractExecutionPartRow>) {
    dirtyRef.current = true;
    setExecutionParts((current) => current.map((row, rowIdx) => (rowIdx === idx ? { ...row, ...patch } : row)));
  }

  function removeExecutionPart(idx: number) {
    dirtyRef.current = true;
    setExecutionParts((current) => current.filter((_, rowIdx) => rowIdx !== idx));
  }

  // ПЕРЕСТАНОВКА СТРОК ИСПОЛНЕНИЯ — по общему киту (промт КАРМАНА #67).
  const executionPartsReorder = useListReorder({
    rows: executionParts,
    canReorder: props.canEdit,
    onReorder: (rows) => {
      dirtyRef.current = true;
      setExecutionParts(rows);
    },
  });

  function addExecutionPartRow(partId: string) {
    const normalizedId = String(partId ?? '').trim();
    if (!normalizedId) return;
    if (executionParts.some((row) => row.partId === normalizedId)) {
      setPartsExecutionStatus('Эта деталь уже есть в списке исполнения.');
      setAddPositionOpen(false);
      return;
    }
    dirtyRef.current = true;
    setExecutionParts((current) => [...current, { partId: normalizedId, plannedQty: 1, completedQty: 0 }]);
    setAddPositionOpen(false);
    setPartsExecutionStatus('Деталь добавлена.');
    setTimeout(() => setPartsExecutionStatus(''), 1500);
  }

  /**
   * Складские документы по контракту — обратный след в карточке (промт КАРМАНА #877, п.10).
   * Показываем и приходы, и списания: по контракту видно, что пришло и что ушло.
   */
  async function loadContractDocuments() {
    try {
      const res = await window.matrica.warehouse.contractDocumentsList(props.contractId);
      setContractDocuments(res?.ok ? res.rows : []);
    } catch {
      setContractDocuments([]);
    }
  }

  /**
   * Позиции складской номенклатуры вида «изделие»: сборочная единица и полуфабрикат
   * (вида «изделие» в проекте нет — владелец распустил его 29.06.2026).
   */
  async function loadAssemblyPositions() {
    try {
      const [assembly, semi] = await Promise.all([
        window.matrica.warehouse.nomenclatureList({ itemType: 'assembly', isActive: true, limit: 500 }),
        window.matrica.warehouse.nomenclatureList({ itemType: 'semi_product', isActive: true, limit: 500 }),
      ]);
      const rows = [...(assembly?.ok ? assembly.rows : []), ...(semi?.ok ? semi.rows : [])];
      setAssemblyPositions(
        rows.map((row) => ({
          id: String(row.id),
          label: `${String(row.name ?? '')}${row.code ? ` (${String(row.code)})` : ''}`,
        })),
      );
    } catch {
      setAssemblyPositions([]);
    }
  }

  /**
   * Добавление детали или изделия в контракт — приходом на склад по контракту
   * (промт КАРМАНА #877, п.5–7).
   *
   * Позиция приходит из складской номенклатуры: если детали из справочника деталей в
   * номенклатуре нет, складская карточка заводится на месте (сервер), и деталь после
   * этого есть и там, и там — расхождения не остаётся.
   */
  async function addPositionByReceipt(args: { partId?: string; nomenclatureId?: string; label: string }) {
    try {
      setPositionStatus('Приход на склад по контракту…');
      const resolved = await window.matrica.warehouse.contractPositionResolve({
        ...(args.partId ? { partId: args.partId } : {}),
        ...(args.nomenclatureId ? { nomenclatureId: args.nomenclatureId } : {}),
      });
      if (!resolved?.ok) {
        setPositionStatus(`Ошибка: ${String(resolved?.error ?? 'не удалось найти позицию в складской номенклатуре')}`);
        return;
      }
      const receipt = await window.matrica.warehouse.contractReceiptCreate({
        contractId: props.contractId,
        nomenclatureId: resolved.nomenclatureId,
        qty: 1,
      });
      if (!receipt?.ok) {
        setPositionStatus(`Ошибка: ${String(receipt?.error ?? 'не удалось создать приход')}`);
        return;
      }
      setPositionStatus(`«${args.label}» оприходовано по контракту — документ № ${receipt.docNo}.`);
      // Строка плана договора — чтобы позиция была видна во вкладке «Детали».
      // Фактом остаётся приход: план без прихода видна как «не оприходовано».
      if (args.partId) addExecutionPartRow(args.partId);
      setAddPositionOpen(false);
      await loadContractDocuments();
    } catch (e) {
      setPositionStatus(`Ошибка: ${String(e)}`);
    }
  }

  function buildSeparateAccountRaw(form: ContractAccountingForm): string {
    const raw = toTextValue(form.separateAccountRaw).trim();
    if (raw) return raw;
    const number = toTextValue(form.separateAccountNumber).trim();
    const bank = toTextValue(form.separateAccountBank).trim();
    if (number && bank) return `${number}, ${bank}`;
    return number || bank;
  }

  async function saveAccountingFields(opts?: { silent?: boolean; reload?: boolean }): Promise<boolean> {
    if (!props.canEdit) return true;
    const silent = opts?.silent === true;
    const shouldReload = opts?.reload !== false;
    try {
      if (!silent) setStatus('Сохранение реквизитов ГОЗ…');
      const nextRaw = buildSeparateAccountRaw(accountingForm);
      const nextAccount = parseSeparateAccount(nextRaw);

      const r = await saveContractFields({
        goz_name: toTextValue(accountingForm.gozName).trim(),
        goz_igk: toTextValue(accountingForm.igk).trim(),
        goz_separate_account: nextRaw,
        goz_separate_account_number: nextAccount.number,
        goz_separate_account_bank: nextAccount.bank,
        comment: toTextValue(accountingForm.comment).trim(),
      });
      if (!r.ok) {
        setStatus(`Ошибка: ${r.error}`);
        return false;
      }
      // has_files в strict-зеркале нет — остаётся в EAV.
      await setContractAttr('has_files', Boolean(accountingForm.hasFiles));

      if (!silent) {
        setStatus('Реквизиты ГОЗ сохранены');
        setTimeout(() => setStatus(''), 1200);
      }
      if (shouldReload) void loadContract();
      return true;
    } catch (e) {
      setStatus(`Ошибка: ${String(e)}`);
      return false;
    }
  }

  // Неуспех НЕ чистит черновик и НЕ закрывает панель: введённое живёт только в стейте,
  // повторное открытие показало бы пустоту (баг 09.10.2026 — «Сохранить и выйти» сбрасывал новое).
  async function saveAllAndClose(): Promise<boolean> {
    if (props.canEdit) {
      if (sections && !(await saveSections())) return false;
      if (!(await saveAccountingFields({ silent: true, reload: false }))) return false;
      // Полный коммит вытесняет recovery-снимок; отменяем отложенный автосейв,
      // чтобы он не переписал черновик после очистки.
      cancelPendingDraftSave();
      await clearDraft();
    }
    dirtyRef.current = false;
    return true;
  }

  async function handleDelete() {
    if (!props.canEdit) return;
    try {
      setStatus('Удаление…');
      const r = await window.matrica.admin.entities.softDelete(props.contractId);
      if (!r?.ok) {
        setStatus(`Ошибка: ${r?.error ?? 'unknown'}`);
        return;
      }
      setStatus('Удалено');
      setTimeout(() => setStatus(''), 900);
      props.onClose();
    } catch (e) {
      setStatus(`Ошибка: ${String(e)}`);
    }
  }

  function addAddon() {
    if (!sections) return;
    dirtyRef.current = true;
    setSections({
      ...sections,
      addons: [
        ...sections.addons,
        {
          number: sections.primary.number,
          seq: nextAddonSeq(sections),
          signedAt: null,
          dueAt: sections.primary.dueAt ?? null,
          createdAt: Date.now(),
          note: '',
          engineBrands: [],
          parts: [],
        },
      ],
    });
  }

  function removeAddon(idx: number) {
    if (!sections) return;
    dirtyRef.current = true;
    setSections({
      ...sections,
      addons: sections.addons.filter((_, i) => i !== idx),
    });
  }

  const headerTitle = sections?.primary.number?.trim() ? `Контракт: ${sections.primary.number.trim()}` : 'Карточка контракта';
  const { totalQty, totalSum, dueAt } = useMemo(() => (sections ? computeSectionTotals(sections) : { totalQty: 0, totalSum: 0, dueAt: null }), [sections]);
  const relatedEngineIds = useMemo(() => new Set(relatedEngines.map((engine) => engine.id)), [relatedEngines]);
  const executionPartIds = useMemo(() => new Set(executionParts.map((row) => row.partId)), [executionParts]);
  /**
   * Двигатели контракта без секции: в слоты они не попадают и в списках секций не видны.
   * Сюда же — двигатели с токеном УДАЛЁННОГО ДС («ДС n», которого нет среди отображаемых
   * секций): раньше такие вообще нигде не показывались, и увезти их из мёртвой секции
   * было невозможно.
   */
  const enginesWithoutSection = useMemo(() => {
    const visibleTokens = new Set([
      PRIMARY_CONTRACT_SECTION_KEY,
      ...(sections?.addons ?? []).map((a) => contractSectionAddonToken(a.seq)),
    ]);
    return relatedEngines.filter((e) => {
      const token = canonicalContractSectionKey(e.contractSectionNumber);
      return !token || !visibleTokens.has(token);
    });
  }, [relatedEngines, sections]);




  // --- Массовый перенос двигателей пачкой (промты КАРМАНА #18/#19) ---
  //
  // Владелец просил «отмечать галочками и переносить в какую-то ДС списком, скопом, целым
  // блоком, а не прощёлкивать по одному». Вместе с этим он назвал риск: при автораскладке
  // двигатель может попасть не в тот слот. Поэтому раскладка идёт через предпросмотр:
  // оператор сначала видит, кто куда сядет и кто сверх плана, и только потом подтверждает.

  /** Отмеченные оператором двигатели (галочки в списке двигателей контракта). */
  const [engineSelection, setEngineSelection] = useState<Set<string>>(new Set());  /** Раздел, куда переносим пачку. */
  const [bulkTarget, setBulkTarget] = useState<string>('');
  /** Предпросмотр раскладки — до записи. Пустой target — «разложить по плану». */
  const [bulkPreview, setBulkPreview] = useState<{ plan: BulkPlacementPlan; target: string } | null>(null);
  /** Итог операции и отчёт оператору. */
  const [bulkReport, setBulkReport] = useState('');
  /** Снимок до/после — для отката одним действием. */
  const [bulkUndo, setBulkUndo] = useState<{
    before: ContractPayments;
    after: ContractPayments;
    /** Куда кого переносили и откуда — разделы в карточках на откат. */
    placements: BulkPlacementPlan['placements'];
  } | null>(null);


  const selectedEngineItems = useMemo(
    () => relatedEngines.filter((e) => engineSelection.has(e.id)),
    [relatedEngines, engineSelection],
  );

  /** Место каждого двигателя — для колонки «Место». */
  const slotByEngineId = useMemo(() => {
    const map = new Map<string, PaymentSlot>();
    for (const slot of contractPayments.slots) {
      if (slot.engineId) map.set(slot.engineId, slot);
    }
    return map;
  }, [contractPayments]);

  /**
   * Двигатели контракта в порядке показа: сначала без раздела (их раньше не было видно
   * нигде), потом по разделам договора. Сортировка нужна и для выбора пачки: оператор
   * видит блоками, а не вперемешку.
   */
  const orderedEngines = useMemo(() => {
    const sectionOrder = new Map<string, number>();
    sectionOrder.set(PRIMARY_CONTRACT_SECTION_KEY, 0);
    (sections?.addons ?? []).forEach((addon, idx) => sectionOrder.set(contractSectionAddonToken(addon.seq), idx + 1));
    return [...relatedEngines].sort((a, b) => {
      const tokenA = canonicalContractSectionKey(a.contractSectionNumber);
      const tokenB = canonicalContractSectionKey(b.contractSectionNumber);
      if (!tokenA && tokenB) return -1;
      if (tokenA && !tokenB) return 1;
      const orderA = sectionOrder.get(tokenA) ?? 99;
      const orderB = sectionOrder.get(tokenB) ?? 99;
      if (orderA !== orderB) return orderA - orderB;
      return String(a.engineNumber ?? '').localeCompare(String(b.engineNumber ?? ''), 'ru');
    });
  }, [relatedEngines, sections]);


  function toggleEngines(engineIds: readonly string[], checked: boolean) {
    setEngineSelection((prev) => {
      const next = new Set(prev);
      for (const id of engineIds) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
    setBulkPreview(null);
  }

  /** Двигатели на вход доменной раскладки: он, его марка и его текущий раздел. */
  function bulkInputs(): BulkEngineInput[] {
    return selectedEngineItems.map((engine) => ({
      engineId: engine.id,
      ...(engine.engineBrandId ? { engineBrandId: engine.engineBrandId } : {}),
      sectionKey: canonicalContractSectionKey(engine.contractSectionNumber),
    }));
  }

  /**
   * КОММИТНЫЕ секции договора. Не редактируемый стейт: несохранённые правки qty плодили бы
   * места и сбивали бы сводку по авансам (сверка слотов и сводка считают по одному плану).
   */
  const committedSectionsForFinance = useMemo(
    () => parseContractSections(contract?.attributes ?? {}),
    [contract],
  );

  /**
   * Ставка НДС по разделам — для колонок «без НДС» и «НДС» в сводке оплаты. Раздел без
   * ставки в карту не попадает: там НДС не считаем, а показываем «—», не ноль.
   */
  const vatPercentBySection = useMemo(() => {
    const map = new Map<string, number>();
    const primary = effectiveVatPercent(committedSectionsForFinance);
    if (primary != null) map.set(PRIMARY_CONTRACT_SECTION_KEY, primary);
    for (const addon of committedSectionsForFinance.addons) {
      const token = contractSectionAddonToken(addon.seq);
      const percent = effectiveVatPercent(committedSectionsForFinance, token);
      if (percent != null) map.set(token, percent);
    }
    return map;
  }, [committedSectionsForFinance]);

  /** План договора для сверки цены места — из КОММИТНЫХ секций, как и сверка слотов. */
  function committedPlanned(): PlannedSectionBrand[] {
    return plannedSectionsOf(committedSectionsForFinance);
  }

  /**
   * Предпросмотр: «куда кто сядет» — до записи. Пустой target — «разложить по плану»:
   * раздел выбирается по строкам плана договора.
   */
  async function previewBulkMove(target: string) {
    if (selectedEngineItems.length === 0) {
      setBulkReport('Отметьте двигатели галочками.');
      return;
    }
    const wanted = target.trim();
    if (target && !wanted) {
      setBulkReport('Выберите раздел для переноса.');
      return;
    }
    const current = await readContractPayments(props.contractId);
    const plan = planBulkEnginePlacement({
      cp: current,
      engines: bulkInputs(),
      targetSectionKey: wanted,
      planned: committedPlanned(),
    });
    setBulkPreview({ plan, target: wanted });
    setBulkReport('');
  }

  /** Записать раздел в карточку двигателя — тем же путём, что одиночный перенос. */
  async function saveEngineSection(engineId: string, sectionKey: string): Promise<boolean> {
    const cardApi = (
      window as unknown as {
        matrica?: { engines?: { card?: { save?: (a: unknown) => Promise<unknown> } } };
      }
    ).matrica;
    const saved = (await cardApi?.engines?.card?.save?.({
      id: engineId,
      // Пустой раздел — это «раздела нет», а не пробел: снять значение нужно явно.
      fields: { contract_section_number: sectionKey || null },
    })) as { ok?: boolean; error?: string } | null;
    if (!saved?.ok) {
      setEngineAttachStatus(`Ошибка: ${String(saved?.error ?? 'неизвестно')}`);
      return false;
    }
    return true;
  }

  /**
   * Применить раскладку: места — одной записью платежей, разделы — карточкам двигателей.
   * План считается по СВЕЖЕМУ состоянию (тот же приём, что у read-modify-write): за время
   * между предпросмотром и подтверждением состояние могли поменять, и старые id мест
   * тогда бы указывали в пустоту.
   */
  async function applyBulkMove() {
    if (!bulkPreview) return;
    const { target } = bulkPreview;
    const inputs = bulkInputs();
    let appliedPlan: BulkPlacementPlan | null = null;
    let before: ContractPayments | null = null;
    const r = await mutateContractPayments(props.contractId, (fresh) => {
      before = fresh;
      const plan = planBulkEnginePlacement({
        cp: fresh,
        engines: inputs,
        targetSectionKey: target,
        planned: committedPlanned(),
      });
      appliedPlan = plan;
      return applyBulkEnginePlacement({ cp: fresh, plan, newId: () => crypto.randomUUID() });
    });
    if (!r.ok) {
      setBulkReport(`Ошибка сохранения платежей: ${r.error}`);
      return;
    }
    setContractPayments(r.next);
    const plan = appliedPlan ?? bulkPreview.plan;
    if (before) setBulkUndo({ before, after: r.next, placements: plan.placements });
    let failed = 0;

    for (const placement of plan.placements) {
      if (placement.outcome === 'alreadyThere') continue;
      const ok = await saveEngineSection(placement.engineId, placement.toSectionKey);
      if (!ok) failed += 1;
    }
    await loadProgress();
    setEngineSelection(new Set());
    setBulkPreview(null);
    setBulkReport(
      [
        `Перенесено: ${plan.moved}`,
        `мест получено: ${plan.seated}`,
        plan.overPlan > 0 ? `сверх плана: ${plan.overPlan}` : '',
        plan.priceMismatch > 0 ? `цена места разошлась с планом: ${plan.priceMismatch}` : '',
        failed > 0 ? `в карточку не записалось: ${failed}` : '',
      ]
        .filter(Boolean)
        .join(' · '),
    );
  }

  /**
   * Откат переноса: состояние платежей возвращается к снимку, разделы — к прежним.
   * Если после переноса платежи меняли, откат не выполняем: он затёр бы чужую правку.
   */
  async function undoBulkMove() {
    if (!bulkUndo) return;
    const current = await readContractPayments(props.contractId);
    if (JSON.stringify(current) !== JSON.stringify(bulkUndo.after)) {
      setBulkReport('После переноса платежи меняли — откат не выполняю, чтобы не затереть правку.');
      return;
    }
    const r = await mutateContractPayments(props.contractId, () => bulkUndo.before);

    if (!r.ok) {
      setBulkReport(`Ошибка отката: ${r.error}`);
      return;
    }
    setContractPayments(r.next);
    // Разделы в карточках двигателей возвращаем к прежним — иначе двигатель остался бы
    // в новом разделе, а место у него — в старом.
    for (const placement of bulkUndo.placements) {
      await saveEngineSection(placement.engineId, placement.fromSectionKey);
    }
    await loadProgress();
    setBulkUndo(null);
    setBulkReport('Перенос откатан — состояние вернулось к снимку.');
  }


  const availableEngineOptions = useMemo(
    () => allEngineOptions.filter((option) => !relatedEngineIds.has(option.id)),
    [allEngineOptions, relatedEngineIds],
  );
  const availablePartOptions = useMemo(
    () => partOptions.filter((option) => !executionPartIds.has(option.id)),
    [partOptions, executionPartIds],
  );
  /**
   * Факт по контракту: сколько позиции пришло и сколько списано (промт КАРМАНА #877, п.15).
   *
   * План живёт в договоре, факт — в складских документах по договору. Деталь из плана
   * видна как «не оприходовано», пока прихода по ней нет.
   */
  const receivedQtyByPositionId = useMemo(() => {
    const map = new Map<string, number>();
    for (const doc of contractDocuments) {
      if (doc.sourceType !== 'contract_receipt') continue;
      for (const line of doc.lines) {
        const id = String(line.nomenclatureId ?? '').trim();
        if (!id) continue;
        map.set(id, (map.get(id) ?? 0) + Number(line.qty ?? 0));
      }
    }
    return map;
  }, [contractDocuments]);
  const writtenOffQtyByPositionId = useMemo(() => {
    const map = new Map<string, number>();
    for (const doc of contractDocuments) {
      if (!CONTRACT_WRITEOFF_DOC_TYPES.has(doc.docType)) continue;
      for (const line of doc.lines) {
        const id = String(line.nomenclatureId ?? '').trim();
        if (!id) continue;
        map.set(id, (map.get(id) ?? 0) + Number(line.qty ?? 0));
      }
    }
    return map;
  }, [contractDocuments]);
  const daysLeft = dueAt != null ? Math.ceil((dueAt - Date.now()) / (24 * 60 * 60 * 1000)) : null;
  const progressPct = contractProgress?.progressPct ?? 0;
  const dateMs = sections?.primary.signedAt ?? (typeof contract?.attributes?.date === 'number' ? Number(contract.attributes.date) : null);
  const isFullyExecuted = Boolean(contractProgress?.progressPct != null && contractProgress.progressPct >= 100);
  const progressVisual = getContractProgressVisual({
    progressPct: contractProgress?.progressPct ?? null,
    dateMs,
    dueDateMs: dueAt,
    isFullyExecuted,
    isOverdue: daysLeft != null && daysLeft < 0 && !isFullyExecuted,
  });
  const executionState = getExecutionState(contractProgress?.progressPct ?? null);

  function printContractCard() {
    if (!contract || !sections) return;
    const attrs = contract.attributes ?? {};
    const accounting = buildAccountingForm(attrs);
    const mainRows: Array<[string, string]> = [
      ['Номер', sections.primary.number || '—'],
      ['Вид договора', CONTRACT_KIND_LABELS[sections.primary.kind] ?? '—'],
      ['Дата заключения', toInputDate(sections.primary.signedAt) || '—'],
      ['Дата исполнения', toInputDate(effectiveContractDueAt(sections)) || '—'],
      ['Внутренний номер', sections.primary.internalNumber || '—'],
      ['Контрагент', customerOptions.find((o) => o.id === sections.primary.customerId)?.label ?? '—'],
      ['Наименование (ГОЗ)', accounting.gozName || '—'],
      ['ИГК', accounting.igk || '—'],
      ['Есть файлы', accounting.hasFiles ? 'Да' : 'Нет'],
      ['Отдельный счет (номер)', accounting.separateAccountNumber || '—'],
      ['Отдельный счет (банк)', accounting.separateAccountBank || '—'],
      ['Комментарий', accounting.comment || '—'],
    ];
    const summaryRows: Array<[string, string]> = [
      ['Кол-во (всего)', String(totalQty)],
      ['Сумма контракта', formatRuMoney(totalSum)],
      ['Двигателей по плану', String(contractProgress?.enginePlannedCount ?? 0)],
      ['Двигателей принято заказчиком', String(contractProgress?.engineAcceptedCount ?? 0)],
      ['Деталей по плану', String(contractProgress?.partPlannedCount ?? 0)],
      ['Деталей исполнено', String(contractProgress?.rawPartCompletedCount ?? 0)],
      ['Прогресс исполнения', contractProgress?.progressPct != null ? `${Math.round(contractProgress.progressPct)}%` : '—'],
    ];
    const addonRows = sections.addons.map((addon) => [
      String(addon.seq),
      addon.number || sections.primary.number || '—',
      toInputDate(addon.signedAt) || '—',
      toInputDate(addon.dueAt) || '—',
      addon.note?.trim() || '—',
      String(addon.engineBrands.length),
      String(addon.parts.length),
    ]);
    const engineRows = relatedEngines.map((engine) => [
      String(engine.engineNumber ?? '—'),
      String(engine.engineBrand ?? '—'),
      currentEngineStatusLabel(engine),
    ]);
    const partRows = executionParts.map((row) => [
      partOptions.find((option) => option.id === row.partId)?.label ?? row.partId,
      formatRuNumber(row.plannedQty),
      formatRuNumber(row.completedQty),
    ]);
    const fileDefs = defs.filter((d) => d.dataType === 'json' && parseMetaJson(d.metaJson)?.ui === 'files');
    const filesHtml =
      `<div><strong>Вложения</strong>${fileListHtml((attrs as Record<string, unknown>).attachments)}</div>` +
      fileDefs
        .map((d) => `<div style="margin-top:8px;"><strong>${escapeHtml(d.name)}</strong>${fileListHtml((attrs as Record<string, unknown>)[d.code])}</div>`)
        .join('');

    openPrintPreview({
      title: 'Карточка контракта',
      ...(sections.primary.number ? { subtitle: `Номер: ${sections.primary.number}` } : {}),
      sections: [
        { id: 'main', title: 'Карточка контракта', html: keyValueTable(mainRows) },
        {
          id: 'addons',
          title: 'Дополнительные соглашения',
          html: renderCompactTableHtml(
            ['ДС', 'Номер', 'Дата заключения', 'Дата исполнения', 'Примечание', 'Строк двигателей', 'Строк деталей'],
            addonRows,
          ),
        },
        { id: 'summary', title: 'Сводка исполнения', html: keyValueTable(summaryRows) },
        {
          id: 'engines',
          title: 'Список двигателей',
          html: renderCompactTableHtml(['Номер двигателя', 'Марка двигателя', 'Статус'], engineRows),
        },
        {
          id: 'parts',
          title: 'Список деталей',
          html: renderCompactTableHtml(['Деталь', 'План', 'Исполнено'], partRows),
        },
        { id: 'files', title: 'Файлы', html: filesHtml },
        {
          id: 'meta',
          title: 'Карточка',
          checked: false,
          html: keyValueTable([
            ['ID', contract.id],
            ['Создано', formatMoscowDateTime(contract.createdAt)],
            ['Обновлено', formatMoscowDateTime(contract.updatedAt)],
          ]),
        },
      ],
    });
  }

  if (!contract || !sections) {
    return <div>{status && <div style={{ marginTop: 10, color: status.startsWith('Ошибка') ? 'var(--danger)' : 'var(--subtle)' }}>{status}</div>}</div>;
  }

  const fileDefs = defs.filter((d) => d.dataType === 'json' && parseMetaJson(d.metaJson)?.ui === 'files');

  return (
    <EntityCardShell
      title={headerTitle}
      layout="two-column"
      contentMaxWidth={1280}
      cardActions={
        <CardActionBar
          canEdit={props.canEdit}
          cardLabel="Контракт"
          // ИИваныч в разделе (промт КАРМАНА #176, разрез 4): кнопка в шапке карточки,
          // рядом с прочими действиями карточки.
          extraActionsLeft={<AiSectionButton section="contracts" />}
          // Кнопки карточки — ИЗ КАТАЛОГА действий по объекту: набор задаёт домен
          // (OBJECT_CAPABILITIES), а не рукописный список пропсов; обработчики — карточка.
          // Кнопки, которой у объекта нет, не бывает ВООБЩЕ.
          actions={buildCardActions({
            kind: 'contract',
            canEdit: props.canEdit,
            handlers: {
              copy_to_new: () => {
                void (async () => {
                  if (!sections) return;
                  const copied = { ...sections, primary: { ...sections.primary, number: `${sections.primary.number ?? ''} (копия)` } };
                  const r = (await window.matrica.contracts.contract.create({
                    fields: {
                      sections_json: JSON.stringify(copied),
                      execution_parts_json: JSON.stringify(normalizeContractExecutionParts(executionParts)),
                      number: `${sections.primary.number ?? ''} (копия)`,
                    },
                  })) as { ok: boolean; error?: string } | null;
                  if (!r?.ok) setStatus(`Ошибка: ${(r as { error?: string } | null)?.error ?? 'unknown'}`);
                })();
              },
              save: () => { void saveAllAndClose().catch(() => undefined); },
              save_and_close: () => { void saveAllAndClose().then((ok) => { if (ok) props.onClose(); }).catch(() => undefined); },
              save_as_draft: () => {
                void (async () => {
                  // Явная парковка в черновик: без записи в EAV; отменяем отложенный
                  // автосейв, чтобы он не перештамповал kind обратно в recovery.
                  cancelPendingDraftSave();
                  const ok = await saveDraftNow(currentDraftSnapshot(), 'explicit');
                  if (!ok) {
                    setStatus('Ошибка: не удалось сохранить черновик');
                    return;
                  }
                  dirtyRef.current = false;
                  props.onClose();
                })();
              },
              reset: () => {
                void (async () => {
                  dirtyRef.current = false;
                  await clearDraft();
                  await loadContract();
                  await loadProgress();
                })();
              },
              delete: () => void handleDelete(),
              close: () => props.requestClose?.(),
            },
          })}
          deleteConfirmDetail={`Будет удалён контракт №${String(sections?.primary.number ?? '').trim() || props.contractId}. Действие обычно нельзя отменить.`}
        />
      }
      actions={
        <RowActions>
          {props.canEdit ? (
            <Button
              variant="outline"
              tone="neutral"
              onClick={() => {
                setAddPositionKind('engine');
                setPositionStatus('');
                setAddPositionOpen(true);
                void loadAssemblyPositions();
              }}
              title="Добавить в контракт позицию: двигатель, деталь или изделие"
            >
              Добавить позицию
            </Button>
          ) : null}
          {advanceMemoRows.length > 0 ? (
            <Button
              variant="ghost"
              tone="info"
              onClick={printAdvanceMemo}
              title="Авансовые платежи по отмеченным галочками двигателям (без отметок — по всем, где аванс есть)"
            >
              Авансы ({advanceMemoRows.length})
            </Button>
          ) : null}
          {selectedMemoEngines.length > 0 ? (
            <Button
              variant="ghost"
              tone="info"
              onClick={printServiceMemo}
              title="Накопительная служебная записка по отмеченным галочками двигателям"
            >
              Служебная записка ({selectedMemoEngines.length})
            </Button>
          ) : null}
          <Button variant="ghost" tone="info" onClick={printContractCard}>
            Распечатать
          </Button>
        </RowActions>
      }
      status={status ? <div style={{ color: status.startsWith('Ошибка') ? 'var(--danger)' : 'var(--subtle)', fontSize: 12 }}>{status}</div> : null}
    >
        {/* Секции — в один столбец на всю ширину: платёжные колонки таблиц двигателей
            (этап 2 engine-payments) не влезали, когда секция делила ряд с соседней
            карточкой/кнопкой «Добавить ДС» и уходили за правый край (fix 2026-07-29). */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 16, minWidth: 0, width: '100%' }}>
          {/* Карточка была одним полотном: секции контракта, двигатели, детали, ГОЗ,
              сводка и вложения шли подряд. Разложено по вкладкам; панели НЕ
              размонтируются (hidden) — сохранение при закрытии читает их state. */}
          <CardTabs tabs={CONTRACT_CARD_TABS} active={activeTab} onChange={setActiveTab} />
          <div data-card-tab="contract" hidden={activeTab !== 'contract'} style={{ gap: 16, minWidth: 0, ...(activeTab === 'contract' ? { display: 'grid' } : {}) }}>
          {attachLeadHint ? (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12, color: 'var(--info)' }}>
              <span>Привязка двигателя — здесь: выберите раздел и нажмите «Привязать двигатель».</span>
              <Button variant="ghost" tone="neutral" size="sm" onClick={() => setAttachLeadHint(false)}>
                Понятно
              </Button>
            </div>
          ) : null}
          {/* Статус привязки/отвязки виден в ПЕРВОЙ вкладке: привязка и отвязка живут
              здесь, а строка статуса была только в сводке «Двигатели» — оператор ждал
              ответа на вкладке, которой не открывал. */}
          {engineAttachStatus ? (
            <div style={{ fontSize: 12, color: engineAttachStatus.startsWith('Ошибка') ? 'var(--danger)' : 'var(--subtle)' }}>
              {engineAttachStatus}
            </div>
          ) : null}
          <SectionBlock
            title="Первичный контракт"
            section={sections.primary}
            isPrimary
            engineBrandOptions={engineBrandOptions}
            partOptions={partOptions}
            customerOptions={customerOptions}
            relatedEngines={relatedEngines}
            engineOptions={allEngineOptions}
            {...(props.onOpenEngine ? { onOpenEngine: props.onOpenEngine } : {})}
            onAttachEngineToSection={attachEngineToSection}
            onDetachEngine={detachEngineFromContract}
            onMoveEngineToSection={moveEngineToSection}
            sectionMoveOptions={sectionMoveOptions}
            repairDays={effectiveRepairDays(sections)}
            {...(props.currentUserId ? { currentUserId: props.currentUserId } : {})}
            contractPayments={contractPayments}
            canEditPayments={props.canEdit}
            onDistributeToSlots={distributeToSlots}
                  onDistributePercentToSlots={distributePercentToSelectedSlots}
            onRemoveSlotPayment={removeSlotPayment}
            slotSelection={slotSelection}
            globalSelectedSlotIds={globalSelectedSlotIds}
            onToggleSlots={toggleSlots}
            onOpenCounterparty={props.onOpenCounterparty}
            {...(props.onOpenPart ? { onOpenPart: props.onOpenPart } : {})}
            {...(props.onOpenEngineBrand ? { onOpenEngineBrand: props.onOpenEngineBrand } : {})}
            onChange={(primary) => { dirtyRef.current = true; setSections((s) => (s ? { ...s, primary: primary as ContractPrimarySection } : s)); }}
            canEdit={props.canEdit}
            canEditMasterData={props.canEditMasterData}
            createMasterDataItem={createMasterDataItem}
            quickCreateMasterDataItem={quickCreateMasterDataItem}
          />

          {sections.addons.map((addon, idx) => (
            <SectionBlock
              key={idx}
              title={`Дополнительное соглашение ${addon.seq} (ДС ${addon.seq})`}
              section={addon}
              isPrimary={false}
              engineBrandOptions={engineBrandOptions}
              partOptions={partOptions}
              relatedEngines={relatedEngines}
              engineOptions={allEngineOptions}
              {...(props.onOpenEngine ? { onOpenEngine: props.onOpenEngine } : {})}
              onAttachEngineToSection={attachEngineToSection}
              onDetachEngine={detachEngineFromContract}
              onMoveEngineToSection={moveEngineToSection}
              sectionMoveOptions={sectionMoveOptions}
              repairDays={effectiveRepairDays(sections)}
              {...(props.currentUserId ? { currentUserId: props.currentUserId } : {})}
              contractPayments={contractPayments}
              canEditPayments={props.canEdit}
              onDistributeToSlots={distributeToSlots}
                  onDistributePercentToSlots={distributePercentToSelectedSlots}
              onRemoveSlotPayment={removeSlotPayment}
              slotSelection={slotSelection}
              globalSelectedSlotIds={globalSelectedSlotIds}
              onToggleSlots={toggleSlots}
              {...(props.onOpenPart ? { onOpenPart: props.onOpenPart } : {})}
              {...(props.onOpenEngineBrand ? { onOpenEngineBrand: props.onOpenEngineBrand } : {})}
              onChange={(addonSection) => {
                dirtyRef.current = true;
                setSections((s) =>
                  s ? { ...s, addons: s.addons.map((a, i) => (i === idx ? (addonSection as ContractAddonSection) : a)) } : s
                );
              }}
              onRemove={() => removeAddon(idx)}
              canEdit={props.canEdit}
              canEditMasterData={props.canEditMasterData}
              createMasterDataItem={createMasterDataItem}
              quickCreateMasterDataItem={quickCreateMasterDataItem}
            />
          ))}

          {props.canEdit && (
            <div style={{ minWidth: 0 }}>
              <Button variant="outline" tone="neutral" onClick={addAddon}>
                + Добавить ДС
              </Button>
            </div>
          )}
          {/* Вкладка «Двигатели» — СВОДКА по договору: все двигатели договора с их
              разделом, местом и статусом. Это не второй план и не второе место привязки:
              план секции живёт в первой вкладке («Контракт и ДС»), и привязка делается
              ТАМ (промт КАРМАНА #1062, п.1–2). Здесь — массовые действия над УЖЕ
              привязанными двигателями («Разложить по слотам», «Перенести в раздел…») и
              сводка для сверки; кнопка привязки отсюда ВЕДЁТ в первую вкладку.
              Прежний комментарий обещал здесь «только двигателей без раздела», а код
              показывал всех: комментарий и код разошлись ещё с реконструкции модуля
              13.11.2026 (план contracts-overhaul-2026-11). */}
          </div>
          <div data-card-tab="engines" hidden={activeTab !== 'engines'} style={{ gap: 16, minWidth: 0, ...(activeTab === 'engines' ? { display: 'grid' } : {}) }}>
          {relatedEngines.length > 0 || props.canEdit ? (
            <SectionCard className="entity-card-span-full" title="Двигатели договора" style={{ borderRadius: 0, padding: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <div style={{ fontSize: 12, color: 'var(--subtle)' }}>
                  Всего двигателей контракта: {relatedEngines.length}
                  {enginesWithoutSection.length > 0 ? ` · без раздела: ${enginesWithoutSection.length}` : ''}
                  {engineSelection.size > 0 ? ` · отмечено: ${engineSelection.size}` : ''}
                  <div style={{ marginTop: 2 }}>
                    Привязка двигателя — в первой вкладке «Контракт и ДС»: здесь она не дублируется.
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {props.canEdit ? (
                    <Button
                      variant="outline"
                      tone="neutral"
                      size="sm"
                      onClick={() => {
                        setActiveTab('contract');
                        setAttachLeadHint(true);
                      }}
                      title="Привязать двигатель — в первой вкладке «Контракт и ДС»"
                    >
                      Привязать двигатель
                    </Button>
                  ) : null}
                  {props.canEdit && relatedEngines.length > 0 ? (
                    <Button variant="ghost" tone="neutral" size="sm" onClick={() => toggleEngines(relatedEngines.map((e) => e.id), true)}>
                      Выделить все
                    </Button>
                  ) : null}
                  {engineSelection.size > 0 ? (
                    <Button
                      variant="ghost"
                      tone="neutral"
                      size="sm"
                      onClick={() => {
                        setEngineSelection(new Set());
                        setBulkPreview(null);
                      }}
                    >
                      Снять выбор
                    </Button>
                  ) : null}
                </div>
              </div>
              {bulkReport ? (
                <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 12, color: bulkReport.startsWith('Ошибка') ? 'var(--danger)' : 'var(--subtle)' }}>
                    {bulkReport}
                  </span>
                  {bulkUndo ? (
                    <Button variant="ghost" tone="neutral" size="sm" onClick={() => void undoBulkMove()}>
                      Откатить перенос
                    </Button>
                  ) : null}
                </div>
              ) : null}

              {engineAttachStatus ? (
                <div style={{ marginTop: 10, color: engineAttachStatus.startsWith('Ошибка') ? 'var(--danger)' : 'var(--subtle)', fontSize: 12 }}>
                  {engineAttachStatus}
                </div>
              ) : null}
              {enginesWithoutSection.length > 0 ? (
                <div style={{ marginTop: 10, fontSize: 12, color: 'var(--warning, #b45309)' }}>
                  Двигатели без раздела не попадают ни в одно место и не участвуют в разнесении аванса. Отметьте их
                  и нажмите «Разложить по слотам» — каждый сядет в свободное место своей марки, а раздел возьмётся
                  из плана договора.
                </div>
              ) : null}
              {props.canEdit && engineSelection.size > 0 ? (
                <div style={{ marginTop: 12, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 12, color: 'var(--subtle)' }}>Отмечено: {engineSelection.size}</span>
                  <Button variant="outline" tone="neutral" size="sm" onClick={() => void previewBulkMove('')}>
                    Разложить по слотам
                  </Button>
                  <div style={{ maxWidth: 220 }}>
                    <SearchSelect
                      value={bulkTarget || null}
                      options={sectionMoveOptions}
                      placeholder="Перенести в раздел…"
                      onChange={(next) => {
                        setBulkTarget(String(next ?? '').trim());
                        setBulkPreview(null);
                      }}
                    />
                  </div>
                  <Button variant="outline" tone="neutral" size="sm" onClick={() => void previewBulkMove(bulkTarget)}>
                    Перенести пачкой
                  </Button>
                </div>
              ) : null}
              {bulkPreview ? (
                <div
                  style={{
                    marginTop: 12,
                    display: 'grid',
                    gap: 8,
                    border: '1px solid var(--border)',
                    borderRadius: 6,
                    padding: 12,
                  }}
                >
                  <div style={{ fontSize: 12 }}>
                    <strong>Куда сядут двигатели</strong>
                    {bulkPreview.target
                      ? ` — перенос в «${sectionLabelOf(bulkPreview.target)}»`
                      : ' — разложить по плану договора'}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--subtle)' }}>
                    Перенесено: {bulkPreview.plan.moved} · мест получено: {bulkPreview.plan.seated}
                    {bulkPreview.plan.overPlan > 0 ? ` · сверх плана: ${bulkPreview.plan.overPlan}` : ''}
                    {bulkPreview.plan.priceMismatch > 0
                      ? ` · цена места разошлась с планом: ${bulkPreview.plan.priceMismatch}`
                      : ''}
                    {bulkPreview.plan.alreadyThere > 0 ? ` · без изменений: ${bulkPreview.plan.alreadyThere}` : ''}
                  </div>
                  <CardTable className="list-table">
                    <thead>
                      <tr>
                        <th style={TD_HEAD} data-col-kind="name">Двигатель</th>
                        <th style={TD_HEAD} data-col-kind="name">Марка</th>
                        <th style={TD_HEAD} data-col-kind="text">Откуда</th>
                        <th style={TD_HEAD} data-col-kind="text">Куда</th>
                        <th style={TD_HEAD} data-col-kind="text">Итог</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bulkPreview.plan.placements.map((placement) => {
                        const engine = relatedEngines.find((e) => e.id === placement.engineId);
                        const outcome =
                          placement.outcome === 'alreadyThere'
                            ? 'уже на своём месте'
                            : placement.outcome === 'overPlan'
                              ? 'сверх плана — место заводится заново'
                              : `место${placement.slotPriceKop != null ? ` · ${formatKopMoney(placement.slotPriceKop)} ₽` : ''}`;
                        return (
                          <tr key={placement.engineId}>
                            <td data-col-kind="name" style={TD_CELL}>{engine?.engineNumber || '—'}</td>
                            <td data-col-kind="name" style={TD_CELL}>{engine?.engineBrand || '—'}</td>
                            <td data-col-kind="text" style={TD_CELL}>
                              {placement.fromSectionKey ? sectionLabelForPreview(placement.fromSectionKey) : 'без раздела'}
                            </td>
                            <td data-col-kind="text" style={TD_CELL}>{sectionLabelForPreview(placement.toSectionKey)}</td>
                            <td
                              data-col-kind="text"
                              style={{
                                ...TD_CELL,
                                color: placement.outcome === 'overPlan' ? 'var(--warning, #b45309)' : 'inherit',
                              }}
                            >
                              {outcome}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </CardTable>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <Button variant="ghost" tone="neutral" size="sm" onClick={() => setBulkPreview(null)}>
                      Отмена
                    </Button>
                    <Button variant="outline" tone="neutral" size="sm" onClick={() => void applyBulkMove()}>
                      Перенести
                    </Button>
                  </div>
                </div>
              ) : null}
              {relatedEngines.length > 0 ? (
                <div style={{ marginTop: 12, display: 'grid', gap: 8 }}>
                  <ListCount total={relatedEngines.length} shown={relatedEngines.length} />
                  <CardTable className="list-table">
                    <colgroup>
                      {props.canEdit && <col style={{ width: 34 }} />}
                      <col />
                      <col />
                      <col style={{ width: '20%' }} />
                      <col style={{ width: '16%' }} />
                      <col style={{ width: '14%' }} />
                      <col />
                      {props.canEdit && <col style={{ width: 220 }} />}
                      {props.canEdit && <col style={{ width: 120 }} />}
                    </colgroup>
                    <thead>
                      <tr>
                        {props.canEdit && <th style={TD_HEAD} />}
                        <RowNumberHeaderCell style={TD_HEAD} />
                        <th style={TD_HEAD} data-col-kind="name">Номер двигателя</th>
                        <th style={TD_HEAD} data-col-kind="name">Марка двигателя</th>
                        <th style={TD_HEAD} data-col-kind="text">Раздел</th>
                        <th style={TD_HEAD} data-col-kind="text">Место</th>
                        <th style={TD_HEAD} data-col-kind="text">Статус</th>
                        {props.canEdit && (
                          <th style={TD_HEAD} data-col-kind="text" title="Перенести двигатель в выбранную секцию">Секция</th>
                        )}
                        {props.canEdit && <th style={TD_HEAD} data-col-kind="text">Действия</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {orderedEngines.map((engine, engineIdx) => {
                        const currentToken = canonicalContractSectionKey(engine.contractSectionNumber);
                        const reservedByOther = Boolean(
                          engine.reservedByUserId && engine.reservedByUserId !== (props.currentUserId ?? ''),
                        );
                        // Токен удалённого ДС подмешивается синтетической опцией: значение
                        // видно, а перенос из мёртвой секции работает.
                        const moveOptions =
                          currentToken && !sectionMoveOptions.some((o) => o.id === currentToken)
                            ? [{ id: currentToken, label: currentToken }, ...sectionMoveOptions]
                            : sectionMoveOptions;
                        const slot = slotByEngineId.get(engine.id);
                        // Место чужой марки — это ровно тот случай, из-за которого оператор
                        // переживает за «не в тот слот»: показываем его, а не прячем.
                        const slotBrandMismatch = Boolean(
                          slot &&
                            engine.engineBrandId &&
                            slot.engineBrandId &&
                            slot.engineBrandId !== engine.engineBrandId,
                        );
                        return (
                          <tr key={engine.id}>
                            {props.canEdit && (
                              <td style={{ borderBottom: '1px solid var(--border)' }}>
                                <input
                                  type="checkbox"
                                  checked={engineSelection.has(engine.id)}
                                  onChange={(e) => toggleEngines([engine.id], e.target.checked)}
                                />
                              </td>
                            )}
                            <RowNumberCell n={engineIdx + 1} style={TD_CELL} />
                            <td data-col-kind="name" style={TD_CELL}>
                              {props.onOpenEngine ? (
                                <button
                                  type="button"
                                  onClick={() => void props.onOpenEngine?.(engine.id)}
                                  style={{ padding: 0, border: 'none', background: 'transparent', color: 'var(--info)', cursor: 'pointer', font: 'inherit' }}
                                >
                                  {engine.engineNumber || '—'}
                                </button>
                              ) : (
                                engine.engineNumber || '—'
                              )}
                            </td>
                            <td data-col-kind="name" style={TD_CELL}>{engine.engineBrand || '—'}</td>
                            <td data-col-kind="text" style={TD_CELL}>
                              {currentToken ? (
                                sectionLabelOf(currentToken)
                              ) : (
                                <span style={{ color: 'var(--warning, #b45309)' }}>без раздела</span>
                              )}
                            </td>
                            <td data-col-kind="text" style={TD_CELL}>
                              {slot ? (
                                <span
                                  style={{ color: slotBrandMismatch ? 'var(--warning, #b45309)' : 'inherit' }}
                                  title={slotBrandMismatch ? 'Марка места не совпадает с маркой двигателя' : undefined}
                                >
                                  {slot.contractPriceKop != null ? `${formatKopMoney(slot.contractPriceKop)} ₽` : 'место'}
                                  {slotBrandMismatch ? ' ⚠' : ''}
                                </span>
                              ) : (
                                <span style={{ color: 'var(--warning, #b45309)' }}>без места</span>
                              )}
                            </td>
                            <td data-col-kind="text" style={TD_CELL}>{currentEngineStatusLabel(engine)}</td>
                            {props.canEdit && (
                              <td data-col-kind="text" style={TD_CELL}>
                                <div style={{ maxWidth: 200 }} title={reservedByOther ? 'Двигатель взят в работу другим оператором' : 'Перенести двигатель в выбранную секцию'}>
                                  <SearchSelect
                                    value={currentToken || null}
                                    options={moveOptions}
                                    placeholder="Секция…"
                                    disabled={reservedByOther}
                                    showAllWhenEmpty
                                    onChange={(next) => {
                                      const target = String(next ?? '').trim();
                                      if (target && target !== currentToken) void moveEngineToSection(engine.id, target);
                                    }}
                                  />
                                </div>
                              </td>
                            )}
                            {props.canEdit && (
                              <td data-col-kind="text" style={TD_CELL}>
                                {/* Отвязка двигателя от договора (промт КАРМАНА #1062):
                                    та же операция, что и в плане секции, — один обработчик
                                    и одни правила (место освобождается, деньги остаются). */}
                                <Button
                                  variant="ghost"
                                  tone="neutral"
                                  size="sm"
                                  onClick={() => void detachEngineFromContract(engine.id)}
                                  title="Снять привязку двигателя к договору: место освободится, деньги на месте останутся"
                                >
                                  Отвязать
                                </Button>
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </CardTable>
                </div>

              ) : null}
              {/* Кнопка добавления позиции — одна на карточку (промт КАРМАНА #877, п.1):
                  она живёт в шапке карточки и открывает единый диалог с тремя видами. */}
            </SectionCard>
          ) : null}

          </div>
          {/* Авансы и расчёт по двигателям (промты КАРМАНА #18/#19): сводка «кто сколько
              должен» по разделам — та же ведомость, что владелец вёл руками в Excel,
              но строки берутся из данных программы (план, платежи, карточки двигателей). */}
          <div data-card-tab="finance" hidden={activeTab !== 'finance'} style={{ gap: 16, minWidth: 0, ...(activeTab === 'finance' ? { display: 'grid' } : {}) }}>
          <ContractEngineFinance
            contractPayments={contractPayments}
            engines={relatedEngines}
            sections={committedSectionsForFinance}
            plan={plannedSectionsOf(committedSectionsForFinance)}
            canEdit={props.canEdit}
            slotSelection={slotSelection}
            onToggleSlots={toggleSlots}
            {...(props.onOpenEngine ? { onOpenEngine: props.onOpenEngine } : {})}
            onDistribute={async (payload, kind, date, note, slotIds) => {
              if (payload.mode === 'amount') await distributeToSlots(slotIds, payload.amountKop, kind, date, note);
              else await distributePercentToSelectedSlots(slotIds, payload.percent, kind, date, note);
            }}
            repairDays={effectiveRepairDays(sections)}
            vatPercentBySection={vatPercentBySection}
            onSaveNote={saveEngineNote}
            customerName={customerOptions.find((o) => o.id === sections?.primary.customerId)?.label ?? ''}
          />
          </div>
          <div data-card-tab="parts" hidden={activeTab !== 'parts'} style={{ gap: 16, minWidth: 0, ...(activeTab === 'parts' ? { display: 'grid' } : {}) }}>
          <SectionCard className="entity-card-span-full" title="Детали" style={{ borderRadius: 0, padding: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <div style={{ fontSize: 12, color: 'var(--subtle)' }}>
                План: {contractProgress?.partPlannedCount ?? 0} · Исполнено: {contractProgress?.rawPartCompletedCount ?? 0}
              </div>
              <Button
                variant="ghost"
                tone="neutral"
                size="sm"
                onClick={() => setExpandedBlocks((prev) => toggleExpanded(prev, 'contractParts'))}
              >
                {expandedBlocks.contractParts === false ? 'Развернуть' : 'Свернуть'}
              </Button>
            </div>
            {partsExecutionStatus ? (
              <div style={{ marginTop: 10, color: partsExecutionStatus.startsWith('Ошибка') ? 'var(--danger)' : 'var(--subtle)', fontSize: 12 }}>
                {partsExecutionStatus}
              </div>
            ) : null}
            {expandedBlocks.contractParts !== false && (
              <div style={{ marginTop: 12, display: 'grid', gap: 12 }}>
                <ListCount total={executionParts.length} shown={executionParts.length} />
                <CardTable className="list-table" scopeRef={executionPartsReorder.scopeRef}>
                  <colgroup>
                    <col />
                    <col />
                    <col style={{ width: 120 }} />
                    <col style={{ width: 140 }} />
                    <col style={{ width: 150 }} />
                    {props.canEdit && <col style={{ width: 124 }} />}
                  </colgroup>
                  <thead>
                    <tr>
                      <RowNumberHeaderCell style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)' }} />
                      <th style={{ textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid var(--border)' }} data-col-kind="name">Деталь</th>
                      <th className="num" data-col-kind="num" title="План">План</th>
                      <th className="num" data-col-kind="num" title="Исполнено">Исполнено</th>
                      <th className="num" data-col-kind="num" title="Приход по контракту (факт)">Приход</th>
                      {props.canEdit && <th style={{ textAlign: 'center', width: 120 }}>Действия</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {executionParts.map((row, idx) => {
                      const label = partOptions.find((option) => option.id === row.partId)?.label ?? row.partId;
                      // План — в договоре, факт — в приходах по контракту (промт КАРМАНА #877, п.15).
                      const receivedQty = receivedQtyByPositionId.get(String(row.partId)) ?? 0;
                      const writtenOffQty = writtenOffQtyByPositionId.get(String(row.partId)) ?? 0;
                      const receiptState = contractPositionReceiptState(row.plannedQty, receivedQty);
                      return (
                        <tr
                          key={row.partId}
                          // Маркер строки для кита перестановки (промт КАРМАНА #67).
                          data-list-row="true"
                          data-list-row-key={executionPartsReorder.keys[idx] ?? ''}
                          style={executionPartsReorder.rowStyle(executionPartsReorder.keys[idx] ?? '')}
                          onDragOver={executionPartsReorder.onDragOver}
                          onDrop={executionPartsReorder.onDrop}
                        >
                          <RowNumberCell n={idx + 1} style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)' }} />
                          <td data-col-kind="name" style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)' }}>
                            {row.partId && props.onOpenPart ? (
                              <button
                                type="button"
                                onClick={() => props.onOpenPart?.(row.partId)}
                                style={{ padding: 0, border: 'none', background: 'transparent', color: 'var(--info)', cursor: 'pointer', font: 'inherit' }}
                              >
                                {label}
                              </button>
                            ) : (
                              label
                            )}
                          </td>
                          <td className="num" data-col-kind="num">
                            <NumericField
                              min={0}
                              value={row.plannedQty}
                              disabled={!props.canEdit}
                              onChange={(next) => updateExecutionPart(idx, { plannedQty: next })}
                              width={100}
                            />
                          </td>
                          <td className="num" data-col-kind="num">
                            <NumericField
                              min={0}
                              value={row.completedQty}
                              disabled={!props.canEdit}
                              onChange={(next) => updateExecutionPart(idx, { completedQty: next })}
                              width={120}
                            />
                          </td>
                          <td className="num" data-col-kind="num">
                            <span title={`${CONTRACT_POSITION_RECEIPT_STATE_LABELS[receiptState]}${writtenOffQty > 0 ? `, списано ${writtenOffQty}` : ''}`}>
                              {receivedQty}
                              <span style={{ color: 'var(--subtle)', fontSize: 12, marginLeft: 4 }}>
                                {CONTRACT_POSITION_RECEIPT_STATE_LABELS[receiptState]}
                              </span>
                            </span>
                          </td>
                          {props.canEdit && (
                            <td style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)', textAlign: 'center' }}>
                              <div style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                                <ListReorderHandle
                                  {...executionPartsReorder.handleProps(executionPartsReorder.keys[idx] ?? '', {
                                    label: `деталь ${idx + 1}`,
                                  })}
                                />
                                <Button variant="ghost" tone="danger" size="sm" onClick={() => removeExecutionPart(idx)}>
                                  ×
                                </Button>
                              </div>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                    {executionParts.length === 0 && (
                      <tr>
                        <td colSpan={props.canEdit ? 6 : 5} style={{ padding: 12, color: 'var(--subtle)', fontSize: 13 }}>
                          Нет деталей исполнения
                        </td>
                      </tr>
                    )}
                  </tbody>
                </CardTable>

                {/* Добавление позиции — одна кнопка на карточку (промт КАРМАНА #877, п.1).
                    Своей кнопки «Добавить деталь» здесь больше нет: деталь и изделие
                    добавляются в контракт приходом на склад по этому договору. */}
              </div>
            )}
          </SectionCard>
          {/* Обратный след: складские документы по этому контракту (промт КАРМАНА #877, п.10).
              Без этого связь жила только в шапке документа и её нельзя было увидеть из договора. */}
          <SectionCard className="entity-card-span-full" title="Складские документы по контракту" style={{ borderRadius: 0, padding: 16 }}>
            {contractDocuments.length === 0 ? (
              <div style={{ color: 'var(--subtle)', fontSize: 13 }}>
                По контракту ещё нет складских документов — приходов и списаний не заведено.
              </div>
            ) : (
              <CardTable className="list-table">
                <thead>
                  <tr>
                    <th style={{ textAlign: 'left' }}>Дата</th>
                    <th style={{ textAlign: 'left' }}>Документ</th>
                    <th style={{ textAlign: 'left' }}>Тип</th>
                    <th style={{ textAlign: 'left' }}>Режим прихода</th>
                    <th style={{ textAlign: 'left' }}>Позиции</th>
                    <th className="num" style={{ textAlign: 'right' }}>Кол-во</th>
                    <th style={{ textAlign: 'left' }}>Статус</th>
                  </tr>
                </thead>
                <tbody>
                  {contractDocuments.map((doc) => (
                    <tr key={doc.id} data-list-row="true">
                      <td style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)' }}>
                        {doc.docDate ? formatMoscowDateTime(doc.docDate) : '—'}
                      </td>
                      <td style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)' }}>{doc.docNo}</td>
                      <td style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)' }}>
                        {warehouseDocTypeLabel(doc.docType)}
                      </td>
                      <td style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)' }}>
                        {doc.sourceTypeLabel ?? WAREHOUSE_INCOMING_SOURCE_LABELS[doc.sourceType as never] ?? '—'}
                      </td>
                      <td style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)' }}>
                        {doc.lines.length === 0
                          ? '—'
                          : doc.lines.map((line) => `${line.name ?? line.nomenclatureId ?? 'позиция'} × ${line.qty}`).join(', ')}
                      </td>
                      <td className="num" style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)', textAlign: 'right' }}>
                        {doc.totalQty}
                      </td>
                      <td style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)' }}>
                        {warehouseDocumentStatusLabel(doc.status)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </CardTable>
            )}
          </SectionCard>

          </div>
          <div data-card-tab="accounting" hidden={activeTab !== 'accounting'} style={{ gap: 16, minWidth: 0, ...(activeTab === 'accounting' ? { display: 'grid' } : {}) }}>
          <SectionCard className="entity-card-span-full" title="Реквизиты ГОЗ (бухгалтерия)" style={{ borderRadius: 0, padding: 16 }}>
            <FormGrid columns="repeat(2, minmax(240px, 1fr))" gap={10}>
              <FormField label="Наименование (ГОЗ)" fullWidth>
                <Input
                  value={accountingForm.gozName}
                  disabled={!props.canEdit}
                  onChange={(e) => { dirtyRef.current = true; setAccountingForm((s) => ({ ...s, gozName: e.target.value })); }}
                  style={{ width: '100%' }}
                />
              </FormField>
              <FormField label="ИГК">
                <Input
                  value={accountingForm.igk}
                  disabled={!props.canEdit}
                  onChange={(e) => { dirtyRef.current = true; setAccountingForm((s) => ({ ...s, igk: e.target.value })); }}
                  style={{ width: '100%' }}
                />
              </FormField>
              <FormField label="Есть файлы">
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minHeight: 36 }}>
                  <input
                    type="checkbox"
                    checked={accountingForm.hasFiles}
                    disabled={!props.canEdit}
                    onChange={(e) => { dirtyRef.current = true; setAccountingForm((s) => ({ ...s, hasFiles: e.target.checked })); }}
                  />
                  <span>{accountingForm.hasFiles ? 'Да' : 'Нет'}</span>
                </label>
              </FormField>
              <FormField label="Отдельный счет (реквизиты)" fullWidth>
                <Input
                  value={accountingForm.separateAccountRaw}
                  disabled={!props.canEdit}
                  onChange={(e) => setAccountingForm((s) => ({ ...s, separateAccountRaw: e.target.value }))}
                  style={{ width: '100%' }}
                />
              </FormField>
              <FormField label="Отдельный счет (номер)">
                <Input
                  value={accountingForm.separateAccountNumber}
                  disabled={!props.canEdit}
                  onChange={(e) => setAccountingForm((s) => ({ ...s, separateAccountNumber: e.target.value }))}
                  style={{ width: '100%' }}
                />
              </FormField>
              <FormField label="Отдельный счет (банк)">
                <Input
                  value={accountingForm.separateAccountBank}
                  disabled={!props.canEdit}
                  onChange={(e) => { dirtyRef.current = true; setAccountingForm((s) => ({ ...s, separateAccountBank: e.target.value })); }}
                  style={{ width: '100%' }}
                />
              </FormField>
              <FormField label="Комментарий" fullWidth>
                <Input
                  value={accountingForm.comment}
                  disabled={!props.canEdit}
                  onChange={(e) => { dirtyRef.current = true; setAccountingForm((s) => ({ ...s, comment: e.target.value })); }}
                  style={{ width: '100%' }}
                />
              </FormField>
            </FormGrid>
            {props.canEdit && (
              <div style={{ marginTop: 12, display: 'flex', justifyContent: 'flex-end' }}>
                <Button variant="ghost" tone="success" onClick={() => void saveAccountingFields({ reload: false })}>
                  Сохранить реквизиты ГОЗ
                </Button>
              </div>
            )}
          </SectionCard>

          <SectionCard className="entity-card-span-full" title="Сводка" style={{ borderRadius: 0, padding: 16 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(180px, 100%), 1fr))', gap: 16, marginTop: 12 }}>
              <div>
                <div style={{ fontSize: 12, color: 'var(--subtle)' }}>Кол-во</div>
                <div style={{ fontSize: 18, fontWeight: 600 }}>{totalQty}</div>
              </div>
              <div>
                <div style={{ fontSize: 12, color: 'var(--subtle)' }}>Сумма контракта</div>
                <div style={{ fontSize: 18, fontWeight: 600 }}>{formatRuMoney(totalSum)}</div>
              </div>
              <div>
                <div style={{ fontSize: 12, color: 'var(--subtle)' }}>Дней до окончания</div>
                <div style={{ fontSize: 18, fontWeight: 600 }}>{daysLeft != null ? daysLeft : '—'}</div>
              </div>
              <div>
                <div style={{ fontSize: 12, color: 'var(--subtle)' }}>Степень исполнения</div>
                <span
                  style={{
                    marginTop: 2,
                    display: 'inline-flex',
                    padding: '4px 10px',
                    borderRadius: 999,
                    fontWeight: 600,
                    fontSize: 12,
                    color: executionState.color,
                    background: executionState.background,
                    border: '1px solid rgba(17, 24, 39, 0.08)',
                  }}
                >
                  {executionState.state}
                </span>
              </div>
            </div>
            <div style={{ marginTop: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4, fontSize: 12, color: 'var(--subtle)' }}>
                <span>Прогресс выполнения</span>
                <span>{contractProgress != null ? Math.round(progressPct) + '%' : '—'}</span>
              </div>
              <div
                style={{
                  height: 8,
                  borderRadius: 0,
                  background: 'var(--border)',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    width: `${Math.min(100, Math.max(0, progressPct))}%`,
                    height: '100%',
                    background: progressVisual.barColor,
                    transition: 'width 0.2s',
                  }}
                />
              </div>
            </div>
          </SectionCard>

          </div>
          <div data-card-tab="files" hidden={activeTab !== 'files'} style={{ gap: 16, minWidth: 0, ...(activeTab === 'files' ? { display: 'grid' } : {}) }}>
          <div className="entity-card-span-full">
            <DocumentHistoryPanel entityId={props.contractId} canView={props.canViewAudit === true} />
            <AttachmentsPanel
              title="Вложения к контракту"
              value={contract.attributes?.attachments}
              canView={props.canViewFiles}
              canUpload={props.canUploadFiles && props.canEdit}
              scope={{ ownerType: 'contract', ownerId: contract.id, category: 'attachments' }}
              onChange={(next) => {
                // Перезагрузка — с сохранением несохранённых вкладок: полный
                // ресид здесь стирал введённое в «Контракт и ДС» (баг 10.10.2026).
                void setContractAttr('attachments', next).then(() => void loadContract({ keepUnsavedEdits: true }));
              }}
            />
          </div>

          {fileDefs.length > 0 && (
            <div className="entity-card-span-full">
              {fileDefs.map((def) => {
                const meta = parseMetaJson(def.metaJson);
                const category = typeof meta?.category === 'string' && meta.category.trim() ? String(meta.category) : def.code;
                return (
                  <AttachmentsPanel
                    key={def.id}
                    title={def.name}
                    value={contract.attributes?.[def.code]}
                    canView={props.canViewFiles}
                    canUpload={props.canUploadFiles && props.canEdit}
                    scope={{ ownerType: 'contract', ownerId: contract.id, category }}
                    onChange={(next) => {
                      void setContractAttr(def.code, next).then(() => void loadContract({ keepUnsavedEdits: true }));
                    }}
                  />
                );
              })}
            </div>
          )}
          </div>
        </div>
        {/* Единый диалог добавления позиции (промт КАРМАНА #877, п.1–2).
            Три вида — двигатель, деталь, изделие — из одной кнопки; слово «деталь»
            в названии кнопки не участвует, вид задаёт выбор в диалоге. */}
        {props.canEdit && addPositionOpen ? (
          <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 12, display: 'grid', gap: 10 }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <strong>Добавить позицию в контракт</strong>
              {(Object.keys(CONTRACT_POSITION_KIND_LABELS) as ContractPositionKind[]).map((kind) => (
                <Button
                  key={kind}
                  variant={addPositionKind === kind ? 'primary' : 'outline'}
                  tone="neutral"
                  size="sm"
                  onClick={() => {
                    setAddPositionKind(kind);
                    setPositionStatus('');
                  }}
                >
                  {CONTRACT_POSITION_KIND_LABELS[kind]}
                </Button>
              ))}
            </div>
            {positionStatus ? (
              <div style={{ color: positionStatus.startsWith('Ошибка') ? 'var(--danger)' : 'var(--subtle)', fontSize: 12 }}>
                {positionStatus}
              </div>
            ) : null}
            {addPositionKind === 'engine' ? (
              <div style={{ display: 'grid', gap: 8 }}>
                <div style={{ fontSize: 12, color: 'var(--subtle)' }}>
                  Двигатель садится в слот своей марки: пишется договор, секция и место по плану.
                </div>
                <EntityReferenceField
                  target="engine"
                  targetLabel="Двигатель"
                  value={null}
                  options={availableEngineOptions}
                  createLabel="Новый двигатель"
                  placeholder="Найти двигатель по номеру или марке"
                  onChange={(next) => {
                    const id = String(next ?? '').trim();
                    if (!id) return;
                    if (skipNextEngineAttachIdRef.current && skipNextEngineAttachIdRef.current === id) {
                      skipNextEngineAttachIdRef.current = '';
                      return;
                    }
                    void attachEngineToContract(id);
                  }}
                  onCreate={createAndOpenEngine}
                />
              </div>
            ) : null}
            {addPositionKind === 'part' ? (
              <div style={{ display: 'grid', gap: 8 }}>
                <div style={{ fontSize: 12, color: 'var(--subtle)' }}>
                  Деталь приходит на склад приходом по этому контракту. Если её нет в складской
                  номенклатуре, карточка заводится там же — приходовать нечего нельзя.
                </div>
                <EntityReferenceField
                  target="part"
                  targetLabel="Деталь"
                  value={null}
                  options={availablePartOptions}
                  createLabel="Новая деталь"
                  placeholder="Найти или создать деталь"
                  onChange={(next) => {
                    const id = String(next ?? '').trim();
                    if (!id) return;
                    const label = partOptions.find((option) => option.id === id)?.label ?? id;
                    void addPositionByReceipt({ partId: id, label });
                  }}
                  onCreate={(label) => createMasterDataItem('part', label)}
                  onQuickCreate={quickCreateMasterDataItem}
                />
              </div>
            ) : null}
            {addPositionKind === 'assembly' ? (
              <div style={{ display: 'grid', gap: 8 }}>
                <div style={{ fontSize: 12, color: 'var(--subtle)' }}>
                  Изделие — позиция складской номенклатуры (сборочная единица или полуфабрикат).
                  Она приходит на склад приходом по этому контракту.
                </div>
                <EntityReferenceField
                  target="nomenclature"
                  targetLabel="Изделие"
                  value={null}
                  options={assemblyPositions}
                  placeholder="Найти позицию номенклатуры"
                  onChange={(next) => {
                    const id = String(next ?? '').trim();
                    if (!id) return;
                    const label = assemblyPositions.find((option) => option.id === id)?.label ?? id;
                    void addPositionByReceipt({ nomenclatureId: id, label });
                  }}
                />
              </div>
            ) : null}
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Button variant="ghost" tone="neutral" size="sm" onClick={() => setAddPositionOpen(false)}>
                Закрыть
              </Button>
            </div>
          </div>
        ) : null}
    </EntityCardShell>
  );
}
