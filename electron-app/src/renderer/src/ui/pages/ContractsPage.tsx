import React, { useCallback, useEffect, useMemo, useState } from 'react';

import { Button } from '../components/Button.js';
import { ListColumnHeaderCell, type ColumnDescriptor } from '../components/ListColumnHeader.js';
import { ContractNumberText } from '../components/ContractNumberText.js';
import { ContractShortNumberText } from '../components/ContractShortNumberText.js';
import { PageToolbar, ToolbarPin } from '../components/PageToolbar.js';
// Кнопка «ИИваныч» в разделе — одна на всю программу (промт КАРМАНА #176, разрез 4).
import { AiSectionButton } from '../ai/AiSectionButton.js';
import { ListExportButtons } from '../components/ListExportButtons.js';
import { ListPrintDialog } from '../components/ListPrintDialog.js';
import { buildListPrintColumns } from '../utils/listPrintColumns.js';
import { useConfirm } from '../components/ConfirmContext.js';
import { ToolbarSearchField } from '../components/ToolbarSearchField.js';
import { ListContextMenu } from '../components/ListContextMenu.js';
import { ListRowThumbs } from '../components/ListRowThumbs.js';
import { TwoColumnList } from '../components/TwoColumnList.js';
import { useColumnLayout } from '../hooks/useColumnLayout.js';
import { useWindowWidth } from '../hooks/useWindowWidth.js';
import { useListColumnsMode } from '../hooks/useListColumnsMode.js';
import { useListSelection } from '../hooks/useListSelection.js';
import { useListBehaviorSettings } from '../hooks/useListBehaviorSettings.js';
import { ListLassoLayer } from '../components/ListLassoLayer.js';
import { sortArrow, toggleSort, useListUiState, usePersistedScrollTop, useSortedItems } from '../hooks/useListBehavior.js';
import { useLiveDataRefresh } from '../hooks/useLiveDataRefresh.js';
import { counterpartyLabel, loadCounterpartySources } from '../utils/counterpartyOptions.js';
import {
  CONTRACT_FACETS,
  CONTRACT_PAYMENTS_ATTR_CODE,
  HUMAN_LABEL_DASH,
  CONTRACT_KIND_LABELS,
  DEFAULT_CONTRACT_KIND,
  aggregateContractExecutionProgress,
  applyContractFacets,
  burningEnginesCount,
  contractFacetIsActive,
  describeFacetSelectionForRows,
  effectiveContractDueAt,
  effectiveRepairDays,
  engineKindRank,
  engineKindShortLabel,
  isEngineDoneForCountdown,
  parseContractPayments,
  sanitizeContractFacetSelection,
  type ContractFacetSelection,
  type ContractKind,
  type ContractSections,
  type FacetDescriptor,
  type FacetSelection,
  type ProgressLinkedItem,
  parseContractExecutionParts,
  parseContractSections,
  searchFieldOptionsForRows,
  type SearchFieldOption,
  shortContractDigits,
} from '@matricarmz/shared';

import { FacetFilter } from '../components/FacetFilter.js';
import { FacetPanelToggle } from '../components/FacetPanelToggle.js';
import { KindQuickFilter } from '../components/KindQuickFilter.js';
import { searchModeOf } from '../components/SearchModeToggle.js';
import { searchModeEmptyText } from '../components/SearchModeHint.js';
import { useSearchMode } from '../hooks/useSearchMode.js';
import { formatMoscowDate, formatMoscowDateTime, formatRuMoney } from '../utils/dateUtils.js';
import {
  buildCopyRowsStatus,
  buildDeleteConfirmMessage,
  buildDeleteRowsStatus,
  buildListContextMenuItems,
  copyRowsToClipboard,
  listCopyAction,
  listDeleteAction,
  listPrintAction,
  printRowsPreview,
  resolveMenuRows,
} from '../utils/listContextActions.js';
import { useCardContentIds } from '../hooks/useListDeepFilter.js';
import { useSearchField } from '../hooks/useSearchField.js';
import { matchesQueryInRecord, matchesQueryInSearchField } from '../utils/search.js';
import { safeJsonObject } from '../utils/safeJson.js';
import { isAndroidPlatform, tabletColumnLabel } from '../platform.js';
import { getContractProgressVisual } from '../utils/contractProgressVisual.js';
import { listCellKindProps, type ListColumnKind } from '../utils/listColumnKinds.js';
import { RowNumberCell, RowNumberHeaderCell } from '../components/RowNumberCell.js';
type Row = {
  id: string;
  number: string;
  internalNumber: string;
  counterparty: string;
  /** Поля ниже читает ступенчатый фильтр (`contractListFacets`). */
  kind?: ContractKind;
  customerId?: string;
  gozName?: string;
  gozIgk?: string;
  hasSeparateAccount?: boolean;
  hasFiles?: boolean;
  engineBrandNames?: string[];
  addonCount?: number;
  searchText?: string;
  dateMs: number | null;
  dueDateMs: number | null;
  contractAmount: number;
  updatedAt: number;
  daysLeft: number | null;
  progressPct: number | null;
  isFullyExecuted: boolean;
  enginesPlanned: number;
  enginesAccepted: number;
  enginesAtFactory: number;
  partsPlanned: number;
  partsCompleted: number;
  /** «Горящие» двигатели: срок ремонта по контракту в красной зоне (отсчёт с поступления на завод). */
  burningEngines: number;
  attachmentPreviews?: Array<{ id: string; name: string; mime: string | null }>;
};
type SortKey =
  | 'number'
  | 'internalNumber'
  | 'counterparty'
  | 'dateMs'
  | 'dueDateMs'
  | 'amount'
  | 'updatedAt'
  | 'progressPct'
  | 'daysLeft'
  | 'enginesPlanned'
  | 'enginesAccepted'
  | 'enginesAtFactory'
  | 'partsPlanned'
  | 'partsCompleted'
  | 'burningEngines'
  | 'kind';
type ContractsListUiState = {
  query: string;
  sortKey: SortKey;
  sortDir: 'asc' | 'desc';
  /** Легаси-тумблер превью: колонку теперь скрывают в шапке столбцов, поле больше не читается. */
  showPreviews?: boolean;
  /** Легаси-фильтр дат заключения: переезжает в ступень `signedAt`. */
  /** Ступенчатый фильтр: какие столбцы участвуют и что в них выбрано (пусто = все). */
  facetFields?: string[];
  facets?: ContractFacetSelection;
};

/** Марки контракта — из основного раздела и всех ДС: ступень отбирает по любой из них. */
function collectContractBrandNames(sections: ContractSections, nameById: Map<string, string>): string[] {
  const out = new Set<string>();
  for (const section of [sections.primary, ...sections.addons]) {
    for (const row of section.engineBrands) {
      const name = nameById.get(String(row.engineBrandId ?? ''));
      if (name) out.add(name);
    }
  }
  return [...out];
}

function sumMoneyItems(items: Array<{ qty: number; unitPrice: number }>) {
  return items.reduce<number>((acc, row) => {
    const qty = Number(row.qty);
    const unitPrice = Number(row.unitPrice);
    if (!Number.isFinite(qty) || !Number.isFinite(unitPrice)) return acc;
    return acc + qty * unitPrice;
  }, 0);
}

