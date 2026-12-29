import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  describeFacetSelection,
  readWarehouseNomenclatureSpec,
  tryParseWarehousePartNomenclatureMirror,
  type NomenclatureItemType,
  type WarehouseNomenclatureListItem,
} from '@matricarmz/shared';

import { Button } from '../components/Button.js';
import { ListColumnHeaderCell, type ColumnDescriptor } from '../components/ListColumnHeader.js';
import { PageToolbar, ToolbarPin } from '../components/PageToolbar.js';
// Кнопка «ИИваныч» в разделе — одна на всю программу (промт КАРМАНА #176, разрез 4).
import { AiSectionButton } from '../ai/AiSectionButton.js';
import { ListExportButtons } from '../components/ListExportButtons.js';
import { ListPrintDialog } from '../components/ListPrintDialog.js';
import { buildListPrintColumns } from '../utils/listPrintColumns.js';
import { ToolbarSearchField } from '../components/ToolbarSearchField.js';
import { VirtualTable, type VirtualTableRowProps } from '../components/VirtualTable.js';
import { TwoColumnList } from '../components/TwoColumnList.js';
import { ListCount } from '../components/ListCount.js';
import { RowNumberCell, RowNumberHeaderCell } from '../components/RowNumberCell.js';
import { useWindowWidth } from '../hooks/useWindowWidth.js';
import { useListColumnsMode } from '../hooks/useListColumnsMode.js';
import { useColumnLayout } from '../hooks/useColumnLayout.js';
import { listCellKindProps, type ListColumnKind } from '../utils/listColumnKinds.js';
import { useConfirm } from '../components/ConfirmContext.js';
import { runNomenclatureCreateScenario } from '../utils/nomenclatureCreateScenario.js';
import { parseIdArray } from '../utils/groupBrandIds.js';
import { formatMoscowDateTime } from '../utils/dateUtils.js';
import { isAndroidPlatform, tabletColumnLabel } from '../platform.js';
import { BRAND_LABEL_TEXTS, lookupLabel } from '../utils/lookupLabel.js';

type CreateConfig = {
  codePrefix: string;
  name: string;
  itemType: NomenclatureItemType;
  category: string;
};

type SortKey = 'code' | 'name' | 'sku' | 'parts' | 'price' | 'brands' | 'unit' | 'description' | 'attachments' | 'updatedAt';


