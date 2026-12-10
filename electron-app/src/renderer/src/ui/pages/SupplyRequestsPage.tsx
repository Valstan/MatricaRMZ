import React, { useCallback, useEffect, useMemo, useState } from 'react';

import { HUMAN_LABEL_NO_NUMBER, describeFacetSelection, formatMonthLabel, humanLabel, type SupplyRequestPayload } from '@matricarmz/shared';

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
import { Input } from '../components/Input.js';
import { ToolbarSearchField } from '../components/ToolbarSearchField.js';
import { ListRowThumbs } from '../components/ListRowThumbs.js';
import { VirtualTable, type VirtualTableRowProps } from '../components/VirtualTable.js';
import { TwoColumnList } from '../components/TwoColumnList.js';
import { ListCount } from '../components/ListCount.js';
import { RowNumberCell, RowNumberHeaderCell } from '../components/RowNumberCell.js';
import { useWindowWidth } from '../hooks/useWindowWidth.js';
import { sortArrow, toggleSort, useListUiState, usePersistedScrollTop, useSortedItems } from '../hooks/useListBehavior.js';
import { useLiveDataRefresh } from '../hooks/useLiveDataRefresh.js';
import { useListColumnsMode } from '../hooks/useListColumnsMode.js';
import { useColumnLayout } from '../hooks/useColumnLayout.js';
import { formatMoscowDate, formatMoscowDateTime } from '../utils/dateUtils.js';
import { listHeaderKindProps, listCellKindProps, type ListColumnKind } from '../utils/listColumnKinds.js';
import { isAndroidPlatform, tabletColumnLabel } from '../platform.js';

type Row = {
  id: string;
  requestNumber: string;
  compiledAt: number;
  sentAt?: number | null;
  arrivedAt?: number | null;
  status: string;
  title: string;
  itemsCount: number;
  departmentId: string;
  departmentName?: string | null;
  workshopId: string | null;
  sectionId: string | null;
  updatedAt: number;
  isIncomplete?: boolean;
  attachmentPreviews?: Array<{ id: string; name: string; mime: string | null }>;
};
type SortKey = 'requestNumber' | 'itemsCount' | 'compiledAt' | 'sentAt' | 'arrivedAt' | 'status' | 'updatedAt';

function statusLabel(s: string): string {
  return humanLabel('supply_request_status', s);
}

