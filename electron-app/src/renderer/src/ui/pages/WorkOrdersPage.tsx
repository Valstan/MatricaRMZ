import React, { useCallback, useEffect, useMemo, useState } from 'react';

import { isAndroidPlatform, tabletColumnLabel } from '../platform.js';
import {
  WORK_ORDER_KIND_LABELS,
  describeFacetSelection,
  engineInternalNumberSortKeyFromFull,
  formatMonthLabel,
  WORK_ORDER_KIND_ORDER,
  WORK_ORDER_STATUS_LABELS,
  WorkOrderKind,
  deriveWorkOrderStatusCode,
  type WorkOrderPayload,
  type WorkOrderStatusCode,
} from '@matricarmz/shared';

import { Button } from '../components/Button.js';
import { ListColumnChips, type ColumnDescriptor } from '../components/ListColumnChips.js';
import { PageToolbar, ToolbarPin } from '../components/PageToolbar.js';
// Кнопка «Нейросеть» в разделе — одна на всю программу (промт КАРМАНА #176, разрез 4).
import { AiSectionButton } from '../ai/AiSectionButton.js';
import { ListExportButtons } from '../components/ListExportButtons.js';
import { ListPrintDialog } from '../components/ListPrintDialog.js';
import { buildListPrintColumns } from '../utils/listPrintColumns.js';
import { ColumnToggleButton } from '../components/ColumnToggleButton.js';
import { ColumnResizeHandle, manualThAnchor, manualWidth, manualWidthAttr } from '../components/ColumnResizeHandle.js';
import { useConfirm } from '../components/ConfirmContext.js';
import { Input } from '../components/Input.js';
import { ToolbarSearchField } from '../components/ToolbarSearchField.js';
import { ListContextMenu } from '../components/ListContextMenu.js';
import { TwoColumnList } from '../components/TwoColumnList.js';
import { VirtualTable, type VirtualTableRowProps } from '../components/VirtualTable.js';
import { WorkOrderKindPickerDialog } from '../components/WorkOrderKindPickerDialog.js';
import { useWindowWidth } from '../hooks/useWindowWidth.js';
import { useListSelection } from '../hooks/useListSelection.js';
import { useColumnLayout } from '../hooks/useColumnLayout.js';
import { sortArrow, toggleSort, useListUiState, usePersistedScrollTop, useSortedItems } from '../hooks/useListBehavior.js';
import { useLiveDataRefresh } from '../hooks/useLiveDataRefresh.js';
import { useListColumnsMode } from '../hooks/useListColumnsMode.js';
import { listHeaderKindProps, listCellKindProps, type ListColumnKind } from '../utils/listColumnKinds.js';
import { formatMoscowDate, formatMoscowDateTime } from '../utils/dateUtils.js';
import { ListCount } from '../components/ListCount.js';
import { RowNumberCell, RowNumberHeaderCell } from '../components/RowNumberCell.js';
import {
  buildDeleteConfirmMessage,
  buildCopyRowsStatus,
  buildDeleteRowsStatus,
  buildListContextMenuItems,
  copyRowsToClipboard,
  listCopyAction,
  listDeleteAction,
  listPrintAction,
  printRowsPreview,
  resolveMenuRows,
} from '../utils/listContextActions.js';
import { useListBehaviorSettings } from '../hooks/useListBehaviorSettings.js';
import { ListLassoLayer } from '../components/ListLassoLayer.js';

type Row = {
  id: string;
  workOrderNumber: number;
  orderDate: number;
  startDate: number | null;
  workType: string;
  crewCount: number;
  performerSurnames: string;
  totalAmountRub: number;
  updatedAt: number;
  status: string;
  linkedDocumentId: string | null;
  dueDate: number | null;
  completedAt: number | null;
  completedDate: number | null;
  engineBrand: string;
  engineNumber: string;
  engineInternalNumber: string;
  acceptedByEmployeeId: string | null;
  workOrderKind: string;
  withdrawnAt: number | null;
};

