import React, { useEffect, useMemo, useState } from 'react';

import {
  ENGINE_FACETS,
  ENGINE_LIST_GROUP_BY_LABELS,
  ENGINE_LIST_TEMPLATE_ALL_NAME,
  ENGINE_LIST_TEMPLATE_MODE_ALL,
  ENGINE_LIST_TEMPLATE_MODE_AT_PLANT,
  LIST_NUMBER_COLUMN_IDS,
  LIST_NUMBER_COLUMN_LABELS,
  PRODUCT_CARD_TYPE_LABELS,
  PRODUCT_CARD_TYPES,
  applyEngineFacets,
  applyEngineListTemplatePayload,
  buildEngineListTemplatePayload,
  currentPassRows,
  describeFacetSelectionForRows,
  engineFacetIsActive,
  engineStageFacetOptions,
  ENGINE_KIND_SOURCE_LABELS,
  CONTRACT_KIND_LABELS,
  facetDateBound,
  facetRangeOf,
  isEngineAtPlant,
  productCardTypeOf,
  productCardNumberSortKey,
  parseProductCardNumber,
  productTypeSelectionHasOnlyEngine,
  productTypeSelectionHasOnlyNonEngine,
  isFactoryStageActive,
  migrateEngineListFacetSelection,
  retargetStageSelection,
  sanitizeEngineFacetSelection,
  stripStageDateWhenWhereNow,
  classifyEngineContractBinding,
  engineBindingLabel,
  shortContractDigits,
  engineInternalNumberSortKey,
  engineRmzNumberSortKey,
  engineListGroupLevels,
  engineKindRank,
  engineKindShortLabel,
  formatEngineRmzNumber,
  engineScrapDate,
  engineStatusDate,
  flattenGrouped,
  repairStageRank,
  arrivalPlacementLabel,
  formatEngineInternalNumber,
  formatEngineReservationUntil,
  engineScrapRowBackgroundPrint,
  engineScrapRowStyle,
  searchFieldOptionsForRows,
  type FacetSelection,
} from '@matricarmz/shared';
import type { EngineFacetId, EngineFacetSelection, EngineListItem, EngineListGroupBy } from '@matricarmz/shared';
import { PermissionCode, canWriteRepairHistory, productionProgramEngineStage, productionProgramStageOptions } from '@matricarmz/shared';
import {
  ProductionProgramStageDialog,
  type ProductionProgramStageSubmitArgs,
  type ProductionProgramStageSubmitResult,
} from '../components/ProductionProgramStageDialog.js';

import { EngineFacetFilter } from '../components/EngineFacetFilter.js';
import { FacetPanelToggle } from '../components/FacetPanelToggle.js';
import { EngineQrScanButton } from '../components/EngineQrScanButton.js';
import { searchModeOf } from '../components/SearchModeToggle.js';
import { SEARCH_MODE_HINT, searchModeEmptyText } from '../components/SearchModeHint.js';
import { useSearchMode } from '../hooks/useSearchMode.js';
import { Button } from '../components/Button.js';
import { Input } from '../components/Input.js';
import { LabelPrintDialog } from '../components/LabelPrintDialog.js';
import { EngineTagPrintDialog, type EngineTagInitial } from '../components/EngineTagPrintDialog.js';
import { ProductionProgramAddEnginesDialog } from '../components/ProductionProgramAddEnginesDialog.js';
import { useTagPrintQueue } from '../hooks/useTagPrintQueue.js';
import { ListColumnHeaderCell, type ColumnDescriptor } from '../components/ListColumnHeader.js';
import { PageToolbar, ToolbarPin } from '../components/PageToolbar.js';
// Кнопка «ИИваныч» в разделе — одна на всю программу (промт КАРМАНА #176, разрез 4).
import { AiSectionButton } from '../ai/AiSectionButton.js';
import { ToolbarSearchField } from '../components/ToolbarSearchField.js';
import { ListRowThumbs } from '../components/ListRowThumbs.js';
import { SearchMatchBadge } from '../components/SearchMatchBadge.js';
import { useListDeepFilter } from '../hooks/useListDeepFilter.js';
import { useSearchField } from '../hooks/useSearchField.js';
import { TwoColumnList } from '../components/TwoColumnList.js';
import { VirtualTable, type VirtualTableRowProps } from '../components/VirtualTable.js';
import { useColumnLayout } from '../hooks/useColumnLayout.js';
import { listCellKindProps, type ListColumnKind } from '../utils/listColumnKinds.js';
import {
  buildListPrintItemsText,
  buildListPrintTableHtml,
  filterPrintItemsBySelection,
  type ListPrintNumberColumns,
} from '../utils/listPrintTable.js';
import { openPrintPreview } from '../utils/printPreview.js';
import { handleScrapStageResult } from '../utils/scrapStageGate.js';
import { useListUiState, usePersistedScrollTop } from '../hooks/useListBehavior.js';
import { useListFilterTemplates } from '../hooks/useListFilterTemplates.js';
import { useListHeaderState } from '../hooks/listHeaderStore.js';
import { useWorkSheetTypeRefs } from '../hooks/useWorkSheetTypeRefs.js';
import { resolveWorkshopName, useWorkshopNames } from '../hooks/useWorkshopNames.js';
import { useRepairStageTemplateRefs } from '../hooks/useRepairStageTemplateRefs.js';
import { useWindowWidth } from '../hooks/useWindowWidth.js';
import { useListColumnsMode } from '../hooks/useListColumnsMode.js';
import { formatMoscowDate, formatMoscowDateTime, parseIsoDateToMs } from '../utils/dateUtils.js';
import { useListSelection } from '../hooks/useListSelection.js';
import { useListBehaviorSettings } from '../hooks/useListBehaviorSettings.js';
import { ListLassoLayer } from '../components/ListLassoLayer.js';
import { buildListContextMenuItems, listCopyAction, listPrintAction, type ListActionDeclaration } from '../utils/listContextActions.js';
import { ListContextMenu, type ListContextMenuItem } from '../components/ListContextMenu.js';
import { resolveMenuRows } from '../utils/listContextActions.js';
import { ListExportButtons } from '../components/ListExportButtons.js';
import { ListPrintDialog } from '../components/ListPrintDialog.js';
import { EngineBulkIntakeDialog } from '../components/EngineBulkIntakeDialog.js';
import { ProductIntakeDialog } from '../components/ProductIntakeDialog.js';
import { buildListPrintColumns } from '../utils/listPrintColumns.js';
import { isAndroidPlatform, tabletColumnLabel } from '../platform.js';
import { ContractShortNumberText } from '../components/ContractShortNumberText.js';
import { RowNumberCell, RowNumberHeaderCell } from '../components/RowNumberCell.js';


type EngineRow = EngineListItem & {
  attachmentPreviews?: Array<{ id: string; name: string; mime: string | null }>;
};

// Колонка «Привязка» (вынесена из номера двигателя): 🟢 договор · 🟢🟢 ДС · 🔴 не привязан.
// ДС подразумевает договор → два зелёных. Бесхозный двигатель = красный (надо привязать).
const BINDING_GREEN = '#16a34a';
const BINDING_RED = '#dc2626';
// Синяя точка «рекламационный» — рядом с точками привязки (план reclamation-mvp-2026-07 Ф1).
const RECLAMATION_BLUE = '#2563eb';

function bindingDot(color: string): React.ReactNode {
  return (
    <span style={{ display: 'inline-block', width: 9, height: 9, borderRadius: '50%', background: color, flex: '0 0 auto' }} />
  );
}

// Ранг для сортировки по привязке: договор → ДС → не привязан.
function bindingRank(e: EngineListItem): number {
  switch (classifyEngineContractBinding(e)) {
    case 'contract':
      return 0;
    case 'addon':
      return 1;
    default:
      return 2;
  }
}

function renderBindingCell(e: EngineListItem): React.ReactNode {
  const status = classifyEngineContractBinding(e);
  // Точки привязки — первыми, синяя рекламационная — добавляется в конец
  // (не меняет семантику bindingRank).
  const recl = e.isReclamation ? bindingDot(RECLAMATION_BLUE) : null;
  const wrap = (dots: React.ReactNode, label: string, title: string) => (
    <span
      title={e.isReclamation ? `${title} · Рекламация` : title}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}
    >
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
        {dots}
        {recl}
      </span>
      {label ? <span>{label}</span> : null}
    </span>
  );
  // Подпись привязки — рабочий номер договора («239», «239/2»), а не слово «договор»
  // (владелец 12.11.2026). `contractName` у договора — это ЕГО НОМЕР: своей подписи у
  // сущности «договор» нет, берётся атрибут `number`. Непривязанный двигатель остаётся
  // пустым: в ячейке только красный кружок — «нет ни договора, ни ДС».
  const label = engineBindingLabel({
    contractId: e.contractId,
    contractNumber: e.contractName,
    contractSectionNumber: e.contractSectionNumber,
  });
  if (status === 'none') {
    return wrap(bindingDot(BINDING_RED), label, 'Двигатель не привязан к контракту');
  }
  const contractTitle = e.contractName ? `Договор: ${e.contractName}` : 'Привязан к договору';
  if (status === 'contract') {
    return wrap(bindingDot(BINDING_GREEN), label, contractTitle);
  }
  const section = String(e.contractSectionNumber ?? 'ДС').trim() || 'ДС';
  return wrap(
    <>
      {bindingDot(BINDING_GREEN)}
      {bindingDot(BINDING_GREEN)}
    </>,
    label,
    `${contractTitle} · ${section}`,
  );
}

// Текстовая метка привязки — для печати списка (в таблице те же состояния рисуются точками).
// Короткий рабочий номер договора, а не слово «договор» (владелец 13.11.2026) — и тот же
// правило, что на экране: `engineBindingLabel`, чтобы печать и список называли договор одинаково.
function bindingTextLabel(e: EngineListItem): string {
  if (classifyEngineContractBinding(e) === 'none') return 'Не привязан';
  return engineBindingLabel({
    contractId: e.contractId,
    contractNumber: e.contractName,
    contractSectionNumber: e.contractSectionNumber,
  });
}

/**
 * Порядок вида экземпляра в списке (нитка «карточка продукции», Э4).
 *
 * По доменному правилу `PRODUCT_CARD_TYPES` (двигатель → изделие → деталь), а не
 * по алфавиту. ПУСТОЕ значение — это двигатель (правило домена `productCard.ts`),
 * поэтому «Двигатель» и пустое значение не должны разъезжаться по разным
 * местам списка.
 */
function productTypeRank(e: EngineListItem): number {
  const type = productCardTypeOf({ productType: e.productType });
  const idx = PRODUCT_CARD_TYPES.indexOf(type);
  return idx < 0 ? 0 : idx;
}

export type EnginesPageUiState = {
  query: string;
  sortKey:
    | 'engineNumber'
    | 'internalNumber'
    /** Сквозной номер карточки `RMZ451` (10.2026). */
    | 'rmzNumber'
    | 'engineBrand'
    | 'customerName'
    | 'binding'
    | 'arrivalDate'
    | 'shippingDate'
    | 'repairStartedDate'
    | 'repairedDate'
    | 'scrapDate'
    | 'completenessAct'
    | 'reclamation'
    | 'engineStage'
    /** Вид двигателя (ГОЗ / гражданский) — владелец 18.11.2026. */
    | 'kind'
    /** Вид экземпляра карточки (двигатель / изделие / деталь) — Э4. */
    | 'productType'
    /** Наименование изделия (`product_name`) — Э5.2c. */
    | 'productName'
    /** Номер карточки изделия (`ИЗД…`) из реестра — Э5.2c. */
    | 'productNumber'
    /** Номер карточки изделия (`ИЗД12`) из реестра — Э5.2c. */
    | 'productNumber'
    /** Цех последнего события истории (13.10.2026). */
    | 'workshop'
    /** Дата прохождения выбранного в фильтре «История» этапа (12.10.2026). */
    | 'stageDate'
    | 'updatedAt';
  sortDir: 'asc' | 'desc';
  page: number;
  /** Легаси-тумблер превью: колонку теперь скрывают в шапке столбцов, поле больше не читается. */
  showPreviews?: boolean;
  onlyReclamation?: boolean;
  /** Фильтр «Акт комплектности»: yes = заполнен (начат), no = не заполнен. */
  completenessFilter?: 'all' | 'yes' | 'no';
  /** Фильтр по контрагенту (customerId); пусто = все. Легаси: переезжает в `facets.customer`. */
  customerFilter?: string;
  /** Ступенчатый фильтр: какие столбцы участвуют и что в них выбрано (пусто = все). */
  facetFields?: EngineFacetId[];
  facets?: EngineFacetSelection;
  /** Группировка списка (B6): те же разрезы, что в отчёте «Сейчас на заводе». */
  groupBy?: EngineListGroupBy;
  /**
   * Режим «Сейчас на заводе» (владелец 13.11.2026): в списке видны только двигатели,
   * которые сейчас на заводе, и считается ТЕКУЩИЙ заезд (этапы прошлого цикла и
   * сброшенные шагом назад не действуют). Тот же срез, что в отчёте «Сейчас на заводе».
   */
  atPlantOnly?: boolean;
};

/**
 * Разрезы группировки и их уровни живут в домене (`engineListGrouping.ts`): список читает
 * их оттуда, и сторож читает тот же список — иначе новый разрез можно добавить «только на
 * экран», и никто этого не заметит (промт КАРМАНА #164).
 */
export function createDefaultEnginesPageUiState(): EnginesPageUiState {
  return {
    query: '',
    sortKey: 'arrivalDate',
    sortDir: 'desc',
    page: 0,
  };
}

/**
 * Даты стадий (16.09), «Дата изменения» (владелец 19.10.2026: «дата внесения — убрать из
 * показа по умолчанию, оставить в настройках колонок») и «Привязка» (владелец 12.11.2026:
 * «выключить, чтобы не мешалась») — скрыты, пока оператор сам не включит их в «Колонках
 * списка». У тех, у кого колонка уже видна, умолчание применяется один раз — см.
 * `HIDE_ONCE` в `hooks/columnLayoutStore.ts`.
 */
const ENGINE_LIST_HIDDEN_BY_DEFAULT = ['repairStartedDate', 'repairedDate', 'scrapDate', 'stageDate', 'updatedAt', 'binding'];

