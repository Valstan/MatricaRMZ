import React, { useCallback, useEffect, useMemo, useState } from 'react';

import { DeletionIntentDialog } from '../components/DeletionIntentDialog.js';

import { Button } from '../components/Button.js';
import { ListColumnChips, type ColumnDescriptor } from '../components/ListColumnChips.js';
import { PageToolbar, ToolbarPin } from '../components/PageToolbar.js';
// Кнопка «Нейросеть» в разделе — одна на всю программу (промт КАРМАНА #176, разрез 4).
import { AiSectionButton } from '../ai/AiSectionButton.js';
import { ListExportButtons } from '../components/ListExportButtons.js';
import { ListPrintDialog } from '../components/ListPrintDialog.js';
import { buildListPrintColumns } from '../utils/listPrintColumns.js';
import { ColumnToggleButton } from '../components/ColumnToggleButton.js';
import { useConfirm } from '../components/ConfirmContext.js';
import { ToolbarSearchField } from '../components/ToolbarSearchField.js';
import { ListContextMenu } from '../components/ListContextMenu.js';
import { ListRowThumbs } from '../components/ListRowThumbs.js';
import { type WarehouseListPageSize } from '../components/WarehouseListPager.js';
import { TwoColumnList } from '../components/TwoColumnList.js';
import { VirtualTable, type VirtualTableRowProps } from '../components/VirtualTable.js';
import { useListSelection } from '../hooks/useListSelection.js';
import { useListBehaviorSettings } from '../hooks/useListBehaviorSettings.js';
import { ListLassoLayer } from '../components/ListLassoLayer.js';
import { useWindowWidth } from '../hooks/useWindowWidth.js';
import { useListColumnsMode } from '../hooks/useListColumnsMode.js';
import { useColumnLayout } from '../hooks/useColumnLayout.js';
import { SearchModeToggle, searchModeOf } from '../components/SearchModeToggle.js';
import { searchModeEmptyText } from '../components/SearchModeHint.js';
import { useSearchMode } from '../hooks/useSearchMode.js';
import { sortArrow, toggleSort, useListUiState, usePersistedScrollTop, useSortedItems } from '../hooks/useListBehavior.js';
import { useLiveDataRefresh } from '../hooks/useLiveDataRefresh.js';
import { formatMoscowDateTime } from '../utils/dateUtils.js';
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
import { matchesQueryInRecord } from '../utils/search.js';
import { listHeaderKindProps, listCellKindProps, type ListColumnKind } from '../utils/listColumnKinds.js';
import { ColumnResizeHandle, manualThAnchor, manualWidth, manualWidthAttr } from '../components/ColumnResizeHandle.js';
import { isAndroidPlatform, tabletColumnLabel } from '../platform.js';
import { safeJsonObject } from '../utils/safeJson.js';
import { loadCounterpartySources } from '../utils/counterpartyOptions.js';
import { ListCount } from '../components/ListCount.js';
import { RowNumberCell, RowNumberHeaderCell } from '../components/RowNumberCell.js';
import { FacetFilter } from '../components/FacetFilter.js';
import { FacetPanelToggle } from '../components/FacetPanelToggle.js';
import { KindQuickFilter } from '../components/KindQuickFilter.js';
import {
  applyCounterpartyFacets,
  COUNTERPARTY_FACETS,
  sanitizeCounterpartyFacetSelection,
  type CounterpartyFacetSelection,
} from '@matricarmz/shared';
import {
  contractAmountFromSections,
  describeFacetSelectionForRows,
  effectiveContractDueAt,
  engineKindLabel,
  engineKindRank,
  parseCounterpartyKind,
  parseContractSections,
  type ContractKind,
  type FacetDescriptor,
  type FacetSelection,
} from '@matricarmz/shared';
import {
  counterpartyKindValue,
  COUNTERPARTY_KIND_CHOICES,
  type CounterpartyKindChoice,
} from '@matricarmz/shared';
import { CounterpartyKindSetDialog } from '../components/CounterpartyKindSetDialog.js';

type Row = {
  id: string;
  displayName?: string;
  searchText?: string;
  inn?: string;
  /** Краткое наименование (строгая карточка контрагента). */
  shortName?: string;
  kpp?: string;
  address?: string;
  phone?: string;
  email?: string;
  updatedAt: number;
  attachmentPreviews?: Array<{ id: string; name: string; mime: string | null }>;
  /** Сколько договоров у заказчика. */
  contractCount?: number;
  /** Сумма по его договорам, ₽. */
  contractAmount?: number;
  /** Двигателей на заводе по его договорам. */
  enginesAtFactory?: number;
  /** Просроченных договоров. */
  overdueContracts?: number;
  /**
   * Вид заказчика (префикс) — из строгой таблицы `erp_counterparties.engine_kind`
   * (промт КАРМАНА #147). `null` — вида нет; в EAV вида нет вовсе.
   */
  engineKind?: ContractKind | null;
};
type SortKey = 'displayName' | 'inn' | 'updatedAt' | 'contractCount' | 'contractAmount' | 'kind';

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

