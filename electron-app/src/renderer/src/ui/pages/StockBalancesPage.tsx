import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { WarehouseMovementListItem, WarehouseStockListItem } from '@matricarmz/shared';
import { describeFacetSelection, statusDateCode, type StatusCode } from '@matricarmz/shared';

import { Button } from '../components/Button.js';
// Кнопка «ИИваныч» в разделе — одна на всю программу (промт КАРМАНА #176, разрез 4).
import { AiSectionButton } from '../ai/AiSectionButton.js';
import { Input } from '../components/Input.js';
import { SearchModeToggle } from '../components/SearchModeToggle.js';
import { searchModeEmptyText } from '../components/SearchModeHint.js';
import { useSearchMode } from '../hooks/useSearchMode.js';
import { SearchSelect } from '../components/SearchSelect.js';
import { VirtualTable, type VirtualTableRowProps } from '../components/VirtualTable.js';
import { ListPrintDialog, type ListPrintColumn, type ListPrintTarget } from '../components/ListPrintDialog.js';
import { ListExportButtons } from '../components/ListExportButtons.js';
import { MailComposeDialog } from '../components/MailComposeDialog.js';
import { listSpecToText } from '../utils/mailText.js';
import type { ListExportSpec } from '@matricarmz/shared';

/** Правильное окончание: «1 строка», «2 строки», «5 строк». */
function pluralRows(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return 'строка';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'строки';
  return 'строк';
}
import { rollupStockByParent, type StockRollupRow } from '../utils/nomenclatureParent.js';
import { TwoColumnList } from '../components/TwoColumnList.js';
import { ListCount } from '../components/ListCount.js';
import { RowNumberCell, RowNumberHeaderCell } from '../components/RowNumberCell.js';
import { formatListDateTime } from '../utils/dateUtils.js';
import { useWindowWidth } from '../hooks/useWindowWidth.js';
import { useListColumnsMode } from '../hooks/useListColumnsMode.js';
import { useWarehouseReferenceData } from '../hooks/useWarehouseReferenceData.js';
import { fetchWarehouseStockAllPagesEx } from '../utils/warehousePagedFetch.js';
import { lookupLabelById, lookupToSelectOptions, warehouseDocTypeLabel } from '../utils/warehouseUi.js';

/**
 * Подписи значений фильтров — те же слова, что и в списке. Шапка печатного листа обязана
 * называть отбор словами, а не идентификатором (`material` вместо «Материал»).
 */
const ITEM_TYPE_FILTER_LABELS: Record<string, string> = {
  engine: 'Двигатель',
  component: 'Комплектующая',
  assembly: 'Сборка',
  material: 'Материал',
};

const CATEGORY_FILTER_LABELS: Record<string, string> = {
  engine: 'Двигатель',
  component: 'Комплектующая',
  assembly: 'Сборка',
};

type BalanceSortKey = 'warehouse' | 'code' | 'name' | 'group' | 'unit' | 'qty' | 'available' | 'reserved' | 'min' | 'max';
type MovementSortKey = 'date' | 'doc' | 'docType' | 'operation' | 'qty' | 'reason';

/**
 * ЭТАП ИЗДЕЛИЯ по карточке (Э7.2: отчёт «Продукция на заводе» = остаток из склада + этап
 * из карточки). Этапы лежат в атрибутах карточки как даты статусов — те же коды, что
 * печатаются в карточке изделия (Э7.1).
 */
function productStageLabel(attrs: Record<string, unknown> | null | undefined): string {
  // Этап в карточке может лежать и датой статуса, и флагом — берём оба источника.
  const passed = (code: StatusCode) => {
    if (Number(attrs?.[statusDateCode(code)] ?? 0) > 0) return true;
    const flag = attrs?.[code];
    return flag === true || flag === 1 || flag === 'true' || flag === '1';
  };
  if (passed('status_customer_accepted')) return 'принято заказчиком';
  if (passed('status_customer_sent')) return 'отгружено';
  if (passed('status_repaired')) return 'готов к отгрузке';
  if (passed('status_repair_started')) return 'в ремонте';
  if (passed('status_storage_received')) return 'на хранении';
  return 'на приёмке';
}