/** Палитра подсветки по вычисляемому статусу наряда (Этап 3). */
const WO_STATUS_PALETTE: Record<WorkOrderStatusCode, { bg: string; fg: string; rowBg: string }> = {
  issued: { bg: '#fef3c7', fg: '#92400e', rowBg: 'rgba(252, 211, 77, 0.10)' }, // жёлтый — выдан
  done: { bg: '#dcfce7', fg: '#166534', rowBg: 'rgba(34, 197, 94, 0.08)' }, // зелёный — выполнен
  overdue: { bg: '#fee2e2', fg: '#b91c1c', rowBg: 'rgba(239, 68, 68, 0.12)' }, // красный — просрочен
  done_late: { bg: '#dcfce7', fg: '#166534', rowBg: 'rgba(34, 197, 94, 0.08)' }, // зелёный фон, дата красным
  withdrawn: { bg: '#e5e7eb', fg: '#374151', rowBg: 'rgba(107, 114, 128, 0.08)' }, // серый — отозван из работы
};

function rowStatusCode(row: Row, now: number): WorkOrderStatusCode {
  return deriveWorkOrderStatusCode({
    operationStatus: row.status,
    dueDate: row.dueDate,
    completedAt: row.completedAt,
    completedDate: row.completedDate,
    withdrawnAt: row.withdrawnAt,
    now,
  });
}

function StatusBadge({ code }: { code: WorkOrderStatusCode }) {
  const p = WO_STATUS_PALETTE[code];
  return (
    <span style={{ display: 'inline-block', padding: '2px 8px', borderRadius: 10, fontSize: 11, background: p.bg, color: p.fg }}>
      {WORK_ORDER_STATUS_LABELS[code]}
    </span>
  );
}

type SortKey = 'number' | 'date' | 'start' | 'due' | 'completed' | 'part' | 'brand' | 'engineNo' | 'engineInternalNo' | 'crew' | 'performers' | 'total' | 'status' | 'updatedAt';

/** Ранг статуса для сортировки: просрочен → выдан → выполнен с опозданием → выполнен. */
const STATUS_SORT_RANK: Record<string, number> = { overdue: 0, issued: 1, withdrawn: 2, done_late: 3, done: 4 };

function rub(v: number) {
  return `${Math.round((Number(v) || 0) * 100) / 100} ₽`;
}

