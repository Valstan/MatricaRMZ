import React, { useEffect, useMemo, useRef, useState } from 'react';

import {
  parseContractSections,
  resolveEngineCustomer,
  NOMENCLATURE_ITEM_TYPE_LABELS,
  WORK_ORDER_KIND_DESCRIPTIONS,
  WORK_ORDER_KIND_LABELS,
  WORK_ORDER_KIND_ORDER,
  WORK_ORDER_SIGNATURE_CAPTION_SUGGESTIONS,
  WORK_ORDER_STATUS_LABELS,
  workOrderAuthorship,
  WorkOrderKind,
  deriveWorkOrderStatusCode,
  ENGINE_INVENTORY_STAGE,
  listScrapPartNames,
  workOrderWithdrawnAt,
  formatEmployeeInitialsSurname,
  getWorkOrderSignatureBlocks,
  hasConfiguredWorkOrderSignatures,
  resolveWorkOrderSignatureSlots,
  workOrderSignatureBlockAliases,
  isWorkOrderTemplateKind,
  normalizeWorkOrderLine,
  resolveAssemblyEngineId,
  shortContractSuffix,
  type WorkOrderPayload,
  type WorkOrderPrintSettings,
  type WorkOrderSignatureBlockSelection,
  type WorkOrderSignatureSlot,
  type WorkOrderTemplateLine,
  type WorkOrderTemplateSummary,
  type WorkOrderWorkGroup,
  type WorkOrderWorkLine,
  type QuickCreateRequest,
  type QuickCreateResult,
  type AssemblyPlanCandidate,
  type DefectPartInstanceSummary,
  type CardExportSpec,
} from '@matricarmz/shared';

import { Button } from '../components/Button.js';
// Кнопка «Нейросеть» в разделе — одна на всю программу (промт КАРМАНА #176, разрез 4).
import { AiSectionButton } from '../ai/AiSectionButton.js';
import { CardActionBar } from '../components/CardActionBar.js';
import { buildCardActions } from '../utils/objectActions.js';
import { CardTabs, type CardTab } from '../components/CardTabs.js';
import { useConfirm } from '../components/ConfirmContext.js';
import { EntityReferenceField } from '../components/EntityReferenceField.js';
import { EntityCardShell } from '../components/EntityCardShell.js';
import { Input } from '../components/Input.js';
import { ListReorderHandle } from '../components/ListReorderHandle.js';
import { useListReorder } from '../hooks/useListReorder.js';
import { SectionCard } from '../components/SectionCard.js';
import type { SearchSelectOption } from '../components/SearchSelect.js';
import { WorkOrderTemplateEditorDialog } from '../components/WorkOrderTemplateEditorDialog.js';
import { WorkOrderRoutePanel } from '../components/WorkOrderRoutePanel.js';
import { WorkOrderPrintDialog } from '../components/WorkOrderPrintDialog.js';
import { WorkOrderDatesEditor } from '../components/WorkOrderDatesEditor.js';
import { MailComposeDialog } from '../components/MailComposeDialog.js';
import { ListCount } from '../components/ListCount.js';
import { RowNumberCell, RowNumberHeaderCell } from '../components/RowNumberCell.js';
import type { CardCloseActions } from '../cardCloseTypes.js';
import {
  getWorkOrderRefs,
  type EmployeeInfo,
  type EngineInfo,
  type PartInfo,
  type ServiceInfo,
} from '../services/workOrderRefsCache.js';
import { checkAssemblyDuplicate, formatEngineGateLabel } from '../utils/assemblyDuplicateGate.js';
import { formatAssemblyVariantLabel } from '../utils/assemblyVariant.js';
import { formatMoscowDate, fromInputDateValue, toInputDateValue } from '../utils/dateUtils.js';
import { normalizeLookupText } from '../utils/searchMatching.js';
import { buildWorkOrderA4PreviewHtml, openPrintPreview } from '../utils/printPreview.js';
import { printSectionsToText } from '../utils/mailText.js';
import { buildWorkOrderPrintModel, type WoPrintDeps } from '../utils/woPrintModel.js';
import { buildSearchOption, joinOptionHint, joinOptionSearch } from '../utils/selectOptions.js';
import { withArrivalNote } from '../utils/engineOptionLabel.js';

type LinkOpt = SearchSelectOption;

type WorkOrderCardTab = 'main' | 'content' | 'route' | 'signatures';
const WORK_ORDER_CARD_TABS: CardTab<WorkOrderCardTab>[] = [
  { key: 'main', label: 'Реквизиты' },
  { key: 'content', label: 'Содержимое' },
  { key: 'route', label: 'Маршрут' },
  { key: 'signatures', label: 'Подписи' },
];
/** Резолвленные для печати реквизиты по двигателю: суффикс номера контракта (*NNN) + контрагент. */
type EngineContractInfo = { contractSuffix: string; counterparty: string };

/**
 * Вариант детали внутри позиции спецификации марки (Phase 4b). Позиция = строки BOM с общим
 * `positionKey`; варианты взаимозаменяемы, один `isDefault`. Переключатель на строке наряда
 * даёт оператору выбрать конкретный вариант позиции, не разыскивая деталь во всём справочнике.
 */
type SpecPositionVariant = { id: string; name: string; code: string; isDefault: boolean };

