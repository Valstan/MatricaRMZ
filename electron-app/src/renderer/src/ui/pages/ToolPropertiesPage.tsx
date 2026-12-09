import React, { useCallback, useEffect, useMemo, useState } from 'react';

import { Button } from '../components/Button.js';
// Кнопка «Нейросеть» в разделе — одна на всю программу (промт КАРМАНА #176, разрез 4).
import { AiSectionButton } from '../ai/AiSectionButton.js';
import { useConfirm } from '../components/ConfirmContext.js';
import { Input } from '../components/Input.js';
import { ListContextMenu } from '../components/ListContextMenu.js';
import { SearchModeToggle, searchModeOf } from '../components/SearchModeToggle.js';
import { searchModeEmptyText } from '../components/SearchModeHint.js';
import { useSearchMode } from '../hooks/useSearchMode.js';
import { ListCount } from '../components/ListCount.js';
import { RowNumberCell, RowNumberHeaderCell } from '../components/RowNumberCell.js';
import { useListSelection } from '../hooks/useListSelection.js';
import { sortArrow, toggleSort, useListUiState, usePersistedScrollTop, useSortedItems } from '../hooks/useListBehavior.js';
import { useLiveDataRefresh } from '../hooks/useLiveDataRefresh.js';
import { matchesQueryInRecord } from '../utils/search.js';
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
import { useListBehaviorSettings } from '../hooks/useListBehaviorSettings.js';
import { ListLassoLayer } from '../components/ListLassoLayer.js';

type Row = {
  id: string;
  name?: string;
  params?: string;
  updatedAt: number;
};
type SortKey = 'name' | 'params' | 'updatedAt';

