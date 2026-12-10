import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  HUMAN_LABEL_DASH,
  HUMAN_LABEL_NO_NUMBER,
  CONTRACT_KIND_LABELS,
  applyFacets,
  describeFacetSelectionForRows,
  engineKindById,
  engineKindGroupKey,
  engineKindRank,
  engineKindShortLabel,
  engineScrapById,
  engineScrapFlagsById,
  engineScrapRowBackgroundPrint,
  engineScrapRowStyle,
  flattenGrouped,
  formatWorkSheetValue,
  workSheetFacets,
  workSheetFieldsSummary,
  type ContractKind,
  type FacetDescriptor,
  type FacetSelection,
  type GroupLevel,
  unionWorkSheetColumns,
  type WorkSheetColumn,
  type WorkSheetRow,
} from '@matricarmz/shared';

import { Button } from '../../components/Button.js';
import { ListColumnChips, type ColumnDescriptor } from '../../components/ListColumnChips.js';
import { ColumnToggleButton } from '../../components/ColumnToggleButton.js';
import { ColumnResizeHandle, manualThAnchor, manualWidth, manualWidthAttr } from '../../components/ColumnResizeHandle.js';
import { FacetFilter } from '../../components/FacetFilter.js';
import { FacetPanelToggle } from '../../components/FacetPanelToggle.js';
import { KindQuickFilter } from '../../components/KindQuickFilter.js';
import { ToolbarSearchField } from '../../components/ToolbarSearchField.js';
import { ListCount } from '../../components/ListCount.js';
import { ListExportButtons } from '../../components/ListExportButtons.js';
import { ListPrintDialog } from '../../components/ListPrintDialog.js';
import { PageToolbar, ToolbarPin } from '../../components/PageToolbar.js';
import { RowNumberHeaderCell } from '../../components/RowNumberCell.js';
import { SearchModeToggle, searchModeOf } from '../../components/SearchModeToggle.js';
import { searchModeEmptyText } from '../../components/SearchModeHint.js';
import { useSearchMode } from '../../hooks/useSearchMode.js';
import { VirtualTable, type VirtualTableRowProps } from '../../components/VirtualTable.js';
import { useColumnLayout } from '../../hooks/useColumnLayout.js';
import { useListDeepFilter } from '../../hooks/useListDeepFilter.js';
import { useListUiState } from '../../hooks/useListBehavior.js';
import { useLiveDataRefresh } from '../../hooks/useLiveDataRefresh.js';
import { isAndroidPlatform } from '../../platform.js';
import { formatMoscowDate } from '../../utils/dateUtils.js';
import { listCellKindProps, listHeaderKindProps, type ListColumnKind } from '../../utils/listColumnKinds.js';
import { buildListPrintColumns } from '../../utils/listPrintColumns.js';
import { loadWorkSheetTypes } from '../../utils/workSheetTypesCache.js';
import { ListContextMenu } from '../../components/ListContextMenu.js';
import { ListLassoLayer } from '../../components/ListLassoLayer.js';
import { useReportListKit } from './reportListKit.js';
import type { ListReportPageProps } from './listReportPages.js';

/**
 * Отчёт «Этапы работ» в укладе списка (B5 программы осень-2026, рецепт —
 * `docs/plans/reports-as-lists-2026-09.md`). Строки — те же записи истории ремонта, что на
 * экране «Этапы работ», но за ВСЁ время (экран берёт год) и с группировкой: вид работ /
 * договор / цех / заказчик; заголовок группы несёт её итог — это и есть «итоги по видам работ».
 *
 * Данных нет в каталоге двигателей (правило 4 рецепта), поэтому страница читает их сама тем
 * же мостом `workSheets.rows.list`, что и экран, — лениво, при первом открытии отчёта, и
 * подхватывает живые изменения так же, как экран. Поля видов работ — и сводной колонкой, и
 * отдельными колонками по каждому полю (скрыты по умолчанию; набор — объединение полей всех
 * видов работ из справочника, так что новая колонка вида работ появляется здесь сама).
 */

type Column = ColumnDescriptor & {
  kind?: ListColumnKind;
  render: (r: WorkSheetRow) => React.ReactNode;
  sortValue?: (r: WorkSheetRow) => string | number;
  printValue?: (r: WorkSheetRow) => string;
};