/**
 * Двигатель на заводе (ещё не отгружен): пришёл на склад, в ремонте или отремонтирован —
 * либо просто стоит на этапе, который ещё не «отгружен»/«принят». Тот же закон, что и в
 * списке договоров: заказчика с «горящим» двигателем видно по этой сводке.
 */
function isEngineAtFactory(engine: any): boolean {
  const flags = (engine?.statusFlags ?? {}) as Record<string, boolean | undefined>;
  const stageCode = String(engine?.lastStageCode ?? '').trim().toLowerCase();
  const stageAt =
    typeof engine?.lastActivityAt === 'number' && Number.isFinite(engine.lastActivityAt) && engine.lastActivityAt > 0
      ? engine.lastActivityAt
      : null;
  const arrived =
    flags.status_storage_received === true ||
    flags.status_repair_started === true ||
    flags.status_repaired === true ||
    (stageAt !== null && stageCode !== '' && stageCode !== 'shipped' && stageCode !== 'accepted');
  const shippedOut =
    flags.status_customer_sent === true ||
    flags.status_customer_accepted === true ||
    (stageAt !== null && (stageCode === 'shipped' || stageCode === 'accepted'));
  return arrived && !shippedOut;
}

function collectAttachmentPreviews(attrs: Record<string, unknown>): Array<{ id: string; name: string; mime: string | null }> {
  const out: Array<{ id: string; name: string; mime: string | null }> = [];
  const seen = new Set<string>();
  for (const value of Object.values(attrs)) {
    for (const preview of toAttachmentPreviews(value)) {
      if (seen.has(preview.id)) continue;
      seen.add(preview.id);
      out.push(preview);
      if (out.length >= 5) return out;
    }
  }
  return out;
}

