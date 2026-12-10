import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { WarehouseDocumentListItem, WarehouseDocumentType } from '@matricarmz/shared';
import { WAREHOUSE_DOCUMENT_STATUS_FILTER_ORDER, describeFacetSelection, formatDayLabel } from '@matricarmz/shared';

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
import { Stock1cImportDialog } from '../components/Stock1cImportDialog.js';
import { WarehouseDocumentStatusFilterDropdown } from '../components/WarehouseDocumentStatusFilterDropdown.js';
import { Input } from '../components/Input.js';
import { ToolbarSearchField } from '../components/ToolbarSearchField.js';
import { SearchSelect } from '../components/SearchSelect.js';
import { VirtualTable, type VirtualTableRowProps } from '../components/VirtualTable.js';
import { TwoColumnList } from '../components/TwoColumnList.js';
import { ListCount } from '../components/ListCount.js';
import { RowNumberCell, RowNumberHeaderCell } from '../components/RowNumberCell.js';
import { useRegisterSearchScope } from '../context/globalSearchScope.js';
import { formatListDateTime } from '../utils/dateUtils.js';
import { useWindowWidth } from '../hooks/useWindowWidth.js';
import { useListColumnsMode } from '../hooks/useListColumnsMode.js';
import { useColumnLayout } from '../hooks/useColumnLayout.js';
import { listHeaderKindProps, listCellKindProps, type ListColumnKind } from '../utils/listColumnKinds.js';
import { isAndroidPlatform, tabletColumnLabel } from '../platform.js';
import { useWarehouseReferenceData } from '../hooks/useWarehouseReferenceData.js';
import { fetchWarehouseDocumentsAllPages } from '../utils/warehousePagedFetch.js';
import {
  lookupLabelById,
  lookupToSelectOptions,
  warehouseDocTypeLabel,
  warehouseDocumentStatusLabel,
  WAREHOUSE_DOC_TYPE_OPTIONS,
} from '../utils/warehouseUi.js';

const LS_STATUS_IN = 'matrica.warehouse.documents.statusIn';
const LS_HIDE_CANCELLED_LEGACY = 'matrica.warehouse.documents.hideCancelled';

function loadIncludedStatuses(): string[] {
  const order = [...WAREHOUSE_DOCUMENT_STATUS_FILTER_ORDER];
  try {
    const raw = localStorage.getItem(LS_STATUS_IN);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        const allow = new Set<string>(order);
        const picked = parsed.filter((x): x is string => typeof x === 'string' && allow.has(x));
        if (picked.length > 0) return order.filter((id) => picked.includes(id));
      }
    }
    const legacyHide = localStorage.getItem(LS_HIDE_CANCELLED_LEGACY);
    if (legacyHide !== 'false') {
      return order.filter((id) => id !== 'cancelled');
    }
  } catch {
    /* noop */
  }
  return order;
}

type SortKey = 'docNo' | 'docType' | 'docDate' | 'status' | 'warehouse' | 'counterparty' | 'reason' | 'lines' | 'qty' | 'updatedAt';

