import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { EngineDetails, EngineDuplicateMatches, EngineInternalNumberDuplicate, FileRef, SupplyRequestItem } from '@matricarmz/shared';
import { PermissionCode, canWriteRepairHistory } from '@matricarmz/shared';
import { resolveProductSignatureSlots, type PrintSignatureSlot } from '@matricarmz/shared';
import { looksLikeIdentifier, ENGINE_DOC_FIELDS, ENGINE_EXTRA_MAIN_FIELDS, ENGINE_FLAT_FIELDS, parseContractSections, DEFAULT_CONTRACT_REPAIR_DAYS, effectiveRepairDays, buildContractSectionOptions, canonicalContractSectionKey, PRIMARY_CONTRACT_SECTION_KEY, isEavFlagSet, isEngineDoneForCountdown, compareStageRecency, STATUS_CODES, STATUS_LABELS, statusDateCode, DEFECT_NATURE_SEED_LABELS, ENGINE_INTERNAL_NUMBER_CODE, ENGINE_INTERNAL_NUMBER_YEAR_CODE, ENGINE_RESERVATION_CODE, parseEngineReservation, engineReservationState, shouldRenewEngineReservation, formatEngineReservationHolder, formatEngineReservationUntil, formatEngineInternalNumber, formatEngineRmzNumber, parseEngineInternalNumberInput, resolveEngineInternalNumberYear, isValidEngineInternalNumberYear, engineInternalNumberDuplicateMessage, arrivalPlacements, arrivalPlacementLabel, REPAIR_HISTORY_OPERATION_TYPE, buildRepairHistoryMeta, SCRAP_RESOLVE_REASONS, CONTRACT_KIND_LABELS, NOMENCLATURE_ITEM_TYPE_LABELS, PRODUCT_CARD_TYPES, PRODUCT_CARD_TYPE_LABELS, PRODUCT_WORK_KINDS, PRODUCT_WORK_KIND_LABELS, parseProductCardType, parseProductWorkKind, productNameAfterBrandChange, type ArrivalListItem, type ArrivalPlacement, type ContractKind, type ContractSectionOption, type NomenclatureItemType, type ProductCardType, type ProductWorkKind, type StatusCode } from '@matricarmz/shared';

import { Button } from '../components/Button.js';
// Кнопка «ИИваныч» в разделе — одна на всю программу (промт КАРМАНА #176, разрез 4).
import { AiSectionButton } from '../ai/AiSectionButton.js';
import { Input } from '../components/Input.js';
import { EntityCardShell } from '../components/EntityCardShell.js';
import { EngineScrapBadge } from '../components/EngineScrapBadge.js';
import { isScrapEngine } from '@matricarmz/shared';
import { SectionCard } from '../components/SectionCard.js';
import { RepairChecklistPanel } from '../components/RepairChecklistPanel.js';
import { ScrapReturnToFundDialog } from '../components/ScrapReturnToFundDialog.js';
import { ProductStockDocumentDialog } from '../components/ProductStockDocumentDialog.js';
import { ProductSignatureDialog } from '../components/ProductSignatureDialog.js';
import { productSignatureHtml } from '../utils/productSignatureHtml.js';
import { loadProductSignatureSlots } from '../services/productSignatureStore.js';
import { EngineHistoryFeedPanel } from '../components/EngineHistoryFeedPanel.js';
import { EngineVisitsPanel } from '../components/EngineVisitsPanel.js';
import { AttachmentsModule } from '../components/AttachmentsModule.js';
import { EngineReclamationTab, type EngineReclamationTabHandle, type ReclamationDraft } from '../components/EngineReclamationTab.js';
import { EngineTagPrintDialog, type EngineTagInitial, type EngineTagSource } from '../components/EngineTagPrintDialog.js';
import { buildEngineTimeline, type EngineTimelineItem } from '@matricarmz/shared';
import { DocumentHistoryPanel } from '../components/DocumentHistoryPanel.js';
import { EntityReferenceField } from '../components/EntityReferenceField.js';
import { SearchSelect, type SearchSelectOption } from '../components/SearchSelect.js';
import { DraggableFieldList } from '../components/DraggableFieldList.js';
import { escapeHtml, fileListHtml, keyValueTable, openPrintPreview } from '../utils/printPreview.js';
import { buildEngineReclamationPrintModel } from '../utils/enginePrintModel.js';
import { formatMoscowDate, formatMoscowDateTime, fromInputDateValue, toInputDateValue } from '../utils/dateUtils.js';
import { ensureAttributeDefs, orderFieldsByDefs, persistFieldOrder, type AttributeDefRow } from '../utils/fieldOrder.js';
import { CardActionBar } from '../components/CardActionBar.js';
import { buildCardActions } from '../utils/objectActions.js';
import { CardTabs } from '../components/CardTabs.js';
import type { CardCloseActions } from '../cardCloseTypes.js';
import { mapEntityRowsToSearchOptions } from '../utils/selectOptions.js';
import { loadCounterpartySearchOptions } from '../utils/counterpartyOptions.js';
import { loadContractSearchOptions } from '../utils/contractOptions.js';
import { quickCreateEntity } from '../utils/quickCreateEntity.js';
import { AssemblyReturnDialog } from '../components/AssemblyReturnDialog.js';
import { EnginePaymentsTab, type EnginePaymentsTabHandle } from '../components/EnginePaymentsTab.js';
import { placeEngineIntoContractSlot as placeEngineIntoContractSlotShared } from '../utils/engineContractSlot.js';
import { EngineDismantlePreviewDialog } from '../components/EngineDismantlePreviewDialog.js';
import { useDraftWriteGuard } from '../hooks/useDraftWriteGuard.js';
import { isAndroidPlatform } from '../platform.js';
import { useConfirm } from '../components/ConfirmContext.js';
import { formatEngineGateLabel } from '../utils/assemblyDuplicateGate.js';
import { emojiAttrs } from '../utils/labelEmoji.js';

// Заморожено 2026-05-26: «Разборка двигателя» отключена, поскольку бизнес отказался
// от потока «разборка → repair_fund → Repair-наряд» (списки деталей по маркам не актуальны,
// призраки на repair_fund накапливаются). Ремонты теперь приходуют детали как новые через
// production_release. Backend engine_dismantling сохранён для разморозки в будущем.
// См. docs/plans/_archive/workshop-template-fixes.md.
//
// 2026-08-23: разморозка рассмотрена и отклонена владельцем (D-039 в brain_matrica):
// задачу решает приход в ремфонд из реальной дефектовки (эпик «Учёт ремфонда» 28.06,
// docs/plans/_archive/repair-fund-2026-06.md). Диалог берёт строки из BOM марки — то есть
// вернул бы ровно тех «призраков», ради которых эпик делался. Даты возврата нет: если задача
// всплывёт снова, это новое решение владельца, а не отложенное это. Диалог за флагом починен
// (PR #661) и корректен на случай нового решения — но прежде чем включать, проверь, не появилась
// ли замена у того, что флаг прячет.
const FEATURE_ENGINE_DISMANTLE = false;

type LinkOpt = SearchSelectOption;

/** Вкладки карточки двигателя (реорганизация «полотенца», план reclamation-mvp-2026-07). */
export type EngineCardTab = 'main' | 'completeness' | 'defect' | 'history' | 'files' | 'passport' | 'reclamation' | 'payments' | 'docs';

/** Вкладки, которые показываются только с правом на операции. Список, а не перечисление
 * ключей в фильтре: забытый ключ открывал бы акты тому, кому их видеть нельзя. */
const OPERATIONS_ONLY_TABS = new Set<EngineCardTab>(['completeness', 'defect', 'history']);

/**
 * Вкладки, которых нет у карточки изделия или детали (Э4.2).
 *
 * «Паспорт» — паспорт ДВИГАТЕЛЯ: у изделия или детали его нет, и вкладка только шумит.
 *
 * Список — константой, а не сравнением ключей по одному (как `OPERATIONS_ONLY_TABS`):
 * перечисление ключей тихо ломается забытым ключом — новая «двигателе-специфичная»
 * вкладка откроется изделиям.
 */
const ENGINE_ONLY_TABS = new Set<EngineCardTab>(['passport']);

const ENGINE_CARD_TABS: { key: EngineCardTab; label: string }[] = [
  { key: 'main', label: 'Основное' },
  // Один лист деталей, но два акта — у каждого своя вкладка (владелец 16.09.2026: «Детали и
  // акты» были перегружены). Панель под ними ОДНА: лист общий, и два экземпляра затирали бы
  // правки друг друга.
  { key: 'completeness', label: 'Акт комплектности' },
  { key: 'defect', label: 'Акт разборки/дефектовки' },
  { key: 'history', label: 'История ремонта' },
  // История заездов переехала в «Основное» (владелец 20.11.2026): заезды — раскрывающиеся
  // разделы «Заезд 1», «Заезд 2»… внутри карточки, свежие сверху.
  { key: 'files', label: 'Фото и документы' },
  // Паспорт двигателя (владелец 02.10.2026): пока только скан-файлы, поля и печать — позже.
  { key: 'passport', label: 'Паспорт' },
  // Платежи по договору: домен `contractPayments` подключён к мосту планшета
  // (промт КАРМАНА #142), поэтому вкладка доступна и там — по тем же правам,
  // что на компьютере.
  { key: 'payments', label: 'Платежи' },
  { key: 'reclamation', label: 'Рекламация' },
  { key: 'docs', label: 'Отчётные документы' },
];


function normalizeForMatch(s: string) {
  return String(s ?? '').trim().toLowerCase();
}

/** Proactive «похожий двигатель уже есть» hint under the engine_number field (#317).
 * Ф2 (повторный заезд): на создании exact-дубль предлагает три пути (рекламация /
 * повторный заезд / коллизия номера); при взведённом флаге баннер превращается в
 * нейтральную панель «прежние заезды с этим номером». */
function EngineDuplicateHint(props: {
  matches: EngineDuplicateMatches;
  showSimilar?: boolean;
  onOpenEngine?: (engineId: string) => void;
  bypassFlagSet?: boolean;
  canChoosePath?: boolean;
  onChooseReclamation?: (engineId: string) => void;
  onChooseRepeatArrival?: (previousEngineId: string) => void;
  onChooseCollision?: () => void;
}) {
  const { exact, similar } = props.matches;
  const isExact = exact.length > 0;
  // Exact (red) is a hard duplicate guard — always shown. Similar (amber «возможно,
  // похожий») is advisory and only meaningful while CREATING a new engine, so it is
  // gated behind showSimilar.
  const list = isExact ? exact : props.showSimilar ? similar : [];
  if (list.length === 0) return null;
  const asArrivals = isExact && props.bypassFlagSet === true;
  const tone = asArrivals
    ? { bg: 'rgba(37, 99, 235, 0.08)', border: 'rgba(37, 99, 235, 0.35)', fg: '#1d4ed8', icon: '🔁' }
    : isExact
      ? { bg: '#fef2f2', border: '#fecaca', fg: '#b91c1c', icon: '⛔' }
      : { bg: '#fffbeb', border: '#fde68a', fg: '#b45309', icon: '⚠️' };
  const title = asArrivals
    ? `Прежние заезды с этим номером (${exact.length})`
    : isExact
      ? `Двигатель с таким номером уже есть (${exact.length})`
      : `Возможно, похожий двигатель уже есть (${similar.length})`;
  const showPaths = isExact && !asArrivals && props.canChoosePath === true;
  const pathBtnStyle: React.CSSProperties = {
    background: '#fff',
    border: '1px solid #d1d5db',
    borderRadius: 6,
    padding: '5px 10px',
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
    color: '#111827',
    whiteSpace: 'nowrap',
    flexShrink: 0,
  };
  // Владелец 22.09.2026: оператор «всё равно создаёт дубль». Причина не в гейте, а в том,
  // что единственный путь без побочных эффектов — просто открыть найденную карточку — был
  // спрятан за формулировкой «Открыть по рекламации»: у кого не рекламация, тот проходил
  // мимо и заводил второй двигатель через «повторный заезд». Поэтому переход вынесен
  // отдельным первым вариантом и единственный нарисован заливкой: он должен читаться как
  // действие по умолчанию, а остальные — как частные случаи.
  const primaryBtnStyle: React.CSSProperties = {
    ...pathBtnStyle,
    background: '#2563eb',
    border: '1px solid #1d4ed8',
    color: '#ffffff',
    padding: '7px 14px',
    fontSize: 13,
  };
  const openExistingButton =
    props.onOpenEngine && exact[0] ? (
      <button type="button" style={primaryBtnStyle} onClick={() => props.onOpenEngine?.(exact[0]!.id)}>
        Открыть существующий двигатель →
      </button>
    ) : null;
  // Понятный путь-выбор: заголовок + строка на каждый случай с человеческим описанием
  // последствия (не только тултип), чтобы оператор сразу понял, что нажать.
  function pathRow(opts: { emphasize?: boolean; title: string; desc: string; button: React.ReactNode }): React.ReactNode {
    // Вертикальная раскладка (заголовок → описание → кнопка): контейнер подсказки узкий
    // (сидит в ячейке поля номера), и горизонтальный ряд «текст | кнопка» ужимал описание
    // до переноса по одному слову. Стек читается при любой ширине.
    return (
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          padding: '8px 10px',
          borderRadius: 8,
          background: opts.emphasize ? 'rgba(37, 99, 235, 0.08)' : '#ffffff',
          border: opts.emphasize ? '1.5px solid rgba(37, 99, 235, 0.5)' : '1px solid #e5e7eb',
        }}
      >
        <div style={{ fontWeight: 700, color: '#111827', fontSize: 12.5 }}>{opts.title}</div>
        <div style={{ color: '#4b5563', fontSize: 11.5, lineHeight: 1.35 }}>{opts.desc}</div>
        <div style={{ display: 'flex' }}>{opts.button}</div>
      </div>
    );
  }
  return (
    <div
      style={{
        marginTop: 6,
        // width:100% чтобы блок занимал ширину ячейки поля (родитель-flex иначе ужимает его
        // до min-content и описания путей ломаются по одному слову в строку); cap шире для
        // читаемости путь-выбора.
        width: '100%',
        maxWidth: showPaths ? '62ch' : '48ch',
        boxSizing: 'border-box',
        padding: '8px 10px',
        background: tone.bg,
        border: `1px solid ${tone.border}`,
        borderRadius: 8,
        fontSize: 12,
        color: tone.fg,
      }}
    >
      <div style={{ fontWeight: 600, marginBottom: 4 }}>
        {tone.icon} {title}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
        {list.map((c) => (
          <div key={c.id} style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
            <span style={{ fontWeight: 600 }}>{c.engineNumber}</span>
            {c.engineBrand ? <span style={{ color: 'var(--subtle)' }}>{c.engineBrand}</span> : null}
            {props.onOpenEngine ? (
              <button
                type="button"
                onClick={() => props.onOpenEngine?.(c.id)}
                style={{
                  // Ссылка-действие — слева, рядом с номером двигателя (владелец
                  // 24.11.2026: управляющие кнопки влево). `marginLeft: 'auto'`
                  // прижимала её к правому краю узкой подсказки.
                  background: 'none',
                  border: 'none',
                  color: '#2563eb',
                  cursor: 'pointer',
                  fontSize: 12,
                  textDecoration: 'underline',
                  padding: 0,
                }}
              >
                Открыть
              </button>
            ) : null}
          </div>
        ))}
      </div>
      {/* Точное совпадение без выбора пути (уже сохранённая карточка либо нет права на правку):
          кроме мелкой ссылки «Открыть» в строке списка перехода не было вовсе. При showPaths
          кнопка не дублируется — она же стоит первой строкой выбора ниже. */}
      {isExact && !asArrivals && !showPaths && openExistingButton ? (
        <div style={{ marginTop: 8, display: 'flex' }}>{openExistingButton}</div>
      ) : null}
      {showPaths && (
        <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontWeight: 700, color: '#111827' }}>Такой номер уже есть в базе. Что это за случай?</div>
          {openExistingButton
            ? pathRow({
                emphasize: true,
                title: 'Это тот же двигатель — он уже заведён',
                desc: 'Создавать ничего не нужно: открываем существующую карточку и работаем в ней. Ни повторного заезда, ни коллизии номера не помечаем.',
                button: openExistingButton,
              })
            : null}
          {props.onChooseReclamation && exact[0]
            ? pathRow({
                title: 'Возврат по рекламации',
                desc: 'Тот же двигатель вернулся по гарантии/рекламации на доработку — работаем в существующей карточке.',
                button: (
                  <button type="button" style={pathBtnStyle} onClick={() => props.onChooseReclamation?.(exact[0]!.id)}>
                    Открыть по рекламации
                  </button>
                ),
              })
            : null}
          {props.onChooseRepeatArrival && exact[0]
            ? pathRow({
                title: 'Повторный заезд — новый ремонт',
                desc: 'Тот же двигатель снова привезли на отдельный ремонт (возможно, другой заказчик/договор). Эта карточка станет новым независимым заездом с тем же номером — история прежнего сохранится.',
                button: (
                  <button type="button" style={pathBtnStyle} onClick={() => props.onChooseRepeatArrival?.(exact[0]!.id)}>
                    Это повторный заезд
                  </button>
                ),
              })
            : null}
          {props.onChooseCollision
            ? pathRow({
                title: 'Другой двигатель',
                desc: 'Физически другой двигатель, номер случайно совпал. Карточка будет помечена «коллизия номера».',
                button: (
                  <button type="button" style={pathBtnStyle} onClick={() => props.onChooseCollision?.()}>
                    Это другой двигатель
                  </button>
                ),
              })
            : null}
        </div>
      )}
    </div>
  );
}

// Шаг 8/3: ручные галки статусов убраны из карточки целиком (единый список этапов —
// теперь единственный ввод; старые значения лежат замороженными в EAV и читаются
// печатью). Порядок ниже оставлен ради ensureAttributeDefs (дефы нужны чтениям)
// и замороженной печати.
/**
 * Где в развороте статусов стоит дата отгрузки: накладная отгрузки вставляется сразу
 * после неё, поэтому блок статусов режется пополам (см. desired в карточке).
 */
const SHIPMENT_SPLIT = 4;

/** Плоские поля вкладки «Основное», у которых своё место — вплотную к своей дате. */
const MAIN_FIELD_EXTRA_ORDER = ['arrival_invoice', 'shipment_invoice'];

/**
 * Порядок этих полей на вкладке «Основное» (`defaultOrder` в mainFieldItems):
 * приход — 51, сразу за датой прихода (50); отгрузка — 56, сразу за датой отгрузки (55)
 * и перед датой приёмки заказчиком (57).
 */
const MAIN_FIELD_EXTRA_DEFAULT_ORDER: Record<string, number> = { arrival_invoice: 51, shipment_invoice: 56 };

const STATUS_DISPLAY_ORDER: StatusCode[] = [
  'status_storage_received',
  'status_repair_started',
  'status_repaired',
  'status_customer_sent',
  'status_customer_accepted',
  // Утильная ветка — в конце: «Признан утильным» ставится по дефектовке (снимает блок
  // выдачи наряда на сборку), «Утиль — отправлен заказчику» — терминальный исход.
  'status_scrap_confirmed',
  'status_rework_sent',
];