function getContractAmount(sections: ContractSections): number {
  let total = 0;
  total += sumMoneyItems(sections.primary.engineBrands);
  total += sumMoneyItems(sections.primary.parts);
  for (const addon of sections.addons) {
    total += sumMoneyItems(addon.engineBrands);
    total += sumMoneyItems(addon.parts);
  }
  return total;
}

/**
 * Дата → ключ суток «yyyy-mm-dd» для отсчёта срока ремонта (тот же формат, что ждёт
 * `countdownStatus`). Геттеры локальные, а не UTC-срез: `arrival_date` карточка пишет
 * как локальную полночь, и `toISOString()` сдвинул бы дату поступления на сутки назад.
 */
function isoDayKey(value: number | Date): string {
  const d = value instanceof Date ? value : new Date(value);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function normalizeContractNumber(value: unknown): string {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function collectProgressContractNumbers(sections: ContractSections): Set<string> {
  const out = new Set<string>();
  const primary = normalizeContractNumber(sections.primary.number);
  if (primary) out.add(primary);
  for (const addon of sections.addons) {
    const addonNumber = normalizeContractNumber(addon.number);
    if (addonNumber) out.add(addonNumber);
  }
  return out;
}

function toAttachmentPreviews(raw: unknown): Array<{ id: string; name: string; mime: string | null }> {
  if (!Array.isArray(raw)) return [];
  const previews: Array<{ id: string; name: string; mime: string | null }> = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    if (entry.isObsolete === true) continue;
    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (!id || !name) continue;
    const mime = typeof entry.mime === 'string' ? entry.mime : null;
    previews.push({ id, name, mime });
    if (previews.length >= 5) break;
  }
  return previews;
}

function collectAttachmentPreviews(attrs: Record<string, unknown>): Array<{ id: string; name: string; mime: string | null }> {
  const out: Array<{ id: string; name: string; mime: string | null }> = [];
  const seen = new Set<string>();
  for (const value of Object.values(attrs)) {
    const previews = toAttachmentPreviews(value);
    for (const preview of previews) {
      if (seen.has(preview.id)) continue;
      seen.add(preview.id);
      out.push(preview);
      if (out.length >= 5) return out;
    }
  }
  return out;
}

function getProgressBarStyle(row: Row): { style: React.CSSProperties; textColor: string; hoverable: boolean } {
  const visual = getContractProgressVisual({
    progressPct: row.progressPct,
    dateMs: row.dateMs,
    dueDateMs: row.dueDateMs,
    isFullyExecuted: row.isFullyExecuted,
    isOverdue: row.daysLeft != null && row.daysLeft < 0 && !row.isFullyExecuted,
  });

  // Полностью исполнен — синий фон, белый текст
  if (row.isFullyExecuted) {
    return {
      style: { backgroundColor: 'rgba(59, 130, 246, 0.85)' },
      textColor: '#fff',
      hoverable: false,
    };
  }

  const isOverdue = row.daysLeft != null && row.daysLeft < 0;

  // Контракт ещё не начат (0% исполнения) — белый фон, чёрные или красные буквы
  if (row.progressPct == null || row.progressPct <= 0) {
    return {
      style: { backgroundColor: '#fff' },
      textColor: isOverdue ? '#dc2626' : '#111827',
      hoverable: true,
    };
  }

  // Частично исполнен — градиент: тёмная заполненная часть с белым текстом,
  // незаполненная часть — белый фон с чёрными/красными буквами.
  // Используем два слоя: gradient для фона + отдельный подход для текста.
  // Поскольку текст один на всю ячейку, используем подход:
  // если прогресс > 70% и лаг >= 30 — весь текст белый на тёмном фоне,
  // иначе — прогресс-бар с transparent gradient поверх белого фона.
  const pct = visual.execPct.toFixed(2);

  // Если большая часть уже выполнена — тёмный фон на всю ячейку
  if (visual.execPct > 70 && (visual.lag ?? 0) >= 30) {
    return {
      style: {
        background: `linear-gradient(to right, ${visual.barColor} ${pct}%, ${visual.barColor}33 ${pct}%)`,
      },
      textColor: '#fff',
      hoverable: false,
    };
  }

  // Стандартный случай: прозрачный градиент поверх белого фона
  // Текст — чёрный (или красный если просрочен) на белой части,
  // но поскольку текст один — берём цвет для незаполненной части.
  return {
    style: {
      backgroundColor: '#fff',
      background: `linear-gradient(to right, ${visual.barColor}22 ${pct}%, transparent ${pct}%)`,
    },
    textColor: isOverdue ? '#dc2626' : '#111827',
    hoverable: true,
  };
}

/**
 * Поля, которые предлагает кнопка «где искать» в списке контрактов (промт КАРМАНА #138).
 *
 * Из общего реестра (`shared/src/domain/searchFields.ts`), но только те, что в строке
 * контракта ЕСТЬ: строка списка и строка справочника — разные формы, и поле, которого
 * в строке нет, обещало бы пустую выдачу.
 */
function contractFieldOptionsOf(rows: unknown[]): SearchFieldOption[] {
  return searchFieldOptionsForRows('contract', rows);
}

export function ContractsPage(props: {
  onOpen: (id: string) => Promise<void>;
  canCreate: boolean;
  canDelete: boolean;
}) {
  const { confirm } = useConfirm();
  const [rows, setRows] = useState<Row[]>([]);
  const [status, setStatus] = useState<string>('');
  const [menu, setMenu] = useState<{ x: number; y: number; targetIds: string[]; bulk: boolean } | null>(null);
  const { state: listState, patchState } = useListUiState<ContractsListUiState>('list:contracts', {
    query: '',
    sortKey: 'updatedAt' as SortKey,
    sortDir: 'desc' as const,
  });
  const { containerRef, onScroll } = usePersistedScrollTop('list:contracts');
  const query = String(listState.query ?? '');
  const [contractTypeId, setContractTypeId] = useState<string>('');
  const width = useWindowWidth();
  const { isMultiColumn } = useListColumnsMode();
  const twoCol = isMultiColumn && width >= 1400;

  const loadContracts = useCallback(async (opts?: { silent?: boolean }) => {
    const silent = opts?.silent === true;
    try {
      if (!silent) setStatus('Загрузка…');
      const types = await window.matrica.admin.entityTypes.list();
      const type = (types as any[]).find((t) => String(t.code) === 'contract') ?? null;
      if (!type?.id) {
        setContractTypeId('');
        setRows([]);
        setStatus('Справочник «Контракты» не найден (contract).');
        return;
      }
      setContractTypeId(String(type.id));
      const listRaw = await window.matrica.admin.entities.listByEntityType(String(type.id));
      const eavRows = Array.isArray(listRaw) ? (listRaw as any[]) : [];
      // Строгие договоры читаются ДО проверки «список пуст»: договор, заведённый через
      // строгую дверь, EAV-строки не имеет вовсе, и список его не показывал — при том,
      // что поле выбора договора (карточка двигателя) читает строгую реплику и показывает
      // (29.12.2026, клиент sapegin: «договор то есть, то нет»).
      const strictResult = await window.matrica.contracts.contract.list().catch(() => null);
      const strictRows =
        strictResult && strictResult.ok && Array.isArray(strictResult.rows) ? strictResult.rows : [];
      const eavIds = new Set(eavRows.map((row) => String(row?.id ?? '')).filter(Boolean));
      const strictOnlyRows = strictRows
        .filter((row) => !eavIds.has(String(row?.id ?? '')))
        .map((row) => ({
          id: String(row.id),
          displayName: '',
          searchText: '',
          updatedAt: Number(row.updated_at ?? 0),
        }));
      const rowsAll = [...eavRows, ...strictOnlyRows];
      if (rowsAll.length === 0) {
        setRows([]);
        setStatus('');
        return;
      }

      const customerType = (types as any[]).find((t) => String(t.code) === 'customer') ?? null;
      // Имя заказчика — из того же мержа «строгая таблица + EAV», что и список
      // контрагентов: ядро контрагента живёт в erp_counterparties, и у строгой
      // записи в EAV названия нет. Раньше здесь читался только EAV — договор
      // показывал «(без названия)» / «—», хотя контрагент в списке есть.
      const counterpartySources =
        customerType?.id != null
          ? await loadCounterpartySources(String(customerType.id)).catch(() => null)
          : null;
      const customerById = new Map<string, string>();
      for (const row of counterpartySources?.merged ?? []) {
        if (!row?.id) continue;
        customerById.set(
          String(row.id),
          counterpartyLabel(row, counterpartySources!.strictById) || '(без названия)',
        );
      }

      // Атрибуты всех договоров одним вызовом — вместо запроса на каждую строку списка.
      const contractAttrsRows = await window.matrica.admin.entities
        .listByEntityTypeWithAttrs(String(type.id))
        .catch(() => []);
      const attrsById = new Map(
        contractAttrsRows.map((r) => [String(r.id), (r as any).attributes ?? {}] as const),
      );
      // Реквизиты договора — из строгой таблицы `erp_contracts`, как в карточке. Раньше
      // список читал легаси-EAV, и правка в карточке до списка не доезжала. EAV остаётся
      // запасным путём и источником вложений (превью файлов). Строки строгой таблицы
      // загружены выше — до проверки «список пуст».
      const strictById = new Map(strictRows.map((r) => [String(r.id), r] as const));

      // Марки нужны ступени «Марка в контракте»: в разделах лежат только их идентификаторы.
      const brandType = (types as any[]).find((t) => String(t.code) === 'engine_brand') ?? null;
      const brandRows =
        brandType?.id != null ? await window.matrica.admin.entities.listByEntityType(String(brandType.id)).catch(() => []) : [];
      const engineBrandNameById = new Map<string, string>();
      for (const row of brandRows) {
        if (!row?.id) continue;
        engineBrandNameById.set(String(row.id), String(row.displayName ?? ''));
      }

      const engines = await window.matrica.engines.list();
      const linkedItemsByContractId = new Map<string, Array<Pick<ProgressLinkedItem, 'statusFlags' | 'lastStageCode' | 'lastStageAt'>>>();
      const repairedEngineIds = new Set<string>();
      // Точка отсчёта срока ремонта — дата поступления двигателя на завод, а она лежит
      // в карточке двигателя, не в слоте платежей. Карту строим один раз на весь список:
      // двигателей на заводе тысячи, а контрактов сотни — пересобирать её на каждый
      // контракт значило бы пройти список двигателей сотню раз.
      const arrivalIsoByEngineId = new Map<string, string>();
      // Дата последней работы — тем же одним проходом: счётчик горящих не должен считать
      // карточки, которыми давно никто не занимается (владелец 22.09.2026).
      const lastActivityIsoByEngineId = new Map<string, string>();
      for (const item of Array.isArray(engines) ? engines : []) {
        const engineId = String(item.id);
        if (isEngineDoneForCountdown(item)) repairedEngineIds.add(engineId);
        const arrivalMs = typeof item.arrivalDate === 'number' && Number.isFinite(item.arrivalDate) ? item.arrivalDate : null;
        if (arrivalMs != null && arrivalMs > 0) arrivalIsoByEngineId.set(engineId, isoDayKey(arrivalMs));
        const lastActivityMs =
          typeof item.lastActivityAt === 'number' && Number.isFinite(item.lastActivityAt) ? item.lastActivityAt : null;
        if (lastActivityMs != null && lastActivityMs > 0) lastActivityIsoByEngineId.set(engineId, isoDayKey(lastActivityMs));
        const contractId = String(item.contractId ?? '');
        if (!contractId) continue;
        const bucket = linkedItemsByContractId.get(contractId) ?? [];
        bucket.push({ statusFlags: item.statusFlags ?? null, lastStageCode: item.lastStageCode ?? null, lastStageAt: item.lastStageAt ?? null });
        linkedItemsByContractId.set(contractId, bucket);
      }
      const todayIso = isoDayKey(Date.now());

      const contractIdsByNumber = new Map<string, Set<string>>();
      const addContractNumberKey = (id: string, value: unknown) => {
        const numberKey = normalizeContractNumber(value ?? '');
        if (!id || !numberKey) return;
        const bucket = contractIdsByNumber.get(numberKey) ?? new Set<string>();
        bucket.add(id);
        contractIdsByNumber.set(numberKey, bucket);
      };
      for (const row of rowsAll) {
        addContractNumberKey(String(row?.id ?? ''), row?.displayName ?? '');
      }
      // Номер строгого договора в EAV-подписи может отсутствовать (строгой строки в EAV
      // нет вовсе) — индексируем его из строгой таблицы, иначе «родственные» договоры по
      // номеру не нашлись бы.
      for (const row of strictRows) {
        const id = String(row?.id ?? '');
        addContractNumberKey(id, row?.number ?? '');
        addContractNumberKey(id, row?.internal_number ?? '');
      }

      const details = await Promise.all(
        rowsAll.map(async (row: any) => {
          try {
            // Реквизиты договора — из строгой таблицы (как в карточке); EAV — запасной
            // путь и источник вложений. Атрибуты всех договоров — ОДНИМ вызовом: раньше
            // на каждую строку списка уходил отдельный `admin.entities.get` (N+1), и на
            // сотне договоров это сотня походов в главный процесс.
            const eavAttrs = attrsById.get(String(row.id)) ?? {};
            const strict = strictById.get(String(row.id));
            const attrs = strict
              ? {
                  ...eavAttrs,
                  ...(strict.sections_json ? { contract_sections: safeJsonObject(strict.sections_json) } : {}),
                  ...(strict.execution_parts_json
                    ? { contract_execution_parts: safeJsonObject(strict.execution_parts_json) }
                    : {}),
                  ...(strict.payments_json ? { [CONTRACT_PAYMENTS_ATTR_CODE]: strict.payments_json } : {}),
                  ...(strict.number ? { number: strict.number } : {}),
                  ...(strict.internal_number ? { internal_number: strict.internal_number } : {}),
                  ...(strict.signed_at != null ? { date: strict.signed_at } : {}),
                  ...(strict.goz_name ? { goz_name: strict.goz_name } : {}),
                  ...(strict.goz_igk ? { goz_igk: strict.goz_igk } : {}),
                  ...(strict.goz_separate_account_number
                    ? { goz_separate_account_number: strict.goz_separate_account_number }
                    : {}),
                }
              : eavAttrs;
            const attachmentPreviews = collectAttachmentPreviews(attrs);
            const sections = parseContractSections(attrs);
            const executionParts = parseContractExecutionParts(attrs);
            const numberRaw = (sections.primary.number || attrs.number) ?? row.displayName ?? '';
            const internalRaw = (sections.primary.internalNumber || attrs.internal_number) ?? '';
            const dateMs = sections.primary.signedAt ?? (typeof attrs.date === 'number' ? Number(attrs.date) : null);
            const dueDateMs = effectiveContractDueAt(sections);
            const daysLeft = dueDateMs != null ? Math.ceil((dueDateMs - Date.now()) / (24 * 60 * 60 * 1000)) : null;

            const contractAmount = getContractAmount(sections);
            // Заказчик — только названием: id здесь был бы тем самым «номером вместо
            // наименования» в выгрузке. Нет в справочнике — прочерк, а не идентификатор.
            const counterparty = sections.primary.customerId ? customerById.get(sections.primary.customerId) ?? HUMAN_LABEL_DASH : HUMAN_LABEL_DASH;
            const progressNumberKeys = collectProgressContractNumbers(sections);
            if (progressNumberKeys.size === 0) {
              const fallback = normalizeContractNumber(numberRaw);
              if (fallback) progressNumberKeys.add(fallback);
            }
            const relatedContractIds = new Set<string>([String(row.id)]);
            for (const numberKey of progressNumberKeys) {
              const byNumber = contractIdsByNumber.get(numberKey);
              if (!byNumber) continue;
              for (const relatedId of byNumber) relatedContractIds.add(relatedId);
            }
            const relatedItems: Array<Pick<ProgressLinkedItem, 'statusFlags' | 'lastStageCode' | 'lastStageAt'>> = [];
            for (const relatedId of relatedContractIds) {
              const bucket = linkedItemsByContractId.get(relatedId);
              if (bucket?.length) relatedItems.push(...bucket);
            }
            const progress = aggregateContractExecutionProgress({
              sections,
              engineItems: relatedItems,
              executionParts,
            });
            const progressPct = progress?.progressPct ?? null;
            const isFullyExecuted = Boolean(progressPct != null && progressPct >= 100);

            let enginesAtFactory = 0;
            for (const item of relatedItems) {
              const flags = item.statusFlags ?? {};
              const stageCode = String(item.lastStageCode ?? '').trim().toLowerCase();
              const stageAt = typeof item.lastStageAt === 'number' && Number.isFinite(item.lastStageAt) && item.lastStageAt > 0 ? item.lastStageAt : null;
              // Шаг 8/2: место из единого списка бьёт замороженные флаги, но только
              // датированное (бездатый этап — план, а не факт). На заводе и в работе —
              // этап до отгрузки; отгружен — shipped/accepted.
              const arrivedAtFactory =
                flags.status_storage_received === true ||
                flags.status_repair_started === true ||
                flags.status_repaired === true ||
                (stageAt !== null && stageCode !== '' && stageCode !== 'shipped' && stageCode !== 'accepted');
              const shippedOut =
                flags.status_customer_sent === true ||
                flags.status_customer_accepted === true ||
                (stageAt !== null && (stageCode === 'shipped' || stageCode === 'accepted'));
              if (arrivedAtFactory && !shippedOut) enginesAtFactory += 1;
            }

            return {
              id: String(row.id),
              number: numberRaw == null ? '' : String(numberRaw),
              internalNumber: internalRaw == null ? '' : String(internalRaw),
              counterparty,
              // Поля ниже читают ступени фильтра — они уже разобраны из карточки выше,
              // отдельного запроса не стоят.
              ...(sections.primary.kind ? { kind: sections.primary.kind } : {}),
              customerId: sections.primary.customerId ?? '',
              gozName: String(attrs.goz_name ?? ''),
              gozIgk: String(attrs.goz_igk ?? ''),
              hasSeparateAccount: Boolean(String(attrs.goz_separate_account_number ?? '').trim()),
              hasFiles: attachmentPreviews.length > 0 || attrs.has_files === true,
              engineBrandNames: collectContractBrandNames(sections, engineBrandNameById),
              addonCount: sections.addons.length,
              searchText: row.searchText ? String(row.searchText) : '',
              dueDateMs,
              contractAmount,
              dateMs,
              // Дата изменения — из strict: она меняется при правке договора, а дата
              // EAV-сущности — при правке самой карточки справочника.
              updatedAt: Number(strict?.updated_at ?? row.updatedAt ?? 0),
              daysLeft,
              progressPct,
              isFullyExecuted,
              enginesPlanned: Number(progress?.enginePlannedCount ?? 0),
              enginesAccepted: Number(progress?.engineAcceptedCount ?? 0),
              enginesAtFactory,
              partsPlanned: Number(progress?.partPlannedCount ?? 0),
              partsCompleted: Number(progress?.partCompletedCount ?? 0),
              burningEngines: burningEnginesCount(
                parseContractPayments(attrs[CONTRACT_PAYMENTS_ATTR_CODE]),
                todayIso,
                repairedEngineIds,
                // Срок берём из этого контракта: у каждого он свой (владелец 22.09.2026).
                { arrivalIsoByEngineId, lastActivityIsoByEngineId, days: effectiveRepairDays(sections) },
              ),
              ...(attachmentPreviews.length > 0 ? { attachmentPreviews } : {}),
            };
          } catch {
            return {
              id: String(row.id),
              number: row.displayName ? String(row.displayName) : '(без номера)',
              internalNumber: '',
              counterparty: '—',
              searchText: row.searchText ? String(row.searchText) : '',
              dueDateMs: null,
              contractAmount: 0,
              dateMs: null,
              updatedAt: Number(row.updatedAt ?? 0),
              daysLeft: null,
              progressPct: null,
              isFullyExecuted: false,
              enginesPlanned: 0,
              enginesAccepted: 0,
              enginesAtFactory: 0,
              partsPlanned: 0,
              partsCompleted: 0,
              burningEngines: 0,
            };
          }
        }),
      );
      setRows(details);
      if (!silent) setStatus('');
    } catch (e) {
      if (!silent) setStatus(`Ошибка: ${String(e)}`);
    }
  }, []);

  useEffect(() => {
    void loadContracts();
  }, [loadContracts]);

  useLiveDataRefresh(
    useCallback(async () => {
      await loadContracts({ silent: true });
    }, [loadContracts]),
    { intervalMs: 15000, domains: ['contracts', 'directories', 'engines'] },
  );

  // Верхний поиск: поля строки + внутрь карточки (EAV).
  const { similar: searchSimilar, toggle: toggleSearchMode, reset: resetSearchMode } = useSearchMode({ query });
  const searchMode = searchModeOf(searchSimilar);
  // Выбор поля — «где искать» (промт КАРМАНА #138): сужает выдачу до совпадений ПО
  // ВЫБРАННОМУ полю. Отдельный переключатель от режима поиска.
  const { choice: fieldChoice, fieldId, select: selectField } = useSearchField({ kind: 'contract', query });
  const contractFieldOptions = useMemo(() => contractFieldOptionsOf(rows), [rows]);
  const getRowId = useCallback((row: { id: string }) => String(row.id), []);
  // Поиск внутри карточки поля совпадения не называет — при выбранном поле он выключен.
  const deepIds = useCardContentIds(rows, getRowId, query, !fieldId);
  // Поиск отбирает первым, ступени — вторым: варианты ступеней считаются по найденному.
  const searched = useMemo(
    () =>
      fieldId
        ? rows.filter((row) => matchesQueryInSearchField(query, row, 'contract', fieldId, searchMode))
        : rows.filter((row) => matchesQueryInRecord(query, row, undefined, searchMode) || (deepIds?.has(String(row.id)) ?? false)),
    [rows, query, deepIds, searchMode, fieldId],
  );

  // Старых полей дат заключения в тулбаре больше нет (владелец 08.09.2026): отбор по дате
  // живёт ступенью «Дата заключения». Сохранённую границу не переносим — снять её было бы нечем.
  const facets = useMemo<ContractFacetSelection>(() => sanitizeContractFacetSelection(listState.facets), [listState.facets]);
  const facetFields = useMemo<string[]>(() => {
    const raw = Array.isArray(listState.facetFields) ? listState.facetFields : [];
    const known = raw.filter((id) => CONTRACT_FACETS.some((f) => f.id === id));
    const active = CONTRACT_FACETS.filter((f) => contractFacetIsActive(facets, f.id)).map((f) => f.id);
    // Ступень с выбранными значениями показываем всегда: иначе отбор идёт, а чем — не видно.
    return Array.from(new Set([...known, ...active]));
  }, [listState.facetFields, facets]);

  const filtered = useMemo(() => applyContractFacets(searched, facets), [searched, facets]);

  const sorted = useSortedItems(
    filtered,
    listState.sortKey as SortKey,
    listState.sortDir,
    (row, key) => {
      if (key === 'number') return String(row.number ?? '').toLowerCase();
      if (key === 'internalNumber') return String(row.internalNumber ?? '').toLowerCase();
      if (key === 'counterparty') return String(row.counterparty ?? '').toLowerCase();
      if (key === 'dateMs') return Number(row.dateMs ?? 0);
      if (key === 'dueDateMs') return Number(row.dueDateMs ?? 0);
      if (key === 'amount') return Number(row.contractAmount ?? 0);
      if (key === 'progressPct') return Number(row.progressPct ?? -1);
      if (key === 'daysLeft') return Number(row.daysLeft ?? Number.MAX_SAFE_INTEGER);
      if (key === 'enginesPlanned') return Number(row.enginesPlanned ?? 0);
      if (key === 'enginesAccepted') return Number(row.enginesAccepted ?? 0);
      if (key === 'enginesAtFactory') return Number(row.enginesAtFactory ?? 0);
      if (key === 'partsPlanned') return Number(row.partsPlanned ?? 0);
      if (key === 'partsCompleted') return Number(row.partsCompleted ?? 0);
      if (key === 'burningEngines') return Number(row.burningEngines ?? 0);
      // Вид — по ЗАДАННОМУ порядку (ГОЗ → гражданский), тем же правилом, что и ступень
      // фильтра: вид договора по умолчанию ГОЗ, и «вид не задан» у договора не бывает
      // (промт КАРМАНА #163).
      if (key === 'kind') return engineKindRank(row.kind ?? DEFAULT_CONTRACT_KIND);
      return Number(row.updatedAt ?? 0);
    },
    (row) => row.id,
  );
  const rowById = useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows]);
  const selection = useListSelection(sorted.map((row) => row.id));
  // Правила поведения списков — из общего источника (D-248), без частных настроек страницы.
  const listBehavior = useListBehaviorSettings();

  function onSort(key: SortKey) {
    patchState(toggleSort(listState.sortKey as SortKey, listState.sortDir, key));
  }

  type ColumnDef = ColumnDescriptor & {
    printValue?: (row: any) => string;
    printSkip?: boolean;
    /** Полная подпись для title: короткий label виден, полное — по наведению. */
    title?: string;
    sortable: boolean;
    sortKey?: SortKey;
    headerAlign?: 'left' | 'right';
    cellAlign?: 'left' | 'right';
    width?: number;
    kind?: ListColumnKind;
    render: (row: Row, ctx: { textColor: string }) => React.ReactNode;
  };

  const allColumns = useMemo<ColumnDef[]>(
    () => [
      {
        id: 'number',
        label: 'Номер контракта',
        tabletLabel: '№ контр.',
        sortable: true,
        sortKey: 'number',
        kind: 'name',
        // Печать и выгрузка берут `printValue` — туда уходит чистая строка: выделение это
        // оформление экрана, в бумаге и в файле его быть не должно.
        printValue: (row) => row.number || '',
        render: (row) => (row.number ? <ContractNumberText value={row.number} /> : '(без номера)'),
      },
      {
        // Сокращённый номер контракта — отдельной колонкой (владелец 09.12.2026):
        // «нужна отдельная колонка со сокращённым номером (эти три цифры), выделенным
        // жирным, с полным номером контракта по наведению (tooltip), чтобы оператор мог
        // быстро сверить, тот ли это контракт или другая ДС-ка».
        //
        // Номер ДС-ки здесь не нужен (владелец 09.12.2026): контракт один, ДС-ки внутри
        // него. Правило сокращения — из домена (`shortContractDigits`), то же, что у
        // печатной метки `*239` и у колонки «Договор» в списке двигателей.
        id: 'shortNumber',
        label: 'Сокращённый номер',
        tabletLabel: 'Сокр. №',
        sortable: false,
        kind: 'name',
        printValue: (row) => shortContractDigits(row.number) || row.number || '',
        render: (row) => <ContractShortNumberText value={row.number} fallback="—" />,
      },
      {
        id: 'internalNumber',
        label: 'Внутренний номер контракта',
        tabletLabel: 'Вн.№ контр.',
        sortable: true,
        sortKey: 'internalNumber',
        kind: 'name',
        render: (row) => row.internalNumber || '—',
      },
      {
        id: 'counterparty',
        label: 'Контрагент',
        sortable: true,
        sortKey: 'counterparty',
        kind: 'name',
        render: (row) => row.counterparty || '—',
      },
      {
        // Вид договора — полноценный признак (промт КАРМАНА #163): он виден в списке, по
        // нему сортируют, он же стоит ступенью фильтра. На экране подпись короткая
        // («Гражд.»): колонка узкая, и длинное «Гражданский» переносилось бы на вторую
        // строку. Полная подпись — в подсказке и в печати (в бумаге места хватает).
        id: 'kind',
        label: 'Вид',
        tabletLabel: 'Вид',
        sortable: true,
        sortKey: 'kind',
        kind: 'name',
        printValue: (row) => (row.kind ? CONTRACT_KIND_LABELS[row.kind as ContractKind] : '—'),
        render: (row) => (
          <span title={row.kind ? CONTRACT_KIND_LABELS[row.kind as ContractKind] : 'Вид не задан'}>
            {row.kind ? engineKindShortLabel(row.kind as ContractKind) : '—'}
          </span>
        ),
      },
      {
        id: 'dateMs',
        label: 'Дата заключения',
        tabletLabel: 'Заключён',
        sortable: true,
        sortKey: 'dateMs',
        kind: 'date',
        render: (row) => (row.dateMs ? formatMoscowDate(row.dateMs) : '—'),
      },
      {
        id: 'dueDateMs',
        label: 'Дата исполнения',
        tabletLabel: 'Исполн.',
        sortable: true,
        sortKey: 'dueDateMs',
        kind: 'date',
        render: (row) => (row.dueDateMs ? formatMoscowDate(row.dueDateMs) : '—'),
      },
      {
        id: 'daysLeft',
        label: 'Дней до исполнения',
        tabletLabel: 'Дней',
        sortable: true,
        sortKey: 'daysLeft',
        headerAlign: 'right',
        cellAlign: 'right',
        width: 100,
        kind: 'num',
        render: (row) => (row.daysLeft == null ? '—' : String(row.daysLeft)),
      },
      {
        id: 'amount',
        label: 'Сумма контракта (контракт плюс ДС)',
        tabletLabel: 'Сумма',
        sortable: true,
        sortKey: 'amount',
        headerAlign: 'right',
        cellAlign: 'right',
        kind: 'num',
        render: (row) => formatRuMoney(row.contractAmount),
      },
      {
        id: 'updatedAt',
        label: 'Дата изменения',
        tabletLabel: 'Изм.',
        sortable: true,
        sortKey: 'updatedAt',
        kind: 'date',
        render: (row) => (row.updatedAt ? formatMoscowDateTime(row.updatedAt) : '—'),
      },
      {
        id: 'enginesPlanned',
        label: 'План',
        title: 'Двигателей по контракту',
        tabletLabel: 'Дв.план',
        sortable: true,
        sortKey: 'enginesPlanned',
        headerAlign: 'right',
        cellAlign: 'right',
        width: 110,
        kind: 'num',
        render: (row) => (row.enginesPlanned > 0 ? String(row.enginesPlanned) : '—'),
      },
      {
        id: 'enginesAccepted',
        label: 'Исполнено',
        title: 'Двигателей исполнено',
        tabletLabel: 'Дв.факт',
        sortable: true,
        sortKey: 'enginesAccepted',
        headerAlign: 'right',
        cellAlign: 'right',
        width: 110,
        kind: 'num',
        render: (row) =>
          row.enginesPlanned > 0
            ? `${row.enginesAccepted} / ${row.enginesPlanned}`
            : row.enginesAccepted > 0
              ? String(row.enginesAccepted)
              : '—',
      },
      {
        id: 'enginesAtFactory',
        label: 'На заводе',
        title: 'Двигателей на заводе',
        tabletLabel: 'Дв.з-д',
        sortable: true,
        sortKey: 'enginesAtFactory',
        headerAlign: 'right',
        cellAlign: 'right',
        width: 110,
        kind: 'num',
        render: (row) => (row.enginesAtFactory > 0 ? String(row.enginesAtFactory) : '—'),
      },
      {
        id: 'partsCompleted',
        label: 'Запчасти',
        title: 'Запчасти исполнено',
        tabletLabel: 'Запч.',
        sortable: true,
        sortKey: 'partsCompleted',
        headerAlign: 'right',
        cellAlign: 'right',
        width: 120,
        kind: 'num',
        render: (row) =>
          row.partsPlanned > 0
            ? `${row.partsCompleted} / ${row.partsPlanned}`
            : row.partsCompleted > 0
              ? String(row.partsCompleted)
              : '—',
      },
      {
        id: 'burningEngines',
        label: 'Горящие двигатели',
        tabletLabel: 'Горит',
        sortable: true,
        sortKey: 'burningEngines',
        headerAlign: 'right',
        cellAlign: 'right',
        width: 90,
        kind: 'num',
        render: (row) =>
          row.burningEngines > 0 ? (
            <span
              title={`Двигателей в красной зоне срока ремонта: ${row.burningEngines}. Срок берётся из контракта, отсчёт — с даты поступления двигателя на завод. Откройте контракт — красные строки.`}
              style={{
                display: 'inline-block',
                minWidth: 22,
                padding: '1px 7px',
                borderRadius: 999,
                background: '#dc2626',
                color: '#fff',
                fontWeight: 700,
                fontSize: 12,
                textAlign: 'center',
              }}
            >
              {row.burningEngines}
            </span>
          ) : (
            '—'
          ),
      },
      {
        id: 'progressPct',
        label: 'Прогресс',
        sortable: true,
        sortKey: 'progressPct',
        headerAlign: 'right',
        cellAlign: 'right',
        width: 90,
        kind: 'num',
        render: (row, ctx) => (
          <span style={{ color: ctx.textColor, fontWeight: 600, fontSize: 12 }}>
            {row.progressPct != null ? `${Math.round(row.progressPct)}%` : '—'}
          </span>
        ),
      },
      {
        id: 'attachmentPreviews',
        label: 'Превью',
        sortable: false,
        headerAlign: 'right',
        cellAlign: 'right',
        kind: 'thumbs',
        render: (row) => <ListRowThumbs files={row.attachmentPreviews ?? []} />,
      },
    ],
    [],
  );

  const allColumnIds = useMemo(() => allColumns.map((c) => c.id), [allColumns]);
  const defaultHidden = useMemo(
    () => ['daysLeft', 'enginesPlanned', 'enginesAccepted', 'enginesAtFactory', 'partsCompleted'],
    [],
  );
  const columnLayout = useColumnLayout('list:contracts', allColumnIds, defaultHidden);
  const columnsById = useMemo(() => new Map(allColumns.map((c) => [c.id, c])), [allColumns]);
  const visibleColumns = useMemo(
    () =>
      columnLayout.order
        .map((id) => columnsById.get(id))
        .filter((col): col is ColumnDef => Boolean(col))
        .filter((col) => columnLayout.isVisible(col.id)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- useColumnLayout returns a fresh object every render; isVisible derives solely from columnLayout.hidden which is already a dep, adding columnLayout would defeat the memo
    [columnLayout.order, columnLayout.hidden, columnsById],
  );
  const columnDescriptors = useMemo<ColumnDescriptor[]>(
    () => allColumns.map((col) => ({ id: col.id, label: col.label, ...(col.alwaysVisible ? { alwaysVisible: true } : {}), ...(col.tabletLabel ? { tabletLabel: col.tabletLabel } : {}) })),
    [allColumns],
  );
  // Ячейки договоров рисуются с цветом строки; печати цвет безразличен, поэтому подставляем
  // любой — из разметки берётся только текст.
  const printColumns = useMemo(
    () => buildListPrintColumns(allColumns.map((c) => ({ ...c, render: (row: Row) => c.render(row, { textColor: '#000' }) }))),
    [allColumns],
  );
  const [printDialogOpen, setPrintDialogOpen] = useState(false);

  const contextColumns = useMemo(
    () => [
      { title: 'Номер', value: (row: Row) => row.number || '(без номера)' },
      { title: 'Внутренний номер', value: (row: Row) => row.internalNumber || '—' },
      { title: 'Контрагент', value: (row: Row) => row.counterparty || '—' },
      { title: 'Дата заключения', value: (row: Row) => (row.dateMs ? formatMoscowDate(row.dateMs) : '—') },
      { title: 'Дата исполнения', value: (row: Row) => (row.dueDateMs ? formatMoscowDate(row.dueDateMs) : '—') },
      { title: 'Сумма', value: (row: Row) => formatRuMoney(row.contractAmount) },
    ],
    [],
  );

  function printRows(items: Row[]) {
    printRowsPreview({
      title: items.length > 1 ? `Выделенные контракты (${items.length})` : `Контракт: ${items[0]?.number || '(без номера)'}`,
      sectionTitle: 'Список контрактов',
      rows: items,
      columns: contextColumns,
    });
  }

  async function copyRows(items: Row[]) {
    await copyRowsToClipboard(items, contextColumns);
    setStatus(buildCopyRowsStatus(items.length));
  }

  async function deleteRows(ids: string[]) {
    if (!props.canDelete || ids.length === 0) return;
    const message = buildDeleteConfirmMessage({
      selectedCount: ids.length,
      selectedManyLabel: 'выделенные контракты',
      singleLabel: 'контракт',
    });
    const ok = await confirm({ detail: `${message}\n\nКонтракты будут помечены удалёнными (soft delete).` });
    if (!ok) return;
    let failed = 0;
    let firstError = '';
    for (const id of ids) {
      const r = await window.matrica.admin.entities.softDelete(id);
      if (!r.ok) {
        failed += 1;
        if (!firstError && r.error) firstError = String(r.error);
      }
    }
    setStatus(
      failed > 0 && firstError
        ? `${buildDeleteRowsStatus({
            failedCount: failed,
            deletedCount: ids.length,
            deletedManyLabel: 'контрактов',
          })}. ${firstError}`
        : buildDeleteRowsStatus({
            failedCount: failed,
            deletedCount: ids.length,
            deletedManyLabel: 'контрактов',
          }),
    );
    selection.clearSelection();
    await loadContracts();
  }

  const headerCellBorder = { borderBottom: '1px solid #e5e7eb' } as const;
  const headerThBase: React.CSSProperties = {
    ...headerCellBorder,
    padding: 8,
    fontWeight: 700,
    fontSize: 14,
    color: '#111827',
  };

  function renderTableHeader() {
    const allInOrder = columnLayout.order
      .map((id) => columnsById.get(id))
      .filter((col): col is ColumnDef => Boolean(col));
    return (
      <thead>
        <tr style={{ background: '#f9fafb', color: '#111827' }}>
          <RowNumberHeaderCell style={headerThBase} />
          {allInOrder.map((col) => {
            const visible = columnLayout.isVisible(col.id);
            // Hidden columns render nothing at all: a placeholder <th> here had no matching
            // <td> in the body, so every column past the first hidden one sat under the wrong
            // header — headers stayed wide while the cells under them narrowed.
            if (!visible) return null;
            const align = col.headerAlign ?? 'left';
            const baseStyle: React.CSSProperties = {
              ...headerThBase,
              textAlign: align,
              ...(col.width ? { width: col.width } : {}),
            };
            const arrow = col.sortable && col.sortKey ? sortArrow(listState.sortKey as SortKey, listState.sortDir, col.sortKey) : '';
            return (
              <ListColumnHeaderCell
                key={col.id}
                columnId={col.id}
                label={col.label}
                kind={col.kind}
                title={col.title}
                alwaysVisible={col.alwaysVisible}
                layout={columnLayout}
                columns={columnDescriptors}
                style={baseStyle}
                onClick={col.sortable && col.sortKey ? () => onSort(col.sortKey as SortKey) : undefined}
              >
                {tabletColumnLabel(col.label, col.tabletLabel)}
                {arrow ? ` ${arrow}` : ''}
              </ListColumnHeaderCell>
            );
          })}

        </tr>
      </thead>
    );
  }

  function renderContractRow(row: Row, rowNumber: number) {
    const rowVisual = getProgressBarStyle(row);
    const textColor = rowVisual.textColor;
    return (
      <tr
        key={row.id}
        data-list-selected={selection.isSelected(row.id) ? 'true' : undefined}
        // Маркер строки для выделения контуром (Ctrl + рамка) — правило одно на программу.
        data-list-row="true"
        data-list-row-key={row.id}
        style={{
          borderBottom: '1px solid #f3f4f6',
          cursor: 'pointer',
          ...(rowVisual.style && rowVisual.style),
        }}
        onContextMenu={(e) => {
          const result = selection.onRowContextMenu(e, row.id);
          if (!result.openMenu) return;
          setMenu({ x: e.clientX, y: e.clientY, targetIds: result.targetIds, bulk: result.bulk });
        }}
        onClick={() => {
          selection.onRowPrimaryAction(row.id);
          void props.onOpen(row.id);
        }}
        onMouseEnter={(e) => {
          if (rowVisual.hoverable) e.currentTarget.style.backgroundColor = '#f9fafb';
        }}
        onMouseLeave={(e) => {
          if (rowVisual.hoverable) e.currentTarget.style.backgroundColor = 'transparent';
        }}
      >
        <RowNumberCell n={rowNumber} style={{ padding: '8px 10px', color: textColor }} />
        {visibleColumns.map((col) => {
          const align = col.cellAlign ?? 'left';
          const cellStyle: React.CSSProperties = {
            padding: '8px 10px',
            color: textColor,
            textAlign: align,
          };
          return (
            <td key={col.id} {...listCellKindProps(col.kind)} style={cellStyle}>
              {col.render(row, { textColor })}
            </td>
          );
        })}

      </tr>
    );
  }

  function renderTable(items: Row[], startIndex = 0) {
    return (
      // Без своей прокрутки: обёртка со скроллом перехватывает sticky-контекст шапки —
      // и она уезжала вместе со списком (владелец 13.11.2026). `visible`, а не `clip`:
      // колонки в этом списке растягиваются мышью, и широкая таблица должна доезжать
      // прокруткой бокса страницы (как у общего `.list-table-wrap`), а не обрезаться.
      <div style={{ border: '1px solid #e5e7eb', overflow: 'visible' }}>
        <table className="list-table">
          <colgroup>
            <col key="__lead" />
            {visibleColumns.map((col) => {
              const w = columnLayout.widthOf(col.id);
              return w ? <col key={col.id} style={{ width: w }} /> : <col key={col.id} />;
            })}
          </colgroup>
          {renderTableHeader()}
          <tbody>
            {items.map((row, i) => renderContractRow(row, startIndex + i + 1))}
            {items.length === 0 && (
              <tr>
                <td colSpan={Math.max(1, visibleColumns.length) + 2} style={{ padding: 10, color: '#6b7280' }}>
                  {searchModeEmptyText(searchSimilar, query, 'Ничего не найдено', { hasToggle: true })}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div data-list-root="true" style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <PageToolbar layoutId="toolbar:list:contracts">
        {/* ИИваныч в разделе (промт КАРМАНА #176, разрез 4): открывает тот же чат
            «ИИваныча» с вопросом, в котором едет контекст раздела «Контракты». */}
        <AiSectionButton key="ai" section="contracts" />
        {props.canCreate && (
          <Button
            key="create"
            onClick={async () => {
              if (!contractTypeId) return;
              try {
                // Deferred-create: open an empty card on a client id; the row materializes on the
                // first save (ContractDetailsPage passes fallbackTypeId). Opened and abandoned →
                // no empty contract ghost synced to everyone.
                await props.onOpen(crypto.randomUUID());
              } catch (e) {
                setStatus(`Ошибка: ${String(e)}`);
              }
            }}
          >
            Создать контракт
          </Button>
        )}
        {/* Поиск и то, что им управляет, в меню не уезжают: без них список неуправляем.
            `keep` — поиск и «искать везде» не уходят даже под спойлер оператора. */}
        <ToolbarPin key="search" keep>
          <ToolbarSearchField
            value={query}
            onChange={(v) => patchState({ query: v })}
            placeholder="Поиск по всем данным контракта…"
            fieldOptions={contractFieldOptions}
            fieldChoice={fieldChoice}
            onSelectField={selectField}
            searchSimilar={searchSimilar}
            onToggleSearchMode={toggleSearchMode}
          />
        </ToolbarPin>

        {/* Панель фильтров открывается и сворачивается этой кнопкой (владелец 25.11.2026,
            промт КАРМАНА #151). */}
        <ToolbarPin key="filters">
          <FacetPanelToggle usageKey="list:contracts" />
        </ToolbarPin>
        {/* Быстрый доступ к отбору по виду (промт КАРМАНА #163): панель фильтров свёрнута
            за кнопку, и до ступени «Вид контракта» в ней ещё надо дотянуться. Кнопка пишет
            в то же состояние отбора, что и панель ступеней. */}
        <ToolbarPin key="kind-quick">
          <KindQuickFilter
            facets={CONTRACT_FACETS as readonly FacetDescriptor<Row>[]}
            rows={searched}
            selection={facets as FacetSelection}
            onChangeSelection={(next) => patchState({ facets: next as ContractFacetSelection })}
          />
        </ToolbarPin>
        <Button key="refresh" variant="ghost" onClick={() => void loadContracts()}>
          Обновить
        </Button>
        {/* Колонку «Превью» оператор убирает в шапке столбцов (владелец 08.09.2026) —
            второй способ управлять той же колонкой не нужен. */}
        {!isAndroidPlatform() && (
          <Button
            key="print"
            variant="ghost"
            data-list-print
            onClick={() => setPrintDialogOpen(true)}
            title="Печать текущего списка: колонки как на экране, объём под контролем"
          >
            Печать списка
          </Button>
        )}
        <ListExportButtons
          key="export"
          title="Список договоров"
          columns={printColumns}
          visibleColumnIds={visibleColumns.map((c) => c.id)}
          listUiState={listState}
          rows={sorted}
          selectedRows={sorted.filter((row: any) => selection.isSelected(String(row.id)))}
          storageKey="list:contracts:printFields"
          filtersSummary={describeFacetSelectionForRows(CONTRACT_FACETS as readonly FacetDescriptor<Row>[], rows, facets as FacetSelection, {
            search: query,
          })}
        />
      </PageToolbar>

      {/* Диалог печати живёт вне ряда кнопок: в ряду он уехал бы в меню переполнения вместе
          со своей кнопкой и открывался бы внутри выпадающей панели. */}
      {printDialogOpen && (
        <ListPrintDialog
          title="Список договоров"
          columns={printColumns}
          visibleColumnIds={visibleColumns.map((c) => c.id)}
          listUiState={listState}
          rows={sorted}
          selectedRows={sorted.filter((row: any) => selection.isSelected(String(row.id)))}
          storageKey="list:contracts:printFields"
          filtersSummary={describeFacetSelectionForRows(CONTRACT_FACETS as readonly FacetDescriptor<Row>[], rows, facets as FacetSelection, {
            search: query,
          })}
          onClose={() => setPrintDialogOpen(false)}
        />
      )}

      <div style={{ marginTop: 8, flex: '0 0 auto' }}>
        <FacetFilter<Row>
          facets={CONTRACT_FACETS as readonly FacetDescriptor<Row>[]}
          rows={searched}
          selection={facets as FacetSelection}
          fields={facetFields}
          usageKey="list:contracts"
          onChangeSelection={(next) => patchState({ facets: next as ContractFacetSelection })}
          onChangeFields={(next) => patchState({ facetFields: next })}
          onReset={() => {
            resetSearchMode();
            patchState({ facets: {}, facetFields: [] });
          }}
          count={{ total: rows.length, shown: sorted.length }}
        />
      </div>

      {status && <div style={{ marginTop: 10, color: status.startsWith('Ошибка') ? '#b91c1c' : '#6b7280' }}>{status}</div>}

      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'nowrap' }}>
        {/* Ряд плашек видимости колонок — между панелью фильтров и шапкой списка
            (владелец 12.11.2026): белая плашка — колонка не включена, тёмно-серая — включена
            (видна в списке и идёт на печать). Кнопки «Колонки списка» в тулбаре больше нет. */}

      </div>
      <div ref={containerRef} onScroll={onScroll} style={{ marginTop: 2, flex: '1 1 auto', minHeight: 0, overflow: 'auto' }}>
        <TwoColumnList items={sorted} enabled={twoCol} renderColumn={(items, _c, _n, startIndex) => renderTable(items, startIndex)} />
      </div>
      <ListLassoLayer enabled={listBehavior.lasso} onSelect={selection.selectMany} />
      {menu ? (
        <ListContextMenu
          x={menu.x}
          y={menu.y}
          items={buildListContextMenuItems({
            rows: resolveMenuRows(menu.targetIds, rowById),
            bulk: menu.bulk,
            getId: (row) => row.id,
            onSelect: selection.toggleSelect,
            onClearSelection: selection.clearSelection,
            hasSelection: selection.selectedCount > 0,
            // Меню собирается из объявления действий списка: недоступного пункта в нём
            // нет, а новое действие попадает само (промт КАРМАНА #67).
            actions: [
              listPrintAction({ available: true, print: printRows }),
              listCopyAction({ available: true, copy: copyRows }),
              listDeleteAction<Row>({ available: props.canDelete, remove: deleteRows, getId: (row) => row.id }),
            ],
          })}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </div>
  );
}