type GroupBy =
  | 'type'
  | 'contract'
  | 'workshop'
  | 'customer'
  | 'customer_type'
  | 'kind'
  | 'customer_kind'
  | 'repeat'
  | 'repeatReason'
  | 'none';

const GROUP_BY_LABELS: Record<GroupBy, string> = {
  type: 'По виду работ',
  contract: 'По договору',
  workshop: 'По цеху',
  customer: 'По заказчику',
  customer_type: 'Заказчик → вид работ',
  // Вид двигателя (ГОЗ / гражданка) — раздел группировки (промт КАРМАНА #163): вид
  // садится НИЖЕ заказчика, заказчика он не вытесняет.
  kind: 'По виду',
  customer_kind: 'Заказчик → вид',
  repeat: 'По возвратам',
  repeatReason: 'По причине возврата',
  none: 'Без группировки',
};

type ListUiState = {
  query: string;
  facets: FacetSelection;
  facetFields: string[];
  sortKey: string;
  sortDir: 'asc' | 'desc';
  groupBy: GroupBy;
};

/** Ключ колонки поля вида работ — с префиксом, чтобы не пересечься с общими. */
function fieldColumnId(code: string): string {
  return `field:${code}`;
}

function text(v: unknown): string {
  return String(v ?? '').trim();
}