export function SupplyRequestsPage(props: {
  onOpen: (id: string, opts?: { initialPayload?: SupplyRequestPayload }) => Promise<void>;
  canCreate: boolean;
}) {
  const { state: listState, patchState } = useListUiState('list:supply_requests', {
    query: '',
    month: '',
    sortKey: 'updatedAt' as SortKey,
    sortDir: 'desc' as const,
  });
  const { containerRef, onScroll } = usePersistedScrollTop('list:supply_requests');
  const query = String(listState.query ?? '');
  const month = String(listState.month ?? '');
  const [rows, setRows] = useState<Row[]>([]);
  const [status, setStatus] = useState<string>('');
  const width = useWindowWidth();
  const { isMultiColumn } = useListColumnsMode();
  const twoCol = isMultiColumn && width >= 1600;

  const refresh = useCallback(async (opts?: { silent?: boolean }) => {
    const silent = opts?.silent === true;
    try {
      if (!silent) setStatus('Загрузка…');
      const r = await window.matrica.supplyRequests.list({
        ...(query.trim() ? { q: query.trim() } : {}),
        ...(month ? { month } : {}),
      });
      if (!r.ok) {
        if (!silent) setStatus(`Ошибка: ${r.error}`);
        return;
      }
      setRows(r.requests as any);
      if (!silent) setStatus('');
    } catch (e) {
      if (!silent) setStatus(`Ошибка: ${String(e)}`);
    }
  }, [month, query]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useLiveDataRefresh(
    useCallback(async () => {
      await refresh({ silent: true });
    }, [refresh]),
    { intervalMs: 15000, domains: ['supply', 'directories'] },
  );

  const sorted = useSortedItems(
    rows,
    listState.sortKey as SortKey,
    listState.sortDir,
    (row, key) => {
      if (key === 'requestNumber') return String(row.requestNumber ?? '').toLowerCase();
      if (key === 'itemsCount') return Number(row.itemsCount ?? 0);
      if (key === 'compiledAt') return Number(row.compiledAt ?? 0);
      if (key === 'sentAt') return Number(row.sentAt ?? 0);
      if (key === 'arrivedAt') return Number(row.arrivedAt ?? 0);
      if (key === 'status') return String(statusLabel(row.status) ?? '').toLowerCase();
      return Number(row.updatedAt ?? 0);
    },
    (row) => row.id,
  );
  const displayRows = sorted;

  function onSort(key: SortKey) {
    patchState(toggleSort(listState.sortKey as SortKey, listState.sortDir, key));
  }

  type RequestColumn = ColumnDescriptor & {
    printValue?: (row: any) => string;
    printSkip?: boolean;
    sortKey?: SortKey;
    cellAlign?: 'left' | 'right';
    width?: number;
    kind?: ListColumnKind;
    requireShowPreviews?: boolean;
    render: (r: Row) => React.ReactNode;
  };
  const allColumns = useMemo<RequestColumn[]>(
    () => [
      { id: 'requestNumber', label: 'Номер', sortKey: 'requestNumber', kind: 'name', render: (r) => r.requestNumber || HUMAN_LABEL_NO_NUMBER },
      { id: 'title', label: 'Описание заявки', tabletLabel: 'Описание', kind: 'text', render: (r) => r.title || '-' },
      { id: 'itemsCount', label: 'Кол-во пунктов', tabletLabel: 'Пунктов', sortKey: 'itemsCount', kind: 'num', render: (r) => r.itemsCount },
      { id: 'compiledAt', label: 'Дата создания', tabletLabel: 'Создана', sortKey: 'compiledAt', kind: 'date', render: (r) => (r.compiledAt ? formatMoscowDate(r.compiledAt) : '-') },
      { id: 'sentAt', label: 'Дата отправки', tabletLabel: 'Отпр.', sortKey: 'sentAt', kind: 'date', render: (r) => (r.sentAt ? formatMoscowDate(r.sentAt) : '-') },
      { id: 'arrivedAt', label: 'Дата поступления', tabletLabel: 'Пост.', sortKey: 'arrivedAt', kind: 'date', render: (r) => (r.arrivedAt ? formatMoscowDate(r.arrivedAt) : '-') },
      { id: 'status', label: 'Статус', sortKey: 'status', render: (r) => statusLabel(r.status) },
      {
        id: 'updatedAt',
        label: 'Дата изменения',
        tabletLabel: 'Изм.',
        sortKey: 'updatedAt',
        kind: 'date',
        render: (r) => (r.updatedAt ? formatMoscowDateTime(r.updatedAt) : '—'),
      },
      { id: 'previews', label: 'Превью', cellAlign: 'right', kind: 'thumbs', requireShowPreviews: true, render: (r) => <ListRowThumbs files={r.attachmentPreviews ?? []} /> },
    ],
    [],
  );
  const allColumnIds = useMemo(() => allColumns.map((c) => c.id), [allColumns]);
  const columnsById = useMemo(() => new Map(allColumns.map((c) => [c.id, c])), [allColumns]);
  const columnLayout = useColumnLayout('list:supply-requests:columns', allColumnIds);
  const visibleColumns = useMemo(
    () =>
      columnLayout.order
        .map((id) => columnsById.get(id))
        .filter((col): col is RequestColumn => Boolean(col))
        .filter((col) => columnLayout.isVisible(col.id)),
    // Колонку превью оператор убирает в шапке столбца или в «Колонках списка» — отдельной
    // кнопки тулбара для той же колонки быть не должно (владелец 08.09.2026).
    // eslint-disable-next-line react-hooks/exhaustive-deps -- useColumnLayout returns a fresh object every render, so depending on `columnLayout` (demanded only because `isVisible` is called as a method) would defeat this memo; `columnLayout.hidden` is the Set `isVisible` reads, so the listed deps already cover every input
    [columnLayout.order, columnLayout.hidden, columnsById],
  );
  const columnDescriptors = useMemo<ColumnDescriptor[]>(() => allColumns.map((c) => ({ id: c.id, label: c.label, ...(c.tabletLabel ? { tabletLabel: c.tabletLabel } : {}) })), [allColumns]);
  const printColumns = useMemo(() => buildListPrintColumns(allColumns), [allColumns]);
  const [printDialogOpen, setPrintDialogOpen] = useState(false);

  function renderTableHeader() {
    const allInOrder = columnLayout.order
      .map((id) => columnsById.get(id))
      .filter((col): col is RequestColumn => Boolean(col));
    return (
      <thead>
        <tr style={{ background: 'linear-gradient(135deg, #a21caf 0%, #7c3aed 120%)', color: '#fff' }}>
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
                style={{ ...manualThAnchor(), textAlign: col.cellAlign ?? 'left', borderBottom: '1px solid rgba(255,255,255,0.25)', padding: 8, cursor: col.sortKey ? 'pointer' : 'default', ...(col.width ? { width: col.width } : {}), ...manualWidth(columnLayout.widthOf(col.id)) }}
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

  function renderRequestCells(r: Row) {
    return (
      <>
        {visibleColumns.map((col) => (
          <td key={col.id} {...listCellKindProps(col.kind)} style={{ borderBottom: '1px solid #f3f4f6', padding: 8, cursor: 'pointer', textAlign: col.cellAlign ?? 'left' }}>
            {col.render(r)}
          </td>
        ))}
        <td className="list-col-filler" aria-hidden="true" />
      </>
    );
  }

  function rowProps(r: Row): VirtualTableRowProps {
    return {
      onClick: () => void props.onOpen(r.id),
      style: { cursor: 'pointer', ...(r.isIncomplete ? { background: 'rgba(239, 68, 68, 0.18)' } : {}) },
    };
  }

  function renderTable(items: Row[], startIndex = 0) {
    return (
      <div style={{ border: '1px solid #e5e7eb', overflow: 'clip' }}>
        <table className="list-table">
          {renderTableHeader()}
          <tbody>
            {items.map((r, i) => (
              <tr key={r.id} {...rowProps(r)}>
                <RowNumberCell n={startIndex + i + 1} style={{ borderBottom: '1px solid #f3f4f6', padding: 8 }} />
                {renderRequestCells(r)}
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

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <PageToolbar layoutId="toolbar:list:supply-requests">
        {/* Нейросеть в разделе (промт КАРМАНА #176, разрез 4): открывает тот же чат
            «ИИваныча» с вопросом, в котором едет контекст раздела «Заявки». */}
        <AiSectionButton key="ai" section="requests" />
        {props.canCreate && (
          <Button
            key="create"
            onClick={async () => {
              // Phase 2 (deferred-create): create() no longer writes a row — open the card seeded
              // with the empty payload; the row + number materialize on the first save.
              const r = await window.matrica.supplyRequests.create();
              if (!r.ok) {
                setStatus(`Ошибка: ${r.error}`);
                return;
              }
              await props.onOpen(r.id, { initialPayload: r.payload });
            }}
          >
            Создать закупку
          </Button>
        )}
        <ToolbarPin key="search" keep>
          <ToolbarSearchField value={query} onChange={(v) => patchState({ query: v })} placeholder="Поиск по всем данным заявки…" />
        </ToolbarPin>
        <div key="month" style={{ width: 160 }}>
          <Input type="month" value={month} onChange={(e) => patchState({ month: e.target.value })} title="Месяц заявок" />
        </div>
        <Button key="apply" variant="ghost" onClick={() => void refresh()}>
          Применить фильтр
        </Button>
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
          title="Заявки в снабжение"
          columns={printColumns}
          visibleColumnIds={visibleColumns.map((c) => c.id)}
          listUiState={listState}
          rows={displayRows}
          selectedRows={[]}
          storageKey="list:supply-requests:printFields"
          filtersSummary={describeFacetSelection([], {}, {
            search: query,
            extra: [month ? `Месяц: ${formatMonthLabel(month) || month}` : ''],
          })}
        />
      </PageToolbar>

      {/* Диалог печати вне ряда кнопок: в ряду он уехал бы в меню переполнения вместе со своей
          кнопкой и открывался бы внутри выпадающей панели. */}
      {printDialogOpen && (
        <ListPrintDialog
          title="Заявки в снабжение"
          columns={printColumns}
          visibleColumnIds={visibleColumns.map((c) => c.id)}
          listUiState={listState}
          rows={displayRows}
          selectedRows={[]}
          storageKey="list:supply-requests:printFields"
          filtersSummary={describeFacetSelection([], {}, {
            search: query,
            extra: [month ? `Месяц: ${formatMonthLabel(month) || month}` : ''],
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
            renderCells={(i) => renderRequestCells(displayRows[i]!)}
            getRowKey={(i) => displayRows[i]!.id}
            getRowProps={(i) => rowProps(displayRows[i]!)}
            colCount={Math.max(1, visibleColumns.length) + 1}
            rowNumbers
            estimateSize={48}
            emptyState="Ничего не найдено"
            columnWidths={visibleColumns.map((c) => ({ id: c.id, width: columnLayout.widthOf(c.id) }))}
          />
        )}
      </div>
    </div>
  );
}