export function ToolPropertiesPage(props: {
  onOpen: (id: string) => Promise<void>;
  canCreate: boolean;
  canDelete: boolean;
}) {
  const { confirm } = useConfirm();
  const { state: listState, patchState } = useListUiState('list:tool_properties', {
    query: '',
    sortKey: 'name' as SortKey,
    sortDir: 'asc' as const,
  });
  const { containerRef, onScroll } = usePersistedScrollTop('list:tool_properties');
  const query = String(listState.query ?? '');
  const [rows, setRows] = useState<Row[]>([]);
  const [status, setStatus] = useState<string>('');
  const [menu, setMenu] = useState<{ x: number; y: number; targetIds: string[]; bulk: boolean } | null>(null);

  const refresh = useCallback(async (opts?: { silent?: boolean }) => {
    const silent = opts?.silent === true;
    try {
      if (!silent) setStatus('Загрузка…');
      const r = await window.matrica.tools.properties.list();
      if (!r.ok) {
        if (!silent) setStatus(`Ошибка: ${r.error}`);
        return;
      }
      setRows((r as any).items ?? []);
      if (!silent) setStatus('');
    } catch (e) {
      if (!silent) setStatus(`Ошибка: ${String(e)}`);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useLiveDataRefresh(
    useCallback(async () => {
      await refresh({ silent: true });
    }, [refresh]),
    { intervalMs: 15000, domains: ['directories'] },
  );

  const { similar: searchSimilar, toggle: toggleSearchMode } = useSearchMode({ query: listState.query });
  const searchMode = searchModeOf(searchSimilar);
  const filtered = useMemo(() => {
    return rows.filter((row) => matchesQueryInRecord(query, row, undefined, searchMode));
  }, [rows, query, searchMode]);

  const sorted = useSortedItems(
    filtered,
    listState.sortKey as SortKey,
    listState.sortDir,
    (row, key) => {
      if (key === 'params') return String(row.params ?? '').toLowerCase();
      if (key === 'updatedAt') return Number(row.updatedAt ?? 0);
      return String(row.name ?? '').toLowerCase();
    },
    (row) => row.id,
  );
  const rowById = useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows]);
  const selection = useListSelection(sorted.map((row) => row.id));
  // Правила поведения списков — из общего источника (D-248).
  const listBehavior = useListBehaviorSettings();

  function onSort(key: SortKey) {
    patchState(toggleSort(listState.sortKey as SortKey, listState.sortDir, key));
  }

  const contextColumns = useMemo(
    () => [
      { title: 'Название', value: (row: Row) => row.name || '(без названия)' },
      { title: 'Параметры', value: (row: Row) => row.params || '—' },
    ],
    [],
  );

  function printRows(items: Row[]) {
    printRowsPreview({
      title: items.length > 1 ? `Выделенные свойства (${items.length})` : `Свойство: ${items[0]?.name || '(без названия)'}`,
      sectionTitle: 'Список свойств',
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
      selectedManyLabel: 'выделенные свойства',
      singleLabel: 'свойство',
    });
    const ok = await confirm({ detail: `${message}\n\nСвойства инструмента будут удалены из справочника.` });
    if (!ok) return;
    let failed = 0;
    for (const id of ids) {
      const r = await window.matrica.tools.properties.delete(id);
      if (!r.ok) failed += 1;
    }
    setStatus(
      buildDeleteRowsStatus({
        failedCount: failed,
        deletedCount: ids.length,
        deletedManyLabel: 'свойств',
      }),
    );
    selection.clearSelection();
    await refresh();
  }

  return (
    <div data-list-root="true" style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flex: '0 0 auto', flexWrap: 'wrap' }}>
        {/* Нейросеть в разделе (промт КАРМАНА #176, разрез 4): кнопка в тулбаре списка,
            рядом с прочими действиями списка. */}
        <AiSectionButton section="tools" />
        {props.canCreate && (
          <Button
            onClick={async () => {
              try {
                setStatus('Создание свойства...');
                const r = await window.matrica.tools.properties.create();
                if (!r.ok) {
                  setStatus(`Ошибка: ${r.error}`);
                  return;
                }
                setStatus('');
                await props.onOpen((r as any).id);
              } catch (e) {
                setStatus(`Ошибка: ${String(e)}`);
              }
            }}
          >
            Добавить свойство
          </Button>
        )}
        <div style={{ flex: 1, minWidth: 220 }}>
          <Input value={query} onChange={(e) => patchState({ query: e.target.value })} placeholder="Поиск по всем данным свойства…" />
        </div>
        <SearchModeToggle similar={searchSimilar} onToggle={toggleSearchMode} />
      </div>

      {status && <div style={{ marginTop: 10, color: status.startsWith('Ошибка') ? '#b91c1c' : '#6b7280' }}>{status}</div>}

      <ListCount total={rows.length} shown={sorted.length} style={{ marginTop: 6 }} />
      <div ref={containerRef} onScroll={onScroll} style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto' }}>
        <div style={{ border: '1px solid #e5e7eb', overflow: 'clip' }}>
          <table className="list-table list-table--catalog">
            <thead>
              <tr style={{ backgroundColor: '#f9fafb', borderBottom: '1px solid #e5e7eb' }}>
                <RowNumberHeaderCell style={{ padding: '10px 12px', fontWeight: 700, fontSize: 14, color: '#374151' }} />
                <th data-col-kind="name" style={{ padding: '10px 12px', textAlign: 'left', fontWeight: 700, fontSize: 14, color: '#374151', cursor: 'pointer' }} onClick={() => onSort('name')}>
                  Название {sortArrow(listState.sortKey as SortKey, listState.sortDir, 'name')}
                </th>
                <th data-col-kind="text" style={{ padding: '10px 12px', textAlign: 'left', fontWeight: 700, fontSize: 14, color: '#374151', cursor: 'pointer' }} onClick={() => onSort('params')}>
                  Параметры {sortArrow(listState.sortKey as SortKey, listState.sortDir, 'params')}
                </th>
              </tr>
            </thead>
            <tbody>
              {sorted.length === 0 && (
                <tr>
                  <td colSpan={3} style={{ padding: '16px 12px', textAlign: 'center', color: '#6b7280', fontSize: 14 }}>
                    {rows.length === 0 ? 'Нет свойств' : searchModeEmptyText(searchSimilar, listState.query, 'Не найдено')}
                  </td>
                </tr>
              )}
              {sorted.map((row, i) => (
                <tr
                  key={row.id}
                  data-list-selected={selection.isSelected(row.id) ? 'true' : undefined}
                  // Маркер строки для выделения контуром (Ctrl + рамка).
                  data-list-row="true"
                  data-list-row-key={row.id}
                  style={{ borderBottom: '1px solid #f3f4f6', cursor: 'pointer' }}
                  onContextMenu={(e) => {
                    const result = selection.onRowContextMenu(e, row.id);
                    if (!result.openMenu) return;
                    setMenu({ x: e.clientX, y: e.clientY, targetIds: result.targetIds, bulk: result.bulk });
                  }}
                  onClick={() => {
                    selection.onRowPrimaryAction(row.id);
                    void props.onOpen(row.id);
                  }}
                >
                  <RowNumberCell n={i + 1} style={{ padding: '10px 12px', fontSize: 14 }} />
                  <td data-col-kind="name" style={{ padding: '10px 12px', fontSize: 14, color: '#111827' }}>{row.name || '(без названия)'}</td>
                  <td data-col-kind="text" style={{ padding: '10px 12px', fontSize: 14, color: '#6b7280' }}>{row.params || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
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
            // Меню собирается из объявления действий списка (промт КАРМАНА #67).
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
