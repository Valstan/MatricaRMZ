import React, { useCallback, useEffect, useMemo, useState } from 'react';

import {
  EMPLOYEE_FACETS,
  applyEmployeeFacets,
  describeFacetSelection,
  employeeFacetIsActive,
  employeeRoleLabelRu,
  employmentStatusLabelRu,
  resolveEmploymentStatusCode,
  sanitizeEmployeeFacetSelection,
  type EmployeeFacetSelection,
  type FacetDescriptor,
  type FacetSelection,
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
import { FacetFilter } from '../components/FacetFilter.js';
import { FacetPanelToggle } from '../components/FacetPanelToggle.js';
import { useConfirm } from '../components/ConfirmContext.js';
import { ToolbarSearchField } from '../components/ToolbarSearchField.js';
import { ListContextMenu } from '../components/ListContextMenu.js';

import { useCardContentIds } from '../hooks/useListDeepFilter.js';
import { ListRowThumbs } from '../components/ListRowThumbs.js';
import { type WarehouseListPageSize } from '../components/WarehouseListPager.js';
import { TwoColumnList } from '../components/TwoColumnList.js';
import { VirtualTable, type VirtualTableRowProps } from '../components/VirtualTable.js';
import { useWindowWidth } from '../hooks/useWindowWidth.js';
import { useListColumnsMode } from '../hooks/useListColumnsMode.js';
import { useColumnLayout } from '../hooks/useColumnLayout.js';
import { useListSelection } from '../hooks/useListSelection.js';
import { useListBehaviorSettings } from '../hooks/useListBehaviorSettings.js';
import { ListLassoLayer } from '../components/ListLassoLayer.js';
import { SearchModeToggle, searchModeOf } from '../components/SearchModeToggle.js';
import { searchModeEmptyText } from '../components/SearchModeHint.js';
import { useSearchMode } from '../hooks/useSearchMode.js';
import { EmployeeDedupeDialog } from '../components/EmployeeDedupeDialog.js';
import { useListUiState, usePersistedScrollTop } from '../hooks/useListBehavior.js';
import { useLiveDataRefresh } from '../hooks/useLiveDataRefresh.js';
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
import { formatMoscowDateTime } from '../utils/dateUtils.js';
import { matchesQueryInRecord } from '../utils/search.js';
import { listHeaderKindProps, listCellKindProps, type ListColumnKind } from '../utils/listColumnKinds.js';
import { isAndroidPlatform, tabletColumnLabel } from '../platform.js';
import { ListCount } from '../components/ListCount.js';
import { RowNumberCell, RowNumberHeaderCell } from '../components/RowNumberCell.js';

type Row = {
  id: string;
  displayName?: string;
  position?: string | null;
  departmentName?: string | null;
  workshopId?: string | null;
  employmentStatus?: string | null;
  terminationDate?: number | null;
  accessEnabled?: boolean;
  systemRole?: string | null;
  deleteRequestedAt?: number | null;
  deleteRequestedById?: string | null;
  deleteRequestedByUsername?: string | null;
  personnelNumber?: string | null;
  updatedAt: number;
  attachmentPreviews?: Array<{ id: string; name: string; mime: string | null }>;
  /** Поля ниже досчитывает страница для ступенчатого фильтра (`employeeListFacets`). */
  workshopName?: string;
  hasFiles?: boolean;
};

type SortKey = 'displayName' | 'personnelNumber' | 'position' | 'departmentName' | 'employmentStatus' | 'access' | 'updatedAt';

type EmployeesListUiState = {
  query: string;
  sortKey: SortKey;
  sortDir: 'asc' | 'desc';
  showPreviews?: boolean;
  pageSize?: WarehouseListPageSize;
  pageIndex?: number;
  /** Ступенчатый фильтр: какие столбцы участвуют и что в них выбрано (пусто = все). */
  facetFields?: string[];
  facets?: EmployeeFacetSelection;
};

export function EmployeesPage(props: { onOpen: (id: string) => Promise<void>; canCreate: boolean; canDelete: boolean; refreshKey?: number }) {
  const { confirm } = useConfirm();
  const { state: listState, patchState } = useListUiState<EmployeesListUiState>('list:employees', {
    query: '',
    sortKey: 'updatedAt' as SortKey,
    sortDir: 'desc' as const,
    showPreviews: true,
    pageSize: 50 as WarehouseListPageSize,
    pageIndex: 0,
  });
  // Ступенчатый фильтр (владелец 12.09.2026): состояние роумится вместе со списком, как у двигателей.
  const facets = useMemo<EmployeeFacetSelection>(() => sanitizeEmployeeFacetSelection(listState.facets), [listState.facets]);
  const facetFields = useMemo<string[]>(() => {
    const raw = Array.isArray(listState.facetFields) ? listState.facetFields : [];
    const known = raw.filter((id: string) => EMPLOYEE_FACETS.some((f) => f.id === id));
    const active = EMPLOYEE_FACETS.filter((f) => employeeFacetIsActive(facets, f.id)).map((f) => f.id);
    // Ступень с выбранными значениями показываем всегда: иначе отбор идёт, а чем — не видно.
    return Array.from(new Set([...known, ...active]));
  }, [listState.facetFields, facets]);
  const { containerRef, onScroll } = usePersistedScrollTop('list:employees');
  const query = String(listState.query ?? '');
  const { similar: searchSimilar, toggle: toggleSearchMode, reset: resetSearchMode } = useSearchMode({ query });
  const searchMode = searchModeOf(searchSimilar);
  const [rows, setRows] = useState<Row[]>([]);
  const [dedupeOpen, setDedupeOpen] = useState(false);
  const [status, setStatus] = useState('');
  const [menu, setMenu] = useState<{ x: number; y: number; targetIds: string[]; bulk: boolean } | null>(null);
  const [workshops, setWorkshops] = useState<Array<{ id: string; label: string }>>([]);
  const [assignOpen, setAssignOpen] = useState(false);
  const [assignWorkshopId, setAssignWorkshopId] = useState('');
  const width = useWindowWidth();
  const { isMultiColumn } = useListColumnsMode();
  const twoCol = isMultiColumn && width >= 1400;

  const refresh = useCallback(async (opts?: { silent?: boolean }) => {
    const silent = opts?.silent === true;
    try {
      if (!silent) setStatus('Загрузка…');
      const list = await window.matrica.employees.list();
      setRows(list as any);
      if (!silent) setStatus('');
    } catch (e) {
      if (!silent) setStatus(`Ошибка: ${String(e)}`);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    void refresh();
  }, [props.refreshKey, refresh]);

  useEffect(() => {
    void (async () => {
      try {
        const r = await window.matrica.workshops.list();
        const wrows = r && (r as any).ok && Array.isArray((r as any).rows) ? (r as any).rows : [];
        const opts = (wrows as any[]).map((w) => ({ id: String(w.id), label: String(w.name ?? w.id) }));
        opts.sort((a, b) => a.label.localeCompare(b.label, 'ru'));
        setWorkshops(opts);
      } catch {
        // список цехов не критичен для страницы
      }
    })();
  }, []);

  useLiveDataRefresh(
    useCallback(async () => {
      await refresh({ silent: true });
    }, [refresh]),
    { intervalMs: 15000, domains: ['employees', 'directories'] },
  );

  // Верхний поиск: поля строки + внутрь карточки (EAV).
  const getRowId = useCallback((row: Row) => String(row.id), []);
  const deepIds = useCardContentIds(rows, getRowId, query);
  const workshopNameById = useMemo(
    () => new Map(workshops.map((workshop) => [workshop.id, workshop.label])),
    [workshops],
  );
  const formatDepartment = useCallback(
    (row: Row) => {
      const department = String(row.departmentName ?? '').trim();
      const workshop = row.workshopId ? String(workshopNameById.get(row.workshopId) ?? '').trim() : '';
      if (department && workshop) return `${department} · ${workshop}`;
      return department || workshop || '—';
    },
    [workshopNameById],
  );
  // Ступени читают цех именем и признак файлов: в строке сервиса лежит id цеха и список превью.
  const facetRows = useMemo<Row[]>(
    () =>
      rows.map((row) => ({
        ...row,
        workshopName: row.workshopId ? String(workshopNameById.get(row.workshopId) ?? '') : '',
        hasFiles: (row.attachmentPreviews?.length ?? 0) > 0,
      })),
    [rows, workshopNameById],
  );
  // Поиск отбирает первым, ступени — вторым: варианты ступеней считаются по найденному.
  const searched = useMemo(() => {
    return facetRows.filter(
      (row) =>
        matchesQueryInRecord(query, row, [
          formatDepartment(row),
          employmentStatusLabelRu(resolveEmploymentStatusCode(row.employmentStatus, row.terminationDate)),
          row.accessEnabled === true ? employeeRoleLabelRu(row.systemRole) : 'запрещено',
        ], searchMode) || (deepIds?.has(String(row.id)) ?? false),
    );
  }, [deepIds, facetRows, formatDepartment, query, searchMode]);
  const filtered = useMemo(() => applyEmployeeFacets(searched, facets), [searched, facets]);
  const summary = useMemo(() => {
    let working = 0;
    let fired = 0;
    let accessEnabled = 0;
    for (const row of rows) {
      if (resolveEmploymentStatusCode(row.employmentStatus, row.terminationDate) === 'fired') fired += 1;
      else working += 1;
      if (row.accessEnabled === true) accessEnabled += 1;
    }
    return { total: rows.length, working, fired, accessEnabled };
  }, [rows]);
  const sortKey = listState.sortKey as SortKey;
  const sortDir = listState.sortDir as 'asc' | 'desc';

  const sortValue = useCallback((row: Row, key: SortKey) => {
    switch (key) {
      case 'displayName':
        return String(row.displayName ?? '').toLowerCase();
      case 'personnelNumber':
        return String(row.personnelNumber ?? '').toLowerCase();
      case 'position':
        return String(row.position ?? '').toLowerCase();
      case 'departmentName':
        return formatDepartment(row).toLowerCase();
      case 'employmentStatus':
        return employmentStatusLabelRu(resolveEmploymentStatusCode(row.employmentStatus, row.terminationDate));
      case 'access':
        return row.accessEnabled === true ? employeeRoleLabelRu(row.systemRole).toLowerCase() : 'запрещено';
      case 'updatedAt':
        return Number(row.updatedAt ?? 0);
      default:
        return String(row.displayName ?? '').toLowerCase();
    }
  }, [formatDepartment]);

  const sorted = useMemo(() => {
    const sortKey = listState.sortKey as SortKey;
    const sortDir = listState.sortDir as 'asc' | 'desc';
    const dir = sortDir === 'asc' ? 1 : -1;
    return [...filtered].sort((a, b) => {
      const av = sortValue(a, sortKey);
      const bv = sortValue(b, sortKey);
      if (typeof av === 'number' && typeof bv === 'number') {
        if (av === bv) return a.id.localeCompare(b.id, 'ru') * dir;
        return av > bv ? dir : -dir;
      }
      const as = String(av ?? '');
      const bs = String(bv ?? '');
      if (as === bs) return a.id.localeCompare(b.id, 'ru') * dir;
      return as.localeCompare(bs, 'ru') * dir;
    });
  }, [filtered, listState.sortDir, listState.sortKey, sortValue]);
  const rowById = useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows]);
  const displayRows = sorted;

  const selection = useListSelection(displayRows.map((row) => row.id));
  // Правила поведения списков — из общего источника (D-248), без частных настроек страницы.
  const listBehavior = useListBehaviorSettings();

  const headerCellStyle: React.CSSProperties = {
    padding: '10px 12px',
    textAlign: 'left',
    fontWeight: 700,
    fontSize: 14,
    color: '#374151',
    position: 'sticky',
    top: 0,
    background: '#f9fafb',
    zIndex: 1,
  };

  const headerButtonStyle: React.CSSProperties = {
    appearance: 'none',
    border: 'none',
    background: 'transparent',
    padding: 0,
    margin: 0,
    font: 'inherit',
    color: 'inherit',
    cursor: 'pointer',
  };

  const renderSortLabel = (label: string, key: SortKey) => {
    const active = sortKey === key;
    const suffix = active ? (sortDir === 'asc' ? ' ^' : ' v') : '';
    return (
      <button
        type="button"
        style={headerButtonStyle}
        onClick={() => {
          if (active) {
            patchState({ sortDir: sortDir === 'asc' ? 'desc' : 'asc' });
            return;
          }
          patchState({ sortKey: key, sortDir: 'asc' });
        }}
      >
        {label}
        {suffix}
      </button>
    );
  };

  type EmployeeColumn = ColumnDescriptor & {
    printValue?: (row: any) => string;
    printSkip?: boolean;
    sortKey?: SortKey;
    cellAlign?: 'left' | 'right';
    width?: number;
    kind?: ListColumnKind;
    requireShowPreviews?: boolean;
    render: (row: Row) => React.ReactNode;
  };
  const allColumns = useMemo<EmployeeColumn[]>(
    () => [
      {
        id: 'displayName',
        label: 'Сотрудник',
        sortKey: 'displayName',
        kind: 'name',
        render: (row) => (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', color: '#111827' }}>
            <span>{row.displayName || '(без ФИО)'}</span>
            {row.deleteRequestedAt ? (
              <span style={{ fontSize: 11, padding: '2px 6px', borderRadius: 999, background: '#fef3c7', color: '#92400e', border: '1px solid #fde68a' }}>
                на удаление
              </span>
            ) : null}
          </div>
        ),
      },
      {
        id: 'personnelNumber',
        label: 'Табельный номер',
        tabletLabel: 'Таб. №',
        sortKey: 'personnelNumber',
        kind: 'num',
        render: (row) => row.personnelNumber || '—',
      },
      { id: 'position', label: 'Должность', sortKey: 'position', kind: 'name', render: (row) => row.position || '—' },
      { id: 'departmentName', label: 'Подразделение', tabletLabel: 'Подразд.', sortKey: 'departmentName', kind: 'name', render: formatDepartment },
      {
        id: 'employmentStatus',
        label: 'Статус',
        sortKey: 'employmentStatus',
        kind: 'flag',
        render: (row) => employmentStatusLabelRu(resolveEmploymentStatusCode(row.employmentStatus, row.terminationDate)),
      },
      {
        id: 'updatedAt',
        label: 'Дата изменения',
        tabletLabel: 'Изм.',
        sortKey: 'updatedAt',
        kind: 'date',
        render: (row) => (row.updatedAt ? formatMoscowDateTime(row.updatedAt) : '—'),
      },
      {
        id: 'access',
        label: 'Доступ',
        sortKey: 'access',
        kind: 'flag',
        render: (row) => (
          <span style={{ color: row.accessEnabled === true ? '#065f46' : '#b91c1c' }}>
            {row.accessEnabled === true ? employeeRoleLabelRu(row.systemRole) : 'запрещено'}
          </span>
        ),
      },
      { id: 'previews', label: 'Превью', cellAlign: 'right', kind: 'thumbs', requireShowPreviews: true, render: (row) => <ListRowThumbs files={row.attachmentPreviews ?? []} /> },
    ],
    [formatDepartment],
  );
  const allColumnIds = useMemo(() => allColumns.map((c) => c.id), [allColumns]);
  const columnsById = useMemo(() => new Map(allColumns.map((c) => [c.id, c])), [allColumns]);
  const columnLayout = useColumnLayout('list:employees:columns', allColumnIds);
  const visibleColumns = useMemo(
    () =>
      columnLayout.order
        .map((id) => columnsById.get(id))
        .filter((col): col is EmployeeColumn => Boolean(col))
        .filter((col) => columnLayout.isVisible(col.id)),
    // Колонку превью оператор убирает в шапке столбца или в «Колонках списка» — отдельной
    // кнопки тулбара для той же колонки быть не должно (владелец 08.09.2026).
    // eslint-disable-next-line react-hooks/exhaustive-deps -- isVisible only derives from columnLayout.hidden, which is tracked; useColumnLayout returns a fresh object every render, so depending on columnLayout itself would defeat the memo
    [columnLayout.order, columnLayout.hidden, columnsById],
  );
  const showPreviews = useMemo(() => visibleColumns.some((col) => col.requireShowPreviews), [visibleColumns]);
  const columnDescriptors = useMemo<ColumnDescriptor[]>(() => allColumns.map((c) => ({ id: c.id, label: c.label, ...(c.tabletLabel ? { tabletLabel: c.tabletLabel } : {}) })), [allColumns]);
  const printColumns = useMemo(() => buildListPrintColumns(allColumns), [allColumns]);
  const [printDialogOpen, setPrintDialogOpen] = useState(false);

  function renderTableHeader() {
    const allInOrder = columnLayout.order
      .map((id) => columnsById.get(id))
      .filter((col): col is EmployeeColumn => Boolean(col));
    return (
      <thead>
        <tr style={{ borderBottom: '1px solid #e5e7eb' }}>
          <RowNumberHeaderCell style={{ ...headerCellStyle, textAlign: undefined }} />
          {allInOrder.map((col) => {
            const visible = columnLayout.isVisible(col.id);
            // Hidden columns render nothing at all: a placeholder <th> here had no matching
            // <td> in the body, so every column past the first hidden one sat under the wrong
            // header — headers stayed wide while the cells under them narrowed.
            if (!visible) return null;
            return (
              <th key={col.id} {...listHeaderKindProps(col.kind, col.label)} {...manualWidthAttr(columnLayout.widthOf(col.id))} style={{ ...manualThAnchor(), ...headerCellStyle, textAlign: col.cellAlign ?? 'left', ...(col.width ? { width: col.width } : {}), ...manualWidth(columnLayout.widthOf(col.id)) }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                  <span>{col.sortKey ? renderSortLabel(tabletColumnLabel(col.label, col.tabletLabel), col.sortKey) : tabletColumnLabel(col.label, col.tabletLabel)}</span>
                  <ColumnToggleButton
                    colId={col.id}
                    visible
                    alwaysVisible={col.alwaysVisible}
                    onToggle={() => columnLayout.setVisible(col.id, false)}
                  />
                </span>
                <ColumnResizeHandle columnId={col.id} layout={columnLayout} />
              </th>
            );
          })}
          <th className="list-col-filler" aria-hidden="true" />
        </tr>
      </thead>
    );
  }

  const contextColumns = useMemo(
    () => [
      { title: 'Сотрудник', value: (row: Row) => row.displayName || '(без ФИО)' },
      { title: 'Табельный номер', value: (row: Row) => row.personnelNumber || '—' },
      { title: 'Должность', value: (row: Row) => row.position || '—' },
      { title: 'Подразделение', value: formatDepartment },
      {
        title: 'Статус',
        value: (row: Row) => employmentStatusLabelRu(resolveEmploymentStatusCode(row.employmentStatus, row.terminationDate)),
      },
      {
        title: 'Доступ',
        value: (row: Row) => (row.accessEnabled === true ? employeeRoleLabelRu(row.systemRole) : 'запрещено'),
      },
    ],
    [formatDepartment],
  );

  const printRows = useCallback((items: Row[]) => {
    printRowsPreview({
      title: items.length > 1 ? `Выделенные сотрудники (${items.length})` : `Сотрудник: ${items[0]?.displayName || '(без ФИО)'}`,
      sectionTitle: 'Список сотрудников',
      rows: items,
      columns: contextColumns,
    });
  }, [contextColumns]);

  const copyRows = useCallback(async (items: Row[]) => {
    await copyRowsToClipboard(items, contextColumns);
    setStatus(buildCopyRowsStatus(items.length));
  }, [contextColumns]);

  const deleteRows = useCallback(async (ids: string[]) => {
    if (!props.canDelete || ids.length === 0) return;
    const message = buildDeleteConfirmMessage({
      selectedCount: ids.length,
      selectedManyLabel: 'выделенных сотрудников',
      singleLabel: 'сотрудника',
    });
    const ok = await confirm({ detail: `${message}\n\nЭто действие обычно нельзя отменить.` });
    if (!ok) return;
    let failed = 0;
    for (const id of ids) {
      const r = await window.matrica.employees.delete(id);
      if (!r.ok) failed += 1;
    }
    setStatus(
      buildDeleteRowsStatus({
        failedCount: failed,
        deletedCount: ids.length,
        deletedManyLabel: 'сотрудников',
      }),
    );
    selection.clearSelection();
    await refresh();
  }, [confirm, props.canDelete, refresh, selection]);

  const assignWorkshopToSelected = useCallback(async () => {
    const ids = Array.from(selection.selectedIds);
    if (!props.canCreate || ids.length === 0) return;
    setStatus(`Назначение цеха (${ids.length})…`);
    let failed = 0;
    for (const id of ids) {
      const r = await window.matrica.employees.setAttr(id, 'workshop_id', assignWorkshopId || null);
      if (!r.ok) failed += 1;
    }
    setStatus(failed ? `Готово, ошибок: ${failed} из ${ids.length}` : `Цех назначен: ${ids.length}`);
    setAssignOpen(false);
    selection.clearSelection();
    await refresh();
  }, [assignWorkshopId, props.canCreate, refresh, selection]);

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

  function renderEmployeeCells(row: Row) {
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
                  {rows.length === 0 ? 'Нет сотрудников' : searchModeEmptyText(searchSimilar, query, 'Не найдено')}
                </td>
              </tr>
            )}
            {items.map((row, i) => (
              <tr key={row.id} {...rowProps(row)}>
                <RowNumberCell n={startIndex + i + 1} style={{ padding: '10px 12px', fontSize: 14, color: '#6b7280' }} />
                {renderEmployeeCells(row)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div data-list-root="true" style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <PageToolbar layoutId="toolbar:list:employees">
        {/* Нейросеть в разделе (промт КАРМАНА #176, разрез 4): открывает тот же чат
            «ИИваныча» с вопросом, в котором едет контекст раздела «Сотрудники». */}
        <AiSectionButton key="ai" section="employees" />
        {props.canCreate && (
          <Button
            key="create"
            onClick={async () => {
              try {
                setStatus('Создание сотрудника...');
                const r = await window.matrica.employees.create();
                if (!r.ok) {
                  setStatus(`Ошибка: ${r.error}`);
                  return;
                }
                setStatus('');
                await props.onOpen(r.id);
              } catch (e) {
                setStatus(`Ошибка: ${String(e)}`);
              }
            }}
          >
            Создать сотрудника
          </Button>
        )}
        <ToolbarPin key="search" keep>
          <ToolbarSearchField value={query} onChange={(v) => patchState({ query: v, pageIndex: 0 })} placeholder="Поиск по всем данным сотрудника (и внутри карточек)…" />
        </ToolbarPin>
        {/* «Похожие» — рядом с поиском (промт КАРМАНА #281). */}
        <ToolbarPin key="similar">
          <SearchModeToggle similar={searchSimilar} onToggle={() => { toggleSearchMode(); patchState({ pageIndex: 0 }); }} />
        </ToolbarPin>
        {/* Панель фильтров открывается и сворачивается этой кнопкой (владелец 25.11.2026,
            промт КАРМАНА #151). */}
        <ToolbarPin key="filters">
          <FacetPanelToggle usageKey="list:employees" />
        </ToolbarPin>
        {props.canCreate && (
          <Button key="duplicates" variant="ghost" data-employee-dedupe-open onClick={() => setDedupeOpen(true)} title="Найти сотрудников, заведённых дважды, и объединить записи">
            Найти дубли
          </Button>
        )}
        <div
          key="summary"
          aria-label="Сводка по сотрудникам"
          style={{
            color: '#4b5563',
            fontSize: 13,
            lineHeight: 1.2,
            whiteSpace: 'nowrap',
          }}
        >
          Всего: {summary.total} · Работает: {summary.working} · Уволено: {summary.fired} · Доступ открыт: {summary.accessEnabled}
        </div>
        {props.canCreate && selection.selectedCount > 0 && (
          <Button key="assign-workshop" variant="ghost" onClick={() => { setAssignWorkshopId(''); setAssignOpen(true); }}>
            Назначить цех ({selection.selectedCount})
          </Button>
        )}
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
          title="Список сотрудников"
          columns={printColumns}
          visibleColumnIds={visibleColumns.map((c) => c.id)}
          listUiState={listState}
          rows={displayRows}
          selectedRows={displayRows.filter((row: any) => selection.isSelected(String(row.id)))}
          storageKey="list:employees:printFields"
          filtersSummary={describeFacetSelection(EMPLOYEE_FACETS, facets as FacetSelection, { search: query })}
        />
      </PageToolbar>

      {/* Диалог печати вне ряда кнопок: в ряду он уехал бы в меню переполнения вместе со своей
          кнопкой и открывался бы внутри выпадающей панели. */}
      {printDialogOpen && (
        <ListPrintDialog
          title="Список сотрудников"
          columns={printColumns}
          visibleColumnIds={visibleColumns.map((c) => c.id)}
          listUiState={listState}
          rows={displayRows}
          selectedRows={displayRows.filter((row: any) => selection.isSelected(String(row.id)))}
          storageKey="list:employees:printFields"
          filtersSummary={describeFacetSelection(EMPLOYEE_FACETS, facets as FacetSelection, { search: query })}
          onClose={() => setPrintDialogOpen(false)}
        />
      )}

      <div style={{ marginTop: 8, flex: '0 0 auto' }}>
        <FacetFilter<Row>
          facets={EMPLOYEE_FACETS as readonly FacetDescriptor<Row>[]}
          rows={searched}
          selection={facets as FacetSelection}
          fields={facetFields}
          usageKey="list:employees"
          onChangeSelection={(next) => patchState({ facets: next as EmployeeFacetSelection, pageIndex: 0 })}
          onChangeFields={(next) => patchState({ facetFields: next })}
          onReset={() => {
            resetSearchMode();
            patchState({ facets: {}, facetFields: [] });
          }}
        />
      </div>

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
            renderCells={(i) => renderEmployeeCells(displayRows[i]!)}
            getRowKey={(i) => displayRows[i]!.id}
            getRowProps={(i) => rowProps(displayRows[i]!)}
            colCount={Math.max(1, visibleColumns.length) + 1}
            rowNumbers
            estimateSize={showPreviews ? 56 : 44}
            emptyState={rows.length === 0 ? 'Нет сотрудников' : searchModeEmptyText(searchSimilar, query, 'Не найдено')}
            columnWidths={visibleColumns.map((c) => ({ id: c.id, width: columnLayout.widthOf(c.id) }))}
          />
        )}
      </div>
      {assignOpen ? (
        <div onClick={() => setAssignOpen(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: '#fff', borderRadius: 12, padding: 16, width: 380, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <strong>Назначить цех выбранным ({selection.selectedCount})</strong>
            <select
              value={assignWorkshopId}
              onChange={(e) => setAssignWorkshopId(e.target.value)}
              style={{ height: 34, padding: '4px 8px', borderRadius: 8, border: '1px solid #d1d5db', background: '#fff' }}
            >
              <option value="">— Очистить цех —</option>
              {workshops.map((w) => (<option key={w.id} value={w.id}>{w.label}</option>))}
            </select>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <Button variant="ghost" onClick={() => setAssignOpen(false)}>Отмена</Button>
              <Button variant="primary" onClick={() => void assignWorkshopToSelected()}>Применить</Button>
            </div>
          </div>
        </div>
      ) : null}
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
      {dedupeOpen && (
        <EmployeeDedupeDialog
          onClose={() => setDedupeOpen(false)}
          onMerged={() => {
            void refresh();
          }}
        />
      )}
    </div>
  );
}