function normalizeLookupValue(value: string): string {
  return String(value || '')
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replaceAll(/[^a-z0-9а-я\s_-]+/gi, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim();
}

function money(v: number) {
  return `${Math.round((Number(v) || 0) * 100) / 100} ₽`;
}

function safeNum(v: unknown, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function toCents(value: number): number {
  return Math.round((Number.isFinite(value) ? value : 0) * 100);
}

function fromCents(value: number): number {
  return Math.round(value) / 100;
}


function normalizeLine(line: unknown, lineNo: number): WorkOrderWorkLine {
  return normalizeWorkOrderLine(line, lineNo);
}

function distributeByKtu(
  totalAmountRub: number,
  crew: Array<{ ktu: number; payoutFrozen: boolean; manualPayoutRub: number }>,
): number[] {
  const totalCents = toCents(Math.max(0, safeNum(totalAmountRub, 0)));
  const frozenCentsByIndex = crew.map((member) => (member.payoutFrozen ? toCents(Math.max(0, safeNum(member.manualPayoutRub, 0))) : 0));
  const frozenTotalCents = frozenCentsByIndex.reduce((acc, value) => acc + value, 0);
  const remainingCents = Math.max(0, totalCents - frozenTotalCents);

  const unfrozen = crew
    .map((member, index) => ({ index, ktu: Math.max(0.01, safeNum(member.ktu, 1)), frozen: member.payoutFrozen }))
    .filter((entry) => !entry.frozen);
  const totalKtu = unfrozen.reduce((acc, entry) => acc + entry.ktu, 0);

  const payoutsCents = [...frozenCentsByIndex];
  if (unfrozen.length === 0 || totalKtu <= 0 || remainingCents <= 0) {
    for (const entry of unfrozen) payoutsCents[entry.index] = 0;
    return payoutsCents.map(fromCents);
  }

  const weighted = unfrozen.map((entry) => {
    const raw = (remainingCents * entry.ktu) / totalKtu;
    const floor = Math.floor(raw);
    return { index: entry.index, floor, remainder: raw - floor };
  });

  let remainder = remainingCents - weighted.reduce((acc, row) => acc + row.floor, 0);
  weighted.sort((a, b) => {
    if (b.remainder !== a.remainder) return b.remainder - a.remainder;
    return a.index - b.index;
  });
  for (let i = 0; i < weighted.length && remainder > 0; i += 1) {
    const row = weighted[i];
    if (row) { row.floor += 1; remainder -= 1; }
  }

  for (const row of weighted) payoutsCents[row.index] = row.floor;
  return payoutsCents.map(fromCents);
}

// Phase 3b: cardType key for this editor's recovery drafts (window.matrica.drafts.*).
const WORK_ORDER_DRAFT_TYPE = 'work_order';

function recalcLocally(payload: WorkOrderPayload): WorkOrderPayload {
  const rawPayload = payload as any;
  const groupsSource: Array<{ groupId: string; partId: string | null; partName: string; lines: any[] }> = [];
  const freeSource: any[] = [];
  const hasV2Shape = Array.isArray(rawPayload.workGroups) || Array.isArray(rawPayload.freeWorks);

  if (hasV2Shape) {
    const groups = Array.isArray(rawPayload.workGroups) ? rawPayload.workGroups : [];
    for (let idx = 0; idx < groups.length; idx += 1) {
      const group = groups[idx] ?? {};
      groupsSource.push({
        groupId: String(group.groupId ?? `group-${idx + 1}`),
        partId: group.partId ? String(group.partId) : null,
        partName: String(group.partName ?? ''),
        lines: Array.isArray(group.lines) ? group.lines : [],
      });
    }
    if (Array.isArray(rawPayload.freeWorks)) freeSource.push(...rawPayload.freeWorks);
  } else {
    const legacyWorks = Array.isArray(rawPayload.works) ? rawPayload.works : [];
    const legacyPartId = rawPayload.partId ? String(rawPayload.partId) : null;
    const legacyPartName = String(rawPayload.partName ?? '');
    if (legacyPartId || legacyPartName.trim().length > 0) {
      groupsSource.push({ groupId: 'legacy-main-group', partId: legacyPartId, partName: legacyPartName, lines: legacyWorks });
    } else {
      freeSource.push(...legacyWorks);
    }
  }

  const workGroups: WorkOrderWorkGroup[] = groupsSource.map((group, idx) => ({
    groupId: group.groupId || `group-${idx + 1}`,
    partId: group.partId ? String(group.partId) : null,
    partName: String(group.partName ?? ''),
    lines: (Array.isArray(group.lines) ? group.lines : []).map((line, lineIdx) => normalizeLine(line, lineIdx + 1)),
  }));
  const freeWorks: WorkOrderWorkLine[] = freeSource.map((line, idx) => normalizeLine(line, idx + 1));

  const works = [...workGroups.flatMap((group) => group.lines), ...freeWorks].map((line, idx) => ({
    ...line,
    lineNo: idx + 1,
  }));
  const totalAmountRub = fromCents(works.reduce((acc, line) => acc + toCents(safeNum(line.amountRub, 0)), 0));
  const crew = (Array.isArray(rawPayload.crew) ? rawPayload.crew : []).map((member: any) => {
    const ktu = Math.max(0.01, safeNum(member?.ktu, 1));
    const payoutFrozen = Boolean(member?.payoutFrozen);
    const manualPayoutRub = Math.max(0, safeNum(member?.manualPayoutRub ?? member?.payoutRub, 0));
    return {
      employeeId: String(member?.employeeId ?? ''),
      employeeName: String(member?.employeeName ?? ''),
      ktu,
      payoutFrozen,
      manualPayoutRub,
    };
  });
  type CrewEntry = { employeeId: string; employeeName: string; ktu: number; payoutFrozen: boolean; manualPayoutRub: number };
  const payoutValues = distributeByKtu(totalAmountRub, crew);
  const payouts = crew.map((member: CrewEntry, idx: number) => ({
    employeeId: member.employeeId,
    employeeName: member.employeeName,
    ktu: member.ktu,
    amountRub: payoutValues[idx] ?? 0,
  }));

  const result: WorkOrderPayload = {
    ...payload,
    version: 2,
    workGroups,
    freeWorks,
    works,
    crew: crew.map((member: CrewEntry, idx: number) => ({
      ...member,
      payoutRub: payoutValues[idx] ?? 0,
      ...(member.payoutFrozen ? { manualPayoutRub: member.manualPayoutRub } : {}),
    })),
    totalAmountRub,
    basePerWorkerRub: crew.length > 0 ? fromCents(toCents(totalAmountRub / crew.length)) : 0,
    payouts,
    partId: null,
  };
  delete result.partName;
  return result;
}

// H1: авторство наряда в шапке — кто создал (навсегда) и кто менял последним.
// Логины как есть (соответствия логин→ФИО в карточке нет), даты — московские.
function authorshipLine(payload: WorkOrderPayload) {
  const a = workOrderAuthorship(payload.auditTrail);
  if (!a.createdBy && !a.updatedBy) return null;
  return (
    <>
      {a.createdBy ? (
        <span>
          · создал {a.createdBy}
          {a.createdAt ? ` ${formatMoscowDate(a.createdAt)}` : ''}
        </span>
      ) : null}
      {a.updatedBy ? (
        <span>
          · изменил {a.updatedBy}
          {a.updatedAt ? ` ${formatMoscowDate(a.updatedAt)}` : ''}
        </span>
      ) : null}
    </>
  );
}

/**
 * СЛОТЫ ПОДПИСЕЙ блока наряда — отдельный список внутри блока.
 *
 * Отдельный компонент, а не часть карточки: у каждого блока подписей СВОЙ список
 * и своя граница перетаскивания (перетаскивание слота в одном блоке не должно целить
 * в слоты другого). Список — по общему киту (промт КАРМАНА #67).
 */
function WorkOrderSignatureSlots(props: {
  slots: WorkOrderSignatureSlot[];
  canEdit: boolean;
  onChange: (slots: WorkOrderSignatureSlot[]) => void;
  children: (slot: WorkOrderSignatureSlot, index: number) => React.ReactNode;
}) {
  const reorder = useListReorder({
    rows: props.slots,
    canReorder: props.canEdit,
    onReorder: (rows) => props.onChange(rows),
  });

  return (
    <div ref={reorder.scopeRef}>
      {props.slots.map((slot, idx) => (
        <div
          key={`wo-signature-slot-${idx}`}
          // Маркер строки для кита перестановки (промт КАРМАНА #67).
          data-list-row="true"
          data-list-row-key={reorder.keys[idx] ?? ''}
          style={{
            display: 'grid',
            gap: 6,
            padding: '8px 10px',
            border: '1px solid var(--border)',
            borderRadius: 8,
            background: 'var(--surface)',
            ...reorder.rowStyle(reorder.keys[idx] ?? ''),
          }}
          onDragOver={reorder.onDragOver}
          onDrop={reorder.onDrop}
        >
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(140px, 0.7fr) minmax(220px, 1.5fr) auto auto',
              gap: 8,
              alignItems: 'center',
            }}
          >
            {props.children(slot, idx)}
            {props.canEdit ? (
              <ListReorderHandle
                {...reorder.handleProps(reorder.keys[idx] ?? '', { label: `подпись ${idx + 1}` })}
              />
            ) : (
              <span />
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

export function WorkOrderDetailsPage(props: {
  id: string;
  /** Phase 2 (deferred-create): seed for a freshly-created, not-yet-saved order — its chosen
   * kind etc. The operations row does not exist yet; first save materializes it. */
  initialPayload?: WorkOrderPayload;
  onClose: () => void;
  canEdit: boolean;
  canEditMasterData: boolean;
  canCreateParts?: boolean;
  canCreateEmployees?: boolean;
  canCloseWorkOrders?: boolean;
  canApproveAssemblyShortage?: boolean;
  canEditWorkshopRepairTemplates?: boolean;
  canEditWorkOrderTemplates?: boolean;
  /** Смена номера наряда — только суперадмин (чинить номера, потерянные старым багом). */
  canChangeWorkOrderNumber?: boolean;
  onOpenPart?: (partId: string) => void;
  onOpenEngine?: (engineId: string) => void;
  /** Открыть другой наряд — гейт дублей предлагает перейти в уже существующий сборочный. */
  onOpenWorkOrder?: (workOrderId: string) => void;
  onOpenService?: (serviceId: string) => void;
  onOpenEmployee?: (employeeId: string) => void;
  registerCardCloseActions?: (actions: CardCloseActions | null) => void;
  requestClose?: () => void;
}) {
  const [payload, setPayload] = useState<WorkOrderPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState('');
  const [pricesBusy, setPricesBusy] = useState(false);
  const [services, setServices] = useState<ServiceInfo[]>([]);
  const [employees, setEmployees] = useState<EmployeeInfo[]>([]);
  const [engines, setEngines] = useState<EngineInfo[]>([]);
  const [engineContractInfo, setEngineContractInfo] = useState<Record<string, EngineContractInfo>>({});
  const [printDialogOpen, setPrintDialogOpen] = useState(false);
  /** Письмо с формой наряда: собирается по тем же настройкам, что печать. */
  const [mailPayload, setMailPayload] = useState<{ title: string; summary: string[]; body: string; spec: CardExportSpec } | null>(null);
  const [numberEditor, setNumberEditor] = useState<{ value: string; busy: boolean; error: string } | null>(null);
  const [activeTab, setActiveTab] = useState<WorkOrderCardTab>('main');
  // Новый наряд открываем на реквизитах (их и заполняют), уже заведённый — сразу на
  // содержимом. Переключаем один раз, чтобы не отменять выбор пользователя.
  const defaultTabApplied = useRef(false);
  // Прокручиваемый бокс карточки и её липкая шапка: высоту шапки объявляем боксу,
  // иначе шапки таблиц липнут к самому верху бокса и уезжают под шапку карточки
  // (смещение «шапки карточки» в этом боксе иначе не доходит до таблиц).
  const cardScrollRef = useRef<HTMLDivElement | null>(null);
  const cardHeadRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const scroller = cardScrollRef.current;
    const head = cardHeadRef.current;
    if (!scroller || !head) return;
    const apply = () => {
      scroller.style.setProperty('--card-scroll-head-h', `${Math.round(head.getBoundingClientRect().height)}px`);
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(head);
    return () => {
      ro.disconnect();
      scroller.style.removeProperty('--card-scroll-head-h');
    };
  }, []);
  const [parts, setParts] = useState<PartInfo[]>([]);
  const [workshops, setWorkshops] = useState<Array<{ id: string; code: string; name: string; isActive: boolean }>>([]);
  const [assemblyVariantGroups, setAssemblyVariantGroups] = useState<string[]>([]);
  const [assemblyFillBusy, setAssemblyFillBusy] = useState(false);
  const [assemblyBomCandidates, setAssemblyBomCandidates] = useState<AssemblyPlanCandidate[]>([]);
  const [assemblyPendingEngineId, setAssemblyPendingEngineId] = useState<string | null>(null);
  const assemblyInitialAutoFillRef = useRef('');
  // Phase 4b: карта id номенклатуры → взаимозаменяемые варианты его позиции спецификации.
  // Каждый вариант позиции ссылается на общий список, поэтому смена варианта на строке
  // (partId меняется на id другого варианта) сохраняет переключатель. Только позиции с ≥2 вариантами.
  const [assemblyVariantsByPart, setAssemblyVariantsByPart] = useState<Map<string, SpecPositionVariant[]>>(new Map());
  // Stage 2 нитки assembly-work-order-from-forecast: список складов для колонки
  // «Склад деталей» в Assembly-наряде. Подгружается при первом открытии карточки.
  const [warehouseLocations, setWarehouseLocations] = useState<
    Array<{ id: string; type: 'system' | 'workshop' | 'regular'; code: string; name: string; workshopId: string | null; isActive: boolean }>
  >([]);
  const [assemblyInstances, setAssemblyInstances] = useState<DefectPartInstanceSummary[]>([]);
  const [closing, setClosing] = useState(false);
  const [shortageApproval, setShortageApproval] = useState<null | {
    id: string;
    status: 'requested' | 'approved' | 'rejected' | 'invalidated';
    reason: string;
    shortages: Array<{ nomenclatureName: string; shortageQty: number; warehouseName: string }>;
    decisionReason?: string;
  }>(null);
  const [shortageDecisionBusy, setShortageDecisionBusy] = useState(false);
  // Утильные детали дефектовки показываются как контекст и не блокируют сборку.
  const [scrapParts, setScrapParts] = useState<string[]>([]);
  const [withdrawDialogOpen, setWithdrawDialogOpen] = useState(false);
  const [withdrawReason, setWithdrawReason] = useState('');
  const [closedLocally, setClosedLocally] = useState(false);
  /** Текущий статус операции из локальной SQLite (после refresh). 'closed' блокирует редактирование. */
  const [operationStatus, setOperationStatus] = useState<string>('open');
  const [operationUpdatedAt, setOperationUpdatedAt] = useState<number>(0);
  useEffect(() => {
    if (defaultTabApplied.current || operationUpdatedAt <= 0) return;
    defaultTabApplied.current = true;
    setActiveTab('content');
  }, [operationUpdatedAt]);
  const isClosed = operationStatus === 'closed' || closedLocally;
  const canEditNow = props.canEdit && !isClosed;
  const dirtyRef = useRef(false);
  // Phase 3b: debounced recovery-draft autosave. draftTimerRef debounces writes;
  // draftRestoredRef makes the open-time restore run once per card mount (so an
  // explicit reset reloads the committed payload instead of re-reviving the draft).
  const draftTimerRef = useRef<number | null>(null);
  const draftRestoredRef = useRef(false);
  // In-flight draft write: a commit must wait for it before clearing, otherwise the late
  // upsert resurrects the cleared draft (deletedAt: null) and the card pops up on next start
  // as an «unsaved» ghost — with a pre-materialize number-0 snapshot inside.
  const draftWriteRef = useRef<Promise<unknown> | null>(null);
  const { confirm, pickChoice, promptText } = useConfirm();

  function buildDraftTitle(p: WorkOrderPayload): string {
    const num = Number(p.workOrderNumber ?? 0);
    const date = p.orderDate ? formatMoscowDate(p.orderDate) : '';
    const label = num > 0 ? `№${num}` : '(новый)';
    return `Наряд ${label}${date ? ` от ${date}` : ''}`;
  }

  async function saveDraftNow(p: WorkOrderPayload, kind: 'recovery' | 'explicit' = 'recovery') {
    if (!canEditNow) return false;
    const write = (async () => {
      try {
        const r = await window.matrica.drafts.save({
          cardType: WORK_ORDER_DRAFT_TYPE,
          cardId: props.id,
          kind,
          title: buildDraftTitle(p),
          payloadJson: JSON.stringify(p),
          baseUpdatedAt: operationUpdatedAt || null,
        });
        return Boolean(r?.ok);
      } catch {
        // autosave is best-effort — a write failure must never block editing
        return false;
      }
    })();
    draftWriteRef.current = write;
    const ok = await write;
    if (draftWriteRef.current === write) draftWriteRef.current = null;
    return ok;
  }

  async function clearDraft() {
    // Порядок снятия черновика — тот же, что на остальных карточках
    // (`useDraftWriteGuard.clearDraftSafely`): сессия чистая → таймер автосейва снят →
    // дождались записи в полёте → сняли черновик. Иначе поздний автосейв воскресит
    // черновик, и он снова появится в панели «Черновики» (инцидент 03.12.2026).
    dirtyRef.current = false;
    if (draftTimerRef.current != null) {
      window.clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
    if (draftWriteRef.current) await draftWriteRef.current.catch(() => undefined);
    try {
      await window.matrica.drafts.clear({ cardType: WORK_ORDER_DRAFT_TYPE, cardId: props.id });
    } catch {
      // best-effort
    }
  }

  // Универсальные шаблоны нарядов (Stage 5 нитки work-order-template-system).
  // Загружаются по `payload.workOrderKind`. Применение копирует payloadOverrides и lines
  // в payload + freeWorks. Hidden_fields из шаблона сохраняем в local state — UI скрытия
  // полей карточки добавляется отдельным PR (Stage 5b).
  const [availableWorkOrderTemplates, setAvailableWorkOrderTemplates] = useState<WorkOrderTemplateSummary[]>([]);
  const [selectedWorkOrderTemplateId, setSelectedWorkOrderTemplateId] = useState<string>('');
  const [workOrderTemplateBusy, setWorkOrderTemplateBusy] = useState(false);
  const [templateWithoutSignatures, setTemplateWithoutSignatures] = useState<{ id: string; name: string } | null>(null);
  const [workOrderTemplateEditor, setWorkOrderTemplateEditor] = useState<
    {
      templateId: string | null;
      defaultKind: WorkOrderKind;
      /** Подписи, собранные во вкладке «Подписи», — уезжают в шаблон вместо его собственных. */
      seedSignatureBlocks?: readonly WorkOrderSignatureBlockSelection[];
    } | null
  >(null);
  /** Set of payload field keys hidden from the card UI by the last-applied template.
   * Lives only for the current session — closing and re-opening the card resets it. */
  const [appliedHiddenFields, setAppliedHiddenFields] = useState<Set<string>>(new Set());

  useEffect(() => {
    void (async () => {
      try {
        const r = await window.matrica.workshops.list({ activeOnly: true });
        if (r.ok) setWorkshops(r.rows);
      } catch {
        /* non-fatal */
      }
    })();
    void (async () => {
      try {
        const r = await window.matrica.warehouseLocations.list({ activeOnly: true });
        if (r.ok) {
          setWarehouseLocations(
            r.rows.map((row) => ({
              id: row.id,
              type: row.type,
              code: row.code,
              name: row.name,
              workshopId: row.workshopId,
              isActive: row.isActive,
            })),
          );
        }
      } catch {
        /* non-fatal */
      }
    })();
  }, []);

  // Загрузка списка универсальных шаблонов нарядов по kind. Workshop-template
  // (legacy 5-й тип) не имеет своих универсальных шаблонов — пропускаем.
  useEffect(() => {
    const workOrderKind = payload?.workOrderKind;
    if (!isWorkOrderTemplateKind(workOrderKind)) {
      setAvailableWorkOrderTemplates([]);
      setSelectedWorkOrderTemplateId('');
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const r = await window.matrica.workOrderTemplates.list({ kind: workOrderKind });
        if (cancelled) return;
        if (r?.ok) setAvailableWorkOrderTemplates(r.templates);
      } catch {
        /* non-fatal */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [payload?.workOrderKind]);

  // Phase 2.4 PR 1: dropdown «Склад» в строках Assembly-наряда теперь включает любые активные
  // локации (workshop + regular + system). Значение — warehouse_locations.id (uuid), backend
  // резолвит как новый формат напрямую. Старые строки с legacy `workshop_<code>` остаются
  // совместимыми — backend (reserve/release/post) принимает оба формата на время миграции.
  const warehouseSourceOptions = useMemo(
    () =>
      warehouseLocations
        .filter((w) => w.isActive)
        .map((w) => ({ id: w.id, label: w.name })),
    [warehouseLocations],
  );

  const assemblyNomenclatureKey = useMemo(() => {
    if (payload?.workOrderKind !== WorkOrderKind.Assembly) return '';
    return [...new Set((payload.consumedLines ?? []).map((line) => line.nomenclatureId).filter(Boolean))].sort().join(',');
  }, [payload?.workOrderKind, payload?.consumedLines]);

  useEffect(() => {
    if (!assemblyNomenclatureKey) {
      setAssemblyInstances([]);
      return;
    }
    let cancelled = false;
    void window.matrica.warehouse.defectAvailableInstances(assemblyNomenclatureKey.split(',')).then((result) => {
      if (!cancelled && result.ok) setAssemblyInstances(result.instances);
    }).catch(() => {
      if (!cancelled) setAssemblyInstances([]);
    });
    return () => {
      cancelled = true;
    };
  }, [assemblyNomenclatureKey]);

  const primaryAssemblyEngineBrandId = useMemo(() => {
    if (!payload || payload.workOrderKind !== WorkOrderKind.Assembly) return null;
    for (const line of payload.freeWorks) {
      const id = String(line?.engineBrandId ?? '').trim();
      if (id) return id;
    }
    return null;
  }, [payload]);

  useEffect(() => {
    if (!primaryAssemblyEngineBrandId) {
      setAssemblyVariantGroups([]);
      setAssemblyVariantsByPart(new Map());
      return;
    }
    let alive = true;
    void (async () => {
      try {
        const listRes = await window.matrica.warehouse.assemblyBomList({
          engineBrandId: primaryAssemblyEngineBrandId,
          status: 'active',
        });
        if (!alive || !listRes?.ok) return;
        const list = (listRes.rows ?? []) as Array<Record<string, unknown>>;
        const primary = list.find((row) => Boolean(row.isDefault)) ?? list[0];
        if (!primary) {
          setAssemblyVariantGroups([]);
          setAssemblyVariantsByPart(new Map());
          return;
        }
        const detailsRes = await window.matrica.warehouse.assemblyBomGet(String(primary.id));
        if (!alive || !detailsRes?.ok) return;
        // assemblyBomGet returns { ok, bom: { header, lines } } — lines are under .bom.lines.
        type SpecLine = {
          componentNomenclatureId?: string;
          componentNomenclatureName?: string | null;
          componentNomenclatureCode?: string | null;
          positionKey?: string | null;
          isDefaultOption?: boolean;
          variantGroup?: string | null;
        };
        const lines = Array.isArray((detailsRes as any).bom?.lines) ? ((detailsRes as any).bom.lines as SpecLine[]) : [];
        const seen = new Set<string>();
        // Группируем строки в позиции по positionKey (как коллапс в fillAssemblyFromBrandSpec/прогнозе).
        const byPosition = new Map<string, SpecPositionVariant[]>();
        for (const line of lines) {
          const vg = String(line?.variantGroup ?? '').trim();
          if (vg) seen.add(vg);
          const nomId = String(line?.componentNomenclatureId ?? '').trim();
          const key = String(line?.positionKey ?? '').trim();
          if (!nomId || !key) continue;
          const variants = byPosition.get(key) ?? [];
          if (!variants.some((v) => v.id === nomId)) {
            variants.push({
              id: nomId,
              name: String(line?.componentNomenclatureName ?? '').trim(),
              code: String(line?.componentNomenclatureCode ?? '').trim(),
              isDefault: line?.isDefaultOption !== false,
            });
          }
          byPosition.set(key, variants);
        }
        // Только позиции с ≥2 вариантами дают переключатель; ключуем по каждому id варианта.
        const byPart = new Map<string, SpecPositionVariant[]>();
        for (const variants of byPosition.values()) {
          if (variants.length < 2) continue;
          for (const v of variants) byPart.set(v.id, variants);
        }
        if (!alive) return;
        setAssemblyVariantGroups([...seen].sort((a, b) => a.localeCompare(b, 'ru')));
        setAssemblyVariantsByPart(byPart);
      } catch {
        if (alive) {
          setAssemblyVariantGroups([]);
          setAssemblyVariantsByPart(new Map());
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [primaryAssemblyEngineBrandId]);

  useEffect(() => {
    if (!props.registerCardCloseActions) return;
    props.registerCardCloseActions({
      isDirty: () => dirtyRef.current,
      saveAndClose: async () => {
        if (payload && canEditNow) {
          await flushSave(payload);
        }
        dirtyRef.current = false;
        await clearDraft();
      },
      reset: async () => {
        // Канон сброса (#1240): грязь и черновик — ДО перезагрузки, иначе поздний
        // автосейв воскрешает сброшенное, а ресид поверх грязного затирает форму.
        dirtyRef.current = false;
        if (draftTimerRef.current != null) {
          window.clearTimeout(draftTimerRef.current);
          draftTimerRef.current = null;
        }
        await clearDraft();
        await refresh();
      },
      closeWithoutSave: () => {
        dirtyRef.current = false;
        void (async () => {
          // Дожидаемся in-flight автосейв (draftWriteRef), иначе поздний upsert
          // воскрешает стёртый черновик призраком «несохранённой» карточки.
          if (draftWriteRef.current) await draftWriteRef.current.catch(() => undefined);
          await clearDraft();
        })();
      },
      copyToNew: async () => {
        if (!payload) return;
        await copyToNewWorkOrder(payload);
      },
      keepDraft: async () => {
        if (draftTimerRef.current != null) {
          window.clearTimeout(draftTimerRef.current);
          draftTimerRef.current = null;
        }
        if (payload && canEditNow) await saveDraftNow(payload);
        dirtyRef.current = false;
      },
    });
    return () => { props.registerCardCloseActions?.(null); };
    // canEditNow must stay in the deps: posting/closing the order flips it via
    // setOperationStatus('closed') without changing the payload identity, so without it the
    // registered saveAndClose/keepDraft would keep a stale canEditNow === true (and a stale
    // flushSave whose own guard reads the same value) and update an already-closed order.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- flushSave/saveDraftNow/clearDraft/refresh/copyToNewWorkOrder are plain function declarations in the component body, new on every render, so listing them (or `props` as a whole) would re-register the close actions on every render
  }, [payload, canEditNow, props.registerCardCloseActions, props.id]);

  // Реквизиты контракта/контрагента для печати: резолвим двигатель наряда → контракт
  // (основной номер → *NNN) и контрагент (краткое наименование, иначе полное) из EAV.
  // Двигатель шапки (assemblyEngineId) — наравне с построчными штампами: у сборочного наряда
  // строки могут быть без engineId (пикер шапки штампует только существующие строки, а
  // «Заполнить из спецификации» стрижёт штамп в normalizeWorkOrderLine) — реквизиты пропадали
  // из печати до ритуала «убрать номер → сохранить → вернуть → сохранить» (та же регрессия
  // после #133, что #168 закрыл для №/марки и #192 — для отчёта).
  const orderEngineIdsKey = useMemo(() => {
    const ids = (payload?.freeWorks ?? []).map((l) => String(l.engineId ?? '').trim()).filter(Boolean);
    const headerEngineId = payload ? resolveAssemblyEngineId(payload) : null;
    if (headerEngineId) ids.push(headerEngineId);
    return Array.from(new Set(ids)).sort().join(',');
  }, [payload]);
  useEffect(() => {
    const engineIds = orderEngineIdsKey ? orderEngineIdsKey.split(',') : [];
    if (!engineIds.length || engines.length === 0) {
      setEngineContractInfo({});
      return;
    }
    let cancelled = false;
    void (async () => {
      const out: Record<string, EngineContractInfo> = {};
      for (const engineId of engineIds) {
        const engine = engines.find((e) => e.id === engineId);
        if (!engine) continue;
        let contractSuffix = '';
        let cardCustomerId = String(engine.customerId ?? '').trim();
        let contractCustomerId = '';
        if (engine.contractId) {
          const c = await window.matrica.admin.entities.get(engine.contractId).catch(() => null);
          const attrs = ((c as any)?.attributes ?? {}) as Record<string, unknown>;
          contractSuffix = shortContractSuffix(attrs.number == null ? '' : String(attrs.number));
          // Заказчик — из договора: сперва основной раздел, затем легаси-атрибут. Прежде читался
          // только легаси и только когда карточка пуста, то есть наряд показывал устаревшего
          // заказчика после перецепки двигателя (общее правило — `resolveEngineCustomer`).
          const sections = parseContractSections(attrs);
          contractCustomerId = String(sections.primary.customerId ?? attrs.customer_id ?? '').trim();
        }
        const { id: customerId } = resolveEngineCustomer(
          { contractId: engine.contractId ?? '', customerId: cardCustomerId },
          new Map(contractCustomerId && engine.contractId ? [[engine.contractId, contractCustomerId]] : []),
        );
        cardCustomerId = customerId;
        let counterparty = '';
        if (customerId) {
          const cust = await window.matrica.admin.entities.get(customerId).catch(() => null);
          const cattrs = ((cust as any)?.attributes ?? {}) as Record<string, unknown>;
          counterparty = String(cattrs.short_name ?? '').trim() || String(cattrs.name ?? '').trim();
        }
        out[engineId] = { contractSuffix, counterparty };
      }
      if (!cancelled) setEngineContractInfo(out);
    })();
    return () => {
      cancelled = true;
    };
  }, [orderEngineIdsKey, engines]);

  const serviceById = useMemo(() => new Map(services.map((service) => [service.id, service])), [services]);
  const allServiceOptions: LinkOpt[] = useMemo(
    () =>
      services.map((s) => {
        const hint = joinOptionHint([s.unit && `Ед. ${s.unit}`, `Цена ${money(s.priceRub)}`]);
        const search = joinOptionSearch([s.name, s.id, s.unit, s.priceRub, ...s.partIds]);
        return buildSearchOption({
          id: s.id,
          label: `${s.name} (${s.unit || 'ед.'}, ${money(s.priceRub)})`,
          ...(hint ? { hintText: hint } : {}),
          ...(search ? { searchText: search } : {}),
        });
      }),
    [services],
  );
  const employeeOptions: LinkOpt[] = useMemo(
    () =>
      employees.map((e) => {
        const hint = joinOptionHint([
          e.personnelNumber && `Таб. ${e.personnelNumber}`,
          e.position,
          e.departmentName,
        ]);
        const search = joinOptionSearch([e.displayName, e.id, e.personnelNumber, e.position, e.departmentName]);
        return buildSearchOption({
          id: e.id,
          label: e.displayName,
          ...(hint ? { hintText: hint } : {}),
          ...(search ? { searchText: search } : {}),
        });
      }),
    [employees],
  );
  /**
   * Исполнитель работы — только из бригады наряда. Дата работы хранится вместе
   * с исполнителем (чтобы даты сотрудников не смешивались), поэтому и выбирать
   * можно только того, кто реально в бригаде.
   */
  const crewAssigneeOptions: LinkOpt[] = useMemo(() => {
    const ids = new Set(
      (payload?.crew ?? []).map((member) => String(member.employeeId ?? '').trim()).filter(Boolean),
    );
    if (!ids.size) return [];
    return employeeOptions.filter((opt) => ids.has(String(opt.id)));
  }, [employeeOptions, payload?.crew]);
  const approverEmployees = useMemo(
    () =>
      employees
        .map((e) => ({
          id: e.id,
          label: e.displayName,
          grifName: formatEmployeeInitialsSurname({ fullName: e.displayName, position: e.position ?? null }),
          ...(e.position ? { hintText: String(e.position) } : {}),
        }))
        .filter((e) => e.label && e.grifName),
    [employees],
  );
  // Кастомные формулировки подписей из общей БД (D1: формулировки шарятся на всех клиентов).
  const [customSignatureCaptions, setCustomSignatureCaptions] = useState<string[]>([]);
  useEffect(() => {
    let cancelled = false;
    void window.matrica.signatureCaptions
      .list()
      .then((r) => {
        if (!cancelled && r.ok) setCustomSignatureCaptions(r.captions);
      })
      .catch(() => {
        /* офлайн/нет прав — деградируем к встроенным подсказкам */
      });
    return () => {
      cancelled = true;
    };
  }, []);
  /** Подсказки datalist: встроенные роли + кастомные из БД (дедуп без учёта регистра/ё). */
  const captionSuggestions = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const c of [...WORK_ORDER_SIGNATURE_CAPTION_SUGGESTIONS, ...customSignatureCaptions]) {
      const key = String(c).replace(/\s+/g, ' ').trim().toLowerCase().replaceAll('ё', 'е');
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(c);
    }
    return out;
  }, [customSignatureCaptions]);
  const knownCaptionKeys = useMemo(
    () => new Set(captionSuggestions.map((c) => c.replace(/\s+/g, ' ').trim().toLowerCase().replaceAll('ё', 'е'))),
    [captionSuggestions],
  );
  /** Сохранить новую формулировку в общую БД (по выходу из поля), если её ещё нет. */
  const persistSignatureCaption = (raw: string) => {
    const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
    if (!text) return;
    const key = text.toLowerCase().replaceAll('ё', 'е');
    if (knownCaptionKeys.has(key)) return;
    setCustomSignatureCaptions((prev) => (prev.includes(text) ? prev : [...prev, text]));
    void window.matrica.signatureCaptions.add({ text }).catch(() => {
      /* не критично — подсказка останется локально на эту сессию */
    });
  };
  const engineOptions: LinkOpt[] = useMemo(
    () =>
      engines.map((e) => {
        // Внутренний номер — и в подсказку, и в поиск: мастер выписывает наряд, держа
        // в руках деталь с набитым клеймом, и ищет двигатель именно по нему.
        const hint = joinOptionHint([
          e.engineNumber,
          e.engineInternalNumber ? `внутр. ${e.engineInternalNumber}` : '',
          e.engineBrandName,
        ]);
        const search = joinOptionSearch([e.engineNumber || '', e.engineInternalNumber || '', e.id, e.engineBrandName || '']);
        return buildSearchOption({
          id: e.id,
          // Пометка заезда — в подписи: по одному номеру мастер не отличит свежий заезд от архивного.
          label: withArrivalNote(e.engineNumber || e.id, e.arrival),
          ...(hint ? { hintText: hint } : {}),
          ...(search ? { searchText: search } : {}),
        });
      }),
    [engines],
  );
  const partOptions: LinkOpt[] = useMemo(
    () =>
      parts.map((p) => {
        const typeLabel = p.itemType ? NOMENCLATURE_ITEM_TYPE_LABELS[p.itemType] : null;
        const hint = joinOptionHint([typeLabel, p.article && `Артикул ${p.article}`]);
        // Ищем и по реальному артикулу (code), и по sku (DET-зеркало). В подпись добавляем
        // артикул, чтобы одинаково названные позиции («Насос водяной») различались — как в Ревизии ремфонда.
        const search = joinOptionSearch([p.name, p.id, p.article, p.sku, typeLabel]);
        return buildSearchOption({
          id: p.id,
          label: p.article ? `${p.name} (${p.article})` : p.name,
          ...(hint ? { hintText: hint } : {}),
          ...(search ? { searchText: search } : {}),
        });
      }),
    [parts],
  );

  // Справочники общие для всех карточек — тянем их из общего кэша (см. workOrderRefsCache):
  // раньше каждое открытие карточки грузило их заново, а услуги вдобавок поштучно.
  async function loadRefs() {
    const refs = await getWorkOrderRefs();
    setEmployees(refs.employees);
    setServices(refs.services);
    setEngines(refs.engines);
    setParts(refs.parts);
  }

  async function refresh() {
    setLoading(true);
    const r = await window.matrica.workOrders.get(props.id);
    if (!r.ok) {
      // Phase 2 (deferred-create): no operations row yet. Seed from a recovery draft (crash of a
      // new order) or, for a fresh create this session, from initialPayload. First save
      // materializes the row + number. An empty fresh card stays non-dirty → no row, no draft.
      setOperationStatus('draft');
      setOperationUpdatedAt(0);
      setClosedLocally(false);
      let seeded = false;
      if (props.canEdit && !draftRestoredRef.current) {
        try {
          const d = await window.matrica.drafts.get({ cardType: WORK_ORDER_DRAFT_TYPE, cardId: props.id });
          if (d.ok && d.draft?.payloadJson) {
            setPayload(recalcLocally(JSON.parse(d.draft.payloadJson) as WorkOrderPayload));
            dirtyRef.current = true;
            draftRestoredRef.current = true;
            seeded = true;
            setStatus('Восстановлены несохранённые изменения — «Сохранить» зафиксирует их');
          }
        } catch {
          // corrupt/absent draft → fall through to initialPayload
        }
      }
      if (!seeded && props.initialPayload) {
        setPayload(recalcLocally(props.initialPayload));
        dirtyRef.current = false;
        seeded = true;
        setStatus('');
      }
      if (!seeded) {
        setStatus(`Ошибка загрузки: ${r.error}`);
        setPayload(null);
      }
      setLoading(false);
      return;
    }
    const committed = recalcLocally(r.payload);
    const opStatus = String(r.status ?? 'open');
    setOperationStatus(opStatus);
    setOperationUpdatedAt(Number(r.updatedAt ?? 0));
    setClosedLocally(false);

    // Phase 3b: revive an unsaved recovery snapshot if one survived a crash / forced close.
    // Once per card mount (draftRestoredRef) so an explicit reset reloads the committed copy.
    const editable = props.canEdit && opStatus !== 'closed';
    let restored = false;
    if (editable && !draftRestoredRef.current) {
      try {
        const d = await window.matrica.drafts.get({ cardType: WORK_ORDER_DRAFT_TYPE, cardId: props.id });
        if (d.ok && d.draft?.payloadJson) {
          // The draft snapshot may predate materialization (workOrderNumber: 0) — the committed
          // number/creation date always win, or the revived card shows «№ новый» and a later
          // save would try to commit the downgrade.
          const draftPayload = JSON.parse(d.draft.payloadJson) as WorkOrderPayload;
          setPayload(
            recalcLocally({
              ...draftPayload,
              workOrderNumber: committed.workOrderNumber,
              orderDate: committed.orderDate,
            }),
          );
          dirtyRef.current = true;
          draftRestoredRef.current = true;
          restored = true;
          setStatus('Восстановлены несохранённые изменения — «Сохранить» зафиксирует их');
        }
      } catch {
        // corrupt/absent draft → fall back to the committed payload
      }
    }
    if (!restored) {
      setPayload(committed);
      setStatus('');
      dirtyRef.current = false;
    }
    setLoading(false);
  }

  async function copyToNewWorkOrder(sourcePayload: WorkOrderPayload) {
    const created = await window.matrica.workOrders.create();
    if (!created.ok) {
      setStatus(`Ошибка копирования: ${created.error}`);
      return;
    }

    const copyPayload: WorkOrderPayload = {
      ...sourcePayload,
      workOrderNumber: 0, // fresh number assigned on materialize (deferred-create)
      orderDate: Number(created.payload.orderDate ?? Date.now()),
    };
    // Дата печати привязана к исходному наряду — в копии печатаем её собственную дату.
    if (copyPayload.printSettings?.orderDateOverride != null) {
      const { orderDateOverride: _drop, ...restPrint } = copyPayload.printSettings;
      if (Object.keys(restPrint).length) copyPayload.printSettings = restPrint;
      else delete copyPayload.printSettings;
    }

    const saved = await window.matrica.workOrders.update({
      id: created.id,
      payload: copyPayload,
    });
    if (!saved.ok) {
      setStatus(`Ошибка копирования: ${saved.error}`);
      return;
    }
    setStatus(`Создан новый наряд №${saved.workOrderNumber ?? ''}`);
  }

  useEffect(() => {
    void Promise.all([refresh(), loadRefs()]);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- initial load runs once per card id; refresh is a plain body helper recreated each render, so listing it would re-run the load (and clobber unsaved edits) on every render
  }, [props.id]);

  // Phase 3b: debounced recovery-draft autosave. Fires ~1.5s after the last edit while the
  // card is dirty & editable; each new edit cancels the pending write (true debounce). The
  // snapshot persists to card_drafts (synced, owner-private) so a crash / forced close /
  // "оставить черновик" leaves the unsaved work recoverable on next start.
  useEffect(() => {
    if (!canEditNow || !payload || !dirtyRef.current) return;
    const snapshot = payload;
    const timer = window.setTimeout(() => {
      void saveDraftNow(snapshot);
    }, 1500);
    draftTimerRef.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (draftTimerRef.current === timer) draftTimerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- debounce must restart only when payload/canEditNow change; saveDraftNow is a plain body helper recreated each render, so listing it would reset the 1.5s autosave timer on every render
  }, [payload, canEditNow]);

  async function flushSave(next: WorkOrderPayload): Promise<boolean> {
    if (!canEditNow) return true;
    // Cancel any pending autosave so it can't re-write the draft after the commit clears it below.
    if (draftTimerRef.current != null) {
      window.clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
    const r = await window.matrica.workOrders.update({ id: props.id, payload: recalcLocally(next) });
    if (!r.ok) {
      setStatus(`Ошибка сохранения: ${r.error}`);
      return false;
    }
    // Phase 2: first save materializes the order and assigns the number — reflect it in the open
    // card (the «№ новый» placeholder becomes the assigned number) so the operator sees it.
    const assigned = Number(r.workOrderNumber ?? 0);
    if (assigned > 0 && Number(next.workOrderNumber ?? 0) !== assigned) {
      setPayload((prev) => (prev ? recalcLocally({ ...prev, workOrderNumber: assigned }) : prev));
    }
    setStatus('Сохранено');
    dirtyRef.current = false;
    // A commit supersedes the recovery snapshot — drop it (any standalone «Сохранить», not just
    // the close-guard path). A later edit re-arms autosave with a fresh draft. Wait out an
    // in-flight autosave first, or its late upsert resurrects the draft we're about to clear.
    if (draftWriteRef.current) await draftWriteRef.current.catch(() => undefined);
    await clearDraft();
    return true;
  }

  function patch(next: WorkOrderPayload) {
    const normalized = recalcLocally(next);
    dirtyRef.current = true;
    setPayload(normalized);
  }

  // Утильные строки дефектовки показываем в наряде как контекст истории ремонта.
  const assemblyEngineIdForScrap =
    payload && payload.workOrderKind === WorkOrderKind.Assembly ? resolveAssemblyEngineId(payload) : null;
  useEffect(() => {
    if (!assemblyEngineIdForScrap) {
      setScrapParts([]);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const checklist = await window.matrica.checklists.engineGet({ engineId: assemblyEngineIdForScrap, stage: ENGINE_INVENTORY_STAGE });
        if (cancelled) return;
        setScrapParts(checklist?.ok && checklist.payload ? listScrapPartNames(checklist.payload) : []);
      } catch {
        if (!cancelled) setScrapParts([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [assemblyEngineIdForScrap]);

  async function loadShortageApproval() {
    if (!payload || payload.workOrderKind !== WorkOrderKind.Assembly || operationUpdatedAt <= 0) {
      setShortageApproval(null);
      return;
    }
    const result = await window.matrica.workOrders.getAssemblyShortageApproval({ operationId: props.id });
    setShortageApproval(result.ok ? result.approval : null);
  }

  useEffect(() => {
    void loadShortageApproval();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deps mirror the exact inputs loadShortageApproval reads (card id, kind, operationUpdatedAt); the helper is a plain body function recreated each render, so listing it would refetch on every render
  }, [props.id, payload?.workOrderKind, operationUpdatedAt]);

  async function decideShortageApproval(approve: boolean) {
    if (!shortageApproval || shortageDecisionBusy) return;
    const reason = await promptText({
      title: approve ? 'Согласовать начало работ с дефицитом' : 'Отклонить запрос',
      detail: approve
        ? 'Укажите основание решения. Согласование разрешает начать работу, но не создаёт отрицательный остаток и не позволяет закрыть наряд без реальных деталей.'
        : 'Укажите причину отказа.',
      placeholder: 'Основание решения',
      confirmLabel: approve ? 'Согласовать' : 'Отклонить',
      validate: (value) => value.trim() ? null : 'Укажите основание решения.',
    });
    if (reason == null) return;
    setShortageDecisionBusy(true);
    try {
      const result = await window.matrica.workOrders.decideAssemblyShortageApproval({
        approvalId: shortageApproval.id,
        approve,
        reason,
      });
      if (!result.ok) return void setStatus(`Ошибка согласования: ${result.error}`);
      setStatus(approve
        ? 'Дефицит согласован. Нажмите «Выдать и зарезервировать»: наряд будет выдан без резерва.'
        : 'Запрос на выдачу с дефицитом отклонён.');
      await loadShortageApproval();
    } finally {
      setShortageDecisionBusy(false);
    }
  }

  /**
   * Наряд «выдан в работу» ⇄ «отозван». Только выданные ремнаряды учитываются прогнозом
   * сборки как будущий приход (нитка «выдан в работу»). Сохраняется сразу (metaJson).
   * Выдача очищает `withdrawn*`; отзыв — через `withdrawFromWork` с обязательной причиной.
   */
  async function issueToWork() {
    if (!payload || !canEditNow) return;
    if (payload.workOrderKind === WorkOrderKind.Assembly) {
      setStatus('Проверяю наличие и резервирую комплектовку...');
      if (dirtyRef.current) await flushSave(payload);
      try {
        await window.matrica.sync.run();
      } catch {
        // REST-команда ниже вернёт точную ошибку, если сервер ещё не получил наряд.
      }
      const issued = await window.matrica.workOrders.issueAssembly({ operationId: props.id });
      if (!issued.ok) {
        if (issued.code === 'shortage' && issued.shortages?.length) {
          const detail = issued.shortages
            .map((line) => `${line.nomenclatureName}: нужно ${line.requiredQty}, доступно ${line.availableQty} (${line.warehouseName})`)
            .join('\n');
          const reason = await promptText({
            title: 'Дефицит комплектовки',
            detail: `${detail}\n\nМожно пополнить склад и повторить проверку либо отправить запрос на согласование начала работ без резерва.`,
            placeholder: 'Причина и план закрытия дефицита',
            confirmLabel: 'Запросить согласование',
            validate: (value) => value.trim() ? null : 'Укажите причину запроса.',
          });
          if (reason != null) {
            const requested = await window.matrica.workOrders.requestAssemblyShortageApproval({ operationId: props.id, reason });
            setStatus(requested.ok ? `Запрос согласования создан: ${requested.id.slice(0, 8)}…` : `Ошибка запроса: ${requested.error}`);
            if (requested.ok) await loadShortageApproval();
          } else {
            setStatus('Выдача отменена: комплектовка не зарезервирована.');
          }
          return;
        }
        setStatus(`Ошибка выдачи: ${issued.error}`);
        return;
      }
      setPayload(recalcLocally(issued.payload));
      // Регресс #320: обещанная баннером авто-метка «Сборка» потерялась
      // при переводе выдачи на серверное резервирование (#133 → #320). Возвращаем: этап —
      // побочный эффект best-effort, ошибку показываем, но выдачу не откатываем.
      const issuedEngineId = resolveAssemblyEngineId(issued.payload);
      if (issuedEngineId) {
        void window.matrica.engines
          .advanceStatus({ engineId: issuedEngineId, target: 'status_repair_started', dateMs: Date.now() })
          .catch((err) => setStatus(`Наряд выдан, но этап «Сборка» не отмечен: ${String(err)}`));
      }
      setStatus(issued.state === 'issued_with_shortage'
        ? 'Наряд выдан с согласованным дефицитом; резерв и списание не созданы.'
        : issued.documentId == null
          ? 'Наряд выдан без резервирования (ручное отклонение от BOM).'
          : 'Наряд выдан, комплектовка полностью зарезервирована.');
      return;
    }
    if (dirtyRef.current) await flushSave(payload);
    try { await window.matrica.sync.run(); } catch { /* сервер вернёт точную ошибку */ }
    const result = await window.matrica.workOrders.setIssuedState({ operationId: props.id, issued: true });
    if (!result.ok) return void setStatus(`Ошибка выдачи: ${result.error}`);
    setPayload(recalcLocally(result.payload));
    setStatus('Наряд выдан в работу — детали учтены в прогнозе сборки');
  }

  async function withdrawFromWork(reason: string) {
    if (!payload || !canEditNow) return;
    // Как выдача (строки выше): иначе отзыв поверх несохранённых правок теряет грязное.
    if (dirtyRef.current) await flushSave(payload);
    const result = await window.matrica.workOrders.setIssuedState({ operationId: props.id, issued: false, reason });
    if (!result.ok) return void setStatus(`Ошибка отзыва: ${result.error}`);
    setPayload(recalcLocally(result.payload));
    setStatus('Наряд отозван из работы');
  }

  /** Maps WorkOrderTemplateLine → WorkOrderWorkLine. nomenclatureId/serviceId are
   * optional, lines may also carry productNumber/engineId/engineNumber/engineBrandId/
   * engineBrandName. */
  function buildLinesFromWorkOrderTemplate(template: WorkOrderTemplateLine[]): WorkOrderWorkLine[] {
    // Строки шаблона наследуют двигатель ШАПКИ, если своего не несут (обычный случай —
    // шаблон универсальный): без engineId normalizeWorkOrderLine стрипает номер/марку при
    // первом же recalc, и наряд остаётся без двигателя в строках — отсюда пустые реквизиты
    // в печати/отчёте и гейт «Выберите двигатель» при выбранном двигателе. Тот же штамп, что
    // у «Добавить работу» (addFreeWorkLine) и «Заполнить из спецификации». Только Assembly:
    // у ремонтного наряда двигателя в шапке нет — поведение не меняется.
    const headerEngineId =
      payload && payload.workOrderKind === WorkOrderKind.Assembly ? resolveAssemblyEngineId(payload) : null;
    const headerEngine = headerEngineId ? engines.find((e) => e.id === headerEngineId) ?? null : null;
    return template.map((row, idx) => {
      const svc = row.serviceId ? serviceById.get(row.serviceId) ?? null : null;
      const partId = row.nomenclatureId ?? null;
      const partName = partId ? parts.find((p) => p.id === partId)?.name ?? '' : '';
      const qty = row.defaultQty ?? 0;
      const line: WorkOrderWorkLine = {
        lineNo: idx + 1,
        serviceId: svc?.id ?? null,
        serviceName: svc?.name ?? row.serviceName ?? '',
        unit: svc?.unit || row.unit || '',
        qty,
        priceRub: svc?.priceRub ?? 0,
        amountRub: 0,
      };
      if (partId) {
        line.partId = partId;
        if (partName) line.partName = partName;
      }
      if (row.productNumber) line.productNumber = row.productNumber;
      // Двигатель — целиком из строки шаблона либо целиком из шапки: поля описывают ОДИН
      // двигатель, смешивать номер одного с id другого нельзя.
      if (row.engineId) {
        line.engineId = row.engineId;
        if (row.engineNumber) line.engineNumber = row.engineNumber;
        if (row.engineBrandId) line.engineBrandId = row.engineBrandId;
        if (row.engineBrandName) line.engineBrandName = row.engineBrandName;
      } else if (headerEngine) {
        line.engineId = headerEngine.id;
        if (headerEngine.engineNumber) line.engineNumber = headerEngine.engineNumber;
        if (headerEngine.engineInternalNumber) line.engineInternalNumber = headerEngine.engineInternalNumber;
        if (headerEngine.engineBrandId) line.engineBrandId = headerEngine.engineBrandId;
        if (headerEngine.engineBrandName) line.engineBrandName = headerEngine.engineBrandName;
      } else {
        if (row.engineNumber) line.engineNumber = row.engineNumber;
        if (row.engineBrandId) line.engineBrandId = row.engineBrandId;
        if (row.engineBrandName) line.engineBrandName = row.engineBrandName;
      }
      return line;
    });
  }

  /** Apply a universal work-order template to the open card. Confirms replace when the
   * card already has freeWorks rows. payloadOverrides are merged into payload via spread. */
  async function applyWorkOrderTemplate(templateId: string): Promise<void> {
    if (!payload) return;
    if (workOrderTemplateBusy) return;
    setWorkOrderTemplateBusy(true);
    try {
      const r = await window.matrica.workOrderTemplates.get(templateId);
      if (!r?.ok) {
        setStatus(`Не удалось загрузить шаблон: ${r?.error ?? 'unknown'}`);
        return;
      }
      const tmpl = r.template;
      if (tmpl.workOrderKind !== payload.workOrderKind) {
        setStatus('Шаблон относится к другому типу наряда — нельзя применить.');
        return;
      }
      if (payload.freeWorks.length > 0) {
        const ok = await confirm({
          title: 'Применить шаблон?',
          detail: `В наряде уже есть ${payload.freeWorks.length} строк. Применение заменит их строками из шаблона «${tmpl.name}». Продолжить?`,
          confirmLabel: 'Применить',
          cancelLabel: 'Отмена',
          confirmTone: 'warn',
        });
        if (!ok) return;
      }
      const newLines = buildLinesFromWorkOrderTemplate(tmpl.lines);
      // Race guard: справочник parts может ещё не загрузиться к моменту применения —
      // тогда partName/partArticle пустые (в печати «—»). Сначала берём из уже загруженного
      // справочника (обычно он на месте), и лишь остаток дочитываем по id — по одному запросу
      // на строку, поэтому список сюда должен доходить как можно короче.
      const partsById = new Map(parts.map((p) => [p.id, p]));
      for (const line of newLines) {
        if (!line.partId || String(line.partName ?? '').trim()) continue;
        const known = partsById.get(String(line.partId));
        if (!known) continue;
        line.partName = known.name;
        if (known.article && !String(line.partArticle ?? '').trim()) line.partArticle = known.article;
      }
      await Promise.all(
        newLines
          .filter((line) => line.partId && !String(line.partName ?? '').trim())
          .map(async (line) => {
            const r = await window.matrica.warehouse.nomenclatureList({ id: line.partId as string, limit: 1 }).catch(() => null);
            const row = r && r.ok ? r.rows[0] : undefined;
            if (!row) return;
            if (row.name) line.partName = String(row.name);
            const article = String((row as Record<string, unknown>).code ?? '').trim();
            if (article && !String(line.partArticle ?? '').trim()) line.partArticle = article;
          }),
      );
      const overrides = (tmpl.payloadOverrides ?? {}) as Partial<WorkOrderPayload>;
      // Цех из шаблона («где взять деталь») → склад-источник каждой строки: резолвим
      // цех в его warehouse_location (склад цеха) и проставляем в sourceWarehouseId.
      // Дальше склад правится в каждой строке как обычно.
      const templateWorkshopId = String((overrides.workshopId ?? payload.workshopId) ?? '').trim();
      if (templateWorkshopId) {
        const workshop = workshops.find((w) => w.id === templateWorkshopId);
        const location = warehouseLocations.find(
          (w) =>
            (w.workshopId && w.workshopId === templateWorkshopId) ||
            (workshop != null && w.type === 'workshop' && w.code === `workshop_${workshop.code}`),
        );
        if (location) {
          for (const line of newLines) line.sourceWarehouseId = location.id;
        }
      }
      const next = { ...payload, ...overrides, freeWorks: newLines } as WorkOrderPayload;
      patch(next);
      setAppliedHiddenFields(new Set(tmpl.hiddenFields));
      setTemplateWithoutSignatures(
        hasConfiguredWorkOrderSignatures(next.signatureBlocks) ? null : { id: tmpl.id, name: tmpl.name },
      );
      const hidNote = tmpl.hiddenFields.length > 0 ? `, скрыто полей: ${tmpl.hiddenFields.length}` : '';
      setStatus(`Применён шаблон «${tmpl.name}»: ${newLines.length} строк${hidNote}.`);
    } finally {
      setWorkOrderTemplateBusy(false);
    }
  }

  /**
   * Сменить двигатель, оставив работы и комплектовку как есть (ручное отклонение от BOM).
   * Общий хвост всех ветвей, где комплектовку из BOM подтянуть нельзя или оператор от неё
   * отказался: смена двигателя не заложник комплектовки (#411).
   */
  function applyEngineKeepingRows(basePayload: WorkOrderPayload, engineId: string, engineBrandId: string | null): void {
    const engine = engines.find((item) => item.id === engineId);
    const brandId = (engineBrandId ?? engine?.engineBrandId ?? '') || '';
    const stamp = (line: WorkOrderWorkLine): WorkOrderWorkLine => ({
      ...line,
      engineId,
      engineNumber: engine?.engineNumber ?? '',
      engineInternalNumber: engine?.engineInternalNumber ?? '',
      ...(brandId ? { engineBrandId: brandId } : {}),
      engineBrandName: engine?.engineBrandName ?? '',
    });
    const kept: WorkOrderPayload = {
      ...basePayload,
      assemblyEngineId: engineId,
      freeWorks: basePayload.freeWorks.map(stamp),
      assemblyManualDeviation: true,
    };
    delete kept.assemblyBomSnapshot;
    delete kept.assemblyMaterialHash;
    patch(kept);
  }

  async function applyAssemblyPlan(
    basePayload: WorkOrderPayload,
    engineId: string,
    options: { bomId?: string; forceReplace?: boolean } = {},
  ): Promise<void> {
    if (assemblyFillBusy) return;
    setAssemblyFillBusy(true);
    try {
      const result = await window.matrica.warehouse.assemblyPlanResolve({
        engineId,
        ...(options.bomId ? { bomId: options.bomId } : {}),
      });
      if (!result.ok) {
        if (result.candidates?.length) {
          // Раньше ветка молча выходила «двигатель сменится после выбора BOM»: пикер шапки
          // контролируется payload'ом, поэтому он отщёлкивал назад на прежний двигатель, и
          // оператор видел ровно «двигатель не меняется» — единственной подсказкой был
          // маленький select рядом с полем. Меняем двигатель сразу, спецификация — отдельный
          // необязательный шаг (тот же принцип, что и ветка без BOM ниже).
          setAssemblyBomCandidates(result.candidates);
          setAssemblyPendingEngineId(engineId);
          applyEngineKeepingRows(basePayload, engineId, result.engineBrandId ?? null);
          setStatus(`${result.error}. Двигатель изменён, работы и комплектовка прежние — выберите спецификацию, чтобы подтянуть их из BOM.`);
          return;
        }
        // BOM для марки не настроена (или профиль неполный) — раньше это молча блокировало
        // САМУ смену двигателя (перебивка номера была невозможна, пока кто-то не заведёт
        // спецификацию). Смена двигателя не должна быть заложником комплектовки: предлагаем
        // тот же путь «ручное отклонение от BOM», что и при отказе от замены строк.
        setAssemblyBomCandidates([]);
        setAssemblyPendingEngineId(null);
        const manual = await confirm({
          title: 'Сменить двигатель без BOM?',
          detail: `${result.error}. Двигатель изменится, работы и комплектовка останутся прежними — в наряде будет зафиксировано ручное отклонение от BOM.`,
          confirmLabel: 'Сменить двигатель',
          cancelLabel: 'Отмена',
          confirmTone: 'warn',
        });
        if (!manual) {
          setStatus(result.error);
          return;
        }
        applyEngineKeepingRows(basePayload, engineId, result.engineBrandId ?? null);
        setStatus('Двигатель изменён без BOM; содержимое наряда сохранено как ручное отклонение.');
        return;
      }
      setAssemblyBomCandidates([]);
      setAssemblyPendingEngineId(null);
      const previousEngineId = resolveAssemblyEngineId(basePayload);
      if (
        previousEngineId === engineId &&
        basePayload.assemblyBomSnapshot?.bomId === result.snapshot.bomId &&
        basePayload.assemblyBomSnapshot?.bomVersion === result.snapshot.bomVersion
      ) {
        return;
      }
      const hasRows = basePayload.freeWorks.length > 0 || (basePayload.consumedLines?.length ?? 0) > 0;
      let replace = options.forceReplace === true || !hasRows;
      if (hasRows && !options.forceReplace) {
        replace = await confirm({
          title: 'Заменить работы и комплектовку?',
          detail: `Для выбранного двигателя настроена BOM «${result.snapshot.bomName}». Текущие строки будут заменены снимком версии ${result.snapshot.bomVersion}.`,
          confirmLabel: 'Заменить',
          cancelLabel: 'Другой вариант',
          confirmTone: 'warn',
        });
        if (!replace) {
          const keep = await confirm({
            title: 'Оставить текущие строки?',
            detail: 'Двигатель изменится, но работы и комплектовка останутся прежними. В наряде будет зафиксировано ручное отклонение от BOM.',
            confirmLabel: 'Оставить строки',
            cancelLabel: 'Отмена',
            confirmTone: 'warn',
          });
          if (!keep) return;
          applyEngineKeepingRows(basePayload, engineId, result.engineBrandId);
          setStatus('Двигатель изменён; текущее содержимое сохранено как ручное отклонение от BOM.');
          return;
        }
      }
      const engine = engines.find((item) => item.id === engineId);
      const works = result.snapshot.works.map((line) => ({
        ...line,
        engineId,
        engineNumber: engine?.engineNumber ?? '',
        engineInternalNumber: engine?.engineInternalNumber ?? '',
        engineBrandId: result.engineBrandId,
        engineBrandName: engine?.engineBrandName ?? '',
      }));
      const next: WorkOrderPayload = {
        ...basePayload,
        assemblyEngineId: engineId,
        assemblyVariantGroup: result.snapshot.variantKey,
        assemblyBomSnapshot: result.snapshot,
        assemblyMaterialHash: result.materialHash,
        assemblyPayloadRevision: (basePayload.assemblyPayloadRevision ?? 0) + 1,
        freeWorks: works,
        consumedLines: result.snapshot.materials.map((line) => ({
          lineNo: line.lineNo,
          nomenclatureId: line.nomenclatureId,
          qty: line.qty,
          sourceWarehouseId: line.sourceWarehouseId,
        })),
      };
      delete next.assemblyManualDeviation;
      const profile = result.snapshot.executionProfile;
      if (profile?.workshopId) next.workshopId = profile.workshopId;
      if (profile?.signatureBlocks) next.signatureBlocks = profile.signatureBlocks;
      if (profile?.printSettings) next.printSettings = profile.printSettings as WorkOrderPrintSettings;
      patch(next);
      setAppliedHiddenFields(new Set(profile?.hiddenFields ?? []));
      setStatus(`Применена BOM «${result.snapshot.bomName}» v${result.snapshot.bomVersion}: материалов ${result.snapshot.materials.length}, работ ${works.length}.`);
    } finally {
      setAssemblyFillBusy(false);
    }
  }

  async function fillAssemblyFromBrandSpec(): Promise<void> {
    if (!payload || payload.workOrderKind !== WorkOrderKind.Assembly) return;
    const engineId = resolveAssemblyEngineId(payload);
    if (!engineId) {
      setStatus('Сначала выберите двигатель сборки.');
      return;
    }
    await applyAssemblyPlan(payload, engineId, { forceReplace: true });
  }

  useEffect(() => {
    if (!props.initialPayload || !payload || payload.workOrderKind !== WorkOrderKind.Assembly) return;
    const engineId = resolveAssemblyEngineId(payload);
    if (!engineId || payload.assemblyBomSnapshot || payload.freeWorks.length > 0 || (payload.consumedLines?.length ?? 0) > 0) return;
    const key = `${props.id}:${engineId}`;
    if (assemblyInitialAutoFillRef.current === key) return;
    assemblyInitialAutoFillRef.current = key;
    void applyAssemblyPlan(payload, engineId);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one-shot auto-fill guarded by assemblyInitialAutoFillRef; applyAssemblyPlan is a large body helper recreated each render, so listing it would re-run the effect every render (and wrapping it would cascade through confirm/patch/engines)
  }, [payload, props.id, props.initialPayload]);

  function findExistingServiceByLabel(label: string, partId: string | null): ServiceInfo | null {
    const key = normalizeLookupValue(label);
    if (!key) return null;
    const exact = services.find((service) => normalizeLookupValue(service.name) === key);
    if (!exact) return null;
    if (!partId) return exact;
    if (exact.partIds.length === 0 || exact.partIds.includes(partId)) return exact;
    return exact;
  }

  function applyServiceSnapshotToLines(lines: WorkOrderWorkLine[], idx: number, serviceId: string | null): WorkOrderWorkLine[] {
    if (!serviceId) {
      return lines.map((line, lineIdx) =>
        lineIdx === idx ? { ...line, serviceId: null, serviceName: '', unit: '', priceRub: 0, amountRub: 0 } : line,
      );
    }
    const service = serviceById.get(serviceId);
    if (!service) return lines;
    return lines.map((line, lineIdx) =>
      lineIdx === idx
        ? {
            ...line,
            serviceId: service.id,
            serviceName: service.name,
            unit: service.unit,
            priceRub: service.priceRub,
          }
        : line,
    );
  }

  // Цена в строке — снимок на момент добавления работы: старые наряды обязаны
  // остаться со старыми ценами, поэтому подтягивание идёт только по кнопке.
  async function refreshLinePrices() {
    if (!payload) return;
    setPricesBusy(true);
    try {
      const refs = await getWorkOrderRefs({ force: true });
      setServices(refs.services);
      const freshById = new Map(refs.services.map((service) => [service.id, service]));
      let changed = 0;
      const freeWorks = payload.freeWorks.map((line) => {
        const service = line.serviceId ? freshById.get(line.serviceId) : null;
        if (!service || service.priceRub === line.priceRub) return line;
        changed += 1;
        return { ...line, priceRub: service.priceRub };
      });
      if (changed > 0) patch({ ...payload, freeWorks });
      setStatus(changed > 0 ? `Цены обновлены: строк ${changed}` : 'Цены уже совпадают со справочником');
    } catch (e) {
      setStatus(`Не удалось обновить цены: ${String(e)}`);
    } finally {
      setPricesBusy(false);
    }
  }

  async function createServiceFromWorkOrder(
    label: string,
    partId: string | null,
    opts?: { engineBrandId?: string | null },
  ): Promise<string | null> {
    if (!props.canEditMasterData) return null;
    const clean = label.trim();
    if (!clean) return null;
    const existing = findExistingServiceByLabel(clean, partId);
    if (existing?.id) {
      setStatus(`Использована существующая услуга: ${existing.name}`);
      return existing.id;
    }
    const types = await window.matrica.admin.entityTypes.list().catch(() => [] as any[]);
    const serviceType = (types as any[]).find((x) => String(x.code) === 'service');
    if (!serviceType?.id) {
      setStatus('Справочник услуг не найден');
      return null;
    }
    const created = await window.matrica.admin.entities.create(String(serviceType.id));
    if (!created?.ok || !created?.id) {
      const err = !created?.ok && created && 'error' in created ? (created as { error: string }).error : 'unknown';
      setStatus(`Ошибка создания услуги: ${err}`);
      return null;
    }
    await window.matrica.admin.entities.setAttr(created.id, 'name', clean);
    await window.matrica.admin.entities.setAttr(created.id, 'unit', 'шт');
    await window.matrica.admin.entities.setAttr(created.id, 'price', 0);
    if (partId) {
      await window.matrica.admin.entities.setAttr(created.id, 'part_ids', [partId]);
    }
    /** Если строка наряда привязана к двигателю — сразу проставляем марку, чтобы новая услуга
     *  попала в отфильтрованный список без необходимости открывать карточку. */
    const brandId = opts?.engineBrandId ? String(opts.engineBrandId).trim() : '';
    if (brandId) {
      await window.matrica.admin.entities.setAttr(created.id, 'engine_brand_ids', [brandId]);
    }
    return created.id;
  }

  async function quickCreateServiceFromWorkOrder(
    request: QuickCreateRequest,
    engineBrandId: string | null,
  ): Promise<QuickCreateResult | null> {
    const clean = request.label.trim();
    const types = await window.matrica.admin.entityTypes.list().catch(() => [] as any[]);
    const serviceType = (types as any[]).find((entry) => String(entry.code) === 'service');
    if (!serviceType?.id) throw new Error('Справочник услуг не найден');
    const duplicates = await window.matrica.admin.entities.findDuplicates({
      entityTypeId: String(serviceType.id),
      query: { name: clean },
    });
    const exactDuplicates = (duplicates ?? []).filter(
      (candidate) => normalizeLookupText(String(candidate.displayName ?? '')) === normalizeLookupText(clean),
    );
    if (exactDuplicates.length > 0) {
      const choice = await pickChoice({
        title: 'Такая услуга уже существует',
        detail: 'Выберите существующую запись. Дубликат создан не будет.',
        choices: exactDuplicates.slice(0, 5).map((candidate) => ({ id: candidate.id, label: candidate.displayName })),
      });
      const selected = exactDuplicates.find((candidate) => candidate.id === choice);
      return selected ? { id: selected.id, label: selected.displayName, existing: true } : null;
    }

    const id = await createServiceFromWorkOrder(clean, null, { engineBrandId });
    if (!id) return null;
    const unit = String(request.fields?.unit ?? 'шт').trim() || 'шт';
    const price = Math.max(0, Number(request.fields?.price ?? 0) || 0);
    await window.matrica.admin.entities.setAttr(id, 'unit', unit);
    await window.matrica.admin.entities.setAttr(id, 'price', price);
    await loadRefs();
    return { id, label: clean, existing: false };
  }

  // БРИГАДА НАРЯДА — по общему киту (промт КАРМАНА #67): ручка «⠿» с перетаскиванием
  // и стрелками вместо кнопок ↑/↓.
  const crewReorder = useListReorder({
    rows: payload?.crew ?? [],
    canReorder: canEditNow,
    onReorder: (rows) => {
      if (!payload) return;
      patch({ ...payload, crew: rows });
    },
  });

  // СВОБОДНЫЕ СТРОКИ РАБОТ НАРЯДА — по общему киту (промт КАРМАНА #67). Номера строк
  // (lineNo) следуют за порядком — иначе печать бланка покажет старый порядок.
  const freeWorksReorder = useListReorder({
    rows: payload?.freeWorks ?? [],
    canReorder: canEditNow,
    onReorder: (rows) => {
      if (!payload) return;
      patch({
        ...payload,
        freeWorks: rows.map((line, idx) => ({ ...line, lineNo: idx + 1 })),
      });
    },
  });

  /**
   * Колонки дат в таблице «Виды работ» — только в режиме «ежедневно». В режиме
   * «период» дат у отдельных работ нет, и колонки были бы пустыми шумом.
   */
  const showWorkDates = payload?.workDateMode === 'daily';
  const showWorkAssignee = payload?.workDateMode === 'daily' && (payload?.crew.length ?? 0) > 1;

  function addFreeWorkLine() {
    if (!payload) return;
    // Assembly: новая строка наследует двигатель из шапки (единый двигатель наряда).
    const headerEngineId = payload.workOrderKind === WorkOrderKind.Assembly ? resolveAssemblyEngineId(payload) : null;
    const headerEngine = headerEngineId ? engines.find((e) => e.id === headerEngineId) ?? null : null;
    patch({
      ...payload,
      freeWorks: [...payload.freeWorks, { lineNo: payload.freeWorks.length + 1, serviceId: null, serviceName: '', unit: 'шт', qty: 1, priceRub: 0, amountRub: 0, productNumber: '', engineId: headerEngineId, engineNumber: headerEngine?.engineNumber || '', engineInternalNumber: headerEngine?.engineInternalNumber || '', engineBrandId: headerEngine?.engineBrandId ?? null, engineBrandName: headerEngine?.engineBrandName ?? '', partId: null, partName: '' }],
    });
  }

  function setSignatureSlots(blockId: string, slots: WorkOrderSignatureSlot[]) {
    if (!payload) return;
    // Стрипаем и legacy-id блока, чтобы материализация заменяла старую запись, а не дублировала.
    const aliases = workOrderSignatureBlockAliases(blockId);
    const others = (payload.signatureBlocks ?? []).filter((b) => !aliases.includes(b.blockId));
    const next: WorkOrderSignatureBlockSelection[] = slots.length ? [...others, { blockId, slots }] : others;
    patch({ ...payload, signatureBlocks: next });
    if (hasConfiguredWorkOrderSignatures(next)) setTemplateWithoutSignatures(null);
  }

  /**
   * Подписи наряда в виде, пригодном для шаблона: берём то, что оператор ВИДИТ на
   * вкладке, включая роли по умолчанию, которых в payload ещё нет (пока их не трогали,
   * они существуют только как defaultCaptions). Иначе «сохранить подписи в шаблон» на
   * нетронутом наряде уносило бы пустой список. Пустые строки (без роли и сотрудника)
   * в шаблон не кладём — это заготовки под ручное заполнение.
   */
  function signatureBlocksForTemplate(): WorkOrderSignatureBlockSelection[] {
    if (!payload) return [];
    const out: WorkOrderSignatureBlockSelection[] = [];
    for (const block of getWorkOrderSignatureBlocks(payload.workOrderKind)) {
      const slots = resolveWorkOrderSignatureSlots(block, payload.signatureBlocks).filter(
        (s) => String(s.caption ?? '').trim() || String(s.employeeId ?? '').trim(),
      );
      if (slots.length) out.push({ blockId: block.id, slots });
    }
    return out;
  }

  /** Подразделение подписанта для печати: цех (по workshop_id) если задан, иначе подразделение. */
  function resolveEmployeeUnit(employee: EmployeeInfo | undefined): string {
    if (!employee) return '';
    const wsId = String(employee.workshopId ?? '').trim();
    if (wsId) {
      const ws = workshops.find((w) => w.id === wsId);
      if (ws?.name) return ws.name;
    }
    return String(employee.departmentName ?? '').trim();
  }

  function resolvePartArticle(line: WorkOrderWorkLine): string {
    const stored = String(line.partArticle ?? '').trim();
    if (stored) return stored;
    const partId = String(line.partId ?? '').trim();
    if (!partId) return '';
    return parts.find((p) => p.id === partId)?.article ?? '';
  }

  /** Зависимости печатной формы — то, что раньше было замыканием buildPrintModel. */
  function printDeps(): WoPrintDeps {
    return {
      employees,
      engines,
      parts,
      workshops,
      warehouseLocations,
      engineContractInfo,
      hiddenFields: appliedHiddenFields,
    };
  }

  function buildPrintModel(current: WorkOrderPayload, settings: WorkOrderPrintSettings) {
    return buildWorkOrderPrintModel(current, settings, printDeps());
  }

  function printWorkOrderCard(current: WorkOrderPayload, settings: WorkOrderPrintSettings) {
    openPrintPreview(buildPrintModel(current, settings));
  }

  /**
   * Выгрузка формы наряда в Word: уходят те же секции, что и в печать, поэтому файл повторяет
   * лист. Собирает файл main-процесс (там `docx`), он же ведёт «Сохранить как» и обратную связь.
   */
  async function exportWorkOrderCard(current: WorkOrderPayload, settings: WorkOrderPrintSettings) {
    const model = buildPrintModel(current, settings);
    const number = String(current.workOrderNumber ?? '').trim();
    await window.matrica.exports.card({
      title: model.title,
      fileBaseName: number ? `Наряд №${number}` : model.title,
      sections: model.sections.map((s) => ({
        id: s.id,
        title: s.title,
        html: s.html,
        ...(s.hideTitle ? { hideTitle: true } : {}),
      })),
    });
  }

  /**
   * Письмо с нарядом: форма, текст и вложение — из `buildPrintModel`, того же источника, что
   * у печати и Word. Печать описывает лист один раз; письмо не заводит второй сборщик.
   */
  function mailWorkOrderCard(current: WorkOrderPayload, settings: WorkOrderPrintSettings) {
    const model = buildPrintModel(current, settings);
    const number = String(current.workOrderNumber ?? '').trim();
    setMailPayload({
      title: model.title,
      summary: [model.title, ...(number ? [`Наряд №${number}`] : [])],
      body: printSectionsToText(model.sections),
      spec: {
        title: model.title,
        fileBaseName: number ? `Наряд №${number}` : model.title,
        sections: model.sections.map((s) => ({
          id: s.id,
          title: s.title,
          html: s.html,
          ...(s.hideTitle ? { hideTitle: true } : {}),
        })),
      },
    });
  }

  if (loading) return <div style={{ color: 'var(--muted)' }}>Загрузка…</div>;
  if (!payload) return <div style={{ color: 'var(--danger)' }}>{status || 'Карточка наряда недоступна'}</div>;

  const amountInputStyle: React.CSSProperties = { textAlign: 'right' };
  const rightCellStyle: React.CSSProperties = { textAlign: 'right', whiteSpace: 'nowrap' };

  const cardActionBar = (
    <CardActionBar
      canEdit={canEditNow}
      cardLabel="Наряд"
      // Нейросеть в разделе (промт КАРМАНА #176, разрез 4): кнопка в шапке карточки,
      // рядом с прочими действиями карточки.
      extraActionsLeft={<AiSectionButton section="work_orders" />}
      deleteLabel="Удалить наряд"
      deleteConfirmDetail={
        payload
          ? `Будет удалён наряд №${String(payload.workOrderNumber ?? '—')} от ${formatMoscowDate(payload.orderDate)}. Действие обычно нельзя отменить.`
          : undefined
      }
      actions={buildCardActions({
        kind: 'work_order',
        canEdit: canEditNow,
        labels: { delete: 'Удалить наряд' },
        handlers: {
          copy_to_new: () => {
            void (async () => {
              if (!payload) return;
              await copyToNewWorkOrder(payload);
            })();
          },
          save: () => {
            void (async () => {
              if (payload && canEditNow) await flushSave(payload);
              dirtyRef.current = false;
            })();
          },
          save_and_close: () => {
            void (async () => {
              // Закрываем карточку ТОЛЬКО после успешного сохранения: иначе неуспех
              // тихо уносит правки оператора (жалоба владельца 01.11.2026).
              if (!payload || !canEditNow) {
                props.onClose();
                return;
              }
              const ok = await flushSave(payload);
              if (!ok) return;
              dirtyRef.current = false;
              props.onClose();
            })();
          },
          save_as_draft: () => {
            void (async () => {
              if (!payload || !canEditNow) return;
              // Park as an explicit draft — no commit to operations (no row / number for a new order).
              // Cancel the pending autosave so it can't re-stamp the draft back to «recovery».
              if (draftTimerRef.current != null) {
                window.clearTimeout(draftTimerRef.current);
                draftTimerRef.current = null;
              }
              const ok = await saveDraftNow(payload, 'explicit');
              if (!ok) {
                setStatus('Не удалось сохранить черновик');
                return;
              }
              dirtyRef.current = false;
              setStatus('Сохранено как черновик');
              props.onClose();
            })();
          },
          print: () => setPrintDialogOpen(true),
          close: () => props.requestClose?.(),
          delete: Number(payload?.workOrderNumber) > 0
              ? () => {
                  void (async () => {
                    const r = await window.matrica.workOrders.delete(props.id);
                    if (!r.ok) {
                      setStatus(`Ошибка удаления: ${r.error}`);
                      return;
                    }
                    props.onClose();
                  })();
                }
              : undefined,
        },
      })}
    />
  );

  const crewSection = (
    <SectionCard className="entity-card-span-full">
      <ListCount total={payload.crew.length} shown={payload.crew.length} />
      {/* Граница списка: перетаскивание считает строки ТОЛЬКО бригады. */}
      <div className="list-table-wrap list-table-wrap--single" ref={crewReorder.scopeRef}>
        <table className="list-table list-table--single-mode work-order-table" style={{ width: '100%' }}>
          <colgroup>
            <col />
            <col />
            <col style={{ width: '12%' }} />
            <col style={{ width: '18%' }} />
            <col style={{ width: '12%' }} />
            {canEditNow ? <col style={{ width: '18%' }} /> : null}
          </colgroup>
          <thead>
            <tr>
              <RowNumberHeaderCell />
              <th style={{ textAlign: 'left' }} data-col-kind="name">Сотрудник</th>
              <th style={{ textAlign: 'right' }} data-col-kind="num" title="КТУ">КТУ</th>
              <th style={{ textAlign: 'right' }} data-col-kind="num" title="Начислено">Начислено</th>
              <th style={{ textAlign: 'right' }} data-col-kind="flag" title="Заморозить">Заморозить</th>
              {canEditNow && <th style={{ textAlign: 'center' }}>Действия</th>}
            </tr>
          </thead>
          <tbody>
            {payload.crew.map((member, idx) => (
              <tr
                key={`crew-${idx}-${member.employeeId}`}
                // Маркер строки для кита перестановки (промт КАРМАНА #67).
                data-list-row="true"
                data-list-row-key={crewReorder.keys[idx] ?? ''}
                style={crewReorder.rowStyle(crewReorder.keys[idx] ?? '')}
                onDragOver={crewReorder.onDragOver}
                onDrop={crewReorder.onDrop}
              >
                <RowNumberCell n={idx + 1} />
                <td data-col-kind="name">
                  <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 8, alignItems: 'start' }}>
                    <EntityReferenceField
                      target="employee"
                      targetLabel="Сотрудник"
                      value={member.employeeId || null}
                      options={employeeOptions}
                      disabled={!canEditNow}
                      optionsReady={!loading}
                      rankKey="employee:work-order-crew"
                      {...(props.onOpenEmployee ? { onOpen: props.onOpenEmployee } : {})}
                      onChange={(next) => {
                        const employee = employees.find((x) => x.id === next);
                        const crew = payload.crew.map((c, i) =>
                          i === idx ? { ...c, employeeId: employee?.id || '', employeeName: employee?.displayName || '' } : c,
                        );
                        patch({ ...payload, crew });
                      }}
                      placeholder="Выберите сотрудника"
                    />
                  </div>
                </td>
                <td data-col-kind="num" style={rightCellStyle}>
                  <Input
                    type="number"
                    min={0.01}
                    step="any"
                    value={String(member.ktu ?? 1)}
                    style={amountInputStyle}
                    disabled={!canEditNow}
                    onChange={(e) => {
                      const crew = payload.crew.map((c, i) => (i === idx ? { ...c, ktu: Math.max(0.01, safeNum(e.target.value, 1)) } : c));
                      patch({ ...payload, crew });
                    }}
                  />
                </td>
                <td data-col-kind="num" style={rightCellStyle}>
                  <div style={{ display: 'grid', gap: 6 }}>
                    <Input
                      type="number"
                      step="any"
                      min={0}
                      value={String(member.payoutFrozen ? member.manualPayoutRub ?? member.payoutRub ?? 0 : member.payoutRub ?? 0)}
                      style={amountInputStyle}
                      disabled={!canEditNow || !member.payoutFrozen}
                      onChange={(e) => {
                        const crew = payload.crew.map((c, i) =>
                          i === idx
                            ? {
                                ...c,
                                manualPayoutRub: Math.max(0, safeNum(e.target.value, 0)),
                              }
                            : c,
                        );
                        patch({ ...payload, crew });
                      }}
                    />
                  </div>
                </td>
                <td data-col-kind="flag" style={rightCellStyle}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6, width: '100%', cursor: canEditNow ? 'pointer' : 'default' }}>
                    <input
                      type="checkbox"
                      disabled={!canEditNow}
                      checked={Boolean(member.payoutFrozen)}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        const crew = payload.crew.map((c, i) =>
                          i === idx
                            ? {
                                ...c,
                                payoutFrozen: checked,
                                ...(checked ? { manualPayoutRub: Math.max(0, safeNum(c.manualPayoutRub ?? c.payoutRub, 0)) } : {}),
                              }
                            : c,
                        );
                        patch({ ...payload, crew });
                      }}
                    />
                    <span>{member.payoutFrozen ? 'Да' : 'Нет'}</span>
                  </label>
                </td>
                {canEditNow && (
                  <td style={{ textAlign: 'center' }}>
                    <div style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                      <ListReorderHandle
                        {...crewReorder.handleProps(crewReorder.keys[idx] ?? '', {
                          label: `сотрудник ${idx + 1}`,
                        })}
                      />
                      <Button
                        variant="ghost"
                        style={{ color: 'var(--danger)' }}
                        onClick={() => {
                          void (async () => {
                            const ok = await confirm({
                              detail: `Убрать из бригады наряда №${String(payload.workOrderNumber ?? '—')} сотрудника «${String(member.employeeName || '').trim() || `строка ${idx + 1}`}»?`,
                            });
                            if (!ok) return;
                            patch({ ...payload, crew: payload.crew.filter((_, i) => i !== idx) });
                          })();
                        }}
                      >
                        Удалить
                      </Button>
                    </div>
                  </td>
                )}
              </tr>
            ))}
            {payload.crew.length === 0 && (
              <tr>
                <td colSpan={canEditNow ? 6 : 5} style={{ color: 'var(--muted)' }}>
                  Состав бригады пуст
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        {canEditNow && (
          <Button variant="ghost" onClick={() => patch({ ...payload, crew: [...payload.crew, { employeeId: '', employeeName: '', ktu: 1, payoutFrozen: false }] })}>
            + Добавить сотрудника
          </Button>
        )}
      </div>
    </SectionCard>
  );

  // У обычного/ремонтного наряда блоки «Выдача» и «Завершение» держатся только ради
  // старых подписанных нарядов: без слотов они рисовались двумя пустыми рамками, и
  // вкладка выглядела пустой. Показываем блок, если в нём есть что показать; если пусто
  // везде — оставляем первый, иначе некуда нажать «Добавить подписанта».
  const allSignatureBlocks = payload ? getWorkOrderSignatureBlocks(payload.workOrderKind) : [];
  const filledSignatureBlocks = allSignatureBlocks.filter(
    (block) => resolveWorkOrderSignatureSlots(block, payload?.signatureBlocks).length > 0,
  );
  const signatureBlocksToShow = filledSignatureBlocks.length
    ? filledSignatureBlocks
    : allSignatureBlocks.slice(0, 1);
  const crewSignatureNames = (payload?.crew ?? [])
    .map((member) => {
      const employee = employees.find((e) => e.id === String(member.employeeId ?? '').trim());
      return String(employee?.displayName ?? member.employeeName ?? '').trim();
    })
    .filter(Boolean);

  const signaturesSection = (
    <SectionCard className="entity-card-span-full">
      {/* Вкладка целиком про подписи — сворачивать нечего, а свёрнутая секция
          размонтирует содержимое, и вкладка выглядит пустой. */}
      <div style={{ display: 'grid', gap: 16 }}>
        <div style={{ fontWeight: 700 }}>Подписи</div>
        {isWorkOrderTemplateKind(payload.workOrderKind) ? (
          <div style={{ display: 'grid', gap: 8, padding: 10, border: '1px solid var(--border)', borderRadius: 8 }}>
            <div style={{ fontWeight: 600 }}>Применить подписи и настройки из шаблона наряда</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <select
                value={selectedWorkOrderTemplateId}
                disabled={availableWorkOrderTemplates.length === 0 || workOrderTemplateBusy}
                onChange={(e) => {
                  setSelectedWorkOrderTemplateId(e.target.value);
                  setTemplateWithoutSignatures(null);
                }}
                style={{ minWidth: 240, padding: '4px 6px' }}
                title="Шаблон для текущего типа наряда"
              >
                <option value="">
                  {availableWorkOrderTemplates.length === 0 ? '— нет шаблонов —' : '— выберите шаблон —'}
                </option>
                {availableWorkOrderTemplates.map((template) => (
                  <option key={template.id} value={template.id}>
                    {template.name} ({template.lineCount} строк)
                  </option>
                ))}
              </select>
              <Button
                disabled={!canEditNow || !selectedWorkOrderTemplateId || workOrderTemplateBusy}
                onClick={() => void applyWorkOrderTemplate(selectedWorkOrderTemplateId)}
              >
                {workOrderTemplateBusy ? 'Применение…' : 'Применить шаблон наряда'}
              </Button>
            </div>
            {templateWithoutSignatures ? (
              <div style={{ padding: '8px 10px', borderRadius: 6, background: 'var(--warning-bg, #fff7ed)', color: 'var(--text)' }}>
                В шаблоне «{templateWithoutSignatures.name}» подписи не определены. Добавьте подписантов в настройках этого шаблона.
                {props.canEditWorkOrderTemplates ? (
                  <>{' '}<Button
                    variant="ghost"
                    onClick={() =>
                      setWorkOrderTemplateEditor({
                        templateId: templateWithoutSignatures.id,
                        defaultKind: payload.workOrderKind as WorkOrderKind,
                      })
                    }
                  >
                    Открыть шаблон
                  </Button></>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
        {/* Собранный здесь набор подписей — это и есть заготовка шаблона: сохраняем его
            прямо со вкладки, чтобы не пересобирать тот же список в разделе шаблонов.
            Шаблоны общие на завод, поэтому правка видна всем — так и задумано. */}
        {props.canEditWorkOrderTemplates && isWorkOrderTemplateKind(payload.workOrderKind) ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <Button
              variant="ghost"
              disabled={workOrderTemplateBusy}
              onClick={() =>
                setWorkOrderTemplateEditor({
                  templateId: null,
                  defaultKind: payload.workOrderKind as WorkOrderKind,
                  seedSignatureBlocks: signatureBlocksForTemplate(),
                })
              }
            >
              Сохранить подписи в новый шаблон
            </Button>
            {selectedWorkOrderTemplateId ? (
              <Button
                variant="ghost"
                disabled={workOrderTemplateBusy}
                onClick={() =>
                  setWorkOrderTemplateEditor({
                    templateId: selectedWorkOrderTemplateId,
                    defaultKind: payload.workOrderKind as WorkOrderKind,
                    seedSignatureBlocks: signatureBlocksForTemplate(),
                  })
                }
              >
                Обновить подписи в шаблоне «
                {availableWorkOrderTemplates.find((t) => t.id === selectedWorkOrderTemplateId)?.name ?? '—'}»
              </Button>
            ) : null}
            <span style={{ color: 'var(--muted)', fontSize: 12 }}>
              Шаблон подставит эти подписи в новый наряд вместе с остальными настройками.
            </span>
          </div>
        ) : null}
        <datalist id="wo-signature-captions">
          {captionSuggestions.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
        {signatureBlocksToShow.map((block) => {
          const slots = resolveWorkOrderSignatureSlots(block, payload.signatureBlocks);
          const setSlot = (idx: number, key: 'caption' | 'employeeId', value: string) => {
            const next = slots.map((s, j) => {
              if (j !== idx) return s;
              const caption = key === 'caption' ? value : s.caption ?? '';
              const employeeId = key === 'employeeId' ? value : s.employeeId ?? '';
              const slot: WorkOrderSignatureSlot = {};
              if (caption) slot.caption = caption;
              if (employeeId) slot.employeeId = employeeId;
              return slot;
            });
            setSignatureSlots(block.id, next);
          };
          return (
            <div key={block.id} style={{ display: 'grid', gap: 8 }}>
              <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--text)' }}>{block.title}</div>
              <WorkOrderSignatureSlots
                slots={slots}
                canEdit={canEditNow}
                onChange={(next) => setSignatureSlots(block.id, next)}
              >
                {(slot, idx) => {
                const employee = slot.employeeId ? employees.find((e) => e.id === slot.employeeId) : undefined;
                const unitLine = [employee?.position, resolveEmployeeUnit(employee)].filter(Boolean).join(' · ');
                return (
                  <>
                      <Input
                        list="wo-signature-captions"
                        value={slot.caption ?? ''}
                        disabled={!canEditNow}
                        placeholder="Роль (напр. «Наряд выдал»)"
                        onChange={(e) => setSlot(idx, 'caption', e.target.value)}
                        onBlur={(e) => persistSignatureCaption(e.target.value)}
                      />
                      <EntityReferenceField
                        target="employee"
                        targetLabel="Сотрудник"
                        value={slot.employeeId || null}
                        options={employeeOptions}
                        disabled={!canEditNow}
                        optionsReady={!loading}
                        rankKey="employee:work-order-signature"
                        {...(props.onOpenEmployee ? { onOpen: props.onOpenEmployee } : {})}
                        onChange={(next) => setSlot(idx, 'employeeId', next || '')}
                        placeholder="Сотрудник (пусто — подпись от руки)"
                      />
                      {canEditNow ? (
                        <Button
                          variant="ghost"
                          style={{ color: 'var(--danger)' }}
                          onClick={() => setSignatureSlots(block.id, slots.filter((_, j) => j !== idx))}
                        >
                          Удалить
                        </Button>
                      ) : (
                        <span />
                      )}
                      <div style={{ gridColumn: '1 / -1', fontSize: 12, color: 'var(--muted)', minHeight: 14, wordBreak: 'break-word' }}>
                        {unitLine || (slot.employeeId ? '' : 'Подпись и расшифровка от руки')}
                      </div>
                  </>
                );
                }}
              </WorkOrderSignatureSlots>
              {slots.length === 0 && <div style={{ color: 'var(--muted)', fontSize: 12 }}>Подписи не добавлены</div>}
              {canEditNow && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <Button variant="ghost" onClick={() => setSignatureSlots(block.id, [...slots, {}])}>
                    + Добавить подписанта
                  </Button>
                  <Button variant="ghost" onClick={() => setSignatureSlots(block.id, [...slots, {}])}>
                    + Добавить пустую подпись
                  </Button>
                </div>
              )}
            </div>
          );
        })}
        {crewSignatureNames.length > 0 ? (
          <div style={{ display: 'grid', gap: 4, padding: 10, border: '1px solid var(--border)', borderRadius: 8 }}>
            <div style={{ fontWeight: 600 }}>Бригада распишется в своей таблице</div>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>
              В отпечатке у каждого рабочего своя пустая клетка под роспись. Состав правится на вкладке «Реквизиты»,
              а убрать колонку можно галочкой в окне печати.
            </div>
            <div style={{ fontSize: 13 }}>{crewSignatureNames.join(', ')}</div>
          </div>
        ) : null}
      </div>
    </SectionCard>
  );

  return (
    <div ref={cardScrollRef} style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'auto' }}>
      {/* Закреплённая шапка: управляющие кнопки и вкладки. Реквизиты уехали в свою
          вкладку (решение владельца 2026-08-11): в шапке они занимали пол-экрана
          планшета и мешали работать с содержимым наряда. */}
      <div ref={cardHeadRef} style={{ position: 'sticky', top: 0, zIndex: 9, flexShrink: 0, background: 'var(--surface)', borderBottom: '1px solid var(--border)' }}>
        <div style={{ maxWidth: 'min(95vw, 1200px)', marginInline: 'auto', width: '100%' }}>
          {cardActionBar}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '0 var(--ui-space-4, 10px) var(--ui-space-2, 4px)', fontSize: 12, color: 'var(--subtle)' }}>
            <span>Наряд № {Number(payload.workOrderNumber) > 0 ? payload.workOrderNumber : 'новый'}</span>
            {payload.workOrderKind ? <span>· {WORK_ORDER_KIND_LABELS[payload.workOrderKind] ?? payload.workOrderKind}</span> : null}
            {isClosed ? <span>· закрыт</span> : payload.repairIssued ? <span>· выдан в работу</span> : null}
            {authorshipLine(payload)}
          </div>
          <CardTabs tabs={WORK_ORDER_CARD_TABS} active={activeTab} onChange={setActiveTab} className="" />
        </div>
      </div>
      {/* Вкладка «Реквизиты» */}
      <div
        data-card-tab="main"
        hidden={activeTab !== 'main'}
        style={{ maxWidth: 'min(95vw, 1200px)', marginInline: 'auto', width: '100%', flexShrink: 0 }}
      >
      {/* Реквизиты: только номер и дата создания */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 'var(--ui-space-4, 10px)',
          alignItems: 'center',
          padding: 'var(--ui-space-3, 8px) var(--ui-space-4, 10px)',
          background: 'var(--surface)',
          border: '1px solid var(--border)',
          borderRadius: 8,
          marginBottom: 'var(--ui-space-3, 8px)',
          maxWidth: 'var(--ui-content-block-max-width)',
          marginInline: 'auto',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--ui-space-2, 4px)' }}>
          <span style={{ fontSize: 12, color: 'var(--subtle)' }}>№</span>
          <Input value={Number(payload.workOrderNumber) > 0 ? String(payload.workOrderNumber) : 'новый'} disabled style={{ ...amountInputStyle, width: 60 }} />
          {props.canChangeWorkOrderNumber && operationUpdatedAt > 0 && !numberEditor ? (
            <Button
              variant="ghost"
              size="sm"
              title="Сменить номер наряда (только суперадминистратор)"
              onClick={() => setNumberEditor({ value: String(Number(payload.workOrderNumber) || ''), busy: false, error: '' })}
            >
              ✎ №
            </Button>
          ) : null}
          {numberEditor ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--ui-space-2, 4px)' }}>
              <Input
                value={numberEditor.value}
                inputMode="numeric"
                autoFocus
                disabled={numberEditor.busy}
                onChange={(e) => setNumberEditor({ ...numberEditor, value: e.currentTarget.value.replace(/[^0-9]/g, ''), error: '' })}
                style={{ ...amountInputStyle, width: 70 }}
              />
              <Button
                variant="primary"
                size="sm"
                disabled={numberEditor.busy || !numberEditor.value}
                onClick={async () => {
                  const next = Number(numberEditor.value);
                  const previous = Number(payload.workOrderNumber) || 0;
                  if (!Number.isInteger(next) || next <= 0) {
                    setNumberEditor({ ...numberEditor, error: 'Номер должен быть целым числом больше нуля' });
                    return;
                  }
                  const confirmed = window.confirm(
                    `Сменить номер наряда №${previous || '—'} → №${next}?\n\n` +
                      'Номер уходит в печатные формы и в номера складских документов. ' +
                      'Уже проведённые документы при этом НЕ переименовываются.',
                  );
                  if (!confirmed) return;
                  setNumberEditor({ ...numberEditor, busy: true, error: '' });
                  const r = await window.matrica.workOrders.setNumber({ id: props.id, workOrderNumber: next });
                  if (!r?.ok) {
                    setNumberEditor({ value: numberEditor.value, busy: false, error: r?.error ?? 'unknown' });
                    return;
                  }
                  setPayload((prev) => (prev ? { ...prev, workOrderNumber: r.workOrderNumber } : prev));
                  setNumberEditor(null);
                  setStatus(`Номер наряда изменён: №${previous || '—'} → №${r.workOrderNumber}`);
                }}
              >
                Сохранить
              </Button>
              <Button variant="ghost" size="sm" disabled={numberEditor.busy} onClick={() => setNumberEditor(null)}>
                Отмена
              </Button>
              {numberEditor.error ? (
                <span style={{ fontSize: 12, color: 'var(--danger)' }}>{numberEditor.error}</span>
              ) : null}
            </div>
          ) : null}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--ui-space-2, 4px)' }}>
          <span style={{ fontSize: 12, color: 'var(--subtle)' }}>Дата создания</span>
          <Input
            type="date"
            value={toInputDateValue(payload.orderDate)}
            disabled
            title="Дата создания наряда — проставляется автоматически при выписке и не изменяется (как и номер)."
            style={{ width: 150 }}
          />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--ui-space-2, 4px)' }}>
          <span style={{ fontSize: 12, color: 'var(--subtle)' }}>Приступить</span>
          <Input
            type="date"
            value={toInputDateValue(payload.startDate)}
            disabled={!canEditNow}
            onChange={(e) => {
              const ms = fromInputDateValue(e.target.value);
              const next: WorkOrderPayload = { ...payload };
              if (ms) next.startDate = ms;
              else delete next.startDate;
              patch(next);
            }}
            style={{ width: 150 }}
          />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--ui-space-2, 4px)' }}>
          <span style={{ fontSize: 12, color: 'var(--subtle)' }}>Срок</span>
          <Input
            type="date"
            value={toInputDateValue(payload.dueDate)}
            disabled={!canEditNow}
            onChange={(e) => {
              const ms = fromInputDateValue(e.target.value);
              const next: WorkOrderPayload = { ...payload };
              if (ms) next.dueDate = ms;
              else delete next.dueDate;
              patch(next);
            }}
            style={{ width: 150 }}
          />
        </div>
        {(() => {
          const code = deriveWorkOrderStatusCode({
            operationStatus: isClosed ? 'closed' : operationStatus,
            dueDate: payload.dueDate ?? null,
            completedAt: isClosed ? (payload.completedDate ?? operationUpdatedAt) : null,
            withdrawnAt: workOrderWithdrawnAt(payload as unknown as Record<string, unknown>),
            now: Date.now(),
          });
          const palette: Record<string, { bg: string; fg: string }> = {
            issued: { bg: '#fef3c7', fg: '#92400e' },
            done: { bg: '#dcfce7', fg: '#166534' },
            overdue: { bg: '#fee2e2', fg: '#b91c1c' },
            done_late: { bg: '#dcfce7', fg: '#b91c1c' },
            withdrawn: { bg: '#e5e7eb', fg: '#374151' },
          };
          const p = palette[code] ?? palette.issued!;
          return (
            <span style={{ fontSize: 12, fontWeight: 600, padding: '2px 8px', borderRadius: 6, background: p.bg, color: p.fg }}>
              {WORK_ORDER_STATUS_LABELS[code]}
            </span>
          );
        })()}
        {/* Parts-movement module: cex + kind selectors + close button */}
        {!appliedHiddenFields.has('workshopId') ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--ui-space-2, 4px)' }}>
            <span style={{ fontSize: 12, color: 'var(--subtle)' }}>Цех</span>
            <select
              value={payload.workshopId ?? ''}
              disabled={!canEditNow || workshops.length === 0}
              onChange={(e) => {
                const v = e.target.value;
                const next: WorkOrderPayload = { ...payload };
                if (v) next.workshopId = v;
                else delete next.workshopId;
                patch(next);
              }}
              style={{ minWidth: 140, padding: '4px 6px' }}
            >
              <option value="">— не выбран —</option>
              {workshops.map((w) => (
                <option key={w.id} value={w.id}>
                  Цех {w.code} — {w.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--ui-space-2, 4px)' }}>
          <span style={{ fontSize: 12, color: 'var(--subtle)' }}>Тип</span>
          <select
            value={payload.workOrderKind ?? ''}
            disabled={!canEditNow}
            title={payload.workOrderKind ? WORK_ORDER_KIND_DESCRIPTIONS[payload.workOrderKind] : 'Тип наряда не выбран — работы только для учёта зарплат'}
            onChange={(e) => {
              const v = e.target.value;
              const next: WorkOrderPayload = { ...payload };
              if (
                v === WorkOrderKind.Regular ||
                v === WorkOrderKind.Repair ||
                v === WorkOrderKind.Assembly ||
                v === WorkOrderKind.Manufacturing
              ) {
                next.workOrderKind = v;
              } else {
                delete next.workOrderKind;
              }
              patch(next);
            }}
            style={{ minWidth: 160, padding: '4px 6px' }}
          >
            <option value="">— не выбран —</option>
            {WORK_ORDER_KIND_ORDER.map((kind) => (
              <option key={kind} value={kind}>
                {WORK_ORDER_KIND_LABELS[kind]}
              </option>
            ))}
          </select>
        </div>
        {payload.workOrderKind === WorkOrderKind.Assembly ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--ui-space-2, 4px)' }}>
            <span style={{ fontSize: 12, color: 'var(--subtle)' }}>Двигатель</span>
            <div style={{ minWidth: 220 }}>
              <EntityReferenceField
                target="engine"
                targetLabel="Двигатель"
                value={resolveAssemblyEngineId(payload)}
                options={engineOptions}
                disabled={!canEditNow}
                optionsReady={!loading}
                {...(props.onOpenEngine ? { onOpen: props.onOpenEngine } : {})}
                placeholder="Выберите двигатель сборки"
                onChange={(next) => {
                  if (next) {
                    // Гейт дублей до применения BOM: двигатель, занятый действующим сборочным
                    // нарядом, в шапку не встаёт. Отмена — просто выход: пикер контролируется
                    // payload'ом и сам отщёлкивает на прежний двигатель.
                    void (async () => {
                      const gate = await checkAssemblyDuplicate({
                        engineId: next,
                        engineLabel: formatEngineGateLabel(engines.find((item) => item.id === next) ?? {}),
                        excludeId: props.id,
                        pickChoice,
                      });
                      if (gate.action === 'cancel') return;
                      if (gate.action === 'open') {
                        props.onOpenWorkOrder?.(gate.workOrderId);
                        return;
                      }
                      await applyAssemblyPlan(payload, next);
                    })();
                    return;
                  }
                  setAssemblyBomCandidates([]);
                  setAssemblyPendingEngineId(null);
                  const cleared: WorkOrderPayload = { ...payload, assemblyEngineId: null };
                  delete cleared.assemblyBomSnapshot;
                  delete cleared.assemblyMaterialHash;
                  patch(cleared);
                }}
              />
            </div>
            {assemblyBomCandidates.length > 0 ? (
              <select
                defaultValue=""
                disabled={assemblyFillBusy}
                onChange={(event) => {
                  const bomId = event.target.value;
                  const engineId = assemblyPendingEngineId ?? resolveAssemblyEngineId(payload);
                  if (bomId && engineId) void applyAssemblyPlan(payload, engineId, { bomId });
                }}
                title="Для совмещённой группы основной BOM выбирается вручную"
              >
                <option value="">— выберите BOM —</option>
                {assemblyBomCandidates.map((candidate) => (
                  <option key={candidate.bomId} value={candidate.bomId}>
                    {candidate.bomName} · v{candidate.version}
                  </option>
                ))}
              </select>
            ) : null}
          </div>
        ) : null}
        {payload.workOrderKind === WorkOrderKind.WorkshopTemplate ? (
          <div style={{ fontSize: 12, color: 'var(--subtle)' }}>
            Ремонт по шаблону цеха (legacy)
          </div>
        ) : null}
        {isWorkOrderTemplateKind(payload.workOrderKind) ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--ui-space-2, 4px)' }}>
            <span style={{ fontSize: 12, color: 'var(--subtle)' }}>Шаблон:</span>
            <select
              value={selectedWorkOrderTemplateId}
              disabled={availableWorkOrderTemplates.length === 0}
              onChange={(e) => {
                setSelectedWorkOrderTemplateId(e.target.value);
                setTemplateWithoutSignatures(null);
              }}
              style={{ minWidth: 200, padding: '4px 6px' }}
              title="Список шаблонов для текущего типа наряда"
            >
              <option value="">
                {availableWorkOrderTemplates.length === 0 ? '— нет шаблонов —' : '— не выбран —'}
              </option>
              {availableWorkOrderTemplates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.lineCount} строк)
                </option>
              ))}
            </select>
            <Button
              variant="ghost"
              disabled={!canEditNow || !selectedWorkOrderTemplateId || workOrderTemplateBusy}
              onClick={() => void applyWorkOrderTemplate(selectedWorkOrderTemplateId)}
              title="Применить выбранный шаблон: копирует значения полей и список строк"
            >
              {workOrderTemplateBusy ? 'Загрузка…' : 'Применить'}
            </Button>
            {props.canEditWorkOrderTemplates ? (
              <>
                <Button
                  variant="ghost"
                  disabled={workOrderTemplateBusy}
                  onClick={() =>
                    setWorkOrderTemplateEditor({
                      templateId: null,
                      defaultKind: payload.workOrderKind as WorkOrderKind,
                    })
                  }
                  title="Создать новый шаблон для текущего типа наряда"
                >
                  + Шаблон
                </Button>
                {selectedWorkOrderTemplateId ? (
                  <Button
                    variant="ghost"
                    disabled={workOrderTemplateBusy}
                    onClick={() =>
                      setWorkOrderTemplateEditor({
                        templateId: selectedWorkOrderTemplateId,
                        defaultKind: payload.workOrderKind as WorkOrderKind,
                      })
                    }
                    title="Изменить выбранный шаблон"
                  >
                    Изменить
                  </Button>
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}
        {payload.workOrderKind === WorkOrderKind.Assembly ? (
          <Button
            variant="ghost"
            disabled={!canEditNow || assemblyFillBusy || !resolveAssemblyEngineId(payload)}
            title={
              !resolveAssemblyEngineId(payload)
                ? 'Сначала выберите двигатель сборки.'
                : 'Повторно получить с сервера основной BOM марки и заменить комплектовку и работы.'
            }
            onClick={() => void fillAssemblyFromBrandSpec()}
          >
            Применить BOM марки
          </Button>
        ) : null}
        {payload.workOrderKind === WorkOrderKind.Assembly && assemblyVariantGroups.length >= 2 ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--ui-space-2, 4px)' }}>
            <span style={{ fontSize: 12, color: 'var(--subtle)' }}>Вариант сборки</span>
            <select
              value={payload.assemblyVariantGroup ?? ''}
              disabled={!canEditNow || Boolean(payload.assemblyBomSnapshot)}
              title={payload.assemblyBomSnapshot ? 'Вариант зафиксирован в снимке BOM этого наряда.' : 'Вариант сборки BOM для собираемого двигателя'}
              onChange={(e) => {
                const v = e.target.value;
                const next: WorkOrderPayload = { ...payload };
                if (v) next.assemblyVariantGroup = v;
                else next.assemblyVariantGroup = null;
                patch(next);
              }}
              style={{ minWidth: 160, padding: '4px 6px' }}
            >
              <option value="">— не выбран —</option>
              {assemblyVariantGroups.map((vg, idx) => (
                <option key={vg} value={vg}>
                  {formatAssemblyVariantLabel(vg, idx)}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        {/* Дата выполнения — рядом с кнопкой закрытия (директива владельца «рядом», батч 2026-06-30) */}
        {isClosed ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--ui-space-2, 4px)' }}>
            <span style={{ fontSize: 12, color: 'var(--subtle)' }}>Завершён</span>
            <span style={{ fontSize: 13, color: 'var(--text)' }}>
              {payload.completedDate && payload.completedDate > 0
                ? formatMoscowDate(payload.completedDate)
                : operationUpdatedAt
                  ? formatMoscowDate(operationUpdatedAt)
                  : '—'}
            </span>
          </div>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--ui-space-2, 4px)' }}>
            <span style={{ fontSize: 12, color: 'var(--subtle)' }}>Дата выполнения</span>
            <Input
              type="date"
              value={payload.completedDate && payload.completedDate > 0 ? toInputDateValue(payload.completedDate) : ''}
              disabled={!canEditNow}
              title="Фактическая дата выполнения работ. Пустая, пока не указана вручную; можно очистить обратно в пусто. Заполнять не обязательно — при закрытии без даты считается дата проводки. На дату складского документа не влияет."
              onChange={(e) => {
                const ms = fromInputDateValue(e.target.value);
                const next: WorkOrderPayload = { ...payload };
                if (ms) next.completedDate = ms;
                else delete next.completedDate;
                patch(next);
                // Ф2: дата выполнения сборочного наряда → двигателю этап «Сборка»
                // (только вперёд; очистка даты отметку не откатывает). Побочный эффект, best-effort.
                if (ms && next.workOrderKind === WorkOrderKind.Assembly) {
                  const engineId = resolveAssemblyEngineId(next);
                  if (engineId) {
                    void window.matrica.engines
                      .advanceStatus({ engineId, target: 'status_repaired', dateMs: ms })
                      .catch((err) => setStatus(`Дата выполнения сохранена, но этап «Сборка» не отмечен: ${String(err)}`));
                  }
                }
              }}
              style={{ width: 150 }}
            />
          </div>
        )}
        {payload.linkedDocumentId && !isClosed && payload.workOrderKind === WorkOrderKind.Assembly ? (
          // Stage 2 нитки assembly-work-order-from-forecast: промежуточное состояние —
          // наряд сохранён как черновик, детали зарезервированы на складе через reservedQty.
          // Оператор может «Провести» (списать) или «Удалить черновик» (снять резерв).
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ fontSize: 12, color: 'var(--subtle)' }}>
              Черновик сохранён. Документ: <code>{payload.linkedDocumentId.slice(0, 8)}…</code>. Детали зарезервированы.
            </div>
            {props.canCloseWorkOrders ? (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Button
                  tone="success"
                  disabled={closing}
                  title="Наряд выполнен: списать зарезервированные детали со складов и закрыть наряд (проводка)."
                  onClick={async () => {
                    if (!confirm) return;
                    const ok = await confirm({
                      title: 'Провести сборочный наряд?',
                      detail: 'Зарезервированные детали будут списаны со склада в сборку (assembly_consumption posted). Действие необратимо без сторнирования.',
                      confirmLabel: 'Провести',
                      cancelLabel: 'Отмена',
                    });
                    if (!ok) return;
                    setClosing(true);
                    setStatus('Провожу наряд…');
                    try {
                      if (canEditNow && dirtyRef.current) await flushSave(payload);
                      try {
                        await window.matrica.sync.run();
                      } catch (syncErr) {
                        console.warn('[assembly post] sync.run() failed (continuing):', syncErr);
                      }
                      const r = await window.matrica.workOrders.postAssembly({ operationId: props.id });
                      if (!r.ok) {
                        setStatus(`Ошибка проведения: ${r.error}`);
                        return;
                      }
                      setOperationStatus('closed');
                      // Закрытие сборки отмечает этап «Сборка» (запрос владельца 2026-07-29):
                      // авто-метка best-effort, «только вперёд» — ушедшие дальше не трогает.
                      const closedEngineId = resolveAssemblyEngineId(payload);
                      if (closedEngineId) {
                        void window.matrica.engines
                          .advanceStatus({ engineId: closedEngineId, target: 'status_repaired', dateMs: Date.now() })
                          .catch((err) => setStatus(`Проведено, но этап «Сборка» не отмечен: ${String(err)}`));
                      }
                      setStatus(`Проведено. Документ ${r.documentId} списан.`);
                    } catch (e) {
                      setStatus(`Ошибка: ${String(e)}`);
                    } finally {
                      setClosing(false);
                    }
                  }}
                >
                  {closing ? 'Работаю…' : 'Наряд выполнен — провести'}
                </Button>
                <Button
                  variant="outline"
                  tone="danger"
                  disabled={closing}
                  title="Снять резерв и удалить черновик складского документа. Сам наряд останется открытым."
                  onClick={async () => {
                    if (!confirm) return;
                    const ok = await confirm({
                      title: 'Удалить черновик документа?',
                      detail: 'Резерв деталей будет снят, а связанный документ assembly_consumption (draft) — отменён. Наряд останется открытым: можно отредактировать строки и сохранить заново.',
                      confirmLabel: 'Удалить черновик',
                      cancelLabel: 'Отмена',
                    });
                    if (!ok) return;
                    setClosing(true);
                    setStatus('Удаляю черновик…');
                    try {
                      const r = await window.matrica.workOrders.deleteAssemblyDraft({ operationId: props.id });
                      if (!r.ok) {
                        setStatus(`Ошибка: ${r.error}`);
                        return;
                      }
                      setPayload((prev) => {
                        if (!prev) return prev;
                        const next = { ...prev };
                        delete next.linkedDocumentId;
                        return recalcLocally(next);
                      });
                      setStatus('Черновик удалён, резерв снят.');
                    } catch (e) {
                      setStatus(`Ошибка: ${String(e)}`);
                    } finally {
                      setClosing(false);
                    }
                  }}
                >
                  Удалить черновик
                </Button>
              </div>
            ) : null}
          </div>
        ) : payload.linkedDocumentId ? (
          <div style={{ fontSize: 12, color: 'var(--subtle)' }}>
            Закрыт. Документ: <code>{payload.linkedDocumentId.slice(0, 8)}…</code>
          </div>
        ) : isClosed && payload.workOrderKind === WorkOrderKind.Regular ? (
          <div style={{ fontSize: 12, color: 'var(--subtle)' }}>Закрыт (без складского документа)</div>
        ) : isClosed ? (
          <div style={{ fontSize: 12, color: 'var(--subtle)' }}>Наряд закрыт</div>
        ) : props.canCloseWorkOrders && payload.workOrderKind === WorkOrderKind.Assembly ? (
          // Stage 2: для Assembly заменяем «Закрыть и провести» на «Сохранить как черновик».
          // Сохранение создаёт assembly_consumption в статусе draft и резервирует детали.
          // Проведение/удаление — через отдельные кнопки в состоянии черновика выше.
          (() => {
            // Двигатель наряда — шапка, с фоллбеком на строки: раньше гейт читал только
            // строки и блокировал сохранение при выбранном в шапке двигателе.
            const assemblyEngineId = resolveAssemblyEngineId(payload);
            const missingAssemblyEngine = !assemblyEngineId;
            const missingWorkshop = !payload.workshopId;
            const saveDisabled = closing || missingAssemblyEngine || missingWorkshop;
            const saveTooltip = missingWorkshop
              ? 'Выберите цех'
              : missingAssemblyEngine
                ? 'Выберите двигатель сборки в шапке наряда'
                : 'Создаст черновик документа assembly_consumption и зарезервирует детали на складах. Списание — отдельной кнопкой «Провести наряд».';
            return (
              <Button
                disabled={saveDisabled}
                title={saveTooltip}
                onClick={async () => {
                  if (!confirm) return;
                  if (missingAssemblyEngine) {
                    setStatus('Для сборочного наряда выберите двигатель в шапке.');
                    return;
                  }
                  if (missingWorkshop) {
                    setStatus('Выберите цех.');
                    return;
                  }
                  setClosing(true);
                  try {
                    await issueToWork();
                  } catch (e) {
                    setStatus(`Ошибка: ${String(e)}`);
                  } finally {
                    setClosing(false);
                  }
                }}
              >
                {closing ? 'Работаю…' : payload.assemblyIssueState === 'issued_with_shortage' ? 'Проверить и зарезервировать' : 'Выдать и зарезервировать'}
              </Button>
            );
          })()
        ) : props.canCloseWorkOrders ? (
          (() => {
            const kind = payload.workOrderKind;
            const isRegular = kind === WorkOrderKind.Regular;
            const needsWorkshop = !isRegular;
            const needsEngine = kind === WorkOrderKind.Assembly;
            // Двигатель наряда — шапка, с фоллбеком на строки (см. гейт черновика выше).
            const assemblyEngineId = needsEngine ? resolveAssemblyEngineId(payload) : null;
            const missingAssemblyEngine = needsEngine && !assemblyEngineId;
            const closeDisabled =
              closing ||
              !kind ||
              (needsWorkshop && !payload.workshopId) ||
              missingAssemblyEngine;
            const tooltip = !kind
              ? 'Выберите тип наряда'
              : needsWorkshop && !payload.workshopId
                ? 'Выберите цех'
                : missingAssemblyEngine
                  ? 'Выберите двигатель сборки в шапке наряда'
                  : isRegular
                    ? 'Закроет наряд без складских движений (только учёт зарплат)'
                    : kind === WorkOrderKind.Repair
                      ? 'Создаст и проведёт документ production_release — отремонтированные детали поступят на склад цеха'
                      : kind === WorkOrderKind.WorkshopTemplate
                        ? 'Создаст и проведёт документ production_release — выпущенные детали поступят на склад цеха'
                        : kind === WorkOrderKind.Manufacturing
                          ? 'Создаст и проведёт документ production_release — изготовленные детали поступят на склад цеха'
                          : 'Создаст и проведёт документ assembly_consumption — детали спишутся со склада цеха в сборку';
            const buttonLabel = isRegular ? 'Закрыть наряд' : 'Закрыть и провести';
            const confirmTitle = isRegular ? 'Закрыть наряд без складского документа?' : 'Закрыть наряд и провести документ?';
            const confirmDetail = isRegular
              ? [
                  'Тип «Обычный» не создаёт складских движений: программа только запишет объём выполненных работ для расчёта зарплаты бригады. По этому наряду не будет создан складской документ — ничего не спишется и не поступит на склад.',
                  '',
                  'Если по этому наряду должны двигаться детали — нажмите «Отмена» и смените «Тип наряда» в шапке карточки:',
                  '  • «Ремонт» — отремонтированные детали поступят на склад цеха;',
                  '  • «Изготовление» — новые детали поступят на склад цеха;',
                  '  • «Ремонт по шаблону цеха» — детали из шаблона поступят на склад цеха;',
                  '  • «Сборка» — детали спишутся со склада цеха в сборку двигателя.',
                  '',
                  'После подтверждения наряд перейдёт в статус «Закрыт». Действие необратимо.',
                ].join('\n')
              : kind === WorkOrderKind.Repair
                ? 'Будет создан и проведён документ production_release (отремонтированные детали поступают на склад цеха как новые). Действие необратимо без сторнирования.'
                : kind === WorkOrderKind.WorkshopTemplate
                  ? 'Будет создан и проведён документ production_release (выпущенные по шаблону цеха детали поступают на склад цеха). Действие необратимо без сторнирования.'
                  : kind === WorkOrderKind.Manufacturing
                    ? 'Будет создан и проведён документ production_release (новые детали поступают на склад цеха). Действие необратимо без сторнирования.'
                    : 'Будет создан и проведён документ assembly_consumption (детали списываются со склада цеха в сборку, привязка к двигателю). Действие необратимо без сторнирования.';
            return (
              <Button
                disabled={closeDisabled}
                title={tooltip}
                onClick={async () => {
                  if (!confirm) return;
                  if (missingAssemblyEngine) {
                    setStatus('Для сборочного наряда выберите двигатель в шапке.');
                    return;
                  }
                  const ok = await confirm({
                    title: confirmTitle,
                    detail: confirmDetail,
                    confirmLabel: 'Подтвердить',
                    cancelLabel: 'Отмена',
                    ...(isRegular ? { confirmTone: 'neutral' as const } : {}),
                  });
                  if (!ok) return;
                  setClosing(true);
                  setStatus('Закрываю наряд…');
                  try {
                    if (canEditNow && dirtyRef.current) await flushSave(payload);
                    // Force-push локальных изменений в backend Postgres перед close.
                    // Backend Postgres хранит «правду» о наряде (operationsService),
                    // а его close-логика читает op.metaJson.workOrderKind — это поле
                    // ещё могло не доехать через периодический ledger sync. Без явного
                    // sync.run() backend увидит наряд либо без workOrderKind, либо вообще
                    // не увидит (если наряд только что создан).
                    setStatus('Синхронизация с сервером…');
                    try {
                      await window.matrica.sync.run();
                    } catch (syncErr) {
                      console.warn('[work-order close] sync.run() failed (continuing):', syncErr);
                    }
                    setStatus('Закрываю наряд…');
                    const r = await window.matrica.workOrders.close({ operationId: props.id });
                    if (!r.ok) {
                      setStatus(`Ошибка закрытия: ${r.error}`);
                      return;
                    }
                    // Оптимистичное обновление: не ждём ledger-sync до клиентской SQLite
                    // (refresh() читает локальную копию и не увидит свежий статус).
                    if (r.documentId) {
                      const docId = r.documentId;
                      setPayload((prev) => (prev ? recalcLocally({ ...prev, linkedDocumentId: docId }) : prev));
                    }
                    if (isRegular) setClosedLocally(true);
                    // Заблокировать редактирование всей карточки немедленно.
                    setOperationStatus('closed');
                    // Закрытие сборочного наряда отмечает этап «Сборка» (владелец 2026-07-29).
                    if (payload.workOrderKind === WorkOrderKind.Assembly) {
                      const closedEngineId = resolveAssemblyEngineId(payload);
                      if (closedEngineId) {
                        void window.matrica.engines
                          .advanceStatus({ engineId: closedEngineId, target: 'status_repaired', dateMs: Date.now() })
                          .catch((err) => setStatus(`Закрыто, но этап «Сборка» не отмечен: ${String(err)}`));
                      }
                    }
                    setStatus(
                      isRegular
                        ? 'Закрыто (без складского документа).'
                        : `Закрыто. Документ ${r.documentId ?? '—'} проведён.`,
                    );
                  } catch (e) {
                    setStatus(`Ошибка: ${String(e)}`);
                  } finally {
                    setClosing(false);
                  }
                }}
              >
                {closing ? 'Закрываю…' : buttonLabel}
              </Button>
            );
          })()
        ) : null}
      </div>
      </div>
      {/* Вкладка «Содержимое» — работы, комплектовка, бригада */}
      <div data-card-tab="content" hidden={activeTab !== 'content'}>
      <div style={{ maxWidth: 'min(95vw, 1200px)', marginInline: 'auto', width: '100%', flexShrink: 0 }}>
        <EntityCardShell title="" layout="stack">
      {(payload.workOrderKind === WorkOrderKind.Repair || payload.workOrderKind === WorkOrderKind.Assembly) && !isClosed ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12, color: payload.repairIssued ? 'var(--success)' : 'var(--muted)' }}>
            {payload.workOrderKind === WorkOrderKind.Assembly
              ? payload.repairIssued
                ? '🟢 Выдан в работу — двигателю проставлен статус «Начат ремонт»'
                : '⚪ Не выдан в работу — при выдаче двигателю проставится статус «Начат ремонт»'
              : payload.repairIssued
                ? '🟢 Выдан в работу — отремонтированные детали учитываются в прогнозе сборки как приход'
                : '⚪ Не выдан в работу — детали НЕ учитываются прогнозом сборки, пока наряд не выдан'}
          </span>
          {canEditNow ? (
            <Button
              variant={payload.repairIssued ? 'ghost' : 'primary'}
              size="sm"
              title={
                payload.workOrderKind === WorkOrderKind.Assembly
                    ? payload.repairIssued
                      ? 'Отозвать наряд из работы (с указанием причины). Статус двигателя при этом НЕ откатывается.'
                      : 'Выдать наряд в работу: двигателю сборки проставится статус «Начат ремонт».'
                    : payload.repairIssued
                      ? 'Отозвать наряд: детали перестанут учитываться прогнозом сборки как будущий приход'
                      : 'Выдать наряд в работу: отремонтированные детали попадут в прогноз сборки как приход (день +1)'
              }
              onClick={() => {
                if (payload.repairIssued) {
                  setWithdrawReason('');
                  setWithdrawDialogOpen(true);
                } else {
                  void issueToWork();
                }
              }}
            >
              {payload.repairIssued ? 'Отозвать из работы' : 'Выдать в работу'}
            </Button>
          ) : null}
        </div>
      ) : null}
      {payload.workOrderKind === WorkOrderKind.Assembly && !isClosed && scrapParts.length > 0 ? (
        <div style={{ color: 'var(--muted)', fontSize: 12, marginBottom: 8 }}>
          ℹ️ В дефектовке отмечен утиль: {scrapParts.join(', ')}. Это сохраняется в истории ремонта и не блокирует сборочный наряд.
        </div>
      ) : null}
      {payload.workOrderKind === WorkOrderKind.Assembly && !isClosed && shortageApproval ? (
        <div style={{ marginBottom: 8, padding: '10px 12px', border: '1px solid #f59e0b', borderRadius: 8, background: '#fffbeb', color: '#78350f' }}>
          <div style={{ fontWeight: 700 }}>
            {shortageApproval.status === 'requested'
              ? 'Запрошено согласование дефицита'
              : shortageApproval.status === 'approved'
                ? 'Дефицит согласован — резерв ещё не создан'
                : shortageApproval.status === 'rejected'
                  ? 'Согласование дефицита отклонено'
                  : 'Согласование аннулировано изменением комплектовки'}
          </div>
          <div style={{ marginTop: 4, fontSize: 12 }}>Причина: {shortageApproval.reason}</div>
          {shortageApproval.shortages.length > 0 ? (
            <div style={{ marginTop: 4, fontSize: 12 }}>
              {shortageApproval.shortages.map((line) => `${line.nomenclatureName}: −${line.shortageQty} (${line.warehouseName})`).join('; ')}
            </div>
          ) : null}
          {shortageApproval.decisionReason ? <div style={{ marginTop: 4, fontSize: 12 }}>Решение: {shortageApproval.decisionReason}</div> : null}
          {shortageApproval.status === 'requested' && props.canApproveAssemblyShortage ? (
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <Button size="sm" disabled={shortageDecisionBusy} onClick={() => void decideShortageApproval(true)}>Согласовать</Button>
              <Button size="sm" variant="outline" disabled={shortageDecisionBusy} onClick={() => void decideShortageApproval(false)}>Отклонить</Button>
            </div>
          ) : null}
        </div>
      ) : null}
      {!isClosed && workOrderWithdrawnAt(payload as unknown as Record<string, unknown>) ? (
        <div style={{ color: 'var(--muted)', fontSize: 12, marginBottom: 8 }}>
          ⏸ Отозван {formatMoscowDate(payload.withdrawnAt!)}
          {payload.withdrawnReason ? `: ${payload.withdrawnReason}` : ''}
          {payload.withdrawnAuto ? ' (автоматически по дефектовке)' : ''}
        </div>
      ) : null}
      {!isClosed && payload.workOrderKind === WorkOrderKind.Assembly && !resolveAssemblyEngineId(payload) ? (
        <div style={{ color: 'var(--danger)', fontSize: 12, marginBottom: 8 }}>
          ⚠ Сборочный наряд: выберите двигатель сборки в шапке наряда (поле «Двигатель») — иначе не получится провести документ assembly_consumption.
        </div>
      ) : null}
      {status && !status.startsWith('Сохранено') ? (
        <div style={{ color: status.startsWith('Ошибка') ? 'var(--danger)' : 'var(--muted)', fontSize: 12, marginBottom: 8 }}>{status}</div>
      ) : null}

      {appliedHiddenFields.size > 0 ? (
        <details
          style={{
            marginBottom: 8,
            padding: '6px 10px',
            border: '1px solid var(--border)',
            borderRadius: 6,
            background: 'var(--surface)',
          }}
        >
          <summary style={{ cursor: 'pointer', fontSize: 12, color: 'var(--subtle)' }}>
            Дополнительные поля ({appliedHiddenFields.size} скрыто шаблоном)
          </summary>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--ui-space-4, 10px)', marginTop: 8 }}>
            {appliedHiddenFields.has('workshopId') ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--ui-space-2, 4px)' }}>
                <span style={{ fontSize: 12, color: 'var(--subtle)' }}>Цех</span>
                <select
                  value={payload.workshopId ?? ''}
                  disabled={!canEditNow || workshops.length === 0}
                  onChange={(e) => {
                    const v = e.target.value;
                    const next: WorkOrderPayload = { ...payload };
                    if (v) next.workshopId = v;
                    else delete next.workshopId;
                    patch(next);
                  }}
                  style={{ minWidth: 140, padding: '4px 6px' }}
                >
                  <option value="">— не выбран —</option>
                  {workshops.map((w) => (
                    <option key={w.id} value={w.id}>
                      Цех {w.code} — {w.name}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
            {(['engineNumber', 'engineBrandId', 'engineBrandName', 'productNumber', 'engineId'] as const)
              .filter((k) => appliedHiddenFields.has(k))
              .map((key) => (
                <span key={key} style={{ fontSize: 12, color: 'var(--subtle)' }}>
                  {key} — скрыты в таблице ниже
                </span>
              ))}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setAppliedHiddenFields(new Set())}
              title="Сбросить скрытие и показать все поля карточки"
            >
              Показать все поля
            </Button>
          </div>
        </details>
      ) : null}

      {crewSection}
    </EntityCardShell>
      </div>

      {payload.workOrderKind === WorkOrderKind.Assembly && (payload.consumedLines?.length ?? 0) > 0 ? (
        <div style={{ maxWidth: '100%', marginInline: 'auto', width: '100%' }}>
          <SectionCard className="entity-card-span-full">
            <div style={{ fontWeight: 700, marginBottom: 8 }}>
              Комплектовка · {payload.assemblyBomSnapshot?.bomName ?? 'ручной состав'}
              {payload.assemblyBomSnapshot ? ` v${payload.assemblyBomSnapshot.bomVersion}` : ''}
            </div>
            <ListCount total={(payload.consumedLines ?? []).length} shown={(payload.consumedLines ?? []).length} />
            <div className="list-table-wrap list-table-wrap--single">
              <table className="list-table list-table--single-mode">
                <thead>
                  <tr>
                    <RowNumberHeaderCell />
                    <th>Деталь</th>
                    <th>Артикул</th>
                    <th style={{ width: 90 }}>Количество</th>
                    <th style={{ width: 220 }}>Склад</th>
                    <th style={{ width: 300 }}>Номерные экземпляры</th>
                  </tr>
                </thead>
                <tbody>
                  {(payload.consumedLines ?? []).map((line, index) => {
                    const snapshotLine = payload.assemblyBomSnapshot?.materials.find(
                      (item) => item.nomenclatureId === line.nomenclatureId && item.lineNo === line.lineNo,
                    );
                    const part = parts.find((item) => item.id === line.nomenclatureId);
                    const sourceLocation = warehouseLocations.find(
                      (location) => location.id === line.sourceWarehouseId || location.code === line.sourceWarehouseId,
                    );
                    const selectedInstanceIds = line.instanceIds ?? [];
                    const availableInstances = assemblyInstances.filter(
                      (instance) =>
                        instance.nomenclatureId === line.nomenclatureId &&
                        (!sourceLocation || instance.currentLocationId === sourceLocation.id || selectedInstanceIds.includes(instance.id)),
                    );
                    return (
                      <tr key={`${line.lineNo}:${line.nomenclatureId}`}>
                        <RowNumberCell n={index + 1} />
                        <td>{snapshotLine?.nomenclatureName || part?.name || line.nomenclatureId}</td>
                        <td>{snapshotLine?.nomenclatureCode || part?.article || part?.sku || '—'}</td>
                        <td>
                          <Input
                            type="number"
                            min={1}
                            value={line.qty}
                            disabled={!canEditNow}
                            onChange={(event) => {
                              const consumedLines = (payload.consumedLines ?? []).map((item, rowIndex) =>
                                rowIndex === index ? { ...item, qty: Math.max(1, safeNum(event.target.value, 1)) } : item,
                              );
                              const next = { ...payload, consumedLines, assemblyManualDeviation: true };
                              delete next.assemblyMaterialHash;
                              patch(next);
                            }}
                          />
                        </td>
                        <td>
                          <select
                            value={line.sourceWarehouseId}
                            disabled={!canEditNow}
                            onChange={(event) => {
                              const consumedLines = (payload.consumedLines ?? []).map((item, rowIndex) =>
                                rowIndex === index ? { ...item, sourceWarehouseId: event.target.value } : item,
                              );
                              const next = { ...payload, consumedLines, assemblyManualDeviation: true };
                              delete next.assemblyMaterialHash;
                              patch(next);
                            }}
                          >
                            <option value="default">— склад не определён —</option>
                            {warehouseLocations.filter((location) => location.isActive).map((location) => (
                              <option key={location.id} value={location.id}>{location.name}</option>
                            ))}
                          </select>
                        </td>
                        <td>
                          {availableInstances.length > 0 || selectedInstanceIds.length > 0 ? (
                            <details>
                              <summary style={{ cursor: 'pointer' }}>
                                Выбрано {selectedInstanceIds.length} из {Math.max(0, Math.trunc(line.qty))}
                              </summary>
                              <div style={{ display: 'grid', gap: 4, marginTop: 6, maxHeight: 140, overflow: 'auto' }}>
                                {availableInstances.map((instance) => {
                                  const checked = selectedInstanceIds.includes(instance.id);
                                  const reservedByOther = Boolean(
                                    instance.reservedDocumentId && instance.reservedDocumentId !== payload.linkedDocumentId,
                                  );
                                  return (
                                    <label key={instance.id} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        disabled={
                                          !canEditNow ||
                                          reservedByOther ||
                                          (!checked && selectedInstanceIds.length >= Math.max(0, Math.trunc(line.qty)))
                                        }
                                        onChange={() => {
                                          const nextIds = checked
                                            ? selectedInstanceIds.filter((id) => id !== instance.id)
                                            : [...selectedInstanceIds, instance.id];
                                          const consumedLines = (payload.consumedLines ?? []).map((item, rowIndex) =>
                                            rowIndex === index ? { ...item, ...(nextIds.length > 0 ? { instanceIds: nextIds } : { instanceIds: [] }) } : item,
                                          );
                                          const next = { ...payload, consumedLines, assemblyManualDeviation: true };
                                          delete next.assemblyMaterialHash;
                                          patch(next);
                                        }}
                                      />
                                      <span>{instance.serialDisplay}</span>
                                      <span style={{ color: 'var(--subtle)', fontSize: 11 }}>
                                        {reservedByOther ? 'зарезервирован другим нарядом' : instance.currentStatus}
                                      </span>
                                    </label>
                                  );
                                })}
                              </div>
                            </details>
                          ) : (
                            <span style={{ color: 'var(--subtle)', fontSize: 12 }}>Количественный учёт</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </SectionCard>
        </div>
      ) : null}

      {/* Виды работ — отдельный широкий блок */}
      <div style={{ maxWidth: '100%', marginInline: 'auto', width: '100%' }}>
        <SectionCard className="entity-card-span-full work-order-works-panel">
        <ListCount total={payload.freeWorks.length} shown={payload.freeWorks.length} />
        {/* Режим дат выполнения работ: «период» или «ежедневно» (промт КАРМАНА #165). */}
        <div style={{ marginBottom: 10 }}>
          <WorkOrderDatesEditor
            mode={payload.workDateMode ?? null}
            periods={Array.isArray(payload.workPeriods) ? payload.workPeriods : []}
            crew={payload.crew}
            canEdit={canEditNow}
            onChange={(datesPatch) => {
              const next: WorkOrderPayload = { ...payload };
              if (datesPatch.workDateMode) next.workDateMode = datesPatch.workDateMode;
              else delete next.workDateMode;
              if (datesPatch.workPeriods && datesPatch.workPeriods.length) next.workPeriods = datesPatch.workPeriods;
              else delete next.workPeriods;
              patch(next);
            }}
          />
        </div>
        {/* Граница списка: перетаскивание считает строки ТОЛЬКО видов работ. */}
        <div className="list-table-wrap list-table-wrap--single" ref={freeWorksReorder.scopeRef}>
          <table className="list-table list-table--single-mode work-order-table">
            <colgroup>
              <col />
              {!appliedHiddenFields.has('engineNumber') && payload.workOrderKind !== WorkOrderKind.Assembly ? <col style={{ width: '130px' }} /> : null}
              {!(appliedHiddenFields.has('engineBrandName') || appliedHiddenFields.has('engineBrandId')) && payload.workOrderKind !== WorkOrderKind.Assembly ? (
                <col style={{ width: '140px' }} />
              ) : null}
              {!appliedHiddenFields.has('serviceName') ? <col /> : null}
              <col style={{ width: '220px' }} />
              <col style={{ width: '120px' }} />
              {payload.workOrderKind !== WorkOrderKind.Assembly ? <col style={{ width: '110px' }} /> : null}
              {payload.workOrderKind === WorkOrderKind.Assembly ? <col style={{ width: '160px' }} /> : null}
              {!appliedHiddenFields.has('productNumber') ? <col style={{ width: '100px' }} /> : null}
              {showWorkDates ? <col style={{ width: '150px' }} /> : null}
              {showWorkAssignee ? <col style={{ width: '190px' }} /> : null}
              <col style={{ width: '92px' }} />
              <col style={{ width: '58px' }} />
              {!appliedHiddenFields.has('priceRub') ? <col style={{ width: '112px' }} /> : null}
              {!appliedHiddenFields.has('amountRub') ? <col style={{ width: '100px' }} /> : null}
              {canEditNow ? <col style={{ width: '184px' }} /> : null}
            </colgroup>
            <thead>
              <tr>
                <RowNumberHeaderCell />
                {!appliedHiddenFields.has('engineNumber') && payload.workOrderKind !== WorkOrderKind.Assembly ? <th style={{ textAlign: 'left' }} data-col-kind="name">№ двигателя</th> : null}
                {!(appliedHiddenFields.has('engineBrandName') || appliedHiddenFields.has('engineBrandId')) && payload.workOrderKind !== WorkOrderKind.Assembly ? (
                  <th style={{ textAlign: 'left' }} data-col-kind="name">Марка двигателя</th>
                ) : null}
                {!appliedHiddenFields.has('serviceName') ? <th style={{ textAlign: 'left' }} data-col-kind="name">Вид работ</th> : null}
                <th style={{ textAlign: 'left' }} data-col-kind="name">Наименование изделия</th>
                <th style={{ textAlign: 'left' }} data-col-kind="name">Артикул</th>
                {payload.workOrderKind !== WorkOrderKind.Assembly ? (
                  <th style={{ textAlign: 'left' }} data-col-kind="name" title="Клеймо завода-изготовителя, набитое на детали (вносится при дефектовке)">
                    № детали
                  </th>
                ) : null}
                {payload.workOrderKind === WorkOrderKind.Assembly ? <th style={{ textAlign: 'left' }} data-col-kind="name">Склад</th> : null}
                {!appliedHiddenFields.has('productNumber') ? <th style={{ textAlign: 'left' }} data-col-kind="name">№ изделия</th> : null}
                {showWorkDates ? <th style={{ textAlign: 'left' }} data-col-kind="name" title="Дата выполнения работы">Дата</th> : null}
                {showWorkAssignee ? <th style={{ textAlign: 'left' }} data-col-kind="name" title="Сотрудник бригады, которому принадлежит дата">Исполнитель</th> : null}
                <th style={{ textAlign: 'right' }} data-col-kind="num" title="Кол-во">Кол-во</th>
                <th style={{ textAlign: 'right' }}>Ед.</th>
                {!appliedHiddenFields.has('priceRub') ? <th style={{ textAlign: 'right' }} data-col-kind="num" title="Цена">Цена</th> : null}
                {!appliedHiddenFields.has('amountRub') ? <th style={{ textAlign: 'right' }} data-col-kind="num" title="Сумма">Сумма</th> : null}
                {canEditNow && <th style={{ textAlign: 'center' }}>Действия</th>}
              </tr>
            </thead>
            <tbody>
              {payload.freeWorks.map((line, idx) => {
                const engineInfo = engines.find((e) => e.id === line.engineId) || null;
                // Stage 4 followup: `line.engineBrandId` приходит из строки прогноза (через
                // `createAssemblyFromForecast`) ещё до выбора конкретного двигателя. Используем
                // её как fallback, чтобы фильтр услуг и dropdown двигателей работали даже когда
                // engineId пустой.
                const brandForLine = engineInfo?.engineBrandId ?? (line.engineBrandId ? String(line.engineBrandId) : null);
                /**
                 * Фильтр услуг по марке двигателя строки:
                 *  - если в строке не выбран двигатель → показываем все услуги;
                 *  - если выбран → показываем только универсальные (engineBrandIds пуст)
                 *    + те, у кого марка совпадает.
                 * Если в строке уже сохранена услуга, не проходящая фильтр (например, после смены двигателя)
                 * — оставляем её в списке, чтобы оператор мог её увидеть/заменить, а не «потерять».
                 */
                const serviceOptionsForLine = brandForLine
                  ? allServiceOptions.filter((opt) => {
                      if (opt.id === line.serviceId) return true;
                      const svc = serviceById.get(opt.id);
                      if (!svc) return true;
                      if (svc.engineBrandIds.length === 0) return true;
                      return svc.engineBrandIds.includes(brandForLine);
                    })
                  : allServiceOptions;
                /**
                 * Фильтр двигателей dropdown по марке строки: для Assembly-наряда из прогноза
                 * `line.engineBrandId` уже задан → показываем только двигатели этой марки.
                 * Текущий выбранный engineId сохраняется в списке даже если выпадает из фильтра
                 * (например, оператор сменил brand на строке) — чтобы не «потерять» выбор.
                 */
                const engineOptionsForLine = brandForLine
                  ? engineOptions.filter((opt) => {
                      if (opt.id === line.engineId) return true;
                      const eng = engines.find((e) => e.id === opt.id);
                      return eng?.engineBrandId === brandForLine;
                    })
                  : engineOptions;
                return (
                <tr
                  key={`free-work-line-${idx}`}
                  // Маркер строки для кита перестановки (промт КАРМАНА #67).
                  data-list-row="true"
                  data-list-row-key={freeWorksReorder.keys[idx] ?? ''}
                  style={freeWorksReorder.rowStyle(freeWorksReorder.keys[idx] ?? '')}
                  onDragOver={freeWorksReorder.onDragOver}
                  onDrop={freeWorksReorder.onDrop}
                >
                  <RowNumberCell n={idx + 1} />
                  {!appliedHiddenFields.has('engineNumber') && payload.workOrderKind !== WorkOrderKind.Assembly ? (
                    <td data-col-kind="name">
                      <EntityReferenceField
                        target="engine"
                        targetLabel="Двигатель"
                        value={line.engineId || null}
                        options={engineOptionsForLine}
                        disabled={!canEditNow}
                        optionsReady={!loading}
                        {...(props.onOpenEngine ? { onOpen: props.onOpenEngine } : {})}
                        placeholder="Выберите двигатель"
                        onChange={(next) => {
                          const eng = next ? engines.find((e) => e.id === next) : null;
                          const freeWorks = payload.freeWorks.map((item, rowIdx) =>
                            rowIdx === idx
                              ? {
                                  ...item,
                                  engineId: next || null,
                                  engineNumber: eng?.engineNumber || '',
                                  engineInternalNumber: eng?.engineInternalNumber || '',
                                  // Не затираем engineBrandId/Name на пустой при clear: они могли прийти
                                  // из прогноза и нужны как фильтр для следующего выбора.
                                  engineBrandId: eng?.engineBrandId ?? item.engineBrandId ?? null,
                                  engineBrandName: eng?.engineBrandName ?? item.engineBrandName ?? '',
                                }
                              : item,
                          );
                          patch({ ...payload, freeWorks });
                        }}
                      />
                    </td>
                  ) : null}
                  {!(appliedHiddenFields.has('engineBrandName') || appliedHiddenFields.has('engineBrandId')) && payload.workOrderKind !== WorkOrderKind.Assembly ? (
                    <td data-col-kind="name">
                      <Input
                        value={engineInfo?.engineBrandName || line.engineBrandName || ''}
                        disabled
                        placeholder="—"
                      />
                    </td>
                  ) : null}
                  {!appliedHiddenFields.has('serviceName') ? (
                  <td data-col-kind="name">
                    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 6, alignItems: 'start' }}>
                      <EntityReferenceField
                        target="service"
                        targetLabel="Услуга"
                        value={line.serviceId}
                        options={serviceOptionsForLine}
                        disabled={!canEditNow}
                        optionsReady={!loading}
                        canCreate={props.canEditMasterData}
                        createLabel="Новая услуга"
                        {...(props.onOpenService ? { onOpen: props.onOpenService } : {})}
                        onChange={(next) =>
                          patch({
                            ...payload,
                            freeWorks: applyServiceSnapshotToLines(payload.freeWorks, idx, next),
                          })
                        }
                        onCreate={async (label) => {
                          const createdId = await createServiceFromWorkOrder(label, null, { engineBrandId: brandForLine });
                          if (!createdId) return null;
                          /** После создания услуги перезагружаем справочник, чтобы услуга появилась с её engineBrandIds. */
                          await loadRefs();
                          patch({
                            ...payload,
                            freeWorks: applyServiceSnapshotToLines(payload.freeWorks, idx, createdId),
                          });
                          return createdId;
                        }}
                        onQuickCreate={(request) => quickCreateServiceFromWorkOrder(request, brandForLine)}
                        placeholder="Выберите вид работ"
                      />
                    </div>
                  </td>
                  ) : null}
                  <td data-col-kind="name">
                    <EntityReferenceField
                      target="part"
                      targetLabel="Деталь"
                      value={line.partId || null}
                      options={partOptions}
                      disabled={!canEditNow}
                      optionsReady={!loading}
                      {...(props.onOpenPart ? { onOpen: props.onOpenPart } : {})}
                      placeholder="Выберите изделие"
                      onChange={(next) => {
                        const part = next ? parts.find((p) => p.id === next) : null;
                        const freeWorks = payload.freeWorks.map((item, rowIdx) =>
                          rowIdx === idx
                            ? {
                                ...item,
                                partId: next || null,
                                partName: part?.name || '',
                                partArticle: part?.article || '',
                              }
                            : item,
                        );
                        patch({ ...payload, freeWorks });
                      }}
                    />
                    {(() => {
                      // Phase 4b: если деталь строки — вариант позиции спецификации с несколькими
                      // взаимозаменяемыми вариантами, даём компактный переключатель прямо на строке.
                      const variants =
                        payload.workOrderKind === WorkOrderKind.Assembly && line.partId
                          ? assemblyVariantsByPart.get(String(line.partId))
                          : undefined;
                      if (!variants || variants.length < 2) return null;
                      return (
                        <div style={{ marginTop: 4, display: 'flex', alignItems: 'center', gap: 4 }}>
                          <span style={{ fontSize: 11, color: 'var(--subtle)', whiteSpace: 'nowrap' }}>Вариант</span>
                          <select
                            value={String(line.partId ?? '')}
                            disabled={!canEditNow}
                            title="Взаимозаменяемый вариант этой позиции спецификации марки — выберите фактически используемую деталь"
                            onChange={(e) => {
                              const nextId = e.target.value;
                              const variant = variants.find((v) => v.id === nextId) ?? null;
                              const fallback = parts.find((p) => p.id === nextId) ?? null;
                              const freeWorks = payload.freeWorks.map((item, rowIdx) =>
                                rowIdx === idx
                                  ? {
                                      ...item,
                                      partId: nextId || null,
                                      partName: variant?.name || fallback?.name || '',
                                      partArticle: variant?.code || fallback?.article || '',
                                    }
                                  : item,
                              );
                              patch({ ...payload, freeWorks });
                            }}
                            style={{ flex: 1, minWidth: 0, padding: '3px 6px', fontSize: 12 }}
                          >
                            {variants.map((v) => (
                              <option key={v.id} value={v.id}>
                                {`${v.name || v.id}${v.code ? ` (${v.code})` : ''}${v.isDefault ? ' ★' : ''}`}
                              </option>
                            ))}
                          </select>
                        </div>
                      );
                    })()}
                  </td>
                  <td data-col-kind="name">
                    <Input value={resolvePartArticle(line)} disabled placeholder="—" title="Артикул из справочника" />
                  </td>
                  {payload.workOrderKind !== WorkOrderKind.Assembly ? (
                    <td data-col-kind="name">
                      <Input
                        value={(line.stampedNumbers ?? []).join(', ')}
                        disabled={!canEditNow}
                        placeholder="—"
                        title="Клеймо завода-изготовителя. Из дефектовки подставляется само; несколько номеров — через запятую"
                        onChange={(e) => {
                          const stampedNumbers = Array.from(
                            new Set(e.target.value.split(',').map((v) => v.trim()).filter(Boolean)),
                          );
                          const freeWorks = payload.freeWorks.map((item, rowIdx) =>
                            rowIdx === idx
                              ? { ...item, ...(stampedNumbers.length ? { stampedNumbers } : { stampedNumbers: [] }) }
                              : item,
                          );
                          patch({ ...payload, freeWorks });
                        }}
                      />
                    </td>
                  ) : null}
                  {payload.workOrderKind === WorkOrderKind.Assembly ? (
                    <td data-col-kind="name">
                      <EntityReferenceField
                        target="warehouse"
                        targetLabel="Склад"
                        value={(() => {
                          // Phase 2.4 PR 1: legacy строки в payload могут содержать 'workshop_<code>'
                          // или 'default' и т.п. Резолвим в uuid через warehouse_locations.code,
                          // чтобы dropdown отображал выбранную опцию для существующих наряд.
                          const raw = String(line.sourceWarehouseId ?? '').trim();
                          if (!raw) return null;
                          if (raw.includes('-') && raw.length >= 32) return raw;
                          const mapped = warehouseLocations.find((w) => w.code === raw);
                          return mapped?.id ?? raw;
                        })()}
                        options={warehouseSourceOptions}
                        disabled={!canEditNow}
                        placeholder="Склад"
                        onChange={(next) => {
                          const freeWorks = payload.freeWorks.map((item, rowIdx) =>
                            rowIdx === idx ? { ...item, sourceWarehouseId: next || null } : item,
                          );
                          patch({ ...payload, freeWorks });
                        }}
                      />
                    </td>
                  ) : null}
                  {!appliedHiddenFields.has('productNumber') ? (
                    <td data-col-kind="name">
                      <Input
                        value={line.productNumber || ''}
                        disabled={!canEditNow}
                        placeholder="№ изделия"
                        onChange={(e) => {
                          const freeWorks = payload.freeWorks.map((item, rowIdx) => (rowIdx === idx ? { ...item, productNumber: e.target.value } : item));
                          patch({ ...payload, freeWorks });
                        }}
                      />
                    </td>
                  ) : null}
                  {showWorkDates ? (
                    <td data-col-kind="name">
                      <Input
                        type="date"
                        value={toInputDateValue(line.workDate)}
                        disabled={!canEditNow}
                        title="Дата выполнения этой работы"
                        onChange={(e) => {
                          const ms = fromInputDateValue(e.target.value);
                          const freeWorks = payload.freeWorks.map((item, rowIdx) => {
                            if (rowIdx !== idx) return item;
                            const next = { ...item };
                            if (ms) next.workDate = ms;
                            else delete next.workDate;
                            return next;
                          });
                          patch({ ...payload, freeWorks });
                        }}
                      />
                    </td>
                  ) : null}
                  {showWorkAssignee ? (
                    <td data-col-kind="name">
                      <EntityReferenceField
                        target="employee"
                        targetLabel="Исполнитель"
                        value={line.workAssigneeId || null}
                        options={crewAssigneeOptions}
                        disabled={!canEditNow}
                        optionsReady={!loading}
                        rankKey="employee:work-order-work-assignee"
                        {...(props.onOpenEmployee ? { onOpen: props.onOpenEmployee } : {})}
                        placeholder="Исполнитель работы"
                        onChange={(next) => {
                          const freeWorks = payload.freeWorks.map((item, rowIdx) => {
                            if (rowIdx !== idx) return item;
                            const updated = { ...item };
                            if (next) updated.workAssigneeId = next;
                            else delete updated.workAssigneeId;
                            return updated;
                          });
                          patch({ ...payload, freeWorks });
                        }}
                      />
                    </td>
                  ) : null}
                  <td data-col-kind="num" style={rightCellStyle}>
                    <Input
                      type="number"
                      step="any"
                      min={0}
                      value={String(line.qty ?? 0)}
                      style={amountInputStyle}
                      disabled={!canEditNow}
                      onChange={(e) => {
                        const freeWorks = payload.freeWorks.map((item, rowIdx) => (rowIdx === idx ? { ...item, qty: safeNum(e.target.value, 0) } : item));
                        patch({ ...payload, freeWorks });
                      }}
                    />
                  </td>
                  <td style={rightCellStyle}>
                    <Input value={line.unit || ''} disabled style={amountInputStyle} />
                  </td>
                  {!appliedHiddenFields.has('priceRub') ? (
                  <td data-col-kind="num" style={rightCellStyle}>
                    <Input
                      type="number"
                      step="any"
                      min={0}
                      value={String(line.priceRub ?? 0)}
                      style={amountInputStyle}
                      disabled={!canEditNow}
                      onChange={(e) => {
                        const freeWorks = payload.freeWorks.map((item, rowIdx) => (rowIdx === idx ? { ...item, priceRub: safeNum(e.target.value, 0) } : item));
                        patch({ ...payload, freeWorks });
                      }}
                    />
                  </td>
                  ) : null}
                  {!appliedHiddenFields.has('amountRub') ? <td data-col-kind="num" style={rightCellStyle}>{money(line.amountRub ?? 0)}</td> : null}
                  {canEditNow && (
                    <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                      <div style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                        <ListReorderHandle
                          {...freeWorksReorder.handleProps(freeWorksReorder.keys[idx] ?? '', {
                            label: `строка работ ${idx + 1}`,
                          })}
                        />
                        <Button
                          variant="ghost"
                          style={{ color: 'var(--danger)' }}
                          onClick={() => {
                            void (async () => {
                              const ok = await confirm({
                                detail: `Удалить из наряда №${String(payload.workOrderNumber ?? '—')} строку вида работ №${line.lineNo}${line.serviceName ? ` («${line.serviceName}»)` : ''}?`,
                              });
                              if (!ok) return;
                              patch({ ...payload, freeWorks: payload.freeWorks.filter((_, rowIdx) => rowIdx !== idx) });
                            })();
                          }}
                        >
                          Удалить
                        </Button>
                      </div>
                    </td>
                  )}
                </tr>
                );
              })}
              {payload.freeWorks.length === 0 && (
                <tr>
                  <td
                    colSpan={
                      5 + // always-on: № + Наименование изделия + Артикул + Кол-во + Ед.
                      (appliedHiddenFields.has('engineNumber') ? 0 : 1) +
                      (appliedHiddenFields.has('engineBrandName') || appliedHiddenFields.has('engineBrandId') ? 0 : 1) +
                      (appliedHiddenFields.has('serviceName') ? 0 : 1) +
                      (payload.workOrderKind === WorkOrderKind.Assembly ? 1 : 0) +
                      (payload.workOrderKind === WorkOrderKind.Assembly ? 0 : 1) +
                      (appliedHiddenFields.has('productNumber') ? 0 : 1) +
                      (appliedHiddenFields.has('priceRub') ? 0 : 1) +
                      (appliedHiddenFields.has('amountRub') ? 0 : 1) +
                      (canEditNow ? 1 : 0)
                    }
                    style={{ color: 'var(--muted)' }}
                  >
                    Работы не добавлены
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {canEditNow && (
          <div style={{ marginTop: 'var(--ui-space-2, 4px)', display: 'flex', gap: 'var(--ui-space-2, 4px)', flexWrap: 'wrap' }}>
            <Button variant="ghost" onClick={addFreeWorkLine}>
              Добавить работу +
            </Button>
            <Button
              variant="ghost"
              disabled={pricesBusy || !payload.freeWorks.some((line) => line.serviceId)}
              onClick={() => void refreshLinePrices()}
              title="Подставить в строки текущие цены из карточек услуг. Меняется только этот наряд — закрытые наряды сохраняют свои цены"
            >
              {pricesBusy ? 'Обновляю цены…' : 'Обновить цены'}
            </Button>
          </div>
        )}
        {!appliedHiddenFields.has('amountRub') ? (
        <div
          className="wo-works-total"
          style={{
            marginTop: 'var(--ui-space-3, 8px)',
            paddingTop: 'var(--ui-space-3, 8px)',
            borderTop: '1px solid var(--border)',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 'var(--ui-space-3, 8px)',
          }}
        >
          <span style={{ fontSize: 12, color: 'var(--subtle)' }}>Итог</span>
          <span style={{ fontSize: 16, fontWeight: 700, color: 'var(--text)' }}>{money(payload.totalAmountRub)}</span>
        </div>
        ) : null}
      </SectionCard>
      </div>
      </div>
      {/* Вкладка «Маршрут» — по каким цехам идёт работа заказ-наряда
          (план docs/plans/zakaz-naryad-route-2026-10.md, PR-1). Сестра остальных вкладок:
          вложенная в «Содержимое», она гасла бы вместе с родителем. */}
      <div
        data-card-tab="route"
        hidden={activeTab !== 'route'}
        style={{ maxWidth: 'min(95vw, 1200px)', marginInline: 'auto', width: '100%', flexShrink: 0 }}
      >
        <WorkOrderRoutePanel
          route={payload.route}
          workshops={workshops}
          canEdit={canEditNow}
          {...(payload.workshopId ? { customerShopId: payload.workshopId } : {})}
          onChange={(route) => {
            const next: WorkOrderPayload = { ...payload };
            if (route) next.route = route;
            else delete next.route;
            patch(next);
          }}
        />
      </div>
      {/* Вкладка «Подписи» — СЕСТРА вкладки «Содержимое», а не её потомок: вложенная,
          она гасла вместе с родителем при переключении, и вкладка выглядела пустой. */}
      <div data-card-tab="signatures" hidden={activeTab !== 'signatures'} style={{ maxWidth: 'min(95vw, 1200px)', marginInline: 'auto', width: '100%', flexShrink: 0 }}>
        {signaturesSection}
      </div>
    {workOrderTemplateEditor ? (
      <WorkOrderTemplateEditorDialog
        open
        templateId={workOrderTemplateEditor.templateId}
        defaultKind={workOrderTemplateEditor.defaultKind}
        {...(workOrderTemplateEditor.seedSignatureBlocks
          ? { seedSignatureBlocks: workOrderTemplateEditor.seedSignatureBlocks }
          : {})}
        canEdit={props.canEditWorkOrderTemplates === true}
        onClose={() => setWorkOrderTemplateEditor(null)}
        onSaved={(saved) => {
          // Reload list so the dropdown shows the new/renamed template, but don't auto-apply.
          if (!payload || !isWorkOrderTemplateKind(payload.workOrderKind)) return;
          void (async () => {
            const r = await window.matrica.workOrderTemplates.list({
              kind: payload.workOrderKind as WorkOrderKind,
            });
            if (r?.ok) setAvailableWorkOrderTemplates(r.templates);
          })();
          setSelectedWorkOrderTemplateId(saved.id);
        }}
      />
    ) : null}
    {printDialogOpen && payload ? (
      <WorkOrderPrintDialog
        settings={payload.printSettings ?? {}}
        workOrderKind={payload.workOrderKind ?? ''}
        workOrderKindLabel={payload.workOrderKind ? WORK_ORDER_KIND_LABELS[payload.workOrderKind] : 'этого вида'}
        autoTitle={buildPrintModel(payload, {}).title}
        approverEmployees={approverEmployees}
        signatureBlocks={getWorkOrderSignatureBlocks(payload.workOrderKind)
          .filter((block) => resolveWorkOrderSignatureSlots(block, payload.signatureBlocks).length > 0)
          .map((block) => ({ id: block.id, title: block.title }))}
        hasCrew={payload.crew.length > 0}
        buildHtml={(settings) => buildWorkOrderA4PreviewHtml(buildPrintModel(payload, settings))}
        onChange={(settings) => {
          const cleaned: WorkOrderPrintSettings = {
            ...(settings.titleOverride?.trim() ? { titleOverride: settings.titleOverride.trim() } : {}),
            ...(settings.approver === 'technical' ? { approver: 'technical' as const } : {}),
            ...(settings.approverPositionOverride?.trim() ? { approverPositionOverride: settings.approverPositionOverride.trim() } : {}),
            ...(settings.approverNameOverride?.trim() ? { approverNameOverride: settings.approverNameOverride.trim() } : {}),
            ...(settings.approverEmployeeId ? { approverEmployeeId: settings.approverEmployeeId } : {}),
            ...(settings.hideOrderDate ? { hideOrderDate: true } : {}),
            ...(settings.hideStartDate ? { hideStartDate: true } : {}),
            ...(settings.hideDueDate ? { hideDueDate: true } : {}),
            ...(settings.hideWorkshop ? { hideWorkshop: true } : {}),
            // Снятый гриф и снятые подписи прежде терялись на этом фильтре и возвращались при открытии.
            ...(settings.hideApprover ? { hideApprover: true } : {}),
            ...(settings.hideSignatures ? { hideSignatures: true } : {}),
            ...(settings.hideCrewSignatures ? { hideCrewSignatures: true } : {}),
            ...(settings.hideSignatureBlocks?.length ? { hideSignatureBlocks: settings.hideSignatureBlocks } : {}),
            ...(settings.fontDirector ? { fontDirector: settings.fontDirector } : {}),
            ...(settings.fontTitle ? { fontTitle: settings.fontTitle } : {}),
            ...(settings.fontMeta ? { fontMeta: settings.fontMeta } : {}),
            ...(settings.fontCrew ? { fontCrew: settings.fontCrew } : {}),
            ...(settings.fontWorks ? { fontWorks: settings.fontWorks } : {}),
            ...(settings.fontSignatures ? { fontSignatures: settings.fontSignatures } : {}),
          };
          const next = { ...payload } as WorkOrderPayload;
          if (Object.keys(cleaned).length) next.printSettings = cleaned;
          else delete next.printSettings;
          patch(next);
        }}
        onPrint={(settings) => printWorkOrderCard(payload, settings)}
        onExport={(settings) => exportWorkOrderCard(payload, settings)}
        onMail={(settings) => mailWorkOrderCard(payload, settings)}
        onClose={() => setPrintDialogOpen(false)}
      />
    ) : null}
    {mailPayload ? (
      <MailComposeDialog
        subject={`${mailPayload.title} — Матрица`}
        summary={mailPayload.summary}
        body={mailPayload.body}
        attachment={{ kind: 'card', spec: mailPayload.spec }}
        onClose={() => setMailPayload(null)}
      />
    ) : null}
    {withdrawDialogOpen && payload ? (
      <div
        style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(0,0,0,0.4)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1000,
        }}
        onClick={() => setWithdrawDialogOpen(false)}
      >
        <div
          style={{
            background: 'var(--surface, #fff)',
            borderRadius: 8,
            padding: 16,
            width: 'min(92vw, 480px)',
            boxShadow: '0 8px 30px rgba(0,0,0,0.25)',
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <div style={{ fontWeight: 600, marginBottom: 8 }}>Отозвать наряд из работы</div>
          <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 8 }}>
            Укажите причину отзыва — она сохранится в наряде и будет видна в карточке (например: «картер утильный,
            ждём замену»).
          </div>
          <textarea
            autoFocus
            value={withdrawReason}
            onChange={(e) => setWithdrawReason(e.target.value)}
            rows={3}
            placeholder="Причина отзыва…"
            style={{
              width: '100%',
              boxSizing: 'border-box',
              padding: 8,
              border: '1px solid var(--border)',
              borderRadius: 6,
              resize: 'vertical',
              marginBottom: 12,
            }}
          />
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <Button variant="ghost" size="sm" onClick={() => setWithdrawDialogOpen(false)}>
              Отмена
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!withdrawReason.trim()}
              onClick={() => {
                setWithdrawDialogOpen(false);
                void withdrawFromWork(withdrawReason.trim());
              }}
            >
              Отозвать из работы
            </Button>
          </div>
        </div>
      </div>
    ) : null}
    </div>
  );
}