export function CounterpartiesPage(props: {
  onOpen: (id: string) => Promise<void>;
  canCreate: boolean;
  canDelete: boolean;
  canViewMasterData: boolean;
}) {
  const { confirm } = useConfirm();
  const [rows, setRows] = useState<Row[]>([]);
  const [pendingDelete, setPendingDelete] = useState<{ id: string; label: string } | null>(null);
  /**
   * Заказчики, которым оператор проставляет вид пачкой (`null` — окно закрыто).
   *
   * У парка вида нет почти ни у кого, а отбор по виду без него пустой: вид
   * проставляют пачкой, а не по одному.
   */
  const [kindSetTarget, setKindSetTarget] = useState<Row[] | null>(null);
  const [status, setStatus] = useState<string>('');
  const [menu, setMenu] = useState<{ x: number; y: number; targetIds: string[]; bulk: boolean } | null>(null);
  const { state: listState, patchState } = useListUiState('list:counterparties', {
    query: '',
    sortKey: 'displayName' as SortKey,
    sortDir: 'asc' as const,
    showPreviews: true,
    pageSize: 50 as WarehouseListPageSize,
    pageIndex: 0,
    // Ступени фильтра и раскрытые ступени — рядом с поиском: состояние списка
    // роумится вместе с фильтром.
    facets: {} as CounterpartyFacetSelection,
    facetFields: [] as string[],
  });
  const { containerRef, onScroll } = usePersistedScrollTop('list:counterparties');
  const query = String(listState.query ?? '');
  const { similar: searchSimilar, toggle: toggleSearchMode, reset: resetSearchMode } = useSearchMode({ query });
  const searchMode = searchModeOf(searchSimilar);
  const [typeId, setTypeId] = useState<string>('');
  const width = useWindowWidth();
  const { isMultiColumn } = useListColumnsMode();
  const twoCol = isMultiColumn && width >= 1400;

  const loadType = useCallback(async () => {
    if (!props.canViewMasterData) return;
    const types = await window.matrica.admin.entityTypes.list();
    const type = (types as any[]).find((t) => String(t.code) === 'customer');
    setTypeId(type?.id ? String(type.id) : '');
  }, [props.canViewMasterData]);

  const refresh = useCallback(async (opts?: { silent?: boolean }) => {
    const silent = opts?.silent === true;
    if (!props.canViewMasterData) return;
    if (!typeId) {
      if (!silent) setStatus('Справочник контрагентов не найден (customer).');
      setRows([]);
      return;
    }
    try {
      if (!silent) setStatus('Загрузка…');
      // Строгая таблица (`erp_counterparties`) — тот же источник, что у карточки
      // контрагента. Раньше список читал легаси-EAV, и правка в карточке (ИНН, адрес,
      // телефон) до списка не доезжала — два экрана показывали разное. EAV остаётся
      // запасным путём и источником вложений (превью файлов).
      // Мерж живёт в общем модуле — его же читает поле выбора контрагента в карточке
      // договора (промт #146): один источник, чтобы экраны снова не разошлись.
      const { attrsById, strictById, merged } = await loadCounterpartySources(typeId);

      // Сводка по договорам заказчика: сколько их, какая сумма, есть ли двигатели на
      // заводе, есть ли просроченные. Это и есть связь «заказчик → его договоры» и
      // основа для ступеней фильтра (бухгалтеру нужен не список названий, а «кто горит»).
      const contractsResult = await window.matrica.contracts.contract.list().catch(() => null);
      const contractRows =
        contractsResult && contractsResult.ok && Array.isArray(contractsResult.rows) ? (contractsResult.rows as any[]) : [];
      const engines = (await window.matrica.engines.list().catch(() => [])) as any[];
      const enginesByContract = new Map<string, any[]>();
      for (const engine of Array.isArray(engines) ? engines : []) {
        const contractId = String(engine?.contractId ?? '');
        if (!contractId) continue;
        const bucket = enginesByContract.get(contractId) ?? [];
        bucket.push(engine);
        enginesByContract.set(contractId, bucket);
      }
      const now = Date.now();
      const statsByCustomer = new Map<string, { count: number; amount: number; enginesAtFactory: number; overdue: number }>();
      for (const contract of contractRows) {
        const sections = parseContractSections({ contract_sections: safeJsonObject(contract.sections_json) });
        const customerId = String(sections.primary.customerId ?? contract.customer_id ?? '');
        if (!customerId) continue;
        const stats = statsByCustomer.get(customerId) ?? { count: 0, amount: 0, enginesAtFactory: 0, overdue: 0 };
        stats.count += 1;
        stats.amount += contractAmountFromSections(sections);
        const dueAt = effectiveContractDueAt(sections);
        if (dueAt != null && dueAt < now) stats.overdue += 1;
        for (const engine of enginesByContract.get(String(contract.id)) ?? []) {
          if (isEngineAtFactory(engine)) stats.enginesAtFactory += 1;
        }
        statsByCustomer.set(customerId, stats);
      }

      const enriched: Row[] = merged.map((r) => {
        const attrs = attrsById.get(String(r.id)) ?? {};
        const strict = strictById.get(String(r.id));
        const inn = strict
          ? String(strict.inn ?? '')
          : typeof attrs.inn === 'string'
            ? attrs.inn
            : attrs.inn == null
              ? ''
              : String(attrs.inn);
        const attachmentPreviews = collectAttachmentPreviews(attrs);
        const displayName = strict ? String(strict.name ?? '') : r.displayName ? String(r.displayName) : '';
        const searchText = strict
          ? [strict.name, strict.short_name, strict.inn, strict.kpp, strict.address, strict.phone, strict.email]
              .filter((v) => v != null && String(v).trim() !== '')
              .join(' ')
          : r.searchText
            ? String(r.searchText)
            : '';
        return {
          id: String(r.id),
          displayName,
          searchText,
          ...(inn.trim() ? { inn: inn.trim() } : {}),
          ...(strict
            ? {
                ...(strict.short_name ? { shortName: String(strict.short_name) } : {}),
                ...(strict.kpp ? { kpp: String(strict.kpp) } : {}),
                ...(strict.address ? { address: String(strict.address) } : {}),
                ...(strict.phone ? { phone: String(strict.phone) } : {}),
                ...(strict.email ? { email: String(strict.email) } : {}),
              }
            : {}),
          updatedAt: Number(strict ? strict.updated_at : r.updatedAt ?? 0),
          // Вид заказчика (префикс): строгая таблица — единственный источник (промт #147).
          // В EAV вида нет, поэтому у легаси-контрагентов вида не будет — и это честно.
          engineKind: parseCounterpartyKind(strict?.engine_kind),
          // Сводка по договорам заказчика (в списке это колонки «Договоров» и «Сумма»).
          ...(() => {
            const stats = statsByCustomer.get(String(r.id));
            if (!stats) return {};
            return {
              contractCount: stats.count,
              contractAmount: stats.amount,
              enginesAtFactory: stats.enginesAtFactory,
              overdueContracts: stats.overdue,
            };
          })(),
          ...(attachmentPreviews.length > 0 ? { attachmentPreviews } : {}),
        };
      });
      setRows(enriched);
      if (!silent) setStatus('');
    } catch (e) {
      if (!silent) setStatus(`Ошибка: ${String(e)}`);
    }
  }, [props.canViewMasterData, typeId]);

  useEffect(() => {
    void loadType();
  }, [loadType]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useLiveDataRefresh(
    useCallback(async () => {
      await refresh({ silent: true });
    }, [refresh]),
    { enabled: !!typeId && props.canViewMasterData, intervalMs: 15000, domains: ['directories', 'contracts'] },
  );

  // Верхний поиск: поля строки + внутрь карточки (EAV).
  const getRowId = useCallback((row: Row) => String(row.id), []);
  const deepIds = useCardContentIds(rows, getRowId, query);
  const filtered = useMemo(() => {
    return rows.filter((row) => matchesQueryInRecord(query, row, undefined, searchMode) || (deepIds?.has(String(row.id)) ?? false));
  }, [rows, query, deepIds, searchMode]);

  // Ступени фильтра: сначала поиск, потом отбор по ступеням (варианты ступеней считаются
  // по строкам, прошедшим остальные ступени — общий движок `listFacets.ts`).
  const facets = useMemo(() => sanitizeCounterpartyFacetSelection(listState.facets), [listState.facets]);
  const facetFields: string[] = Array.isArray(listState.facetFields) ? (listState.facetFields as string[]) : [];
  const facetFiltered = useMemo(() => applyCounterpartyFacets<Row>(filtered, facets), [filtered, facets]);

  const sorted = useSortedItems(
    facetFiltered,
    listState.sortKey as SortKey,
    listState.sortDir,
    (row, key) => {
      if (key === 'inn') return String(row.inn ?? '').toLowerCase();
      if (key === 'updatedAt') return Number(row.updatedAt ?? 0);
      if (key === 'contractCount') return Number(row.contractCount ?? 0);
      if (key === 'contractAmount') return Number(row.contractAmount ?? 0);
      // Вид сортируется по ЗАДАННОМУ порядку (ГОЗ → гражданский → вид не задан), а не по
      // алфавиту подписи: «Гражд.» по алфавиту встал бы раньше «ГОЗ», и порядок вида в
      // разных списках разъезжался бы. Правило — одно на программу (`engineKindRank`).
      if (key === 'kind') return engineKindRank(row.engineKind);
      return String(row.displayName ?? '').toLowerCase();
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

  const contextColumns = useMemo(
    () => [
      { title: 'Название', value: (row: Row) => row.displayName || '(без названия)' },
      { title: 'ИНН', value: (row: Row) => row.inn || '—' },
      { title: 'Дата изменения', value: (row: Row) => (row.updatedAt ? formatMoscowDateTime(row.updatedAt) : '—') },
    ],
    [],
  );

  function printRows(items: Row[]) {
    printRowsPreview({
      title: items.length > 1 ? `Выделенные контрагенты (${items.length})` : `Контрагент: ${items[0]?.displayName || '(без названия)'}`,
      sectionTitle: 'Список контрагентов',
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
    // Одиночное удаление уводим в диалог намерения (показывает связанные объекты + 4 действия).
    if (ids.length === 1) {
      const id = ids[0]!;
      setPendingDelete({ id, label: rowById.get(id)?.displayName || 'контрагент' });
      return;
    }
    const message = buildDeleteConfirmMessage({
      selectedCount: ids.length,
      selectedManyLabel: 'выделенных контрагентов',
      singleLabel: 'контрагента',
    });
    const ok = await confirm({ detail: `${message}\n\nКарточки будут помечены удалёнными (soft delete).` });
    if (!ok) return;
    let failed = 0;
    for (const id of ids) {
      const r = await window.matrica.admin.entities.softDelete(id);
      if (!r.ok) failed += 1;
    }
    setStatus(
      buildDeleteRowsStatus({
        failedCount: failed,
        deletedCount: ids.length,
        deletedManyLabel: 'контрагентов',
      }),
    );
    selection.clearSelection();
    await refresh();
  }

  /**
   * Проставить вид пачкой заказчикам.
   *
   * Пишем через ту же дверь, что и карточка заказчика (`contracts:counterparty:save`):
   * она частичный патч, другие поля не затирает, и вид ставится ровно так же,
   * как в карточке. Ошибки считаем и называем — вид, проставленный наполовину
   * молча, хуже честной цифры.
   */
  async function setKindForRows(items: Row[], choice: CounterpartyKindChoice) {
    if (!props.canCreate || items.length === 0) return;
    const value = counterpartyKindValue(choice);
    const label = COUNTERPARTY_KIND_CHOICES.find((option) => option.id === choice)?.label ?? '';
    const failedNames: string[] = [];
    for (const row of items) {
      const r = await window.matrica.contracts.counterparty
        .save({ id: String(row.id), fields: { engine_kind: value } })
        .catch(() => null);
      if (!r || !r.ok) failedNames.push(row.displayName || String(row.id));
    }
    const done = items.length - failedNames.length;
    setStatus(
      failedNames.length > 0
        ? `Вид «${label}» проставлен: ${done} из ${items.length}. Не проставлен: ${failedNames.length} (${failedNames
            .slice(0, 3)
            .join(', ')}${failedNames.length > 3 ? '…' : ''})`
        : `Вид «${label}» проставлен: ${done}`,
    );
    selection.clearSelection();
    await refresh({ silent: true });
  }

  type CounterpartyColumn = ColumnDescriptor & {
    printValue?: (row: any) => string;
    printSkip?: boolean;
    sortKey?: SortKey;
    cellAlign?: 'left' | 'right';
    width?: number;
    kind?: ListColumnKind;
    requireShowPreviews?: boolean;
    render: (row: Row) => React.ReactNode;
  };
  const allColumns = useMemo<CounterpartyColumn[]>(
    () => [
      { id: 'displayName', label: 'Название', sortKey: 'displayName', kind: 'name', render: (row) => <span style={{ color: '#111827' }}>{row.displayName || '(без названия)'}</span> },
      { id: 'shortName', label: 'Краткое наименование', kind: 'name', render: (row) => row.shortName || '—' },
      { id: 'inn', label: 'ИНН', sortKey: 'inn', kind: 'name', render: (row) => row.inn || '—' },
      { id: 'kpp', label: 'КПП', kind: 'name', render: (row) => row.kpp || '—' },
      { id: 'address', label: 'Адрес', kind: 'text', render: (row) => row.address || '—' },
      { id: 'phone', label: 'Телефон', kind: 'text', render: (row) => row.phone || '—' },
      { id: 'email', label: 'E-mail', kind: 'text', render: (row) => row.email || '—' },
      // Вид заказчика (префикс) — по нему идёт отбор подсказок в карточке договора
      // (промт КАРМАНА #147), поэтому оператор должен видеть его и здесь. Колонка по
      // умолчанию скрыта (как реквизиты): включается в «Колонках списка». Сортировка по
      // виду — по заданному порядку (промт КАРМАНА #163).
      { id: 'engineKind', label: 'Вид', sortKey: 'kind', kind: 'name', render: (row) => engineKindLabel(row.engineKind) },
      { id: 'contractCount', label: 'Договоров', sortKey: 'contractCount', kind: 'num', render: (row) => (row.contractCount ? String(row.contractCount) : '—') },
      { id: 'contractAmount', label: 'Сумма по договорам', sortKey: 'contractAmount', kind: 'num', render: (row) => (row.contractAmount ? `${(row.contractAmount / 1_000_000).toFixed(2)} млн` : '—') },
      { id: 'updatedAt', label: 'Дата изменения', tabletLabel: 'Изм.', sortKey: 'updatedAt', kind: 'date', render: (row) => (row.updatedAt ? formatMoscowDateTime(row.updatedAt) : '—') },
      { id: 'previews', label: 'Превью', cellAlign: 'right', kind: 'thumbs', requireShowPreviews: true, render: (row) => <ListRowThumbs files={row.attachmentPreviews ?? []} /> },
    ],
    [],
  );
  const allColumnIds = useMemo(() => allColumns.map((c) => c.id), [allColumns]);
  const columnsById = useMemo(() => new Map(allColumns.map((c) => [c.id, c])), [allColumns]);
  // Реквизиты из строгой карточки контрагента: по умолчанию скрыты (список не шире прежнего),
  // включаются в «Колонках списка» — как колонка «Привязка» у двигателей. Вид заказчика
  // (префикс) из списка скрытых убран (промт КАРМАНА #163): вид — полноценный признак, и
  // оператор должен видеть его без «Колонок списка». У кого раскладка уже сохранена, колонка
  // остаётся как была — выбор оператора главнее умолчания.
  const columnLayout = useColumnLayout('list:counterparties:columns', allColumnIds, [
    'shortName',
    'kpp',
    'address',
    'phone',
    'email',
  ]);
  const visibleColumns = useMemo(
    () =>
      columnLayout.order
        .map((id) => columnsById.get(id))
        .filter((col): col is CounterpartyColumn => Boolean(col))
        .filter((col) => columnLayout.isVisible(col.id)),
    // Колонку превью оператор убирает в шапке столбца или в «Колонках списка» — отдельной
    // кнопки тулбара для той же колонки быть не должно (владелец 08.09.2026).
    // eslint-disable-next-line react-hooks/exhaustive-deps -- useColumnLayout returns a fresh object every render, so depending on `columnLayout` (demanded only because `isVisible` is called as a method) would defeat this memo; `columnLayout.hidden` is the Set `isVisible` reads, so the listed deps already cover every input
    [columnLayout.order, columnLayout.hidden, columnsById],
  );
  const showPreviews = useMemo(() => visibleColumns.some((col) => col.requireShowPreviews), [visibleColumns]);
  const columnDescriptors = useMemo<ColumnDescriptor[]>(() => allColumns.map((c) => ({ id: c.id, label: c.label, ...(c.tabletLabel ? { tabletLabel: c.tabletLabel } : {}) })), [allColumns]);
  const printColumns = useMemo(() => buildListPrintColumns(allColumns), [allColumns]);
  const [printDialogOpen, setPrintDialogOpen] = useState(false);

  function renderTableHeader() {
    const allInOrder = columnLayout.order
      .map((id) => columnsById.get(id))
      .filter((col): col is CounterpartyColumn => Boolean(col));
    return (
      <thead>
        <tr style={{ backgroundColor: '#f9fafb', borderBottom: '1px solid #e5e7eb' }}>
          <RowNumberHeaderCell style={{ padding: '10px 12px', fontWeight: 700, fontSize: 14, color: '#374151' }} />
          {allInOrder.map((col) => {
            const visible = columnLayout.isVisible(col.id);
            // Hidden columns render nothing at all: a placeholder <th> here had no matching
            // <td> in the body, so every column past the first hidden one sat under the wrong
            // header — headers stayed wide while the cells under them narrowed.
            if (!visible) return null;
            return (
              <th
                key={col.id}
                {...listHeaderKindProps(col.kind, col.label)}
                {...manualWidthAttr(columnLayout.widthOf(col.id))}
                style={{ ...manualThAnchor(), padding: '10px 12px', textAlign: col.cellAlign ?? 'left', fontWeight: 700, fontSize: 14, color: '#374151', cursor: col.sortKey ? 'pointer' : 'default', ...(col.width ? { width: col.width } : {}), ...manualWidth(columnLayout.widthOf(col.id)) }}
                onClick={col.sortKey ? () => onSort(col.sortKey as SortKey) : undefined}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                  <span>{tabletColumnLabel(col.label, col.tabletLabel)}</span>
                  <ColumnToggleButton
                    colId={col.id}
                    visible
                    alwaysVisible={col.alwaysVisible}
                    onToggle={() => columnLayout.setVisible(col.id, false)}
                  />
                </span>
                {col.sortKey ? ` ${sortArrow(listState.sortKey as SortKey, listState.sortDir, col.sortKey)}` : ''}
                <ColumnResizeHandle columnId={col.id} layout={columnLayout} />
              </th>
            );
          })}
          <th className="list-col-filler" aria-hidden="true" />
        </tr>
      </thead>
    );
  }

  function rowProps(row: Row): VirtualTableRowProps {
    return {
      'data-list-selected': selection.isSelected(row.id) ? 'true' : undefined,
      // Маркер строки для выделения контуром (Ctrl + рамка) — правило одно на программу.
      'data-list-row': 'true',
      'data-list-row-key': row.id,
      style: { borderBottom: '1px solid #f3f4f6', cursor: 'pointer' },
      onContextMenu: (e) => {
        const result = selection.onRowContextMenu(e, row.id);
        if (!result.openMenu) return;
        setMenu({ x: e.clientX, y: e.clientY, targetIds: result.targetIds, bulk: result.bulk });
      },
      onClick: () => {
        selection.onRowPrimaryAction(row.id);
        void props.onOpen(row.id);
      },
      onMouseEnter: (e) => {
        e.currentTarget.style.backgroundColor = '#f9fafb';
      },
      onMouseLeave: (e) => {
        e.currentTarget.style.backgroundColor = 'transparent';
      },
    };
  }

  function renderCounterpartyCells(row: Row) {
    return (
      <>
        {visibleColumns.map((col) => (
          <td key={col.id} {...listCellKindProps(col.kind)} style={{ padding: '10px 12px', fontSize: 14, color: '#6b7280', textAlign: col.cellAlign ?? 'left' }}>
            {col.render(row)}
          </td>
        ))}
        <td className="list-col-filler" aria-hidden="true" />
      </>
    );
  }

  function renderTable(items: Row[], startIndex = 0) {
    return (
      <div style={{ border: '1px solid #e5e7eb', overflow: 'clip' }}>
        <table className="list-table">
          {renderTableHeader()}
          <tbody>
            {items.length === 0 && (
              <tr>
                <td colSpan={Math.max(1, visibleColumns.length) + 2} style={{ padding: '16px 12px', textAlign: 'center', color: '#6b7280', fontSize: 14 }}>
                  {rows.length === 0 ? 'Нет контрагентов' : searchModeEmptyText(searchSimilar, query, 'Не найдено')}
                </td>
              </tr>
            )}
            {items.map((row, i) => (
              <tr key={row.id} {...rowProps(row)}>
                <RowNumberCell n={startIndex + i + 1} style={{ padding: '10px 12px', fontSize: 14, color: '#6b7280' }} />
                {renderCounterpartyCells(row)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div data-list-root="true" style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <PageToolbar layoutId="toolbar:list:counterparties">
        {/* Нейросеть в разделе (промт КАРМАНА #176, разрез 4): открывает тот же чат
            «ИИваныча» с вопросом, в котором едет контекст раздела «Контрагенты». */}
        <AiSectionButton key="ai" section="counterparties" />
        {props.canCreate && (
          <Button
            key="create"
            onClick={async () => {
              if (!typeId) return;
              try {
                // Deferred-create: open an empty card on a client id; the row is materialized on
                // the first save (CounterpartyDetailsPage passes fallbackTypeId). Opened and
                // abandoned → nothing persisted, no empty ghost synced to everyone.
                await props.onOpen(crypto.randomUUID());
              } catch (e) {
                setStatus(`Ошибка: ${String(e)}`);
              }
            }}
          >
            Добавить контрагента
          </Button>
        )}
        <ToolbarPin key="search" keep>
          <ToolbarSearchField value={query} onChange={(v) => patchState({ query: v, pageIndex: 0 })} placeholder="Поиск по всем данным контрагента…" />
        </ToolbarPin>
        {/* «Похожие» — рядом с поиском (промт КАРМАНА #281). */}
        <ToolbarPin key="similar">
          <SearchModeToggle similar={searchSimilar} onToggle={() => { toggleSearchMode(); patchState({ pageIndex: 0 }); }} />
        </ToolbarPin>
        {/* Панель фильтров открывается и сворачивается этой кнопкой (владелец 25.11.2026,
            промт КАРМАНА #151). */}
        <ToolbarPin key="filters">
          <FacetPanelToggle usageKey="list:counterparties" />
        </ToolbarPin>
        {/* Быстрый доступ к отбору по виду (промт КАРМАНА #163): панель фильтров свёрнута
            за кнопку, и до ступени «Вид» в ней ещё надо дотянуться. Кнопка пишет в то же
            состояние отбора, что и панель ступеней, — одна правка, два входа. */}
        <ToolbarPin key="kind-quick">
          <KindQuickFilter
            facets={COUNTERPARTY_FACETS as readonly FacetDescriptor<Row>[]}
            rows={filtered}
            selection={facets as FacetSelection}
            onChangeSelection={(next) => patchState({ facets: next as CounterpartyFacetSelection })}
          />
        </ToolbarPin>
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
          title="Список контрагентов"
          columns={printColumns}
          visibleColumnIds={visibleColumns.map((c) => c.id)}
          listUiState={listState}
          rows={sorted}
          selectedRows={sorted.filter((row: any) => selection.isSelected(String(row.id)))}
          storageKey="list:counterparties:printFields"
          filtersSummary={describeFacetSelectionForRows(
            COUNTERPARTY_FACETS as readonly FacetDescriptor<Row>[],
            rows,
            facets as FacetSelection,
            { search: query },
          )}
        />
      </PageToolbar>

      {/* Панель ступеней фильтра — как у списков двигателей и договоров: «у кого
          договоров», «сумма», «есть ли двигатели на заводе», «просроченные». */}
      <div style={{ marginTop: 8, flex: '0 0 auto' }}>
        <FacetFilter<Row>
          facets={COUNTERPARTY_FACETS as readonly FacetDescriptor<Row>[]}
          rows={filtered}
          selection={facets as FacetSelection}
          fields={facetFields}
          usageKey="list:counterparties"
          onChangeSelection={(next) => patchState({ facets: next as CounterpartyFacetSelection })}
          onChangeFields={(next) => patchState({ facetFields: next })}
          onReset={() => {
            resetSearchMode();
            patchState({ facets: {}, facetFields: [] });
          }}
        />
      </div>

      {/* Диалог печати вне ряда кнопок: в ряду он уехал бы в меню переполнения вместе со своей
          кнопкой и открывался бы внутри выпадающей панели. */}
      {printDialogOpen && (
        <ListPrintDialog
          title="Список контрагентов"
          columns={printColumns}
          visibleColumnIds={visibleColumns.map((c) => c.id)}
          listUiState={listState}
          rows={sorted}
          selectedRows={sorted.filter((row: any) => selection.isSelected(String(row.id)))}
          storageKey="list:counterparties:printFields"
          filtersSummary={describeFacetSelectionForRows(
            COUNTERPARTY_FACETS as readonly FacetDescriptor<Row>[],
            rows,
            facets as FacetSelection,
            { search: query },
          )}
          onClose={() => setPrintDialogOpen(false)}
        />
      )}

      {status && <div style={{ marginTop: 10, color: status.startsWith('Ошибка') ? '#b91c1c' : '#6b7280' }}>{status}</div>}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'nowrap' }}>
        <ListCount total={rows.length} shown={sorted.length} style={{ marginTop: 6, flex: '0 0 auto' }} />

        {/* Ряд плашек видимости колонок — между панелью фильтров и шапкой списка
            (владелец 12.11.2026): белая плашка — колонка не включена, тёмно-серая — включена
            (видна в списке и идёт на печать). Кнопки «Колонки списка» в тулбаре больше нет. */}
        <ListColumnChips
          columns={columnDescriptors}
          order={columnLayout.order}
          isVisible={columnLayout.isVisible}
          onToggleVisible={columnLayout.setVisible}
          onMoveTo={columnLayout.moveColumnTo}
          onReset={columnLayout.resetToDefault}
        />
      </div>
      <div ref={containerRef} onScroll={onScroll} style={{ marginTop: 2, flex: '1 1 auto', minHeight: 0, overflow: 'auto' }}>
        {twoCol ? (
          <TwoColumnList items={sorted} enabled renderColumn={(items, _c, _n, startIndex) => renderTable(items, startIndex)} />
        ) : (
          <VirtualTable
            scrollElementRef={containerRef}
            count={sorted.length}
            header={renderTableHeader()}
            renderCells={(i) => renderCounterpartyCells(sorted[i]!)}
            getRowKey={(i) => sorted[i]!.id}
            getRowProps={(i) => rowProps(sorted[i]!)}
            colCount={Math.max(1, visibleColumns.length) + 1}
            rowNumbers
            estimateSize={showPreviews ? 52 : 44}
            emptyState={rows.length === 0 ? 'Нет контрагентов' : searchModeEmptyText(searchSimilar, query, 'Не найдено')}
            columnWidths={visibleColumns.map((c) => ({ id: c.id, width: columnLayout.widthOf(c.id) }))}
          />
        )}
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
            // Список ОБЪЯВЛЯЕТ свои действия: меню собирается из объявления, поэтому
            // «Удалить» здесь есть только когда удалять можно (промт КАРМАНА #67).
            actions: [
              listPrintAction({ available: true, print: printRows }),
              listCopyAction({ available: true, copy: copyRows }),
              listDeleteAction<Row>({ available: props.canDelete, remove: deleteRows, getId: (row) => row.id }),
              {
                // Проставить вид пачкой: у парка вида нет почти ни у кого, а ступень
                // «Вид» без него пустая. Пишем через дверь карточки — вид ставится так же.
                id: 'set-engine-kind',
                label: 'Проставить вид…',
                bulkLabel: 'Проставить вид выделенным',
                available: props.canCreate,
                scope: 'both',
                run: (rows) => setKindSetTarget(rows),
              },
            ],
          })}
          onClose={() => setMenu(null)}
        />
      ) : null}
      {pendingDelete ? (
        <DeletionIntentDialog
          entityId={pendingDelete.id}
          entityLabel={pendingDelete.label}
          targetLabelGenitive="контрагента"
          replaceTarget="customer"
          replaceOptions={rows.filter((r) => r.id !== pendingDelete.id).map((r) => ({ id: r.id, label: r.displayName || '(без названия)' }))}
          onClose={(didDelete) => {
            setPendingDelete(null);
            if (didDelete) {
              selection.clearSelection();
              void refresh();
            }
          }}
        />
      ) : null}
      {kindSetTarget ? (
        <CounterpartyKindSetDialog
          open
          count={kindSetTarget.length}
          onClose={() => setKindSetTarget(null)}
          onPick={(choice) => void setKindForRows(kindSetTarget, choice)}
        />
      ) : null}
    </div>
  );
}