/**
 * Колонки ДВИГАТЕЛЯ — у карточек изделий и деталей их нет (Э4.2).
 *
 * Марка двигателя и вид двигателя (ГОЗ/гражданский) у карточки изделия пустые:
 * изделие называется своим наименованием, а «ГОЗ/гражданский» — про двигатель.
 * Когда оператор отбирает в «Продукции» только изделия и детали, эти колонки
 * прячем — они были бы пустыми во всех строках.
 *
 * ВАЖНО: колонки убираются ТОЛЬКО из показа (шапка + тело), но НЕ из `allColumns`:
 * оттуда берётся `allColumnIds` для раскладки колонок, а `useColumnLayout` при
 * изменении набора id нормализует порядок и выкидывает неизвестные — оператор потерял
 * бы место своих колонок при возврате к смешанному списку.
 */
const ENGINE_ONLY_COLUMN_IDS = new Set(['engineBrand', 'kind']);

/**
 * Колонки ИЗДЕЛИЯ — у карточек двигателей их нет (Э5.2c, обратная сторона Э4.2).
 *
 * Наименование изделия (`product_name`) и номер карточки изделия (из реестра
 * `erp_product_card_numbers`) — сущность изделия, а не двигателя. Когда оператор отбирает
 * в «Продукции» только двигателей, эти колонки прячем — они были бы пустыми во всех строках.
 *
 * Как и ENGINE_ONLY_COLUMN_IDS: только из показа (шапка + тело), НЕ из `allColumns` —
 * иначе оператор потерял бы своё место в раскладке колонок.
 */
const PRODUCT_ONLY_COLUMN_IDS = new Set(['productName', 'productNumber']);

/**
 * Выбранный в фильтре этап — ровно один (или ни одного). Возвращает
 * КОД этапа (без префикса `stage:`/`stageNow:`); `'none'` («этапов нет») не код — колонка
 * молчит.
 *
 * Ступень одна — «Этапы и место» (промт КАРМАНА #277): «проходил когда-то» (`stage:<код>`)
 * и «СЕЙЧАС на этом этапе» (`stageNow:<код>`).
 */
export function selectedStageCodeFromSelection(selection: EngineFacetSelection): string | null {
  const values = selection?.stage;
  if (!Array.isArray(values) || values.length !== 1) return null;
  const [only] = values;
  if (typeof only !== 'string') return null;
  const code = only.startsWith('stageNow:')
    ? only.slice('stageNow:'.length).trim()
    : only.startsWith('stage:')
      ? only.slice('stage:'.length).trim()
      : '';
  return code || null;
}

/** Выбран ли в ступени «Этапы и место» вариант «СЕЙЧАС на этом этапе» (`stageNow:<код>`). */
export function selectedStageIsNow(selection: EngineFacetSelection): boolean {
  const values = selection?.stage;
  return Array.isArray(values) && values.length === 1 && typeof values[0] === 'string' && values[0].startsWith('stageNow:');
}

function toDateLabel(ms?: number | null) {
  if (!ms) return '';
  const dt = new Date(ms);
  return Number.isNaN(dt.getTime()) ? '' : formatMoscowDate(dt);
}

type DedupeEngine = {
  id: string;
  engineNumber: string;
  engineBrand: string;
  arrivalDate?: string;
  createdAt: number;
  opsCount: number;
};
type DedupeGroup = {
  kind: 'exact' | 'similar';
  engines: DedupeEngine[];
  /** Какие поля карточек различаются — «заполнено по-разному». */
  diffFields?: string[];
  /** Расстояние между номерами (для «похожих»): 1 — одна правка, 2 — две. */
  numberDistance?: number;
};