export function WorkOrdersPage(props: { onOpen: (id: string, opts?: { initialPayload?: WorkOrderPayload }) => Promise<void>; canCreate: boolean; canDelete: boolean; onOpenReport?: () => void }) {
  const { confirm } = useConfirm();
  const { state: listState, patchState } = useListUiState('list:work_orders', {
    query: '',
    month: '',
    typeKind: '',
    sortKey: 'updatedAt' as SortKey,
    sortDir: 'desc' as const,
  });
  const { containerRef, onScroll } = usePersistedScrollTop('list:work_orders');
  const query = String(listState.query ?? '');
  const month = String(listState.month ?? '');
  const typeKind = String(listState.typeKind ?? '');
  const [rows, setRows] = useState<Row[]>([]);
  const [empSurnames, setEmpSurnames] = useState<Map<string, string>>(new Map());
  const [status, setStatus] = useState<string>('');
  const [menu, setMenu] = useState<{ x: number; y: number; targetIds: string[]; bulk: boolean } | null>(null);
  const [kindPickerOpen, setKindPickerOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const width = useWindowWidth();
  const { isMultiColumn } = useListColumnsMode();
  const twoCol = isMultiColumn && width >= 1600;

  // Поиск бьёт в main-процесс, а тот синхронный — без паузы каждая буква ставила в очередь
  // полный пересчёт списка, и ввод «залипал». Фильтры месяца/вида применяются сразу: они меняются
  // щелчком, а не посимвольно.
  const [debouncedQuery, setDebouncedQuery] = useState(query);
  useEffect(() => {
    if (debouncedQuery === query) return;
    const timer = setTimeout(() => setDebouncedQuery(query), 250);
    return () => clearTimeout(timer);
  }, [query, debouncedQuery]);

  const refresh = useCallback(async (opts?: { silent?: boolean }) => {
    const silent = opts?.silent === true;
    try {
      if (!silent) setStatus('Загрузка…');
      const r = await window.matrica.workOrders.list({
        ...(debouncedQuery.trim() ? { q: debouncedQuery.trim() } : {}),
        ...(month ? { month } : {}),
      });
      if (!r.ok) {
        if (!silent) setStatus(`Ошибка: ${r.error}`);
        return;
      }
      setRows(r.rows as Row[]);
      if (!silent) setStatus('');
    } catch (e) {
      if (!silent) setStatus(`Ошибка: ${String(e)}`);
    }
  }, [month, debouncedQuery]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Сотрудники → карта id→Фамилия для колонки «Исполнители» (подписи хранят только id).
  useEffect(() => {
    let cancelled = false;
    void window.matrica.employees
      .list()
      .then((list) => {
        if (cancelled || !Array.isArray(list)) return;
        const map = new Map<string, string>();
        for (const e of list as Array<Record<string, unknown>>) {
          const id = String(e.id ?? '').trim();
          if (!id) continue;
          const full = String(e.displayName || e.fullName || '').trim();
          const surname = full.split(/[,\s]+/).find((p) => p.trim().length > 0) ?? full;
          if (surname) map.set(id, surname);
        }
        setEmpSurnames(map);
      })
      .catch(() => {
        /* нет прав/офлайн — колонка покажет «—» */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useLiveDataRefresh(
    useCallback(async () => {
      await refresh({ silent: true });
    }, [refresh]),
    { intervalMs: 15000, domains: ['workOrders'] },
  );

  // Колонка «Исполнители»: фамилия того, кто «принял в работу» (нач. цеха из подписей),
  // иначе — фамилии бригады. Подписи хранят id → резолвим через карту empSurnames.
  const acceptedOrCrew = useCallback(
    (row: Row): string => {
      const accepted = empSurnames.get(row.acceptedByEmployeeId ?? '');
      return accepted && accepted.trim() ? accepted : row.performerSurnames || '';
    },
    [empSurnames],
  );

  // Инлайн-фильтр по типу наряда: чисто клиентский, поверх уже загруженного списка
  // (директива: «фильтрация прямо в текущем списке», без отдельных экранов/запросов).
  const filteredRows = useMemo(
    () => (typeKind ? rows.filter((row) => row.workOrderKind === typeKind) : rows),
    [rows, typeKind],
  );

  const sorted = useSortedItems(
    filteredRows,
    listState.sortKey as SortKey,
    listState.sortDir,
    (row, key) => {
      if (key === 'number') return Number(row.workOrderNumber ?? 0);
      if (key === 'date') return Number(row.orderDate ?? 0);
      if (key === 'start') return Number(row.startDate ?? 0);
      if (key === 'due') return Number(row.dueDate ?? 0);
      // «Завершён»: closed-дата, для незакрытых — операторская «Дата выполнения»
      // (та же пара, что рендерит колонку; иначе выполненные наряды сыпались в конец).
      if (key === 'completed') return Number(row.completedAt ?? row.completedDate ?? 0);
      if (key === 'status') return STATUS_SORT_RANK[rowStatusCode(row, Date.now())] ?? 9;
      if (key === 'part') return String(row.workType ?? '').toLowerCase();
      if (key === 'brand') return String(row.engineBrand ?? '').toLowerCase();
      if (key === 'engineNo') return String(row.engineNumber ?? '').toLowerCase();
      if (key === 'engineInternalNo') return engineInternalNumberSortKeyFromFull(row.engineInternalNumber ?? '');
      if (key === 'crew') return Number(row.crewCount ?? 0);
      if (key === 'performers') return acceptedOrCrew(row).toLowerCase();
      if (key === 'total') return Number(row.totalAmountRub ?? 0);
      return Number(row.updatedAt ?? 0);
    },
    (row) => row.id,
  );
  const rowById = useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows]);

  const displayRows = sorted;

  const selection = useListSelection(displayRows.map((row) => row.id));
  // Правила поведения списков — из общего источника (D-248).
  const listBehavior = useListBehaviorSettings();

  function onSort(key: SortKey) {
    patchState(toggleSort(listState.sortKey as SortKey, listState.sortDir, key));
  }

  const contextColumns = useMemo(
    () => [
      { title: 'Дата создания', value: (row: Row) => (row.orderDate ? formatMoscowDate(row.orderDate) : '-') },
      { title: 'Дата изменения', value: (row: Row) => (row.updatedAt ? formatMoscowDateTime(row.updatedAt) : '-') },
      { title: 'Номер', value: (row: Row) => String(row.workOrderNumber) },
      { title: 'Начало работ', value: (row: Row) => (row.startDate ? formatMoscowDate(row.startDate) : '-') },
      { title: 'Срок', value: (row: Row) => (row.dueDate ? formatMoscowDate(row.dueDate) : '-') },
      { title: 'Виды работ', value: (row: Row) => row.workType || '-' },
      { title: 'Марка дв.', value: (row: Row) => row.engineBrand || '-' },
      { title: '№ дв.', value: (row: Row) => row.engineNumber || '-' },
      { title: 'Внутр. №', value: (row: Row) => row.engineInternalNumber || '-' },
      { title: 'Завершён', value: (row: Row) => ((row.completedAt ?? row.completedDate) ? formatMoscowDate(Number(row.completedAt ?? row.completedDate)) : '-') },
      { title: 'Исполнители', value: (row: Row) => acceptedOrCrew(row) || '-' },
      { title: 'Статус', value: (row: Row) => WORK_ORDER_STATUS_LABELS[rowStatusCode(row, Date.now())] },
      { title: 'Итог', value: (row: Row) => rub(row.totalAmountRub) },
    ],
    [acceptedOrCrew],
  );

  const printRows = useCallback((items: Row[]) => {
    printRowsPreview({
      title: items.length > 1 ? `Выделенные наряды (${items.length})` : `Наряд №${items[0]?.workOrderNumber ?? '-'}`,
      sectionTitle: 'Список нарядов',
      rows: items,
      columns: contextColumns,
    });
  }, [contextColumns]);

  const copyRows = useCallback(async (items: Row[]) => {
    await copyRowsToClipboard(items, contextColumns);
    setStatus(buildCopyRowsStatus(items.length));
  }, [contextColumns]);

  async function createWithKind(kind: WorkOrderKind) {
    if (creating) return;
    setKindPickerOpen(false);
    setCreating(true);
    setStatus('');
    try {
      // Phase 2 (deferred-create): create() no longer writes a row — it returns a fresh id +
      // empty payload. We open the card seeded with the chosen kind; the operations row (and the
      // number) materialize on the first save. An abandoned empty card leaves nothing behind.
      const r = await window.matrica.workOrders.create();
      if (!r.ok) {
        setStatus(`Ошибка: ${r.error}`);
        return;
      }
      await props.onOpen(r.id, { initialPayload: { ...r.payload, workOrderKind: kind } });
    } catch (e) {
      setStatus(`Ошибка: ${String(e)}`);
    } finally {
      setCreating(false);
    }
  }

  const deleteRows = useCallback(async (ids: string[]) => {
    if (!props.canDelete) return;
    if (!ids.length) return;
    const message = buildDeleteConfirmMessage({
      selectedCount: ids.length,
      selectedManyLabel: 'выбранные наряды',
      singleLabel: 'наряд',
    });
    const ok = await confirm({ detail: `${message}\n\nЭто действие обычно нельзя отменить.` });
    if (!ok) return;
    const failed: string[] = [];
    for (const id of ids) {
      const r = await window.matrica.workOrders.delete(id);
      if (!r.ok) failed.push(`${id}: ${r.error}`);
    }
    setStatus(
      buildDeleteRowsStatus({
        failedCount: failed.length,
        deletedCount: ids.length,
        deletedManyLabel: 'документов',
      }),
    );
    selection.clearSelection();
    await refresh();
  }, [props.canDelete, confirm, selection, refresh]);

  type WorkOrderColumn = ColumnDescriptor & {
    printValue?: (row: any) => string;
    printSkip?: boolean;
    sortKey?: SortKey;
    width?: number;
    kind?: ListColumnKind;
    tdStyle?: React.CSSProperties;
    tdTitle?: (row: Row) => string;
    render: (row: Row) => React.ReactNode;
  };
  const allColumns = useMemo<WorkOrderColumn[]>(
    () => [
      { id: 'date', label: 'Дата создания наряда', tabletLabel: 'Создан', sortKey: 'date', kind: 'date', render: (row) => (row.orderDate ? formatMoscowDate(row.orderDate) : '-') },
      { id: 'start', label: 'Начало работ', tabletLabel: 'Начало', sortKey: 'start', kind: 'date', render: (row) => (row.startDate ? formatMoscowDate(row.startDate) : '-') },
      { id: 'number', label: '№ наряда', tabletLabel: '№', sortKey: 'number', kind: 'name', render: (row) => row.workOrderNumber },
      { id: 'due', label: 'Срок', sortKey: 'due', kind: 'date', render: (row) => (row.dueDate ? formatMoscowDate(row.dueDate) : '-') },
      { id: 'part', label: 'Виды работ', tabletLabel: 'Работы', sortKey: 'part', kind: 'text', render: (row) => row.workType || '-' },
      { id: 'brand', label: 'Марка дв.', tabletLabel: 'Марка', sortKey: 'brand', kind: 'text', render: (row) => row.engineBrand || '-' },
      { id: 'engineNo', label: '№ дв.', sortKey: 'engineNo', kind: 'text', render: (row) => row.engineNumber || '-' },
      {
        id: 'engineInternalNo',
        label: 'Внутр. №',
        tabletLabel: 'Вн.№',
        sortKey: 'engineInternalNo',
        kind: 'text',
        render: (row) => row.engineInternalNumber || '-',
      },
      {
        id: 'completed',
        label: 'Завершён',
        tabletLabel: 'Готов',
        sortKey: 'completed',
        kind: 'date',
        render: (row) => {
          // closed-дата, для незакрытых — «Дата выполнения» карточки (по ней статус уже
          // деривится «выполнен» — колонка была прочерком при живом бейдже статуса).
          const completed = row.completedAt ?? row.completedDate;
          if (!completed) return '-';
          const late = rowStatusCode(row, Date.now()) === 'done_late';
          return <span style={late ? { color: '#b91c1c', fontWeight: 600 } : undefined}>{formatMoscowDate(Number(completed))}</span>;
        },
      },
      { id: 'crew', label: 'Бригада', sortKey: 'crew', kind: 'num', render: (row) => row.crewCount },
      {
        id: 'performers',
        label: 'Исполнители',
        tabletLabel: 'Исполн.',
        sortKey: 'performers',
        kind: 'name',
        tdStyle: { width: 200, maxWidth: 200, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
        tdTitle: (row) => acceptedOrCrew(row) || '-',
        render: (row) => acceptedOrCrew(row) || '-',
      },
      { id: 'total', label: 'Итог', sortKey: 'total', kind: 'num', render: (row) => rub(row.totalAmountRub) },
      // В печать и выгрузку статус идёт подписью, а не пустой ячейкой: на экране он
      // отрисован компонентом (`StatusBadge`), из разметки текста не достать.
      {
        id: 'status',
        label: 'Статус',
        sortKey: 'status',
        width: 150,
        render: (row) => <StatusBadge code={rowStatusCode(row, Date.now())} />,
        printValue: (row) => WORK_ORDER_STATUS_LABELS[rowStatusCode(row, Date.now())] ?? '',
      },
      {
        id: 'updatedAt',
        label: 'Дата изменения',
        tabletLabel: 'Изм.',
        sortKey: 'updatedAt',
        kind: 'date',
        render: (row) => (row.updatedAt ? formatMoscowDateTime(row.updatedAt) : '—'),
      },
    ],
    [acceptedOrCrew],
  );
  const allColumnIds = useMemo(() => allColumns.map((c) => c.id), [allColumns]);
  const columnsById = useMemo(() => new Map(allColumns.map((c) => [c.id, c])), [allColumns]);
  const columnLayout = useColumnLayout('list:work-orders:columns', allColumnIds);
  const visibleColumns = useMemo(
    () =>
      columnLayout.order
        .map((id) => columnsById.get(id))
        .filter((col): col is WorkOrderColumn => Boolean(col))
        .filter((col) => columnLayout.isVisible(col.id)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- isVisible only reads columnLayout.hidden, which is a dep; useColumnLayout returns a fresh object/isVisible closure each render, so listing columnLayout would recompute this memo on every render
    [columnLayout.order, columnLayout.hidden, columnsById],
  );
  const columnDescriptors = useMemo<ColumnDescriptor[]>(() => allColumns.map((c) => ({ id: c.id, label: c.label, ...(c.tabletLabel ? { tabletLabel: c.tabletLabel } : {}) })), [allColumns]);
  const printColumns = useMemo(() => buildListPrintColumns(allColumns), [allColumns]);
  const [printDialogOpen, setPrintDialogOpen] = useState(false);

  function renderTableHeader() {
    const allInOrder = columnLayout.order
      .map((id) => columnsById.get(id))
      .filter((col): col is WorkOrderColumn => Boolean(col));
    return (
      <thead>
        <tr style={{ background: 'linear-gradient(135deg, #065f46 0%, #0f766e 120%)', color: '#fff' }}>
          <RowNumberHeaderCell style={{ borderBottom: '1px solid rgba(255,255,255,0.25)', padding: 8 }} />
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
                style={{ ...manualThAnchor(), textAlign: 'left', borderBottom: '1px solid rgba(255,255,255,0.25)', padding: 8, cursor: col.sortKey ? 'pointer' : 'default', ...(col.width ? { width: col.width } : {}), ...manualWidth(columnLayout.widthOf(col.id)) }}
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
    const selected = selection.isSelected(row.id);
    const rowBg = WO_STATUS_PALETTE[rowStatusCode(row, Date.now())].rowBg;
    return {
      'data-list-selected': selected ? 'true' : undefined,
      // Маркер строки для выделения контуром (Ctrl + рамка).
      'data-list-row': 'true',
      'data-list-row-key': row.id,
      style: { cursor: 'pointer', ...(selected ? {} : { background: rowBg }) },
      onClick: () => {
        selection.onRowPrimaryAction(row.id);
        void props.onOpen(row.id);
      },
      onContextMenu: (e) => {
        const result = selection.onRowContextMenu(e, row.id);
        if (!result.openMenu) return;
        setMenu({ x: e.clientX, y: e.clientY, targetIds: result.targetIds, bulk: result.bulk });
      },
    };
  }

  function renderWorkOrderCells(row: Row) {
    return (
      <>
        {visibleColumns.map((col) => (
          <td
            key={col.id}
            {...listCellKindProps(col.kind)}
            style={{ borderBottom: '1px solid #f3f4f6', padding: 8, cursor: 'pointer', ...(col.tdStyle ?? {}) }}
            {...(col.tdTitle ? { title: col.tdTitle(row) } : {})}
          >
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
            {items.map((row, i) => (
              <tr key={row.id} {...rowProps(row)}>
                <RowNumberCell n={startIndex + i + 1} style={{ borderBottom: '1px solid #f3f4f6', padding: 8 }} />
                {renderWorkOrderCells(row)}
              </tr>
            ))}
            {items.length === 0 && (
              <tr>
                <td style={{ padding: 10, color: '#6b7280' }} colSpan={Math.max(1, visibleColumns.length) + 2}>
                  Ничего не найдено
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    );
  }

  const totalRowsAmount = useMemo(() => rows.reduce((acc, row) => acc + Number(row.totalAmountRub ?? 0), 0), [rows]);
  const menuRows = useMemo(() => (menu ? resolveMenuRows(menu.targetIds, rowById) : []), [menu, rowById]);
  const menuItems = useMemo(() => {
    if (!menu) return [];
    return buildListContextMenuItems({
      rows: menuRows,
      bulk: menu.bulk,
      getId: (row) => row.id,
      onSelect: selection.toggleSelect,
      onClearSelection: selection.clearSelection,
      hasSelection: selection.selectedCount > 0,
      // Меню собирается из объявления действий списка (промт КАРМАНА #67).
      actions: [
        listPrintAction({ available: true, print: printRows }),
        listCopyAction({ available: true, copy: copyRows }),
        listDeleteAction<Row>({ available: props.canDelete, remove: deleteRows, getId: (row) => row.id }),
      ],
    });
  }, [menu, menuRows, props.canDelete, selection, printRows, copyRows, deleteRows]);

  return (
    <div data-list-root="true" style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {/* mx-page-toolbar — планшетный режим убирает ряд при прокрутке списка. */}
      <PageToolbar layoutId="toolbar:list:work-orders">
        {/* Нейросеть в разделе (промт КАРМАНА #176, разрез 4): открывает тот же чат
            «ИИваныча» с вопросом, в котором едет контекст раздела «Наряды». */}
        <AiSectionButton key="ai" section="work_orders" />
        {props.canCreate && (
          <Button
            key="create"
            disabled={creating}
            onClick={() => setKindPickerOpen(true)}
          >
            {creating ? 'Создание…' : 'Создать наряд'}
          </Button>
        )}
        {props.onOpenReport && (
          <Button key="report" variant="ghost" onClick={() => props.onOpenReport?.()}>
            Отчёт по нарядам
          </Button>
        )}
        <ToolbarPin key="search" keep>
          <ToolbarSearchField value={query} onChange={(v) => patchState({ query: v })} placeholder="Поиск по всем данным наряда…" />
        </ToolbarPin>
        <div key="month" style={{ width: 160 }}>
          <Input type="month" value={month} onChange={(e) => patchState({ month: e.target.value })} title="Месяц нарядов" />
        </div>
        <div key="type-kind" style={{ width: 180 }}>
          <select
            value={typeKind}
            onChange={(e) => patchState({ typeKind: e.target.value })}
            title="Фильтр по типу наряда — применяется сразу, поверх текущего списка"
            style={{
              width: '100%',
              height: 32,
              padding: '0 8px',
              borderRadius: 6,
              border: '1px solid var(--border, #d1d5db)',
              background: 'var(--input-bg, #fff)',
              color: 'var(--text)',
              fontSize: 13,
            }}
          >
            <option value="">Все типы</option>
            {WORK_ORDER_KIND_ORDER.map((k) => (
              <option key={k} value={k}>
                {WORK_ORDER_KIND_LABELS[k]}
              </option>
            ))}
          </select>
        </div>
        <Button key="apply" variant="ghost" onClick={() => void refresh()}>
          Применить фильтр
        </Button>
        <span key="summary" style={{ color: '#6b7280', fontSize: 12, whiteSpace: 'nowrap' }}>Итог по списку: {rub(totalRowsAmount)}</span>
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
          title="Список нарядов"
          columns={printColumns}
          visibleColumnIds={visibleColumns.map((c) => c.id)}
          listUiState={listState}
          rows={displayRows}
          selectedRows={displayRows.filter((row: any) => selection.isSelected(String(row.id)))}
          storageKey="list:work-orders:printFields"
          templateEntityKey="work_order"
          filtersSummary={describeFacetSelection([], {}, {
            search: query,
            extra: [
              month ? `Месяц: ${formatMonthLabel(month) || month}` : '',
              typeKind ? `Тип: ${WORK_ORDER_KIND_LABELS[typeKind as WorkOrderKind] ?? typeKind}` : '',
            ],
          })}
        />
      </PageToolbar>

      {/* Диалог печати вне ряда кнопок: в ряду он уехал бы в меню переполнения вместе со своей
          кнопкой и открывался бы внутри выпадающей панели. */}
      {printDialogOpen && (
        <ListPrintDialog
          title="Список нарядов"
          columns={printColumns}
          visibleColumnIds={visibleColumns.map((c) => c.id)}
          listUiState={listState}
          rows={displayRows}
          selectedRows={displayRows.filter((row: any) => selection.isSelected(String(row.id)))}
          storageKey="list:work-orders:printFields"
          templateEntityKey="work_order"
          filtersSummary={describeFacetSelection([], {}, {
            search: query,
            extra: [
              month ? `Месяц: ${formatMonthLabel(month) || month}` : '',
              typeKind ? `Тип: ${WORK_ORDER_KIND_LABELS[typeKind as WorkOrderKind] ?? typeKind}` : '',
            ],
          })}
          onClose={() => setPrintDialogOpen(false)}
        />
      )}

      {status && <div style={{ marginTop: 10, color: status.startsWith('Ошибка') ? '#b91c1c' : '#6b7280' }}>{status}</div>}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'nowrap' }}>
        <ListCount total={rows.length} shown={displayRows.length} style={{ marginTop: 6, flex: '0 0 auto' }} />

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
          <TwoColumnList items={displayRows} enabled renderColumn={(items, _c, _n, startIndex) => renderTable(items, startIndex)} />
        ) : (
          <VirtualTable
            scrollElementRef={containerRef}
            count={displayRows.length}
            header={renderTableHeader()}
            renderCells={(i) => renderWorkOrderCells(displayRows[i]!)}
            getRowKey={(i) => displayRows[i]!.id}
            getRowProps={(i) => rowProps(displayRows[i]!)}
            colCount={Math.max(1, visibleColumns.length) + 1}
            rowNumbers
            estimateSize={44}
            emptyState="Ничего не найдено"
            columnWidths={visibleColumns.map((c) => ({ id: c.id, width: columnLayout.widthOf(c.id) }))}
          />
        )}
      </div>
      <ListLassoLayer enabled={listBehavior.lasso} onSelect={selection.selectMany} />
      {menu && menuItems.length > 0 ? (
        <ListContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => setMenu(null)} />
      ) : null}
      <WorkOrderKindPickerDialog
        open={kindPickerOpen}
        onClose={() => setKindPickerOpen(false)}
        onPick={(kind) => {
          void createWithKind(kind);
        }}
      />
    </div>
  );
}