export function NomenclatureDirectoryPage(props: {
  onOpen: (id: string) => Promise<void>;
  onOpenNomenclatureCatalog?: () => void;
  canCreate: boolean;
  canView?: boolean;
  noAccessText?: string;
  directoryKind: string;
  emptyText: string;
  searchPlaceholder: string;
  createButtonText: string;
  createConfig: CreateConfig;
  secondaryAction?: React.ReactNode;
  /**
   * Deferred-create (товары/услуги): кнопка создания НЕ пишет в базу, а открывает пустую
   * карточку с клиентским UUID — сущность и номенклатурная строка материализуются первым
   * «Сохранить» в карточке. Без пропа — легаси-путь (немедленное создание по пресету).
   */
  onCreateDeferred?: () => void;
  /**
   * Ключ раздела для кнопки «ИИваныч» (промт КАРМАНА #176, разрез 4).
   *
   * Страницу справочника делят разделы «Детали» и «Инструменты» (и «Товары»/«Услуги»
   * в номенклатуре) — контекст вопроса зависит от раздела, поэтому его передаёт
   * обёртка раздела, а не сама страница.
   */
  aiSection?: string;
}) {
  const [rows, setRows] = useState<WarehouseNomenclatureListItem[]>([]);
  // Признак «деталь уводит двигатель в утиль» (метка на карточке детали).
  // Фильтр нужен, чтобы быстро найти и пополнить набор — иначе добавление новой
  // детали в набор превращается в поиск по всему справочнику.
  const [criterionOnly, setCriterionOnly] = useState(false);
  const [criterionIds, setCriterionIds] = useState<Set<string>>(() => new Set());
  const { promptText } = useConfirm();
  const [servicePrices, setServicePrices] = useState<Record<string, number | null>>({});
  const [serviceBrandIds, setServiceBrandIds] = useState<Record<string, string[]>>({});
  const [serviceUnits, setServiceUnits] = useState<Record<string, string>>({});
  const [serviceDescriptions, setServiceDescriptions] = useState<Record<string, string>>({});
  const [serviceAttachmentsCount, setServiceAttachmentsCount] = useState<Record<string, number>>({});
  const [engineBrandNames, setEngineBrandNames] = useState<Record<string, string>>({});
  const [brandPartCounts, setBrandPartCounts] = useState<Record<string, number>>({});
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  // Создание позиции идёт — кнопка заблокирована, чтобы второй клик не запустил
  // второе создание (промт КАРМАНА #494).
  const [creating, setCreating] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  // Строки списка — признак «новая позиция уже видна» для догоняющего перечитывания.
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const width = useWindowWidth();
  const { isMultiColumn } = useListColumnsMode();
  const twoCol = isMultiColumn && width >= 1400;
  const [sortKey, setSortKey] = useState<SortKey>('name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const canView = props.canView !== false;
  const directoryLabel = ({ part: 'деталь', tool: 'инструмент', good: 'товар', service: 'услуга' } as Record<string, string>)[
    String(props.directoryKind ?? '').trim().toLowerCase()
  ] ?? props.directoryKind;

  function buildCreateHint(statusText: string): string | null {
    const text = String(statusText ?? '');
    if (!text.startsWith('Ошибка')) return null;
    if (text.includes('карточку источника')) {
      return 'Не создана карточка в исходном справочнике. Проверьте права на справочники и повторите создание.';
    }
    if (text.includes('не найден шаблон номенклатуры')) {
      return `Для создания "${directoryLabel}" нужен шаблон номенклатуры: откройте "Склад → Номенклатура", блок "Шаблоны номенклатуры", добавьте шаблон для источника "${props.directoryKind}" и текущего типа, затем повторите.`;
    }
    if (text.includes('группа номенклатуры') || text.includes('единица измерения')) {
      return 'Не настроены базовые справочники склада. Добавьте хотя бы одну группу номенклатуры и одну единицу измерения в "Склад → Номенклатура".';
    }
    if (text.includes('не удалось загрузить шаблоны номенклатуры') || text.includes('не удалось загрузить справочники')) {
      return 'Проверьте соединение с сервером/синхронизацию и права доступа, затем нажмите "Обновить".';
    }
    return null;
  }

  function shouldShowOpenNomenclatureAction(statusText: string): boolean {
    const text = String(statusText ?? '');
    if (!text.startsWith('Ошибка')) return false;
    return (
      text.includes('шаблон номенклатуры') ||
      text.includes('группа номенклатуры') ||
      text.includes('единица измерения')
    );
  }

  function parsePriceFromSpec(specJson: string | null | undefined): number | null {
    if (!specJson) return null;
    try {
      const parsed = JSON.parse(String(specJson)) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object') return null;
      const direct = Number((parsed as any).price);
      if (Number.isFinite(direct)) return Math.max(0, direct);
      const attrsPrice = Number((parsed as any)?.attributes?.price);
      if (Number.isFinite(attrsPrice)) return Math.max(0, attrsPrice);
      return null;
    } catch {
      return null;
    }
  }

  function formatPrice(value: number | null | undefined): string {
    if (!Number.isFinite(Number(value))) return '—';
    const rounded = Math.round(Number(value));
    return `${rounded.toLocaleString('ru-RU')} ₽`;
  }

  const looksLikeLegacyDirectoryRow = useCallback((row: WarehouseNomenclatureListItem): boolean => {
    const code = String((row as any).code ?? '').trim().toLowerCase();
    const itemType = String((row as any).itemType ?? '').trim().toLowerCase();
    const specRaw = String((row as any).specJson ?? '');
    const directoryKind = String((row as any).directoryKind ?? '').trim().toLowerCase();
    const category = String((row as any).category ?? '').trim().toLowerCase();
    const isPartMirror = tryParseWarehousePartNomenclatureMirror(specRaw) != null;
    // Признак источника спеки — доменным разбором: спека может лежать вложенной
    // (`{"raw":"{\"source\":\"good\",…}"}` — так её записывала карточка позиции, находка
    // 21.12.2026), и литеральный поиск такую строку не видел ⇒ товар или услуга
    // выпадали из своего каталога.
    const specSource = String(readWarehouseNomenclatureSpec(specRaw)?.source ?? '').trim().toLowerCase();

    if (props.directoryKind === 'part') {
      return itemType === 'component' || code.startsWith('det-') || isPartMirror || specSource === 'part';
    }
    if (props.directoryKind === 'tool') {
      if (['part', 'good', 'service', 'engine_brand'].includes(directoryKind)) return false;
      if (isPartMirror) return false;
      return directoryKind === 'tool' || itemType === 'tool_consumable' || code.startsWith('tls-');
    }
    if (props.directoryKind === 'good') {
      // `product` в списке — это позиции ИЗДЕЛИЙ (зеркала карточек, Э6.1): они не товары
      // справочника, а складские единицы готовой продукции. В разделе «Товары» им не место.
      if (['part', 'tool', 'service', 'engine_brand', 'product'].includes(directoryKind)) return false;
      if (isPartMirror) return false;
      if (directoryKind === 'good') return true;
      return (itemType === 'product' && category === 'assembly') || code.startsWith('prd-') || specSource === 'good';
    }
    if (props.directoryKind === 'service') {
      if (['part', 'tool', 'good', 'engine_brand', 'product'].includes(directoryKind)) return false;
      if (isPartMirror) return false;
      if (directoryKind === 'service') return true;
      return (itemType === 'product' && category === 'service') || code.startsWith('srv-') || specSource === 'service';
    }
    return false;
  }, [props.directoryKind]);

  const refresh = useCallback(async () => {
    if (!canView) return;
    try {
      setStatus('Загрузка...');
      const result = await window.matrica.warehouse.nomenclatureList({
        directoryKind: props.directoryKind,
        ...(query.trim() ? { search: query.trim() } : {}),
        limit: 1000,
        offset: 0,
      });
      if (!result?.ok) {
        setStatus(`Ошибка: ${String(result?.error ?? 'unknown')}`);
        return;
      }
      const strictRows = (result.rows ?? []) as WarehouseNomenclatureListItem[];
      const legacyDirectoryKinds = new Set(['part', 'tool', 'good', 'service']);
      const tryLegacyFallback = strictRows.length === 0 && legacyDirectoryKinds.has(props.directoryKind);
      if (strictRows.length > 0 || !tryLegacyFallback) {
        setRows(strictRows);
        setStatus('');
        return;
      }
      // Legacy fallback: позиции из единой номенклатуры склада без заполненного directory_kind (или со старыми признаками).
      const fallback = await window.matrica.warehouse.nomenclatureList({
        ...(query.trim() ? { search: query.trim() } : {}),
        limit: 1000,
        offset: 0,
      });
      if (!fallback?.ok) {
        setRows(strictRows);
        setStatus('');
        return;
      }
      const fallbackRows = ((fallback.rows ?? []) as WarehouseNomenclatureListItem[]).filter(looksLikeLegacyDirectoryRow);
      setRows(fallbackRows);
      setStatus('');
    } catch (e) {
      setStatus(`Ошибка: ${String(e)}`);
    }
  }, [canView, looksLikeLegacyDirectoryRow, props.directoryKind, query]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!canView) return;
    if (props.directoryKind !== 'engine_brand') {
      setBrandPartCounts({});
      return;
    }
    let alive = true;
    void (async () => {
      try {
        const specsResult = await window.matrica.warehouse.nomenclaturePartSpecsList();
        if (!alive || !specsResult?.ok) return;
        const counts: Record<string, number> = {};
        for (const part of specsResult.rows ?? []) {
          for (const link of part.brandLinks ?? []) {
            const brandId = String(link.engineBrandId ?? '').trim();
            if (!brandId) continue;
            counts[brandId] = (counts[brandId] ?? 0) + 1;
          }
        }
        if (alive) setBrandPartCounts(counts);
      } catch {
        if (alive) setBrandPartCounts({});
      }
    })();
    return () => {
      alive = false;
    };
  }, [canView, props.directoryKind, rows]);

  // Набор деталей-критериев утиля: подгружаем, чтобы фильтр «только утильные
  // детали» работал офлайн (набор приходит из локальной базы клиента).
  useEffect(() => {
    if (!canView || props.directoryKind !== 'part') return;
    let alive = true;
    void (async () => {
      try {
        const result = await window.matrica.scrapCriterion.list();
        if (!alive) return;
        if (!result?.ok) {
          setCriterionIds(new Set());
          return;
        }
        const ids = new Set<string>();
        for (const part of result.parts ?? []) {
          const partId = String(part.partId ?? '').trim();
          if (partId) ids.add(partId);
          for (const nomId of part.nomenclatureIds ?? []) {
            const id = String(nomId ?? '').trim();
            if (id) ids.add(id);
          }
        }
        setCriterionIds(ids);
      } catch {
        if (alive) setCriterionIds(new Set());
      }
    })();
    return () => {
      alive = false;
    };
  }, [canView, props.directoryKind]);

  const sortedRows = useMemo(() => {
    const dir = sortDir === 'asc' ? 1 : -1;
    const base = criterionOnly
      ? rows.filter((row) => {
          const refId = String(row.directoryRefId ?? '').trim();
          const rowId = String(row.id ?? '').trim();
          return (refId && criterionIds.has(refId)) || (rowId && criterionIds.has(rowId));
        })
      : rows;
    return [...base].sort((a, b) => {
      let cmp = 0;
      if (sortKey === 'code') cmp = String(a.code ?? '').localeCompare(String(b.code ?? ''), 'ru');
      else if (sortKey === 'name') cmp = String(a.name ?? '').localeCompare(String(b.name ?? ''), 'ru');
      else if (sortKey === 'sku') cmp = String(a.sku ?? '').localeCompare(String(b.sku ?? ''), 'ru');
      else if (sortKey === 'parts') cmp = (brandPartCounts[String(a.id)] ?? 0) - (brandPartCounts[String(b.id)] ?? 0);
      else if (sortKey === 'price') cmp = Number(servicePrices[String(a.id)] ?? -1) - Number(servicePrices[String(b.id)] ?? -1);
      else if (sortKey === 'brands') cmp = (serviceBrandIds[String(a.id)]?.length ?? 0) - (serviceBrandIds[String(b.id)]?.length ?? 0);
      else if (sortKey === 'unit') cmp = String(serviceUnits[String(a.id)] ?? '').localeCompare(String(serviceUnits[String(b.id)] ?? ''), 'ru');
      else if (sortKey === 'description') cmp = String(serviceDescriptions[String(a.id)] ?? '').localeCompare(String(serviceDescriptions[String(b.id)] ?? ''), 'ru');
      else if (sortKey === 'attachments') cmp = (serviceAttachmentsCount[String(a.id)] ?? 0) - (serviceAttachmentsCount[String(b.id)] ?? 0);
      else if (sortKey === 'updatedAt') cmp = Number(a.updatedAt ?? 0) - Number(b.updatedAt ?? 0);
      if (cmp === 0) cmp = String(a.name ?? '').localeCompare(String(b.name ?? ''), 'ru');
      return cmp * dir;
    });
  }, [rows, sortDir, sortKey, brandPartCounts, servicePrices, serviceBrandIds, serviceUnits, serviceDescriptions, serviceAttachmentsCount, criterionOnly, criterionIds]);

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

  type DirectoryColumnDef = {
    id: string;
    label: string;
    tabletLabel?: string;
    sortKey: SortKey;
    align?: 'left' | 'right' | 'center';
    kind?: ListColumnKind;
    render: (row: WarehouseNomenclatureListItem) => React.ReactNode;
    printValue?: (row: WarehouseNomenclatureListItem) => string;
    printSkip?: boolean;
  };

  const serviceColumns = useMemo<DirectoryColumnDef[]>(
    () => [
      { id: 'name', label: 'Наименование', sortKey: 'name', kind: 'name', render: (row) => row.name || '—' },
      {
        id: 'price',
        label: 'Цена',
        sortKey: 'price',
        align: 'right',
        kind: 'num',
        render: (row) => formatPrice(servicePrices[String(row.id)]),
      },
      {
        id: 'brands',
        label: 'Марки двигателей',
        tabletLabel: 'Марки',
        sortKey: 'brands',
        kind: 'text',
        render: (row) => {
          const ids = serviceBrandIds[String(row.id)] ?? [];
          if (ids.length === 0) return <span style={{ color: 'var(--subtle)' }}>универсальная</span>;
          return ids
            .map((id) => lookupLabel(id, (key) => engineBrandNames[key], BRAND_LABEL_TEXTS))
            .sort((a, b) => a.localeCompare(b, 'ru'))
            .join(', ');
        },
      },
      {
        id: 'unit',
        label: 'Ед. измерения',
        tabletLabel: 'Ед.',
        sortKey: 'unit',
        render: (row) => serviceUnits[String(row.id)] || '—',
      },
      { id: 'code', label: 'Код', sortKey: 'code', kind: 'name', render: (row) => row.code || '—' },
      { id: 'sku', label: 'SKU', sortKey: 'sku', kind: 'name', render: (row) => row.sku || '—' },
      {
        id: 'description',
        label: 'Описание',
        sortKey: 'description',
        kind: 'text',
        render: (row) => {
          const text = serviceDescriptions[String(row.id)] || '';
          if (!text) return '—';
          return text.length > 80 ? `${text.slice(0, 80)}…` : text;
        },
      },
      {
        id: 'attachments',
        label: 'Файлов',
        sortKey: 'attachments',
        align: 'right',
        kind: 'num',
        render: (row) => {
          const n = serviceAttachmentsCount[String(row.id)] ?? 0;
          return n > 0 ? String(n) : '—';
        },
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
    [servicePrices, serviceBrandIds, engineBrandNames, serviceUnits, serviceDescriptions, serviceAttachmentsCount],
  );
  // Прочие виды каталога (детали, инструмент, товары, марки) раньше рисовали жёстко зашитый
  // <thead> и парный жёсткий набор <td>. Теперь у них тот же массив колонок, что у услуг, —
  // отсюда и настройка колонок, и печать, и общий рендер без развилки по виду.
  const otherColumns = useMemo<DirectoryColumnDef[]>(
    () => [
      { id: 'code', label: 'Код', sortKey: 'code', kind: 'name', render: (row) => row.code || '—' },
      { id: 'name', label: 'Наименование', sortKey: 'name', kind: 'name', render: (row) => row.name || '—' },
      { id: 'sku', label: 'SKU', sortKey: 'sku', kind: 'name', render: (row) => row.sku || '—' },
      ...(props.directoryKind === 'engine_brand'
        ? [
            {
              id: 'parts',
              label: 'Прикреплено деталей',
              tabletLabel: 'Деталей',
              sortKey: 'parts' as SortKey,
              kind: 'num' as ListColumnKind,
              render: (row: WarehouseNomenclatureListItem) => String(brandPartCounts[String(row.id)] ?? 0),
            },
          ]
        : []),
      {
        id: 'updatedAt',
        label: 'Дата изменения',
        tabletLabel: 'Изм.',
        sortKey: 'updatedAt',
        kind: 'date',
        render: (row) => (row.updatedAt ? formatMoscowDateTime(row.updatedAt) : '—'),
      },
    ],
    [props.directoryKind, brandPartCounts],
  );

  const isServiceKind = props.directoryKind === 'service';
  const columns = isServiceKind ? serviceColumns : otherColumns;
  const columnIds = useMemo(() => columns.map((c) => c.id), [columns]);
  // Раскладка своя на каждый вид справочника: у деталей и марок колонки значат разное, общая
  // раскладка слепила бы их в одну. Услуги сохраняют прежний ключ, чтобы не потерять настройки.
  const layoutId = isServiceKind ? 'list:supply-services' : `list:nomenclature:${props.directoryKind}:columns`;
  const defaultHidden = useMemo(
    () => (isServiceKind ? ['code', 'sku', 'description', 'attachments'] : []),
    [isServiceKind],
  );
  const columnLayout = useColumnLayout(layoutId, columnIds, defaultHidden);
  const columnsById = useMemo(() => new Map(columns.map((c) => [c.id, c])), [columns]);
  const visibleColumns = useMemo(
    () =>
      columnLayout.order
        .map((id) => columnsById.get(id))
        .filter((c): c is DirectoryColumnDef => Boolean(c))
        .filter((c) => columnLayout.isVisible(c.id)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- isVisible only reads columnLayout.hidden, which is already a dep; useColumnLayout returns a fresh object/isVisible closure on every render, so listing columnLayout would recompute this memo on every render
    [columnLayout.order, columnLayout.hidden, columnsById],
  );
  const columnDescriptors = useMemo<ColumnDescriptor[]>(
    () =>
      columns.map((c) => ({
        id: c.id,
        label: c.label,
        ...(c.tabletLabel ? { tabletLabel: c.tabletLabel } : {}),
        ...(c.id === 'name' ? { alwaysVisible: true } : {}),
      })),
    [columns],
  );
  const printColumns = useMemo(() => buildListPrintColumns(columns), [columns]);
  const [printDialogOpen, setPrintDialogOpen] = useState(false);

  useEffect(() => {
    if (!canView) return;
    if (props.directoryKind !== 'service') {
      setEngineBrandNames({});
      return;
    }
    let alive = true;
    void (async () => {
      try {
        const types = await window.matrica.admin.entityTypes.list().catch(
          () => [] as Array<{ id: string; code: string }>,
        );
        const engineBrandType = (types as Array<{ id: string; code: string }>).find(
          (t) => String(t.code) === 'engine_brand',
        );
        if (!engineBrandType?.id) return;
        const brandRows = await window.matrica.admin.entities.listByEntityType(String(engineBrandType.id));
        const map: Record<string, string> = {};
        for (const row of (brandRows ?? []) as Array<{ id: string; attributes?: Record<string, unknown>; name?: string }>) {
          const id = String(row.id);
          // Идентификатор в словарь не кладём: он оттуда доезжал прямо в чип марки.
          const name = String(row.attributes?.name ?? row.name ?? '').trim();
          if (name) map[id] = name;
        }
        if (alive) setEngineBrandNames(map);
      } catch {
        if (alive) setEngineBrandNames({});
      }
    })();
    return () => {
      alive = false;
    };
  }, [canView, props.directoryKind]);

  useEffect(() => {
    if (!canView) return;
    if (props.directoryKind !== 'service') {
      setServicePrices({});
      setServiceBrandIds({});
      setServiceUnits({});
      setServiceDescriptions({});
      setServiceAttachmentsCount({});
      return;
    }
    let alive = true;
    void (async () => {
      try {
        const priceMap: Record<string, number | null> = {};
        const brandsMap: Record<string, string[]> = {};
        const unitMap: Record<string, string> = {};
        const descMap: Record<string, string> = {};
        const attachMap: Record<string, number> = {};
        const strictList = await window.matrica.admin.services.list().catch(() => []);
        const strictById = new Map(strictList.map((row) => [String(row.id), row] as const));
        const toLoad: Array<{ id: string; directoryRefId: string | null; hasPrice: boolean }> = [];
        for (const row of rows) {
          const parsedPrice = parsePriceFromSpec(row.specJson);
          if (parsedPrice != null) priceMap[String(row.id)] = parsedPrice;
          brandsMap[String(row.id)] = [];
          unitMap[String(row.id)] = '';
          descMap[String(row.id)] = '';
          attachMap[String(row.id)] = 0;
          toLoad.push({
            id: String(row.id),
            directoryRefId: row.directoryRefId ? String(row.directoryRefId) : null,
            hasPrice: parsedPrice != null,
          });
        }
        const loaded = await Promise.all(
          toLoad.map(async (row) => {
            if (!row.directoryRefId) {
              return {
                id: row.id,
                price: null as number | null,
                brands: [] as string[],
                unit: '',
                description: '',
                attachmentsCount: 0,
              };
            }
            const strict = strictById.get(String(row.directoryRefId)) ?? null;
            const details = await window.matrica.admin.entities.get(row.directoryRefId).catch(() => null);
            const attrs = (details as { attributes?: Record<string, unknown> } | null)?.attributes ?? {};
            const value = strict ? Number(strict.price) : Number(attrs.price);
            const price = strict
              ? (strict.price != null && Number.isFinite(value) ? Math.max(0, value) : null)
              : (Number.isFinite(value) ? Math.max(0, value) : null);
            const brands = strict ? strict.engineBrandIds : parseIdArray(attrs.engine_brand_ids);
            const unit = strict ? String(strict.unit ?? '').trim() : String(attrs.unit ?? '').trim();
            const description = strict
              ? String(strict.description ?? '').trim()
              : String(attrs.description ?? '').trim();
            const rawAttachments = attrs.attachments;
            const attachmentsCount = Array.isArray(rawAttachments) ? rawAttachments.length : 0;
            return { id: row.id, price, brands, unit, description, attachmentsCount };
          }),
        );
        for (const row of loaded) {
          if (!toLoad.find((t) => t.id === row.id)?.hasPrice) priceMap[row.id] = row.price;
          brandsMap[row.id] = row.brands;
          unitMap[row.id] = row.unit;
          descMap[row.id] = row.description;
          attachMap[row.id] = row.attachmentsCount;
        }
        if (alive) {
          setServicePrices(priceMap);
          setServiceBrandIds(brandsMap);
          setServiceUnits(unitMap);
          setServiceDescriptions(descMap);
          setServiceAttachmentsCount(attachMap);
        }
      } catch {
        if (alive) {
          setServicePrices({});
          setServiceBrandIds({});
          setServiceUnits({});
          setServiceDescriptions({});
          setServiceAttachmentsCount({});
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [canView, props.directoryKind, rows]);

  if (!canView) {
    return <div style={{ color: 'var(--subtle)' }}>{props.noAccessText ?? 'Недостаточно прав для просмотра.'}</div>;
  }

  const colCount = Math.max(visibleColumns.length, 1) + 1;

  const tableHeader = (
    <thead>
      <tr>
        <RowNumberHeaderCell />
        {columnLayout.order
          .map((id) => columnsById.get(id))
          .filter((col): col is DirectoryColumnDef => Boolean(col))
          .map((col) => {
            // Скрытая колонка не рисует ничего: ячейка-пустышка в шапке не имела пары в теле,
            // и каждый заголовок за ней вставал над чужими данными.
            if (!columnLayout.isVisible(col.id)) return null;
            return (
              <ListColumnHeaderCell
                key={col.id}
                columnId={col.id}
                label={col.label}
                kind={col.kind}
                alwaysVisible={col.id === 'name'}
                layout={columnLayout}
                columns={columnDescriptors}
                style={{ textAlign: col.align ?? 'left' }}
                onClick={() => onSort(col.sortKey)}
              >
                {sortLabel(tabletColumnLabel(col.label, col.tabletLabel), col.sortKey)}
              </ListColumnHeaderCell>
            );
          })}

      </tr>
    </thead>
  );

  function renderRowCells(row: WarehouseNomenclatureListItem) {
    return (
      <>
        {visibleColumns.map((col) => (
          <td
            key={col.id}
            {...listCellKindProps(col.kind)}
            style={{ textAlign: col.align ?? 'left', fontSize: col.id === 'brands' || col.id === 'description' ? 12 : undefined }}
          >
            {col.render(row)}
          </td>
        ))}

      </>
    );
  }

  function rowProps(row: WarehouseNomenclatureListItem): VirtualTableRowProps {
    return {
      style: { cursor: 'pointer' },
      onClick: () => void props.onOpen(String(row.id)),
    };
  }

  function renderTable(items: WarehouseNomenclatureListItem[], startIndex = 0) {
    return (
      // Обёртка без своей прокрутки — иначе шапка отцепляется от прокрутки страницы
      // (та же причина, что и в списке контрактов: свой скролл-контейнер перехватывает
      // sticky-шапку, и она уезжает вместе со списком). Колонки здесь растягиваются
      // мышью, поэтому `visible`, а не `clip`: широкая таблица должна доезжать
      // прокруткой бокса страницы, а не обрезаться.
      <div style={{ border: '1px solid #e5e7eb', overflow: 'visible' }}>
        <table className="list-table">
          <colgroup>
            <col key="__lead" />
            {visibleColumns.map((col) => {
              const w = columnLayout.widthOf(col.id);
              return w ? <col key={col.id} style={{ width: w }} /> : <col key={col.id} />;
            })}
          </colgroup>
          {tableHeader}
          <tbody>
            {items.map((row, i) => (
              <tr key={String(row.id)} {...rowProps(row)}>
                <RowNumberCell n={startIndex + i + 1} />
                {renderRowCells(row)}
              </tr>
            ))}
            {items.length === 0 && (
              <tr>
                <td style={{ padding: 10, color: '#6b7280' }} colSpan={colCount + 1}>
                  {props.emptyText}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', minHeight: 0 }}>
      <PageToolbar layoutId={`toolbar:${layoutId}`}>
        {/* ИИваныч в разделе (промт КАРМАНА #176, разрез 4): раздел передаёт обёртка
            («Детали», «Инструменты»), поэтому контекст вопроса — правильный. */}
        {props.aiSection ? <AiSectionButton key="ai" section={props.aiSection} /> : null}
        {props.canCreate && props.onCreateDeferred ? (
          <Button key="create" onClick={() => props.onCreateDeferred?.()}>{props.createButtonText}</Button>
        ) : props.canCreate ? (
          <Button
            key="create"
            disabled={creating}
            onClick={async () => {
              // Единый сценарий создания (промт КАРМАНА #494): артикул, запись,
              // разблокировка и догоняющее перечитывание — как на странице номенклатуры.
              await runNomenclatureCreateScenario({
                promptText,
                directoryKind: props.directoryKind,
                createConfig: props.createConfig,
                displayName: props.createConfig.name,
                refresh,
                isVisible: (id) => rowsRef.current.some((row) => String(row.id) === id),
                onOpen: props.onOpen,
                onStatus: setStatus,
                onBusy: setCreating,
              });
            }}
          >
            {creating ? 'Создаём…' : props.createButtonText}
          </Button>
        ) : null}

        {props.secondaryAction}

        <ToolbarPin key="search" keep>
          <ToolbarSearchField value={query} onChange={(v) => setQuery(v)} placeholder={props.searchPlaceholder} />
        </ToolbarPin>
        {props.directoryKind === 'part' ? (
          <>
            <Button
              key="criterion-only"
              variant={criterionOnly ? 'primary' : 'ghost'}
              tone="neutral"
              onClick={() => setCriterionOnly((prev) => !prev)}
              title="Только детали, помеченные как «уводит двигатель в утиль»"
            >
              Только утильные детали{criterionIds.size ? ` (${criterionIds.size})` : ''}
            </Button>
            <Button
              key="seed-cars"
              variant="ghost"
              tone="neutral"
              onClick={() => {
                void (async () => {
                  setStatus('Наполняю набор…');
                  const result = await window.matrica.scrapCriterion.seed();
                  if (!result?.ok) {
                    setStatus(`Ошибка: ${String(result?.error ?? 'не удалось')}`);
                    return;
                  }
                  if (result.skipped === 'already-seeded') {
                    setStatus('Набор уже наполнялся — картерные детали в нём есть');
                  } else {
                    setStatus(`В набор добавлено деталей: ${result.parts.length}`);
                  }
                  await refresh();
                })();
              }}
              title="Одноразово: добавить в набор картерные детали (картер в утиле уводит двигатель в утиль)"
            >
              Наполнить набор картерами
            </Button>
          </>
        ) : null}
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
          title={`Справочник: ${directoryLabel}`}
          columns={printColumns}
          visibleColumnIds={visibleColumns.map((c) => c.id)}
          listUiState={{ sortKey, sortDir }}
          rows={sortedRows}
          selectedRows={[]}
          storageKey={`${layoutId}:printFields`}
          filtersSummary={describeFacetSelection([], {}, { search: query })}
        />
        <Button key="refresh" variant="ghost" onClick={() => void refresh()}>
          Обновить
        </Button>
      </PageToolbar>

      {/* Диалог печати вне ряда кнопок: в ряду он уехал бы в меню переполнения вместе со своей
          кнопкой и открывался бы внутри выпадающей панели. */}
      {printDialogOpen && (
        <ListPrintDialog
          title={`Справочник: ${directoryLabel}`}
          columns={printColumns}
          visibleColumnIds={visibleColumns.map((c) => c.id)}
          listUiState={{ sortKey, sortDir }}
          rows={sortedRows}
          selectedRows={[]}
          storageKey={`${layoutId}:printFields`}
          filtersSummary={describeFacetSelection([], {}, { search: query })}
          onClose={() => setPrintDialogOpen(false)}
        />
      )}

      {status ? <div style={{ color: status.startsWith('Ошибка') ? 'var(--danger)' : 'var(--subtle)' }}>{status}</div> : null}
      {status.startsWith('Ошибка') && buildCreateHint(status) ? (
        <div
          style={{
            border: '1px solid rgba(245, 158, 11, 0.45)',
            background: 'rgba(254, 243, 199, 0.45)',
            color: '#92400e',
            borderRadius: 8,
            padding: '8px 10px',
            fontSize: 12,
            lineHeight: 1.35,
          }}
        >
          Подсказка: {buildCreateHint(status)}
          {props.onOpenNomenclatureCatalog && shouldShowOpenNomenclatureAction(status) ? (
            <div style={{ marginTop: 8 }}>
              <Button
                variant="ghost"
                onClick={() => props.onOpenNomenclatureCatalog?.()}
                style={{ padding: '4px 10px', minHeight: 0 }}
              >
                Открыть Склад → Номенклатура
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'nowrap' }}>
        <ListCount total={rows.length} shown={sortedRows.length} />

        {/* Ряд плашек видимости колонок — между панелью фильтров и шапкой списка
            (владелец 12.11.2026): белая плашка — колонка не включена, тёмно-серая — включена
            (видна в списке и идёт на печать). Кнопки «Колонки списка» в тулбаре больше нет. */}

      </div>
      <div ref={containerRef} style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
        {twoCol ? (
          <TwoColumnList items={sortedRows} enabled renderColumn={(items, _c, _n, startIndex) => renderTable(items, startIndex)} />
        ) : (
          <VirtualTable
            scrollElementRef={containerRef}
            count={sortedRows.length}
            header={tableHeader}
            renderCells={(i) => renderRowCells(sortedRows[i]!)}
            getRowKey={(i) => String(sortedRows[i]!.id)}
            getRowProps={(i) => rowProps(sortedRows[i]!)}
            colCount={colCount}
            rowNumbers
            estimateSize={40}
            emptyState={props.emptyText}
            columnWidths={visibleColumns.map((c) => ({ id: c.id, width: columnLayout.widthOf(c.id) }))}
          />
        )}
      </div>
    </div>
  );
}