// "Поиск дублей двигателей" — full server-side scan of duplicate groups (exact by
// canonical number + near-miss similar) with operator-chosen survivor merge. Mirrors the
// warehouse nomenclature dedupe. Exact groups are also auto-merged by the periodic job;
// this surfaces the similar groups it can't safely touch and allows immediate manual merge.
function EngineDedupeModal(props: { onClose: () => void; onOpenEngine: (id: string) => void; onAfterMerge: () => void }) {
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [groups, setGroups] = React.useState<DedupeGroup[]>([]);
  const [total, setTotal] = React.useState(0);
  // Режим разбора (владелец 18.11.2026): «По номеру» — реальные дубли (номер
  // совпадает на 100%), «Похожие» — сильно похожие пары (карточки совпадают по
  // марке, заказчику и дате прихода, отличается номер). По умолчанию — «По
  // номеру»: это единственный режим, где «склеить» означает точно одно и то же.
  const [mode, setMode] = React.useState<'exact' | 'similar'>('exact');
  const [totalGroups, setTotalGroups] = React.useState(0);
  const [truncated, setTruncated] = React.useState(false);
  const [survivorByGroup, setSurvivorByGroup] = React.useState<Record<number, string>>({});
  const [losersByGroup, setLosersByGroup] = React.useState<Record<number, Record<string, boolean>>>({});
  const [busyGroup, setBusyGroup] = React.useState<number | null>(null);
  const [status, setStatus] = React.useState('');

  const analyze = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    setStatus('');
    const r = await window.matrica.engines.dedupeAnalyze({ mode });
    if (!r.ok) {
      setError(r.error);
      setGroups([]);
      setLoading(false);
      return;
    }
    setTotal(r.totalEngines);
    setGroups(r.groups);
    setTotalGroups(r.totalGroups ?? r.groups.length);
    setTruncated(r.truncated === true);
    const surv: Record<number, string> = {};
    const los: Record<number, Record<string, boolean>> = {};
    r.groups.forEach((g, i) => {
      surv[i] = g.engines[0]?.id ?? '';
      los[i] = {};
      g.engines.slice(1).forEach((e) => (los[i]![e.id] = true));
    });
    setSurvivorByGroup(surv);
    setLosersByGroup(los);
    setLoading(false);
  }, [mode]);
  React.useEffect(() => {
    void analyze();
  }, [analyze]);

  const setSurvivor = (gi: number, id: string) => {
    setSurvivorByGroup((p) => ({ ...p, [gi]: id }));
    setLosersByGroup((p) => ({ ...p, [gi]: { ...(p[gi] ?? {}), [id]: false } }));
  };
  const toggleLoser = (gi: number, id: string) =>
    setLosersByGroup((p) => ({ ...p, [gi]: { ...(p[gi] ?? {}), [id]: !p[gi]?.[id] } }));

  const doMerge = async (gi: number, group: DedupeGroup) => {
    const survivorId = survivorByGroup[gi];
    const loserIds = group.engines.map((e) => e.id).filter((id) => id !== survivorId && losersByGroup[gi]?.[id]);
    if (!survivorId || loserIds.length === 0) {
      setStatus('Выберите основной двигатель и хотя бы один дубль для склейки.');
      return;
    }
    const survNum = group.engines.find((e) => e.id === survivorId)?.engineNumber ?? survivorId;
    // В режиме «Похожие» это не одно и то же: показываем, чем карточки различаются,
    // чтобы оператор не склеил два разных двигателя (владелец 18.11.2026).
    const diffHint =
      group.kind === 'similar' && group.diffFields && group.diffFields.length > 0
        ? `\n\nРазличаются поля: ${group.diffFields.join(', ')}. Это ПОХОЖИЕ, а не точные дубли — сверьте номера по карточкам.`
        : '';
    if (
      !window.confirm(
        `Склеить ${loserIds.length} дубл(я/ей) в «${survNum}»?\n\nДубли будут помечены удалёнными, все их акты/операции перевешены на основной двигатель. Действие необратимо.${diffHint}`,
      )
    )
      return;
    setBusyGroup(gi);
    setStatus('');
    const r = await window.matrica.engines.dedupeMerge({ survivorId, loserIds });
    setBusyGroup(null);
    if (!r.ok) {
      setStatus(`Ошибка: ${r.error}`);
      return;
    }
    const ops = r.report.merged.reduce((s, m) => s + m.opsRepointed, 0);
    setStatus(`Готово: склеено ${r.report.merged.length}, актов перевешено ${ops}.`);
    props.onAfterMerge();
    void analyze();
  };

  return (
    <div
      onClick={props.onClose}
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 1000, display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: 24, overflow: 'auto' }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ background: 'var(--card-bg, #fff)', color: 'var(--text)', borderRadius: 12, width: 'min(900px, 96vw)', maxHeight: '90vh', display: 'flex', flexDirection: 'column', boxShadow: '0 10px 40px rgba(0,0,0,0.3)' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '14px 16px', borderBottom: '1px solid rgba(15,23,42,0.12)' }}>
          <div style={{ fontWeight: 700, fontSize: 16 }}>Поиск дублей двигателей</div>
          {/* Режим разбора (владелец 18.11.2026): «По номеру» — реальные дубли,
              «Похожие» — сильно похожие пары. Раньше режимов не было, и «похожие»
              клеились кластером: одна группа на 1478 РАЗНЫХ двигателей. */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, padding: 2, borderRadius: 8, background: 'rgba(15,23,42,0.06)' }} data-dedupe-mode-switch>
            {(['exact', 'similar'] as const).map((m) => (
              <Button
                key={m}
                variant={mode === m ? 'primary' : 'ghost'}
                onClick={() => setMode(m)}
                title={
                  m === 'exact'
                    ? 'Реальные дубли: номер двигателя совпадает на 100%'
                    : 'Сильно похожие: карточки совпадают по марке, заказчику и дате прихода, отличается номер (опечатка)'
                }
                data-dedupe-mode={m}
              >
                {m === 'exact' ? 'По номеру' : 'Похожие'}
              </Button>
            ))}
          </div>
          {/* Управляющие кнопки влево (владелец 24.11.2026, промт КАРМАНА #141):
              «Обновить»/«Закрыть» — сразу за переключателем режима, не у правого края. */}
          <Button variant="ghost" onClick={() => void analyze()} disabled={loading}>
            Обновить
          </Button>
          <Button variant="ghost" onClick={props.onClose}>
            Закрыть
          </Button>
        </div>
        <div style={{ padding: 16, overflow: 'auto' }}>
          {loading ? <div style={{ color: '#6b7280' }}>Сканирую двигатели…</div> : null}
          {error ? <div style={{ color: '#dc2626' }}>Ошибка: {error}</div> : null}
          {status ? <div style={{ marginBottom: 10, color: '#2563eb' }}>{status}</div> : null}
          {!loading && !error && groups.length === 0 ? (
            <div style={{ color: '#16a34a' }}>
              {mode === 'exact'
                ? `Дублей не найдено (просканировано ${total} двигателей). Точные дубли склеиваются автоматически — здесь только те, что ждут разбора.`
                : `Сильно похожих пар не найдено (просканировано ${total} двигателей). Похожими считаются пары с одинаковыми маркой, заказчиком и датой прихода, у которых отличается номер.`}
            </div>
          ) : null}
          {!loading && !error && groups.length > 0 ? (
            <div style={{ marginBottom: 10, color: '#6b7280', fontSize: 12 }}>
              {mode === 'exact'
                ? `Найдено реальных дублей (номер совпадает на 100%): ${totalGroups}.`
                : `Найдено сильно похожих пар: ${totalGroups}. Похожая пара — это одинаковые марка, заказчик и дата прихода, а отличается номер (опечатка) или одно поле заполнено иначе.`}
              {truncated ? ` Показаны не все — уточните поиск.` : ''}
            </div>
          ) : null}
          {groups.map((g, gi) => (
            <div key={gi} style={{ border: '1px solid rgba(15,23,42,0.14)', borderRadius: 10, padding: 12, marginBottom: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                <span
                  style={{ fontSize: 12, fontWeight: 600, padding: '2px 8px', borderRadius: 999, background: g.kind === 'exact' ? '#fee2e2' : '#fef3c7', color: g.kind === 'exact' ? '#b91c1c' : '#92400e' }}
                >
                  {g.kind === 'exact' ? 'Точные дубли' : 'Похожие'}
                </span>
                <span style={{ color: '#6b7280', fontSize: 12 }}>{g.engines.length} двигател(я/ей)</span>
              </div>
              {/* Расхождения по полям — отдельной строкой: оператор сразу видит, что
                  «заполнено по-разному» (и почему это вообще похоже). */}
              {g.diffFields && g.diffFields.length > 0 || g.numberDistance ? (
                <div style={{ color: '#92400e', fontSize: 12, marginBottom: 6 }}>
                  {g.diffFields && g.diffFields.length > 0 ? <>различаются: {g.diffFields.join(', ')}</> : null}
                  {g.diffFields && g.diffFields.length > 0 && g.numberDistance ? ' · ' : null}
                  {g.numberDistance ? <>в номере — правок: {g.numberDistance}</> : null}
                </div>
              ) : null}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {g.engines.map((e) => {
                  const isSurvivor = survivorByGroup[gi] === e.id;
                  return (
                    <div key={e.id} style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '4px 6px', borderRadius: 6, background: isSurvivor ? 'rgba(37,99,235,0.08)' : 'transparent' }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer', fontSize: 12 }} title="Оставить как основной">
                        <input type="radio" name={`surv-${gi}`} checked={isSurvivor} onChange={() => setSurvivor(gi, e.id)} /> основной
                      </label>
                      <label
                        style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: isSurvivor ? 'not-allowed' : 'pointer', fontSize: 12, opacity: isSurvivor ? 0.4 : 1 }}
                        title="Склеить в основной"
                      >
                        <input type="checkbox" disabled={isSurvivor} checked={!isSurvivor && !!losersByGroup[gi]?.[e.id]} onChange={() => toggleLoser(gi, e.id)} /> склеить
                      </label>
                      <span style={{ fontWeight: 600 }}>{e.engineNumber || '(без номера)'}</span>
                      {e.engineBrand ? <span style={{ color: '#6b7280' }}>{e.engineBrand}</span> : null}
                      {e.arrivalDate ? (
                        <span style={{ color: '#6b7280', fontSize: 12 }}>
                          приход {formatMoscowDate(Number(e.arrivalDate))}
                        </span>
                      ) : (
                        <span style={{ color: '#b45309', fontSize: 12 }}>приход не заполнен</span>
                      )}
                      <span style={{ color: '#9ca3af', fontSize: 12 }}>
                        актов: {e.opsCount}
                        {e.createdAt ? ` · ${formatMoscowDate(e.createdAt)}` : ''}
                      </span>
                      {/* Управляющие кнопки влево (владелец 24.11.2026, промт КАРМАНА #141):
                          «Открыть» — сразу за номером, не у правого края строки. */}
                      <button type="button" onClick={() => props.onOpenEngine(e.id)} style={{ background: 'none', border: 'none', color: '#2563eb', cursor: 'pointer', fontSize: 12, textDecoration: 'underline' }}>
                        Открыть
                      </button>
                    </div>
                  );
                })}
              </div>
              <div style={{ marginTop: 8, display: 'flex', justifyContent: 'flex-end' }}>
                <Button onClick={() => void doMerge(gi, g)} disabled={busyGroup === gi}>
                  {busyGroup === gi ? 'Склейка…' : 'Объединить выбранные'}
                </Button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function EnginesPage(props: {
  engines: EngineListItem[];
  onRefresh: () => Promise<void>;
  onOpen: (id: string) => Promise<void>;
  onCreate: () => Promise<void>;
  canCreate: boolean;
  /** Доступ к справочникам: пакетный приём выбирает марку, контрагента и договор. */
  canViewMasterData?: boolean;
  /**
   * Право видеть справочник номенклатуры (`erp.dictionary.view`) — приём изделия
   * выбирает позицию номенклатуры (Э5.2). Без права позицию не выбрать.
   */
  canViewNomenclature?: boolean;
  /** Сообщение оператору (оболочка): итог пакетного приёма. */
  onNotify?: (message: string, tone?: 'info' | 'error') => void;
  /** ПКМ → «Наряд на сборку» (тема D): открыть новый сборочный наряд для этого двигателя. */
  onCreateAssemblyOrder?: (engine: EngineListItem) => void;
  /**
   * Право вести производственную программу (`production_program.edit`): только
   * с ним в пачке появляется пункт «Добавить в производственную программу».
   */
  canEditProductionProgram?: boolean;
  /**
   * Право записи этапа ремонта — те же два кода, что у карточки двигателя
   * (`work_sheets.edit` ИЛИ `operations.edit`, доменный гейт
   * `canWriteRepairHistory(perms, 'stage')`). Без него колонка «Этап» только для чтения.
   */
  canEditWorkSheets?: boolean;
  canEditOperations?: boolean;
  /** Оператор (для шаблонов фильтров: именованные наборы живут в его профиле). */
  userId?: string;
  /** Кнопка «Отчёт „Двигатели“» → объединённый пресет engines (разрезы/фильтры/колонки/шаблоны). */
}) {
  const [dedupeOpen, setDedupeOpen] = React.useState(false);
  const [bulkIntakeOpen, setBulkIntakeOpen] = React.useState(false);
  /** Приём изделия на ремонт (Э5.2): карточка изделия — та же карточка, но с видом «Изделие». */
  const [productIntakeOpen, setProductIntakeOpen] = React.useState(false);
  const [addToProgramOpen, setAddToProgramOpen] = React.useState(false);
  /** Двигатели, выбранные для добавления в производственную программу. */
  const [programAddEngines, setProgramAddEngines] = React.useState<EngineListItem[]>([]);
  const [labelDialogOpen, setLabelDialogOpen] = React.useState(false);
  const [printDialogOpen, setPrintDialogOpen] = React.useState(false);
  // Бирки печатаются по строкам, которые оператор выделил (а не по фильтру, как этикетки),
  // поэтому диалог держит свой набор строк: из выделения тулбара или из ПКМ-меню.
  const [tagInitial, setTagInitial] = React.useState<EngineTagInitial[] | null>(null);
  const tagQueue = useTagPrintQueue();
  const [tagHintVisible, setTagHintVisible] = React.useState(false);
  /** Модалка этапа из списка двигателей (промт КАРМАНА #168): какому движку меняем этап. */
  const [stageDialog, setStageDialog] = React.useState<{
    engineId: string;
    engineLabel: string;
    code: string;
    workshopId: string;
  } | null>(null);
  const { state: listState, patchState } = useListUiState<EnginesPageUiState>('list:engines', createDefaultEnginesPageUiState());
  const { containerRef, onScroll } = usePersistedScrollTop('list:engines');
  const query = listState.query;
  const sortKey = listState.sortKey;
  const sortDir = listState.sortDir;
  const onlyReclamation = listState.onlyReclamation === true;
  const completenessFilter = listState.completenessFilter ?? 'all';
  const customerFilter = String(listState.customerFilter ?? '');
  // Режим «Сейчас на заводе» (владелец 13.11.2026): список показывает только двигателей,
  // которые сейчас на заводе, и отборы/колонки считаются по ТЕКУЩЕМУ заезду — этапы
  // прошлого цикла (движок уехал и вернулся по рекламации) и сброшенные шагом назад
  // (был на обкатке, вернулся на сборку) не действуют. Тот же срез, что в отчёте.
  const atPlantOnly = listState.atPlantOnly === true;
  const modeRows = React.useMemo(
    () => (atPlantOnly ? currentPassRows(props.engines).filter(isEngineAtPlant) : props.engines),
    [props.engines, atPlantOnly],
  );
  // Старые одиночные фильтры тулбара (контрагент, рекламация, акт комплектности) переезжают
  // в свои ступени: у оператора не должно остаться двух фильтров об одном и том же, из которых
  // один невидим. Переезд читающий — в состоянии списка старые поля остаются лежать, пока их
  // не перезапишет первая же правка фильтра. Даты прихода не переезжают вовсе: их поля убраны
  // из тулбара, а сохранённая граница продолжала бы отбирать список, и снять её было бы нечем.
  const facets = useMemo<EngineFacetSelection>(() => {
    // Переезд сохранённого выбора при СЛИЯНИИ ступеней (промт КАРМАНА #277) — ДО
    // санитайзера: тот отбрасывает значения ступеней, которых в списке больше нет, и
    // миграция не увидела бы прежний выбор («История», «Этап ремонта», «Текущее
    // состояние» → одна ступень «Этапы и место»).
    const migrated = migrateEngineListFacetSelection(listState.facets as EngineFacetSelection);
    const base = sanitizeEngineFacetSelection(migrated);
    const out: EngineFacetSelection = { ...base };
    if (customerFilter && !engineFacetIsActive(base, 'customer')) out.customer = [customerFilter];
    if (onlyReclamation && !engineFacetIsActive(base, 'reclamation')) out.reclamation = ['yes'];
    if (completenessFilter !== 'all' && !engineFacetIsActive(base, 'completenessAct')) out.completenessAct = [completenessFilter];
    // Старый сохранённый отбор мог держать период вместе с «Текущим состоянием» — чистим при чтении.
    // Смысл строки этапа зависит от режима (владелец 05.12.2026): в режиме «Сейчас на заводе»
    // этап значит «стоит СЕЙЧАС» (`stageNow:`), иначе — «проходил когда-то» (`stage:`).
    // Сохранённый выбор приводим к режиму — иначе список открылся бы пустым (значение `stage:`
    // в режиме «сейчас» не ловит ни одной строки).
    return retargetStageSelection(stripStageDateWhenWhereNow(out), atPlantOnly);
  }, [listState.facets, customerFilter, onlyReclamation, completenessFilter, atPlantOnly]);
  /**
   * Э4.2: двигателе-специфичные колонки (марка, вид двигателя) у карточек изделий и
   * деталей пустые — в таком списке они только шумят. Прячем их, когда оператор отобрал
   * ТОЛЬКО не-двигательные виды (ступень «Вид продукции»).
   *
   * Смешанный список (отбора нет или есть «двигатель») эти колонки показывает: у
   * двигателей они заполнены, и без них карточка двигателя в списке неузнаваема.
   *
   * Правило — в домене (`productTypeSelectionHasOnlyNonEngine`), а не здесь: список
   * «Продукция» и отчёт читают один и тот же отбор.
   */
  const engineOnlyColumnsHidden = useMemo(
    () => productTypeSelectionHasOnlyNonEngine(facets.productType),
    [facets.productType],
  );
  /**
   * Колонки изделия (наименование и номер карточки изделия) у карточек двигателей
   * пустые — они только шумят. Прячем их, когда оператор отобрал ТОЛЬКО вид «Двигатель»
   * (Э5.2c — обратная сторона Э4.2). Правило — в домене
   * (`productTypeSelectionHasOnlyEngine`), как и первое.
   */
  const productOnlyColumnsHidden = useMemo(
    () => productTypeSelectionHasOnlyEngine(facets.productType),
    [facets.productType],
  );
  const facetFields = useMemo<EngineFacetId[]>(() => {
    const raw = Array.isArray(listState.facetFields) ? listState.facetFields : [];
    const known = raw.filter((id): id is EngineFacetId => ENGINE_FACETS.some((f) => f.id === id));
    const active = ENGINE_FACETS.filter((f) => engineFacetIsActive(facets, f.id)).map((f) => f.id);
    // Ступень с выбранными значениями показываем всегда: иначе отбор идёт, а чем — не видно.
    return Array.from(new Set([...known, ...active]));
  }, [listState.facetFields, facets]);

  // «Текущее состояние» гасит «Дату этапа» (владелец 14.10.2026): текущее место двигателя
  // и период — разные вопросы. Ступень периода прячется из ряда кнопок и чистится из отбора.
  const whereNowActive = isFactoryStageActive(facets);
  const visibleFacetFields = whereNowActive ? facetFields.filter((id) => id !== 'stageDate') : facetFields;

  /**
   * Шапка ступени «Этапы и место» — переключатель повторных проходов.
   *
   * Переключатель «Сейчас на заводе» из шапки ступени УБРАН (владелец 09.12.2026,
   * голосовой): он дублировал ступень «На заводе» и делал фильтр слишком сложным.
   * Сам срез списка «Сейчас на заводе» как режим НЕ сломан — он живёт в шаблонах
   * фильтров (поле `mode`) и в сохранённом состоянии списка, поэтому старый шаблон
   * открывает список так же, как раньше. Убрана только кнопка, которой этот режим
   * включался вручную.
   *
   * «Повторные проходы» — значение существующей ступени «Повторный заход»: отдельного
   * флага в шаблонах нет, а состояние ступени едет в них само.
   */
  const renderStageStepHeader = (facetId: string) => {
    if (facetId !== 'stage') return null;
    const repeatsHidden = Array.isArray(facets.hasRepeatPass) && (facets.hasRepeatPass as string[]).includes('first');
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <label
          style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 12 }}
          title="Показывать двигатели, у которых один и тот же этап проходили дважды в одном заезде"
        >
          <input
            type="checkbox"
            checked={!repeatsHidden}
            onChange={(e) => {
              const next = { ...facets };
              if (e.target.checked) delete next.hasRepeatPass;
              else next.hasRepeatPass = ['first'];
              patchState({ facets: next, page: 0 });
            }}
            data-facet-repeats-toggle="true"
          />
          Повторные проходы
        </label>
      </div>
    );
  };

  // ШАБЛОНЫ ФИЛЬТРОВ списка (промт КАРМАНА #181; кнопки и режим — промт КАРМАНА #493):
  // тот же механизм, что у отчётов по пресетам — именованные наборы в профиле оператора,
  // едут на другой компьютер. Шаблон — это КНОПКА: нажал — список мгновенно отфильтрован,
  // без диалога и без кнопки «применить».
  // В шаблон НЕ тащат выбор заказчика и договора (владелец): это данные из базы, а не
  // параметры фильтра — по шаблону список открывается по всем заказчикам и договорам.
  const filterTemplates = useListFilterTemplates({ userId: props.userId ?? '', key: 'list:engines' });
  const [filterTemplateName, setFilterTemplateName] = useState('');
  const [selectedFilterTemplateId, setSelectedFilterTemplateId] = useState('');
  const saveFilterTemplate = async () => {
    const payload = buildEngineListTemplatePayload(facets, ENGINE_FACETS.map((f) => f.id), {
      // Режим — часть шаблона (промт КАРМАНА #493): без него шаблон «Сейчас на заводе»
      // сохранил бы только набор ступеней, а срез не восстановился бы.
      mode: atPlantOnly ? ENGINE_LIST_TEMPLATE_MODE_AT_PLANT : ENGINE_LIST_TEMPLATE_MODE_ALL,
    });
    const ok = await filterTemplates.save(filterTemplateName, payload);
    if (ok) setFilterTemplateName('');
  };
  const applyFilterTemplate = (templateId: string) => {
    setSelectedFilterTemplateId(templateId);
    const tpl = filterTemplates.templates.find((t) => t.id === templateId);
    if (!tpl) return;
    const applied = applyEngineListTemplatePayload({
      filters: (tpl.filters ?? {}) as Record<string, unknown>,
      enabled: tpl.enabled ?? [],
      disabled: tpl.disabled ?? [],
      mode: tpl.mode,
    });
    // Сортировку и видимость колонок шаблон НЕ трогает — это обстановка списка, а не фильтр.
    patchState({
      facets: applied.selection,
      facetFields: Array.from(new Set([...(listState.facetFields ?? []), ...(tpl.enabled ?? [])])),
      // Срез — часть шаблона: шаблон «Сейчас на заводе» возвращает срез целиком.
      atPlantOnly: applied.mode === ENGINE_LIST_TEMPLATE_MODE_AT_PLANT,
      // Старые одиночные фильтры тулбара в шаблон не попали — снимаем и их.
      customerFilter: '',
      onlyReclamation: false,
      completenessFilter: 'all',
      page: 0,
    });
    filterTemplates.setStatus(`Шаблон «${tpl.name}» применён`);
  };
  /**
   * Главный шаблон «Все» — чистый лист (владелец 01.12.2026: «назовите его сами»).
   *
   * Это НЕ запись в базе, а состояние по умолчанию: он есть всегда, удалить его нельзя,
   * и нажатие снимает все фильтры и сбрасывает режим — список показывает все строки.
   */
  const applyAllFilterTemplate = () => {
    setSelectedFilterTemplateId('');
    resetSearchMode();
    patchState({
      facets: {},
      facetFields: [],
      atPlantOnly: false,
      customerFilter: '',
      onlyReclamation: false,
      completenessFilter: 'all',
      query: '',
      page: 0,
    });
    filterTemplates.setStatus('Показан весь список: фильтры и режим сняты');
  };

  /**
   * Сворачивание шапки (промт КАРМАНА #493): управляющие кнопки, фильтры и шаблоны
   * убираются по отдельности, шапка — целиком. Состояние живёт на машине оператора:
   * переживает перезапуск программы и обновление, на другую машину не уезжает.
   */
  const header = useListHeaderState({ userId: props.userId ?? '', listKey: 'list:engines' });

  // Выбранный этап фильтра «Этапы и место»: колонка «Дата этапа» отвечает по НЕМУ «когда
  // проходили», а не по последнему этапу (решение владельца 12.10.2026). При активном периоде
  // колонка показывает тот проход, который в период попал (владелец 19.10.2026: у этапа,
  // пройденного дважды, «дата этапа» — это дата прохода, а не всегда последняя).
  const selectedStageCode = React.useMemo(() => selectedStageCodeFromSelection(facets), [facets]);
  const selectedStageNow = React.useMemo(() => selectedStageIsNow(facets), [facets]);
  const stageDateRange = React.useMemo(() => facetRangeOf(facets, 'stageDate'), [facets]);
  const selectedStageDateOf = React.useCallback(
    (e: EngineListItem): number | null => {
      if (!selectedStageCode) return null;
      const from = facetDateBound(stageDateRange?.from, 'from');
      const to = facetDateBound(stageDateRange?.to, 'to');
      if (from != null || to != null) {
        let best: number | null = null;
        for (const entry of e.stageEntries ?? []) {
          if (String(entry.code ?? '').trim().toLowerCase() !== selectedStageCode) continue;
          const at = entry.at;
          if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) continue;
          if (from != null && at < from) continue;
          if (to != null && at > to) continue;
          if (best == null || at > best) best = at;
        }
        if (best != null) return best;
      }
      const at = e.stageDates?.[selectedStageCode];
      return typeof at === 'number' && Number.isFinite(at) && at > 0 ? at : null;
    },
    [selectedStageCode, stageDateRange],
  );
  const { similar: searchSimilar, reset: resetSearchMode } = useSearchMode({ query });
  // Выбор поля — «где искать» (промт КАРМАНА #138): сужает выдачу до совпадений ПО
  // ВЫБРАННОМУ полю (номер двигателя, внутренний номер, номер контракта…). Отдельный
  // переключатель от режима поиска: одно не ломает другое.
  const { choice: fieldChoice, fieldId, select: selectField } = useSearchField({ kind: 'engine', query });
  // Поля, которые предлагает кнопка «где искать» (промт КАРМАНА #138): из общего
  // реестра, но только те, что в строке двигателя ЕСТЬ — иначе кнопка обещала бы
  // пустую выдачу, а оператор решил бы, что поиск сломан.
  const engineFieldOptions = React.useMemo(() => searchFieldOptionsForRows('engine', props.engines), [props.engines]);
  const width = useWindowWidth();
  const { isMultiColumn } = useListColumnsMode();
  const twoCol = isMultiColumn && width >= 1400;

  // Верхний поиск: tier-1 по полям строки + tier-2 внутрь карточек (EAV).
  const getRowId = React.useCallback((e: EngineListItem) => String(e.id), []);
  const getRowLabel = React.useCallback((e: EngineListItem) => String(e.engineNumber ?? ''), []);
  const deepFilter = useListDeepFilter(modeRows, getRowId, getRowLabel, query, {
    mode: searchModeOf(searchSimilar),
    // Вид сущности — чтобы поиск знал, в каком поле строки он совпал (промт #137).
    kind: 'engine',
    // Выбранное поле — сужение выдачи (промт #138). Тир-2 при этом выключен:
    // поиск внутри карточек поля совпадения не называет.
    ...(fieldId ? { fieldId } : {}),
  });
  const similarMode = deepFilter.similarMode;
  // Все отборы, кроме поиска, живут теперь в ступенях: рекламация, акт комплектности и даты
  // прихода стали ступенями и применяются одним проходом ниже.
  const filtered = deepFilter.filtered;

  // Цех у строки списка приходит идентификатором (последнее событие истории), имя —
  // из серверного справочника без локальной реплики. Нет связи — читатель показывает
  // снимок имени из самой строки. Тот же хук — в отчёте «Сейчас на заводе».
  const workshopNameById = useWorkshopNames();

  const facetRows = useMemo(() => {
    if (Object.keys(workshopNameById).length === 0) return filtered;
    return filtered.map((engine) => {
      const name = resolveWorkshopName(workshopNameById, engine.workshopId, engine.workshopName);
      return name && name !== engine.workshopName ? { ...engine, workshopName: name } : engine;
    });
  }, [filtered, workshopNameById]);

  /** Ступенчатый фильтр применяется последним: его варианты считаются по уже отобранному. */
  const sheetTypes = useWorkSheetTypeRefs();
  const stageTemplates = useRepairStageTemplateRefs();
  const facetFiltered = useMemo(
    () => applyEngineFacets(facetRows, facets, sheetTypes, stageTemplates, { nowMode: atPlantOnly }),
    [facetRows, facets, sheetTypes, stageTemplates, atPlantOnly],
  );


  // Этикетка клеится на тару с деталями двигателя: в QR — полный внутренний номер
  // ('41/26'), тот же, что набит на деталях. Скан (сканер печатает как клавиатура) →
  // строка уходит в поиск и находит двигатель по internalNumberFull. Печатаем то, что
  // сейчас отфильтровано в списке, — не весь справочник.
  const labelTargets = useMemo(
    () =>
      facetFiltered.map((e) => ({
        id: e.id,
        code: formatEngineInternalNumber(e.internalNumber ?? '', e.internalNumberYear),
        name: String(e.engineBrand ?? '').trim() || 'Двигатель',
        subtitle: e.engineNumber ? `№ двигателя ${e.engineNumber}` : null,
      })),
    [facetFiltered],
  );

  function toggleSort(key: typeof sortKey) {
    if (sortKey === key) {
      patchState({ sortDir: sortDir === 'asc' ? 'desc' : 'asc', page: 0 });
      return;
    }
    patchState({ sortKey: key, sortDir: 'asc', page: 0 });
  }

  function sortArrow(key: typeof sortKey) {
    if (sortKey !== key) return '';
    return sortDir === 'asc' ? '▲' : '▼';
  }

  const sorted = useMemo(() => {
    // While a text query is active, results already arrive in relevance order
    // (exact → prefix → substring → … from the tiered matcher) — keep the most
    // relevant rows at the top instead of overriding with the column sort. The
    // column sort applies only when browsing without a query.
    if (String(query ?? '').trim()) return facetFiltered;
    const dir = sortDir === 'asc' ? 1 : -1;
    const byText = (a: string, b: string) => a.localeCompare(b, 'ru') * dir;
    const byDate = (a?: number | null, b?: number | null) => {
      const av = a ?? -1;
      const bv = b ?? -1;
      return (av - bv) * dir;
    };
    const items = [...facetFiltered];
    items.sort((a, b) => {
      switch (sortKey) {
        case 'engineNumber':
          return byText(String(a.engineNumber ?? ''), String(b.engineNumber ?? ''));
        case 'internalNumber':
          return byText(
            engineInternalNumberSortKey(a.internalNumber ?? '', a.internalNumberYear),
            engineInternalNumberSortKey(b.internalNumber ?? '', b.internalNumberYear),
          );
        // Номер РМЗ сортируется по числу, а не по строке: `RMZ1000` позже `RMZ451`.
        case 'rmzNumber':
          return byText(engineRmzNumberSortKey(a.rmzSeq), engineRmzNumberSortKey(b.rmzSeq));
        // Номер изделия — по числу из номера (`ИЗД12` ⇒ 12): строковое сравнение
        // поставило бы `ИЗД100` раньше `ИЗД12`.
        case 'productNumber':
          return byText(
            productCardNumberSortKey(parseProductCardNumber(a.productNumber)),
            productCardNumberSortKey(parseProductCardNumber(b.productNumber)),
          );
        case 'engineBrand':
          return byText(String(a.engineBrand ?? ''), String(b.engineBrand ?? ''));
        case 'customerName':
          return byText(String(a.customerName ?? ''), String(b.customerName ?? ''));
        case 'binding': {
          const r = (bindingRank(a) - bindingRank(b)) * dir;
          return r !== 0 ? r : String(a.engineNumber ?? '').localeCompare(String(b.engineNumber ?? ''), 'ru');
        }
        case 'kind': {
          // Порядок вида задан, а не по алфавиту: сперва ГОЗ, потом гражданский, потом
          // двигатели без вида (их в списке видно как «—», и сортировать их надо в конце).
          // Правило — одно на всю программу (`engineKindRank`), чтобы порядок вида в разных
          // списках не разъезжался (промт КАРМАНА #163).
          const r = (engineKindRank(a.kind) - engineKindRank(b.kind)) * dir;
          return r !== 0 ? r : String(a.engineNumber ?? '').localeCompare(String(b.engineNumber ?? ''), 'ru');
        }
        case 'productType': {
          // Порядок вида — по доменному правилу (`PRODUCT_CARD_TYPES`: двигатель,
          // изделие, деталь), а не по алфавиту; пустое значение — это двигатель
          // (правило домена `productCard.ts`), поэтому «Двигатель» и пустое
          // значение не должны разъезжаться по разным местам списка.
          const r = (productTypeRank(a) - productTypeRank(b)) * dir;
          return r !== 0 ? r : String(a.engineNumber ?? '').localeCompare(String(b.engineNumber ?? ''), 'ru');
        }
        case 'productName':
          return byText(String(a.productName ?? ''), String(b.productName ?? ''));
        case 'engineStage': {
          // Сортировка — по линейке этапов, а не по алфавиту: «Сборка» обязана стоять
          // позже «Укладки» независимо от букв. Без этапа — раньше всех (как без даты).
          const r = (repairStageRank(a.lastStageCode ?? '') - repairStageRank(b.lastStageCode ?? '')) * dir;
          if (r !== 0) return r;
          const d = byDate(a.lastStageAt ?? null, b.lastStageAt ?? null);
          return d !== 0 ? d : String(a.engineNumber ?? '').localeCompare(String(b.engineNumber ?? ''), 'ru');
        }
        case 'workshop':
          return byText(String(a.workshopName ?? ''), String(b.workshopName ?? ''));
        case 'arrivalDate':
          return byDate(a.arrivalDate ?? null, b.arrivalDate ?? null);
        case 'shippingDate':
          return byDate(a.shippingDate ?? null, b.shippingDate ?? null);
        case 'repairStartedDate':
          return byDate(engineStatusDate(a, 'status_repair_started'), engineStatusDate(b, 'status_repair_started'));
        case 'repairedDate':
          return byDate(engineStatusDate(a, 'status_repaired'), engineStatusDate(b, 'status_repaired'));
        case 'scrapDate':
          return byDate(engineScrapDate(a), engineScrapDate(b));
        // Дата прохождения выбранного этапа: без выбора у всех «—», всё равно сортируется.
        case 'stageDate':
          return byDate(selectedStageDateOf(a), selectedStageDateOf(b));
        case 'updatedAt':
          return byDate(a.updatedAt ?? null, b.updatedAt ?? null);
        case 'completenessAct': {
          const r = ((a.hasCompletenessAct ? 0 : 1) - (b.hasCompletenessAct ? 0 : 1)) * dir;
          return r !== 0 ? r : String(a.engineNumber ?? '').localeCompare(String(b.engineNumber ?? ''), 'ru');
        }
        case 'reclamation': {
          const r = ((a.isReclamation ? 0 : 1) - (b.isReclamation ? 0 : 1)) * dir;
          return r !== 0 ? r : String(a.engineNumber ?? '').localeCompare(String(b.engineNumber ?? ''), 'ru');
        }
        default:
          return 0;
      }
    });
    return items;
  }, [facetFiltered, sortDir, sortKey, query, selectedStageDateOf]);

  const displayRows = sorted;

  // Группировка списка (B6): те же разрезы, что в отчёте «Сейчас на заводе»
  // (этап несёт ранг из engineFactoryStage, заказчик — по подписи). Повторы
  // двигателей в группах допустимы (решение владельца). В двухколоночном режиме
  // группировка не раскладывается — список показывается одной колонкой.
  const groupBy: EngineListGroupBy = listState.groupBy ?? 'none';
  // Уровни группировки — из домена (`engineListGrouping.ts`): там же список разрезов, который
  // читает сторож. Этап несёт ранг из `engineFactoryStage` (порядок групп), заказчик — по
  // подписи, договор — по номеру. Двигатели без договора — отдельная группа «Без договора».
  const groupLevels = useMemo(() => engineListGroupLevels(groupBy, { sheetTypes, stageTemplates }), [groupBy, sheetTypes, stageTemplates]);
  const groupedItems = useMemo(() => flattenGrouped(sorted, groupLevels), [sorted, groupLevels]);

  // Подпись группы для печати больше не нужна: печать и выгрузка получают тот же ряд
  // группировки, что и экран, — с заголовками групп (промт КАРМАНА #164).

  // Заголовок печати (владелец 12.10.2026): при выбранном этапе фильтра «История»
  // печать отвечает тем же вопросом, что и экран — «эти двигатели прошли этап X».
  // Имя берём из того же справочника, что варианты ступени: подпись этапа одна на все места.
  // Режим «Сейчас на заводе» тоже называем: лист должен говорить, какой это срез —
  // иначе бумага расходится с тем, что оператор видит на экране.
  const printTitle = React.useMemo(() => {
    const code = selectedStageCode;
    if (!code) return atPlantOnly ? 'Сейчас на заводе' : 'Список двигателей';
    const option = engineStageFacetOptions(sheetTypes, stageTemplates).find((o) => o.value === `stage:${code}`);
    // «Сейчас на этом этапе» — другой вопрос, чем «проходил когда-то»: лист должен
    // говорить то же, что и экран (промт КАРМАНА #277).
    const stage = option?.label
      ? selectedStageNow
        ? `Продукция, СЕЙЧАС на этапе: ${option.label}`
        : `Продукция, прошедшая этап: ${option.label}`
      : `Продукция, прошедшая этап: ${code}`;
    return atPlantOnly ? `Сейчас на заводе · ${stage}` : stage;
  }, [atPlantOnly, selectedStageCode, selectedStageNow, sheetTypes, stageTemplates]);

  // ПКМ-меню строки: пункт «Наряд на сборку» (тема D) для одиночной строки. Печать/копия/
  // удаление двигателей из списка не поддержаны — меню целевое, без общего набора.
  const selection = useListSelection(
    displayRows.map((e) => String(e.id)),
    { persistKey: 'list:engines:selection' },
  );
  // Правила поведения списков — из общего источника (D-248).
  const listBehavior = useListBehaviorSettings();
  // Бирки — единственное действие списка, которое работает от ВЫДЕЛЕНИЯ: печать этикеток
  // и печать списка берут отфильтрованное, а пачка бирок «на весь фильтр» — это пачка бумаги.
  // Набор считается по ВСЕМ строкам, а не только видимым: выпавшее из поиска выделение
  // обязано дождаться оператора, а не молча выпасть из печати.
  const selectedEngines = useMemo(
    () => props.engines.filter((e) => selection.selectedIds.has(String(e.id))),
    [props.engines, selection.selectedIds],
  );
  const [menu, setMenu] = useState<{ x: number; y: number; targetIds: string[]; bulk: boolean } | null>(null);
  const engineById = useMemo(() => new Map(props.engines.map((e) => [String(e.id), e])), [props.engines]);
  const menuRows = useMemo(() => (menu ? resolveMenuRows(menu.targetIds, engineById) : []), [menu, engineById]);

  // ── Этап меняется прямо в строке списка (промт КАРМАНА #168) ──
  // Запись этапа ремонта идёт тем же путём, что из карточки и из производственной
  // программы: `workSheets:stages:save` → `saveRepairStageRow`. Гейты (субординация
  // дат, дубль этапа за день, смена даты дефектовки) — те же самые, иначе из списка
  // можно было бы сломать историю ремонта.
  //
  // Право — доменный гейт `canWriteRepairHistory(perms, 'stage')`: тот же, что у
  // карточки двигателя и на сервере. Без него колонка «Этап» остаётся только для
  // чтения — и сервер всё равно не пустит запись.
  const canEditStages = canWriteRepairHistory(
    {
      [PermissionCode.WorkSheetsEdit]: props.canEditWorkSheets === true,
      [PermissionCode.OperationsEdit]: props.canEditOperations === true,
    },
    'stage',
  );

  /** Открыть выбор этапа для строки списка. */
  const openStageDialog = React.useCallback(
    (e: EngineListItem, code: string) => {
      if (!canEditStages) return;
      setStageDialog({
        engineId: String(e.id),
        engineLabel: [e.engineBrand, e.engineNumber].filter(Boolean).join(' ') || String(e.id),
        code,
        workshopId: String(e.workshopId ?? ''),
      });
    },
    [canEditStages],
  );

  /**
   * Запись этапа из модалки — тем же путём, что из карточки и из программы.
   *
   * Гейты задают вопросы (дубль за день, смена даты дефектовки) — ответы на них
   * модалка даёт сама, повтором с флагом.
   */
  const submitStage = async (args: ProductionProgramStageSubmitArgs): Promise<ProductionProgramStageSubmitResult> => {
    const dialog = stageDialog;
    if (!dialog) return { ok: false, error: 'Этап не выбран' };
    const atMs = parseIsoDateToMs(args.date);
    if (atMs == null) return { ok: false, error: 'Укажите дату, когда этап был завершён' };
    const wsLabel = String(workshopNameById[args.workshopId] ?? '').trim();
    try {
      const res = await window.matrica.workSheets.stages.save({
        id: crypto.randomUUID(),
        engineId: dialog.engineId,
        code: args.code,
        atMs,
        ...(args.note.trim() ? { note: args.note.trim() } : {}),
        ...(args.workshopId ? { workshopId: args.workshopId } : {}),
        ...(wsLabel ? { workshopName: wsLabel } : {}),
        ...(args.repeatPass ? { repeatPass: args.repeatPass } : {}),
        ...(args.confirmDefectDate ? { confirmDefectDate: true } : {}),
      });
      // Гейт утиля (промт КАРМАНА #170): этап у утильного двигателя не заводится — окно
      // спрашивает, отремонтирована ли деталь, и после «да» повторяет запись.
      if (handleScrapStageResult({ result: res, engineId: dialog.engineId, retry: (warning) => void submitStage(args).then(() => { if (warning) props.onNotify?.(warning); }) })) {
        return { ok: false, error: res.ok ? '' : res.error };
      }
      if (!res.ok) {
        return {
          ok: false,
          error: res.error,
          ...(res.duplicate
            ? { duplicate: { nextPass: res.duplicate.nextPass, typeName: res.duplicate.typeName, atMs: res.duplicate.atMs } }
            : {}),
          ...(res.defectDateChange ? { defectDateChange: res.defectDateChange } : {}),
        };
      }
      // Список перечитать: иначе колонка «Этап», дата этапа и группа покажут прежнее
      // состояние до следующего живого обновления.
      await props.onRefresh();
      window.dispatchEvent(new Event('matrica:engines-changed'));
      props.onNotify?.(res.scrapHint ? `Этап записан. ${res.scrapHint}` : 'Этап записан в историю ремонта двигателя.');
      return { ok: true };
    } catch (e) {
      return { ok: false, error: `Не удалось записать этап: ${String(e instanceof Error ? e.message : e)}` };
    }
  };

  /** Справочник цехов для модалки — тот же, что у колонки «Цех». */
  const stageWorkshops = useMemo(
    () => Object.entries(workshopNameById).map(([id, label]) => ({ id, label })),
    [workshopNameById],
  );

  type EngineColumn = ColumnDescriptor & {
    sortable: boolean;
    sortKey?: typeof sortKey;
    headerAlign?: 'left' | 'right';
    cellAlign?: 'left' | 'right';
    width?: number;
    kind?: ListColumnKind;
    render: (e: EngineListItem) => React.ReactNode;
    printValue?: (e: EngineListItem) => string;
    printSkip?: boolean;
  };

  const allColumns = useMemo<EngineColumn[]>(
    () => [
      {
        id: 'engineNumber',
        label: 'Номер',
        sortable: true,
        sortKey: 'engineNumber',
        kind: 'name',
        printValue: (e) => String(e.engineNumber ?? ''),
        render: (e) => (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span>{e.engineNumber ?? '-'}</span>
            {/* По какому полю совпал поиск (промт КАРМАНА #137) — показываем у найденной строки. */}
            <SearchMatchBadge matches={deepFilter.fieldMatches.get(String(e.id))} />
            {/* Ф2 (повторный заезд): роль карточки приезжает готовой из listEngines (`e.arrival`) —
                правило групповое и живёт в одном месте, список его больше не пересчитывает.
                Порядковый номер («1 из 2») держим в подсказке, а не в бейдже: колонка «Номер»
                и так несёт до трёх значков, втрое длиннее бейдж отжал бы сам номер. */}
            {e.arrival?.role === 'archived' ? (
              <span
                title={`Есть более свежий заезд с этим номером: ${arrivalPlacementLabel(e.arrival)}`}
                style={{
                  fontSize: 10,
                  padding: '1px 6px',
                  borderRadius: 8,
                  background: 'rgba(107, 114, 128, 0.15)',
                  color: '#4b5563',
                  whiteSpace: 'nowrap',
                }}
              >
                архивный заезд
              </span>
            ) : null}
            {e.isRepeatArrival && e.arrival?.role !== 'archived' ? (
              <span
                title="Повторный заезд: новый ремонт двигателя с тем же номером"
                style={{ fontSize: 10, padding: '1px 6px', borderRadius: 8, background: 'rgba(37, 99, 235, 0.12)', color: '#1d4ed8', whiteSpace: 'nowrap' }}
              >
                🔁
              </span>
            ) : null}
            {e.reservedByLabel ? (
              <span
                title={`Взят в работу: ${e.reservedByLabel}${e.reservedUntil ? ` — ${formatEngineReservationUntil(e.reservedUntil)}` : ''}`}
                style={{ fontSize: 10, padding: '1px 6px', borderRadius: 8, background: '#fffbeb', color: '#b45309', whiteSpace: 'nowrap' }}
              >
                🔒
              </span>
            ) : null}
          </span>
        ),
      },
      {
        id: 'internalNumber',
        label: 'Внутр. №',
        tabletLabel: 'Вн.№',
        sortable: true,
        sortKey: 'internalNumber',
        kind: 'name',
        render: (e) => formatEngineInternalNumber(e.internalNumber ?? '', e.internalNumberYear) || '-',
      },
      // Три номера подряд — одной строкой: документный, внутренний, РМЗ. Номер РМЗ выдаёт
      // сервер; пока карточка до него не доехала, честно «—», а не чужой номер.
      {
        id: 'rmzNumber',
        label: 'РМЗ',
        tabletLabel: 'РМЗ',
        sortable: true,
        sortKey: 'rmzNumber',
        kind: 'name',
        printValue: (e) => formatEngineRmzNumber(e.rmzSeq),
        render: (e) => formatEngineRmzNumber(e.rmzSeq) || '-',
      },
      {
        // Номер карточки ИЗДЕЛИЯ (`ИЗД12`) — из реестра `erp_product_card_numbers`
        // (Э5.2c). Выдаёт его сервер, в строке карточки его нет ⇒ приезжает репликой.
        // Пока сервер номер не выдал — пусто (номер не выдумываем).
        id: 'productNumber',
        label: '№ изделия',
        tabletLabel: '№ изд.',
        sortable: true,
        sortKey: 'productNumber',
        kind: 'name',
        printValue: (e) => String(e.productNumber ?? ''),
        render: (e) => String(e.productNumber ?? '') || '-',
      },
      { id: 'engineBrand', label: 'Марка', sortable: true, sortKey: 'engineBrand', kind: 'name', render: (e) => e.engineBrand ?? '-' },
      {
        // Вид экземпляра карточки (нитка «карточка продукции», Э4): раздел стал
        // «Продукцией», и оператор видит, что лежит в карточке — двигатель,
        // изделие или деталь. Пустое значение — это двигатель (правило домена).
        id: 'productType',
        label: 'Вид',
        tabletLabel: 'Вид',
        sortable: true,
        sortKey: 'productType',
        kind: 'name',
        printValue: (e) => PRODUCT_CARD_TYPE_LABELS[productCardTypeOf({ productType: e.productType })],
        render: (e) => PRODUCT_CARD_TYPE_LABELS[productCardTypeOf({ productType: e.productType })],
      },
      {
        // Наименование изделия (`product_name`): изделие называется своим именем, а не
        // маркой двигателя. У карточек двигателей поле пусто — поэтому колонка
        // изделиевая (PRODUCT_ONLY_COLUMN_IDS) и прячется, когда отобран только «Двигатель».
        id: 'productName',
        label: 'Наименование',
        tabletLabel: 'Наим.',
        sortable: true,
        sortKey: 'productName',
        kind: 'name',
        printValue: (e) => String(e.productName ?? ''),
        render: (e) => String(e.productName ?? '') || '-',
      },
      {
        id: 'reclamation',
        label: 'Рекламация',
        tabletLabel: 'Рекл.',
        sortable: true,
        sortKey: 'reclamation',
        kind: 'name',
        printValue: (e) => (e.isReclamation ? 'Да' : 'Нет'),
        render: (e) =>
          e.isReclamation ? (
            <span title="Рекламационный двигатель" style={{ color: '#1d4ed8', fontWeight: 600 }}>
              Да
            </span>
          ) : (
            <span className="ui-muted">Нет</span>
          ),
      },
      { id: 'customerName', label: 'Контрагент', sortable: true, sortKey: 'customerName', kind: 'name', render: (e) => e.customerName ?? '-' },
      {
        id: 'binding',
        // Колонка называется «Договор» (владелец 13.11.2026): показывать надо договор, а
        // не «привязку к чему-то» — привязка это про то, что привязка есть. В ячейке и в
        // печати — короткий рабочий номер договора («239», для ДС — «239/2»).
        label: 'Договор',
        sortable: true,
        sortKey: 'binding',
        kind: 'name',
        printValue: (e) => bindingTextLabel(e),
        render: (e) => renderBindingCell(e),
      },
      {
        // Сокращённый номер контракта — отдельной колонкой (владелец 09.12.2026):
        // «сокращённый номер контракта тоже колонку сделать во всех списках, где участвуют
        // отбор по контракту» — чтобы оператор ориентировался по договору, не читая полный
        // номер из двадцати цифр.
        //
        // Три цифры — жирным, полный номер — по наведению. Правило сокращения из домена
        // (`shortContractDigits`): то же, что у печатной метки `*239` и у колонки
        // «Договор» выше, иначе один договор назывался бы в списке и в печати по-разному.
        id: 'contractShort',
        label: 'Сокращённый номер',
        tabletLabel: 'Сокр. №',
        sortable: false,
        kind: 'name',
        printValue: (e) => shortContractDigits(e.contractName) || e.contractName || '',
        render: (e) => <ContractShortNumberText value={e.contractName} fallback="—" />,
      },
      {
        id: 'kind',
        // Вид двигателя — ГОЗ или гражданский (владелец 18.11.2026): вид должен быть виден
        // в списке и по нему должен быть отбор. Значение приходит готовым в строке
        // (`listEngines` считает его по общему правилу `resolveEngineKind`), а подсказка
        // показывает источник: «из договора» / «вручную в карточке» — иначе оператор
        // не поймёт, что ручное значение перебьётся договором.
        label: 'Вид',
        tabletLabel: 'Вид',
        sortable: true,
        sortKey: 'kind',
        kind: 'name',
        // На экране подпись короткая («Гражд.») — колонка узкая, и длинное «Гражданский»
        // переносилось бы на вторую строку; в печати и выгрузке — полная (там места хватает).
        printValue: (e) => (e.kind ? CONTRACT_KIND_LABELS[e.kind] : '—'),
        render: (e) =>
          e.kind ? (
            <span title={`Вид двигателя: ${ENGINE_KIND_SOURCE_LABELS[e.kindSource ?? 'none']}`}>
              {engineKindShortLabel(e.kind)}
            </span>
          ) : (
            <span className="ui-muted">—</span>
          ),
      },
      {
        id: 'completenessAct',
        label: 'Акт компл.',
        tabletLabel: 'Акт',
        sortable: true,
        sortKey: 'completenessAct',
        kind: 'name',
        render: (e) =>
          e.hasCompletenessAct ? (
            <span title="Акт комплектности заполнен: в списке деталей есть отметки «на месте»" style={{ color: '#16a34a', fontWeight: 600 }}>
              ✓
            </span>
          ) : (
            <span title="Акт комплектности не заполнен: ни одна деталь не отмечена «на месте»" style={{ color: '#9ca3af' }}>
              —
            </span>
          ),
      },
      // «Где двигатель сейчас» прямо в списке. Этап уже есть в строке
      // (`lastStageName`), отдельных запросов не надо. Возврат (проход ≥ 2) виден
      // суффиксом: иначе второй заход выглядел бы как первый.
      //
      // Промт КАРМАНА #168: колонка не только показывает, а меняет этап прямо в
      // строке — тем же путём, что в производственной программе. Без права на
      // запись этапов колонка остаётся только для чтения (тот же гейт, что у
      // карточки и на сервере).
      {
        id: 'engineStage',
        label: 'Этап',
        tabletLabel: 'Этап',
        sortable: true,
        sortKey: 'engineStage',
        kind: 'name',
        printValue: (e) => String(e.lastStageName ?? '').trim() || '—',
        render: (e) => {
          const name = String(e.lastStageName ?? '').trim();
          const isReturn = e.lastStagePass != null && e.lastStagePass >= 2;
          if (!canEditStages) {
            if (!name) return '-';
            return isReturn ? `${name} · возврат` : name;
          }
          const current = String(e.lastStageCode ?? '').trim();
          const options = productionProgramStageOptions(stageTemplates, current || null);
          // Текущий этап может выпасть из списка (шаблон в архиве) — его всё равно
          // показываем: иначе список соврёт, где двигатель.
          const currentKnown = options.some((o) => o.code === current);
          return (
            <span onClick={(ev) => ev.stopPropagation()} style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
              <select
                data-engine-stage-select={String(e.id)}
                value={current}
                title="Выберите этап — откроется окно с датой, цехом и примечанием"
                onChange={(ev) => {
                  const code = String(ev.target.value ?? '');
                  if (!code || code === current) return;
                  openStageDialog(e, code);
                }}
                style={{ maxWidth: 180, padding: '2px 4px' }}
              >
                <option value="">— этап не задан —</option>
                {!currentKnown && current ? <option value={current}>{name || current}</option> : null}
                {options.map((o) => (
                  <option key={o.code} value={o.code}>
                    {o.name}
                  </option>
                ))}
              </select>
              {isReturn ? <span style={{ fontSize: 11 }}>· возврат</span> : null}
            </span>
          );
        },
      },
      // Цех последнего события истории (владелец 13.10.2026): двигатель принадлежит
      // заводу, а цех — этапу. Имя уже подставлено в `workshopName` (справочник поверх
      // снимка строки) — колонка только показывает.
      {
        id: 'workshop',
        label: 'Цех',
        tabletLabel: 'Цех',
        sortable: true,
        sortKey: 'workshop',
        kind: 'name',
        printValue: (e) => String(e.workshopName ?? '').trim() || '—',
        render: (e) => String(e.workshopName ?? '').trim() || '—',
      },
      { id: 'arrivalDate', label: 'Дата прихода', tabletLabel: 'Приход', sortable: true, sortKey: 'arrivalDate', kind: 'date', render: (e) => toDateLabel(e.arrivalDate) || '-' },
      // «Дата этапа» (владелец 12.10.2026): когда двигатель прошёл ЭТАП, выбранный в фильтре
      // «История». Без выбора она показывала бы дату последнего этапа и отвечала бы не на тот
      // вопрос, поэтому в этом случае молчит «—»: врать хуже, чем промолчать.
      {
        id: 'stageDate',
        label: 'Дата этапа',
        tabletLabel: 'Дата эт.',
        sortable: true,
        sortKey: 'stageDate',
        kind: 'date',
        printValue: (e) => toDateLabel(selectedStageDateOf(e)),
        render: (e) => {
          const ms = selectedStageDateOf(e);
          return ms == null ? '-' : toDateLabel(ms) || '-';
        },
      },
      { id: 'shippingDate', label: 'Дата отгрузки', tabletLabel: 'Отгр.', sortable: true, sortKey: 'shippingDate', kind: 'date', render: (e) => toDateLabel(e.shippingDate) || '-' },
      // Даты стадий карточки (владелец 16.09) — скрыты по умолчанию, включаются в «Колонках списка».
      { id: 'repairStartedDate', label: 'Ремонт начат', tabletLabel: 'Рем. нач.', sortable: true, sortKey: 'repairStartedDate', kind: 'date', render: (e) => toDateLabel(engineStatusDate(e, 'status_repair_started')) || '-' },
      { id: 'repairedDate', label: 'Отремонтирован', tabletLabel: 'Отрем.', sortable: true, sortKey: 'repairedDate', kind: 'date', render: (e) => toDateLabel(engineStatusDate(e, 'status_repaired')) || '-' },
      { id: 'scrapDate', label: 'Дата утиля', tabletLabel: 'Утиль', sortable: true, sortKey: 'scrapDate', kind: 'date', render: (e) => toDateLabel(engineScrapDate(e)) || '-' },
      {
        id: 'updatedAt',
        label: 'Дата изменения',
        tabletLabel: 'Изм.',
        sortable: true,
        sortKey: 'updatedAt',
        kind: 'date',
        render: (e) => (e.updatedAt ? formatMoscowDateTime(e.updatedAt) : '—'),
      },
      {
        id: 'previews',
        label: 'Превью',
        sortable: false,
        headerAlign: 'right',
        cellAlign: 'right',
        kind: 'thumbs',
        printSkip: true,
        render: (e) => <ListRowThumbs files={(e as EngineRow).attachmentPreviews ?? []} />,
      },
    ],
    [selectedStageDateOf, deepFilter.fieldMatches, canEditStages, openStageDialog, stageTemplates],
  );
  /**
   * Колонки-номера — **обычные колонки списка** (промт КАРМАНА #164): свои идентификаторы,
   * свой порядок, видны в «Колонках списка», каждую можно отключить. Отключённая не
   * показывается на экране, не печатается и не выгружается.
   */
  const allColumnIds = useMemo(() => [...LIST_NUMBER_COLUMN_IDS, ...allColumns.map((c) => c.id)], [allColumns]);
  const columnsById = useMemo(() => new Map(allColumns.map((c) => [c.id, c])), [allColumns]);
  const columnLayout = useColumnLayout('list:engines:columns', allColumnIds, ENGINE_LIST_HIDDEN_BY_DEFAULT);
  /**
   * Групповой номера нет без группировки: показывать «№ в группе», когда групп нет, —
   * пустая колонка. Сама колонка в раскладке остаётся, иначе оператор включил бы её один
   * раз и потерял бы выбор.
   */
  const numberColumnsVisible = useMemo<ListPrintNumberColumns>(
    () => ({
      number: columnLayout.isVisible('rowNumber'),
      groupNumber: groupBy !== 'none' && columnLayout.isVisible('groupNumber'),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- isVisible пересоздаётся каждый рендер, данные уже в deps
    [columnLayout.hidden, columnLayout.order, groupBy],
  );
  /** Сколько колонок-номеров на экране — столько же ячеек в строке и в шапке. */
  const numberColumnCount = (numberColumnsVisible.number ? 1 : 0) + (numberColumnsVisible.groupNumber ? 1 : 0);
  const visibleColumns = useMemo(
    () =>
      columnLayout.order
        .map((id) => columnsById.get(id))
        .filter((col): col is EngineColumn => Boolean(col))
        .filter((col) => columnLayout.isVisible(col.id))
        // Э4.2: колонки двигателя уходят из показа, когда в отборе только изделия и
        // детали. Раскладка колонок при этом не трогается (см. ENGINE_ONLY_COLUMN_IDS).
        .filter((col) => !engineOnlyColumnsHidden || !ENGINE_ONLY_COLUMN_IDS.has(col.id))
        // Э5.2c: колонки изделия уходят, когда в отборе только двигатели.
        .filter((col) => !productOnlyColumnsHidden || !PRODUCT_ONLY_COLUMN_IDS.has(col.id)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- useColumnLayout returns a fresh object/isVisible every render; the data isVisible reads (order/hidden) is already in deps, adding columnLayout would recompute the memo on every render
    [columnLayout.order, columnLayout.hidden, columnsById, engineOnlyColumnsHidden, productOnlyColumnsHidden],
  );
  // Колонку «Превью» оператор убирает прямо в шапке столбцов (владелец 08.09.2026), поэтому
  // отдельной кнопки-тумблера больше нет: высоту строки определяет сама видимость колонки.
  const previewsVisible = useMemo(() => visibleColumns.some((c) => c.id === 'previews'), [visibleColumns]);
  /**
   * Плашки колонок: сначала колонки-номера, потом обычные. «№ в группе» появляется только
   * при выбранной группировке — без групп такой колонки нет.
   */
  const columnDescriptors = useMemo<ColumnDescriptor[]>(
    () => [
      { id: 'rowNumber', label: LIST_NUMBER_COLUMN_LABELS.rowNumber },
      ...(groupBy !== 'none' ? [{ id: 'groupNumber', label: LIST_NUMBER_COLUMN_LABELS.groupNumber }] : []),
      ...allColumns.map((c) => ({ id: c.id, label: c.label, ...(c.alwaysVisible ? { alwaysVisible: true } : {}), ...(c.tabletLabel ? { tabletLabel: c.tabletLabel } : {}) })),
    ],
    [allColumns, groupBy],
  );
  const printColumns = useMemo(() => buildListPrintColumns(allColumns), [allColumns]);

  /**
   * Печать и копирование из контекстного меню — **сгруппированный** ряд (промт КАРМАНА #164):
   * тот же, что и печать из тулбара, — с заголовками групп и в порядке групп. Печать из меню,
   * собиравшая плоскую таблицу, теряла связь «эти строки — под этим заказчиком».
   */
  const menuPrintFields = useMemo(() => {
    const byId = new Map(printColumns.map((c) => [c.id, c]));
    // Порядок — как в списке. Раньше здесь был порядок ОБЪЯВЛЕНИЯ колонок, и
    // перестановка мышью в списке не доезжала ни до печати из контекстного меню, ни до
    // копирования в буфер (заказ владельца 10.12.2026: «что видит оператор на экране,
    // то и должно выводиться»).
    return visibleColumns
      .map((v) => byId.get(v.id))
      .filter((c): c is NonNullable<typeof c> => Boolean(c));
  }, [printColumns, visibleColumns]);

  const printGroupedRows = (rows: EngineListItem[]) => {
    const items = filterPrintItemsBySelection(groupedItems, rows);
    const { thead, tbody } = buildListPrintTableHtml({
      items,
      fields: menuPrintFields,
      numberColumns: numberColumnsVisible,
      rowBackground: (e) => engineScrapRowBackgroundPrint(e.isScrap),
    });
    openPrintPreview({
      title: printTitle,
      sections: [
        {
          id: 'rows',
          title: printTitle,
          hideTitle: true,
          html: `<table class="list-print"><thead><tr>${thead}</tr></thead><tbody>${tbody}</tbody></table>`,
        },
      ],
    });
  };

  const copyGroupedRows = async (rows: EngineListItem[]) => {
    const items = filterPrintItemsBySelection(groupedItems, rows);
    const text = buildListPrintItemsText({
      items,
      columns: menuPrintFields.map((field) => ({ title: field.label, value: (e: EngineListItem) => field.printValue(e) })),
    });
    await navigator.clipboard.writeText(text);
  };

  const menuItems = useMemo<ListContextMenuItem[]>(() => {
    if (!menu) return [];
    // Список ОБЪЯВЛЯЕТ свои действия — меню собирается из объявления (промт КАРМАНА #67).
    // Действия двигателей: печать и копирование (с группировкой!), бирки на выбранные,
    // добавление в производственную программу, наряд на сборку. Удаления список не умеет —
    // значит, и такого пункта в меню нет.
    const actions: ListActionDeclaration<EngineListItem>[] = [];
    actions.push(
      listPrintAction<EngineListItem>({ available: true, print: (rows) => printGroupedRows(rows) }),
      listCopyAction<EngineListItem>({ available: true, copy: (rows) => copyGroupedRows(rows) }),
    );
    if (menu.bulk) {
      // Пачка выделенных строк: бирки на них — единственное групповое действие списка.
      actions.push({
        id: 'engine-tags-bulk',
        label: '🏷️ Бирки на выбранные',
        bulkLabel: '🏷️ Бирки на выбранные',
        available: true,
        scope: 'bulk',
        run: (rows) => {
          setTagHintVisible(false);
          setTagInitial(rows.map((e) => ({ ...e, engineId: String(e.id) })));
        },
      });
      // Добавление в производственную программу — только пачкой: одна строка
      // добавляется прямо в самой программе (там виден её состав и порядок).
      if (props.canEditProductionProgram) {
        actions.push({
          id: 'engine-add-to-program-bulk',
          label: '🏭 Добавить в производственную программу',
          bulkLabel: '🏭 Добавить в производственную программу',
          available: true,
          scope: 'bulk',
          run: (rows) => {
            setTagHintVisible(false);
            // Выделение ловим ЗДЕСЬ: меню закроется, и `menuRows` станет пустым.
            setProgramAddEngines(rows);
            setAddToProgramOpen(true);
          },
        });
      }
    } else if (menuRows.length === 1 && props.onCreateAssemblyOrder) {
      actions.push({
        id: 'assembly-order',
        label: '🛠️ Наряд на сборку',
        available: true,
        scope: 'single',
        run: (rows) => props.onCreateAssemblyOrder?.(rows[0]!),
      });
    }
    return buildListContextMenuItems({
      rows: menuRows,
      bulk: menu.bulk,
      getId: (e) => String(e.id),
      onSelect: selection.toggleSelect,
      onClearSelection: selection.clearSelection,
      hasSelection: selection.selectedCount > 0,
      actions,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- печать и копирование из меню берут сгруппированный ряд и набор колонок: они в deps, иначе меню печатало бы старый ряд
  }, [menu, menuRows, props, selection, groupedItems, menuPrintFields, numberColumnsVisible]);

  const openEngine = (id: string) => {
    void props.onOpen(id);
  };

  // Подсказка живёт, пока выделения нет: как только оператор выделил строки, она лишняя.
  useEffect(() => {
    if (selectedEngines.length > 0) setTagHintVisible(false);
  }, [selectedEngines.length]);

  function openTagDialog() {
    // Ничего не выделено и очередь пуста — говорим это словами. Напечатать вместо
    // этого весь отфильтрованный список (как делает печать этикеток) значило бы
    // молча выдать сотни листов.
    if (selectedEngines.length === 0 && tagQueue.items.length === 0) {
      setTagHintVisible(true);
      return;
    }
    setTagHintVisible(false);
    setTagInitial(selectedEngines.map((e) => ({ ...e, engineId: String(e.id) })));
  }

  function renderTableHeader() {
    const allInOrder = columnLayout.order
      .map((id) => columnsById.get(id))
      .filter((col): col is EngineColumn => Boolean(col))
      // Э4.2: те же колонки двигателя, что ушли из тела (visibleColumns). Иначе
      // шапка и тело разъедутся: в шапке колонка есть, а ячеек под ней нет.
      .filter((col) => !engineOnlyColumnsHidden || !ENGINE_ONLY_COLUMN_IDS.has(col.id))
      // Э5.2c: те же колонки изделия, что ушли из тела.
      .filter((col) => !productOnlyColumnsHidden || !PRODUCT_ONLY_COLUMN_IDS.has(col.id));
    const allVisibleSelected = displayRows.length > 0 && displayRows.every((e) => selection.isSelected(String(e.id)));
    const someVisibleSelected = displayRows.some((e) => selection.isSelected(String(e.id)));
    return (
      <thead>
        <tr style={{ background: 'linear-gradient(135deg, #1d4ed8 0%, #7c3aed 120%)', color: '#fff' }}>
          <th
            style={{
              padding: 8,
              position: 'sticky',
              top: 0,
              zIndex: 2,
              borderBottom: '1px solid rgba(255,255,255,0.25)',
              width: 32,
              textAlign: 'center',
              cursor: 'pointer',
            }}
            onClick={() => {
              if (allVisibleSelected) {
                displayRows.forEach((e) => selection.toggleSelect(String(e.id)));
              } else {
                displayRows.forEach((e) => {
                  if (!selection.isSelected(String(e.id))) selection.toggleSelect(String(e.id));
                });
              }
            }}
            title={allVisibleSelected ? 'Снять выделение со всех' : 'Выделить все'}
          >
            <input
              type="checkbox"
              checked={allVisibleSelected}
              ref={(el) => {
                if (el) el.indeterminate = !allVisibleSelected && someVisibleSelected;
              }}
              onChange={() => {}}
              style={{ cursor: 'pointer', margin: 0 }}
            />
          </th>
          {numberColumnsVisible.number ? (
            <RowNumberHeaderCell style={{ padding: 8, position: 'sticky', top: 0, zIndex: 2, borderBottom: '1px solid rgba(255,255,255,0.25)' }} />
          ) : null}
          {numberColumnsVisible.groupNumber ? (
            <th
              data-col-kind="rownum"
              style={{ padding: 8, position: 'sticky', top: 0, zIndex: 2, borderBottom: '1px solid rgba(255,255,255,0.25)', textAlign: 'right' }}
              title="Номер строки внутри группы"
              aria-label="Номер строки в группе"
            >
              № в группе
            </th>
          ) : null}
          {allInOrder.map((col) => {
            const visible = columnLayout.isVisible(col.id);
            // Hidden columns render nothing at all: a placeholder <th> here had no matching
            // <td> in the body, so every column past the first hidden one sat under the wrong
            // header — headers stayed wide while the cells under them narrowed.
            if (!visible) return null;
            return (
              <ListColumnHeaderCell
                key={col.id}
                columnId={col.id}
                label={col.label}
                kind={col.kind}
                alwaysVisible={col.alwaysVisible}
                layout={columnLayout}
                columns={columnDescriptors}
                style={{
                  textAlign: col.headerAlign ?? 'left',
                  borderBottom: '1px solid rgba(255,255,255,0.25)',
                  padding: 8,
                  position: 'sticky',
                  top: 0,
                  zIndex: 2,
                  ...(col.width ? { width: col.width } : {}),
                }}
                onClick={col.sortable && col.sortKey ? () => toggleSort(col.sortKey as typeof sortKey) : undefined}
              >
                {tabletColumnLabel(col.label, col.tabletLabel)}
                {col.sortable && col.sortKey && sortArrow(col.sortKey as typeof sortKey) ? ` ${sortArrow(col.sortKey as typeof sortKey)}` : ''}
              </ListColumnHeaderCell>
            );
          })}

        </tr>
      </thead>
    );
  }

  /**
   * Ячейки колонок-номера — сквозная и групповая. Рисует их страница, а не сама таблица:
   * значение номера живёт в ряду группировки, и колонку-номер можно отключить (промт
   * КАРМАНА #164).
   */
  function renderNumberCells(number: number | null, groupNumber: number | null) {
    return (
      <>
        {numberColumnsVisible.number ? (
          <RowNumberCell n={number} style={{ borderBottom: '1px solid #f3f4f6', padding: 8 }} />
        ) : null}
        {numberColumnsVisible.groupNumber ? (
          <td data-col-kind="rownum" style={{ borderBottom: '1px solid #f3f4f6', padding: 8, textAlign: 'right' }}>
            {groupNumber ?? ''}
          </td>
        ) : null}
      </>
    );
  }

  function renderEngineCells(e: EngineListItem) {
    return (
      <>
        {visibleColumns.map((col) => (
          <td key={col.id} {...listCellKindProps(col.kind)} style={{ borderBottom: '1px solid #f3f4f6', padding: 8, textAlign: col.cellAlign ?? 'left' }}>
            {col.render(e)}
          </td>
        ))}

      </>
    );
  }

  function engineRowProps(e: EngineListItem): VirtualTableRowProps {
    const isSelected = selection.isSelected(String(e.id));
    return {
      // Маркер строки для выделения контуром (Ctrl + рамка).
      'data-list-row': 'true',
      'data-list-row-key': String(e.id),
      onClick: (event) => {
        // Shift+клик — выделение строк (для печати выделенных), обычный клик — открыть карточку.
        if (event.shiftKey) {
          event.preventDefault();
          selection.toggleSelect(String(e.id));
          return;
        }
        selection.onRowPrimaryAction(String(e.id));
        openEngine(e.id);
      },
      onContextMenu: (event) => {
        const result = selection.onRowContextMenu(event, String(e.id));
        // Меню открываем и без права на сборочный наряд: у пачки выделенных строк есть
        // своё действие — бирки, и раньше оно было бы недостижимо из ПКМ.
        if (!result.openMenu) return;
        setMenu({ x: event.clientX, y: event.clientY, targetIds: result.targetIds, bulk: result.bulk });
      },
      ...(isSelected ? { 'data-list-selected': 'true' as const } : {}),
      style: {
        cursor: 'pointer',
        // Розовая пометка утиля — общее правило `engineScrapRowStyle`. Синий выбор
        // выбранного двигателя накладывается ПОСЛЕ и перекрывает розовое (так же,
        // как в остальных списках программы).
        ...engineScrapRowStyle(e.isScrap),
        ...(isSelected ? { background: 'rgba(37, 99, 235, 0.14)' } : {}),
      },
    };
  }

  function renderTable(items: EngineListItem[], startIndex = 0) {
    return (
      <div style={{ border: '1px solid #e5e7eb', overflow: 'clip' }}>
        <table className="list-table">
          {renderTableHeader()}
          <tbody>
            {items.map((e, i) => (
              <tr key={e.id} {...engineRowProps(e)}>
                <td style={{ borderBottom: '1px solid #f3f4f6', padding: 8, textAlign: 'center', width: 32 }} onClick={(event) => event.stopPropagation()}>
                  <input
                    type="checkbox"
                    checked={selection.isSelected(String(e.id))}
                    onChange={() => selection.toggleSelect(String(e.id))}
                    style={{ cursor: 'pointer', margin: 0 }}
                    aria-label={`Выделить двигатель ${e.engineNumber ?? e.id}`}
                  />
                </td>
                {renderNumberCells(startIndex + i + 1, null)}
                {renderEngineCells(e)}
              </tr>
            ))}
            {items.length === 0 && (
              <tr>
                <td style={{ padding: 10, color: '#6b7280' }} colSpan={Math.max(1, visibleColumns.length) + 1 + numberColumnCount}>
                  {searchModeEmptyText(searchSimilar, query, 'Ничего не найдено', { hasToggle: false })}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div data-list-root="true" style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {/*
        ШАПКА СПИСКА (промт КАРМАНА #493). Три части — управляющие кнопки, фильтры и
        шаблоны — сворачиваются по отдельности, шапка сворачивается целиком (на планшете
        тогда остаются кнопки шаблонов и сам список). Состояние — настройка интерфейса
        оператора: переживает перезапуск программы и обновление, на другую машину не едет.
      */}
      <div
        data-engines-header
        data-engines-header-collapsed={header.collapsedAll ? 'true' : 'false'}
        style={{ flex: '0 0 auto' }}
      >
        <div
          data-engines-header-bar
          style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', rowGap: 6, marginBottom: 6 }}
        >
          {header.collapsedAll ? (
            <Button
              variant="outline"
              onClick={header.toggleAll}
              title="Развернуть шапку списка"
              data-engines-header-toggle="all"
            >
              Развернуть шапку
            </Button>
          ) : (
            <>
              <Button
                variant="outline"
                onClick={header.toggleAll}
                title="Свернуть шапку целиком: останутся кнопки шаблонов и список"
                data-engines-header-toggle="all"
              >
                Свернуть шапку
              </Button>
              <Button
                variant={header.isPartCollapsed('toolbar') ? 'outline' : 'ghost'}
                onClick={() => header.togglePart('toolbar')}
                title="Убрать ряд управляющих кнопок (поиск, печать, режим) — вернётся одним движением"
                data-engines-header-toggle="toolbar"
              >
                Кнопки
              </Button>
              {/* Панель фильтров открывается и сворачивается этой кнопкой (владелец
                  25.11.2026, промт КАРМАНА #151). Живёт в ряду шапки, а не в ряду
                  управляющих кнопок: ряд шапки не сворачивается целиком, и кнопка «Фильтры»
                  остаётся на экране всегда. */}
              <FacetPanelToggle usageKey="list:engines" />
              <Button
                variant={header.isPartCollapsed('templates') ? 'outline' : 'ghost'}
                onClick={() => header.togglePart('templates')}
                title="Убрать ряд кнопок шаблонов"
                data-engines-header-toggle="templates"
              >
                Шаблоны
              </Button>
            </>
          )}
          {!header.isPartCollapsed('templates') ? (
            <div
              data-engine-filter-template
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}
            >
              {/* Главный шаблон — «чистый лист»: снимает все фильтры и сбрасывает режим. */}
              <Button
                variant={selectedFilterTemplateId ? 'ghost' : 'primary'}
                onClick={applyAllFilterTemplate}
                title="Снять все фильтры и сбросить режим — показать весь список"
                data-engine-filter-template-all
              >
                {ENGINE_LIST_TEMPLATE_ALL_NAME}
              </Button>
              {filterTemplates.templates.map((t) => (
                <Button
                  key={t.id}
                  variant={selectedFilterTemplateId === t.id ? 'primary' : 'ghost'}
                  onClick={() => applyFilterTemplate(t.id)}
                  title={`Шаблон «${t.name}»: нажал — список сразу отфильтрован`}
                  data-engine-filter-template-btn={t.id}
                >
                  {t.name}
                </Button>
              ))}
              <Input
                value={filterTemplateName}
                onChange={(e) => setFilterTemplateName(e.target.value)}
                placeholder="Название шаблона"
                data-engine-filter-template-name
                style={{ fontSize: 13, width: 150 }}
              />
              <Button
                variant="ghost"
                onClick={() => void saveFilterTemplate()}
                title="Запомнить текущий отбор как шаблон: ступени, режим и отключённые фильтры. Без выбранного заказчика и договора"
                data-engine-filter-template-save
              >
                Запомнить
              </Button>
              {selectedFilterTemplateId ? (
                <Button
                  variant="ghost"
                  onClick={() => {
                    void filterTemplates.remove(selectedFilterTemplateId);
                    setSelectedFilterTemplateId('');
                  }}
                  title="Удалить выбранный шаблон"
                  data-engine-filter-template-delete
                >
                  Удалить
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
        {/* mx-page-toolbar — на планшете ряд уезжает, когда оператор листает список
            (возврат: язычок 🔍 у левого края, он же ставит курсор в поиск). */}
        {!header.collapsedAll && !header.isPartCollapsed('toolbar') ? (
        <PageToolbar layoutId="toolbar:list:engines">
        {/* Отчёт «Двигатели» живёт в разделе «Отчёты» (пресет `engines`, темы «Двигатели» и
            «Контракты») — вторая точка входа из списка только дублировала каталог. */}
        {props.canCreate && (
          <Button key="create" onClick={props.onCreate} title="Добавить двигатель">
            +Двигатель
          </Button>
        )}
        {props.canCreate && (
          // Приём изделия (Э5.2): карточка изделия — та же карточка двигателя, но с
          // видом «Изделие» (наименование, позиция номенклатуры, вид работ).
          <Button
            key="create-product"
            variant="outline"
            onClick={() => setProductIntakeOpen(true)}
            title="Принять изделие на ремонт: наименование, позиция номенклатуры, вид работ и дата приёмки"
            data-product-intake-open
          >
            +Изделие
          </Button>
        )}
        {props.canCreate && (
          <Button
            key="create-bulk"
            variant="outline"
            onClick={() => setBulkIntakeOpen(true)}
            title="Принять двигатели списком: один контрагент, договор, дата прихода и список номеров"
          >
            +Списком
          </Button>
        )}
        {/* ИИваныч в разделе (промт КАРМАНА #176, разрез 4): открывает тот же чат
            «ИИваныча» с вопросом, в котором едет контекст раздела «Двигатели». */}
        <AiSectionButton key="ai" section="engines" />
        {/* Поиск и то, что им управляет, в меню не уезжают: без них список неуправляем.
            Ширину и раздвижение задаёт общее поле (ToolbarSearchField): при фокусе оно
            накладывается поверх кнопок, без фокуса — сжимается обратно.
            `keep` — поиск и «искать везде» не уходят даже под спойлер оператора. */}
        <ToolbarPin key="search" keep>
          <ToolbarSearchField
            value={query}
            onChange={(v) => patchState({ query: v, page: 0 })}
            placeholder="Поиск по всем данным двигателя (и внутри карточек)…"
            fieldOptions={engineFieldOptions}
            fieldChoice={fieldChoice}
            onSelectField={selectField}
          />
        </ToolbarPin>

        {/* Шаблоны фильтров и кнопка «Фильтры» уехали из ряда управляющих кнопок в ряд
            шапки (промт КАРМАНА #493): шапка сворачивается по частям и целиком, и кнопки
            шаблонов обязаны пережить сворачивание — из ряда они бы не пережили. */}
        {/* Отбор по виду («ГОЗ / Гражд.») — ступень «Вид» панели фильтров (владелец
            05.12.2026): быстрая кнопка в тулбаре была второй дверью в тот же отбор, и в
            шаблонах фильтров состояние жило в ступени, а не в кнопке. */}
        <ToolbarPin key="qr">
          <EngineQrScanButton onEngineNumber={(n) => patchState({ query: n, page: 0 })} />
        </ToolbarPin>
        <ToolbarPin key="group-by">
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
            <select value={groupBy} onChange={(e) => patchState({ groupBy: e.target.value as EngineListGroupBy, page: 0 })} title="Группировать" data-engines-group-by>
              {(Object.keys(ENGINE_LIST_GROUP_BY_LABELS) as EngineListGroupBy[]).map((k) => (
                <option key={k} value={k}>
                  {ENGINE_LIST_GROUP_BY_LABELS[k]}
                </option>
              ))}
            </select>
          </label>
        </ToolbarPin>
        {/* Режим «Сейчас на заводе» (владелец 13.11.2026): та же панель, что и в отчёте, —
            только двигатели, которые сейчас на заводе, и срез ТЕКУЩЕГО заезда.
            Кнопка переехала в панель фильтров (владелец 05.12.2026): это фильтр, и он
            живёт вместе с остальными — в шапке ступени «Этапы и место». */}
        <Button key="duplicates" variant="ghost" onClick={() => setDedupeOpen(true)} title="Найти и склеить дубли двигателей">
          Поиск дублей
        </Button>
        {!isAndroidPlatform() && (
          <Button
            key="print-labels"
            variant="ghost"
            onClick={() => setLabelDialogOpen(true)}
            title="Печать QR-этикеток на тару с деталями: марка, внутренний номер, QR для поиска двигателя"
          >
            Печать этикеток
          </Button>
        )}
        {!isAndroidPlatform() && (
          <Button
            key="tags"
            variant="ghost"
            onClick={openTagDialog}
            title="Бирки на двигатель (марка, номера, заказчик, договор, даты) по ВЫДЕЛЕННЫМ строкам: 6 / 4 / 2 на листе A4"
            data-list-tags
          >
            {selectedEngines.length > 0 ? `Бирки (${selectedEngines.length})` : 'Бирки'}
          </Button>
        )}
        {!isAndroidPlatform() && (
          <Button
            key="print"
            variant="ghost"
            data-list-print
            onClick={() => setPrintDialogOpen(true)}
            title="Печать текущего списка (по фильтру или выделенных строк) с выбором полей"
          >
            Печать
          </Button>
        )}
        <ListExportButtons
          key="export"
          title={printTitle}
          columns={printColumns}
          visibleColumnIds={visibleColumns.map((c) => c.id)}
          listUiState={listState}
          rows={displayRows}
          selectedRows={displayRows.filter((e) => selection.isSelected(String(e.id)))}
          storageKey="list:engines:printFields"
          templateEntityKey="engine_list"
          series={groupedItems}
          numberColumns={numberColumnsVisible}
          rowSelected={(e) => selection.isSelected(String(e.id))}
          filtersSummary={describeFacetSelectionForRows(ENGINE_FACETS, props.engines, facets as FacetSelection, {
            search: query,
            grouping: groupBy === 'none' ? '' : ENGINE_LIST_GROUP_BY_LABELS[groupBy],
          })}
        />
      </PageToolbar>
        ) : null}
      </div>

      {/* Панель фильтров — часть шапки: при свёрнутой шапке целиком её на экране нет. */}
      {!header.collapsedAll ? (
      <div style={{ marginTop: 8, flex: '0 0 auto' }}>
        <EngineFacetFilter
          engines={facetRows}
          selection={facets}
          fields={visibleFacetFields}
          usageKey="list:engines"
          types={sheetTypes}
          stageTemplates={stageTemplates}
          {...(whereNowActive ? { hiddenFields: ['stageDate' as const] } : {})}
          nowMode={atPlantOnly}
          stepHeader={renderStageStepHeader}
          onChangeSelection={(next) => patchState({ facets: stripStageDateWhenWhereNow(next), page: 0 })}
          onChangeFields={(next) => patchState({ facetFields: next, page: 0 })}
          onReset={() => {
            resetSearchMode();
            patchState({
              facets: {},
              facetFields: [],
              customerFilter: '',
              onlyReclamation: false,
              completenessFilter: 'all',
              page: 0,
            });
          }}
          count={{ total: props.engines.length, shown: displayRows.length }}
        />
        {whereNowActive ? (
          <div className="ui-muted" style={{ fontSize: 12, marginTop: 4 }}>
            «Текущее состояние» показывает место каждого двигателя — период («Дата этапа») при нём не нужен и скрыт.
          </div>
        ) : null}
        {filterTemplates.status ? (
          <div className="ui-muted" style={{ fontSize: 12, marginTop: 4 }} data-engine-filter-template-status>
            {filterTemplates.status}
          </div>
        ) : null}
      </div>
      ) : null}

      {tagHintVisible && (
        <div
          style={{
            marginTop: 8,
            padding: '6px 10px',
            borderRadius: 8,
            background: 'rgba(245, 158, 11, 0.15)',
            color: '#92400e',
            fontSize: 13,
            flex: '0 0 auto',
          }}
        >
          Бирки печатаются на выделенные двигатели — сейчас не выделен ни один. Поставьте галочки
          в колонке слева (или Shift+клик / Shift+стрелки) и нажмите «Бирки» ещё раз.
        </div>
      )}

      {similarMode && (
        <div
          style={{
            marginTop: 8,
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

      {query.trim() && !searchSimilar && displayRows.length === 0 && (
        <div
          style={{
            marginTop: 8,
            padding: '6px 10px',
            borderRadius: 8,
            background: 'rgba(245, 158, 11, 0.15)',
            color: '#92400e',
            fontSize: 13,
            flex: '0 0 auto',
          }}
        >
          Точных совпадений нет. {SEARCH_MODE_HINT}
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'nowrap' }}>
        {/* Ряд плашек видимости колонок — между панелью фильтров и шапкой списка
            (владелец 12.11.2026): белая плашка — колонка не включена, тёмно-серая — включена
            (видна в списке и идёт на печать). Кнопки «Колонки списка» в тулбаре больше нет. */}

      </div>
      <div
        ref={containerRef}
        style={{ marginTop: 2, flex: '1 1 auto', minHeight: 0, overflow: 'auto' }}
        onScroll={onScroll}
      >
        {twoCol && groupBy === 'none' ? (
          <TwoColumnList items={displayRows} enabled renderColumn={(items, _c, _n, startIndex) => renderTable(items, startIndex)} />
        ) : (
          <VirtualTable
            scrollElementRef={containerRef}
            count={groupedItems.length}
            header={renderTableHeader()}
            renderCells={(i) => {
              const it = groupedItems[i]!;
              if (it.kind === 'group') {
                return (
                  <td colSpan={visibleColumns.length + 1 + numberColumnCount} style={{ borderBottom: '1px solid #f3f4f6', padding: 8, fontWeight: 600, background: it.depth === 0 ? '#eef2ff' : '#f8fafc' }} data-engine-group={it.key} data-engine-group-depth={it.depth}>
                    <span style={{ display: 'inline-block', paddingLeft: it.depth * 18 }}>
                      {it.depth > 0 ? '↳ ' : ''}
                      {it.label} <span className="ui-muted" style={{ fontWeight: 400 }}>· {it.count}</span>
                    </span>
                  </td>
                );
              }
              const e = it.row;
              return (
                <>
                  <td
                    style={{ borderBottom: '1px solid #f3f4f6', padding: 8, textAlign: 'center', width: 32 }}
                    onClick={(event) => event.stopPropagation()}
                  >
                    <input
                      type="checkbox"
                      checked={selection.isSelected(String(e.id))}
                      onChange={() => selection.toggleSelect(String(e.id))}
                      style={{ cursor: 'pointer', margin: 0 }}
                      aria-label={`Выделить двигатель ${e.engineNumber ?? e.id}`}
                    />
                  </td>
                  {renderNumberCells(it.number, it.groupNumber)}
                  {renderEngineCells(e)}
                </>
              );
            }}
            getRowKey={(i) => {
              const it = groupedItems[i]!;
              return it.kind === 'group' ? `g:${it.key}` : String(it.row.id);
            }}
            getRowProps={(i) => {
              const it = groupedItems[i]!;
              return it.kind === 'group' ? { 'data-engine-group': it.key } : engineRowProps(it.row);
            }}
            colCount={Math.max(1, visibleColumns.length) + 1 + numberColumnCount}
            estimateSize={previewsVisible ? 64 : 40}
            emptyState={searchModeEmptyText(searchSimilar, query, 'Ничего не найдено', { hasToggle: false })}
            columnWidths={visibleColumns.map((c) => ({ id: c.id, width: columnLayout.widthOf(c.id) }))}
            leadingColumns={1 + numberColumnCount}
          />
        )}
      </div>

      <ListLassoLayer enabled={listBehavior.lasso} onSelect={selection.selectMany} />

      {menu && menuItems.length > 0 ? (
        <ListContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => setMenu(null)} />
      ) : null}

      {props.canEditProductionProgram ? (
        <ProductionProgramAddEnginesDialog
          open={addToProgramOpen}
          engines={programAddEngines}
          onClose={() => {
            setAddToProgramOpen(false);
            setProgramAddEngines([]);
          }}
          onDone={(r) => {
            const parts = [`В план «${r.programTitle}» добавлено: ${r.added}`];
            if (r.skipped.length > 0) parts.push(`не взято: ${r.skipped.length}`);
            props.onNotify?.(parts.join(' · '), r.added > 0 ? 'info' : 'error');
          }}
        />
      ) : null}

      {props.canCreate && productIntakeOpen ? (
        // Приём изделия (Э5.2): карточка создана и записана — открываем её.
        <ProductIntakeDialog
          canViewNomenclature={props.canViewNomenclature === true}
          onClose={() => setProductIntakeOpen(false)}
          onAccepted={async (engineId) => {
            setProductIntakeOpen(false);
            await props.onRefresh();
            props.onNotify?.('Изделие принято на ремонт: карточка создана, номер выдаст сервер', 'info');
            await props.onOpen(engineId);
          }}
        />
      ) : null}

      {props.canCreate && (
        <EngineBulkIntakeDialog
          open={bulkIntakeOpen}
          canViewMasterData={props.canViewMasterData === true}
          onClose={() => setBulkIntakeOpen(false)}
          onCreated={async (r) => {
            setBulkIntakeOpen(false);
            await props.onRefresh();
            const parts = [`Заведено карточек: ${r.created}`];
            if (r.updated > 0) parts.push(`дополнено карточек: ${r.updated}`);
            if (r.skipped > 0) parts.push(`пропущено: ${r.skipped}`);
            if (r.overPlan > 0) parts.push(`сверх плана договора: ${r.overPlan}`);
            if (r.slotErrors > 0) parts.push(`без места в договоре: ${r.slotErrors} (назначьте в карточке договора)`);
            if (r.defectStageMissed > 0) {
              parts.push(`этап дефектовки не встал: ${r.defectStageMissed} (дата раньше прихода или нет права)`);
            }
            if ((r.otkApplied ?? 0) > 0) parts.push(`входной контроль ОТК поставлен: ${r.otkApplied}`);
            if ((r.otkMissed ?? 0) > 0) {
              parts.push(`входной контроль ОТК не создан: ${r.otkMissed}${r.otkError ? ` (${r.otkError})` : ''}`);
            }
            if ((r.otkConflicts ?? 0) > 0) {
              parts.push(`в карточке другой входной контроль: ${r.otkConflicts} — не перезаписывали`);
            }
            if ((r.otkStageMissed ?? 0) > 0) {
              parts.push(
                `акт ОТК лёг, а этап не встал: ${r.otkStageMissed}${r.otkStageError ? ` (${r.otkStageError})` : ''}`,
              );
            }
            if ((r.scrapApplied ?? 0) > 0) parts.push(`верхний картер в утиль: ${r.scrapApplied}`);
            if ((r.scrapMissing ?? 0) > 0) {
              parts.push(
                `утиль верхнего картера не поставлен: ${r.scrapMissing}${r.scrapError ? ` (${r.scrapError})` : ' (в марке нет такой детали)'}`,
              );
            }
            if (r.error) parts.push(r.error);
            props.onNotify?.(
              parts.join(' · '),
              r.error || r.slotErrors > 0 || r.defectStageMissed > 0 || (r.otkMissed ?? 0) > 0 || (r.otkStageMissed ?? 0) > 0 || (r.scrapMissing ?? 0) > 0
                ? 'error'
                : 'info',
            );
          }}
        />
      )}

      {dedupeOpen && (
        <EngineDedupeModal
          onClose={() => setDedupeOpen(false)}
          onOpenEngine={(id) => {
            setDedupeOpen(false);
            openEngine(id);
          }}
          onAfterMerge={() => void props.onRefresh()}
        />
      )}

      <LabelPrintDialog
        open={labelDialogOpen}
        title="Печать этикеток двигателей"
        targets={labelTargets}
        onClose={() => setLabelDialogOpen(false)}
      />

      <EngineTagPrintDialog
        open={tagInitial !== null}
        title="Бирки на двигатели"
        initial={tagInitial ?? []}
        onClose={() => setTagInitial(null)}
      />

      {printDialogOpen && (
        <ListPrintDialog
          title={printTitle}
          columns={printColumns}
          visibleColumnIds={visibleColumns.map((c) => c.id)}
          listUiState={listState}
          rows={displayRows}
          selectedRows={displayRows.filter((e) => selection.isSelected(String(e.id)))}
          storageKey="list:engines:printFields"
          templateEntityKey="engine_list"
          series={groupedItems}
          numberColumns={numberColumnsVisible}
          rowSelected={(e) => selection.isSelected(String(e.id))}
          rowBackground={(e) => engineScrapRowBackgroundPrint(e.isScrap)}
          filtersSummary={describeFacetSelectionForRows(ENGINE_FACETS, props.engines, facets as FacetSelection, {
            search: query,
            grouping: groupBy === 'none' ? '' : ENGINE_LIST_GROUP_BY_LABELS[groupBy],
          })}
          onClose={() => setPrintDialogOpen(false)}
        />
      )}

      {/* Модалка этапа из списка двигателей: та же, что в карточке и в производственной
          программе, — этап пишется в историю ремонта целиком, а не «меняет статус». */}
      {stageDialog ? (
        <ProductionProgramStageDialog
          engineLabel={stageDialog.engineLabel}
          currentStage={productionProgramEngineStage(engineById.get(stageDialog.engineId) ?? null)}
          templates={stageTemplates}
          workshops={stageWorkshops}
          initialCode={stageDialog.code}
          planDeadline={null}
          defaultWorkshopId={stageDialog.workshopId}
          onClose={() => setStageDialog(null)}
          onSubmit={submitStage}
        />
      ) : null}
    </div>
  );
}
