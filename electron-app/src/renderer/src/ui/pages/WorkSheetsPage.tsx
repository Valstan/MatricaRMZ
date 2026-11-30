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
  workSheetFacets,
  workSheetFieldsSummary,
  unionWorkSheetColumns,
  type ContractKind,
  type EngineListItem,
  type FacetDescriptor,
  type FacetSelection,
  type GroupLevel,
  type WorkSheetRow,
  type WorkSheetType,
} from '@matricarmz/shared';




import { Button } from '../components/Button.js';


import { ListColumnChips, type ColumnDescriptor } from '../components/ListColumnChips.js';


import { ColumnToggleButton } from '../components/ColumnToggleButton.js';
import { ColumnResizeHandle, manualThAnchor, manualWidth, manualWidthAttr } from '../components/ColumnResizeHandle.js';


import { FacetFilter } from '../components/FacetFilter.js';
import { FacetPanelToggle } from '../components/FacetPanelToggle.js';
import { KindQuickFilter } from '../components/KindQuickFilter.js';
import { EngineQrScanButton } from '../components/EngineQrScanButton.js';


import { ToolbarSearchField } from '../components/ToolbarSearchField.js';


import { ListCount } from '../components/ListCount.js';


import { ListExportButtons } from '../components/ListExportButtons.js';
import { ListPrintDialog } from '../components/ListPrintDialog.js';


import { PageToolbar, ToolbarPin } from '../components/PageToolbar.js';
// Кнопка «Нейросеть» в разделе — одна на всю программу (промт КАРМАНА #176, разрез 4).
import { AiSectionButton } from '../ai/AiSectionButton.js';


import { RowNumberHeaderCell } from '../components/RowNumberCell.js';


import { SearchModeToggle, searchModeOf } from '../components/SearchModeToggle.js';
import { searchModeEmptyText } from '../components/SearchModeHint.js';
import { useSearchMode } from '../hooks/useSearchMode.js';


import { VirtualTable, type VirtualTableRowProps } from '../components/VirtualTable.js';


import type { WorkshopOption } from '../components/WorkSheetTypeEditorDialog.js';
import { StageMapDialog } from '../components/StageMapDialog.js';
import { BulkStageAddDialog } from '../components/BulkStageAddDialog.js';
import { useColumnLayout } from '../hooks/useColumnLayout.js';
import { useListDeepFilter } from '../hooks/useListDeepFilter.js';
import { useListUiState } from '../hooks/useListBehavior.js';
import { useLiveDataRefresh } from '../hooks/useLiveDataRefresh.js';
import { useRepairStageTemplateRefs } from '../hooks/useRepairStageTemplateRefs.js';
import { listCellKindProps, listHeaderKindProps, type ListColumnKind } from '../utils/listColumnKinds.js';


import { buildListPrintColumns } from '../utils/listPrintColumns.js';


import { loadWorkSheetTypes, type WorkSheetTypesSource } from '../utils/workSheetTypesCache.js';


import { formatMoscowDate } from '../utils/dateUtils.js';


import { isAndroidPlatform } from '../platform.js';





/**


 * Этапы работ — ОДИН список-сводка, как двигатели и контракты (владелец 15.09.2026).


 *


 * Вкладок по видам работ больше нет: они разрезали экран на копии одного и того же списка,


 * каждая со своим тулбаром, своими ступенями и своей раскладкой колонок, — а отобрать одно


 * значение умеет обычная ступень фильтра. Вид работы стал колонкой и ступенью.


 *


 * «Вид работ» — то, что раньше называлось узлом: укладка вала в картер, сборка, обкатка.


 * Слово сменилось по слову владельца: узлом в программе зовётся сборочная единица


 * (`warehouse.ts`, «№ узла сборки» в дефектовке), и два значения одного слова путали.


 *


 * Строки живут записями истории ремонта (`operations`, см. `workSheetService`), справочник


 * видов работ — серверный REST.


 *


 * Сводка read-only (план unified-repair-stages, шаг 7→8): заполнение — только в карточке


 * двигателя, щелчок по строке открывает карточку этапа (там же удаление и поля вида).


 * Инлайн-редактор списка снят в шаге 8 — заполнение только через карточку этапа.


 */