function normalizeDateInput(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value == null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatDateLabel(v: string): string {
  const ms = fromInputDateValue(v);
  if (!ms) return '';
  return formatMoscowDate(ms);
}

function statusPrintValue(flag: boolean, dateMs: number | null | undefined): string {
  const yn = flag ? 'Да' : 'Нет';
  const dateLabel = toInputDateValue(dateMs);
  if (!flag || !dateLabel) return yn;
  return `${yn} ${formatDateLabel(dateLabel)}`;
}

function printEngineReport(
  engine: EngineDetails,
  context?: {
    engineNumber?: string;
    engineBrand?: string;
    arrivalDate?: string;
    customer?: string;
    contract?: string;
  },
  orderedRows?: Array<[string, string]>,
  extraSections?: Array<{ id: string; title: string; html: string }>,
  // Э7.1 (совет Печатника 2026-12-21): у карточки ИЗДЕЛИЯ своя форма — свой заголовок и
  // подзаголовок. Отдельную печатную систему не заводим: тот же путь печати, другой бланк.
  options?: { title?: string; subtitle?: string },
) {
  const attrs = engine.attributes ?? {};
  const mainRows: Array<[string, string]> =
    orderedRows && orderedRows.length > 0
      ? orderedRows
      : [
          ['Номер двигателя', String(context?.engineNumber ?? attrs.engine_number ?? '')],
          [
            'Внутренний номер',
            formatEngineInternalNumber(
              String(attrs[ENGINE_INTERNAL_NUMBER_CODE] ?? ''),
              attrs[ENGINE_INTERNAL_NUMBER_YEAR_CODE],
            ),
          ],
          ['Марка двигателя', String(context?.engineBrand ?? attrs.engine_brand ?? '')],
          ['Дата прихода', String(context?.arrivalDate ?? formatDateLabel(toInputDateValue(attrs.arrival_date as number | null | undefined)) ?? '')],
          ['Контрагент', String(context?.customer ?? attrs.customer_id ?? '')],
          ['Контракт', String(context?.contract ?? attrs.contract_id ?? '')],
        ];

  const subtitle =
    options?.subtitle ?? (context?.engineNumber ?? attrs.engine_number ? `Номер: ${String(context?.engineNumber ?? attrs.engine_number)}` : '');

  openPrintPreview({
    title: options?.title ?? 'Карточка двигателя',
    ...(subtitle ? { subtitle } : {}),
    sections: [
      { id: 'main', title: 'Основное', html: keyValueTable(mainRows) },
      ...(extraSections ?? []),
      { id: 'files', title: 'Файлы', html: fileListHtml(attrs.attachments) },
    ],
  });
}

export function EngineDetailsPage(props: {
  engineId: string;
  engine: EngineDetails;
  onReload: () => Promise<void>;
  onEngineUpdated: () => Promise<void>;
  canEditEngines: boolean;
  currentUserId: string;
  currentUserRole: string;
  canViewOperations: boolean;
  canEditOperations: boolean;
  /**
   * Право заполнять этапы работ (`work_sheets.edit`). Метку этапа ремонта пишет
   * либо узкий круг с этим правом, либо мастер с `operations.edit` — дизъюнкция
   * та же, что на сервере (план #114, шаг 24).
   */
  canEditWorkSheets?: boolean;
  canPrintEngineCard: boolean;
  canViewMasterData: boolean;
  canEditMasterData: boolean;
  /**
   * Право видеть справочник номенклатуры (`erp.dictionary.view`).
   *
   * Справочник номенклатуры — отдельный модуль ERP, и сервер отбивает его
   * списком своим правом (`warehouse:nomenclature:list` ⇒ `erp.dictionary.view`).
   * Без него поле «Позиция номенклатуры» показывается только ЗНАЧЕНИЕМ — выбирать
   * позицию оператор не может, и молчащий пустой пикер был бы worse.
   */
  canViewNomenclature?: boolean;
  canExportReports?: boolean;
  canViewFiles: boolean;
  canUploadFiles: boolean;
  /** Право «Журнал действий» — открывает историю изменений этой карточки. */
  canViewAudit?: boolean;
  canConfirmEngineDisassemble?: boolean;
  canAssemblyReturn?: boolean;
  /**
   * Промт КАРМАНА #483: право вести складские документы (`erp.documents.post`) — им
   * двигается склад, в том числе возврат детали из утиля в ремонтный фонд.
   */
  canPostWarehouseDocs?: boolean;
  /**
   * Право `erp.documents.edit` (Э6.1b): приход изделия заводит складской документ —
   * без этого права кнопки нет, а сервер всё равно отобьёт документ.
   */
  canEditWarehouseDocs?: boolean;
  /** Открыть складской документ (карточку документа) — из окна прихода изделия. */
  onOpenStockDocument?: (id: string) => void;
  currentUserProfile?: { fullName: string; position: string } | null;
  onOpenEngine?: (engineId: string) => void;
  /** Ф2: открыть карточку другого двигателя сразу на вкладке «Рекламация» (путь «рекламация» из подсказки о дубле). */
  onOpenEngineReclamation?: (engineId: string) => void;
  onOpenEngineBrand?: (engineBrandId: string) => void;
  onOpenCounterparty?: (counterpartyId: string) => void;
  onOpenContract?: (contractId: string) => void;
  onOpenSupplyRequest?: (supplyRequestId: string) => void;
  canCreateSupplyRequest?: boolean;
  /** Ф5: Repair-наряд из строк «свой ремонт» в списке деталей. */
  canCreateWorkOrder?: boolean;
  onOpenWorkOrder?: (workOrderId: string) => void;
  onOpenWorkSheet?: (id: string, title?: string) => void;
  onClose: () => void;
  registerCardCloseActions?: (actions: CardCloseActions | null) => void;
  requestClose?: () => void;
  initialTab?: EngineCardTab;
}) {
  const [dismantleOpen, setDismantleOpen] = useState(false);
  /** Диалог печати бирки на этот двигатель (раскладку 6/4/2 он помнит сам). */
  const [engineTagOpen, setEngineTagOpen] = useState(false);
  // Входной набор диалога бирок: эта карточка добирается в общую очередь печати.
  const [engineTagInitial, setEngineTagInitial] = useState<EngineTagInitial[] | null>(null);
  // Ф2 advisory-резерв. Истечение зависит от ЧАСОВ, а не от прихода данных, поэтому
  // отдельный минутный тик: useLiveDataRefresh (12 с) обновляет только данные.
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [overrideUnlock, setOverrideUnlock] = useState(false);
  const [reservationBusy, setReservationBusy] = useState(false);
  useEffect(() => {
    const id = setInterval(() => setNowTick(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    setOverrideUnlock(false);
  }, [props.engine.id]);
  const reservation = parseEngineReservation(props.engine.attributes?.[ENGINE_RESERVATION_CODE]);
  const reservationState = engineReservationState(reservation, {
    nowMs: nowTick,
    viewerUserId: props.currentUserId,
  });
  const reservedByOther = reservationState === 'other' && !overrideUnlock;
  const canEditEnginesEff = props.canEditEngines && !reservedByOther;
  const canEditOperationsEff = props.canEditOperations && !reservedByOther;
  // Метка этапа ремонта и ручная запись — разные права, и смотрят они на ту же
  // таблицу, что и сервер (`shared/src/domain/repairHistoryWriteGate.ts`, план #114,
  // шаг 24). Прежний UI-гейт был `engines.edit`: технолог видел кнопку, а сервер
  // резал строку (`forbidden:repair_history_entry`) — запись оставалась только на
  // планшете («нажал, а не уехало»).
  const repairHistoryPerms = {
    [PermissionCode.WorkSheetsEdit]: props.canEditWorkSheets === true,
    [PermissionCode.OperationsEdit]: props.canEditOperations === true,
  };
  const canEditStageEff = canWriteRepairHistory(repairHistoryPerms, 'stage') && !reservedByOther;
  const canEditManualEff = canWriteRepairHistory(repairHistoryPerms, 'manual') && !reservedByOther;
  // Вкладка «Рекламация» без права правки прежде показывала только строку «двигатель не
  // принят» — кнопки нет, причины нет, и оператор читает это как поломку программы
  // (реальный запрос владельца 2026-08-20). Называем причину и что делать.
  const reclamationReadOnlyNote = (
    <div style={{ color: '#64748b', fontSize: 12, maxWidth: '64ch' }}>
      {props.canEditEngines
        ? 'Только просмотр: карточка занята другим пользователем.'
        : 'Только просмотр: нет права «Создание/редактирование двигателей». Попросите администратора выдать его — без него кнопка «Принять по рекламации» не появится.'}
    </div>
  );
  const isAdminViewer = props.currentUserRole === 'admin' || props.currentUserRole === 'superadmin';
  const runReservation = async (action: 'acquire' | 'release', pendingText: string) => {
    if (reservationBusy) return;
    setReservationBusy(true);
    setSaveStatus(pendingText);
    try {
      const r =
        action === 'acquire'
          ? await window.matrica.engines.reservation.acquire(props.engineId)
          : await window.matrica.engines.reservation.release(props.engineId);
      if (!r.ok) {
        setSaveStatus(`Ошибка: ${r.error}`);
        return;
      }
      setSaveStatus(r.queued ? 'Нет связи — двигатель освободится при синхронизации' : '');
      setNowTick(Date.now());
      await props.onReload();
    } catch (e) {
      setSaveStatus(`Ошибка: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setReservationBusy(false);
    }
  };
  const [returnOpen, setReturnOpen] = useState(false);
  const { pickChoice, promptText } = useConfirm();
  const [engineNumber, setEngineNumber] = useState(String(props.engine.attributes?.engine_number ?? ''));
  const [dupMatches, setDupMatches] = useState<EngineDuplicateMatches>({ exact: [], similar: [] });
  // "New engine" = the card was opened with an empty number (freshly created). Captured
  // once per engine open (ref-guarded below) so the similar-dup hint shows throughout the
  // create session but not when editing an already-numbered engine.
  const [isNewEngine, setIsNewEngine] = useState(false);
  const [engineBrand, setEngineBrand] = useState(String(props.engine.attributes?.engine_brand ?? ''));
  const [engineBrandId, setEngineBrandId] = useState(String(props.engine.attributes?.engine_brand_id ?? ''));
  // Последняя непустая марка: при вводе новой марки EntityReferenceField сначала
  // шлёт onChange(null) (сброс выбранного), и state engineBrand очищается раньше,
  // чем придёт выбор новой марки. Без этой памяти правило автоподстановки теряло
  // «прежнюю марку» и не заменяло автозначение на новую (найдено CDP-смоуком T9).
  const lastBrandLabelRef = useRef(engineBrand);
  useEffect(() => {
    if (engineBrand.trim()) lastBrandLabelRef.current = engineBrand;
  }, [engineBrand]);
  // Внутренний номер («клеймо» из журнала дефектовки) + год присвоения: годовая нумерация
  // сбрасывается, уникальна только пара. Год — строка, т.к. это ввод в <Input>.
  const [internalNumber, setInternalNumber] = useState(
    String(props.engine.attributes?.[ENGINE_INTERNAL_NUMBER_CODE] ?? ''),
  );
  const [internalNumberYear, setInternalNumberYear] = useState(
    String(props.engine.attributes?.[ENGINE_INTERNAL_NUMBER_YEAR_CODE] ?? ''),
  );
  const [internalDup, setInternalDup] = useState<EngineInternalNumberDuplicate | null>(null);
  const [arrivalDate, setArrivalDate] = useState(
    toInputDateValue(props.engine.attributes?.arrival_date as number | null | undefined),
  );

  const [customerId, setCustomerId] = useState(String(props.engine.attributes?.customer_id ?? ''));
  // Ручной вид двигателя (второй источник приоритета: договор → карточка → контрагент).
  // Живёт, пока у двигателя нет договора; договор его перебивает. Пустая строка — «вид не
  // задан» (в отличие от null: пустая строка доезжает до сервера как явное снятие вида).
  const [engineKind, setEngineKind] = useState(() => String(props.engine.attributes?.engine_kind ?? ''));
  // Карточка продукции (заказ владельца 17.12.2026, шаг Э2.4б): вид экземпляра,
  // наименование изделия и вид работ.
  //
  // Вид экземпляра — «пусто ⇒ двигатель»: у карточек, заведённых до 17.12.2026,
  // поля нет, и это НЕ переписывается (переписать — значило бы переписать живую
  // историю завода). Поэтому пустое значение в запись не уходит: выбор
  // «Двигатель» у такой карточки — это уже то же, что лежит.
  const [productType, setProductType] = useState<ProductCardType>(
    () => parseProductCardType(props.engine.attributes?.product_type) ?? 'engine',
  );
  const [productName, setProductName] = useState(() => String(props.engine.attributes?.product_name ?? ''));
  const [workKind, setWorkKind] = useState<ProductWorkKind | ''>(
    () => parseProductWorkKind(props.engine.attributes?.work_kind) ?? '',
  );
  // Э7.3 (решение владельца 21.12.2026): печатная карточка изделия имеет блок
  // «Подписи» — кто подписывает, оператор выбирает здесь, в карточке (окно печати
  // состав не правит). Состав лежит в личном шаблоне печати; нет прав или сервера —
  // печатаются роли по умолчанию.
  // `null` — состав ещё не загружено (или прав нет): печать идёт с ролями по умолчанию;
  // пустой массив — оператор снял все подписи, и это УВАЖАЕТСЯ (общее правило подписей).
  const [signatureSlots, setSignatureSlots] = useState<PrintSignatureSlot[] | null>(null);
  const [signatureDialogOpen, setSignatureDialogOpen] = useState(false);
  // Позиция номенклатуры экземпляра (марка, деталь, изделие) — заказ владельца
  // 17.12.2026: «в карточке двигателя выбирать не только марку двигателя но и
  // другие типы номенклатуры».
  //
  // Список позиций грузится ЛЕНИВО — по первому клику в поле: в реплике их
  // больше двух тысяч, и тянуть их при каждом открытии карточки — работа впустую.
  // Источник — локальная реплика номенклатуры (`warehouse:nomenclature:list`
  // отдаёт её, когда сервер недоступен) ⇒ пикер работает и без сети.
  const [nomenclatureId, setNomenclatureId] = useState(() =>
    String(props.engine.attributes?.nomenclature_id ?? ''),
  );
  const [nomenclatureOptions, setNomenclatureOptions] = useState<SearchSelectOption[]>([]);
  const [nomenclatureLoading, setNomenclatureLoading] = useState(false);
  const nomenclatureRequestedRef = useRef(false);
  const loadNomenclatureOptions = useCallback(async () => {
    if (nomenclatureRequestedRef.current) return;
    if (!props.canViewNomenclature) return;
    nomenclatureRequestedRef.current = true;
    setNomenclatureLoading(true);
    try {
      // Страницами — как в общем загрузчике номенклатуры: молча обрезанный
      // список (позиций больше потолка) показал бы оператору не все варианты.
      const pageSize = 500;
      let offset = 0;
      const merged: Array<{ id?: unknown; name?: unknown; code?: unknown; itemType?: unknown }> = [];
      for (;;) {
        const res = await window.matrica.warehouse.nomenclatureList({
          isActive: true,
          limit: pageSize,
          offset,
        });
        if (!res?.ok) {
          nomenclatureRequestedRef.current = false;
          return;
        }
        const batch = (res.rows ?? []) as Array<{ id?: unknown; name?: unknown; code?: unknown; itemType?: unknown }>;
        merged.push(...batch);
        if (!res.hasMore || batch.length === 0) break;
        offset += pageSize;
        if (offset > 100_000) break;
      }
      setNomenclatureOptions(
        merged.map((row) => ({
          id: String(row.id ?? ''),
          label: `${String(row.name ?? '')}${row.code ? ` (${String(row.code)})` : ''}`,
          hintText: NOMENCLATURE_ITEM_TYPE_LABELS[(String(row.itemType ?? '') || 'material') as NomenclatureItemType] ?? '',
        })),
      );
    } catch {
      nomenclatureRequestedRef.current = false;
    } finally {
      setNomenclatureLoading(false);
    }
  }, [props.canViewNomenclature]);
  // Список позиций нужен и для подписи сохранённой позиции: без него поле
  // выглядит пустым, и оператор решил бы, что позиция не сохранена.
  useEffect(() => {
    if (!nomenclatureId) return;
    void loadNomenclatureOptions();
  }, [nomenclatureId, loadNomenclatureOptions]);
  const nomenclatureLabel = useMemo(
    () => nomenclatureOptions.find((option) => option.id === nomenclatureId)?.label ?? '',
    [nomenclatureOptions, nomenclatureId],
  );
  // Вид договора двигателя — из его секций. Договор перебивает ручное значение, поэтому
  // оператор должен видеть, откуда взялся показанный вид.
  const [contractKind, setContractKind] = useState<ContractKind | null>(null);
  const [contractId, setContractId] = useState(String(props.engine.attributes?.contract_id ?? ''));
  // Ключ секции держим каноническим (`primary` / «ДС {seq}»): в старых записях тут
  // лежал номер договора, и он переставал совпадать с секцией, как только номер правили.
  const [contractSectionNumber, setContractSectionNumber] = useState(
    canonicalContractSectionKey(props.engine.attributes?.contract_section_number as string | null | undefined),
  );
  const [contractSectionOptions, setContractSectionOptions] = useState<ContractSectionOption[]>([]);
  // Секции договора — не снимок «на момент открытия карточки»: ДС заводят в карточке договора,
  // пока эта карточка уже открыта, а без перезапроса список остаётся прежним до сохранения
  // двигателя (владелец 21.10.2026). Тик перезапрашивает секции, когда оператор тянется к
  // выбору ДС и когда окно возвращается в фокус.
  const [contractSectionsTick, setContractSectionsTick] = useState(0);
  const [contractSectionsState, setContractSectionsState] = useState<'idle' | 'loading' | 'error'>('idle');
  const refreshContractSections = useCallback(() => setContractSectionsTick((n) => n + 1), []);
  // Подпись секции для оператора: ключ служебный, показываем номер договора / «ДС N».
  const contractSectionLabel =
    contractSectionOptions.find((o) => o.id === contractSectionNumber)?.label ??
    (contractSectionNumber === PRIMARY_CONTRACT_SECTION_KEY ? 'Основной договор' : contractSectionNumber);
  // C-#8: контрагент стал первичным (выбирается пользователем), контракт фильтруется по нему.
  // Эффект загрузки контракта читает свежий customerId через ref — иначе пришлось бы добавить
  // customerId в deps и эффект перезапускался бы на каждый выбор контрагента.
  const customerIdRef = useRef(customerId);
  customerIdRef.current = customerId;
  // Заказчик, вычисленный из договора. Решение владельца 07.09: договор — источник истины,
  // и при перецепке двигателя заказчик едет за ним сам. Поле карточки остаётся запасным
  // путём (у 1149 двигателей договора нет вовсе) и при выбранном договоре не переписывается:
  // прежнее значение остаётся в базе следом, но нигде не показывается.
  const [contractCustomerId, setContractCustomerId] = useState('');
  const effectiveCustomerId = contractCustomerId || customerId;
  // Срок ремонта по договору — для бирки: крайний день ремонта в карточке взять неоткуда
  // (строка списка его уже несёт, карточка — нет). Читаем из тех же секций, что грузятся
  // ради разделов; без договора остаётся общее умолчание.
  const [contractRepairDays, setContractRepairDays] = useState<number>(DEFAULT_CONTRACT_REPAIR_DAYS);
  const [lastActivityAt, setLastActivityAt] = useState<number | null>(null);
  // Справочник цехов для этапов ремонта (EngineHistoryFeedPanel правит цех строк
  // истории). Сам двигатель к цеху не привязан (2026-10): workshop_id убран из «Основного».
  const [workshopOptions, setWorkshopOptions] = useState<LinkOpt[]>([]);
  const [statusFlags, setStatusFlags] = useState<Partial<Record<StatusCode, boolean>>>(() => {
    const attrs = props.engine.attributes ?? {};
    const out: Partial<Record<StatusCode, boolean>> = {};
    for (const c of STATUS_CODES) {
      out[c] = isEavFlagSet(attrs[c]);
    }
    return out;
  });
  const [statusDates, setStatusDates] = useState<Partial<Record<StatusCode, number | null>>>(() => {
    const attrs = props.engine.attributes ?? {};
    const out: Partial<Record<StatusCode, number | null>> = {};
    for (const c of STATUS_CODES) {
      out[c] = normalizeDateInput(attrs[statusDateCode(c)]);
    }
    return out;
  });
  // Последнее датированное место в едином списке — для гашения отсчёта во вкладке
  // платежей (шаг 8/2; замороженные флаги выше — история, а не факт). Обновляется
  // при записи истории (onChanged панели ниже) и при фоновом reload/sync.
  const [lastStage, setLastStage] = useState<{ code: string; at: number | null } | null>(null);
  // Дата этапа «Разборка/Дефектовка» из единого списка — подставляется в поле
  // «Дата разборки/дефектовки» акта, если поле пусто (решение владельца 07.10.2026:
  // «если где-то введён этап разборки/дефектовки кроме акта, дата подставляется и в
  // Акт»). Акт от этого НЕ считается проведённым: проведение — отдельная кнопка.
  const [defectStageAt, setDefectStageAt] = useState<number | null>(null);
  const reloadLastStage = useCallback(async () => {
    try {
      const r = await window.matrica.workSheets.stages.list(props.engineId);
      if (!r.ok) return;
      let best: { code: string; at: number | null } | null = null;
      let shippedAt: number | null = null;
      let acceptedAt: number | null = null;
      let defectAt: number | null = null;
      for (const row of r.rows) {
        if (typeof row.at !== 'number' || !Number.isFinite(row.at) || row.at <= 0) continue;
        // Одна правда с отчётами и фильтрами (09.10.2026): день, внутри дня — приоритет,
        // а не голый max ms (полночь ручной даты проигрывала моменту нажатия того же дня).
        if (!best || compareStageRecency({ code: row.code, at: row.at }, best) > 0) best = { code: row.code, at: row.at };
        if (row.code === 'shipped' && shippedAt === null) shippedAt = row.at;
        if (row.code === 'accepted' && acceptedAt === null) acceptedAt = row.at;
        if (row.code === 'disassembly_defect' && defectAt === null) defectAt = row.at;
      }
      setLastStage(best);
      setDefectStageAt(defectAt);
      // PR-I: этапы → «Основное»: если в EAV дата пуста, а этап есть — показываем дату этапа.
      // Правки оператора не затираем: только когда сессия чистая.
      if (!sessionHadChanges.current && (shippedAt !== null || acceptedAt !== null)) {
        setStatusDates((prev) => {
          const next = { ...prev };
          let changed = false;
          if (shippedAt !== null && !(typeof prev.status_customer_sent === 'number' && prev.status_customer_sent > 0)) {
            next.status_customer_sent = shippedAt;
            changed = true;
          }
          if (acceptedAt !== null && !(typeof prev.status_customer_accepted === 'number' && prev.status_customer_accepted > 0)) {
            next.status_customer_accepted = acceptedAt;
            changed = true;
          }
          return changed ? next : prev;
        });
      }
    } catch {
      // этапы недоступны — countdown идёт по флагам, как раньше
    }
  }, [props.engineId]);
  useEffect(() => {
    void reloadLastStage();
  }, [reloadLastStage, props.engine.updatedAt]);

  // Рекламация (EAV, план reclamation-mvp-2026-07 Ф1) — редактируется на вкладке
  // «Рекламация», сохраняется тем же батчем saveAllAndClose.
  const [reclFlag, setReclFlag] = useState(Boolean(props.engine.attributes?.reclamation_flag));
  const [reclAcceptedDate, setReclAcceptedDate] = useState(
    toInputDateValue(props.engine.attributes?.reclamation_accepted_date as number | null | undefined),
  );
  const [reclCustomerReason, setReclCustomerReason] = useState(String(props.engine.attributes?.reclamation_customer_reason ?? ''));
  // Переделка 2026-08: «Вердикт после разбора» и «Статус ремонта» выведены из обращения,
  // на их месте — текст фактического дефекта, характер дефекта и реквизиты акта.
  const [reclActualDefect, setReclActualDefect] = useState(String(props.engine.attributes?.reclamation_actual_defect ?? ''));
  const [reclDefectNature, setReclDefectNature] = useState(String(props.engine.attributes?.reclamation_defect_nature ?? ''));
  const [reclActNumber, setReclActNumber] = useState(String(props.engine.attributes?.reclamation_act_number ?? ''));
  const [reclVerdictDate, setReclVerdictDate] = useState(
    toInputDateValue(props.engine.attributes?.reclamation_verdict_date as number | null | undefined),
  );
  const [reclNatureOptions, setReclNatureOptions] = useState<string[]>([...DEFECT_NATURE_SEED_LABELS]);
  const [reclShippedDate, setReclShippedDate] = useState(
    toInputDateValue(props.engine.attributes?.reclamation_shipped_date as number | null | undefined),
  );
  const [reclComment, setReclComment] = useState(String(props.engine.attributes?.reclamation_comment ?? ''));
  // Причина утиля двигателя (scrap-transparency 2026-07): показывается при утильных статусах.
  const [scrapReason, setScrapReason] = useState(String(props.engine.attributes?.scrap_reason ?? ''));

  // Вывод из утиля (10.10.2026): картер отремонтирован или заменён — двигатель
  // выходит из утиля во всех списках, но след утиля остаётся в акте и в истории.
  const [scrapResolveOpen, setScrapResolveOpen] = useState(false);
  const [scrapResolveOutcome, setScrapResolveOutcome] = useState<'repaired' | 'replaced'>('repaired');
  const [scrapResolveDate, setScrapResolveDate] = useState(toInputDateValue(Date.now()));
  const [scrapResolveNote, setScrapResolveNote] = useState('');
  /**
   * Причина снятия утиля (промт КАРМАНА #170, пункт 10): без неё след снятия неполон —
   * по истории нельзя собрать отчёт «почему двигатель снят с утиля».
   */
  const [scrapResolveReason, setScrapResolveReason] = useState('Ремонт');
  // Какая деталь отремонтирована/заменена: с 02.11.2026 утильный признак задаётся
  // меткой на детали, поэтому критерий может быть не только картером («Блок цилиндров»).
  const [scrapResolvePart, setScrapResolvePart] = useState('Картер');
  const [scrapCriterionParts, setScrapCriterionParts] = useState<string[]>([]);

  // Детали-критерии утиля — подсказка в «выводе из утиля»: какая деталь могла
  // увести двигатель в утиль (метка на карточке детали).
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const result = await window.matrica.scrapCriterion.list();
        if (!alive || !result?.ok) return;
        const names = (result.parts ?? [])
          .map((part) => String(part.name ?? '').trim())
          .filter((name) => name.length > 0);
        setScrapCriterionParts([...new Set(['Картер', ...names])]);
      } catch {
        if (alive) setScrapCriterionParts(['Картер']);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);
  const [scrapResolveBusy, setScrapResolveBusy] = useState(false);
  const [scrapResolveStatus, setScrapResolveStatus] = useState('');
  // Промт КАРМАНА #483: дверь «утиль → ремонтный фонд». Окно живёт ВНЕ вкладок карточки:
  // переключение вкладки под открытым окном не должно вырывать его у оператора.
  const [scrapReturnOpen, setScrapReturnOpen] = useState(false);
  // Э6.1b: складские действия с изделием (приход на склад, перемещение между цехами) —
  // окно живёт ВНЕ вкладок карточки (как окно утиля).
  const [productStockMode, setProductStockMode] = useState<'receipt' | 'transfer' | 'writeoff' | null>(null);
  // Реквизиты накладных/дефектовки/отчётных документов: однотипные поля, поэтому
  // держатся одной картой code -> строка, а не отдельным useState на каждое.
  const [flatValues, setFlatValues] = useState<Record<string, string>>(() => {
    const a = props.engine.attributes ?? {};
    const init: Record<string, string> = {};
    for (const f of ENGINE_FLAT_FIELDS) {
      // булевы держим здесь же строкой '1'/'' — карта одна на все плоские поля
      init[f.code] =
        f.kind === 'date' ? toInputDateValue(a[f.code] as number | null | undefined)
        : f.kind === 'bool' ? (a[f.code] ? '1' : '')
        : String(a[f.code] ?? '');
    }
    return init;
  });

  // Повторный заезд / коллизия номера (Ф2): осознанный обход запрета дублей.
  const [repeatArrivalFlag, setRepeatArrivalFlag] = useState(Boolean(props.engine.attributes?.repeat_arrival_flag));
  const [numberCollisionFlag, setNumberCollisionFlag] = useState(Boolean(props.engine.attributes?.number_collision_flag));
  const [previousArrivalId, setPreviousArrivalId] = useState(String(props.engine.attributes?.previous_arrival_id ?? ''));

  const [linkLists, setLinkLists] = useState<Record<string, LinkOpt[]>>({});
  // Резолв id связанной сущности в человекочитаемый label. Пока linkLists ещё не
  // догрузился (или сущность отсутствует) — НЕ показываем оператору сырой UUID:
  // возвращаем пусто. Иначе в поле «Контрагент»/«Контракт» секунду мигает UUID.
  const linkLabel = (key: string, id: string): string => {
    const v = String(id ?? '');
    const m = (linkLists[key] ?? []).find((o) => o.id === v);
    if (m) return m.label;
    return looksLikeIdentifier(v) ? '' : v;
  };
  const typeIdByCode = useRef<Record<string, string>>({});
  const [engineTypeId, setEngineTypeId] = useState<string>('');
  const [engineDefs, setEngineDefs] = useState<AttributeDefRow[]>([]);
  const [coreDefsReady, setCoreDefsReady] = useState(false);

  const [saveStatus, setSaveStatus] = useState<string>('');
  /**
   * Предупреждения записи карточки (этап следует за датой карточки): дата сохранена, а
   * этап в истории не появился — нет права на запись этапов. Раньше отказ проглатывался
   * молча, и оператор видел в карточке одно, а в истории двигателя другое.
   */
  const [stageWarnings, setStageWarnings] = useState<string[]>([]);
  // Строгая реплика карточки (план engine-cards-strict-2026-10, E3b): ядро поверх
  // EAV-снапшота списка. Реплики может не быть (холодный pull) — тогда чистый EAV.
  // sync_status реплики несёт гейт-отказ сервера (error): показываем баннер, значения
  // оператора при этом целы (лежат в state) — правит и сохраняет заново.
  const [strictOverlay, setStrictOverlay] = useState<Record<string, unknown> | null>(null);
  const [strictSyncStatus, setStrictSyncStatus] = useState<string>('synced');
  useEffect(() => {
    setStrictOverlay(null);
    setStrictSyncStatus('synced');
    let live = true;
    void (async () => {
      try {
        const api = (window as unknown as { matrica?: { engines?: { card?: { get?: (id: string) => Promise<unknown> } } } }).matrica;
        const r = (await api?.engines?.card?.get?.(props.engineId)) as {
          ok?: boolean;
          row?: Record<string, unknown> | null;
        } | null;
        if (!live || !r?.ok) return;
        if (r.row) setStrictSyncStatus(String((r.row as { sync_status?: unknown }).sync_status ?? 'synced'));
        if (!r.row) return;
        // Не перетираем набранное: оверлей состояний — только пока сессия чистая.
        // Статусsync при этом нужен всегда (баннер гейт-отказа).
        if (sessionHadChanges.current) return;
        if (!live) return;
        const { sync_status: _drop, ...rest } = r.row;
        setStrictOverlay(rest);
      } catch {
        // мост/реплика недоступны — остаёмся на EAV
      }
    })();
    return () => {
      live = false;
    };
  }, [props.engineId]);
  const committedAttributes = useMemo<Record<string, unknown>>(
    () => ({ ...(props.engine.attributes ?? {}), ...(strictOverlay ?? {}) }),
    [props.engine.attributes, strictOverlay],
  );
  // Выборка файлов на вкладке «Фото и документы» — для карточной печати
  // (модуль владеет выборкой, карточка получает снимок через onSelectionChange).
  const filesSelectedIdsRef = useRef<string[]>([]);
  const engineBrandOptions =
    (linkLists.engine_brand ?? []).length > 0
      ? (linkLists.engine_brand ?? [])
      : engineBrandId && engineBrand
        ? [{ id: engineBrandId, label: engineBrand }]
        : [];
  const sessionHadChanges = useRef<boolean>(false);
  // Ручка вкладки «Платежи»: кнопки шапки карточки сбрасывают её несохранённые
  // правки в базу перед закрытием (см. saveAllAndClose).
  const paymentsTabHandleRef = useRef<EnginePaymentsTabHandle | null>(null);
  // Ручка вкладки «Рекламация»: очередь заездов пишется своей кнопкой, а кнопки
  // шапки карточки («Сохранить» / «Сохранить и выйти») про неё не знали — оператор
  // жал «Сохранить» в шапке и думал, что рекламация сохранена (жалоба владельца
  // 11.11.2026). Карточка сбрасывает очередь в базу перед своим сохранением.
  const reclamationTabHandleRef = useRef<EngineReclamationTabHandle | null>(null);
  // Зеркало sessionHadChanges в state — только чтобы ярлык вкладки «Основное»
  // мог показать маркер несохранённых изменений (ref не триггерит рендер).
  const [mainDirty, setMainDirty] = useState(false);
  const setSessionChanged = (v: boolean) => {
    sessionHadChanges.current = v;
    setMainDirty(v);
  };
  const setFlatValue = (code: string, v: string) => {
    setSessionChanged(true);
    setFlatValues((prev) => ({ ...prev, [code]: v }));
  };
  const [activeTab, setActiveTab] = useState<EngineCardTab>(props.initialTab ?? 'main');
  /**
   * Э4.2: вкладка «Паспорт» — паспорт ДВИГАТЕЛЯ, и у карточки изделия или детали её
   * нет (вкладка уходит из списка). Если оператор переключил вид карточки, пока
   * «Паспорт» был открыт, активной вкладки без вкладки в списке остаться не должно ⇒
   * возвращаемся на «Основное».
   */
  useEffect(() => {
    if (productType !== 'engine' && activeTab === 'passport') setActiveTab('main');
  }, [productType, activeTab]);
  // Э7.3: состав подписей печатной карточки изделия. Только у изделия — бланк двигателя
  // не трогаем. Читаем один раз: нет прав или сервера — печатаются роли по умолчанию.
  useEffect(() => {
    if (productType !== 'product') {
      setSignatureSlots(null);
      return;
    }
    let alive = true;
    void loadProductSignatureSlots().then((slots) => {
      if (alive) setSignatureSlots(slots);
    });
    return () => {
      alive = false;
    };
  }, [productType]);
  // Phase 3d: recovery-draft движок пилота. Снимок = локальные несохранённые поля карточки
  // (батч saveAllAndClose); файлы/операции/детали пишутся сразу — не в черновике.
  const draftTimerRef = useRef<number | null>(null);
  const draftRestoredRef = useRef(false);
  const { guardDraftWrite, clearDraftSafely } = useDraftWriteGuard();
  const DRAFT_CARD_TYPE = 'engine';

  type EngineDraftSnapshot = {
    engineNumber: string;
    engineBrand: string;
    engineBrandId: string;
    arrivalDate: string;
    customerId: string;
    contractId: string;
    contractSectionNumber: string;
    statusFlags: Partial<Record<StatusCode, boolean>>;
    statusDates: Partial<Record<StatusCode, number | null>>;
    reclFlag: boolean;
    reclAcceptedDate: string;
    reclCustomerReason: string;
    reclActualDefect: string;
    reclDefectNature: string;
    reclActNumber: string;
    reclVerdictDate: string;
    reclShippedDate: string;
    reclComment: string;
    repeatArrivalFlag: boolean;
    numberCollisionFlag: boolean;
    previousArrivalId: string;
  };

  function currentDraftSnapshot(): EngineDraftSnapshot {
    return {
      engineNumber, engineBrand, engineBrandId, arrivalDate, customerId, contractId,
      contractSectionNumber, statusFlags, statusDates,
      reclFlag, reclAcceptedDate, reclCustomerReason, reclActualDefect, reclDefectNature,
      reclActNumber, reclVerdictDate, reclShippedDate, reclComment,
      repeatArrivalFlag, numberCollisionFlag, previousArrivalId,
    };
  }

  function buildDraftTitle(s: EngineDraftSnapshot): string {
    return `Двигатель «${s.engineNumber.trim() || 'без номера'}»`;
  }

  async function saveDraftNow(s: EngineDraftSnapshot, kind: 'recovery' | 'explicit' = 'recovery') {
    if (!canEditEnginesEff) return false;
    return guardDraftWrite(async () => {
      try {
        const r = await window.matrica.drafts.save({
          cardType: DRAFT_CARD_TYPE,
          cardId: props.engineId,
          kind,
          title: buildDraftTitle(s),
          payloadJson: JSON.stringify(s),
          baseUpdatedAt: null,
        });
        return Boolean(r?.ok);
      } catch {
        // autosave is best-effort — a write failure must never block editing
        return false;
      }
    });
  }

  async function clearDraft() {
    // Порядок снятия черновика — общий (`useDraftWriteGuard.clearDraftSafely`):
    // сессия чистая → таймер автосейва снят → дождались записей в полёте → сняли
    // черновик. Иначе поздний автосейв воскресит черновик, и он снова появится в
    // панели «Черновики» после сохранения карточки (инцидент 03.12.2026).
    await clearDraftSafely({
      markSessionClean: () => {
        setSessionChanged(false);
      },
      cancelTimer: cancelPendingDraftSave,
      clear: () => window.matrica.drafts.clear({ cardType: DRAFT_CARD_TYPE, cardId: props.engineId }),
    });
  }

  function cancelPendingDraftSave() {
    if (draftTimerRef.current != null) {
      window.clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
  }

  function applyDraftSnapshot(s: Partial<EngineDraftSnapshot>) {
    setEngineNumber(String(s.engineNumber ?? ''));
    setEngineBrand(String(s.engineBrand ?? ''));
    setEngineBrandId(String(s.engineBrandId ?? ''));
    setArrivalDate(String(s.arrivalDate ?? ''));
    setCustomerId(String(s.customerId ?? ''));
    setContractId(String(s.contractId ?? ''));
    setContractSectionNumber(canonicalContractSectionKey(s.contractSectionNumber));
    if (s.statusFlags && typeof s.statusFlags === 'object') setStatusFlags(s.statusFlags);
    if (s.statusDates && typeof s.statusDates === 'object') setStatusDates(s.statusDates);
    setReclFlag(Boolean(s.reclFlag));
    setReclAcceptedDate(String(s.reclAcceptedDate ?? ''));
    setReclCustomerReason(String(s.reclCustomerReason ?? ''));
    setReclActualDefect(String(s.reclActualDefect ?? ''));
    setReclDefectNature(String(s.reclDefectNature ?? ''));
    setReclActNumber(String(s.reclActNumber ?? ''));
    setReclVerdictDate(String(s.reclVerdictDate ?? ''));
    setReclShippedDate(String(s.reclShippedDate ?? ''));
    setReclComment(String(s.reclComment ?? ''));
    setRepeatArrivalFlag(Boolean(s.repeatArrivalFlag));
    setNumberCollisionFlag(Boolean(s.numberCollisionFlag));
    setPreviousArrivalId(String(s.previousArrivalId ?? ''));
  }

  const initialSnapshot = useRef<{
    engineNumber: string;
    internalNumberFull: string;
    engineBrand: string;
    arrivalDate: string;
  } | null>(null);
  // Tracks which engineId we last set isNewEngine for, so the sync effect (which also
  // re-runs on updatedAt) flips the flag only when a different engine is opened.
  const newEngineFlagId = useRef<string | null>(null);

  // Проактивная подсказка о дублях номера двигателя (#317): дебаунс, чтобы не дёргать main на каждый символ.
  useEffect(() => {
    const num = engineNumber.trim();
    if (num.length < 3) {
      setDupMatches({ exact: [], similar: [] });
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void window.matrica.engines
        .findDuplicateCandidates({ engineNumber: num, excludeEngineId: props.engineId })
        .then((res) => {
          if (!cancelled) setDupMatches(res ?? { exact: [], similar: [] });
        })
        .catch(() => {
          if (!cancelled) setDupMatches({ exact: [], similar: [] });
        });
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [engineNumber, props.engineId]);

  /**
   * Место этой карточки среди заездов с тем же номером (владелец 22.09.2026).
   *
   * Карточка не вправе судить о себе по собственному флагу: `repeat_arrival_flag` только
   * образует группу заездов, но не говорит, свежий это заезд или уже архивный — третий
   * заезд с тем же флагом звал себя «повторным», а архивный не знал, что он архивный.
   * Состав группы берём из той же подсказки о дублях (`exact` — тот же канон-номер, текущая
   * карточка из выдачи исключена), поэтому второго запроса по парку не появляется.
   * Даты берём сохранённые, а не из полей ввода: правка даты прихода не должна перетасовывать
   * порядок заездов до сохранения.
   */
  const arrivalGroup = useMemo(() => {
    const number = engineNumber.trim();
    if (!number) return null;
    const self: ArrivalListItem = {
      id: props.engineId,
      engineNumber: number,
      isRepeatArrival: repeatArrivalFlag,
      isNumberCollision: numberCollisionFlag,
      arrivalDate: normalizeDateInput(props.engine.attributes?.arrival_date),
      createdAt: props.engine.createdAt,
    };
    const items: ArrivalListItem[] = [
      self,
      ...dupMatches.exact.map((c) => ({
        id: c.id,
        engineNumber: c.engineNumber,
        isRepeatArrival: c.isRepeatArrival === true,
        isNumberCollision: c.isNumberCollision === true,
        arrivalDate: c.arrivalDate ?? null,
        ...(c.createdAt != null ? { createdAt: c.createdAt } : {}),
      })),
    ];
    const placements = arrivalPlacements(items);
    const selfPlacement = placements.get(props.engineId);
    if (!selfPlacement) return null;
    const others = items
      .filter((it) => it.id !== props.engineId)
      .map((it) => ({ id: it.id, placement: placements.get(it.id) }))
      .filter((o): o is { id: string; placement: ArrivalPlacement } => o.placement != null)
      // От старого к свежему — тем же порядком, что и нумерация «N из M» в подписи.
      .sort((a, b) => a.placement.index - b.placement.index);
    return {
      placement: selfPlacement,
      archived: others.filter((o) => o.placement.role === 'archived'),
      current: others.find((o) => o.placement.role === 'current') ?? null,
      // Старые заезды номера — для ленты «История заездов» (вкладка карточки).
      // Коллизии номера — не заезды (другой физический двигатель), в ленту не идут.
      siblings: dupMatches.exact
        .filter((c) => c.id !== props.engineId && !c.isNumberCollision && placements.get(c.id) != null)
        .map((c) => ({
          id: c.id,
          engineNumber: c.engineNumber,
          engineBrand: c.engineBrand,
          arrivalDate: c.arrivalDate ?? null,
          roleLabel: arrivalPlacementLabel(placements.get(c.id)) || undefined,
        })),
    };
  }, [
    dupMatches,
    engineNumber,
    repeatArrivalFlag,
    numberCollisionFlag,
    props.engineId,
    props.engine.attributes,
    props.engine.createdAt,
  ]);

  /**
   * Пара (номер, год) из полей карточки. Номер терпит и '41', и полный '41/26' —
   * год из ввода главнее поля года; если года нет вовсе, подставляем текущий.
   */
  const resolveInternalNumberFields = useCallback((): { number: string; year: number | null } => {
    const parsed = parseEngineInternalNumberInput(internalNumber);
    if (!parsed.number) return { number: '', year: null };
    const typedYear = Number(internalNumberYear);
    const year =
      parsed.year ?? (isValidEngineInternalNumberYear(typedYear) ? typedYear : resolveEngineInternalNumberYear(Date.now()));
    return { number: parsed.number, year };
  }, [internalNumber, internalNumberYear]);

  const internalFields = resolveInternalNumberFields();
  const internalNumberFull = formatEngineInternalNumber(internalFields.number, internalFields.year);
  // Сквозной номер карточки выдаёт сервер — карточка только показывает. Пока не выдан,
  // строка говорит «присваивается»: подставить чужой номер здесь было бы хуже пустоты.
  const rmzCode = formatEngineRmzNumber(props.engine.rmzSeq);
  // Номер карточки ИЗДЕЛИЯ (`ИЗД12`) — выдаёт сервер и приезжает репликой реестра
  // номеров (Э5.2c): карточка только показывает. Пусто, пока сервер его не выдал.
  const productNumber = String(props.engine.productNumber ?? '').trim();

  // Живая проверка занятости пары — оператор видит отказ до сохранения, а не после.
  useEffect(() => {
    const { number, year } = resolveInternalNumberFields();
    if (!number || year == null) {
      setInternalDup(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void window.matrica.engines
        .findInternalNumberDuplicate({ internalNumber: number, internalNumberYear: year, excludeEngineId: props.engineId })
        .then((res) => {
          if (!cancelled) setInternalDup(res ?? null);
        })
        .catch(() => {
          if (!cancelled) setInternalDup(null);
        });
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [internalNumber, internalNumberYear, props.engineId, resolveInternalNumberFields]);

  // Синхронизируем локальные поля с тем, что реально лежит в БД (важно при reload/после sync).
  useEffect(() => {
    // Баг 10.10.2026 (= #1240 на карточке контракта): синхронизация затирала
    // набранное, когда первая половина защиты не выполнялась. Запись с других
    // панелей (вложения, паспорт, акты) обновляет updatedAt и пересиживает
    // форму: защита только по черновику+грязи пропускала случай, где черновик
    // ещё не восстановлен. Достаточно одного гейта — грязная карточка не
    // трогается фоновой синхронизацией ни при каком состоянии черновика.
    if (sessionHadChanges.current) return;
    // E3b: committed-копия = EAV-снапшот + оверлей строгой реплики (свежий канон).
    const committed = committedAttributes;
    setInternalNumber(String(committed[ENGINE_INTERNAL_NUMBER_CODE] ?? ''));
    setInternalNumberYear(String(committed[ENGINE_INTERNAL_NUMBER_YEAR_CODE] ?? ''));
    setEngineNumber(String(committed.engine_number ?? ''));
    setEngineBrand(String(committed.engine_brand ?? ''));
    setEngineBrandId(String(committed.engine_brand_id ?? ''));
    setArrivalDate(toInputDateValue(committed.arrival_date as number | null | undefined));
    setCustomerId(String(committed.customer_id ?? ''));
    setContractId(String(committed.contract_id ?? ''));
    setEngineKind(String(committed.engine_kind ?? ''));
    // Карточка продукции: вид экземпляра, имя изделия, вид работ.
    setProductType(parseProductCardType(committed.product_type) ?? 'engine');
    setProductName(String(committed.product_name ?? ''));
    setWorkKind(parseProductWorkKind(committed.work_kind) ?? '');
    setNomenclatureId(String(committed.nomenclature_id ?? ''));
    setContractSectionNumber(canonicalContractSectionKey(committed.contract_section_number as string | null | undefined));
    const attrs = committed;
    const flags: Partial<Record<StatusCode, boolean>> = {};
    for (const c of STATUS_CODES) flags[c] = isEavFlagSet(attrs[c]);
    setStatusFlags(flags);
    const dates: Partial<Record<StatusCode, number | null>> = {};
    for (const c of STATUS_CODES) dates[c] = normalizeDateInput(attrs[statusDateCode(c)]);
    setStatusDates(dates);
    setReclFlag(isEavFlagSet(attrs.reclamation_flag));
    setReclAcceptedDate(toInputDateValue(attrs.reclamation_accepted_date as number | null | undefined));
    setReclCustomerReason(String(attrs.reclamation_customer_reason ?? ''));
    setReclActualDefect(String(attrs.reclamation_actual_defect ?? ''));
    setReclDefectNature(String(attrs.reclamation_defect_nature ?? ''));
    setReclActNumber(String(attrs.reclamation_act_number ?? ''));
    setReclVerdictDate(toInputDateValue(attrs.reclamation_verdict_date as number | null | undefined));
    setReclShippedDate(toInputDateValue(attrs.reclamation_shipped_date as number | null | undefined));
    setReclComment(String(attrs.reclamation_comment ?? ''));
    setScrapReason(String(attrs.scrap_reason ?? ''));
    setRepeatArrivalFlag(isEavFlagSet(attrs.repeat_arrival_flag));
    setNumberCollisionFlag(isEavFlagSet(attrs.number_collision_flag));
    setPreviousArrivalId(String(attrs.previous_arrival_id ?? ''));
    if (newEngineFlagId.current !== props.engineId) {
      newEngineFlagId.current = props.engineId;
      setIsNewEngine(!String(attrs.engine_number ?? '').trim());
    }
    // Phase 3d: несохранённый снимок (крах / «оставить черновик») побеждает committed-копию.
    // Один раз на маунт (draftRestoredRef) — «Сброс» перезагружает committed.
    // Гейт по ПРАВУ, а не по эффективному: чужой замок не должен прятать уже
    // набранное оператором — иначе черновик удалится, ни разу не показавшись.
    if (props.canEditEngines && !draftRestoredRef.current) {
      void (async () => {
        try {
          const d = await window.matrica.drafts.get({ cardType: DRAFT_CARD_TYPE, cardId: props.engineId });
          if (d.ok && d.draft?.payloadJson) {
            applyDraftSnapshot(JSON.parse(d.draft.payloadJson) as Partial<EngineDraftSnapshot>);
            setSessionChanged(true);
            draftRestoredRef.current = true;
          }
        } catch {
          // битый/отсутствующий черновик → остаёмся на committed-копии
        }
      })();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- DB-sync intentionally keyed on engineId/updatedAt/overlay only; re-running on attributes object identity or applyDraftSnapshot would clobber operator edits with committed values on unrelated renders
  }, [props.engineId, props.engine.updatedAt, strictOverlay]);

  // Phase 3d: debounced recovery-автосейв (~1.5с после последней правки, пока карточка dirty).
  useEffect(() => {
    if (!canEditEnginesEff || !sessionHadChanges.current) return;
    const snapshot = currentDraftSnapshot();
    const timer = window.setTimeout(() => {
      void saveDraftNow(snapshot).then((ok) => {
        // Recovery-снимок теперь существует на диске: гейт восстановления ниже
        // (guard по draftRestoredRef) перестаёт ждать стандартного монтирования —
        // иначе автосейв, случившийся до применения черновика, оставлял защиту
        // выключенной и первый же фоновый ресид стирал набранное (баг 10.10.2026).
        if (ok) draftRestoredRef.current = true;
      });
    }, 1500);
    draftTimerRef.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (draftTimerRef.current === timer) draftTimerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- debounce is keyed on the edited field values; currentDraftSnapshot/saveDraftNow are redefined every render, adding them would restart the 1.5s timer on every render
  }, [engineNumber, engineBrand, engineBrandId, arrivalDate, customerId, contractId, contractSectionNumber, statusFlags, statusDates, reclFlag, reclAcceptedDate, reclCustomerReason, reclActualDefect, reclDefectNature, reclActNumber, reclVerdictDate, reclShippedDate, reclComment, repeatArrivalFlag, numberCollisionFlag, previousArrivalId, canEditEnginesEff]);

  useEffect(() => {
    if (!engineBrandId || engineBrand) return;
    const label = (linkLists.engine_brand ?? []).find((o) => o.id === engineBrandId)?.label ?? '';
    if (!label) return;
    setEngineBrand(label);
  }, [engineBrandId, engineBrand, linkLists.engine_brand]);

  useEffect(() => {
    if (engineBrandId || !engineBrand.trim()) return;
    const match = (linkLists.engine_brand ?? []).find(
      (o) => normalizeForMatch(o.label) === normalizeForMatch(engineBrand),
    );
    if (!match) return;
    setEngineBrandId(match.id);
  }, [engineBrandId, engineBrand, linkLists.engine_brand]);

  useEffect(() => {
    if (!contractId) {
      // Договора нет — показываем поле карточки (запасной путь) и даём его править.
      setContractCustomerId('');
      setContractSectionOptions([]);
      setContractRepairDays(DEFAULT_CONTRACT_REPAIR_DAYS);
      setContractKind(null);
      setContractSectionsState('idle');
      return;
    }
    let cancelled = false;
    setContractSectionsState('loading');
    void (async () => {
      try {
        const contract = await window.matrica.admin.entities.get(contractId);
        if (cancelled) return;
        const sections = parseContractSections((contract as { attributes?: Record<string, unknown> })?.attributes ?? {});
        setContractSectionOptions(buildContractSectionOptions(sections));
        setContractRepairDays(effectiveRepairDays(sections));
        const contractAttrs = ((contract as { attributes?: Record<string, unknown> })?.attributes ?? {}) as Record<string, unknown>;
        setContractCustomerId(String(sections.primary.customerId ?? contractAttrs.customer_id ?? '').trim());
        setContractKind(sections.primary.kind);
        setContractSectionsState('idle');
      } catch {
        if (cancelled) return;
        setContractSectionOptions([]);
        setContractRepairDays(DEFAULT_CONTRACT_REPAIR_DAYS);
        setContractKind(null);
        setContractSectionsState('error');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [contractId, contractSectionsTick]);

  // Вернулись в окно из карточки договора или из другого приложения — секции могли устареть.
  useEffect(() => {
    if (!contractId) return undefined;
    const refresh = () => {
      if (document.visibilityState === 'hidden') return;
      refreshContractSections();
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [contractId, refreshContractSections]);

  // Дата последней любой работы по двигателю — вкладке платежей она нужна, чтобы не звать
  // просрочкой забытую карточку (список контрактов её уже называет «без движения»).
  // Отдельным запросом: карточка не грузит строку списка, где это поле считается разом на всех.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const rows = await window.matrica.operations.list(props.engineId);
        const last = (rows ?? []).reduce((acc: number, r: unknown) => {
          const at = Number((r as { updatedAt?: unknown })?.updatedAt ?? 0);
          return Number.isFinite(at) && at > acc ? at : acc;
        }, 0);
        if (!cancelled) setLastActivityAt(last > 0 ? last : null);
      } catch {
        if (!cancelled) setLastActivityAt(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [props.engineId]);

  useEffect(() => {
    // Reset “editing session” baseline on engine switch.
    initialSnapshot.current = {
      engineNumber: String(props.engine.attributes?.engine_number ?? ''),
      internalNumberFull: formatEngineInternalNumber(
        String(props.engine.attributes?.[ENGINE_INTERNAL_NUMBER_CODE] ?? ''),
        props.engine.attributes?.[ENGINE_INTERNAL_NUMBER_YEAR_CODE],
      ),
      engineBrand: String(props.engine.attributes?.engine_brand ?? ''),
      arrivalDate: toInputDateValue(props.engine.attributes?.arrival_date as number | null | undefined),
    };
    setSessionChanged(false);
    setActiveTab(props.initialTab ?? 'main');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- editing-session baseline resets only on engine switch; re-running on attributes/initialTab change would wipe sessionChanged and yank the active tab mid-edit
  }, [props.engineId]);

  function asNullableText(v: unknown): string | null {
    const s = String(v ?? '').trim();
    return s ? s : null;
  }

  /**
   * Вывод из утиля (10.10.2026): датированная запись истории со следом снятия —
   * она гасит утиль во всех списках/отчётах, не переписывая акт дефектовки.
   * Заключённые флаги гасим той же дверью, что и правка карточки: isScrap
   * считает их наравне с живыми следами, и без записи они бы держали утиль.
   */
  async function applyScrapResolve() {
    if (!canEditEnginesEff) return;
    const atMs = fromInputDateValue(scrapResolveDate);
    if (atMs === null) {
      setScrapResolveStatus('Укажите дату');
      return;
    }
    const partLabel = scrapResolvePart.trim() || 'Картер';
    const reason = scrapResolveReason.trim() || 'Ремонт';
    const action = scrapResolveOutcome === 'replaced' ? `${partLabel} заменён` : `${partLabel} отремонтирован`;
    setScrapResolveBusy(true);
    setScrapResolveStatus('Записываю…');
    try {
      const meta = buildRepairHistoryMeta({
        action,
        scrapResolved: { outcome: scrapResolveOutcome, partLabel: partLabel, reason, atMs },
        at: atMs,
        ...(scrapResolveNote.trim() ? { note: scrapResolveNote.trim() } : {}),
      });
      await window.matrica.operations.add(props.engineId, REPAIR_HISTORY_OPERATION_TYPE, 'done', action, JSON.stringify(meta));
      const attrs = props.engine.attributes ?? {};
      const flagPatch: Record<string, unknown> = {};
      if (isEavFlagSet(attrs.status_rejected)) {
        flagPatch.status_rejected = false;
        flagPatch.status_rejected_date = null;
      }
      if (isEavFlagSet(attrs.status_scrap_confirmed)) {
        flagPatch.status_scrap_confirmed = false;
        flagPatch.status_scrap_confirmed_date = null;
      }
      if (Object.keys(flagPatch).length > 0) {
        const api = (
          window as unknown as {
            matrica?: { engines?: { card?: { save?: (a: unknown) => Promise<unknown> } } };
          }
        ).matrica;
        await api?.engines?.card?.save?.({ id: props.engineId, fields: flagPatch });
      }
      setScrapResolveOpen(false);
      setScrapResolveNote('');
      setScrapResolveStatus('Готово: двигатель выведен из утиля');
      await props.onEngineUpdated();
    } catch (e) {
      setScrapResolveStatus(`Ошибка: ${String(e)}`);
    } finally {
      setScrapResolveBusy(false);
    }
  }

  function sameValue(a: unknown, b: unknown): boolean {
    if (typeof a === 'boolean' || typeof b === 'boolean') return Boolean(a) === Boolean(b);
    const aNum = typeof a === 'number' ? a : typeof a === 'string' && a.trim() !== '' ? Number(a) : null;
    const bNum = typeof b === 'number' ? b : typeof b === 'string' && b.trim() !== '' ? Number(b) : null;
    if (Number.isFinite(aNum) || Number.isFinite(bNum)) {
      return Number.isFinite(aNum) && Number.isFinite(bNum) ? Number(aNum) === Number(bNum) : false;
    }
    return (a == null ? null : String(a)) === (b == null ? null : String(b));
  }

  /**
   * Посадить двигатель в слот ЕГО марки внутри выбранного контракта — общий util:
   * тем же путём ходит пакетный приём двигателей списком (иначе один из входов
   * перестал бы занимать плановое место).
   */
  async function placeEngineIntoContractSlot(
    targetContractId: string,
    preferredSectionKey: string,
  ): Promise<{ sectionKey: string; overPlan: boolean } | null> {
    return placeEngineIntoContractSlotShared({
      contractId: targetContractId,
      engineId: props.engineId,
      ...(engineBrandId ? { engineBrandId } : {}),
      ...(preferredSectionKey ? { preferredSectionKey } : {}),
      onStatus: setSaveStatus,
    });
  }

  async function saveAllAndClose() {
    // Платежи живут по своей схеме: своя кнопка «Сохранить платежи» и свой флаг
    // несохранённых правок. Кнопки шапки карточки про них не знали, и «Сохранить и
    // выйти» закрывал карточку, теряя введённые платежи (жалоба владельца
    // 01.11.2026). Поэтому сначала сбрасываем их в базу — и только потом сохраняем
    // остальное и закрываем; не получилось — карточка остаётся открытой.
    const paymentsFlushed = await paymentsTabHandleRef.current?.flush();
    if (paymentsFlushed === false) {
      const msg = 'Платежи не сохранены — карточка не закрыта. Исправьте ошибку на вкладке «Платежи».';
      setSaveStatus(msg);
      throw new Error(msg);
    }
    // Очередь рекламаций — тот же класс, что и платежи: своя кнопка и свои правила.
    // Без сброса перед сохранением «Сохранить» в шапке закрывал бы карточку, а
    // несохранённая очередь осталась бы в памяти вкладки и исчезла бы с ней.
    const reclamationFlushed = await reclamationTabHandleRef.current?.flush();
    if (reclamationFlushed === false) {
      const msg = 'Рекламации не сохранены — карточка не закрыта. Исправьте ошибку на вкладке «Рекламация».';
      setSaveStatus(msg);
      throw new Error(msg);
    }
    // Право на запись могло пропасть уже ПОСЛЕ того, как оператор начал править
    // (резерв перехватил другой оператор, админ отозвал доступ). Молча резолвиться
    // нельзя: App считает успешный промис за сохранение и закрывает вкладку — правки
    // исчезли бы без следа, ровно как в дефекте, который эта ветка и чинит.
    let didSaveStrict = false;
    if (!canEditEnginesEff && sessionHadChanges.current) {
      const msg = 'Карточку занял другой оператор — правки НЕ сохранены. Скопируйте их и откройте карточку заново.';
      setSaveStatus(msg);
      throw new Error(msg);
    }
    if (canEditEnginesEff) {
      // E3b: база диффа — committed-копия (EAV + оверлей реплики), иначе свежие
      // значения реплики читались бы «изменениями» и уходили бы фантомной записью.
      const attrs = committedAttributes;
      const labelById = (id: string) => (linkLists.engine_brand ?? []).find((o) => o.id === id)?.label ?? '';
      const brandLabel = engineBrandId ? labelById(engineBrandId) || engineBrand : engineBrand;

      const internal = resolveInternalNumberFields();

      // Секцию контракта определяет марка: если оператор ДС не выбрал, двигатель сам
      // сядет в свободный слот своей марки (в основном договоре или в подходящем ДС).
      let resolvedSectionKey = String(contractSectionNumber ?? '').trim();
      let overPlanNote = '';
      const targetContractId = String(contractId ?? '').trim();
      if (targetContractId) {
        const placed = await placeEngineIntoContractSlot(targetContractId, resolvedSectionKey);
        if (placed) {
          if (placed.sectionKey) resolvedSectionKey = placed.sectionKey;
          if (placed.overPlan) {
            overPlanNote = `⚠ В контракте нет свободного места под марку «${brandLabel || '—'}» — двигатель добавлен сверх плана. Проверьте план контракта или марку в карточке.`;
          }
        }
      }

      const nextValues: Record<string, unknown> = {
        // Флаги осознанного дубля — ПЕРВЫМИ (до engine_number): гейт запрета дублей
        // (клиентский и серверный) проверяет флаг на сущности в момент записи номера.
        repeat_arrival_flag: repeatArrivalFlag,
        number_collision_flag: numberCollisionFlag,
        previous_arrival_id: asNullableText(previousArrivalId),
        // Год — ДО внутреннего номера: гейт пары (номер, год) дочитывает второй элемент из БД.
        [ENGINE_INTERNAL_NUMBER_YEAR_CODE]: internal.year,
        [ENGINE_INTERNAL_NUMBER_CODE]: asNullableText(internal.number),
        engine_number: engineNumber,
        engine_brand_id: asNullableText(engineBrandId),
        engine_brand: asNullableText(brandLabel),
        arrival_date: fromInputDateValue(arrivalDate),
        [statusDateCode('status_customer_sent')]: statusDates.status_customer_sent,
        [statusDateCode('status_customer_accepted')]: statusDates.status_customer_accepted,
        // Заказчик вычисляется из договора — тогда карточку не переписываем: отдаём то же
        // значение, что уже лежит, и диф остаётся пустым. Без договора поле правится как прежде.
        customer_id: contractCustomerId ? asNullableText(attrs.customer_id) : asNullableText(customerId),
        contract_id: asNullableText(contractId),
        contract_section_number: asNullableText(resolvedSectionKey),
        // Ручной вид двигателя. Пустая строка — «вид не задан», и она ЕДЕТ до сервера как
        // явное снятие (не null): на сервере null означает «строка пришла без этого поля» —
        // так клиент старой версии не затирает вид, поставленный оператором.
        engine_kind: engineKind,
        // Карточка продукции (шаг Э2.4б): вид экземпляра, имя изделия, вид работ.
        //
        // Вид экземпляра: «пусто ⇒ двигатель» — правило домена. Пустое значение
        // в запись НЕ уходит: переписать его — значило бы переписать живую
        // историю завода (карточки, заведённые до 17.12.2026). Явный выбор
        // оператора (в т.ч. «Двигатель» у карточки, где стояло «Изделие») — едет.
        product_type: String(attrs.product_type ?? '') === '' && productType === 'engine' ? '' : productType,
        // Имя изделия и вид работ — только у вида, который не «Двигатель». Пустое
        // имя едет как «снято оператором» (как ручной вид двигателя): иначе
        // оператор не смог бы убрать имя, а сервер по COALESCE и не затирает null.
        ...(productType !== 'engine' ? { product_name: productName.trim() } : {}),
        // Вид работ — закрытый список (CHECK на сервере): пустое значение не едет,
        // «вид работ не задан» снимает серверная дверь.
        ...(productType !== 'engine' && workKind ? { work_kind: workKind } : {}),
        // Позиция номенклатуры: с клиента её можно только ПОСТАВИТЬ (COALESCE в
        // merge не затирает значение пустым, CHECK не пускает '') ⇒ пустое значение
        // просто не едет, и снять позицию может серверная дверь.
        ...(nomenclatureId ? { nomenclature_id: nomenclatureId } : {}),
      };
      // Рекламации здесь НЕ пишутся: очередь заездов — единственный писатель
      // (кнопка «Сохранить очередь» и сброс карточки перед её сохранением).
      // Карточка больше не кладёт в EAV зеркало рекламации: иначе её сохранение
      // могло затереть зеркало stale-значениями — метка рекламации появлялась бы
      // в карточке и пропадала из списка (жалоба владельца 11.11.2026).
      nextValues.scrap_reason = asNullableText(scrapReason);
      for (const f of ENGINE_FLAT_FIELDS) {
        nextValues[f.code] =
          f.kind === 'date' ? fromInputDateValue(flatValues[f.code] ?? '')
          : f.kind === 'bool' ? Boolean(flatValues[f.code])
          : asNullableText(flatValues[f.code]);
      }

      const currentValues: Record<string, unknown> = {
        repeat_arrival_flag: isEavFlagSet(attrs.repeat_arrival_flag),
        number_collision_flag: isEavFlagSet(attrs.number_collision_flag),
        previous_arrival_id: asNullableText(attrs.previous_arrival_id),
        [ENGINE_INTERNAL_NUMBER_YEAR_CODE]: (() => {
          const y = Number(attrs[ENGINE_INTERNAL_NUMBER_YEAR_CODE]);
          return isValidEngineInternalNumberYear(y) ? y : null;
        })(),
        [ENGINE_INTERNAL_NUMBER_CODE]: asNullableText(attrs[ENGINE_INTERNAL_NUMBER_CODE]),
        engine_number: String(attrs.engine_number ?? ''),
        engine_brand_id: asNullableText(attrs.engine_brand_id),
        engine_brand: asNullableText(attrs.engine_brand),
        arrival_date: normalizeDateInput(attrs.arrival_date),
        [statusDateCode('status_customer_sent')]: normalizeDateInput(attrs[statusDateCode('status_customer_sent')]),
        [statusDateCode('status_customer_accepted')]: normalizeDateInput(attrs[statusDateCode('status_customer_accepted')]),
        customer_id: asNullableText(attrs.customer_id),
        contract_id: asNullableText(attrs.contract_id),
        contract_section_number: asNullableText(attrs.contract_section_number),
        engine_kind: String(attrs.engine_kind ?? ''),
        // Карточка продукции: текущие значения — из committed-копии (EAV +
        // оверлей реплики). Пусто ⇒ «двигатель» (вид не задан).
        product_type: String(attrs.product_type ?? ''),
        product_name: String(attrs.product_name ?? ''),
        work_kind: String(attrs.work_kind ?? ''),
        nomenclature_id: String(attrs.nomenclature_id ?? ''),
      };
      currentValues.reclamation_flag = isEavFlagSet(attrs.reclamation_flag);
      currentValues.reclamation_accepted_date = normalizeDateInput(attrs.reclamation_accepted_date);
      currentValues.reclamation_customer_reason = asNullableText(attrs.reclamation_customer_reason);
      currentValues.reclamation_actual_defect = asNullableText(attrs.reclamation_actual_defect);
      currentValues.reclamation_defect_nature = asNullableText(attrs.reclamation_defect_nature);
      currentValues.reclamation_act_number = asNullableText(attrs.reclamation_act_number);
      currentValues.reclamation_verdict_date = normalizeDateInput(attrs.reclamation_verdict_date);
      currentValues.reclamation_shipped_date = normalizeDateInput(attrs.reclamation_shipped_date);
      currentValues.reclamation_comment = asNullableText(attrs.reclamation_comment);
      currentValues.scrap_reason = asNullableText(attrs.scrap_reason);
      for (const f of ENGINE_FLAT_FIELDS) {
        currentValues[f.code] =
          f.kind === 'date' ? normalizeDateInput(attrs[f.code])
          : f.kind === 'bool' ? Boolean(attrs[f.code])
          : asNullableText(attrs[f.code]);
      }

      const changedEntries = Object.entries(nextValues).filter(([code, nextValue]) => {
        if (sameValue(currentValues[code], nextValue)) return false;
        // E3b: значение уже несёт оверлей реплики (чужое свежее или своё с прошлого
        // сейва) — переписывать его тем же нет смысла, только очередь дёргаем.
        if (strictOverlay && sameValue((strictOverlay as Record<string, unknown>)[code], nextValue)) return false;
        return true;
      });
      if (changedEntries.length > 0) {
        try {
          setSaveStatus('Сохраняю...');
          const api = (
            window as unknown as {
              matrica?: { engines?: { card?: { save?: (a: unknown) => Promise<unknown>; writeThrough?: (id: string) => Promise<unknown> } } };
            }
          ).matrica;
          const r = (await api?.engines?.card?.save?.({
            id: props.engineId,
            fields: Object.fromEntries(changedEntries),
          })) as { ok?: boolean; changed?: boolean; error?: string; warnings?: unknown } | null;
          if (!r?.ok) {
            setSaveStatus(`Ошибка сохранения: ${String(r?.error ?? 'неизвестно')}`);
            throw new Error(String(r?.error ?? 'неизвестно'));
          }
          const warnings = Array.isArray(r?.warnings)
            ? r.warnings.map((w) => String(w ?? '').trim()).filter(Boolean)
            : [];
          setStageWarnings(warnings);
          didSaveStrict = true;
          // Межцеховая передача удалена вместе с цехом из «Основного» карточки (2026-10):
          // двигатель не привязан к цеху; цех — атрибут этапа ремонта (work_sheets),
          // отображается в отчётах и фильтрах через workSheet.workshopId.
          // История ремонта: стадиями владеет единый список этапов (вкладка
          // «История ремонта»); карточка флаги больше не пишет (шаг 8/3).
          // Замороженные значения остаются в EAV как история — их читает печать ниже.
          // Даты «Основного» → этапы (shipped/accepted) создаёт MAIN-процесс в
          // `engines:card:save` (там же, где arrival): прежде это делал рендерер через
          // `workSheets:stages:save`, и у ролей без поимённого `work_sheets.edit`
          // (инженер, админ) этап молча не появлялся (дефект 07.10.2026).
          await props.onEngineUpdated();
          setSaveStatus(overPlanNote || 'Сохранено');
          setTimeout(() => setSaveStatus(''), overPlanNote ? 8000 : 700);
        } catch (e) {
          setSaveStatus(`Ошибка сохранения: ${String(e)}`);
          throw e;
        }
      }
      // Полный коммит вытесняет recovery-снимок; отменяем отложенный автосейв,
      // чтобы он не переписал черновик после очистки.
      cancelPendingDraftSave();
      await clearDraft();
      // Аудит «правка завершена» — здесь, пока флаг сессии ещё поднят и правки уже
      // легли в БД. Из cleanup размонтирования запись не уходила никогда: все пути
      // закрытия карточки гасят флаг синхронно, до размонтирования.
      await auditEditDone();
    }
    setSessionChanged(false);
    // E3b: освежить оверлей из ЛОКАЛЬНОЙ реплики (только что записанные значения).
    // Именно локальной, а не серверной: push ещё в пути, а серверный GET вернул бы
    // досейвовое и заткнул бы собственную правку (поймано смоуком). Подтверждение
    // сервера приезжает pull'ом. Сессия уже чистая, оверлей кладётся безусловно.
    if (didSaveStrict) {
      try {
        const api = (
          window as unknown as {
            matrica?: { engines?: { card?: { get?: (id: string) => Promise<unknown> } } };
          }
        ).matrica;
        const r = (await api?.engines?.card?.get?.(props.engineId)) as {
          ok?: boolean;
          row?: Record<string, unknown> | null;
        } | null;
        if (r?.ok && r.row) {
          const { sync_status, ...rest } = r.row as Record<string, unknown> & { sync_status?: unknown };
          setStrictSyncStatus(String(sync_status ?? 'pending'));
          setStrictOverlay(rest);
        }
      } catch {
        // остаёмся на текущем экране, pull догонит
      }
    }
    // Продление резерва — СОБЫТИЙНОЕ (при сохранении) и не чаще половины TTL.
    // Продление по таймеру = heartbeat в durable-ledger, это прод-инцидент M28.
    if (shouldRenewEngineReservation(reservation, { nowMs: Date.now(), viewerUserId: props.currentUserId })) {
      void window.matrica.engines.reservation.acquire(props.engineId).catch(() => undefined);
    }
  }

  async function handleDelete() {
    if (!canEditEnginesEff) return;
    // Причина обязательна (решение владельца 27.10.2026): номер РМЗ остаётся в реестре
    // навсегда, и через год только эта строка объясняет, почему номера идут с пропуском.
    const reason = await promptText({
      title: 'Удаление карточки двигателя',
      detail: `Будет удалён двигатель «${String(engineNumber || '').trim() || props.engineId}» (марка: ${String(engineBrand || '—').trim()}). Номер РМЗ сохранится в истории и не будет выдан повторно. Действие обычно нельзя отменить.`,
      placeholder: 'Почему карточку удаляют',
      confirmLabel: 'Удалить',
      validate: (value) => (value.trim() ? null : 'Причина обязательна — без неё карточка не удаляется.'),
    });
    if (reason == null) return;
    try {
      setSaveStatus('Удаление…');
      const r = await window.matrica.engines.delete(props.engineId, reason.trim());
      if (!r.ok) {
        setSaveStatus(`Ошибка удаления: ${r.error ?? 'unknown'}`);
        return;
      }
      await props.onEngineUpdated();
      setSaveStatus('Удалено');
      setTimeout(() => setSaveStatus(''), 900);
      props.onClose();
    } catch (e) {
      setSaveStatus(`Ошибка удаления: ${String(e)}`);
    }
  }

  async function auditEditDone() {
    try {
      if (!sessionHadChanges.current) return;
      const base = initialSnapshot.current;
      const fieldsChanged: string[] = [];
      const push = (ru: string, a: string, b: string) => {
        if ((a ?? '') !== (b ?? '')) fieldsChanged.push(ru);
      };
      push('Номер', base?.engineNumber ?? '', String(engineNumber ?? ''));
      push('Внутренний номер', base?.internalNumberFull ?? '', internalNumberFull);
      push('Марка', base?.engineBrand ?? '', String(engineBrand ?? ''));
      push('Дата прихода', base?.arrivalDate ?? '', String(arrivalDate ?? ''));
      if (!fieldsChanged.length) return;
      await window.matrica.audit.add({
        action: 'ui.engine.edit_done',
        entityId: props.engineId,
        tableName: 'entities',
        payload: {
          engineId: props.engineId,
          engineNumber: String(engineNumber || '').trim() || null,
          engineBrand: String(engineBrand || '').trim() || null,
          fieldsChanged,
          summaryRu: `Изменил: ${fieldsChanged.join(', ')}`,
        },
      });
      // Новая базовая точка: следующая правка той же карточки не должна
      // перечислять поля, о которых уже отчитались.
      initialSnapshot.current = {
        engineNumber: String(engineNumber ?? ''),
        internalNumberFull,
        engineBrand: String(engineBrand ?? ''),
        arrivalDate: String(arrivalDate ?? ''),
      };
      setSessionChanged(false);
    } catch {
      // ignore
    }
  }

  // Тела close-действий читают почти весь стейт карточки, поэтому список зависимостей
  // регистрации молча расходился с ними: правка ТОЛЬКО внутреннего номера или причины
  // утиля не двигала ни одной зависимости, App звал устаревшее замыкание, оно клало в
  // nextValues до-правочные значения — и правка терялась вместе с черновиком.
  // Держим свежие действия в ref, а регистрируем стабильные обёртки.
  const closeActions: CardCloseActions = {
    isDirty: () => sessionHadChanges.current,
    saveAndClose: async () => {
      await saveAllAndClose();
      setSessionChanged(false);
    },
    reset: async () => {
      // Канон сброса (как в карточке контракта, #1240): погасить грязь ДО
      // перезагрузки, отменить отложенный автосейв, стереть черновик и гейт
      // восстановления — иначе load подтягивал сброшенное с диска обратно.
      setSessionChanged(false);
      cancelPendingDraftSave();
      await clearDraft();
      draftRestoredRef.current = false;
      await props.onReload();
    },
    closeWithoutSave: () => {
      // Отменяем таймер ДО clear: иначе поздний автосейв воскрешает стёртый
      // черновик и карточка всплывает «несохранённой» на следующем входе.
      cancelPendingDraftSave();
      setSessionChanged(false);
      void clearDraft();
    },
    keepDraft: async () => {
      cancelPendingDraftSave();
      // Та же ловушка, что и в saveAllAndClose, плюс автоматика: App сам жмёт
      // «Оставить черновик» по 10-секундному таймеру, поэтому без права на запись
      // отошедший от экрана оператор потерял бы правки вообще без своего участия.
      if (!canEditEnginesEff) {
        if (sessionHadChanges.current) {
          const msg = 'Карточку занял другой оператор — черновик НЕ сохранён. Скопируйте правки и откройте карточку заново.';
          setSaveStatus(msg);
          throw new Error(msg);
        }
        setSessionChanged(false);
        return;
      }
      await saveDraftNow(currentDraftSnapshot());
      setSessionChanged(false);
    },
    copyToNew: async () => {
      const r = await window.matrica.engines.create();
      if (r?.id) {
        // E4: копия пишется strict-путём (реплика + push), а не тремя setAttr:
        // setAttr ушёл из записи карточки в E3b, EAV-путь для полей закрыт.
        const api = (
          window as unknown as {
            matrica?: { engines?: { card?: { save?: (a: unknown) => Promise<unknown> } } };
          }
        ).matrica;
        await api?.engines?.card?.save?.({
          id: r.id,
          fields: {
            engine_number: engineNumber + ' (копия)',
            engine_brand: engineBrand || null,
            engine_brand_id: engineBrandId || null,
          },
        });
      }
    },
  };
  const closeActionsRef = useRef(closeActions);
  closeActionsRef.current = closeActions;

  const registerCardCloseActions = props.registerCardCloseActions;
  useEffect(() => {
    if (!registerCardCloseActions) return;
    registerCardCloseActions({
      isDirty: () => closeActionsRef.current.isDirty(),
      saveAndClose: () => closeActionsRef.current.saveAndClose(),
      reset: () => closeActionsRef.current.reset(),
      closeWithoutSave: () => closeActionsRef.current.closeWithoutSave(),
      copyToNew: () => closeActionsRef.current.copyToNew(),
      keepDraft: async () => {
        await closeActionsRef.current.keepDraft?.();
      },
    });
    return () => { registerCardCloseActions(null); };
  }, [registerCardCloseActions]);

  // B6.2-1b-ii: вложения карточки пишутся дверью карточки (строгая реплика), а не
  // общим EAV-путём: иначе добавленные строгие колонки устаревают. Поле в двери —
  // код атрибута, значение — список FileRef (как его отдаёт карточка).
  async function saveEngineAttachments(
    code: 'attachments' | 'passport_attachments' | 'reclamation_attachments',
    next: any[],
  ) {
    if (!canEditEnginesEff) return { ok: false as const, error: 'нет права на изменение карточки' };
    try {
      setSaveStatus('Сохраняю...');
      const r = (await window.matrica.engines.card.save({
        id: props.engineId,
        fields: { [code]: next },
      })) as { ok?: boolean; error?: string } | null;
      if (!r?.ok) {
        const error = String(r?.error ?? 'не удалось сохранить вложения');
        setSaveStatus(`Ошибка сохранения: ${error}`);
        return { ok: false as const, error };
      }
      await props.onEngineUpdated();
      setSaveStatus('Сохранено');
      setTimeout(() => setSaveStatus(''), 700);
      return { ok: true as const };
    } catch (e) {
      const error = String(e);
      setSaveStatus(`Ошибка сохранения: ${error}`);
      return { ok: false as const, error };
    }
  }

  async function saveAttachments(next: any[]) {
    return saveEngineAttachments('attachments', next);
  }

  // Вложения паспорта — отдельным списком от «Фото и документов»: скан паспорта
  // изделия — не то же самое, что снимки узлов. Файлы лежат в file_assets, в
  // карточке — только ссылки (строгая колонка реплики, дверь карточки).
  async function savePassportAttachments(next: any[]) {
    return saveEngineAttachments('passport_attachments', next);
  }

  // Состояние вкладки «Рекламация» остаётся здесь (панель не размонтируется, от этого
  // зависят сохранение при закрытии, черновик и печать), а компонент шлёт сюда патчи.
  //
  // С 10.11.2026 рекламаций может быть НЕСКОЛЬКО (очередь заездов, владелец: «рекламаций
  // может быть несколько, и они должны иметь свою очередность»). Очередь живёт в строгой
  // таблице `erp_engine_reclamations` и правится на вкладке; эти EAV-атрибуты остаются
  // ЗЕРКАЛОМ последней (текущей) рекламации — по ним читают синяя метка в списке и
  // источник правды по датам (`resolveEngineTruthDates`).
  function applyReclamationPatch(patch: Partial<ReclamationDraft>) {
    setSessionChanged(true);
    if (patch.acceptedDate !== undefined) setReclAcceptedDate(patch.acceptedDate);
    if (patch.defectDescription !== undefined) setReclCustomerReason(patch.defectDescription);
    if (patch.actualDefect !== undefined) setReclActualDefect(patch.actualDefect);
    if (patch.defectNature !== undefined) setReclDefectNature(patch.defectNature);
    if (patch.actNumber !== undefined) setReclActNumber(patch.actNumber);
    if (patch.actDate !== undefined) setReclVerdictDate(patch.actDate);
    if (patch.shippedDate !== undefined) setReclShippedDate(patch.shippedDate);
    if (patch.comment !== undefined) setReclComment(patch.comment);
  }

  // Вложения рекламации живут отдельным списком от «Фото и документов» двигателя:
  // акт исследования и письмо заказчика — не то же самое, что снимки узлов.
  async function saveReclamationAttachments(next: any[]) {
    return saveEngineAttachments('reclamation_attachments', next);
  }

  // Дефектовка → заявка в снабжение: создаём черновик и кладём в него детали «к заказу».
  async function handleCreateSupplyRequestFromDefects(items: SupplyRequestItem[], photos: FileRef[] = []) {
    if (!items.length) return;
    setSaveStatus('Создаём заявку в снабжение…');
    try {
      const created = await window.matrica.supplyRequests.create();
      if (!created?.ok) {
        setSaveStatus(`Ошибка: ${String(created?.error ?? 'не удалось создать заявку')}`);
        return;
      }
      const payload = { ...created.payload, items, ...(photos.length ? { attachments: photos } : {}) };
      const upd = await window.matrica.supplyRequests.update({ id: created.id, payload });
      if (!upd?.ok) {
        setSaveStatus(`Ошибка: ${String(upd?.error ?? 'не удалось записать позиции заявки')}`);
        return;
      }
      setSaveStatus(`Заявка ${created.payload.requestNumber} создана (${items.length} поз.)`);
      props.onOpenSupplyRequest?.(created.id);
    } catch (e) {
      setSaveStatus(`Ошибка: ${String(e)}`);
    }
  }

  async function loadLinkLists() {
    const types = await window.matrica.admin.entityTypes.list();
    typeIdByCode.current = Object.fromEntries(types.map((t) => [String(t.code), String(t.id)]));
    const typeIdByCodeMap = new Map(types.map((t) => [t.code, t.id] as const));
    const engineType = types.find((t) => String(t.code) === 'engine');
    if (engineType?.id) {
      setEngineTypeId(String(engineType.id));
      const defs = await window.matrica.admin.attributeDefs.listByEntityType(String(engineType.id));
      setEngineDefs(defs as AttributeDefRow[]);
      setCoreDefsReady(false);
    }
    async function load(code: string, key: string) {
      const tid = typeIdByCodeMap.get(code);
      if (!tid) return;
      // Per-вызов catch (тема H): section-гейт отказывает в чужом разделе (contract → раздел
      // «Договоры») исключением; без catch reject ронял весь Promise.all и пустел даже цех.
      // Теперь недоступный справочник просто остаётся пустым, остальные грузятся.
      try {
        if (code === 'customer') {
          const opts = await loadCounterpartySearchOptions(String(tid));
          setLinkLists((p) => ({ ...p, [key]: opts }));
          return;
        }
        if (code === 'contract') {
          const opts = await loadContractSearchOptions(String(tid));
          setLinkLists((p) => ({ ...p, [key]: opts }));
          return;
        }
        const rows = await window.matrica.admin.entities.listByEntityType(tid);
        const opts = mapEntityRowsToSearchOptions(rows);
        setLinkLists((p) => ({ ...p, [key]: opts }));
      } catch {
        /* нет доступа к разделу этого справочника — поле останется пустым */
      }
    }
    // Параллельно — иначе customer/contract ждут engine_brand и в поле секунду мигает UUID.
    await Promise.all([
      load('engine_brand', 'engine_brand'),
      load('customer', 'customer_id'),
      load('contract', 'contract_id'),
    ]);
    // Характер дефекта: встроенные четыре плюс всё, что уже вводили на заводе.
    // Отдельного типа-справочника у него нет намеренно (план reclamation-tab-redesign-2026-08).
    void window.matrica.engines
      .reclamationNatures()
      .then((list) => {
        if (Array.isArray(list) && list.length > 0) setReclNatureOptions(list);
      })
      .catch(() => {
        /* список остаётся встроенным — поле работает */
      });
    // Цеха — из directory_workshops (канон), не из workshop_ref entity-type.
    try {
      const wr = await window.matrica.workshops.list({ activeOnly: true });
      if (wr?.ok) setWorkshopOptions(wr.rows.map((w) => ({ id: String(w.id), label: String(w.name) })));
    } catch {
      /* ignore — селектор просто будет пустым */
    }
  }

  useEffect(() => {
    if (!props.canViewMasterData) return;
    void loadLinkLists();
  }, [props.canViewMasterData]);

  // Порядок вкладки «Основное» задаёт массив desired: persistFieldOrder перезаписывает
  // sortOrder дефов по нему (база 10), и orderFieldsByDefs сортирует поля по нему же. Порядок
  // из shared (f.order) для УЖЕ заведённого поля не действует — его перебивает запись в БД,
  // поэтому «накладная у своей даты» держится здесь, а не в ENGINE_EXTRA_MAIN_FIELDS.
  const statusDefs = (codes: StatusCode[], offset = 0) => {
    const out: Array<{ code: string; name: string; dataType: 'text' | 'date' | 'boolean'; sortOrder: number }> = [];
    for (const [i, code] of codes.entries()) {
      out.push({ code, name: STATUS_LABELS[code], dataType: 'boolean', sortOrder: 60 + (offset + i) * 2 });
      out.push({ code: statusDateCode(code), name: `Дата ${STATUS_LABELS[code]}`, dataType: 'date', sortOrder: 61 + (offset + i) * 2 });
    }
    return out;
  };
  const flatFieldDefs = (codes: string[]) => {
    const out: Array<{ code: string; name: string; dataType: 'text' | 'date' | 'boolean'; sortOrder: number }> = [];
    for (const code of codes) {
      const f = ENGINE_FLAT_FIELDS.find((x) => x.code === code);
      if (!f) continue;
      out.push({
        code: f.code,
        name: f.label,
        dataType: f.kind === 'date' ? 'date' : f.kind === 'bool' ? 'boolean' : 'text',
        // У накладных порядок задаёт MAIN_FIELD_EXTRA_DEFAULT_ORDER: он же стоит в
        // mainFieldItems, и два места обязаны сойтись, иначе первое сохранение разъедется.
        sortOrder: MAIN_FIELD_EXTRA_DEFAULT_ORDER[f.code] ?? f.order,
      });
    }
    return out;
  };

  useEffect(() => {
    if (!props.canEditMasterData || !engineTypeId || engineDefs.length === 0 || coreDefsReady) return;
    const desired = [
      { code: 'engine_number', name: 'Номер двигателя', dataType: 'text', sortOrder: 10 },
      { code: ENGINE_INTERNAL_NUMBER_CODE, name: 'Внутренний номер', dataType: 'text', sortOrder: 15 },
      { code: ENGINE_INTERNAL_NUMBER_YEAR_CODE, name: 'Год внутреннего номера', dataType: 'number', sortOrder: 16 },
      {
        code: 'engine_brand_id',
        name: 'Марка двигателя',
        dataType: 'link',
        sortOrder: 20,
        metaJson: JSON.stringify({ linkTargetTypeCode: 'engine_brand' }),
      },
      {
        code: 'customer_id',
        name: 'Контрагент',
        dataType: 'link',
        sortOrder: 30,
        metaJson: JSON.stringify({ linkTargetTypeCode: 'customer' }),
      },
      {
        code: 'contract_id',
        name: 'Контракт',
        dataType: 'link',
        sortOrder: 40,
        metaJson: JSON.stringify({ linkTargetTypeCode: 'contract' }),
      },
      { code: 'contract_section_number', name: 'ДС контракта', dataType: 'text', sortOrder: 45 },
      { code: 'arrival_date', name: 'Дата прихода', dataType: 'date', sortOrder: 50 },
      // Налкладная прихода — вплотную к дате прихода. Раньше она приезжала в общем
      // развороте плоских полей в конце и стояла далеко под своей датой (владелец 01.10.2026).
      ...flatFieldDefs(['arrival_invoice']),
      // Статусы разрезаны пополам: накладная отгрузки встаёт сразу за датой отгрузки,
      // поэтому блок идти целиком не может. Нумерация sortOrder сквозная (смещение SHIPMENT_SPLIT),
      // иначе вторая половина статусов получила бы те же номера, что первая.
      ...statusDefs(STATUS_DISPLAY_ORDER.slice(0, SHIPMENT_SPLIT)),
      ...flatFieldDefs(['shipment_invoice']),
      ...statusDefs(STATUS_DISPLAY_ORDER.slice(SHIPMENT_SPLIT), SHIPMENT_SPLIT),
      // Рекламация (вкладка «Рекламация»; переделка reclamation-tab-redesign-2026-08).
      // Имена — те же, что видит оператор на вкладке: иначе администраторские списки
      // атрибутов и выгрузки зовут поле по-старому.
      { code: 'reclamation_flag', name: 'Рекламационный', dataType: 'boolean', sortOrder: 80 },
      { code: 'reclamation_accepted_date', name: 'Дата приёмки по рекламации', dataType: 'date', sortOrder: 81 },
      { code: 'reclamation_customer_reason', name: 'Описание дефекта изделия', dataType: 'text', sortOrder: 82 },
      { code: 'reclamation_actual_defect', name: 'Фактически установленный дефект', dataType: 'text', sortOrder: 83 },
      { code: 'reclamation_defect_nature', name: 'Установленный характер дефекта', dataType: 'text', sortOrder: 84 },
      { code: 'reclamation_act_number', name: 'Номер акта исследования', dataType: 'text', sortOrder: 85 },
      { code: 'reclamation_verdict_date', name: 'Дата акта исследования', dataType: 'date', sortOrder: 86 },
      { code: 'reclamation_shipped_date', name: 'Дата отправки после рекламации', dataType: 'date', sortOrder: 87 },
      { code: 'reclamation_comment', name: 'Комментарий по рекламации', dataType: 'text', sortOrder: 88 },
      { code: 'reclamation_attachments', name: 'Вложения рекламации', dataType: 'json', sortOrder: 89 },
      { code: 'passport_attachments', name: 'Вложения паспорта', dataType: 'json', sortOrder: 93 },
      { code: 'scrap_reason', name: 'Причина утиля', dataType: 'text', sortOrder: 78 },
      // Повторный заезд / коллизия номера (Ф2)
      { code: 'repeat_arrival_flag', name: 'Повторный заезд', dataType: 'boolean', sortOrder: 90 },
      { code: 'number_collision_flag', name: 'Коллизия номера', dataType: 'boolean', sortOrder: 91 },
      { code: 'previous_arrival_id', name: 'Прежний заезд (ссылка)', dataType: 'text', sortOrder: 92 },
      ...flatFieldDefs(ENGINE_FLAT_FIELDS.map((f) => f.code).filter((code) => !MAIN_FIELD_EXTRA_ORDER.includes(code))),
    ];
    void ensureAttributeDefs(engineTypeId, desired, engineDefs).then((next) => {
      const orderedCodes = desired.map((f) => f.code);
      void persistFieldOrder(orderedCodes, next, { entityTypeId: engineTypeId }).then(() => {
        setEngineDefs([...next]);
        setCoreDefsReady(true);
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- effect itself writes engineDefs (setEngineDefs after ensureAttributeDefs); keying on engineDefs identity would re-trigger after every ensure pass — length + coreDefsReady gate is the intended one-shot trigger
  }, [props.canEditMasterData, engineTypeId, engineDefs.length, coreDefsReady]);

  async function createMasterDataItem(typeCode: string, label: string): Promise<string | null> {
    if (!props.canEditMasterData) return null;
    if (typeCode === 'customer') {
      const r = (await window.matrica.contracts.counterparty.create({
        fields: { name: label.trim() },
      })) as { ok: boolean; row?: { id: string }; error?: string } | null;
      if (!r?.ok || !r.row?.id) {
        setSaveStatus(`Ошибка создания: ${r?.error ?? typeCode}`);
        return null;
      }
      await loadLinkLists();
      return r.row.id;
    }
    if (typeCode === 'contract') {
      const r = (await window.matrica.contracts.contract.create({
        fields: { number: label.trim() },
      })) as { ok: boolean; row?: { id: string }; error?: string } | null;
      if (!r?.ok || !r.row?.id) {
        setSaveStatus(`Ошибка создания: ${r?.error ?? typeCode}`);
        return null;
      }
      await loadLinkLists();
      return r.row.id;
    }
    const typeId = typeIdByCode.current[typeCode];
    if (!typeId) {
      setSaveStatus(`Справочник не найден: ${typeCode}`);
      return null;
    }
    const created = await window.matrica.admin.entities.create(typeId);
    if (!created.ok || !created.id) {
      setSaveStatus(`Ошибка создания: ${typeCode}`);
      return null;
    }
    const attr = 'name';
    await window.matrica.admin.entities.setAttr(created.id, attr, label);
    await loadLinkLists();
    return created.id;
  }

  // Резиновые поля верхнего блока: floor 30 символов, потолок ~48ch — не на всю ширину экрана.
  const elasticFieldStyle: React.CSSProperties = { width: '100%', minWidth: '30ch', maxWidth: '48ch' };

  const arrivalBadgeStyle: React.CSSProperties = {
    fontSize: 11,
    fontWeight: 700,
    padding: '2px 8px',
    borderRadius: 10,
    background: 'rgba(37, 99, 235, 0.12)',
    color: '#1d4ed8',
    border: '1px solid rgba(37, 99, 235, 0.35)',
  };
  const arrivalLinkStyle: React.CSSProperties = {
    background: 'none',
    border: 'none',
    color: '#2563eb',
    cursor: 'pointer',
    fontSize: 11,
    textDecoration: 'underline',
    padding: 0,
  };
  // Подпись заезда одна на всё приложение (shared), здесь только заглавная буква начала строки.
  const arrivalLabel = (placement: ArrivalPlacement): string => {
    const text = arrivalPlacementLabel(placement);
    return text.charAt(0).toUpperCase() + text.slice(1);
  };

  // Подписи накладных берём из shared (ENGINE_FLAT_FIELDS), чтобы слово на карточке и в
  // справочнике атрибутов не разошлось.
  const mainFieldExtraLabel: Record<string, string> = Object.fromEntries(
    ENGINE_FLAT_FIELDS.filter((f) => MAIN_FIELD_EXTRA_ORDER.includes(f.code)).map((f) => [f.code, f.label]),
  );

  const mainFieldItems = [
    {
      code: 'engine_number',
      defaultOrder: 10,
      label: 'Номер двигателя',
      value: engineNumber,
      render: (
        <>
          <Input
            value={engineNumber}
            disabled={!canEditEnginesEff}
            // Fill the value column like the sibling fields (Марка/Контрагент). data-autogrow="off"
            // opts this input OUT of the global auto-grow hook (useAutoGrowInputs), which otherwise
            // shrinks every text input to its content width and collapses this field to ~86px,
            // overriding the inline width:100%. With auto-grow off, width:100% (+ 30ch floor for
            // long numbers like «2Ж11АТ1798…») makes it span the row like the fields below it.
            data-autogrow="off"
            style={{ width: '100%', minWidth: '30ch' }}
            onChange={(e) => {
              setSessionChanged(true);
              setEngineNumber(e.target.value);
            }}
          />
          {numberCollisionFlag && (
            <div style={{ marginTop: 4, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={arrivalBadgeStyle}>⚠ Коллизия номера</span>
              <span style={{ fontSize: 11, color: 'var(--subtle)' }}>Другой физический двигатель с совпавшим номером.</span>
            </div>
          )}
          {/* Карточка говорит о себе местом в группе заездов, а не собственным флагом: «повторный
              заезд» бывает и третьим по счёту, а самый старый заезд группы — уже архив. Единственный
              заезд (группы нет) блока не показывает — лишняя строка в обычной карточке. */}
          {arrivalGroup && (
            <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 3 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <span style={arrivalBadgeStyle}>{arrivalLabel(arrivalGroup.placement)}</span>
                {arrivalGroup.placement.role === 'current' ? (
                  <span style={{ fontSize: 11, color: 'var(--subtle)' }}>
                    Этот заезд — действующий; прежние заезды того же двигателя остаются в архиве.
                  </span>
                ) : null}
              </div>
              {arrivalGroup.placement.role === 'current' && arrivalGroup.archived.length > 0 ? (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'baseline', fontSize: 11, color: 'var(--subtle)' }}>
                  <span>Архивных заездов: {arrivalGroup.archived.length}</span>
                  {arrivalGroup.archived.map((o) =>
                    props.onOpenEngine ? (
                      <button key={o.id} type="button" onClick={() => props.onOpenEngine?.(o.id)} style={arrivalLinkStyle}>
                        {arrivalPlacementLabel(o.placement)} →
                      </button>
                    ) : (
                      <span key={o.id}>{arrivalPlacementLabel(o.placement)}</span>
                    ),
                  )}
                </div>
              ) : null}
              {arrivalGroup.placement.role === 'archived' ? (
                // Заметно: оператор, открывший старый заезд из поиска, должен сразу увидеть, что
                // работать надо не здесь, — иначе он допишет историю в архив.
                <div
                  style={{
                    display: 'flex',
                    gap: 8,
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    padding: '4px 8px',
                    borderRadius: 8,
                    background: 'rgba(180, 83, 9, 0.10)',
                    border: '1px solid rgba(180, 83, 9, 0.35)',
                    color: '#b45309',
                    fontSize: 11,
                    fontWeight: 600,
                  }}
                >
                  <span>Есть более свежий заезд этого двигателя — новые работы пишите в него.</span>
                  {arrivalGroup.current && props.onOpenEngine ? (
                    <button
                      type="button"
                      onClick={() => props.onOpenEngine?.(arrivalGroup.current!.id)}
                      style={{ ...arrivalLinkStyle, fontWeight: 700 }}
                    >
                      свежий заезд →
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          )}
          <EngineDuplicateHint
            matches={dupMatches}
            showSimilar={isNewEngine}
            bypassFlagSet={repeatArrivalFlag || numberCollisionFlag}
            canChoosePath={isNewEngine && canEditEnginesEff}
            {...(props.onOpenEngine ? { onOpenEngine: props.onOpenEngine } : {})}
            {...(props.onOpenEngineReclamation ? { onChooseReclamation: props.onOpenEngineReclamation } : {})}
            onChooseRepeatArrival={(previousEngineId) => {
              setSessionChanged(true);
              setRepeatArrivalFlag(true);
              setNumberCollisionFlag(false);
              setPreviousArrivalId(previousEngineId);
            }}
            onChooseCollision={() => {
              setSessionChanged(true);
              setNumberCollisionFlag(true);
              setRepeatArrivalFlag(false);
              setPreviousArrivalId('');
            }}
          />
        </>
      ),
    },
    {
      code: ENGINE_INTERNAL_NUMBER_CODE,
      defaultOrder: 15,
      label: 'Внутренний номер',
      value: internalNumber,
      render: (
        <>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <Input
              value={internalNumber}
              disabled={!canEditEnginesEff}
              data-autogrow="off"
              placeholder="41"
              title="Номер из журнала дефектовки — тот, что набивается на детали этого двигателя"
              style={{ width: '100%', minWidth: '12ch', maxWidth: '16ch' }}
              onChange={(e) => {
                setSessionChanged(true);
                setInternalNumber(e.target.value);
              }}
              onBlur={() => {
                // Разбираем ввод только на blur: на каждом нажатии «41/2» читалось бы как 2002 год.
                const fields = resolveInternalNumberFields();
                setInternalNumber(fields.number);
                setInternalNumberYear(fields.year == null ? '' : String(fields.year));
              }}
            />
            <span style={{ color: 'var(--subtle)' }}>/</span>
            <Input
              value={internalNumberYear}
              disabled={!canEditEnginesEff}
              data-autogrow="off"
              placeholder="год"
              title="Год присвоения номера. Подставляется текущий — нумерация в журнале каждый год начинается заново."
              style={{ width: '100%', minWidth: '7ch', maxWidth: '9ch' }}
              onChange={(e) => {
                setSessionChanged(true);
                setInternalNumberYear(e.target.value.replace(/\D/g, '').slice(0, 4));
              }}
            />
            {internalNumberFull && !internalDup && (
              <span style={{ fontSize: 12, color: 'var(--subtle)' }}>
                полный номер: <b>{internalNumberFull}</b>
              </span>
            )}
          </div>
          {/* Дубль держим (красная строка — единственное, что здесь нужно оператору),
              а пояснительный текст про журнал дефектовки снят: подсказка про клеймо
              уже висит на вкладке дефектовки, где её и читают. */}
          {internalDup && (
            <div style={{ marginTop: 4, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, color: '#b91c1c' }}>{engineInternalNumberDuplicateMessage(internalDup)}</span>
              {props.onOpenEngine && (
                <button
                  type="button"
                  onClick={() => props.onOpenEngine?.(internalDup.id)}
                  style={{ background: 'none', border: 'none', color: '#2563eb', cursor: 'pointer', fontSize: 12, textDecoration: 'underline', padding: 0 }}
                >
                  открыть занявший →
                </button>
              )}
            </div>
          )}
        </>
      ),
    },
    {
      code: 'rmz_number',
      defaultOrder: 16,
      label: 'Номер РМЗ',
      value: rmzCode,
      render: (
        <span
          title="Программный номер карточки: присваивается автоматически при создании, не переиспользуется и остаётся в истории после удаления"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}
        >
          {rmzCode ? (
            <b>{rmzCode}</b>
          ) : (
            <span style={{ color: 'var(--subtle)' }}>присваивается — карточка ещё не доехала до сервера</span>
          )}
        </span>
      ),
    },
    // Номер карточки ИЗДЕЛИЯ (`ИЗД12`) — только у вида «изделие/деталь». У двигателя
    // такого номера не бывает (двигатель получает номер RMZ), и поле не должно обещать
    // ожидание номера, которого не будет никогда. Номер выдаёт сервер и приезжает
    // репликой реестра (Э5.2c): в строке карточки его нет.
    productType !== 'engine'
      ? {
          code: 'product_number',
          defaultOrder: 17,
          label: 'Номер изделия',
          value: productNumber,
          render: (
            <span
              title="Сквозной номер карточки изделия: выдаёт сервер, не переиспользуется и остаётся в истории после удаления"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}
            >
              {productNumber ? (
                <b>{productNumber}</b>
              ) : (
                <span style={{ color: 'var(--subtle)' }}>присваивается — карточка ещё не доехала до сервера</span>
              )}
            </span>
          ),
        }
      : null,
    {
      code: 'engine_brand_id',
      defaultOrder: 20,
      label: 'Марка двигателя',
      value: engineBrand,
      render: (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 8, alignItems: 'start' }}>
          <EntityReferenceField
            target="engine_brand"
            targetLabel="Марка двигателя"
            value={engineBrandId || null}
            options={engineBrandOptions}
            disabled={!canEditEnginesEff}
            canCreate={props.canEditMasterData}
            createLabel="Новая марка двигателя"
            onChange={(next) => {
              const nextId = next ?? '';
              const label = next ? engineBrandOptions.find((o) => o.id === next)?.label ?? '' : '';
              setSessionChanged(true);
              setEngineBrandId(nextId);
              setEngineBrand(label);
              if (productType !== 'engine') {
                const previousBrand = lastBrandLabelRef.current;
                if (label.trim()) lastBrandLabelRef.current = label;
                setProductName((current) =>
                  productNameAfterBrandChange({
                    productName: current,
                    previousBrand,
                    nextBrand: label,
                  }),
                );
              }
            }}
            onCreate={async (label) => {
              const id = await createMasterDataItem('engine_brand', label);
              if (!id) return null;
              setSessionChanged(true);
              setEngineBrandId(id);
              setEngineBrand(label);
              if (productType !== 'engine') {
                const previousBrand = lastBrandLabelRef.current;
                if (label.trim()) lastBrandLabelRef.current = label;
                setProductName((current) =>
                  productNameAfterBrandChange({
                    productName: current,
                    previousBrand,
                    nextBrand: label,
                  }),
                );
              }
              return id;
            }}
            onQuickCreate={async (request) => {
              const result = await quickCreateEntity(request);
              if (result) await loadLinkLists();
              return result;
            }}
            {...(props.onOpenEngineBrand ? { onOpen: props.onOpenEngineBrand } : {})}
          />
          {(linkLists.engine_brand ?? []).length === 0 && (
            <span style={{ color: 'var(--subtle)', fontSize: 12 }}>Справочник марок пуст — выберите или создайте значение.</span>
          )}
        </div>
      ),
    },
    {
      code: 'arrival_date',
      defaultOrder: 50,
      label: 'Дата прихода',
      value: arrivalDate,
      render: (
        <Input
          type="date"
          value={arrivalDate}
          disabled={!canEditEnginesEff}
          style={elasticFieldStyle}
          onChange={(e) => {
            setSessionChanged(true);
            setArrivalDate(e.target.value);
          }}
        />
      ),
    },
    {
      code: 'status_customer_sent',
      defaultOrder: 55,
      // Накладная отгрузки имеет defaultOrder 56 — между датой отгрузки и приёмкой.
      label: 'Дата отгрузки',
      value: toInputDateValue(statusDates.status_customer_sent),
      render: (
        <Input
          type="date"
          value={toInputDateValue(statusDates.status_customer_sent)}
          disabled={!canEditEnginesEff}
          style={elasticFieldStyle}
          onChange={(e) => {
            setSessionChanged(true);
            setStatusDates((prev) => ({ ...prev, status_customer_sent: fromInputDateValue(e.target.value) }));
          }}
        />
      ),
    },
    {
      code: 'status_customer_accepted',
      defaultOrder: 57,
      label: 'Дата приёмки заказчиком',
      value: toInputDateValue(statusDates.status_customer_accepted),
      render: (
        <Input
          type="date"
          value={toInputDateValue(statusDates.status_customer_accepted)}
          disabled={!canEditEnginesEff}
          style={elasticFieldStyle}
          onChange={(e) => {
            setSessionChanged(true);
            setStatusDates((prev) => ({ ...prev, status_customer_accepted: fromInputDateValue(e.target.value) }));
          }}
        />
      ),
    },
    // Налкладные вставляются по местам (рядом со своими датами), остальные плоские поля
    // идут общим разворотом: их defaultOrder (51/71) тянул бы накладные вниз вкладки.
    ...MAIN_FIELD_EXTRA_ORDER.map((code) => ({
      code,
      defaultOrder: MAIN_FIELD_EXTRA_DEFAULT_ORDER[code],
      label: mainFieldExtraLabel[code],
      value: flatValues[code] ?? '',
      render: (
        <Input
          value={flatValues[code] ?? ''}
          disabled={!canEditEnginesEff}
          data-autogrow="off"
          style={{ ...elasticFieldStyle, width: '100%' }}
          onChange={(e) => setFlatValue(code, e.target.value)}
        />
      ),
    })),
    ...ENGINE_EXTRA_MAIN_FIELDS.filter((f) => !MAIN_FIELD_EXTRA_ORDER.includes(f.code)).map((f) => ({
      code: f.code,
      defaultOrder: f.order,
      label: f.label,
      value: flatValues[f.code] ?? '',
      render: (
        <Input
          {...(f.kind === 'date' ? { type: 'date' as const } : {})}
          value={flatValues[f.code] ?? ''}
          disabled={!canEditEnginesEff}
          data-autogrow="off"
          style={{ ...elasticFieldStyle, width: '100%' }}
          onChange={(e) => setFlatValue(f.code, e.target.value)}
        />
      ),
    })),
    props.canViewMasterData
      ? {
          code: 'customer_id',
          defaultOrder: 30,
          label: 'Контрагент',
          value: linkLabel('customer_id', effectiveCustomerId),
          render: contractCustomerId ? (
            // Договор выбран — заказчик берётся из него и руками не правится: чтобы сменить
            // заказчика, меняют договор. Подпись говорит откуда значение, иначе поле выглядит
            // сломанным («почему не редактируется?»).
            <div style={{ display: 'grid', gap: 4 }}>
              <div data-customer-source="contract">{linkLabel('customer_id', contractCustomerId)}</div>
              <div style={{ fontSize: 12, color: 'var(--subtle)' }}>из договора — меняется вместе с ним</div>
            </div>
          ) : (
            // Договора нет — работает запасной путь: заказчик указывается в карточке, и он же
            // фильтрует список договоров ниже (C-#8).
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(30ch, 48ch) auto', gap: 8, alignItems: 'start' }}>
              <EntityReferenceField
                target="customer"
                targetLabel="Контрагент"
                value={customerId || null}
                options={linkLists.customer_id ?? []}
                disabled={!canEditEnginesEff}
                canCreate={props.canEditMasterData}
                createLabel="Контрагент"
                onChange={(next) => {
                  const v = next ?? '';
                  setSessionChanged(true);
                  setCustomerId(v);
                  // Сменили контрагента — сбрасываем контракт/ДС, если они принадлежат другому
                  // контрагенту (его UUID нет в searchText опции контракта).
                  if (v && contractId) {
                    const opt = (linkLists.contract_id ?? []).find((o) => o.id === contractId);
                    if (opt && !(opt.searchText ?? '').includes(v)) {
                      setContractId('');
                      setContractSectionNumber('');
                    }
                  }
                }}
                onCreate={async (label) => createMasterDataItem('customer', label)}
                onQuickCreate={async (request) => {
                  const result = await quickCreateEntity(request);
                  if (result) await loadLinkLists();
                  return result;
                }}
                {...(props.onOpenCounterparty ? { onOpen: props.onOpenCounterparty } : {})}
              />
            </div>
          ),
        }
      : null,
    props.canViewMasterData
      ? {
          code: 'contract_id',
          defaultOrder: 40,
          label: 'Контракт',
          value: linkLabel('contract_id', contractId),
          render: (
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(30ch, 48ch) auto', gap: 8, alignItems: 'start' }}>
              <EntityReferenceField
                target="contract"
                targetLabel="Контракт"
                value={contractId || null}
                // C-#8: показываем только контракты выбранного контрагента (его UUID есть в
                // searchText опции — он склеен из всех значений атрибутов, включая customer_id и
                // contract_sections). Без контрагента — все контракты (обратный путь contract→customer).
                options={(linkLists.contract_id ?? []).filter(
                  (o) => !customerId || (o.searchText ?? '').includes(customerId),
                )}
                disabled={!canEditEnginesEff}
                canCreate={props.canEditMasterData}
                createLabel="Номер контракта"
                onChange={(next) => {
                  const v = next ?? '';
                  setSessionChanged(true);
                  setContractId(v);
                }}
                onCreate={async (label) => {
                  const id = await createMasterDataItem('contract', label);
                  // Новый контракт создаётся для выбранного контрагента — привязываем его, иначе
                  // он сразу выпал бы из отфильтрованного списка (нет customerId в searchText).
                  if (id && customerId) {
                    const saved = (await window.matrica.contracts.contract.save({
                      id,
                      fields: { customer_id: customerId },
                    })) as { ok: boolean; error?: string } | null;
                    if (!saved?.ok) setSaveStatus(`Ошибка привязки договора: ${saved?.error ?? 'unknown'}`);
                    await loadLinkLists();
                  }
                  return id;
                }}
                {...(props.onOpenContract ? { onOpen: props.onOpenContract } : {})}
              />
            </div>
          ),
        }
      : null,
    props.canViewMasterData
      ? {
          code: 'contract_section_number',
          defaultOrder: 45,
          label: 'ДС контракта',
          value: contractSectionNumber,
          render: (
            // Перезапрос по обращению к полю: ДС могли завести в карточке договора уже после
            // того, как эта карточка открылась. Поле не выключается из-за пустого списка —
            // иначе оператору нечем повторить запрос и остаётся только «Сохранить».
            <div
              style={{ display: 'grid', gap: 4 }}
              onPointerDownCapture={() => {
                if (contractId) refreshContractSections();
              }}
              onFocusCapture={() => {
                if (contractId) refreshContractSections();
              }}
            >
              <SearchSelect
                value={contractSectionNumber || null}
                options={(contractSectionNumber && !contractSectionOptions.some((o) => o.id === contractSectionNumber)
                  ? [{ id: contractSectionNumber, label: contractSectionLabel }, ...contractSectionOptions]
                  : contractSectionOptions
                ).map((o) => ({ id: o.id, label: o.label }))}
                placeholder={
                  contractId
                    ? (contractSectionsState === 'loading' ? 'Загружаю ДС…' : 'Выберите ДС')
                    : 'Сначала выберите контракт'
                }
                disabled={!canEditEnginesEff || !contractId}
                showAllWhenEmpty
                onChange={(next) => {
                  setSessionChanged(true);
                  setContractSectionNumber(next ?? '');
                }}
              />
              {contractId && contractSectionsState === 'error' ? (
                <div style={{ fontSize: 12, color: 'var(--warning, #b45309)' }}>
                  Не удалось прочитать ДС договора — нажмите на поле, чтобы повторить
                </div>
              ) : null}
            </div>
          ),
        }
      : null,
    // Вид двигателя (владелец 18.11.2026): вид должен быть один и тот же в списке, в
    // фильтрах, в отчётах и в карточках, и его должно быть видно, откуда он взялся.
    // Договор перебивает всё: пока договора нет — вид ставит оператор руками.
    //
    // Э4.3: у карточки изделия или детали вида двигателя (ГОЗ/гражданский) НЕТ —
    // изделие называется своим наименованием. Поле прячем по виду экземпляра
    // (`product_type`, пусто ⇒ двигатель). Спрятать его можно только потому, что
    // дверь записи (`engineKindRequirement`) с видами экземпляра знакома и у изделия
    // вид не спрашивает — иначе карточку изделия было бы не сохранить.
    productType === 'engine'
      ? {
      code: 'engine_kind',
      defaultOrder: 47,
      label: 'Вид двигателя',
      value: contractKind
        ? CONTRACT_KIND_LABELS[contractKind]
        : engineKind
          ? CONTRACT_KIND_LABELS[engineKind as ContractKind]
          : 'не задан',
      render: (
        <div style={{ display: 'grid', gap: 4 }} data-engine-kind>
          {contractKind ? (
            // Договор перебивает ручное значение. Само ручное значение НЕ переписывается —
            // оно просто перестало быть первым источником (общее правило `resolveEngineKind`).
            <>
              <div data-engine-kind-value={contractKind}>{CONTRACT_KIND_LABELS[contractKind]}</div>
              <div style={{ fontSize: 12, color: 'var(--subtle)' }}>
                из договора
                {engineKind && engineKind !== contractKind
                  ? ` — в карточке стояло «${CONTRACT_KIND_LABELS[engineKind as ContractKind]}», перекроется договором`
                  : ''}
              </div>
            </>
          ) : (
            <>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  data-engine-kind-option="none"
                  disabled={!canEditEnginesEff}
                  onClick={() => {
                    setSessionChanged(true);
                    setEngineKind('');
                  }}
                  title="Вид не задан — двигатель без договора и без ручного значения"
                  style={{
                    flex: 1,
                    padding: '6px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: engineKind ? 'var(--surface)' : 'rgba(37, 99, 235, 0.15)',
                    fontWeight: engineKind ? 400 : 700,
                    cursor: canEditEnginesEff ? 'pointer' : 'default',
                  }}
                >
                  Не задан
                </button>
                {(Object.keys(CONTRACT_KIND_LABELS) as ContractKind[]).map((kind) => {
                  const on = engineKind === kind;
                  return (
                    <button
                      key={kind}
                      type="button"
                      data-engine-kind-option={kind}
                      disabled={!canEditEnginesEff}
                      onClick={() => {
                        setSessionChanged(true);
                        setEngineKind(kind);
                      }}
                      title={`Отметить двигатель как «${CONTRACT_KIND_LABELS[kind]}»`}
                      style={{
                        flex: 1,
                        padding: '6px 10px',
                        borderRadius: 8,
                        border: '1px solid var(--border)',
                        background: on ? 'rgba(37, 99, 235, 0.15)' : 'var(--surface)',
                        fontWeight: on ? 700 : 400,
                        cursor: canEditEnginesEff ? 'pointer' : 'default',
                      }}
                    >
                      {CONTRACT_KIND_LABELS[kind]}
                    </button>
                  );
                })}
              </div>
              <div style={{ fontSize: 12, color: 'var(--subtle)' }}>
                ручное значение — перекроется, когда появится договор
              </div>
              {!engineKind && !String(committedAttributes.engine_number ?? '').trim() ? (
                // Вид обязателен при заведении (промты КАРМАНА #36 + #37): дверь записи
                // отобьёт карточку без вида — предупреждаем до сохранения, а не после.
                <div style={{ fontSize: 12, color: 'var(--warning, #b45309)' }} data-engine-kind-required="true">
                  Вид обязателен для нового двигателя: без него карточку не сохранить.
                </div>
              ) : null}
            </>
          )}
        </div>
      ),
    }
      : null,
    // Карточка продукции (заказ владельца 17.12.2026, шаг Э2.4б): вид экземпляра
    // в карточке. Классификация делается В КАРТОЧКЕ: изделия заведены в программе
    // как двигатели и неотличимы (замер 18.12.2026: кандидатов «изделие» — 0),
    // поэтому оператор сам говорит, что лежит в карточке.
    {
      code: 'product_type',
      defaultOrder: 48,
      label: 'Вид продукции',
      value: PRODUCT_CARD_TYPE_LABELS[productType],
      render: (
        <div style={{ display: 'grid', gap: 4 }} data-product-type>
          <div style={{ display: 'flex', gap: 6 }}>
            {PRODUCT_CARD_TYPES.map((kind) => {
              const on = productType === kind;
              return (
                <button
                  key={kind}
                  type="button"
                  data-product-type-option={kind}
                  disabled={!canEditEnginesEff}
                  onClick={() => {
                    setSessionChanged(true);
                    setProductType(kind);
                  }}
                  title={`Отметить экземпляр как «${PRODUCT_CARD_TYPE_LABELS[kind]}»`}
                  style={{
                    flex: 1,
                    padding: '6px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: on ? 'rgba(37, 99, 235, 0.15)' : 'var(--surface)',
                    fontWeight: on ? 700 : 400,
                    cursor: canEditEnginesEff ? 'pointer' : 'default',
                  }}
                >
                  {PRODUCT_CARD_TYPE_LABELS[kind]}
                </button>
              );
            })}
          </div>
          <div style={{ fontSize: 12, color: 'var(--subtle)' }}>
            {productType === 'engine'
              ? 'двигатель — у карточек, заведённых до 17.12.2026, это поле пустое, и оно таким и остаётся'
              : 'изделие или деталь: укажите наименование и вид работ'}
          </div>
        </div>
      ),
    },
    // Наименование изделия — только у вида, который не «Двигатель»: у двигателя
    // своего имени нет (двигатель называется маркой).
    productType !== 'engine'
      ? {
          code: 'product_name',
          defaultOrder: 49,
          label: 'Наименование изделия',
          value: productName,
          render: (
            <div style={{ display: 'grid', gap: 4 }}>
              <Input
                value={productName}
                disabled={!canEditEnginesEff}
                data-autogrow="off"
                style={{ ...elasticFieldStyle, width: '100%' }}
                onChange={(e) => {
                  setSessionChanged(true);
                  setProductName(e.target.value);
                }}
              />
              <div style={{ fontSize: 12, color: 'var(--subtle)' }}>
                без названия изделие в списке «Продукция» не отличить от двигателя
              </div>
            </div>
          ),
        }
      : null,
    // Вид работ по изделию: ремонт или изготовление.
    productType !== 'engine'
      ? {
          code: 'work_kind',
          defaultOrder: 50,
          label: 'Вид работ',
          value: workKind ? PRODUCT_WORK_KIND_LABELS[workKind] : 'не задан',
          render: (
            <div style={{ display: 'grid', gap: 4 }} data-work-kind>
              <div style={{ display: 'flex', gap: 6 }}>
                {PRODUCT_WORK_KINDS.map((kind) => {
                  const on = workKind === kind;
                  return (
                    <button
                      key={kind}
                      type="button"
                      data-work-kind-option={kind}
                      disabled={!canEditEnginesEff}
                      onClick={() => {
                        setSessionChanged(true);
                        setWorkKind(kind);
                      }}
                      title={`Вид работ: «${PRODUCT_WORK_KIND_LABELS[kind]}»`}
                      style={{
                        flex: 1,
                        padding: '6px 10px',
                        borderRadius: 8,
                        border: '1px solid var(--border)',
                        background: on ? 'rgba(37, 99, 235, 0.15)' : 'var(--surface)',
                        fontWeight: on ? 700 : 400,
                        cursor: canEditEnginesEff ? 'pointer' : 'default',
                      }}
                    >
                      {PRODUCT_WORK_KIND_LABELS[kind]}
                    </button>
                  );
                })}
              </div>
              {workKind ? null : (
                <div style={{ fontSize: 12, color: 'var(--subtle)' }}>
                  не задан — вид работ ставят на сервере при приёме
                </div>
              )}
            </div>
          ),
        }
      : null,
    // Позиция номенклатуры экземпляра (марка, деталь, изделие) — заказ владельца
    // 17.12.2026: «в карточке двигателя выбирать не только марку двигателя но и
    // другие типы номенклатуры».
    {
      code: 'nomenclature_id',
      defaultOrder: 51,
      label: 'Позиция номенклатуры',
      value: nomenclatureLabel || (nomenclatureId ? 'выбрана' : 'не выбрана'),
      render: (
        <div
          style={{ display: 'grid', gap: 4 }}
          data-nomenclature-picker
          onPointerDown={() => void loadNomenclatureOptions()}
          onFocusCapture={() => void loadNomenclatureOptions()}
        >
          <EntityReferenceField
            target="nomenclature"
            targetLabel="Позиция номенклатуры"
            value={nomenclatureId || null}
            options={nomenclatureOptions}
            optionsReady={!nomenclatureLoading}
            placeholder="Найти позицию номенклатуры"
            disabled={!canEditEnginesEff || !props.canViewNomenclature}
            onChange={(next) => {
              const id = String(next ?? '').trim();
              // Снять позицию с клиента нельзя: COALESCE в merge на сервере не
              // затирает значение пустым, а CHECK на сервере не пускает ''. Поэтому
              // пустое значение ИГНОРИРУЕМ — иначе оператор стёр бы поле, а после
              // pull позиция вернулась бы молча.
              if (!id) return;
              setSessionChanged(true);
              setNomenclatureId(id);
            }}
          />
          <div style={{ fontSize: 12, color: 'var(--subtle)' }}>
            {!props.canViewNomenclature
              ? 'справочник номенклатуры по вашим правам недоступен — позицию выбирает тот, у кого есть право'
              : nomenclatureLabel
                ? // Значение показываем явно: поле «только поставить», и при стирании
                  // текста компонент очищает его зрительно, а значение остаётся —
                  // без этой строки оператор решил бы, что позиция пропала.
                  `выбрана: ${nomenclatureLabel} · снять позицию может только сервер`
                : 'марка, деталь или изделие; снять позицию может только сервер'}
          </div>
        </div>
      ),
    },
    // Цех (workshop_id) удалён из «Основного» карточки двигателя (план 2026-10):
    // двигатель не привязан к цеху; цех — атрибут этапа ремонта (work_sheets),
    // отображается в списках и отчёте «Сейчас на заводе» из workSheet.workshopId.
    // Шаг 8/3: галочки статусов и их даты убраны (единый список этапов — теперь
    // единственный ввод; старые значения лежат замороженными в EAV и читаются
    // печатью ниже). Сам блок STATUS_DISPLAY_ORDER в ensureAttributeDefs выше
    // оставлен: дефы нужны чтениям.
  ].filter(Boolean);
  const mainFields = orderFieldsByDefs(mainFieldItems as any[], engineDefs);

  const orderedPrintRows: Array<[string, string]> = [
    ['Номер двигателя', engineNumber],
    ['Внутренний номер', internalNumberFull],
    ...(rmzCode ? ([['Номер РМЗ', rmzCode]] as Array<[string, string]>) : []),
    ['Марка двигателя', engineBrand],
    ['Контрагент', linkLabel('customer_id', effectiveCustomerId)],
    ['Контракт', linkLabel('contract_id', contractId)],
    ['ДС контракта', contractSectionLabel],
    ['Дата прихода', formatDateLabel(arrivalDate)],
    ['Забракован', statusPrintValue(Boolean(statusFlags.status_rejected), statusDates.status_rejected)],
    ['Принят на хранение', statusPrintValue(Boolean(statusFlags.status_storage_received), statusDates.status_storage_received)],
    ['Начат ремонт', statusPrintValue(Boolean(statusFlags.status_repair_started), statusDates.status_repair_started)],
    ['Отремонтирован', statusPrintValue(Boolean(statusFlags.status_repaired), statusDates.status_repaired)],
    ['Дата отгрузки', statusPrintValue(Boolean(statusFlags.status_customer_sent), statusDates.status_customer_sent)],
    ['Принято заказчиком', statusPrintValue(Boolean(statusFlags.status_customer_accepted), statusDates.status_customer_accepted)],
    [
      STATUS_LABELS.status_scrap_confirmed,
      statusPrintValue(Boolean(statusFlags.status_scrap_confirmed), statusDates.status_scrap_confirmed),
    ],
    [
      STATUS_LABELS.status_rework_sent,
      statusPrintValue(Boolean(statusFlags.status_rework_sent), statusDates.status_rework_sent),
    ],
    ...((statusFlags.status_scrap_confirmed || statusFlags.status_rework_sent) && scrapReason.trim()
      ? ([['Причина утиля', scrapReason.trim()]] as Array<[string, string]>)
      : []),
  ];
  // Внутренний номер — в заголовке рядом с заводским: оператор ищет карточку по клейму
  // на детали, и в шапке она должна опознаваться тем же номером.
  const headerTitle = engineNumber.trim()
    ? `Двигатель: ${engineNumber.trim()}${internalNumberFull ? ` (внутр. ${internalNumberFull})` : ''}`
    : internalNumberFull
      ? `Двигатель: внутр. ${internalNumberFull}`
      : rmzCode
        ? `Двигатель: ${rmzCode}`
        : 'Карточка двигателя';
  const contractLabelForChecklist = ((linkLists.contract_id ?? []).find((o) => o.id === contractId)?.label ?? '').trim();
  // Акт комплектности и панель дефектовки получают СОХРАНЁННУЮ дату прихода
  // (как вкладка «Платежи»), а не черновик поля: дата прихода — один источник
  // для карточки, акта и этапа «Приемка», и незаписанный черновик в акт не должен
  // попадать (иначе акт печатает дату, которой в базе нет).
  const arrivalDateMsForChecklist =
    fromInputDateValue(toInputDateValue(normalizeDateInput(props.engine.attributes?.arrival_date))) ?? fromInputDateValue(arrivalDate);
  // Номер накладной прихода — в акт комплектности (решение владельца 07.10.2026):
  // накладная живёт полем карточки, но печатный акт её не называл. Берём СОХРАНЁННОЕ
  // значение (EAV + оверлей реплики, как дату прихода), а не черновик поля: акт не
  // должен печатать номер, которого в базе нет.
  const arrivalInvoiceForChecklist = String(committedAttributes.arrival_invoice ?? '').trim();
  // Бирка на один двигатель — те же поля, что у бирок из списка, но собранные из состояния
  // карточки: крайний день ремонта считаем сами (поступление + срок ремонта его договора),
  // в списке это же значение приезжает готовым из listEngines.
  const engineTagSource = useMemo<EngineTagSource>(() => {
    const arrivalMs = arrivalDateMsForChecklist;
    return {
      engineBrand,
      engineNumber,
      // Карточка без документного номера печатает бирку с РМЗ — тем же номером, что в списке.
      ...(rmzCode ? { rmzCode } : {}),
      customerName: linkLabel('customer_id', effectiveCustomerId),
      contractName: contractLabelForChecklist,
      arrivalDate: arrivalMs,
      repairDueDate: arrivalMs === null ? null : arrivalMs + contractRepairDays * 24 * 60 * 60 * 1000,
      statusDates,
      // Признак утиля — тот же, что у плашки «Утиль» в шапке карточки: в очереди бирок
      // утильный двигатель должен выглядеть так же, как в списке двигателей.
      isScrap: isScrapEngine(statusFlags) || statusFlags.status_rejected === true,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- linkLabel пересоздаётся каждый рендер; настоящая зависимость — linkLists.customer_id, она в списке ниже
  }, [
    engineBrand,
    engineNumber,
    rmzCode,
    effectiveCustomerId,
    linkLists.customer_id,
    contractLabelForChecklist,
    arrivalDateMsForChecklist,
    contractRepairDays,
    statusDates,
    statusFlags,
  ]);
  // Печать понимает, какая вкладка открыта (решение владельца 2026-08-20):
  // на «Фото и документы» — работа с файлами (выбранные из списка или все),
  // с выбором «список / содержимое / вместе»; на остальных — карточка как раньше.
  const handlePrint = async () => {
    if (activeTab === 'files') {
      void handlePrintFilesTab();
      return;
    }
    if (activeTab === 'reclamation') {
      void handlePrintReclamationTab();
      return;
    }
    const pickLabel = (key: string, id: string) => (linkLists[key] ?? []).find((o) => o.id === id)?.label ?? id;

    // Дополнительные секции: история ремонта и этапы — если вкладка открыта.
    const extraSections: Array<{ id: string; title: string; html: string }> = [];
    if (activeTab === 'history' && props.canViewOperations) {
      try {
        const rows = await window.matrica.operations.list(props.engineId);
        const timeline = buildEngineTimeline(rows);
        if (timeline.length > 0) {
          const timelineHtml = timeline
            .map(
              (it) => `
              <tr>
                <td>${formatMoscowDateTime(it.at)}</td>
                <td>${escapeHtml(it.label)}</td>
                <td>${escapeHtml(it.note ?? '')}</td>
              </tr>`,
            )
            .join('');
          extraSections.push({
            id: 'history',
            title: 'История ремонта',
            html: `<table><thead><tr><th>Дата</th><th>Событие</th><th>Примечание</th></tr></thead><tbody>${timelineHtml}</tbody></table>`,
          });
        }
      } catch {
        // История не загрузилась — печатаем без неё.
      }
    }

    // Э7.1 (совет Печатника 2026-12-21): печатная форма карточки ИЗДЕЛИЯ — свой заголовок,
    // изделиевые строки первыми и блок «Склад» (где изделие лежит). Остаток печатается из
    // реплики клиента, источник истины — сервер: это сказано на самой форме.
    const isProduct = productType === 'product';
    const productPrintRows: Array<[string, string]> = isProduct
      ? [
          ['Наименование изделия', productName],
          ['Номер изделия', productNumber],
          ['Вид экземпляра', PRODUCT_CARD_TYPE_LABELS[productType] ?? productType],
          ['Вид работ', workKind ? (PRODUCT_WORK_KIND_LABELS[workKind] ?? workKind) : ''],
          ['Внутренний номер', internalNumberFull],
          // Марка — только если она есть: у изделия марки может не быть вовсе.
          ...(engineBrand ? ([['Марка', engineBrand]] as Array<[string, string]>) : []),
          ['Контрагент', pickLabel('customer_id', effectiveCustomerId)],
          ['Контракт', pickLabel('contract_id', contractId)],
          ['Дата прихода', formatDateLabel(arrivalDate)],
          // Жизненный цикл изделия печатаем: по этапу («начат ремонт» / «отремонтирован» /
          // «отгружено») строится срез «продукция на заводе» (Э6.1c) — на форме он нужен
          // цеху так же, как на бланке двигателя.
          ['Начат ремонт', statusPrintValue(Boolean(statusFlags.status_repair_started), statusDates.status_repair_started)],
          ['Отремонтирован', statusPrintValue(Boolean(statusFlags.status_repaired), statusDates.status_repaired)],
          ['Дата отгрузки', statusPrintValue(Boolean(statusFlags.status_customer_sent), statusDates.status_customer_sent)],
          ['Принято заказчиком', statusPrintValue(Boolean(statusFlags.status_customer_accepted), statusDates.status_customer_accepted)],
        ]
      : [];
    if (isProduct) {
      try {
        const stock = await window.matrica.warehouse.stockList({ nomenclatureId: props.engineId, limit: 50 });
        if (!stock?.ok) {
          // Остаток недоступен (нет права на регистры или сервер не ответил) — говорим
          // об этом прямо: молчаливый блок без остатка читался бы как «изделия нет».
          extraSections.push({
            id: 'warehouse',
            title: 'Склад',
            html: `<div class="muted">Остаток недоступен: ${escapeHtml(String(stock?.error ?? 'нет данных'))}</div>`,
          });
        } else {
          const stockRows = (stock.rows ?? []).filter((row) => Number(row.qty ?? 0) > 0);
          extraSections.push({
            id: 'warehouse',
            title: 'Склад',
            html:
              '<div style="font-size:11px;color:#555;margin-bottom:4px">Остаток изделия — по данным реплики клиента; источник истины — сервер.</div>' +
              (stockRows.length > 0
                ? `<table><thead><tr><th>Локация</th><th>Кол-во</th></tr></thead><tbody>${stockRows
                    .map(
                      (row) =>
                        `<tr><td>${escapeHtml(String(row.warehouseName ?? row.warehouseId ?? ''))}</td><td>${escapeHtml(String(row.qty ?? 0))}</td></tr>`,
                    )
                    .join('')}</tbody></table>`
                : '<div class="muted">Изделие на складе не числится.</div>'),
          });
        }
      } catch {
        // Остаток не прочитался — печатаем форму без блока «Склад».
      }
      // Э7.3 (решение владельца 21.12.2026): блок подписей — только у изделия. Состав
      // задан оператором в карточке; `null` (нет прав или шаблон не прочитан) — печатаются
      // роли по умолчанию («Изделие сдал», «Изделие принял»), пустой набор — оператор снял
      // все подписи, и блока на листе нет.
      const slots = resolveProductSignatureSlots(signatureSlots);
      if (slots.length > 0) {
        extraSections.push({
          id: 'signatures',
          title: 'Подписи',
          html: productSignatureHtml(slots),
        });
      }
    }

    printEngineReport(
      props.engine,
      {
        engineNumber,
        engineBrand,
        arrivalDate,
        customer: pickLabel('customer_id', effectiveCustomerId),
        contract: pickLabel('contract_id', contractId),
      },
      isProduct ? productPrintRows : orderedPrintRows,
      extraSections,
      isProduct
        ? {
            title: 'Карточка изделия',
            ...(productNumber ? { subtitle: `Номер изделия: ${productNumber}` } : {}),
          }
        : undefined,
    );
  };

  /**
   * Сводная печать с вкладки «Рекламация»: Основное → История ремонта → Рекламация.
   * Лента операций дочитывается здесь: панель истории грузит её сама и наружу не отдаёт.
   */
  const handlePrintReclamationTab = async () => {
    let timeline: EngineTimelineItem[] = [];
    try {
      timeline = buildEngineTimeline(await window.matrica.operations.list(props.engineId));
    } catch (e) {
      setSaveStatus(`История ремонта не загрузилась: ${String(e)}`);
    }
    const model = buildEngineReclamationPrintModel({
      engineLabel: String(engineNumber || '').trim(),
      mainRows: orderedPrintRows,
      timeline,
      reclamation: {
        acceptedDate: formatDateLabel(reclAcceptedDate),
        defectDescription: reclCustomerReason,
        actualDefect: reclActualDefect,
        defectNature: reclDefectNature,
        actNumber: reclActNumber,
        actDate: formatDateLabel(reclVerdictDate),
        shippedDate: formatDateLabel(reclShippedDate),
        comment: reclComment,
      },
      formatDateTime: formatMoscowDateTime,
    });
    openPrintPreview(model);
  };

  const handlePrintFilesTab = async () => {
    const all = Array.isArray(props.engine.attributes?.attachments)
      ? (props.engine.attributes.attachments as Array<{ id?: string; name?: string; isObsolete?: boolean }>).filter(
          (f) => f && typeof f.id === 'string' && typeof f.name === 'string',
        )
      : [];
    if (all.length === 0) {
      setSaveStatus('Нет прикреплённых файлов для печати.');
      return;
    }
    const selectedSet = new Set(filesSelectedIdsRef.current);
    const chosen = selectedSet.size > 0 ? all.filter((f) => selectedSet.has(String(f.id))) : all;
    const scopeLabel = selectedSet.size > 0 ? `выбранные (${chosen.length} из ${all.length})` : `все (${all.length})`;
    const choice = await pickChoice({
      title: 'Что напечатать?',
      detail: `Файлы вкладки «Фото и документы»: ${scopeLabel}. Отметьте нужные файлы в списке, чтобы печатать только их.`,
      choices: [
        { id: 'list', label: 'Только список файлов' },
        { id: 'content', label: 'Только сами файлы' },
        { id: 'both', label: 'Список и файлы вместе' },
      ],
    });
    if (!choice) return;
    const listHtml = fileListHtml(chosen);
    const subtitle = engineNumber.trim() ? { subtitle: `Двигатель: ${engineNumber.trim()}` } : {};
    if (choice === 'list') {
      openPrintPreview({
        title: 'Файлы двигателя',
        ...subtitle,
        sections: [{ id: 'files', title: `Файлы (${chosen.length})`, html: listHtml }],
      });
      return;
    }
    // Содержимое печатаем через тот же предпросмотр, что и остальная печать
    // программы: картинки — постранично data-URL'ами, прочие типы перечисляем
    // отдельно (их печатают из своих приложений). Прежний путь через скрытое
    // окно main-процесса падал «Invalid printer settings» — из невидимого окна
    // Chromium не умеет поднимать системный диалог печати.
    const isImage = (name: string) => /\.(png|jpe?g|gif|webp|bmp)$/i.test(name);
    const images = chosen.filter((f) => isImage(String(f.name)));
    const others = chosen.filter((f) => !isImage(String(f.name)));
    setSaveStatus('Готовлю файлы к печати…');
    const pages: string[] = [];
    for (const f of images) {
      const r = await window.matrica.files.originalGet({ fileId: String(f.id) }).catch(() => null);
      if (r && r.ok) {
        pages.push(
          `<div class="file-print-page"><div class="file-print-name">${escapeHtml(String(f.name))}</div><img src="${r.dataUrl}" /></div>`,
        );
      } else {
        others.push(f);
      }
    }
    setSaveStatus('');
    const othersNote =
      others.length > 0
        ? `<p class="muted">Не печатаются как изображение (откройте из своего приложения): ${others
            .map((f) => escapeHtml(String(f.name)))
            .join(', ')}</p>`
        : '';
    const contentHtml =
      pages.length > 0 || othersNote
        ? `${othersNote}${pages.join('')}`
        : '<div class="muted">Среди выбранных нет файлов, печатаемых как изображение.</div>';
    const sections =
      choice === 'both'
        ? [
            { id: 'files', title: `Список файлов (${chosen.length})`, html: listHtml },
            { id: 'content', title: `Содержимое (${images.length})`, html: contentHtml },
          ]
        : [{ id: 'content', title: `Содержимое (${images.length})`, html: contentHtml }];
    openPrintPreview({
      title: 'Файлы двигателя',
      ...subtitle,
      sections,
      extraCss: `
        .file-print-page { page-break-before: always; }
        .file-print-page:first-of-type { page-break-before: auto; }
        .file-print-name { font-size: 12px; color: #475569; margin: 0 0 6px; }
        .file-print-page img { max-width: 100%; max-height: 250mm; object-fit: contain; }
        .muted { color: #64748b; }
      `,
    });
  };

  return (
    <EntityCardShell
      title={headerTitle}
      layout="two-column"
      className="entity-card-shell--full-width"
      cardActions={
        <CardActionBar
          canEdit={canEditEnginesEff}
          extraActionsCenter={
            props.canPrintEngineCard && !isAndroidPlatform() ? (
              <Button
                variant="ghost"
                tone="info"
                title="Печать бирки на двигатель: 6 / 4 / 2 бирки на листе A4"
                onClick={() => {
                  setEngineTagInitial([{ ...engineTagSource, engineId: String(props.engineId) }]);
                  setEngineTagOpen(true);
                }}
              >
                Бирка
              </Button>
            ) : null
          }
          extraActionsLeft={
            <>
              {/* Э7.3: подписи печатной карточки изделия. Кнопка только у ИЗДЕЛИЯ и
                  только когда карточку можно печатать: у двигателя такого блока на
                  форме нет (совет Печатника 21.12.2026 — бланк двигателя не трогаем). */}
              {productType === 'product' && props.canPrintEngineCard ? (
                <Button
                  variant="outline"
                  data-product-signatures-open
                  onClick={() => setSignatureDialogOpen(true)}
                  title="Кто подписывает печатную карточку изделия: должность, сотрудник, порядок"
                >
                  Подписи…
                </Button>
              ) : null}
              {/* Э6.1b: приход изделия на склад. Кнопка только у ИЗДЕЛИЯ
                  (`product_type === 'product'` — то же поле, по которому хук
                  `applyPushBatch` заводит складскую позицию): у карточек вида
                  «деталь»/«сборка» позиции нет, и сервер ответил бы ложным отказом. */}
              {productType === 'product' &&
              props.canEditWarehouseDocs === true &&
              String(props.engineId || '').trim() !== '' ? (
                <>
                  <Button
                    variant="outline"
                    data-product-stock-receipt-open
                    onClick={() => setProductStockMode('receipt')}
                    title="Принять изделие на склад: склад выбирается, количество — один экземпляр"
                  >
                    Приход на склад…
                  </Button>
                  <Button
                    variant="outline"
                    data-product-stock-transfer-open
                    onClick={() => setProductStockMode('transfer')}
                    title="Переместить изделие между цехами: склады откуда и куда выбираются"
                  >
                    Перемещение…
                  </Button>
                  {/* Отгрузка — расход по договору, как у деталей: договор наследуется
                      из карточки (выбрать другой нельзя), причина — «Списание по договору»
                      (её проставляет сервер). Без договора отгрузки не бывает. */}
                  {String(contractId || '').trim() !== '' ? (
                    <Button
                      variant="outline"
                      data-product-stock-shipment-open
                      onClick={() => setProductStockMode('writeoff')}
                      title="Отгрузить изделие заказчику: списание по договору из карточки"
                    >
                      Отгрузка…
                    </Button>
                  ) : null}
                </>
              ) : null}
              {/* ИИваныч в разделе (промт КАРМАНА #176, разрез 4): кнопка в шапке карточки,
                  рядом с прочими действиями карточки. */}
              <AiSectionButton section="engines" />
              {reservationState === 'mine' ? (
                <Button
                  variant="outline"
                  disabled={reservationBusy}
                  onClick={() => void runReservation('release', 'Возвращаю двигатель…')}
                >
                  Вернуть
                </Button>
              ) : reservationState === 'other' ? null : (
                <Button
                  variant="outline"
                  disabled={reservationBusy || !props.canEditEngines}
                  onClick={() => void runReservation('acquire', 'Беру двигатель в работу…')}
                >
                  Взять в работу
                </Button>
              )}
            </>
          }
          deleteSkipBuiltInConfirm
          deleteConfirmDetail={`Будет удалён двигатель «${String(engineNumber || '').trim() || props.engineId}» (марка: ${String(engineBrand || '—').trim()}). Действие обычно нельзя отменить.`}
          actions={buildCardActions({
            kind: 'engine',
            canEdit: canEditEnginesEff,
            handlers: {
              copy_to_new: () => {
                void (async () => {
                  const r = await window.matrica.engines.create();
                  if (r?.id) {
                    // E4: копия пишется strict-путём (реплика + push).
                    const api = (
                      window as unknown as {
                        matrica?: { engines?: { card?: { save?: (a: unknown) => Promise<unknown> } } };
                      }
                    ).matrica;
                    await api?.engines?.card?.save?.({
                      id: r.id,
                      fields: {
                        engine_number: engineNumber + ' (копия)',
                        engine_brand: engineBrand || null,
                        engine_brand_id: engineBrandId || null,
                      },
                    });
                  }
                })();
              },
              save: () => { void saveAllAndClose().catch(() => undefined); },
              save_and_close: () => { void saveAllAndClose().then(() => props.onClose()).catch(() => undefined); },
              save_as_draft: () => {
                void (async () => {
                  // Явная парковка в черновик: без записи в EAV; отменяем отложенный
                  // автосейв, чтобы он не перештамповал kind обратно в recovery.
                  cancelPendingDraftSave();
                  const ok = await saveDraftNow(currentDraftSnapshot(), 'explicit');
                  if (!ok) {
                    setSaveStatus('Ошибка: не удалось сохранить черновик');
                    return;
                  }
                  setSessionChanged(false);
                  props.onClose();
                })();
              },
              print: props.canPrintEngineCard && !isAndroidPlatform() ? handlePrint : undefined,
              delete: () => void handleDelete(),
              close: () => props.requestClose?.(),
            },
          })}
        />
      }
      status={
        strictSyncStatus === 'error' ? (
          <div style={{ color: 'var(--danger)', fontSize: 12 }}>
            Сервер не принял карточку (номер занят?) — исправьте и сохраните заново. Значения на экране целы.
          </div>
        ) : saveStatus ? (
          <div style={{ color: saveStatus.startsWith('Ошибка') ? 'var(--danger)' : 'var(--subtle)', fontSize: 12 }}>{saveStatus}</div>
        ) : stageWarnings.length > 0 ? (
          <div style={{ color: 'var(--warning, #b45309)', fontSize: 12 }} data-engine-stage-warnings>
            {stageWarnings.map((w) => (
              <div key={w}>{w}</div>
            ))}
          </div>
        ) : (
          // Плашка «Утиль» в шапке карточки: утильный двигатель должен читаться сразу,
          // а не вычисляться оператором по подписям (в списках ту же роль играет розовая строка).
          <EngineScrapBadge isScrap={isScrapEngine(statusFlags) || statusFlags.status_rejected === true} />
        )
      }
    >
        {/* Вкладки карточки (план reclamation-mvp-2026-07 Ф0). Панели НЕ размонтируются
            (скрытие через hidden) — save-on-close/черновики/печать работают по state как раньше. */}
        <CardTabs
          tabs={ENGINE_CARD_TABS
            .filter((t) => !OPERATIONS_ONLY_TABS.has(t.key) || props.canViewOperations)
            // Э4.2: «Паспорт» — паспорт ДВИГАТЕЛЯ. У карточки изделия или детали его
            // нет, и пустая вкладка только шумит. Вид экземпляра — `product_type`
            // (пусто ⇒ двигатель, правило домена карточки продукции). Ключи — списком
            // (`ENGINE_ONLY_TABS`), а не сравнением по одному.
            .filter((t) => !ENGINE_ONLY_TABS.has(t.key) || productType === 'engine')
            .map((t) => ({
              ...t,
              ...(t.key === 'main' && mainDirty ? { dot: 'warning' as const } : {}),
              ...(t.key === 'reclamation' && reclFlag ? { dot: 'info' as const } : {}),
            }))}
          active={activeTab}
          onChange={setActiveTab}
        />

        {reservation && reservationState !== 'free' ? (
          <div
            className="entity-card-span-full"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              flexWrap: 'wrap',
              padding: '8px 10px',
              marginTop: 8,
              borderRadius: 8,
              border: `1px solid ${reservationState === 'other' ? '#fde68a' : 'rgba(37, 99, 235, 0.35)'}`,
              background: reservationState === 'other' ? '#fffbeb' : 'rgba(37, 99, 235, 0.08)',
              color: reservationState === 'other' ? '#b45309' : '#1d4ed8',
              fontSize: 'var(--ui-muted-size, 12px)',
            }}
          >
            <span>
              {reservationState === 'other'
                ? `🔒 Редактирует ${formatEngineReservationHolder(reservation)} — ${formatEngineReservationUntil(reservation.expiresAt)}`
                : reservationState === 'mine'
                  ? `🔒 Двигатель за вами — ${formatEngineReservationUntil(reservation.expiresAt)}`
                  : `Резерв ${formatEngineReservationHolder(reservation)} истёк`}
            </span>
            {reservationState === 'other' ? (
              <>
                {overrideUnlock ? (
                  <span>Правки применятся, только если двигатель освободится и держатель не изменил те же поля.</span>
                ) : (
                  <Button
                    variant="outline"
                    onClick={() => {
                      const ok = window.confirm(
                        'Двигатель занят. Ваши изменения применятся, только если двигатель освободится и держатель не изменит те же поля. Продолжить?',
                      );
                      if (ok) setOverrideUnlock(true);
                    }}
                  >
                    Всё равно редактировать
                  </Button>
                )}
                {isAdminViewer ? (
                  <Button
                    variant="outline"
                    disabled={reservationBusy}
                    onClick={() => void runReservation('release', 'Снимаю резерв…')}
                  >
                    Снять резерв (админ)
                  </Button>
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}

        {/* Поля + действия — центрированная читаемая колонка (а не прижатая влево
            с пустотой справа): span-full тянется на всю grid-ширину, но внутренний
            контейнер капнут и центрирован, контролы не растягиваются. UI-аудит p2 #5. */}
        <div className="entity-card-span-full" data-card-tab="main" hidden={activeTab !== 'main'} style={{ maxWidth: 820, width: '100%', margin: '0 auto' }}>
        {/* Разделы заездов (владелец 20.11.2026) — заезды раскрываются прямо в карточке:
            свежие сверху, у каждого свои даты, договор, контрагент, накладные и своя история
            ремонта. Редактируемая карточка — внутри раздела ТЕКУЩЕГО заезда: править можно
            только то, что правится сейчас. */}
        <EngineVisitsPanel
          engineId={props.engineId}
          canViewOperations={props.canViewOperations}
          mainArrivalDate={arrivalDateMsForChecklist}
          mainShippingDate={statusDates.status_customer_sent ?? null}
          mainContractId={String(props.engine.attributes?.contract_id ?? '')}
          mainCustomerId={String(props.engine.attributes?.customer_id ?? '')}
          mainArrivalInvoice={String(props.engine.attributes?.arrival_invoice ?? '')}
          mainShipmentInvoice={String(props.engine.attributes?.shipment_invoice ?? '')}
          siblings={arrivalGroup?.siblings ?? []}
          contractOptions={linkLists.contract_id ?? []}
          customerOptions={linkLists.customer_id ?? []}
          {...(props.onOpenEngine ? { onOpenEngine: props.onOpenEngine } : {})}
          renderCurrentCard={() => (
            <SectionCard style={{ padding: 12, background: 'rgba(59, 130, 246, 0.08)' }}>
        <DraggableFieldList
          items={mainFields}
          getKey={(f) => f.code}
          canDrag={props.canEditMasterData}
          onReorder={(next) => {
            if (!engineTypeId) return;
            void persistFieldOrder(
              next.map((f) => f.code),
              engineDefs,
              { entityTypeId: engineTypeId },
            ).then(() => setEngineDefs([...engineDefs]));
          }}
          renderItem={(field, itemProps, _dragHandleProps, state) => (
            <div
              {...itemProps}
              className="card-row"
              style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(140px, 180px) 1fr',
                gap: 8,
                alignItems: 'center',
                padding: '4px 6px',
                border: state.isOver ? '1px dashed var(--input-border-focus)' : '1px solid var(--card-row-border)',
                background: state.isDragging ? 'var(--card-row-drag-bg)' : undefined,
              }}
            >
              <div style={{ color: 'var(--subtle)' }} {...emojiAttrs(String(field.label ?? ''))}>{field.label}</div>
              {field.render}
            </div>
          )}
        />
        <div style={{ display: 'flex', gap: 10, marginTop: 12 }}>
          <Button
            variant="ghost"
            onClick={() => {
              setEngineNumber(String(props.engine.attributes?.engine_number ?? ''));
              setEngineBrand(String(props.engine.attributes?.engine_brand ?? ''));
              setEngineBrandId(String(props.engine.attributes?.engine_brand_id ?? ''));
              setArrivalDate(toInputDateValue(props.engine.attributes?.arrival_date as number | null | undefined));
              setCustomerId(String(props.engine.attributes?.customer_id ?? ''));
              setContractId(String(props.engine.attributes?.contract_id ?? ''));
              setContractSectionNumber(canonicalContractSectionKey(props.engine.attributes?.contract_section_number as string | null | undefined));
              const attrs = props.engine.attributes ?? {};
              const flags: Partial<Record<StatusCode, boolean>> = {};
              for (const c of STATUS_CODES) flags[c] = isEavFlagSet(attrs[c]);
              setStatusFlags(flags);
              const dates: Partial<Record<StatusCode, number | null>> = {};
              for (const c of STATUS_CODES) dates[c] = normalizeDateInput(attrs[statusDateCode(c)]);
              setStatusDates(dates);
              setReclFlag(isEavFlagSet(attrs.reclamation_flag));
              setReclAcceptedDate(toInputDateValue(attrs.reclamation_accepted_date as number | null | undefined));
              setReclCustomerReason(String(attrs.reclamation_customer_reason ?? ''));
              setReclActualDefect(String(attrs.reclamation_actual_defect ?? ''));
              setReclDefectNature(String(attrs.reclamation_defect_nature ?? ''));
              setReclActNumber(String(attrs.reclamation_act_number ?? ''));
              setReclVerdictDate(toInputDateValue(attrs.reclamation_verdict_date as number | null | undefined));
              setReclShippedDate(toInputDateValue(attrs.reclamation_shipped_date as number | null | undefined));
              setReclComment(String(attrs.reclamation_comment ?? ''));
              setScrapReason(String(attrs.scrap_reason ?? ''));
              setRepeatArrivalFlag(isEavFlagSet(attrs.repeat_arrival_flag));
              setNumberCollisionFlag(isEavFlagSet(attrs.number_collision_flag));
              setPreviousArrivalId(String(attrs.previous_arrival_id ?? ''));
              // Баг 10.10.2026: «Отменить» не трогал клеймо и год — их правки
              // уходили в базу при закрытии дифом, хотя оператор нажал «Отменить»
              // и считал, что откатил всё. (Цех из «Основного» убран в 2026-10.) Плоские реквизиты (накладные и пр.)
              // пересобираем из committed тем же правилом, что и инициализация.
              setInternalNumber(String(attrs[ENGINE_INTERNAL_NUMBER_CODE] ?? ''));
              setInternalNumberYear(String(attrs[ENGINE_INTERNAL_NUMBER_YEAR_CODE] ?? ''));
              setFlatValues(() => {
                const next: Record<string, string> = {};
                for (const f of ENGINE_FLAT_FIELDS) {
                  next[f.code] =
                    f.kind === 'date' ? toInputDateValue(attrs[f.code] as number | null | undefined)
                    : f.kind === 'bool' ? (attrs[f.code] ? '1' : '')
                    : String(attrs[f.code] ?? '');
                }
                return next;
              });
              setSessionChanged(false);
            }}
          >
            Отменить
          </Button>
          <div style={{ flex: 1 }} />
          {canEditEnginesEff && (
            <div style={{ color: 'var(--subtle)', fontSize: 12 }}>
              Изменения сохраняются одним действием при закрытии карточки.
            </div>
          )}
        </div>
            </SectionCard>
          )}
        />
        </div>

      {/* Модуль движения деталей скрыт из вкладки «Основное» (PR-I): детали не отслеживаются,
          модуль на будущее. Секция удалена из рендера; диалоги ниже оставлены. */}

      {FEATURE_ENGINE_DISMANTLE && (
        <EngineDismantlePreviewDialog
          open={dismantleOpen}
          onClose={() => setDismantleOpen(false)}
          engineId={props.engineId}
          engineLabel={String(engineNumber || props.engineId)}
          engineBrandId={engineBrandId || null}
        />
      )}
      <AssemblyReturnDialog
        open={returnOpen}
        onClose={() => setReturnOpen(false)}
        engineId={props.engineId}
        engineLabel={String(engineNumber || props.engineId)}
        engineBrandId={engineBrandId || null}
      />

      <EngineTagPrintDialog
        open={engineTagOpen}
        title="Бирка на двигатель"
        initial={engineTagInitial ?? []}
        onClose={() => {
          setEngineTagOpen(false);
          setEngineTagInitial(null);
        }}
      />

      {/* Обёртка ОДНА на обе акт-вкладки: панель внутри одна, меняется только вид акта.
          Инлайнового `display` на ней нет — иначе он перебил бы `hidden` (грабля M78). */}
      {canEditEnginesEff && activeTab === 'defect' && (
        <div
          className="entity-card-span-full"
          data-scrap-resolve
          style={{ background: 'rgba(239, 68, 68, 0.08)', borderRadius: 14, padding: 10, display: 'grid', gap: 8 }}
        >
          <div style={{ fontWeight: 600 }}>Вывод из утиля</div>
          <div style={{ color: 'var(--muted)', fontSize: 12 }}>
            Деталь отремонтирована или заменена — двигатель выходит из утиля во всех списках и отчётах. След утиля остаётся в акте дефектовки и в истории ремонта.
          </div>
          {!scrapResolveOpen ? (
            <div>
              <Button variant="outline" data-scrap-resolve-open onClick={() => setScrapResolveOpen(true)}>
                Вывести из утиля…
              </Button>
            </div>
          ) : (
            <div style={{ display: 'grid', gap: 8 }}>
              <div style={{ display: 'flex', gap: 12 }}>
                <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                  <input type="radio" checked={scrapResolveOutcome === 'repaired'} onChange={() => setScrapResolveOutcome('repaired')} />
                  Картер отремонтирован
                </label>
                <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                  <input type="radio" checked={scrapResolveOutcome === 'replaced'} onChange={() => setScrapResolveOutcome('replaced')} />
                  Картер заменён
                </label>
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <span style={{ fontSize: 12, color: 'var(--muted)' }}>Деталь</span>
                <input
                  list="scrap-criterion-parts"
                  value={scrapResolvePart}
                  onChange={(e: any) => setScrapResolvePart(e.target.value)}
                  placeholder="Картер"
                  style={{ padding: 6, borderRadius: 8, border: '1px solid var(--input-border, #ccc)', background: 'var(--input-bg, #fff)' }}
                />
                <datalist id="scrap-criterion-parts">
                  {scrapCriterionParts.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <span style={{ fontSize: 12, color: 'var(--muted)' }}>Дата</span>
                <input type="date" value={scrapResolveDate} onChange={(e: any) => setScrapResolveDate(e.target.value)} style={{ padding: 6, borderRadius: 8, border: '1px solid var(--input-border, #ccc)', background: 'var(--input-bg, #fff)' }} />
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <span style={{ fontSize: 12, color: 'var(--muted)' }}>Причина</span>
                <select
                  value={scrapResolveReason}
                  onChange={(e: any) => setScrapResolveReason(e.target.value)}
                  data-scrap-resolve-reason
                  style={{ padding: 6, borderRadius: 8, border: '1px solid var(--input-border, #ccc)', background: 'var(--input-bg, #fff)' }}
                >
                  {SCRAP_RESOLVE_REASONS.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <Input value={scrapResolveNote} placeholder="Примечание (необязательно)" onChange={(e: any) => setScrapResolveNote(e.target.value)} style={{ width: '100%' }} />
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <Button variant="ghost" tone="success" data-scrap-resolve-apply disabled={scrapResolveBusy} onClick={() => void applyScrapResolve()}>Применить</Button>
                <Button variant="ghost" disabled={scrapResolveBusy} onClick={() => setScrapResolveOpen(false)}>Отмена</Button>
              </div>
            </div>
          )}
          {scrapResolveStatus ? <div style={{ fontSize: 12 }} data-scrap-resolve-status>{scrapResolveStatus}</div> : null}
        </div>
      )}

      {/* Промт КАРМАНА #483: возврат деталей из утиля в ремонтный фонд — отдельная складская
          дверь. Рядом с «Выводом из утиля»: то и другое про утиль, но движения разные —
          здесь деталь уходит из локации «утиль» в ремонтный фонд, след — в истории склада. */}
      {props.canViewOperations && activeTab === 'defect' && (
        <div
          className="entity-card-span-full"
          data-scrap-return-block
          style={{ background: 'rgba(245, 158, 11, 0.10)', borderRadius: 14, padding: 10, display: 'grid', gap: 8 }}
        >
          <div style={{ fontWeight: 600 }}>Детали из утиля → в ремонтный фонд</div>
          <div style={{ color: 'var(--muted)', fontSize: 12 }}>
            Отдать деталь, ушедшую в утиль, обратно в ремонтный фонд: выбираете детали и количество,
            подтверждаете — деталь выходит из локации «утиль» и ложится в фонд, след движения виден в
            истории склада.
          </div>
          <div>
            <Button
              variant="outline"
              data-scrap-return-open
              onClick={() => setScrapReturnOpen(true)}
            >
              Отдать в ремонтный фонд…
            </Button>
          </div>
        </div>
      )}
      {props.canViewOperations && (
        <div
          className="entity-card-span-full"
          data-card-tab="acts"
          hidden={activeTab !== 'completeness' && activeTab !== 'defect'}
          style={{ background: 'rgba(99, 102, 241, 0.08)', borderRadius: 14, padding: 10 }}
        >
          <RepairChecklistPanel
            actView={activeTab === 'defect' ? 'defect' : 'completeness'}
            engineId={props.engineId}
            // Строка двигателя появляется с первым записанным полем (deferred create), до этого
            // у карточки нет атрибутов — панель придерживает автозаполненный лист до этого момента.
            engineStored={Object.keys(props.engine.attributes ?? {}).length > 0}
            stage="engine_inventory"
            canEdit={canEditOperationsEff}
            canEditMasterData={props.canEditMasterData}
            canPrint={props.canPrintEngineCard}
            canExport={props.canExportReports === true}
            engineNumber={engineNumber}
            engineInternalNumber={internalNumberFull}
            {...(rmzCode ? { engineRmzNumber: rmzCode } : {})}
            engineBrand={engineBrand}
            contractNumber={contractLabelForChecklist}
            arrivalDate={arrivalDateMsForChecklist}
            {...(arrivalInvoiceForChecklist ? { arrivalInvoice: arrivalInvoiceForChecklist } : {})}
            {...(defectStageAt != null ? { defectStageDate: defectStageAt } : {})}
            {...(engineBrandId ? { engineBrandId } : {})}
            {...(() => {
              // Цех из карточки удалён (2026-10); цех этапа читается из workSheet.
              return {};
            })()}
            canViewFiles={props.canViewFiles}
            canUploadFiles={props.canUploadFiles}
            currentUserProfile={props.currentUserProfile ?? null}
            canManageSignatureDefaults={isAdminViewer}
            {...(props.canCreateSupplyRequest && props.onOpenSupplyRequest && !reservedByOther
              ? { onCreateSupplyRequestFromDefects: handleCreateSupplyRequestFromDefects }
              : {})}
            {...(props.canCreateWorkOrder && !reservedByOther ? { canCreateWorkOrder: true } : {})}
            {...(props.onOpenWorkOrder ? { onOpenWorkOrder: props.onOpenWorkOrder } : {})}
          />
        </div>
      )}

      {props.canViewOperations && (
        <div
          className="entity-card-span-full"
          data-card-tab="history" hidden={activeTab !== 'history'}
        >
          {/* Внутренняя центрированная колонка: наружный span-full растягивает шелл
              V3 (.v3-card-body .entity-card-span-full { max-width: 100% !important }),
              поэтому компактность задаём обёрткой внутри, а не ему. Широко
              (владелец 01.10.2026): строки должны читаться в одну строчку, а не
              переноситься в узкой трети экрана. */}
          <div data-engine-history-compact style={{ maxWidth: 1400, width: '100%', margin: '0 auto', display: 'grid', gap: 12 }}>
          {/* Одна лента на все события двигателя (этапы, ручные записи, операции) —
              вместо трёх отдельных лент на одних и тех же строках operations. */}
          <EngineHistoryFeedPanel
            engineId={props.engineId}
            canEdit={canEditStageEff}
            canEditManual={canEditManualEff}
            canTransfer={canEditEnginesEff}
            workshopOptions={workshopOptions}
            engineLabel={formatEngineGateLabel({ engineBrand, engineNumber, internalNumberFull })}
            onChanged={() => {
              void props.onEngineUpdated();
              void reloadLastStage();
            }}
            {...(props.onOpenWorkSheet ? { onOpenWorkSheet: props.onOpenWorkSheet } : {})}
          />
          <DocumentHistoryPanel entityId={props.engineId} canView={props.canViewAudit === true} />
          </div>
        </div>
      )}

      <div className="entity-card-span-full" data-card-tab="files" hidden={activeTab !== 'files'}>
        {/* Один модуль вместо двух независимых компонентов над одним и тем же
            массивом `attachments`: выборка общая для фото и списка, групповые
            кнопки — один тулбар. Scope раньше не передавался, и файлы двигателя
            уезжали в плоскую папку хранилища вместо своей. */}
        <AttachmentsModule
          title="Вложения к двигателю"
          objectLabel={`Двигатель ${String(engineNumber || props.engineId).trim()}`}
          value={props.engine.attributes?.attachments}
          canView={props.canViewFiles}
          canUpload={props.canUploadFiles && canEditEnginesEff}
          canDelete={props.canUploadFiles && canEditEnginesEff}
          scope={{ ownerType: 'engine', ownerId: String(props.engineId), category: 'attachments' }}
          onSelectionChange={(ids) => { filesSelectedIdsRef.current = ids; }}
          onChange={saveAttachments}
        />
      </div>

      <div className="entity-card-span-full" data-card-tab="passport" hidden={activeTab !== 'passport' || productType !== 'engine'}>
        {/* Паспорт изделия: пока только скан-файлы. Поля и печать — следующим шагом;
            панель отдельной секцией, чтобы легли рядом. */}
        <AttachmentsModule
          title="Паспорт двигателя"
          objectLabel={`Двигатель ${String(engineNumber || props.engineId).trim()}`}
          value={props.engine.attributes?.passport_attachments}
          canView={props.canViewFiles}
          canUpload={props.canUploadFiles && canEditEnginesEff}
          canDelete={props.canUploadFiles && canEditEnginesEff}
          scope={{ ownerType: 'engine', ownerId: String(props.engineId), category: 'passport' }}
          onChange={savePassportAttachments}
        />
      </div>

      <div className="entity-card-span-full" data-card-tab="docs" hidden={activeTab !== 'docs'} style={{ maxWidth: 820, width: '100%', margin: '0 auto' }}>
        <SectionCard title="Отчётные документы" style={{ padding: 16 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {ENGINE_DOC_FIELDS.map((f) => (
              <div key={f.code} style={{ display: 'grid', gridTemplateColumns: 'minmax(160px, 260px) 1fr', gap: 8, alignItems: 'center' }}>
                <div style={{ color: 'var(--subtle)' }} {...emojiAttrs(String(f.label ?? ''))}>{f.label}</div>
                {f.kind === 'bool' ? (
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    <input
                      type="checkbox"
                      checked={Boolean(flatValues[f.code])}
                      disabled={!canEditEnginesEff}
                      onChange={(e) => setFlatValue(f.code, e.target.checked ? '1' : '')}
                    />
                    Да
                  </label>
                ) : (
                <Input
                  {...(f.kind === 'date' ? { type: 'date' as const } : {})}
                  value={flatValues[f.code] ?? ''}
                  disabled={!canEditEnginesEff}
                  // Без data-autogrow="off" глобальный auto-grow ужимает пустое текстовое
                  // поле до ~80px, и колонка ввода получается рваной.
                  data-autogrow="off"
                  style={{ ...elasticFieldStyle, width: '100%' }}
                  onChange={(e) => setFlatValue(f.code, e.target.value)}
                />
                )}
              </div>
            ))}
          </div>
        </SectionCard>
      </div>


      <div className="entity-card-span-full" data-card-tab="reclamation" hidden={activeTab !== 'reclamation'} style={{ maxWidth: 820, width: '100%', margin: '0 auto' }}>
        <EngineReclamationTab
          visible={activeTab === 'reclamation'}
          canEdit={canEditEnginesEff}
          readOnlyNote={reclamationReadOnlyNote}
          engineId={String(props.engineId)}
          mainAcceptedDate={arrivalDate}
          mainShippedDate={toInputDateValue(statusDates.status_customer_sent)}
          onPatchFlag={(flag) => {
            setSessionChanged(true);
            setReclFlag(flag);
          }}
          onPatchMirror={applyReclamationPatch}
          registerHandle={(handle) => {
            reclamationTabHandleRef.current = handle;
          }}
          natureOptions={reclNatureOptions}
          contractOptions={linkLists.contract_id ?? []}
          customerOptions={linkLists.customer_id ?? []}
          {...(props.onOpenContract ? { onOpenContract: props.onOpenContract } : {})}
          {...(props.onOpenCounterparty ? { onOpenCounterparty: props.onOpenCounterparty } : {})}
          onNotice={(text) => setSaveStatus(text)}
          attachmentsSlot={
            <AttachmentsModule
              title="Вложения по рекламации"
              objectLabel={`Рекламация по двигателю ${String(engineNumber || props.engineId).trim()}`}
              value={props.engine.attributes?.reclamation_attachments}
              canView={props.canViewFiles}
              canUpload={props.canUploadFiles && canEditEnginesEff}
              canDelete={props.canUploadFiles && canEditEnginesEff}
              scope={{ ownerType: 'engine', ownerId: String(props.engineId), category: 'reclamation' }}
              onChange={saveReclamationAttachments}
            />
          }
        />
      </div>

      {/* Вкладка «Платежи» (план engine-payments-2026-07): слот двигателя в контрактном
          contract_payments. Пишет в КОНТРАКТ → гейт masterdata.edit, не резерв двигателя.
          Дату поступления отдаём СОХРАНЁННУЮ (attributes.arrival_date), а не черновик поля
          «Дата прихода»: срок ремонта считается по тому, что уже лежит в базе. */}
      <div className="entity-card-span-full" data-card-tab="payments" hidden={activeTab !== 'payments'} style={{ maxWidth: 920, width: '100%', margin: '0 auto' }}>
        <EnginePaymentsTab
          engineId={props.engineId}
          contractId={contractId}
          sectionKey={contractSectionNumber}
          registerHandle={(handle) => {
            paymentsTabHandleRef.current = handle;
          }}
          {...(engineBrandId ? { engineBrandId } : {})}
          arrivalIso={toInputDateValue(props.engine.attributes?.arrival_date as number | null | undefined)}
          lastActivityIso={toInputDateValue(lastActivityAt)}
          engineRepaired={isEngineDoneForCountdown({
            statusFlags,
            lastStageCode: lastStage?.code ?? null,
            lastStageAt: lastStage?.at ?? null,
          })}
          canEdit={Boolean(props.canEditMasterData)}
          {...(props.onOpenContract ? { onOpenContract: props.onOpenContract } : {})}
        />
      </div>

      {/* Окно возврата из утиля в ремонтный фонд (промт КАРМАНА #483). Вне вкладок:
          переключение вкладки под открытым окном не вырывает его у оператора. */}
      {scrapReturnOpen ? (
        <ScrapReturnToFundDialog
          engineId={props.engineId}
          engineLabel={String(engineNumber || props.engineId).trim()}
          canPost={props.canPostWarehouseDocs === true}
          onClose={() => setScrapReturnOpen(false)}
        />
      ) : null}
      {/* Э6.1b: складские действия с изделием — документ заводится ПО КАРТОЧКЕ (позицию
          оператор не выбирает: её находит сервер по ссылке на карточку). */}
      {productStockMode ? (
        <ProductStockDocumentDialog
          cardId={props.engineId}
          productLabel={String(productName || engineNumber || props.engineId).trim()}
          mode={productStockMode}
          canEdit={props.canEditWarehouseDocs === true}
          {...(productStockMode === 'writeoff'
            ? { contractId: String(contractId || '').trim(), contractLabel: linkLabel('contract_id', contractId) }
            : {})}
          onClose={() => setProductStockMode(null)}
          {...(props.onOpenStockDocument ? { onOpenDocument: props.onOpenStockDocument } : {})}
        />
      ) : null}
      {/* Э7.3: состав подписей печатной карточки изделия. Правится здесь, в карточке:
          окно печати состав не правит (на бумаге — то, что выбрал оператор). */}
      {signatureDialogOpen ? (
        <ProductSignatureDialog
          onClose={() => setSignatureDialogOpen(false)}
          onSaved={(slots) => setSignatureSlots([...slots])}
        />
      ) : null}
    </EntityCardShell>
  );
}