export function WorkSheetsReportPage(props: ListReportPageProps) {
  const [rows, setRows] = useState<WorkSheetRow[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [status, setStatus] = useState('');
  const [fieldColumns, setFieldColumns] = useState<WorkSheetColumn[]>([]);
  const [workshopNameById, setWorkshopNameById] = useState<Map<string, string>>(() => new Map());
  const [printOpen, setPrintOpen] = useState(false);
  // Строки, которые печатает меню (правый клик по строке или по пачке). `null` — печатает
  // сам отчёт: весь список по фильтру или выделенное, если выделение есть.
  const [printScopeRows, setPrintScopeRows] = useState<WorkSheetRow[] | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const { state: ui, patchState } = useListUiState<ListUiState>('report:workSheets:ui', {
    query: '',
    facets: {},
    facetFields: ['type'],
    sortKey: 'at',
    sortDir: 'desc',
    groupBy: 'type',
  });

  const refreshRows = useCallback(async () => {
    try {
      const res = await window.matrica.workSheets.rows.list({ sinceMs: null });
      if (!res.ok) {
        setStatus(`Ошибка: ${res.error}`);
        return;
      }
      setRows(res.rows);
      setTruncated(res.truncated === true);
      setStatus('');
    } catch (e) {
      setStatus(`Ошибка: ${String(e)}`);
    }
  }, []);

  useEffect(() => {
    void refreshRows();
    void loadWorkSheetTypes().then((res) => setFieldColumns(unionWorkSheetColumns(res.rows)));
    void (async () => {
      try {
        const r = await window.matrica.workshops.list({ activeOnly: true });
        if (r.ok) setWorkshopNameById(new Map(r.rows.map((w) => [String(w.id), String(w.name || w.code)] as const)));
      } catch {
        /* без справочника цехов — снимок имени из самой строки */
      }
    })();
  }, [refreshRows]);
  useLiveDataRefresh(refreshRows, { domains: ['workSheets'] });

  const workshopLabel = useCallback(
    (r: WorkSheetRow) => (r.workshopId ? workshopNameById.get(r.workshopId) || r.workshopName || HUMAN_LABEL_DASH : ''),
    [workshopNameById],
  );

  // Вид двигателя для строки этапа: берём из каталога двигателей, где он уже посчитан по
  // общему правилу (resolveEngineKind). Считать вид второй раз здесь нельзя — тогда у
  // этапа работ и у двигателя вид разошёлся бы (промт КАРМАНА #163).
  const kindByEngineId = useMemo(() => engineKindById(props.engines), [props.engines]);
  const kindOfRow = useCallback(
    (r: WorkSheetRow): ContractKind | null => kindByEngineId.get(String(r.engineId ?? '')) ?? null,
    [kindByEngineId],
  );

  const columns = useMemo<Column[]>(
    () => [
      { id: 'at', label: 'Дата', kind: 'date', render: (r) => formatMoscowDate(new Date(r.at)), sortValue: (r) => r.at, alwaysVisible: true },
      { id: 'type', label: 'Вид работ', kind: 'name', render: (r) => r.typeName || HUMAN_LABEL_DASH, sortValue: (r) => r.typeName, alwaysVisible: true },
      {
        id: 'repeat',
        label: 'Возврат',
        kind: 'name',
        render: (r) =>
          r.repeatPass >= 2 ? (
            <span title={r.repeatReason || 'Повторный проход'} style={{ color: '#1d4ed8', fontWeight: 600 }}>
              ✓ проход {r.repeatPass}
            </span>
          ) : (
            <span className="ui-muted">—</span>
          ),
        sortValue: (r) => r.repeatPass,
        printValue: (r) => (r.repeatPass >= 2 ? `Да · проход ${r.repeatPass}` : 'Нет'),
      },
      { id: 'engine', label: 'Двигатель', kind: 'name', render: (r) => r.engineNumber || HUMAN_LABEL_NO_NUMBER, sortValue: (r) => r.engineNumber, alwaysVisible: true },
      {
        id: 'reclamation',
        label: 'Рекламация',
        kind: 'name',
        render: (r) =>
          r.engineIsReclamation ? (
            <span title="Рекламационный двигатель" style={{ color: '#1d4ed8', fontWeight: 600 }}>
              Да
            </span>
          ) : (
            <span className="ui-muted">Нет</span>
          ),
        sortValue: (r) => (r.engineIsReclamation ? 1 : 0),
        printValue: (r) => (r.engineIsReclamation ? 'Да' : 'Нет'),
      },
      { id: 'brand', label: 'Марка', kind: 'name', render: (r) => r.engineBrand, sortValue: (r) => r.engineBrand },
      { id: 'internal', label: 'Внутр. №', kind: 'num', render: (r) => r.internalNumber, sortValue: (r) => r.internalNumber },
      {
        id: 'customer',
        label: 'Заказчик',
        kind: 'name',
        render: (r) => (r.customerName ? <span title={r.customerFullName || r.customerName}>{r.customerName}</span> : ''),
        sortValue: (r) => r.customerName,
        printValue: (r) => r.customerName,
      },
      {
        id: 'contract',
        label: 'Договор',
        kind: 'name',
        render: (r) => (r.contractShortLabel ? <span title={r.contractNumber}>{r.contractShortLabel}</span> : ''),
        sortValue: (r) => r.contractShortLabel,
        printValue: (r) => r.contractShortLabel,
      },
      { id: 'workshop', label: 'Цех', kind: 'name', render: (r) => workshopLabel(r), sortValue: (r) => workshopLabel(r) },
      {
        // Вид двигателя (ГОЗ / гражданка) — полноценный признак и в отчёте «Этапы работ»:
        // отобрать «военку» и «гражданку» по этапам нужно так же, как по двигателям
        // (промт КАРМАНА #163). На экране подпись короткая, в печати — полная.
        id: 'kind',
        label: 'Вид',
        kind: 'name',
        sortValue: (r) => engineKindRank(kindOfRow(r)),
        printValue: (r) => {
          const kind = kindOfRow(r);
          return kind ? CONTRACT_KIND_LABELS[kind] : '—';
        },
        render: (r) => {
          const kind = kindOfRow(r);
          if (!kind) return <span className="ui-muted">—</span>;
          return <span title={CONTRACT_KIND_LABELS[kind]}>{engineKindShortLabel(kind)}</span>;
        },
      },
      { id: 'fields', label: 'Поля', kind: 'text', render: (r) => workSheetFieldsSummary(r.fields) },
      ...fieldColumns.map<Column>((c) => ({
        id: fieldColumnId(c.code),
        label: c.label,
        kind: c.type === 'number' ? 'num' : c.type === 'date' ? 'date' : 'text',
        render: (r) => {
          const f = r.fields.find((x) => x.code === c.code);
          return f ? formatWorkSheetValue(f) : '';
        },
        sortValue: (r) => {
          const f = r.fields.find((x) => x.code === c.code);
          return typeof f?.value === 'number' ? f.value : f ? formatWorkSheetValue(f) : '';
        },
      })),
      { id: 'performedBy', label: 'Кто', kind: 'name', render: (r) => r.performedBy, sortValue: (r) => r.performedBy },
      { id: 'note', label: 'Примечание', kind: 'text', render: (r) => r.note },
    ],
    [workshopLabel, fieldColumns, kindOfRow],
  );

  const hiddenByDefault = useMemo(() => ['internal', ...fieldColumns.map((c) => fieldColumnId(c.code))], [fieldColumns]);
  const columnLayout = useColumnLayout(
    'report:workSheets:columns',
    columns.map((c) => c.id),
    hiddenByDefault,
  );
  const columnsById = useMemo(() => new Map(columns.map((c) => [c.id, c])), [columns]);
  const visibleColumns = useMemo(
    () => columnLayout.order.map((id) => columnsById.get(id)).filter((c): c is Column => Boolean(c) && columnLayout.isVisible(c!.id)),
    [columnLayout, columnsById],
  );

  // Ступени — общие плюс по одной на каждое поле вида работ (по справочнику).
  // Движковой ступени «проходил этап» здесь нет с 12.10.2026 (дубль «Вид работ»).
  const facets = useMemo(
    () => workSheetFacets(fieldColumns, { kindOf: kindOfRow }) as FacetDescriptor<WorkSheetRow>[],
    [fieldColumns, kindOfRow],
  );

  const { similar: searchSimilar, toggle: toggleSearchMode, reset: resetSearchMode } = useSearchMode({ query: ui.query });
  const deep = useListDeepFilter(
    rows,
    (r) => r.id,
    (r) => [r.engineNumber, r.engineBrand, r.internalNumber, r.typeName, r.customerName, r.contractNumber, r.contractShortLabel, workshopLabel(r), r.note, r.performedBy, r.engineIsReclamation ? 'рекламация' : '', r.repeatPass >= 2 ? `возврат проход ${r.repeatPass}` : '', r.repeatReason, workSheetFieldsSummary(r.fields)].join(' '),
    ui.query,
    { entityBacked: false, mode: searchModeOf(searchSimilar) },
  );
  const faceted = useMemo(() => applyFacets(facets, deep.filtered, ui.facets), [facets, deep.filtered, ui.facets]);
  const sorted = useMemo(() => {
    const col = columnsById.get(ui.sortKey) ?? columnsById.get('at')!;
    const sv = col.sortValue ?? ((r: WorkSheetRow) => r.at);
    const dir = ui.sortDir === 'asc' ? 1 : -1;
    return [...faceted].sort((a, b) => {
      const x = sv(a);
      const y = sv(b);
      const cmp = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'ru');
      return cmp * dir || b.at - a.at;
    });
  }, [faceted, columnsById, ui.sortKey, ui.sortDir]);

  const levels = useMemo<GroupLevel<WorkSheetRow>[]>(() => {
    const byLabel = (keyOf: (r: WorkSheetRow) => string, labelOf: (r: WorkSheetRow) => string, empty: string): GroupLevel<WorkSheetRow> => ({
      keyOf: (r) => {
        const label = text(labelOf(r));
        return { key: text(keyOf(r)) || `name:${label.toLowerCase()}` || 'none', label: label || empty };
      },
    });
    const byType = byLabel((r) => r.typeCode, (r) => r.typeName, 'Без вида работ');
    const byContract = byLabel((r) => r.contractNumber, (r) => r.contractShortLabel || r.contractNumber, 'Без договора');
    const byWorkshop = byLabel((r) => r.workshopId, workshopLabel, 'Без цеха');
    const byCustomer = byLabel((r) => r.customerName, (r) => r.customerName, 'Без заказчика');
    // Группа «Вид» — тем же ключом, что и сортировка по виду: ГОЗ → гражданский → вид не
    // задан, и в каждой группе видно число строк (промт КАРМАНА #163).
    const byKind: GroupLevel<WorkSheetRow> = { keyOf: (r) => engineKindGroupKey(kindOfRow(r)) };
    // Статистика возвратов живёт здесь, а не отдельным отчётом: группа показывает счётчик,
    // а «Причина возврата» раскладывает его по причинам. Не возврат — отдельная группа,
    // чтобы «Без причины» не смешивала обычные проходы с возвратами без объяснения.
    const byRepeat: GroupLevel<WorkSheetRow> = {
      keyOf: (r) => ({ key: r.repeatPass >= 2 ? 'repeat' : 'first', label: r.repeatPass >= 2 ? 'Возврат' : 'Первый проход' }),
    };
    const byRepeatReason: GroupLevel<WorkSheetRow> = {
      keyOf: (r) => {
        if (r.repeatPass < 2) return { key: 'repeat:not', label: 'Не возврат' };
        const reason = text(r.repeatReason);
        return reason
          ? { key: `repeat:${reason.toLowerCase()}`, label: reason }
          : { key: 'repeat:no-reason', label: 'Без причины' };
      },
    };
    switch (ui.groupBy) {
      case 'type':
        return [byType];
      case 'contract':
        return [byContract];
      case 'workshop':
        return [byWorkshop];
      case 'customer':
        return [byCustomer];
      case 'customer_type':
        return [byCustomer, byType];
      case 'kind':
        return [byKind];
      case 'customer_kind':
        return [byCustomer, byKind];
      case 'repeat':
        return [byRepeat];
      case 'repeatReason':
        return [byRepeatReason];
      default:
        return [];
    }
  }, [ui.groupBy, workshopLabel, kindOfRow]);
  const items = useMemo(() => flattenGrouped(sorted, levels), [sorted, levels]);

  // Строки списка БЕЗ заголовков групп: заголовок группы не строка — его не выделяем
  // и в контур не берём.
  const selectableRows = useMemo(
    () =>
      items
        .filter((it): it is Extract<(typeof items)[number], { kind: 'row' }> => it.kind === 'row')
        .map((it) => it.row),
    [items],
  );

  // Кит списков (промт КАРМАНА #67, D-248): правила поведения — из общего источника,
  // меню собирается из объявления действий, выделение контуром — общий слой.
  const listKit = useReportListKit<WorkSheetRow>({
    rows: selectableRows,
    columns: visibleColumns,
    onPrint: (printRows) => {
      setPrintScopeRows(printRows);
      setPrintOpen(true);
    },
    // Отчёт уже показывает свою строку статуса (загрузка/ошибка) — копирование докладываем туда же.
    onStatus: setStatus,
  });

  // Подпись группы для печати: путь заголовков над строкой, как на экране.
  const groupLabelByRow = useMemo(() => {
    const map = new Map<string, string>();
    const path: string[] = [];
    for (const it of items) {
      if (it.kind === 'group') {
        path.length = it.depth;
        path[it.depth] = it.label;
      } else map.set(it.row.id, path.join(' › '));
    }
    return map;
  }, [items]);

  const enginesShown = useMemo(() => new Set(sorted.map((r) => r.engineId)).size, [sorted]);

  // Розовая пометка утиля: признак берём из каталога двигателей (одно правило на всю
  // программу), чтобы этапы ремонта и список двигателей показывали один и тот же утиль.
  const scrapFlags = useMemo(() => engineScrapFlagsById(props.engines), [props.engines]);

  const toggleSort = (id: string) =>
    patchState(ui.sortKey === id ? { sortDir: ui.sortDir === 'asc' ? 'desc' : 'asc' } : { sortKey: id, sortDir: id === 'at' ? 'desc' : 'asc' });

  const thStyle: React.CSSProperties = { textAlign: 'left', borderBottom: '1px solid rgba(255,255,255,0.25)', padding: 8, position: 'sticky', top: 0, zIndex: 2 };
  const header = (
    <thead>
      <tr style={{ background: 'linear-gradient(135deg, #1d4ed8 0%, #7c3aed 120%)', color: '#fff' }}>
        <RowNumberHeaderCell style={thStyle} />
        {visibleColumns.map((col) => (
          <th key={col.id} {...listHeaderKindProps(col.kind, col.label)} {...manualWidthAttr(columnLayout.widthOf(col.id))} style={{ ...manualThAnchor(), ...thStyle, cursor: col.sortValue ? 'pointer' : 'default', ...manualWidth(columnLayout.widthOf(col.id)) }} onClick={col.sortValue ? () => toggleSort(col.id) : undefined}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
              <span>{col.label}</span>
              <ColumnToggleButton colId={col.id} visible alwaysVisible={col.alwaysVisible} onToggle={() => columnLayout.setVisible(col.id, false)} />
            </span>
            <ColumnResizeHandle columnId={col.id} layout={columnLayout} />
            {ui.sortKey === col.id ? (ui.sortDir === 'asc' ? ' ▲' : ' ▼') : ''}
          </th>
        ))}
        <th className="list-col-filler" aria-hidden="true" />
      </tr>
    </thead>
  );

  const cellStyle: React.CSSProperties = { borderBottom: '1px solid #f3f4f6', padding: 8 };
  const renderCells = (i: number) => {
    const it = items[i]!;
    if (it.kind === 'group') {
      return (
        // Отступ вложенной группы — внутренним span'ом: паддинг `td` списка задан в global.css
        // с !important, и inline paddingLeft на ячейке молча съедается (стенд, 15.09.2026).
        <td colSpan={visibleColumns.length + 1} style={{ ...cellStyle, fontWeight: 600, background: it.depth === 0 ? '#eef2ff' : '#f8fafc' }} data-report-group-row={it.key}>
          <span style={{ display: 'inline-block', paddingLeft: it.depth * 18 }} data-report-group-depth={it.depth}>
            {it.depth > 0 ? '↳ ' : ''}
            {it.label} <span className="ui-muted" style={{ fontWeight: 400 }}>· {it.count}</span>
          </span>
        </td>
      );
    }
    return (
      <>
        {visibleColumns.map((col) => (
          <td key={col.id} {...listCellKindProps(col.kind)} style={{ ...cellStyle }}>
            {col.render(it.row)}
          </td>
        ))}
        <td className="list-col-filler" aria-hidden="true" style={{ borderBottom: '1px solid #f3f4f6' }} />
      </>
    );
  };
  const rowProps = (i: number): VirtualTableRowProps => {
    const it = items[i]!;
    if (it.kind === 'group') return { 'data-report-group': it.key };
    return {
      // Маркер строки для выделения контуром (Ctrl + рамка) — правило одно на программу.
      'data-list-row': 'true',
      'data-list-row-key': it.row.id,
      'data-list-selected': listKit.selection.isSelected(it.row.id) ? 'true' : undefined,
      onContextMenu: (e) => listKit.onRowContextMenu(e, it.row.id),
      onClick: () => props.onOpenEngine(it.row.engineId),
      title: 'Открыть карточку двигателя',
      // Розовая пометка утиля — признак из каталога двигателей (одно правило на программу).
      style: { cursor: 'pointer', ...engineScrapRowStyle(engineScrapById(scrapFlags, it.row.engineId)) },
      'data-report-sheet-row': it.row.id,
    };
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }} data-work-sheets-report data-list-root="true">
      <PageToolbar layoutId="toolbar:report:workSheets">
        <Button key="back" variant="ghost" onClick={props.onBack}>
          К списку Отчётов
        </Button>
        <ToolbarPin key="search" keep>
          <ToolbarSearchField value={ui.query} onChange={(v) => patchState({ query: v })} placeholder="Поиск по этапам работ…" />
        </ToolbarPin>
        {/* «Похожие» — рядом с поиском (промт КАРМАНА #281). */}
        <ToolbarPin key="similar">
          <SearchModeToggle similar={searchSimilar} onToggle={toggleSearchMode} />
        </ToolbarPin>
        {/* Панель фильтров открывается и сворачивается этой кнопкой (владелец 25.11.2026,
            промт КАРМАНА #151). */}
        <ToolbarPin key="filters">
          <FacetPanelToggle usageKey="report:workSheets:ui" />
        </ToolbarPin>
        {/* Быстрый доступ к отбору по виду (промт КАРМАНА #163): панель фильтров свёрнута
            за кнопку, и до ступени «Вид» в ней ещё надо дотянуться. */}
        <ToolbarPin key="kind-quick">
          <KindQuickFilter
            facets={facets}
            rows={deep.filtered}
            selection={ui.facets}
            onChangeSelection={(next) => patchState({ facets: next })}
          />
        </ToolbarPin>
        <ToolbarPin key="group-by">
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
            <select value={ui.groupBy} onChange={(e) => patchState({ groupBy: e.target.value as GroupBy })} title="Группировать" data-report-group-by>
              {(Object.keys(GROUP_BY_LABELS) as GroupBy[]).map((k) => (
                <option key={k} value={k}>
                  {GROUP_BY_LABELS[k]}
                </option>
              ))}
            </select>
          </label>
        </ToolbarPin>
        {!isAndroidPlatform() && props.canExport && (
          <Button key="print" variant="ghost" data-list-print onClick={() => { setPrintScopeRows(null); setPrintOpen(true); }} title="Печать текущего списка (по фильтру, с заголовками групп) с выбором полей">
            Печать списка
          </Button>
        )}
        <ListExportButtons
          key="export"
          enabled={props.canExport}
          title="Этапы ремонта"
          columns={buildListPrintColumns(columns)}
          visibleColumnIds={visibleColumns.map((c) => c.id)}
          listUiState={ui}
          rows={sorted.length > 0 ? items.filter((it) => it.kind === 'row').map((it) => (it.kind === 'row' ? it.row : null)!).filter(Boolean) : []}
          selectedRows={listKit.selectedRows}
          storageKey="report:workSheets:printFields"
          filtersSummary={describeFacetSelectionForRows(facets, rows, ui.facets as FacetSelection, {
            search: ui.query,
            grouping: ui.groupBy === 'none' ? '' : GROUP_BY_LABELS[ui.groupBy],
          })}
        />
      </PageToolbar>
      {status ? <div style={{ color: status.startsWith('Ошибка') ? 'var(--danger)' : 'var(--subtle)' }}>{status}</div> : null}

      <div style={{ marginTop: 8, flex: '0 0 auto' }}>
        <FacetFilter<WorkSheetRow>
          facets={facets}
          rows={deep.filtered}
          selection={ui.facets}
          fields={ui.facetFields}
          usageKey="report:workSheets:ui"
          onChangeSelection={(next) => patchState({ facets: next })}
          onChangeFields={(next) => patchState({ facetFields: next })}
          onReset={() => {
            resetSearchMode();
            patchState({ facets: {}, facetFields: [] });
          }}
        />
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'nowrap' }}>
        <ListCount
          total={rows.length}
          shown={sorted.length}
          extra={`двигателей: ${enginesShown}${truncated ? ' · показано не всё: выборка упёрлась в потолок' : ''}`}
          style={{ marginTop: 6, flex: '0 0 auto' }}
        />
        {/* Ряд плашек видимости колонок — между панелью фильтров и шапкой списка
            (владелец 12.11.2026): белая плашка — колонка не включена, тёмно-серая — включена
            (видна в списке и идёт на печать). Кнопки «Колонки списка» в тулбаре больше нет. */}
        <ListColumnChips
          columns={columns}
          order={columnLayout.order}
          isVisible={columnLayout.isVisible}
          onToggleVisible={columnLayout.setVisible}
          onMoveTo={columnLayout.moveColumnTo}
          onReset={columnLayout.resetToDefault}
        />
      </div>
      <div ref={containerRef} style={{ marginTop: 2, flex: '1 1 auto', minHeight: 0, overflow: 'auto' }}>
        <VirtualTable
          scrollElementRef={containerRef}
          count={items.length}
          header={header}
          renderCells={renderCells}
          getRowKey={(i) => {
            const it = items[i]!;
            return it.kind === 'group' ? `g:${it.key}` : it.row.id;
          }}
          getRowProps={rowProps}
          rowNumberOf={(i) => {
            const it = items[i]!;
            return it.kind === 'group' ? null : it.number;
          }}
          colCount={Math.max(1, visibleColumns.length) + 1}
          rowNumbers
          estimateSize={40}
          emptyState={rows.length === 0 ? 'Этапов работ пока нет' : searchModeEmptyText(searchSimilar, ui.query, 'Ничего не найдено')}
          columnWidths={visibleColumns.map((c) => ({ id: c.id, width: columnLayout.widthOf(c.id) }))}
        />
      </div>

      {printOpen ? (
        <ListPrintDialog
          title="Этапы ремонта"
          columns={buildListPrintColumns(columns)}
          visibleColumnIds={visibleColumns.map((c) => c.id)}
          listUiState={ui}
          rows={sorted.length > 0 ? items.filter((it) => it.kind === 'row').map((it) => (it.kind === 'row' ? it.row : null)!).filter(Boolean) : []}
          selectedRows={printScopeRows ?? listKit.selectedRows}
          storageKey="report:workSheets:printFields"
          rowGroupLabel={(r) => groupLabelByRow.get(r.id) || null}
          rowBackground={(r) => engineScrapRowBackgroundPrint(engineScrapById(scrapFlags, r.engineId))}
          filtersSummary={describeFacetSelectionForRows(facets, rows, ui.facets as FacetSelection, {
            search: ui.query,
            grouping: ui.groupBy === 'none' ? '' : GROUP_BY_LABELS[ui.groupBy],
          })}
          onClose={() => setPrintOpen(false)}
        />
      ) : null}

      {/* Выделение контуром (Ctrl + рамка) — общий слой кита: правило одно на программу. */}
      <ListLassoLayer enabled={listKit.listBehavior.lasso} onSelect={listKit.selection.selectMany} />
      {listKit.menu ? (
        <ListContextMenu
          x={listKit.menu.x}
          y={listKit.menu.y}
          items={listKit.menuItems}
          onClose={() => listKit.setMenu(null)}
        />
      ) : null}
    </div>
  );
}