export function StockBalancesPage(props: {
  onOpenDocument: (id: string) => void;
  onOpenNomenclature: (id: string) => void;
  onOpenSupplyRequest?: (id: string) => void;
  canCreateSupplyRequest?: boolean;
}) {
  const { lookups, nomenclature, error: refsError, refresh: refreshRefs } = useWarehouseReferenceData({ loadNomenclature: true });
  const [rows, setRows] = useState<WarehouseStockListItem[]>([]);
  // Флаг ответа: точных совпадений не нашлось и показаны похожие — только для баннера.
  const [responseSimilar, setResponseSimilar] = useState(false);
  const [status, setStatus] = useState('');
  const [query, setQuery] = useState('');
  // Тумблер «≈ Похожие»: намерение оператора, уезжает в запрос. Поиск здесь серверный.
  const { similar: searchSimilar, toggle: toggleSearchSimilar } = useSearchMode({ query });
  const [warehouseId, setWarehouseId] = useState<string | null>(null);
  const [nomenclatureId, setNomenclatureId] = useState<string | null>(null);
  const [itemTypeFilter, setItemTypeFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [lowStockOnly, setLowStockOnly] = useState(false);
  // Срез «Продукция на заводе» (Э6.1c): только остатки позиций-зеркал карточек изделий.
  const [productOnly, setProductOnly] = useState(false);
  // Свод по обобщённым позициям (E3): варианты одного родителя на складе — одной строкой.
  const [rollupByParent, setRollupByParent] = useState(false);
  const [selectedRowId, setSelectedRowId] = useState<string | null>(null);  const [movements, setMovements] = useState<WarehouseMovementListItem[]>([]);
  const [movementsStatus, setMovementsStatus] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const width = useWindowWidth();
  const { isMultiColumn } = useListColumnsMode();
  const twoCol = isMultiColumn && width >= 1400;
  const [balanceSortKey, setBalanceSortKey] = useState<BalanceSortKey>('name');
  const [balanceSortDir, setBalanceSortDir] = useState<'asc' | 'desc'>('asc');
  const [movementSortKey, setMovementSortKey] = useState<MovementSortKey>('date');
  const [movementSortDir, setMovementSortDir] = useState<'asc' | 'desc'>('desc');

  const refresh = useCallback(async () => {
    try {
      setStatus('Загрузка остатков...');
      const fetched = await fetchWarehouseStockAllPagesEx({
        ...(query.trim() ? { search: query.trim() } : {}),
        similar: searchSimilar,
        ...(warehouseId ? { warehouseId } : {}),
        ...(nomenclatureId ? { nomenclatureId } : {}),
        ...(lowStockOnly ? { lowStockOnly: true } : {}),
        ...(productOnly ? { productOnly: true } : {}),
      });
      setRows(fetched.rows);
      setResponseSimilar(fetched.searchSimilar);
      setStatus('');
    } catch (e) {
      setStatus(`Ошибка: ${String(e)}`);
    }
  }, [lowStockOnly, nomenclatureId, productOnly, query, searchSimilar, warehouseId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const selectedRow = useMemo(() => rows.find((row) => row.id === selectedRowId) ?? null, [rows, selectedRowId]);

  useEffect(() => {
    if (!selectedRow?.nomenclatureId || !selectedRow.warehouseId) {
      setMovements([]);
      setMovementsStatus('');
      return;
    }
    let alive = true;
    void (async () => {
      setMovementsStatus('Загрузка движений...');
      const movListArgs: { limit: number; nomenclatureId?: string; warehouseId?: string } = { limit: 20 };
      if (selectedRow.nomenclatureId) movListArgs.nomenclatureId = selectedRow.nomenclatureId;
      if (selectedRow.warehouseId) movListArgs.warehouseId = selectedRow.warehouseId;
      const result = await window.matrica.warehouse.movementsList(movListArgs);
      if (!alive) return;
      if (!result?.ok) {
        setMovements([]);
        setMovementsStatus(`Ошибка: ${String(result?.error ?? 'не удалось загрузить движения')}`);
        return;
      }
      setMovements(result.rows ?? []);
      setMovementsStatus('');
    })();
    return () => {
      alive = false;
    };
  }, [selectedRow?.nomenclatureId, selectedRow?.warehouseId]);

  const filtered = useMemo(() => {
    return rows.filter((row) => {
      if (itemTypeFilter && String(row.itemType ?? '') !== itemTypeFilter) return false;
      if (categoryFilter && String(row.category ?? '') !== categoryFilter) return false;
      return true;
    });
  }, [rows, itemTypeFilter, categoryFilter]);
  const displayRows = useMemo<StockRollupRow[]>(() => (rollupByParent ? rollupStockByParent(filtered) : filtered), [filtered, rollupByParent]);

  const totals = useMemo(
    () =>
      filtered.reduce(
        (acc, row) => {
          acc.qty += Number(row.qty ?? 0);
          acc.reserved += Number(row.reservedQty ?? 0);
          acc.available += Number(row.availableQty ?? 0);
          return acc;
        },
        { qty: 0, reserved: 0, available: 0 },
      ),
    [filtered],
  );

  const sortedRows = useMemo(() => {
    const dir = balanceSortDir === 'asc' ? 1 : -1;
    return [...displayRows].sort((a, b) => {
      let cmp = 0;
      if (balanceSortKey === 'warehouse') cmp = String(a.warehouseName ?? '').localeCompare(String(b.warehouseName ?? ''), 'ru');
      else if (balanceSortKey === 'code') cmp = String(a.nomenclatureCode ?? '').localeCompare(String(b.nomenclatureCode ?? ''), 'ru');
      else if (balanceSortKey === 'name') cmp = String(a.nomenclatureName ?? '').localeCompare(String(b.nomenclatureName ?? ''), 'ru');
      else if (balanceSortKey === 'group') cmp = String(a.groupName ?? '').localeCompare(String(b.groupName ?? ''), 'ru');
      else if (balanceSortKey === 'unit') cmp = String(a.unitName ?? '').localeCompare(String(b.unitName ?? ''), 'ru');
      else if (balanceSortKey === 'qty') cmp = Number(a.qty ?? 0) - Number(b.qty ?? 0);
      else if (balanceSortKey === 'available') cmp = Number(a.availableQty ?? 0) - Number(b.availableQty ?? 0);
      else if (balanceSortKey === 'reserved') cmp = Number(a.reservedQty ?? 0) - Number(b.reservedQty ?? 0);
      else if (balanceSortKey === 'min') cmp = Number(a.minStock ?? -1) - Number(b.minStock ?? -1);
      else if (balanceSortKey === 'max') cmp = Number(a.maxStock ?? -1) - Number(b.maxStock ?? -1);
      if (cmp === 0) cmp = String(a.nomenclatureName ?? '').localeCompare(String(b.nomenclatureName ?? ''), 'ru');
      return cmp * dir;
    });
  }, [displayRows, balanceSortDir, balanceSortKey]);

  // ── Э7.2: печать отчёта «Продукция на заводе» — общий механизм печати списков
  // (ListPrintDialog). Отчёт = остаток (из склада) + этап (из карточки) — по вердикту
  // совета Печатника 2026-12-21.
  const [printDialogOpen, setPrintDialogOpen] = useState(false);
  /** Куда уходит результат окна печати: на бумагу, в Excel, в Word или почтой. */
  const [printTarget, setPrintTarget] = useState<ListPrintTarget>('print');
  /** Спецификация письма — окно печати отдаёт её, письмо собирает страница. */
  const [mailSpec, setMailSpec] = useState<ListExportSpec | null>(null);
  /**
   * Не удалось подготовить данные карточек (номер изделия, этап).
   *
   * Отдельное поле, а не `status`: тот перетирается при каждой перезагрузке списка, и
   * сообщение о неподгруженных колонках исчезало бы на глазах у оператора.
   */
  const [reportDataError, setReportDataError] = useState('');
  const [stageByCard, setStageByCard] = useState<Record<string, string>>({});
  const [productNumberByCard, setProductNumberByCard] = useState<Record<string, string>>({});

  /**
   * Отбор в шапке печатного листа: тот же список, что видит оператор, — словами.
   *
   * Раньше шапка называла только «Только изделия (продукция на заводе)», и лист уходил на
   * бумагу без сказа, по какому складу и по какому поиску он собран: отфильтровав список
   * по «Ремонтному фонду», оператор печатал отчёт, а в шапке читалось «Только изделия».
   *
   * Собранные строки отбора — одни и те же для печати и для выгрузки (Excel/Word): файл
   * и лист собираются из одного и того же описания.
   */
  const printFilterExtras = useMemo(
    () => [
      warehouseId ? `Склад: ${lookupLabelById(lookups.warehouses, warehouseId) || warehouseId}` : '',
      nomenclatureId
        ? `Номенклатура: ${
            (() => {
              const item = nomenclature.find((row) => row.id === nomenclatureId);
              if (!item) return nomenclatureId;
              return item.code ? `${item.name} (${item.code})` : item.name;
            })()
          }`
        : '',
      itemTypeFilter ? `Тип: ${ITEM_TYPE_FILTER_LABELS[itemTypeFilter] ?? itemTypeFilter}` : '',
      categoryFilter ? `Категория: ${CATEGORY_FILTER_LABELS[categoryFilter] ?? categoryFilter}` : '',
      lowStockOnly ? 'Только ниже минимального' : '',
      productOnly ? 'Только изделия (продукция на заводе)' : '',
      rollupByParent ? 'Свод по обобщённым позициям' : '',
    ],
    [
      categoryFilter,
      itemTypeFilter,
      lowStockOnly,
      nomenclature,
      nomenclatureId,
      productOnly,
      rollupByParent,
      warehouseId,
      lookups.warehouses,
    ],
  );

  const printColumns = useMemo<ListPrintColumn<StockRollupRow>[]>(() => {
    const cols: ListPrintColumn<StockRollupRow>[] = [
      { id: 'warehouse', label: 'Склад', printValue: (row) => String(row.warehouseName ?? '') },
      { id: 'name', label: 'Номенклатура', printValue: (row) => String(row.nomenclatureName ?? '') },
      { id: 'code', label: 'Артикул', printValue: (row) => String(row.nomenclatureCode ?? '') },
    ];
    if (productOnly) {
      // Номер изделия (`ИЗД…`) лежит в реестре `erp_product_card_numbers` и в списке
      // карточек; без него отчёт был бы списком позиций с неоднозначными именами.
      cols.push({
        id: 'productNumber',
        label: 'Номер изделия',
        printValue: (row) => productNumberByCard[String(row.nomenclatureId ?? '')] ?? '',
      });
      // Этап из карточки: по нему видно, что с изделием (на приёмке → в ремонте → …).
      cols.push({
        id: 'stage',
        label: 'Этап',
        printValue: (row) => stageByCard[String(row.nomenclatureId ?? '')] ?? '',
      });
    }
    cols.push({ id: 'qty', label: 'Кол-во', printValue: (row) => String(Number(row.qty ?? 0)) });
    cols.push({ id: 'available', label: 'Доступно', printValue: (row) => String(Number(row.availableQty ?? 0)) });
    return cols;
  }, [productOnly, productNumberByCard, stageByCard]);

  /**
   * Данные карточек для колонок отчёта: номер изделия (`ИЗД…`) и этап.
   *
   * Готовит ОДИН раз и для печати, и для выгрузки: выгрузка в Excel/Word берёт те же
   * колонки, что печать, — и без этих данных номер изделия и этап уезжали бы в файл
   * пустыми (дефект, найденный UI-смоуком 21.12.2026).
   *
   * Отказ здесь НЕ роняет кнопку: отчёт всё равно открывается, но говорит, что номер
   * изделия и этап не подгрузились.
   */
  const prepareReportData = async () => {
    try {
      if (!productOnly) {
        setStageByCard({});
        setProductNumberByCard({});
        setReportDataError('');
        return;
      }
      // Потолок выборки карточек: 200 — чтобы отчёт не тянул сотни запросов за операциями.
      const ids = Array.from(new Set(sortedRows.map((r) => String(r.nomenclatureId ?? '')).filter(Boolean))).slice(0, 200);
      const stages: Record<string, string> = {};
      const numbers: Record<string, string> = {};
      // Номер изделия — из списка карточек (реестр `erp_product_card_numbers`).
      try {
        const list = await window.matrica.engines.list();
        for (const card of list ?? []) {
          const id = String((card as { id?: string }).id ?? '');
          const number = String((card as { productNumber?: string | null }).productNumber ?? '').trim();
          if (id && number) numbers[id] = number;
        }
      } catch {
        /* номер изделия останется пустым — отчёт не врёт */
      }
      await Promise.all(
        ids.map(async (id) => {
          try {
            const card = await window.matrica.engines.get(id);
            stages[id] = productStageLabel((card?.attributes ?? {}) as Record<string, unknown>);
          } catch {
            stages[id] = '';
          }
        }),
      );
      setStageByCard(stages);
      setProductNumberByCard(numbers);
      setReportDataError('');
    } catch (e) {
      // Кнопка не должна оставаться мёртвой: говорим прямо, чего в отчёте не хватает.
      setReportDataError(`Номер изделия и этап не подгрузились: ${String(e)}`);
      setStageByCard({});
      setProductNumberByCard({});
    }
  };

  const openPrint = async () => {
    await prepareReportData();
    setPrintTarget('print');
    setPrintDialogOpen(true);
  };

  /**
   * Выгрузка (Excel/Word/Почта) — окно печати у раздела ОДНО (владелец 05.12.2026): кнопки
   * выгрузки зовут его же, а не монтируют вторую копию. Поэтому данные карточек готовятся
   * ДО открытия окна — иначе колонки «Номер изделия» и «Этап» были бы пустыми.
   *
   * Отказ в подготовке НЕ оставляет кнопку мёртвой: окно всё равно открывается, а отчёт
   * говорит, что номер изделия и этап не подгрузились (мёртвая кнопка хуже отсутствующей).
   */
  const openExportForm = async (target: ListPrintTarget) => {
    await prepareReportData();
    setPrintTarget(target);
    setPrintDialogOpen(true);
  };

  // Точка заказа: рекомендуемое кол-во к закупке — добрать доступный остаток до
  // max (или до min, если max не задан). >0 только когда остаток ≤ min.
  function suggestedOrderQty(row: WarehouseStockListItem): number {
    const min = row.minStock == null ? null : Number(row.minStock);
    if (min == null) return 0;
    const qty = Number(row.qty ?? 0);
    if (qty > min) return 0;
    const target = row.maxStock != null ? Number(row.maxStock) : min;
    const available = Number(row.availableQty ?? qty);
    return Math.max(1, Math.ceil(target - available));
  }

  const [reorderStatus, setReorderStatus] = useState('');
  async function createReorderRequest() {
    const candidates = sortedRows.filter((r) => suggestedOrderQty(r) > 0);
    if (candidates.length === 0) {
      setReorderStatus('Нет позиций ниже минимума');
      return;
    }
    try {
      setReorderStatus('Создаю заявку…');
      const created = await window.matrica.supplyRequests.create();
      if (!created?.ok) {
        setReorderStatus(`Ошибка: ${String(created?.error ?? 'не удалось создать заявку')}`);
        return;
      }
      const payload = {
        ...created.payload,
        title: created.payload.title || 'Закупка по точке заказа',
        items: candidates.map((r, i) => ({
          lineNo: i + 1,
          productId: r.nomenclatureId ?? null,
          name: r.nomenclatureName ?? '',
          qty: suggestedOrderQty(r),
          unit: r.unitName ?? 'шт',
          note: 'Точка заказа',
          deliveries: [],
        })),
      };
      const upd = await window.matrica.supplyRequests.update({ id: created.id, payload });
      if (!upd?.ok) {
        setReorderStatus(`Ошибка сохранения: ${String(upd?.error ?? 'не удалось сохранить позиции')}`);
        return;
      }
      setReorderStatus('');
      props.onOpenSupplyRequest?.(created.id);
    } catch (e) {
      setReorderStatus(`Ошибка: ${String(e)}`);
    }
  }

  const sortedMovements = useMemo(() => {
    const dir = movementSortDir === 'asc' ? 1 : -1;
    return [...movements].sort((a, b) => {
      let cmp = 0;
      if (movementSortKey === 'date') cmp = Number(a.performedAt ?? 0) - Number(b.performedAt ?? 0);
      else if (movementSortKey === 'doc') cmp = String(a.documentDocNo ?? '').localeCompare(String(b.documentDocNo ?? ''), 'ru');
      else if (movementSortKey === 'docType') cmp = String(a.documentDocType ?? '').localeCompare(String(b.documentDocType ?? ''), 'ru');
      else if (movementSortKey === 'operation') cmp = String(a.movementType ?? '').localeCompare(String(b.movementType ?? ''), 'ru');
      else if (movementSortKey === 'qty') cmp = Number(a.qty ?? 0) - Number(b.qty ?? 0);
      else if (movementSortKey === 'reason') cmp = String(a.reasonLabel ?? a.reason ?? a.counterpartyName ?? '').localeCompare(String(b.reasonLabel ?? b.reason ?? b.counterpartyName ?? ''), 'ru');
      if (cmp === 0) cmp = String(a.id).localeCompare(String(b.id), 'ru');
      return cmp * dir;
    });
  }, [movements, movementSortDir, movementSortKey]);

  function onBalanceSort(nextKey: BalanceSortKey) {
    if (balanceSortKey === nextKey) {
      setBalanceSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
      return;
    }
    setBalanceSortKey(nextKey);
    setBalanceSortDir('asc');
  }

  function onMovementSort(nextKey: MovementSortKey) {
    if (movementSortKey === nextKey) {
      setMovementSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
      return;
    }
    setMovementSortKey(nextKey);
    setMovementSortDir('asc');
  }

  function label(base: string, active: boolean, dir: 'asc' | 'desc') {
    if (!active) return base;
    return `${base} ${dir === 'asc' ? '↑' : '↓'}`;
  }

  const balanceHeader = (
    <thead>
      <tr>
        <RowNumberHeaderCell />
        <th data-col-kind="name" style={{ textAlign: 'left', cursor: 'pointer' }} onClick={() => onBalanceSort('warehouse')}>{label('Склад', balanceSortKey === 'warehouse', balanceSortDir)}</th>
        <th data-col-kind="name" style={{ textAlign: 'left', cursor: 'pointer' }} onClick={() => onBalanceSort('code')}>{label('Код', balanceSortKey === 'code', balanceSortDir)}</th>
        <th data-col-kind="name" style={{ textAlign: 'left', cursor: 'pointer' }} onClick={() => onBalanceSort('name')}>{label('Номенклатура', balanceSortKey === 'name', balanceSortDir)}</th>
        <th style={{ textAlign: 'left', cursor: 'pointer' }} onClick={() => onBalanceSort('group')}>{label('Группа', balanceSortKey === 'group', balanceSortDir)}</th>
        <th style={{ textAlign: 'left', cursor: 'pointer' }} onClick={() => onBalanceSort('unit')}>{label('Ед.', balanceSortKey === 'unit', balanceSortDir)}</th>
        <th data-col-kind="num" title="Остаток" style={{ textAlign: 'left', cursor: 'pointer' }} onClick={() => onBalanceSort('qty')}>{label('Остаток', balanceSortKey === 'qty', balanceSortDir)}</th>
        <th data-col-kind="num" title="Доступно" style={{ textAlign: 'left', cursor: 'pointer' }} onClick={() => onBalanceSort('available')}>{label('Доступно', balanceSortKey === 'available', balanceSortDir)}</th>
        <th data-col-kind="num" title="Резерв" style={{ textAlign: 'left', cursor: 'pointer' }} onClick={() => onBalanceSort('reserved')}>{label('Резерв', balanceSortKey === 'reserved', balanceSortDir)}</th>
        <th data-col-kind="num" title="Мин" style={{ textAlign: 'left', cursor: 'pointer' }} onClick={() => onBalanceSort('min')}>{label('Мин', balanceSortKey === 'min', balanceSortDir)}</th>
        <th data-col-kind="num" title="Макс" style={{ textAlign: 'left', cursor: 'pointer' }} onClick={() => onBalanceSort('max')}>{label('Макс', balanceSortKey === 'max', balanceSortDir)}</th>
        <th data-col-kind="num" style={{ textAlign: 'left' }} title="Рекомендуемое кол-во к закупке (до макс/мин)">К заказу</th>
      </tr>
    </thead>
  );

  function balanceRowProps(row: WarehouseStockListItem): VirtualTableRowProps {
    const qty = Number(row.qty ?? 0);
    const min = row.minStock == null ? null : Number(row.minStock);
    const isLow = min != null && qty <= min;
    const isSelected = row.id === selectedRowId;
    return {
      onClick: () => setSelectedRowId(row.id),
      ...(isSelected
        ? { style: { background: 'rgba(59, 130, 246, 0.12)' } }
        : isLow
          ? { style: { background: 'rgba(239, 68, 68, 0.08)' } }
          : {}),
    };
  }

  function renderBalanceCells(row: StockRollupRow) {
    return (
      <>
        <td data-col-kind="name">
          {row.warehouseName ||
            (String(row.warehouseId ?? '') === 'default' ? 'Склад по умолчанию' : row.warehouseId || '—')}
        </td>
        <td data-col-kind="name">{row.nomenclatureCode || '—'}</td>
        <td data-col-kind="name">
          {row.nomenclatureId ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                props.onOpenNomenclature(String(row.nomenclatureId));
              }}
              style={{ border: 'none', background: 'transparent', color: 'var(--link, #2563eb)', padding: 0, cursor: 'pointer' }}
            >
              {row.nomenclatureName || '—'}
              {row.variantCount ? <span style={{ color: 'var(--subtle)' }}>{` (${row.variantCount} вар.)`}</span> : null}
            </button>
          ) : (
            '—'
          )}
        </td>
        <td>{row.groupName || '—'}</td>
        <td>{row.unitName || '—'}</td>
        <td data-col-kind="num">{Number(row.qty ?? 0)}</td>
        <td data-col-kind="num">{Number(row.availableQty ?? 0)}</td>
        <td data-col-kind="num">{Number(row.reservedQty ?? 0)}</td>
        <td data-col-kind="num">{row.minStock == null ? '—' : Number(row.minStock)}</td>
        <td data-col-kind="num">{row.maxStock == null ? '—' : Number(row.maxStock)}</td>
        <td data-col-kind="num">{suggestedOrderQty(row) > 0 ? <b style={{ color: '#b45309' }}>{suggestedOrderQty(row)}</b> : '—'}</td>
      </>
    );
  }

  function renderBalanceTable(items: StockRollupRow[], startIndex = 0) {
    return (
      <div style={{ border: '1px solid #e5e7eb', overflow: 'clip' }}>
        <table className="list-table">
          {balanceHeader}
          <tbody>
            {items.map((row, i) => (
              <tr key={row.id} {...balanceRowProps(row)}>
                <RowNumberCell n={startIndex + i + 1} />
                {renderBalanceCells(row)}
              </tr>
            ))}
            {items.length === 0 && (
              <tr>
                <td style={{ padding: 10, color: '#6b7280' }} colSpan={12}>
                  Нет данных
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, height: '100%', minHeight: 0 }}>
      <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'minmax(220px, 1.2fr) minmax(220px, 1fr) minmax(260px, 1.1fr) minmax(180px, 0.8fr) minmax(180px, 0.8fr) auto auto' }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Поиск по складу, коду и номенклатуре..." />
          <SearchModeToggle similar={searchSimilar} onToggle={toggleSearchSimilar} />
        </div>
        <SearchSelect
          value={warehouseId}
          options={lookupToSelectOptions(lookups.warehouses)}
          placeholder="Склад"
          onChange={setWarehouseId}
        />
        <SearchSelect
          value={nomenclatureId}
          options={nomenclature.map((item) => ({ id: item.id, label: `${item.name} (${item.code})` }))}
          placeholder="Номенклатура"
          onChange={setNomenclatureId}
        />
        <select value={itemTypeFilter} onChange={(e) => setItemTypeFilter(e.target.value)} style={{ padding: '8px 10px' }}>
          <option value="">Тип: все</option>
          <option value="engine">Двигатель</option>
          <option value="component">Комплектующая</option>
          <option value="assembly">Сборка</option>
          <option value="material">Материал</option>
        </select>
        <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} style={{ padding: '8px 10px' }}>
          <option value="">Категория: все</option>
          <option value="engine">Двигатель</option>
          <option value="component">Комплектующая</option>
          <option value="assembly">Сборка</option>
        </select>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, whiteSpace: 'nowrap' }}>
          <input type="checkbox" checked={lowStockOnly} onChange={(e) => setLowStockOnly(e.target.checked)} />
          Ниже минимального
        </label>
        {/* Срез «Продукция на заводе» (Э6.1c): остаток по позициям-зеркалам карточек
            изделий. Отдельного счётчика в карточке нет — остаток живёт на позиции. */}
        <label
          style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, whiteSpace: 'nowrap' }}
          title="Только позиции изделий: сколько готовой продукции лежит на складах"
        >
          <input
            type="checkbox"
            checked={productOnly}
            onChange={(e) => setProductOnly(e.target.checked)}
            data-product-only
          />
          Только изделия (продукция на заводе)
        </label>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, whiteSpace: 'nowrap' }} title="Варианты одной обобщённой позиции на складе складываются в одну строку">
          <input type="checkbox" checked={rollupByParent} onChange={(e) => setRollupByParent(e.target.checked)} data-rollup-parent />
          Свод по обобщённым
        </label>
        <div style={{ display: 'flex', gap: 8 }}>
          <Button variant="ghost" onClick={() => void refresh()}>
            Обновить
          </Button>
          {/* Э7.2: печать отчёта. При включённом «только изделия» это отчёт
              «Продукция на заводе» (остаток + этап из карточки). */}
          <Button variant="ghost" onClick={() => void openPrint()} data-print-balances>
            Печать{productOnly ? ' («Продукция на заводе»)' : ''}
          </Button>
          <Button variant="ghost" onClick={() => void refreshRefs()}>
            Обновить справочники
          </Button>
          {/* Выгрузка в Excel/Word/Почту — как на остальных списках (решение владельца
              21.12.2026): те же колонки, те же строки и тот же отбор, что в печати. */}
          <ListExportButtons
            title={productOnly ? 'Продукция на заводе' : 'Остатки склада'}
            columns={printColumns}
            visibleColumnIds={printColumns.map((c) => c.id)}
            rows={sortedRows}
            selectedRows={[]}
            storageKey="list:stockBalances:printFields"
            listUiState={{ sortKey: balanceSortKey, sortDir: balanceSortDir }}
            filtersSummary={describeFacetSelection([], {}, { search: query, extra: printFilterExtras })}
            onOpenForm={(target) => void openExportForm(target)}
          />
          {/* ИИваныч в разделе (промт КАРМАНА #176, разрез 4): открывает тот же чат
              «ИИваныча» с вопросом, в котором едет контекст раздела «Остатки». */}
          <AiSectionButton section="stock_balances" />
        </div>
      </div>

      {responseSimilar && (
        <div
          style={{
            padding: '6px 10px',
            borderRadius: 8,
            background: 'rgba(245, 158, 11, 0.15)',
            color: '#92400e',
            fontSize: 13,
            flex: '0 0 auto',
          }}
        >
          Точных совпадений нет — показаны похожие.
        </div>
      )}

      {/* Отказ в подготовке данных карточек: кнопка выгрузки остаётся живой, но оператор
          должен видеть, что номер изделия и этап в отчёте не подгрузились. */}
      {reportDataError ? (
        <div
          data-report-data-error=""
          style={{
            padding: '6px 10px',
            borderRadius: 8,
            background: 'rgba(185, 28, 28, 0.1)',
            color: '#991b1b',
            fontSize: 13,
            flex: '0 0 auto',
          }}
        >
          {reportDataError}
        </div>
      ) : null}

      {props.canCreateSupplyRequest && (() => {
        const reorderCount = sortedRows.filter((r) => suggestedOrderQty(r) > 0).length;
        if (reorderCount === 0) return null;
        return (
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <Button tone="warn" onClick={() => void createReorderRequest()}>
              Создать заявку на закупку ({reorderCount})
            </Button>
            <span style={{ fontSize: 12, color: 'var(--subtle)' }}>
              позиций ниже минимума — будет создан черновик заявки в Снабжение
            </span>
            {reorderStatus ? <span style={{ fontSize: 12, color: reorderStatus.startsWith('Ошибка') ? 'var(--danger)' : 'var(--subtle)' }}>{reorderStatus}</span> : null}
          </div>
        );
      })()}

      <div style={{ color: 'var(--subtle)', fontSize: 13 }}>
        Итого по списку ({sortedRows.length}) — остаток: <b>{totals.qty}</b> | доступно: <b>{totals.available}</b> | в резерве:{' '}
        <b>{totals.reserved}</b>
      </div>

      {refsError ? <div style={{ color: 'var(--danger)' }}>Справочники склада: {refsError}</div> : null}
      {status ? <div style={{ color: status.startsWith('Ошибка') ? 'var(--danger)' : 'var(--subtle)' }}>{status}</div> : null}

      <ListCount total={rows.length} shown={sortedRows.length} />
      <div ref={containerRef} style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
        {twoCol ? (
          <TwoColumnList items={sortedRows} enabled renderColumn={(items, _c, _n, startIndex) => renderBalanceTable(items, startIndex)} />
        ) : (
          <VirtualTable
            scrollElementRef={containerRef}
            count={sortedRows.length}
            header={balanceHeader}
            renderCells={(i) => renderBalanceCells(sortedRows[i]!)}
            getRowKey={(i) => sortedRows[i]!.id}
            getRowProps={(i) => balanceRowProps(sortedRows[i]!)}
            colCount={10}
            rowNumbers
            estimateSize={40}
            emptyState={searchModeEmptyText(searchSimilar, query, 'Нет данных')}
          />
        )}
      </div>

      {selectedRow ? (
        <div style={{ border: '1px solid var(--border)', padding: 12, display: 'grid', gap: 10 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <div style={{ fontWeight: 700 }}>Последние движения по позиции</div>
            <span style={{ color: 'var(--subtle)' }}>
              {selectedRow.nomenclatureName || 'Номенклатура'} / {selectedRow.warehouseName || selectedRow.warehouseId || 'Склад'}
            </span>
          </div>
          {movementsStatus ? <div style={{ color: movementsStatus.startsWith('Ошибка') ? 'var(--danger)' : 'var(--subtle)' }}>{movementsStatus}</div> : null}
          <ListCount total={movements.length} shown={sortedMovements.length} />
          <table className="list-table">
            <thead>
              <tr>
                <RowNumberHeaderCell />
                <th data-col-kind="date" title="Дата" style={{ textAlign: 'left', cursor: 'pointer' }} onClick={() => onMovementSort('date')}>
                  {label('Дата', movementSortKey === 'date', movementSortDir)}
                </th>
                <th data-col-kind="name" style={{ textAlign: 'left', cursor: 'pointer' }} onClick={() => onMovementSort('doc')}>{label('Документ', movementSortKey === 'doc', movementSortDir)}</th>
                <th style={{ textAlign: 'left', cursor: 'pointer' }} onClick={() => onMovementSort('docType')}>{label('Тип', movementSortKey === 'docType', movementSortDir)}</th>
                <th style={{ textAlign: 'left', cursor: 'pointer' }} onClick={() => onMovementSort('operation')}>{label('Операция', movementSortKey === 'operation', movementSortDir)}</th>
                <th data-col-kind="num" title="Кол-во" style={{ textAlign: 'left', cursor: 'pointer' }} onClick={() => onMovementSort('qty')}>{label('Кол-во', movementSortKey === 'qty', movementSortDir)}</th>
                <th data-col-kind="text" style={{ textAlign: 'left', cursor: 'pointer' }} onClick={() => onMovementSort('reason')}>{label('Основание', movementSortKey === 'reason', movementSortDir)}</th>
              </tr>
            </thead>
            <tbody>
              {sortedMovements.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ padding: 10, textAlign: 'center', color: 'var(--subtle)' }}>
                    Движения не найдены
                  </td>
                </tr>
              ) : (
                sortedMovements.map((movement, i) => (
                  <tr key={movement.id}>
                    <RowNumberCell n={i + 1} />
                    <td data-col-kind="date">{movement.performedAt ? formatListDateTime(Number(movement.performedAt)) : '—'}</td>
                    <td data-col-kind="name">
                      {movement.documentHeaderId ? (
                        <button
                          type="button"
                          onClick={() => props.onOpenDocument(String(movement.documentHeaderId))}
                          style={{ border: 'none', background: 'transparent', color: 'var(--link, #2563eb)', padding: 0, cursor: 'pointer' }}
                        >
                          {movement.documentDocNo || 'Открыть документ'}
                        </button>
                      ) : (
                        movement.documentDocNo || '—'
                      )}
                    </td>
                    <td>{warehouseDocTypeLabel(movement.documentDocType)}</td>
                    <td>{movement.movementType}</td>
                    <td data-col-kind="num">{Number(movement.qty ?? 0)}</td>
                    <td data-col-kind="text">{movement.reasonLabel || movement.reason || movement.counterpartyName || '—'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      ) : null}

      {/* Диалог печати списка — вне ряда кнопок (как на других страницах): в ряду он уехал бы
          в меню переполнения вместе со своей кнопкой. */}
      {printDialogOpen ? (
        <ListPrintDialog
          title={productOnly ? 'Продукция на заводе' : 'Остатки склада'}
          target={printTarget}
          columns={printColumns}
          visibleColumnIds={printColumns.map((c) => c.id)}
          rows={sortedRows}
          selectedRows={[]}
          storageKey="list:stockBalances:printFields"
          listUiState={{ sortKey: balanceSortKey, sortDir: balanceSortDir }}
          filtersSummary={describeFacetSelection([], {}, { search: query, extra: printFilterExtras })}
          onMail={({ spec }) => setMailSpec(spec)}
          onClose={() => setPrintDialogOpen(false)}
        />
      ) : null}
      {/* Письмо со списком — то же окно печати, что и на других списках. */}
      {mailSpec ? (
        <MailComposeDialog
          subject={`${productOnly ? 'Продукция на заводе' : 'Остатки склада'} — Матрица`}
          summary={[
            productOnly ? 'Продукция на заводе' : 'Остатки склада',
            `${mailSpec.rows.length} ${pluralRows(mailSpec.rows.length)}`,
            ...mailSpec.filters,
          ]}
          body={listSpecToText(mailSpec)}
          attachment={{ kind: 'list', format: 'docx', spec: mailSpec }}
          onClose={() => setMailSpec(null)}
        />
      ) : null}
    </div>
  );
}