export function StockDocumentsPage(props: {
  defaultDocType?: string;
  canEdit: boolean;
  onOpen: (id: string) => void;
}) {
  const { lookups, error: refsError, refresh: refreshRefs } = useWarehouseReferenceData();
  const [rows, setRows] = useState<WarehouseDocumentListItem[]>([]);
  useRegisterSearchScope(
    useMemo(
      () => ({
        kind: 'stock_document' as const,
        title: 'Складские документы',
        rows,
        getId: (r: unknown) => String((r as WarehouseDocumentListItem).id ?? ''),
        getLabel: (r: unknown) => {
          const d = r as WarehouseDocumentListItem;
          return String(d.docNo ?? '') || String(d.id ?? '');
        },
      }),
      [rows],
    ),
  );
  const [status, setStatus] = useState('');
  const [docType, setDocType] = useState<WarehouseDocumentType | ''>((props.defaultDocType as WarehouseDocumentType) ?? '');
  const [includedStatuses, setIncludedStatuses] = useState<string[]>(loadIncludedStatuses);
  const [query, setQuery] = useState('');
  const [warehouseId, setWarehouseId] = useState<string | null>(null);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const width = useWindowWidth();
  const { isMultiColumn } = useListColumnsMode();
  const twoCol = isMultiColumn && width >= 1400;
  const [sortKey, setSortKey] = useState<SortKey>('docDate');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [import1cOpen, setImport1cOpen] = useState(false);

  function persistIncludedStatuses(next: string[]) {
    setIncludedStatuses(next);
    try {
      localStorage.setItem(LS_STATUS_IN, JSON.stringify(next));
    } catch {
      /* noop */
    }
  }

  const refresh = useCallback(async () => {
    try {
      if (includedStatuses.length === 0) {
        setRows([]);
        setStatus('');
        return;
      }
      setStatus('Загрузка документов...');
      const fetched = await fetchWarehouseDocumentsAllPages({
        ...(docType ? { docType } : {}),
        statusIn: includedStatuses,
        ...(query.trim() ? { search: query.trim() } : {}),
        ...(warehouseId ? { warehouseId } : {}),
        ...(fromDate ? { fromDate: new Date(`${fromDate}T00:00:00`).getTime() } : {}),
        ...(toDate ? { toDate: new Date(`${toDate}T23:59:59`).getTime() } : {}),
      });
      setRows(fetched);
      setStatus('');
    } catch (e) {
      setStatus(`Ошибка: ${String(e)}`);
    }
  }, [includedStatuses, docType, fromDate, query, toDate, warehouseId]);

  useEffect(() => {
    setDocType((props.defaultDocType as WarehouseDocumentType) ?? '');
  }, [props.defaultDocType]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const displayRows = useMemo(() => {
    const dir = sortDir === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      let cmp = 0;
      if (sortKey === 'docNo') cmp = String(a.docNo ?? '').localeCompare(String(b.docNo ?? ''), 'ru');
      else if (sortKey === 'docType') cmp = String(a.docType ?? '').localeCompare(String(b.docType ?? ''), 'ru');
      else if (sortKey === 'docDate') cmp = Number(a.docDate ?? 0) - Number(b.docDate ?? 0);
      else if (sortKey === 'status')
        cmp = warehouseDocumentStatusLabel(String(a.status ?? '')).localeCompare(
          warehouseDocumentStatusLabel(String(b.status ?? '')),
          'ru',
        );
      else if (sortKey === 'warehouse') cmp = String(a.warehouseName ?? '').localeCompare(String(b.warehouseName ?? ''), 'ru');
      else if (sortKey === 'counterparty') cmp = String(a.counterpartyName ?? '').localeCompare(String(b.counterpartyName ?? ''), 'ru');
      else if (sortKey === 'reason') cmp = String(a.reasonLabel ?? a.reason ?? '').localeCompare(String(b.reasonLabel ?? b.reason ?? ''), 'ru');
      else if (sortKey === 'lines') cmp = Number(a.linesCount ?? 0) - Number(b.linesCount ?? 0);
      else if (sortKey === 'qty') cmp = Number(a.totalQty ?? 0) - Number(b.totalQty ?? 0);
      else if (sortKey === 'updatedAt') cmp = Number(a.updatedAt ?? 0) - Number(b.updatedAt ?? 0);
      if (cmp === 0) cmp = String(a.docNo ?? '').localeCompare(String(b.docNo ?? ''), 'ru');
      return cmp * dir;
    });
  }, [rows, sortDir, sortKey]);

  function onSort(nextKey: SortKey) {
    if (sortKey === nextKey) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
      return;
    }
    setSortKey(nextKey);
    setSortDir('asc');
  }

  function sortLabel(label: string, key: SortKey) {
    if (sortKey !== key) return label;
    return `${label} ${sortDir === 'asc' ? '↑' : '↓'}`;
  }

  type DocColumn = ColumnDescriptor & {
    printValue?: (row: any) => string;
    printSkip?: boolean;
    sortKey: SortKey;
    kind?: ListColumnKind;
    render: (row: WarehouseDocumentListItem) => React.ReactNode;
  };
  const allColumns = useMemo<DocColumn[]>(
    () => [
      { id: 'docNo', label: 'Номер', sortKey: 'docNo', kind: 'name', render: (row) => row.docNo || '—' },
      { id: 'docType', label: 'Тип', sortKey: 'docType', render: (row) => warehouseDocTypeLabel(row.docType) },
      { id: 'docDate', label: 'Дата', sortKey: 'docDate', kind: 'date', render: (row) => (row.docDate ? formatListDateTime(Number(row.docDate)) : '—') },
      { id: 'status', label: 'Статус', sortKey: 'status', render: (row) => warehouseDocumentStatusLabel(row.status) },
      { id: 'warehouse', label: 'Склад', sortKey: 'warehouse', kind: 'name', render: (row) => row.warehouseName || '—' },
      { id: 'counterparty', label: 'Контрагент', sortKey: 'counterparty', kind: 'name', render: (row) => row.counterpartyName || '—' },
      { id: 'reason', label: 'Основание', sortKey: 'reason', kind: 'text', render: (row) => row.reasonLabel || row.reason || '—' },
      { id: 'lines', label: 'Строк', sortKey: 'lines', kind: 'num', render: (row) => Number(row.linesCount ?? 0) },
      { id: 'qty', label: 'Кол-во', sortKey: 'qty', kind: 'num', render: (row) => Number(row.totalQty ?? 0) },
      {
        id: 'updatedAt',
        label: 'Дата изменения',
        tabletLabel: 'Изм.',
        sortKey: 'updatedAt',
        kind: 'date',
        render: (row) => (row.updatedAt ? formatListDateTime(Number(row.updatedAt)) : '—'),
      },
    ],
    [],
  );
  const allColumnIds = useMemo(() => allColumns.map((c) => c.id), [allColumns]);
  const columnsById = useMemo(() => new Map(allColumns.map((c) => [c.id, c])), [allColumns]);
  const columnLayout = useColumnLayout('list:stock-documents:columns', allColumnIds);
  const visibleColumns = useMemo(
    () =>
      columnLayout.order
        .map((id) => columnsById.get(id))
        .filter((col): col is DocColumn => Boolean(col))
        .filter((col) => columnLayout.isVisible(col.id)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- useColumnLayout returns a fresh object (and a fresh isVisible closure) on every render, so depending on columnLayout would recompute this memo every render; isVisible only reads columnLayout.hidden, which is already listed
    [columnLayout.order, columnLayout.hidden, columnsById],
  );
  const columnDescriptors = useMemo<ColumnDescriptor[]>(() => allColumns.map((c) => ({ id: c.id, label: c.label, ...(c.tabletLabel ? { tabletLabel: c.tabletLabel } : {}) })), [allColumns]);
  const printColumns = useMemo(() => buildListPrintColumns(allColumns), [allColumns]);
  const [printDialogOpen, setPrintDialogOpen] = useState(false);

  function renderTableHeader() {
    const allInOrder = columnLayout.order
      .map((id) => columnsById.get(id))
      .filter((col): col is DocColumn => Boolean(col));
    return (
      <thead>
        <tr>
          <RowNumberHeaderCell />
          {allInOrder.map((col) => {
            const visible = columnLayout.isVisible(col.id);
            // Hidden columns render nothing at all: a placeholder <th> here had no matching
            // <td> in the body, so every column past the first hidden one sat under the wrong
            // header — headers stayed wide while the cells under them narrowed.
            if (!visible) return null;
            return (
              <th key={col.id} {...listHeaderKindProps(col.kind, col.label)} {...manualWidthAttr(columnLayout.widthOf(col.id))} style={{ ...manualThAnchor(), textAlign: 'left', cursor: 'pointer', ...manualWidth(columnLayout.widthOf(col.id)) }} onClick={() => onSort(col.sortKey)}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                  <span>{sortLabel(tabletColumnLabel(col.label, col.tabletLabel), col.sortKey)}</span>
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

  function rowProps(row: WarehouseDocumentListItem): VirtualTableRowProps {
    return {
      style: { cursor: 'pointer' },
      onClick: () => props.onOpen(String(row.id)),
    };
  }

  function renderDocCells(row: WarehouseDocumentListItem) {
    return (
      <>
        {visibleColumns.map((col) => (
          <td key={col.id} {...listCellKindProps(col.kind)}>{col.render(row)}</td>
        ))}
        <td className="list-col-filler" aria-hidden="true" />
      </>
    );
  }

  function renderTable(items: WarehouseDocumentListItem[], startIndex = 0) {
    return (
      <div style={{ border: '1px solid #e5e7eb', overflow: 'clip' }}>
        <table className="list-table">
          {renderTableHeader()}
          <tbody>
            {items.map((row, i) => (
              <tr key={String(row.id)} {...rowProps(row)}>
                <RowNumberCell n={startIndex + i + 1} />
                {renderDocCells(row)}
              </tr>
            ))}
            {items.length === 0 && (
              <tr>
                <td style={{ padding: 10, color: '#6b7280' }} colSpan={Math.max(1, visibleColumns.length) + 2}>
                  {includedStatuses.length === 0 ? 'Выберите статусы в фильтре выше' : 'Нет документов'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, height: '100%', minHeight: 0 }}>
      {/* mx-page-toolbar — планшетный режим убирает фильтры при прокрутке списка. */}
      <PageToolbar layoutId="toolbar:list:stock-documents">
        {/* Нейросеть в разделе (промт КАРМАНА #176, разрез 4): открывает тот же чат
            «ИИваныча» с вопросом, в котором едет контекст раздела «Документы склада». */}
        <AiSectionButton key="ai" section="stock_documents" />
        <div key="doc-type" style={{ width: 220 }}>
          <select
            value={docType}
            onChange={(e) => setDocType((e.target.value || '') as WarehouseDocumentType | '')}
            title="Тип документа склада"
            style={{ width: '100%', padding: '8px 10px' }}
          >
            {WAREHOUSE_DOC_TYPE_OPTIONS.map((item) => (
              <option key={item.id || 'all'} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </div>
        <div key="doc-status" style={{ width: 220 }}>
          <WarehouseDocumentStatusFilterDropdown value={includedStatuses} onChange={persistIncludedStatuses} />
        </div>
        <ToolbarPin key="search" keep>
          <ToolbarSearchField value={query} onChange={(v) => setQuery(v)} placeholder="Поиск по номеру, основанию, складу, контрагенту..." />
        </ToolbarPin>
        <div key="from-date" style={{ width: 150 }}>
          <Input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} title="Документы с даты" />
        </div>
        <div key="to-date" style={{ width: 150 }}>
          <Input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} title="Документы по дату" />
        </div>
        <div key="warehouse" style={{ width: 200 }}>
          <SearchSelect value={warehouseId} options={lookupToSelectOptions(lookups.warehouses)} placeholder="Склад" onChange={setWarehouseId} />
        </div>
        {props.canEdit ? (
          <Button
            key="create"
            onClick={async () => {
              const now = Date.now();
              const type = (docType || props.defaultDocType || 'stock_receipt') as WarehouseDocumentType;
              const created = await window.matrica.warehouse.documentCreate({
                docType: type,
                docNo: `WH-${String(now).slice(-8)}`,
                docDate: now,
                header: {
                  warehouseId: warehouseId ?? 'default',
                  reason: null,
                  counterpartyId: null,
                },
                lines: [],
              });
              if (!created?.ok || !created.id) {
                setStatus(`Ошибка: ${String(!created?.ok && created ? created.error : 'не удалось создать документ')}`);
                return;
              }
              await refresh();
              props.onOpen(String(created.id));
            }}
          >
            Создать документ
          </Button>
        ) : null}
        {props.canEdit ? (
          <Button key="import-1c" variant="ghost" onClick={() => setImport1cOpen(true)} title="Импорт остатков склада из отчёта 1С (.txt)">
            📥 Импорт из 1С
          </Button>
        ) : null}
        <Button key="refresh" variant="ghost" onClick={() => void refresh()}>
          Обновить
        </Button>
        <Button key="refresh-refs" variant="ghost" onClick={() => void refreshRefs()}>
          Справочники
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
          title="Документы склада"
          columns={printColumns}
          visibleColumnIds={visibleColumns.map((c) => c.id)}
          listUiState={{ sortKey, sortDir }}
          rows={displayRows}
          selectedRows={[]}
          storageKey="list:stock-documents:printFields"
          filtersSummary={describeFacetSelection([], {}, {
            search: query,
            extra: [
              docType ? `Тип: ${warehouseDocTypeLabel(docType)}` : '',
              includedStatuses.length < WAREHOUSE_DOCUMENT_STATUS_FILTER_ORDER.length
                ? `Статусы: ${includedStatuses.map((id) => warehouseDocumentStatusLabel(id)).join(', ') || 'ни один'}`
                : '',
              fromDate || toDate
                ? `Дата: ${[fromDate ? `с ${formatDayLabel(fromDate)}` : '', toDate ? `по ${formatDayLabel(toDate)}` : '']
                    .filter(Boolean)
                    .join(' ')}`
                : '',
              warehouseId ? `Склад: ${lookupLabelById(lookups.warehouses, warehouseId) || warehouseId}` : '',
            ],
          })}
        />
      </PageToolbar>

      {/* Диалог печати вне ряда кнопок: в ряду он уехал бы в меню переполнения вместе со своей
          кнопкой и открывался бы внутри выпадающей панели. */}
      {printDialogOpen && (
        <ListPrintDialog
          title="Документы склада"
          columns={printColumns}
          visibleColumnIds={visibleColumns.map((c) => c.id)}
          listUiState={{ sortKey, sortDir }}
          rows={displayRows}
          selectedRows={[]}
          storageKey="list:stock-documents:printFields"
          filtersSummary={describeFacetSelection([], {}, {
            search: query,
            extra: [
              docType ? `Тип: ${warehouseDocTypeLabel(docType)}` : '',
              includedStatuses.length < WAREHOUSE_DOCUMENT_STATUS_FILTER_ORDER.length
                ? `Статусы: ${includedStatuses.map((id) => warehouseDocumentStatusLabel(id)).join(', ') || 'ни один'}`
                : '',
              fromDate || toDate
                ? `Дата: ${[fromDate ? `с ${formatDayLabel(fromDate)}` : '', toDate ? `по ${formatDayLabel(toDate)}` : '']
                    .filter(Boolean)
                    .join(' ')}`
                : '',
              warehouseId ? `Склад: ${lookupLabelById(lookups.warehouses, warehouseId) || warehouseId}` : '',
            ],
          })}
          onClose={() => setPrintDialogOpen(false)}
        />
      )}

      {includedStatuses.length === 0 ? (
        <div style={{ color: 'var(--warning, #b8860b)', fontSize: 14 }}>Отметьте хотя бы один статус в фильтре «Статусы», чтобы загрузить список.</div>
      ) : null}

      {refsError ? <div style={{ color: 'var(--danger)' }}>Справочники склада: {refsError}</div> : null}
      {status ? <div style={{ color: status.startsWith('Ошибка') ? 'var(--danger)' : 'var(--subtle)' }}>{status}</div> : null}

      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'nowrap' }}>
        <ListCount total={rows.length} shown={displayRows.length} />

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
      <div ref={containerRef} style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
        {twoCol ? (
          <TwoColumnList items={displayRows} enabled renderColumn={(items, _c, _n, startIndex) => renderTable(items, startIndex)} />
        ) : (
          <VirtualTable
            scrollElementRef={containerRef}
            count={displayRows.length}
            header={renderTableHeader()}
            renderCells={(i) => renderDocCells(displayRows[i]!)}
            getRowKey={(i) => displayRows[i]!.id}
            getRowProps={(i) => rowProps(displayRows[i]!)}
            colCount={Math.max(1, visibleColumns.length) + 1}
            rowNumbers
            estimateSize={40}
            emptyState={includedStatuses.length === 0 ? 'Выберите статусы в фильтре выше' : 'Нет документов'}
            columnWidths={visibleColumns.map((c) => ({ id: c.id, width: columnLayout.widthOf(c.id) }))}
          />
        )}
      </div>
      <div className="mx-page-footer" style={{ padding: '4px 0 2px', flex: '0 0 auto', fontSize: 12, color: '#9ca3af' }}>Всего: {displayRows.length}</div>
      <Stock1cImportDialog
        open={import1cOpen}
        onClose={() => setImport1cOpen(false)}
        onPosted={(docId) => {
          setImport1cOpen(false);
          void refresh();
          props.onOpen(docId);
        }}
      />
    </div>
  );
}