type Column = ColumnDescriptor & {


  kind?: ListColumnKind;


  render: (r: WorkSheetRow) => React.ReactNode;


  sortValue?: (r: WorkSheetRow) => string | number;


  printValue?: (r: WorkSheetRow) => string;


};





type ListUiState = {
  query: string;
  facets: FacetSelection;
  facetFields: string[];
  sortKey: string;
  sortDir: 'asc' | 'desc';
  /** Группировка списка (B6): те же разрезы, что в отчёте «Этапы работ». */
  groupBy: WorkSheetListGroupBy;
};

type WorkSheetListGroupBy =
  | 'type'
  | 'contract'
  | 'workshop'
  | 'customer'
  | 'customer_type'
  | 'kind'
  | 'customer_kind'
  | 'none';

const WORK_SHEET_LIST_GROUP_BY_LABELS: Record<WorkSheetListGroupBy, string> = {
  type: 'По виду работ',
  contract: 'По договору',
  workshop: 'По цеху',
  customer: 'По заказчику',
  customer_type: 'Заказчик → вид работ',
  // Вид двигателя (ГОЗ / гражданка) — раздел группировки (промт КАРМАНА #163): владелец
  // просил «разделение на военные и гражданские». Вид садится НИЖЕ заказчика — заказчика он
  // не вытесняет.
  kind: 'По виду',
  customer_kind: 'Заказчик → вид',
  none: 'Без группировки',
};

function groupText(v: unknown): string {
  return String(v ?? '').trim();
}




const YEAR_MS = 365 * 24 * 60 * 60 * 1000;





/** Ступень вида работ: по ней же берётся предвыбор для нового этапа работ. */


const TYPE_FACET_ID = 'type';





// Огрызок uuid здесь стоял как «хоть как-то опознать строку» — ровно то, что запрещает


// `humanLabels`: идентификатор не заменяет подпись, а притворяется ею. Двигатель без номера


// называется так же, как в отчётах.


function engineLabel(r: WorkSheetRow): string {


  return r.engineNumber || HUMAN_LABEL_NO_NUMBER;


}





/**
 * Подпись вида работ в списке — без суффикса «· проход N»: возврат с 19.10.2026 живёт своей
 * колонкой (галочка + номер), и вид работ должен читаться как вид работ. Раньше отличие,
 * ради которого заведён гейт дублей, приклеивалось к названию и мешало сортировке/поиску.
 */
function typeCellLabel(r: WorkSheetRow): string {
  return r.typeName;
}




/**


 * Имя цеха: справочник → снимок в строке → прочерк. Справочник спрашивается первым (там имя


 * свежее), снимок выручает, когда справочника нет — прав `masterdata.view` не выдали, клиент


 * офлайн, цех деактивирован (`activeOnly: true` не отдаёт его и онлайн). Uuid не показывается


 * никогда: строку он не опознаёт, а читается как испорченные данные.


 */


function workshopLabel(r: WorkSheetRow, fromDirectory: (id: string) => string): string {


  if (!r.workshopId) return '';


  return fromDirectory(r.workshopId) || r.workshopName || HUMAN_LABEL_DASH;


}





export function WorkSheetsPage(props: {
  canManageTypes: boolean;
  canManageStageTemplates: boolean;
  /**
   * Каталог двигателей — источник признака утиля для розовой пометки строки этапа.
   * Само правило считается в списке двигателей; здесь берём готовый признак, чтобы
   * «утиль» в этапах ремонта и в списке двигателей означал одно и то же.
   */
  engines: EngineListItem[];
  /** Открыть карточку этапа работ. */
  onOpenSheet: (id: string, opts?: { isNew?: boolean; typeCode?: string | null; title?: string }) => void;
  /** Открыть карточку двигателя строки (номер в колонке + щелчок по строке-шаблону). */
  onOpenEngine?: (id: string) => void;
  /** Справочник цехов нужен и карточке — грузим один раз здесь и отдаём наверх. */
  onWorkshopsLoaded?: (rows: WorkshopOption[]) => void;
  /**
   * Открыть отчёт-список «Сейчас на заводе» (P9 19.10.2026): вопрос «где двигатель сейчас»
   * продолжает список этапов, а не живёт отдельной дверью. Колбэка нет — кнопки нет.
   */
  onOpenNowAtPlant?: () => void;
}) {
  const [types, setTypes] = useState<WorkSheetType[]>([]);


  const [typesSource, setTypesSource] = useState<WorkSheetTypesSource>('server');


  const [rows, setRows] = useState<WorkSheetRow[]>([]);


  const [truncated, setTruncated] = useState(false);


  const [status, setStatus] = useState('');


  const [allTime, setAllTime] = useState(false);


  const [workshops, setWorkshops] = useState<WorkshopOption[]>([]);
  const [stageMapOpen, setStageMapOpen] = useState(false);
  const [bulkAddOpen, setBulkAddOpen] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  // Диалог добавления этапа закрывает список собой: обновлять его после каждой
  // записи — работа в никуда (весь парк строк, синхронно в main). Копим и обновляем
  // один раз на закрытии диалога.
  const bulkRefreshPendingRef = useRef(false);





  const { state: ui, patchState } = useListUiState<ListUiState>('list:workSheets:ui', {
    query: '',
    facets: {},
    facetFields: [],
    sortKey: 'at',
    sortDir: 'desc',
    groupBy: 'none',
  });




  const refreshTypes = useCallback(async () => {


    const res = await loadWorkSheetTypes();


    setTypes(res.rows);


    setTypesSource(res.source);


  }, []);





  const refreshRows = useCallback(async () => {


    try {


      const res = await window.matrica.workSheets.rows.list({ sinceMs: allTime ? null : Date.now() - YEAR_MS });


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


  }, [allTime]);





  const refresh = useCallback(async () => {


    await Promise.all([refreshTypes(), refreshRows()]);


  }, [refreshTypes, refreshRows]);





  useEffect(() => {


    void refresh();


  }, [refresh]);


  // Пока открыт модальный диалог добавления этапа, живое обновление списка молчит:
  // список всё равно закрыт диалогом, а перерисовка тысяч строк — та самая тяжесть,
  // что читается оператором как «программа зависла» (владелец 19.10.2026).
  useLiveDataRefresh(refreshRows, { enabled: !bulkAddOpen, domains: ['workSheets'] });





  // Цеха — подписи для колонки и карточки; прав на справочник может не быть — тогда снимок строки.


  const onWorkshopsLoaded = props.onWorkshopsLoaded;


  useEffect(() => {


    void (async () => {


      try {


        const r = await window.matrica.workshops.list({ activeOnly: true });


        if (r.ok) {


          const rows = r.rows.map((w) => ({ id: String(w.id), label: String(w.name || w.code) }));


          setWorkshops(rows);


          onWorkshopsLoaded?.(rows);


        }


      } catch {


        /* без справочника цехов возьмём снимок имени из самой строки */


      }


    })();


  }, [onWorkshopsLoaded]);





  const workshopFromDirectory = useCallback((id: string) => workshops.find((w) => w.id === id)?.label ?? '', [workshops]);

  // Вид двигателя для строки этапа: берём из каталога двигателей, где он уже посчитан по
  // общему правилу (`resolveEngineKind`). Считать вид второй раз здесь нельзя — тогда у
  // наряда и у двигателя вид разошёлся бы (промт КАРМАНА #163).
  const kindByEngineId = useMemo(() => engineKindById(props.engines), [props.engines]);
  const kindOfRow = useCallback(
    (r: WorkSheetRow): ContractKind | null => kindByEngineId.get(String(r.engineId ?? '')) ?? null,
    [kindByEngineId],
  );





  /**


   * Вид работ для диалога видов: тот, что выбран в фильтре. Выбрано несколько — берём


   * первый отобранный; не выбрано ничего — решает диалог (первый вид).


   */


  const initialTypeCode = useMemo(() => {


    const selected = ui.facets?.[TYPE_FACET_ID];


    const first = Array.isArray(selected) ? selected.map((v) => String(v)).find(Boolean) : null;


    return first && types.some((t) => t.code === first) ? first : null;


  }, [ui.facets, types]);





  const openRow = (row: WorkSheetRow) =>


    props.onOpenSheet(row.id, { title: `${row.typeName}${row.engineNumber ? ` · ${row.engineNumber}` : ''}` });





  const openEngineOf = (row: WorkSheetRow) => {
    if (row.engineId && props.onOpenEngine) props.onOpenEngine(row.engineId);
  };

  const renderEngineCell = useCallback(
    (r: WorkSheetRow) => {
      const label = engineLabel(r);
      if (!r.engineId || !props.onOpenEngine) return label;
      const openEngine = props.onOpenEngine;
      const engineId = r.engineId;
      return (
        <button
          type="button"
          title="Открыть карточку двигателя"
          data-work-sheet-open-engine={engineId}
          onClick={(e) => {
            e.stopPropagation();
            openEngine(engineId);
          }}
          style={{ background: 'transparent', border: 0, padding: 0, color: 'var(--info)', cursor: 'pointer', font: 'inherit', textAlign: 'left' }}
        >
          {label}
        </button>
      );
    },
    [props.onOpenEngine],
  );

  const columns = useMemo<Column[]>(


    () => [


      { id: 'at', label: 'Дата', kind: 'date', render: (r) => formatMoscowDate(new Date(r.at)), sortValue: (r) => r.at, alwaysVisible: true },


      { id: 'type', label: 'Вид работ', kind: 'name', render: typeCellLabel, sortValue: (r) => r.typeName, alwaysVisible: true },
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


      { id: 'engine', label: 'Двигатель', kind: 'name', render: (r) => renderEngineCell(r), sortValue: (r) => engineLabel(r), alwaysVisible: true },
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


      { id: 'workshop', label: 'Цех', kind: 'name', render: (r) => workshopLabel(r, workshopFromDirectory), sortValue: (r) => workshopLabel(r, workshopFromDirectory) },

      {
        // Вид двигателя (ГОЗ / гражданка) — полноценный признак и в нарядах: отобрать
        // «военку» и «гражданку» по этапам работ нужно так же, как по двигателям
        // (промт КАРМАНА #163). На экране подпись короткая («Гражд.»), в печати — полная.
        id: 'kind',
        label: 'Вид',
        tabletLabel: 'Вид',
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


      // Поля вида работ — одной сводной колонкой: у каждого вида свой набор, и разворачивать


      // их в общем списке значило бы плодить пустые колонки. Сами поля — в строке этапа работ.


      { id: 'fields', label: 'Поля', kind: 'text', render: (r) => workSheetFieldsSummary(r.fields) },


      { id: 'performedBy', label: 'Кто', kind: 'name', render: (r) => r.performedBy, sortValue: (r) => r.performedBy },
      { id: 'note', label: 'Примечание', kind: 'text', render: (r) => r.note },
    ],
    [workshopFromDirectory, renderEngineCell, kindOfRow],
  );



  const columnLayout = useColumnLayout('list:workSheets:columns', columns.map((c) => c.id));


  const columnsById = useMemo(() => new Map(columns.map((c) => [c.id, c])), [columns]);


  const visibleColumns = useMemo(


    () => columnLayout.order.map((id) => columnsById.get(id)).filter((c): c is Column => Boolean(c) && columnLayout.isVisible(c!.id)),


    [columnLayout, columnsById],


  );





  // Ступени — общие плюс по колонке на каждый вид работ (`f:<code>`, как в отчёте
  // «Этапы ремонта»): «покажи дефектовки с таким-то дефектом» спрашивают и здесь, а поле
  // чужого вида просто не даёт значений. Движковой ступени «проходил этап» здесь нет
  // с 12.10.2026 — отбор по истории только в списке двигателей.
  const stageTemplates = useRepairStageTemplateRefs();
  const fieldColumns = useMemo(() => unionWorkSheetColumns(types), [types]);
  const facets = useMemo(
    () => workSheetFacets(fieldColumns, { kindOf: kindOfRow }) as FacetDescriptor<WorkSheetRow>[],
    [fieldColumns, kindOfRow],
  );



  const { similar: searchSimilar, toggle: toggleSearchMode, reset: resetSearchMode } = useSearchMode({ query: ui.query });
  const deep = useListDeepFilter(


    rows,


    (r) => r.id,


    (r) =>


      [engineLabel(r), r.engineBrand, r.internalNumber, r.typeName, r.customerName, r.contractNumber, r.note, r.performedBy, r.engineIsReclamation ? 'рекламация' : '', r.repeatPass >= 2 ? `возврат проход ${r.repeatPass}` : '', r.repeatReason, workSheetFieldsSummary(r.fields)].join(' '),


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

  // Группировка списка (B6): те же разрезы, что в отчёте «Этапы работ».
  const groupLevels = useMemo<GroupLevel<WorkSheetRow>[]>(() => {
    const byLabel = (keyOf: (r: WorkSheetRow) => string, labelOf: (r: WorkSheetRow) => string, empty: string): GroupLevel<WorkSheetRow> => ({
      keyOf: (r) => {
        const label = groupText(labelOf(r));
        return { key: groupText(keyOf(r)) || `name:${label.toLowerCase()}` || 'none', label: label || empty };
      },
    });
    const byType = byLabel((r) => r.typeCode, (r) => r.typeName, 'Без вида работ');
    const byContract = byLabel((r) => r.contractNumber, (r) => r.contractShortLabel || r.contractNumber, 'Без договора');
    const byWorkshop = byLabel((r) => r.workshopId, (r) => workshopLabel(r, workshopFromDirectory), 'Без цеха');
    const byCustomer = byLabel((r) => r.customerName, (r) => r.customerName, 'Без заказчика');
    // Группа «Вид» — тем же ключом, что и сортировка по виду: ГОЗ → гражданский → вид не
    // задан, и в каждой группе видно число строк (промт КАРМАНА #163).
    const byKind: GroupLevel<WorkSheetRow> = { keyOf: (r) => engineKindGroupKey(kindOfRow(r)) };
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
      default:
        return [];
    }
  }, [ui.groupBy, workshopFromDirectory, kindOfRow]);
  const groupedItems = useMemo(() => flattenGrouped(sorted, groupLevels), [sorted, groupLevels]);

  // Подпись группы для печати: путь заголовков над строкой, как на экране.
  const groupLabelByRow = useMemo(() => {
    const map = new Map<string, string>();
    const path: string[] = [];
    for (const it of groupedItems) {
      if (it.kind === 'group') {
        path.length = it.depth;
        path[it.depth] = it.label;
      } else map.set(it.row.id, path.join(' › '));
    }
    return map;
  }, [groupedItems]);





  const toggleSort = (id: string) =>


    patchState(ui.sortKey === id ? { sortDir: ui.sortDir === 'asc' ? 'desc' : 'asc' } : { sortKey: id, sortDir: id === 'at' ? 'desc' : 'asc' });





  const thStyle: React.CSSProperties = { textAlign: 'left', borderBottom: '1px solid rgba(255,255,255,0.25)', padding: 8, position: 'sticky', top: 0, zIndex: 2 };


  const header = (
    <thead>
      <tr style={{ background: 'linear-gradient(135deg, #1d4ed8 0%, #7c3aed 120%)', color: '#fff' }}>
        <RowNumberHeaderCell style={thStyle} />


        {visibleColumns.map((col) => (


          <th
            key={col.id}
            {...listHeaderKindProps(col.kind, col.label)}
            {...manualWidthAttr(columnLayout.widthOf(col.id))}
            style={{ ...manualThAnchor(), ...thStyle, cursor: col.sortValue ? 'pointer' : 'default', ...manualWidth(columnLayout.widthOf(col.id)) }}
            onClick={col.sortValue ? () => toggleSort(col.id) : undefined}
          >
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



  const cells = (r: WorkSheetRow) => (


    <>


      {visibleColumns.map((col) => (
        // `data-col-id` — чтобы щелчок по ячейке ставил курсор в ту же колонку в редакторе.
        <td key={col.id} data-col-id={col.id} {...listCellKindProps(col.kind)} style={{ borderBottom: '1px solid #f3f4f6', padding: 8 }}>
          {col.render(r)}
        </td>
      ))}
      <td className="list-col-filler" aria-hidden="true" style={{ borderBottom: '1px solid #f3f4f6' }} />


    </>


  );


  // Каждая строка кликабельна: строка работ открывает свою карточку (правка, удаление,
  // смена даты), а строка шаблонного этапа из карточки двигателя (origin 'stage') и этап,
  // выведенный из акта (origin 'act'), своей карточки не имеют — их щелчок ведёт в карточку
  // двигателя (решение владельца: обе ссылки из списка, номер — тоже ссылка, чтобы не целиться).
  // Розовая пометка утиля: признак берём из каталога двигателей (одно правило на всю
  // программу), а не считаем заново по меткам карточки.
  const scrapFlags = useMemo(() => engineScrapFlagsById(props.engines), [props.engines]);

  const rowProps = (r: WorkSheetRow): VirtualTableRowProps => {
    const scrapStyle = engineScrapRowStyle(engineScrapById(scrapFlags, r.engineId));
    if (r.origin === 'stage' || r.origin === 'act') {
      return r.engineId && props.onOpenEngine
        ? {
            onClick: () => void openEngineOf(r),
            title: 'Открыть карточку двигателя',
            style: { cursor: 'pointer', ...scrapStyle },
            'data-work-sheet-row': r.id,
          }
        : {
            title:
              r.origin === 'act'
                ? 'Этап из акта — открывается в карточке'
                : 'Этап из карточки двигателя — открывается в карточке',
            style: { ...scrapStyle },
            'data-work-sheet-row': r.id,
          };
    }
    return {
      onClick: () => void openRow(r),
      title: 'Открыть карточку этапа работ',
      style: { cursor: 'pointer', ...scrapStyle },
      'data-work-sheet-row': r.id,
    };
  };






  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }} data-work-sheets-page>
      <div className="ui-muted" style={{ fontSize: 12, padding: '2px 8px' }}>
        Сводка для просмотра и печати — этапы отмечаются в карточке двигателя (вкладка «История ремонта»)
      </div>
      <PageToolbar layoutId="toolbar:list:workSheets:ui">
        <Button key="bulk-add" onClick={() => setBulkAddOpen(true)} title="Добавить этап на несколько двигателей сразу" data-bulk-stage-add-open>
          Добавить этап
        </Button>
        {/* Нейросеть в разделе (промт КАРМАНА #176, разрез 4): открывает тот же чат
            «ИИваныча» с вопросом, в котором едет контекст раздела «Этапы ремонта». */}
        <AiSectionButton key="ai" section="work_sheets" />
        <ToolbarPin key="search" keep>
          <ToolbarSearchField value={ui.query} onChange={(v) => patchState({ query: v })} placeholder="Поиск по этапам работ…" />
        </ToolbarPin>
        {/* «Похожие» — рядом с поиском (промт КАРМАНА #281): на заводе режим совпадения
            нужен постоянно, а стоял далеко от кнопки «искать везде». */}
        <ToolbarPin key="similar">
          <SearchModeToggle similar={searchSimilar} onToggle={toggleSearchMode} />
        </ToolbarPin>
        {/* Панель фильтров открывается и сворачивается этой кнопкой (владелец 25.11.2026,
            промт КАРМАНА #151). */}
        <ToolbarPin key="filters">
          <FacetPanelToggle usageKey="list:workSheets:ui" />
        </ToolbarPin>
        {/* Быстрый доступ к отбору по виду (промт КАРМАНА #163): панель фильтров свёрнута
            за кнопку, и до ступени «Вид» в ней ещё надо дотянуться. */}
        <ToolbarPin key="kind-quick">
          <KindQuickFilter
            facets={facets}
            rows={deep.filtered}
            selection={ui.facets as FacetSelection}
            onChangeSelection={(next) => patchState({ facets: next })}
          />
        </ToolbarPin>
        <ToolbarPin key="qr">
          <EngineQrScanButton onEngineNumber={(n) => patchState({ query: n })} />
        </ToolbarPin>


        <ToolbarPin key="group-by">
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
            <select value={ui.groupBy} onChange={(e) => patchState({ groupBy: e.target.value as WorkSheetListGroupBy })} title="Группировать" data-work-sheets-group-by>
              {(Object.keys(WORK_SHEET_LIST_GROUP_BY_LABELS) as WorkSheetListGroupBy[]).map((k) => (
                <option key={k} value={k}>
                  {WORK_SHEET_LIST_GROUP_BY_LABELS[k]}
                </option>
              ))}
            </select>
          </label>
        </ToolbarPin>



        {(props.canManageTypes || props.canManageStageTemplates) && (
          <Button key="stage-map" variant="ghost" onClick={() => setStageMapOpen(true)} title="Карта этапов: этапы ремонта (названия, порядок) и этапы работ (цеха, колонки)" data-stage-map-open>
            Карта этапов
          </Button>
        )}
        {props.onOpenNowAtPlant && (
          <Button
            key="now-at-plant"
            variant="ghost"
            onClick={props.onOpenNowAtPlant}
            title="Отчёт-список «Сейчас на заводе»: где каждый двигатель сейчас"
            data-now-at-plant-open
          >
            Сейчас на заводе
          </Button>
        )}
        <Button key="period" variant="ghost" onClick={() => setAllTime((v) => !v)} title="По умолчанию показаны этапы работ с датой за последний год">


          {allTime ? 'За год' : 'За всё время'}


        </Button>


        {!isAndroidPlatform() && (


          <Button key="print" variant="ghost" data-list-print onClick={() => setPrintOpen(true)} title="Печать текущего списка (по фильтру) с выбором полей">


            Печать списка


          </Button>


        )}


        <ListExportButtons
          key="export"
          title="Этапы ремонта"
          columns={buildListPrintColumns(columns)}
          visibleColumnIds={visibleColumns.map((c) => c.id)}
          rows={sorted}
          selectedRows={[]}
          storageKey="list:workSheets:printFields"
          filtersSummary={describeFacetSelectionForRows(facets, rows, ui.facets as FacetSelection, {
            search: ui.query,
            period: allTime ? 'всё время' : 'за последний год',
            grouping: ui.groupBy === 'none' ? '' : WORK_SHEET_LIST_GROUP_BY_LABELS[ui.groupBy],
          })}
        />
        <Button key="refresh" variant="ghost" onClick={() => void refresh()}>


          Обновить


        </Button>


      </PageToolbar>





      {truncated ? (


        <div className="ui-muted" style={{ fontSize: 12 }} data-work-sheet-truncated>


          Показаны не все этапы работ: выборка упёрлась в потолок. Счётчик «Всего» считает загруженное, а не всё, что есть, —


          сузьте период кнопкой «За год».


        </div>


      ) : null}


      {typesSource === 'cache' ? (


        <div className="ui-muted" style={{ fontSize: 12 }}>Список видов работ взят из кэша — сервер недоступен, набор может быть устаревшим.</div>


      ) : null}


      {typesSource === 'none' ? (


        <div className="ui-muted" style={{ fontSize: 12 }} data-work-sheet-types-unavailable>


          Справочник видов работ недоступен: сервер не ответил, а на этом устройстве он ещё ни разу не загружался. Этапы работ ниже


          читаются как есть — они несут свои поля с собой; завести новый этап работ можно будет, когда появится связь.


        </div>


      ) : null}


      {status ? <div style={{ color: status.startsWith('Ошибка') ? 'var(--danger)' : 'var(--subtle)' }}>{status}</div> : null}





      <div style={{ marginTop: 8, flex: '0 0 auto' }}>


        <FacetFilter<WorkSheetRow>


          facets={facets}


          rows={deep.filtered}


          selection={ui.facets}


          fields={ui.facetFields}
          usageKey="list:workSheets:ui"

          onChangeSelection={(next) => patchState({ facets: next })}


          onChangeFields={(next) => patchState({ facetFields: next })}


          onReset={() => {
            resetSearchMode();
            patchState({ facets: {}, facetFields: [] });
          }}


        />


      </div>





      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'nowrap' }}>
        <ListCount total={rows.length} shown={sorted.length} style={{ marginTop: 6, flex: '0 0 auto' }} />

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
          count={groupedItems.length}
          header={header}
          renderCells={(i) => {
            const it = groupedItems[i];
            if (!it) return null;
            if (it.kind === 'group') {
              return (
                <td colSpan={visibleColumns.length + 1} style={{ borderBottom: '1px solid #f3f4f6', padding: 8, fontWeight: 600, background: it.depth === 0 ? '#eef2ff' : '#f8fafc' }} data-work-sheet-group={it.key} data-work-sheet-group-depth={it.depth}>
                  <span style={{ display: 'inline-block', paddingLeft: it.depth * 18 }}>
                    {it.depth > 0 ? '↳ ' : ''}
                    {it.label} <span className="ui-muted" style={{ fontWeight: 400 }}>· {it.count}</span>
                  </span>
                </td>
              );
            }
            return cells(it.row);
          }}
          getRowKey={(i) => {
            const it = groupedItems[i];
            if (!it) return `gap:${i}`;
            return it.kind === 'group' ? `g:${it.key}` : it.row.id;
          }}
          getRowProps={(i) => {
            const it = groupedItems[i];
            if (!it) return {};
            return it.kind === 'group' ? { 'data-work-sheet-group': it.key } : rowProps(it.row);
          }}
          // Номера сквозные по строкам данных: заголовки групп получают пустую ячейку.
          rowNumberOf={(i) => {
            const it = groupedItems[i];
            if (!it || it.kind === 'group') return null;
            return it.number;
          }}
          colCount={Math.max(1, visibleColumns.length) + 1}
          rowNumbers
          estimateSize={40}
          emptyState={rows.length === 0 ? 'Этапов работ пока нет' : searchModeEmptyText(searchSimilar, ui.query, 'Ничего не найдено')}
          columnWidths={visibleColumns.map((c) => ({ id: c.id, width: columnLayout.widthOf(c.id) }))}
        />
      </div>





      {/* Диалоги — ВНЕ тулбара: внутри они уехали бы в меню переполнения вместе с кнопкой. */}


      {printOpen ? (


        <ListPrintDialog


          title="Этапы ремонта"


          columns={buildListPrintColumns(columns)}


          visibleColumnIds={visibleColumns.map((c) => c.id)}


          rows={sorted}
          selectedRows={[]}
          storageKey="list:workSheets:printFields"
          rowGroupLabel={(r) => groupLabelByRow.get(r.id) || null}
          rowBackground={(r) => engineScrapRowBackgroundPrint(engineScrapById(scrapFlags, r.engineId))}
          filtersSummary={describeFacetSelectionForRows(facets, rows, ui.facets as FacetSelection, {
            search: ui.query,
            period: allTime ? 'всё время' : 'за последний год',
            grouping: ui.groupBy === 'none' ? '' : WORK_SHEET_LIST_GROUP_BY_LABELS[ui.groupBy],
          })}
          onClose={() => setPrintOpen(false)}

        />


      ) : null}





      {stageMapOpen ? (
        <StageMapDialog
          canManageTypes={props.canManageTypes}
          canManageStageTemplates={props.canManageStageTemplates}
          types={types}
          initialTypeCode={initialTypeCode}
          workshops={workshops}
          onTypesChanged={async () => {
            await refreshTypes();
          }}
          onClose={() => setStageMapOpen(false)}
        />
      ) : null}

      {bulkAddOpen ? (
        // Та же дверь, что «Добавить этап ремонта» в карточке двигателя: список этапов —
        // реестр (одни имена в обеих точках). Виды работ ввод этапов не определяют.
        <BulkStageAddDialog
          templates={stageTemplates.filter((t) => t.archivedAt == null).map((t) => ({ code: t.code, name: t.name }))}
          workshops={workshops}
          onClose={() => {
            setBulkAddOpen(false);
            if (bulkRefreshPendingRef.current) {
              bulkRefreshPendingRef.current = false;
              void refreshRows();
            }
          }}
          onAdded={() => {
            bulkRefreshPendingRef.current = true;
          }}
        />
      ) : null}
    </div>


  );


}


