import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ArrivalPlacement,
  DefectConductedVersionSummary,
  DefectOrigin,
  DefectPartHistoryEvent,
  PartLotRecord,
  WarehouseDocumentDetails,
  WarehouseDocumentLineDto,
  WarehouseDocumentType,
  WarehouseIncomingSourceType,
} from '@matricarmz/shared';
import {
  PART_LOT_IN_PLANT_STATES,
  PART_LOT_STATE_LABELS,
  parsePartSerialNumbers,
  tryParseWarehousePartNomenclatureMirror,
} from '@matricarmz/shared';
import {
  WAREHOUSE_INCOMING_SOURCE_LABELS,
  WAREHOUSE_WRITEOFF_REASON_CONTRACT_CODE,
  WAREHOUSE_WRITEOFF_REASON_CONTRACT_LABEL,
  warehouseIncomingSourceLabel,
} from '@matricarmz/shared';

import { Button } from '../components/Button.js';
// Кнопка «ИИваныч» в разделе — одна на всю программу (промт КАРМАНА #176, разрез 4).
import { AiSectionButton } from '../ai/AiSectionButton.js';
import { EntityReferenceField } from '../components/EntityReferenceField.js';
import { useConfirm } from '../components/ConfirmContext.js';
import { Input } from '../components/Input.js';
import { ListReorderHandle } from '../components/ListReorderHandle.js';
import { useListReorder } from '../hooks/useListReorder.js';
import { ListCount } from '../components/ListCount.js';
import { MailSendButton } from '../components/MailSendButton.js';
import { RowNumberCell, RowNumberHeaderCell } from '../components/RowNumberCell.js';
import { SearchSelect } from '../components/SearchSelect.js';
import { useRecentSelectOptions } from '../hooks/useRecentSelectOptions.js';
import { runNomenclatureCreateScenario } from '../utils/nomenclatureCreateScenario.js';
import { PARTS_PRESET } from './nomenclatureDirectoryPresets.js';
import { useWarehouseReferenceData } from '../hooks/useWarehouseReferenceData.js';
import { fetchWarehouseStockAllPages } from '../utils/warehousePagedFetch.js';
import { buildStockDocumentSnapshot } from '../utils/stockDocumentDirty.js';
import { withArrivalNote } from '../utils/engineOptionLabel.js';
import { escapeHtml, openPrintPreview } from '../utils/printPreview.js';
import { printSectionsToText } from '../utils/mailText.js';
import { formatMoscowDate } from '../utils/dateUtils.js';
import {
  lookupToSelectOptions,
  warehouseDocTypeLabel,
  warehouseDocumentStatusLabel,
  WAREHOUSE_DOC_TYPE_OPTIONS,
} from '../utils/warehouseUi.js';

type EditableLine = {
  id: string;
  lineNo: number;
  nomenclatureId: string | null;
  qty: string;
  price: string;
  unit: string;
  batch: string;
  note: string;
  warehouseId: string | null;
  fromWarehouseId: string | null;
  toWarehouseId: string | null;
  bookQty: string;
  actualQty: string;
  adjustmentQty: string;
  reason: string;
  /** Серийные номера строки: через запятую/перенос; пусто — деталь количественная. */
  serialNumbers: string;
  defectOrigin: DefectOrigin | null;
  /** Партия деталей и её этап для недоговорного списания брака/утиля. */
  partLotId: string | null;
  partLotFromState: string;
};

const INCOMING_DOC_TYPES: WarehouseDocumentType[] = [
  'inventory_opening',
  'purchase_receipt',
  'production_release',
  'repair_recovery',
  'engine_dismantling',
  'customer_supplied',
];

const INCOMING_SOURCE_OPTIONS: Array<{ id: WarehouseIncomingSourceType; label: string }> = Object.entries(
  WAREHOUSE_INCOMING_SOURCE_LABELS,
).map(([id, label]) => ({ id: id as WarehouseIncomingSourceType, label }));

/** Идентификатор договора — uuid. Всё прочее (старый свободный текст) — не договор. */
function isUuidLike(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function toEditableLine(line: WarehouseDocumentLineDto, index: number): EditableLine {
  let defectOrigin: DefectOrigin | null = null;
  let serialNumbers: string[] = [];
  let partLotId = '';
  let partLotFromState = '';
  try {
    const payload = line.payloadJson ? JSON.parse(line.payloadJson) as Record<string, unknown> : null;
    serialNumbers = parsePartSerialNumbers(payload?.serialNumbers ?? payload?.serials ?? payload?.serialNumber);
    if (typeof payload?.partLotId === 'string') partLotId = payload.partLotId.trim();
    if (typeof payload?.partLotFromState === 'string') partLotFromState = payload.partLotFromState.trim();
    const raw = payload?.defectOrigin;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const value = raw as Record<string, unknown>;
      const engineId = String(value.engineId ?? '').trim();
      const conductedVersionId = String(value.conductedVersionId ?? '').trim();
      const sourceLineIds = Array.isArray(value.sourceLineIds)
        ? value.sourceLineIds.map((entry) => String(entry ?? '').trim()).filter(Boolean)
        : [];
      if (engineId && conductedVersionId && sourceLineIds.length > 0) defectOrigin = { engineId, conductedVersionId, sourceLineIds };
    }
  } catch {
    defectOrigin = null;
  }
  return {
    id: String(line.id ?? `line-${index + 1}`),
    lineNo: Number(line.lineNo ?? index + 1),
    nomenclatureId: line.nomenclatureId ?? null,
    qty: String(line.qty ?? 0),
    price: line.price == null ? '' : String(line.price),
    unit: String(line.unit ?? ''),
    batch: String(line.batch ?? ''),
    note: String(line.note ?? ''),
    warehouseId: line.warehouseId ?? null,
    fromWarehouseId: line.fromWarehouseId ?? null,
    toWarehouseId: line.toWarehouseId ?? null,
    bookQty: line.bookQty == null ? '' : String(line.bookQty),
    actualQty: line.actualQty == null ? '' : String(line.actualQty),
    adjustmentQty: line.adjustmentQty == null ? '' : String(line.adjustmentQty),
    reason: line.reason ?? '',
    serialNumbers: serialNumbers.join(', '),
    defectOrigin,
    partLotId: partLotId || null,
    partLotFromState,
  };
}

function createEmptyLine(index: number): EditableLine {
  return {
    id: `new-${index + 1}-${Date.now()}`,
    lineNo: index + 1,
    nomenclatureId: null,
    qty: '1',
    price: '',
    unit: '',
    batch: '',
    note: '',
    warehouseId: null,
    fromWarehouseId: null,
    toWarehouseId: null,
    bookQty: '',
    actualQty: '',
    adjustmentQty: '',
    reason: '',
    serialNumbers: '',
    defectOrigin: null,
    partLotId: null,
    partLotFromState: '',
  };
}

function normalizeLineOrder(lines: EditableLine[]): EditableLine[] {
  return lines.map((line, index) => ({ ...line, lineNo: index + 1 }));
}

export function StockDocumentDetailsPage(props: {
  id: string;
  canEdit: boolean;
  /** Сторно проведённого документа — сервер требует movements.revert (admin-only), не erp.documents.* */
  canRevert?: boolean;
  /** Быстрое создание детали (шаблон подставится автоматически по имени, как в Производстве) */
  canCreateParts?: boolean;
  onOpenCounterparty?: (id: string) => void;
  onOpenEngine?: (id: string) => void;
  onOpenWorkOrder?: (id: string) => void;
  onOpenNomenclature?: (id: string) => void;
  onOpenWarehouse?: (id: string) => void;
  onClose: () => void;
}) {
  const { confirm, promptText } = useConfirm();
  const { lookups, nomenclature, error: refsError, refresh: refreshRefs } = useWarehouseReferenceData({ loadNomenclature: true });
  const { pushRecent, withRecents } = useRecentSelectOptions(`matrica:stock-doc-recents:${props.id}`, 8);
  const [status, setStatus] = useState('');
  const [document, setDocument] = useState<WarehouseDocumentDetails | null>(null);
  const [docNo, setDocNo] = useState('');
  const [docDate, setDocDate] = useState('');
  const [docType, setDocType] = useState<WarehouseDocumentType>('stock_receipt');
  const [warehouseId, setWarehouseId] = useState<string | null>('default');
  const [expectedDate, setExpectedDate] = useState('');
  const [sourceType, setSourceType] = useState<WarehouseIncomingSourceType>('supplier_purchase');
  const [sourceRef, setSourceRef] = useState('');
  const [contractId, setContractId] = useState('');
  const [reason, setReason] = useState('');
  const [counterpartyId, setCounterpartyId] = useState<string | null>(null);
  const [engineId, setEngineId] = useState<string | null>(null);
  const [workOrderId, setWorkOrderId] = useState<string | null>(null);
  const [workOrderNo, setWorkOrderNo] = useState('');
  const [engineOptions, setEngineOptions] = useState<Array<{ id: string; label: string }>>([]);
  const [workOrderOptions, setWorkOrderOptions] = useState<Array<{ id: string; label: string; number: string }>>([]);
  const [defectVersions, setDefectVersions] = useState<DefectConductedVersionSummary[]>([]);
  const [defectHistory, setDefectHistory] = useState<DefectPartHistoryEvent[]>([]);
  const [lines, setLines] = useState<EditableLine[]>([]);
  const [partLots, setPartLots] = useState<PartLotRecord[]>([]);
  const [incomingSaveStatus, setIncomingSaveStatus] = useState<'draft' | 'planned'>('draft');
  const isIncoming = INCOMING_DOC_TYPES.includes(docType);
  // Ф3 (G3): адресная выдача/списание — привязка к двигателю/наряду (опциональная, анти-бюрократия).
  const isAddressable = docType === 'stock_issue' || docType === 'stock_writeoff';
  const isDefectLinkedIncoming = docType === 'purchase_receipt' || docType === 'customer_supplied';
  const needsEngineReference = isAddressable || isDefectLinkedIncoming;
  const isWriteoff = docType === 'stock_writeoff';

  // Промт КАРМАНА #877, п.9: договор выбирается из справочника, а не вписывается строкой.
  const contractOptions = useMemo(() => lookupToSelectOptions(lookups.contracts), [lookups.contracts]);
  // Промт КАРМАНА #877, п.14: у списания по договору своя причина в справочнике причин списания.
  const contractWriteoffReason = useMemo(() => {
    const raw = lookups.writeoffReasons.find(
      (row) => String(row.code ?? '') === WAREHOUSE_WRITEOFF_REASON_CONTRACT_CODE,
    );
    return raw ? { id: raw.id, label: raw.label } : null;
  }, [lookups.writeoffReasons]);
  const contractSelected = Boolean(contractId.trim());
  const writeoffByContract = isWriteoff && contractSelected;
  /** Недоговорное списание: оператор явно указывает партию и этап списания. */
  const showPartLotLink = isWriteoff && !contractSelected;
  const contractLabel = contractOptions.find((option) => option.id === contractId)?.label ?? '';
  // Сохраняем договор только как идентификатор: сервер проверяет, что такой договор есть
  // (промт КАРМАНА #877, п.9). Старый свободный текст в этом поле — не договор.
  const contractIdToSave = isUuidLike(contractId.trim()) ? contractId.trim() : '';

  // Несохранённые изменения: «Провести» не пересохраняет шапку/строки, поэтому перед
  // проведением предупреждаем оператора. baseline снимается сразу после load().
  const editSnapshot = useMemo(
    () =>
      buildStockDocumentSnapshot({
        docNo,
        docDate,
        docType,
        warehouseId,
        expectedDate,
        sourceType,
        sourceRef,
        contractId,
        reason,
        counterpartyId,
        engineId,
        workOrderId,
        lines,
      }),
    [docNo, docDate, docType, warehouseId, expectedDate, sourceType, sourceRef, contractId, reason, counterpartyId, engineId, workOrderId, lines],
  );
  const cleanSnapshotRef = useRef<string | null>(null);
  const armBaselineRef = useRef(false);
  const [isDirty, setIsDirty] = useState(false);
  useEffect(() => {
    if (armBaselineRef.current) {
      armBaselineRef.current = false;
      cleanSnapshotRef.current = editSnapshot;
      setIsDirty(false);
      return;
    }
    setIsDirty(cleanSnapshotRef.current !== null && editSnapshot !== cleanSnapshotRef.current);
  }, [editSnapshot]);

  const load = useCallback(async () => {
    armBaselineRef.current = true;
    try {
      setStatus('Загрузка документа...');
      const docRes = await window.matrica.warehouse.documentGet(props.id);
      if (!docRes?.ok) {
        setStatus(`Ошибка: ${String(docRes?.error ?? 'не удалось загрузить документ')}`);
        return;
      }
      const nextDocument = docRes.document;
      setDocument(nextDocument);
      setDocNo(String(nextDocument.header.docNo ?? ''));
      setDocType((nextDocument.header.docType ?? 'stock_receipt') as WarehouseDocumentType);
      setDocDate(nextDocument.header.docDate ? new Date(Number(nextDocument.header.docDate)).toISOString().slice(0, 10) : '');
      setWarehouseId(nextDocument.header.warehouseId ?? 'default');
      const expectedMs = Number(nextDocument.header.expectedDate ?? nextDocument.header.docDate ?? 0);
      setExpectedDate(expectedMs ? new Date(expectedMs).toISOString().slice(0, 10) : '');
      const nextSourceType = String(nextDocument.header.sourceType ?? '').trim();
      setSourceType(
        (nextSourceType || (nextDocument.header.docType === 'inventory_opening' ? 'opening_balance' : 'supplier_purchase')) as WarehouseIncomingSourceType,
      );
      setSourceRef(String(nextDocument.header.sourceRef ?? ''));
      setContractId(String(nextDocument.header.contractId ?? ''));
      setReason(nextDocument.header.reason ?? '');
      setCounterpartyId(nextDocument.header.counterpartyId ?? null);
      setEngineId(nextDocument.header.engineId ?? null);
      setWorkOrderId(nextDocument.header.workOrderId ?? null);
      setWorkOrderNo(String(nextDocument.header.workOrderNo ?? ''));
      setLines((nextDocument.lines ?? []).map((line, index) => toEditableLine(line, index)));
      if (INCOMING_DOC_TYPES.includes((nextDocument.header.docType ?? 'stock_receipt') as WarehouseDocumentType)) {
        setIncomingSaveStatus(nextDocument.header.status === 'planned' ? 'planned' : 'draft');
      } else {
        setIncomingSaveStatus('draft');
      }
      setStatus('');
    } catch (e) {
      setStatus(`Ошибка: ${String(e)}`);
    }
  }, [props.id]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!isIncoming) return;
    if (docType === 'inventory_opening' && sourceType !== 'opening_balance') setSourceType('opening_balance');
    if (!['draft', 'planned'].includes(incomingSaveStatus)) setIncomingSaveStatus('draft');
  }, [docType, incomingSaveStatus, isIncoming, sourceType]);

  // Промт КАРМАНА #877, п.8: приход с договором — это «оприходование по контракту»,
  // а не приход от поставщика. Выбрали договор — режим прихода переключился сам.
  useEffect(() => {
    if (!isIncoming || docType === 'inventory_opening') return;
    if (!contractId.trim()) return;
    if (sourceType !== 'contract_receipt') setSourceType('contract_receipt');
  }, [contractId, docType, isIncoming, sourceType]);

  // Промт КАРМАНА #877, п.9: договор — ссылка на справочник. Старые документы хранили
  // в этом поле свободный текст («20/ГОЗ-25»); такой текст договором не является, но
  // он и не должен ломать сохранение документа. Поэтому: узнаём договор по номеру —
  // и подставляем его id, а ненайденный текст снимаем (ссылка была ненастоящей).
  useEffect(() => {
    const raw = contractId.trim();
    if (!raw) return;
    if (lookups.contracts.length === 0) return; // справочник ещё едет — не трогаем поле
    if (lookups.contracts.some((option) => option.id === raw)) return; // уже канонический id
    const byNumber = lookups.contracts.find(
      (option) => String(option.code ?? '').trim() === raw || String(option.label ?? '').trim() === raw,
    );
    if (byNumber) {
      setContractId(byNumber.id);
      return;
    }
    setContractId('');
    setStatus('Договор из этого документа не найден в справочнике — ссылка снята, выберите договор заново.');
  }, [contractId, lookups.contracts]);

  // Промт КАРМАНА #877, п.14: списание по договору выбирает СВОЮ причину («Списание по
  // договору»); чужие причины при выбранном договоре недоступны.
  useEffect(() => {
    if (!isWriteoff) return;
    if (!contractId.trim()) return;
    if (!contractWriteoffReason) return;
    if (reason !== contractWriteoffReason.id) setReason(contractWriteoffReason.id);
  }, [contractId, contractWriteoffReason, isWriteoff, reason]);

  useEffect(() => {
    if (!isWriteoff || contractSelected) return;
    let cancelled = false;
    void (async () => {
      try {
        const result = await window.matrica.partLots.list({});
        if (!cancelled) setPartLots(result?.ok && Array.isArray(result.rows) ? result.rows : []);
      } catch {
        if (!cancelled) setPartLots([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [contractSelected, isWriteoff]);

  useEffect(() => {
    if (!isWriteoff || !contractSelected) return;
    setLines((current) => {
      if (!current.some((line) => line.partLotId || line.partLotFromState)) return current;
      return current.map((line) => ({ ...line, partLotId: null, partLotFromState: '' }));
    });
  }, [contractSelected, isWriteoff]);

  // Ф3 (G3): справочники двигателей/нарядов подгружаются лениво для адресных и связанных с дефектовкой типов.
  // Нет прав на разделы — селекты остаются пустыми, привязка просто недоступна (не ошибка).
  const addressableRefsLoaded = useRef(false);
  useEffect(() => {
    if (!needsEngineReference || addressableRefsLoaded.current) return;
    addressableRefsLoaded.current = true;
    void (async () => {
      try {
        const engines = await window.matrica.engines.list();
        if (Array.isArray(engines)) {
          setEngineOptions(
            engines.map((e: { id: string; engineNumber?: string; internalNumberFull?: string; engineBrand?: string; arrival?: ArrivalPlacement }) => {
              const num = String(e.engineNumber ?? '').trim() || String(e.internalNumberFull ?? '').trim() || '(без номера)';
              const brand = String(e.engineBrand ?? '').trim();
              // Пометка заезда: детали адресуются в конкретный заезд, а не «в номер».
              return { id: String(e.id), label: withArrivalNote(brand ? `${num} — ${brand}` : num, e.arrival) };
            }),
          );
        }
      } catch {
        // engines.view отсутствует — селект остаётся пустым
      }
      try {
        const wo = await window.matrica.workOrders.list();
        if (wo?.ok && Array.isArray(wo.rows)) {
          const rows = [...wo.rows].sort((a, b) => Number(b.workOrderNumber ?? 0) - Number(a.workOrderNumber ?? 0));
          setWorkOrderOptions(
            rows.map((r) => {
              const num = String(r.workOrderNumber ?? '');
              const engine = [String(r.engineBrand ?? '').trim(), String(r.engineNumber ?? '').trim()].filter(Boolean).join(' ');
              const closed = String(r.status ?? '') === 'closed' ? ' · закрыт' : '';
              return { id: String(r.id), number: num, label: `№${num}${engine ? ` · ${engine}` : ''}${closed}` };
            }),
          );
        }
      } catch {
        // work_orders.view отсутствует — селект остаётся пустым
      }
    })();
  }, [needsEngineReference]);

  useEffect(() => {
    if (!isDefectLinkedIncoming || !engineId) {
      setDefectVersions([]);
      setDefectHistory([]);
      return;
    }
    let cancelled = false;
    void Promise.all([
      window.matrica.warehouse.defectVersions(engineId),
      window.matrica.warehouse.defectHistory(engineId),
    ]).then(([versions, history]) => {
      if (cancelled) return;
      setDefectVersions(versions.ok ? versions.versions : []);
      setDefectHistory(history.ok ? history.events : []);
    }).catch(() => {
      if (!cancelled) {
        setDefectVersions([]);
        setDefectHistory([]);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [engineId, isDefectLinkedIncoming]);

  const canEditDocument = props.canEdit && document?.header.status === 'draft';
  const isTransfer = docType === 'stock_transfer';
  const isInventory = docType === 'stock_inventory';
  // Серийные номера строки: все приходные типы (включая «Приход» stock_receipt),
  // перемещение и возврат из сборки — сервер принимает их в этих ветках проводки.
  const showSerials = !isInventory && (isIncoming || isTransfer || docType === 'stock_receipt' || docType === 'assembly_return');

  const totals = useMemo(
    () =>
      lines.reduce(
        (acc, line) => {
          acc.qty += Number(line.qty || 0);
          if (isInventory) {
            const book = Number(line.bookQty || 0);
            const actual = Number(line.actualQty || 0);
            acc.delta += actual - book;
          }
          return acc;
        },
        { qty: 0, delta: 0 },
      ),
    [isInventory, lines],
  );

  function updateLine(index: number, patch: Partial<EditableLine>) {
    setLines((prev) => prev.map((line, lineIndex) => (lineIndex === index ? { ...line, ...patch } : line)));
  }

  function changeContractId(value: string | null | undefined) {
    const next = value ?? '';
    setContractId(next);
    if (next.trim() && isWriteoff) {
      setLines((current) => current.map((line) => ({ ...line, partLotId: null, partLotFromState: '' })));
    }
  }

  async function loadInventoryLines() {
    if (!warehouseId) {
      setStatus('Для загрузки остатков выберите склад в шапке документа.');
      return;
    }
    setStatus('Загрузка остатков для инвентаризации...');
    let stockRows: Awaited<ReturnType<typeof fetchWarehouseStockAllPages>>;
    try {
      stockRows = await fetchWarehouseStockAllPages({ warehouseId });
    } catch (e) {
      setStatus(`Ошибка: ${String(e)}`);
      return;
    }
    const nextLines = stockRows
      .filter((row) => row.nomenclatureId)
      .map((row, index) => ({
        id: `inventory-${row.id}-${index}`,
        lineNo: index + 1,
        nomenclatureId: row.nomenclatureId ?? null,
        qty: '0',
        price: '',
        unit: '',
        batch: '',
        note: '',
        warehouseId: row.warehouseId ?? warehouseId,
        fromWarehouseId: null,
        toWarehouseId: null,
        bookQty: String(Number(row.qty ?? 0)),
        actualQty: String(Number(row.qty ?? 0)),
        adjustmentQty: '',
        reason: '',
        serialNumbers: '',
        defectOrigin: null,
        partLotId: null,
        partLotFromState: '',
      }));
    setLines(nextLines);
    setStatus(nextLines.length ? 'Остатки загружены. Укажите фактическое количество.' : 'На выбранном складе нет остатков.');
  }

  function validateDocument(): string | null {
    if (!docNo.trim()) return 'Укажите номер документа.';
    if (!docDate) return 'Укажите дату документа.';
    if (isIncoming) {
      if (!expectedDate) return 'Для документа прихода укажите ожидаемую дату.';
      if (!sourceType) return 'Для документа прихода укажите источник.';
      if (docType === 'inventory_opening' && (counterpartyId || contractId.trim())) {
        return 'Для inventory_opening не заполняются контрагент и договор.';
      }
    }
    // Промт КАРМАНА #877, п.14: списание по договору — только со своей причиной.
    // Если причина ещё не приехала в локальный справочник (синк не успел), сервер
    // проставит её сам — блокировать сохранение тут нельзя.
    if (isWriteoff && contractId.trim() && contractWriteoffReason && reason !== contractWriteoffReason.id) {
      return `Для списания по договору выберите причину «${WAREHOUSE_WRITEOFF_REASON_CONTRACT_LABEL}».`;
    }
    if (lines.length === 0) return 'Добавьте хотя бы одну строку документа.';
    if (docType === 'customer_supplied' && !engineId) return 'Для давальческого прихода выберите двигатель.';
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (!line) continue;
      if (!line.nomenclatureId) return `В строке ${index + 1} не выбрана номенклатура.`;
      if (!isInventory && Number(line.qty || 0) <= 0) return `В строке ${index + 1} количество должно быть больше нуля.`;
      const serials = parsePartSerialNumbers(line.serialNumbers);
      if (serials.length > 0 && !isInventory) {
        const qty = Math.trunc(Number(line.qty || 0));
        if (qty > 0 && serials.length !== qty) {
          return `В строке ${index + 1} серийных номеров ${serials.length}, а количество ${qty} — число номеров должно совпадать.`;
        }
      }
      if (!isTransfer && !isInventory && !(line.warehouseId || warehouseId)) return `В строке ${index + 1} не указан склад.`;
      if (isTransfer) {
        if (!(line.fromWarehouseId || warehouseId) || !line.toWarehouseId) return `В строке ${index + 1} заполните склады перемещения.`;
        if ((line.fromWarehouseId || warehouseId) === line.toWarehouseId) return `В строке ${index + 1} склады отправителя и получателя совпадают.`;
      }
      if (isInventory) {
        const hasBook = line.bookQty.trim().length > 0;
        const hasActual = line.actualQty.trim().length > 0;
        const hasAdjustment = line.adjustmentQty.trim().length > 0;
        if (!line.warehouseId && !warehouseId) return `В строке ${index + 1} не указан склад инвентаризации.`;
        if (!hasAdjustment && (!hasBook || !hasActual)) return `В строке ${index + 1} заполните учет, факт или корректировку.`;
      }
      if (docType === 'customer_supplied' && !line.defectOrigin) {
        return `В строке ${index + 1} выберите исходную строку проведённой дефектовки.`;
      }
      if (showPartLotLink && (line.partLotId || line.partLotFromState)) {
        if (!line.partLotId) return `В строке ${index + 1} выберите партию`;
        if (!line.partLotFromState) return `В строке ${index + 1} выберите этап списания партии`;
      }
    }
    return null;
  }

  // СТРОКИ СКЛАДСКОГО ДОКУМЕНТА — по общему киту (промт КАРМАНА #67). Номера строк
  // (lineNo) следуют за порядком — иначе печать и отчёты покажут старый порядок.
  const linesReorder = useListReorder({
    rows: lines,
    canReorder: canEditDocument,
    onReorder: (rows) => {
      setLines(normalizeLineOrder(rows));
    },
  });

  function toDocumentLineInput(line: EditableLine) {
    const payload: Record<string, unknown> = {};
    if (line.defectOrigin) payload.defectOrigin = line.defectOrigin;
    const serials = parsePartSerialNumbers(line.serialNumbers);
    if (serials.length > 0) payload.serialNumbers = serials;
    if (showPartLotLink && line.partLotId) {
      payload.partLotId = line.partLotId;
      if (line.partLotFromState) payload.partLotFromState = line.partLotFromState;
    }
    return {
      qty: Number(line.qty || 0),
      ...(line.price.trim() ? { price: Number(line.price), cost: Number(line.price) } : {}),
      ...(line.nomenclatureId ? { nomenclatureId: line.nomenclatureId } : {}),
      ...(line.unit.trim() ? { unit: line.unit.trim() } : {}),
      ...(line.batch.trim() ? { batch: line.batch.trim() } : {}),
      ...(line.note.trim() ? { note: line.note.trim() } : {}),
      ...(line.warehouseId ? { warehouseId: line.warehouseId } : {}),
      ...(line.fromWarehouseId ? { fromWarehouseId: line.fromWarehouseId } : {}),
      ...(line.toWarehouseId ? { toWarehouseId: line.toWarehouseId } : {}),
      ...(line.bookQty.trim() ? { bookQty: Number(line.bookQty) } : {}),
      ...(line.actualQty.trim() ? { actualQty: Number(line.actualQty) } : {}),
      ...(line.adjustmentQty.trim() ? { adjustmentQty: Number(line.adjustmentQty) } : {}),
      ...(line.reason.trim() ? { reason: line.reason.trim() } : {}),
      ...(Object.keys(payload).length > 0 ? { payloadJson: JSON.stringify(payload) } : {}),
    };
  }

  async function saveDocument(): Promise<boolean> {
    const error = validateDocument();
    if (error) {
      setStatus(`Ошибка: ${error}`);
      return false;
    }
    const result = await window.matrica.warehouse.documentCreate({
      id: props.id,
      docType,
      status: 'draft',
      docNo: docNo.trim(),
      docDate: new Date(`${docDate}T00:00:00`).getTime(),
      header: {
        warehouseId: warehouseId ?? null,
        ...(isIncoming ? { expectedDate: new Date(`${expectedDate}T00:00:00`).getTime() } : {}),
        ...(isIncoming ? { sourceType } : {}),
        ...(isIncoming && sourceRef.trim() ? { sourceRef: sourceRef.trim() } : {}),
        ...((isIncoming || isWriteoff) && contractIdToSave ? { contractId: contractIdToSave } : {}),
        reason: reason.trim() || null,
        counterpartyId,
        ...(needsEngineReference
          ? {
              engineId: engineId ?? null,
              ...(isAddressable ? { workOrderId: workOrderId ?? null, workOrderNo: workOrderNo.trim() || null } : {}),
            }
          : {}),
      },
      lines: lines.map(toDocumentLineInput),
    });
    if (!result?.ok) {
      setStatus(`Ошибка: ${String(result?.error ?? 'не удалось сохранить документ')}`);
      return false;
    }
    if (isIncoming && incomingSaveStatus === 'planned') {
      const planResult = await window.matrica.warehouse.documentPlan(props.id);
      if (!planResult?.ok) {
        setStatus(`Ошибка: ${String(planResult?.error ?? 'документ сохранён, но не удалось перевести в planned')}`);
        await load();
        return false;
      }
      setStatus('Документ сохранен и переведен в статус planned.');
      await load();
      return true;
    }
    setStatus('Документ сохранен.');
    await load();
    return true;
  }

  async function postDocument() {
    // «Провести» — это переход статуса, не пересохранение документа.
    // Раньше тут был принудительный documentCreate({status:'draft'}) перед documentPost — он:
    //   1) перебивал planned-статус приходного документа на draft (после чего backend отказывал
    //      проводить «Документ прихода можно провести только из статуса planned»);
    //   2) менял header.updatedAt в БД, а documentPost получал устаревший expectedUpdatedAt из
    //      state — backend отвечал «Конфликт обновления».
    // Если у пользователя есть несохранённые изменения в строках/шапке, он должен сначала
    // нажать «Сохранить» (для приходных — выбрать «Запланировано»), потом «Провести».
    if (isDirty) {
      const save = await confirm({
        title: 'Несохранённые изменения',
        detail:
          'В документе есть несохранённые изменения — они не попадут в проведённый документ.\n' +
          'Сохраните документ' +
          (isIncoming ? ' (для прихода — со статусом «Запланировано»)' : '') +
          ', затем снова нажмите «Провести».',
        confirmLabel: 'Сохранить',
        cancelLabel: 'Отмена',
        confirmTone: 'info',
      });
      if (save) await saveDocument();
      return;
    }
    const result = await window.matrica.warehouse.documentPost({
      id: props.id,
      ...(document?.header?.updatedAt != null ? { expectedUpdatedAt: Number(document.header.updatedAt) } : {}),
    });
    if (!result?.ok) {
      setStatus(`Ошибка: ${String(result?.error ?? 'не удалось провести документ')}`);
      return;
    }
    setStatus(result.queued ? 'Команда на проведение поставлена в очередь.' : 'Документ проведен.');
    await load();
  }

  async function planDocument() {
    const error = validateDocument();
    if (error) {
      setStatus(`Ошибка: ${error}`);
      return;
    }
    const saveResult = await window.matrica.warehouse.documentCreate({
      id: props.id,
      docType,
      status: 'draft',
      docNo: docNo.trim(),
      docDate: new Date(`${docDate}T00:00:00`).getTime(),
      header: {
        warehouseId: warehouseId ?? null,
        ...(isIncoming ? { expectedDate: new Date(`${expectedDate}T00:00:00`).getTime() } : {}),
        ...(isIncoming ? { sourceType } : {}),
        ...(isIncoming && sourceRef.trim() ? { sourceRef: sourceRef.trim() } : {}),
        ...((isIncoming || isWriteoff) && contractIdToSave ? { contractId: contractIdToSave } : {}),
        reason: reason.trim() || null,
        counterpartyId,
        ...(needsEngineReference
          ? {
              engineId: engineId ?? null,
              ...(isAddressable ? { workOrderId: workOrderId ?? null, workOrderNo: workOrderNo.trim() || null } : {}),
            }
          : {}),
      },
      lines: lines.map(toDocumentLineInput),
    });
    if (!saveResult?.ok) {
      setStatus(`Ошибка: ${String(saveResult?.error ?? 'не удалось сохранить документ перед планированием')}`);
      return;
    }
    const result = await window.matrica.warehouse.documentPlan(props.id);
    if (!result?.ok) {
      setStatus(`Ошибка: ${String(result?.error ?? 'не удалось перевести документ в planned')}`);
      return;
    }
    setStatus('Документ переведен в статус planned.');
    await load();
  }

  // Ф4 (G5): сторно проведённого документа — сервер создаёт авто-документ с зеркальными движениями.
  async function reverseDocument() {
    const go = await confirm({
      title: 'Сторнировать документ?',
      detail:
        `Будет создан сторно-документ с зеркальными движениями по всем строкам регистра. ` +
        `Исходный документ останется проведённым и получит пометку «сторнирован». Операция необратима.`,
      confirmLabel: 'Сторнировать',
      cancelLabel: 'Отмена',
      confirmTone: 'danger',
    });
    if (!go) return;
    const result = await window.matrica.warehouse.documentReverse({
      id: props.id,
      ...(document?.header?.updatedAt != null ? { expectedUpdatedAt: Number(document.header.updatedAt) } : {}),
    });
    if (!result?.ok) {
      setStatus(`Ошибка: ${String(result?.error ?? 'не удалось сторнировать документ')}`);
      return;
    }
    setStatus(`Создан сторно-документ ${result.docNo}.`);
    await load();
  }

  async function cancelDocument() {
    const result = await window.matrica.warehouse.documentCancel({
      id: props.id,
      ...(document?.header?.updatedAt != null ? { expectedUpdatedAt: Number(document.header.updatedAt) } : {}),
    });
    if (!result?.ok) {
      setStatus(`Ошибка: ${String(result?.error ?? 'не удалось отменить документ')}`);
      return;
    }
    setStatus(result.queued ? 'Команда на отмену поставлена в очередь.' : 'Документ отменен.');
    await load();
  }

  // Ф3 (G11): печать требования-накладной (расход) / акта списания из карточки — печатается
  // текущее состояние экрана (для непроведённого — черновик как пикинг-лист, это осознанно).
  // Форма описывается один раз — её же берёт выгрузка в Word, иначе сборщики разъедутся.
  function buildIssueDocumentForm() {
    const nomenclatureById = new Map(nomenclature.map((item) => [String(item.id), item]));
    const warehouseLabel = warehouseOptions.find((o) => o.id === warehouseId)?.label ?? '';
    const counterpartyLabel = counterpartyOptions.find((o) => o.id === counterpartyId)?.label ?? '';
    const engineLabel = engineOptions.find((o) => o.id === engineId)?.label ?? '';
    const reasonText = isWriteoff ? (writeoffReasonOptions.find((o) => o.id === reason)?.label ?? reason) : reason;
    const title = isWriteoff ? `Акт списания № ${docNo}` : `Требование-накладная № ${docNo}`;
    // Заголовок листа печатается секцией, а не живёт шапкой окна: в окне печати h1 — в зоне
    // `.no-print`, и без этой секции ни бумага, ни файл Word не носят номера документа.
    // Тот же приём у наряда («Заголовок») и табеля («Шапка листа»).
    const titleHtml = `<div style="text-align:center;font-size:18px;font-weight:700;line-height:1.25;">${escapeHtml(title)}</div>`;
    const docDateMs = docDate ? new Date(`${docDate}T00:00:00`).getTime() : null;

    const mainRows: Array<[string, string]> = [
      ['Дата', docDateMs ? formatMoscowDate(docDateMs) : '—'],
      ['Склад', warehouseLabel || '—'],
      ...(isWriteoff ? ([['Причина списания', reasonText || '—']] as Array<[string, string]>) : []),
      ...(!isWriteoff && reasonText ? ([['Основание', reasonText]] as Array<[string, string]>) : []),
      ...(engineLabel ? ([['Двигатель', engineLabel]] as Array<[string, string]>) : []),
      ...(workOrderNo.trim() ? ([['Наряд', `№ ${workOrderNo.trim()}`]] as Array<[string, string]>) : []),
      ...(counterpartyLabel ? ([['Контрагент', counterpartyLabel]] as Array<[string, string]>) : []),
      ...(contractLabel ? ([['Договор', contractLabel]] as Array<[string, string]>) : []),
      ['Статус', warehouseDocumentStatusLabel(document?.header.status ?? 'draft')],
    ];
    const mainHtml = `<table><tbody>${mainRows
      .map(([k, v]) => `<tr><th style="text-align:left;white-space:nowrap;">${escapeHtml(k)}</th><td>${escapeHtml(v)}</td></tr>`)
      .join('')}</tbody></table>`;

    const linesHtml = `<table>
  <thead><tr><th>№</th><th>Номенклатура</th><th>Код</th><th>Ед.</th><th>Кол-во</th></tr></thead>
  <tbody>${
    lines
      .map((line, idx) => {
        const nom = line.nomenclatureId ? nomenclatureById.get(String(line.nomenclatureId)) : null;
        return `<tr>
  <td>${idx + 1}</td>
  <td>${escapeHtml(String(nom?.name ?? line.note ?? '—'))}</td>
  <td>${escapeHtml(String(nom?.code ?? ''))}</td>
  <td>${escapeHtml(line.unit || 'шт')}</td>
  <td style="text-align:right;">${escapeHtml(line.qty || '0')}</td>
</tr>`;
      })
      .join('\n') || '<tr><td colspan="5" class="muted">Нет строк</td></tr>'
  }</tbody>
</table>`;

    const signHtml = isWriteoff
      ? `<div style="margin-top:18px;">
  <div><b>Составил:</b> ______________________ (Ф.И.О., подпись)</div>
  <div style="margin-top:10px;"><b>Утвердил:</b> ______________________ (Ф.И.О., подпись)</div>
</div>`
      : `<div style="margin-top:18px;">
  <div><b>Отпустил (кладовщик):</b> ______________________ (Ф.И.О., подпись)</div>
  <div style="margin-top:10px;"><b>Получил:</b> ______________________ (Ф.И.О., подпись)</div>
</div>`;

    return {
      title,
      ...(docDateMs ? { subtitle: `Дата: ${formatMoscowDate(docDateMs)}` } : {}),
      sections: [
        { id: 'title', title: 'Заголовок', html: titleHtml, hideTitle: true },
        { id: 'main', title: 'Основное', html: mainHtml },
        { id: 'lines', title: 'Позиции', html: linesHtml },
        { id: 'sign', title: 'Подписи', html: signHtml },
      ],
    };
  }

  function printIssueDocument() {
    openPrintPreview(buildIssueDocumentForm());
  }

  /**
   * Выгрузка накладной в Word: секции берутся у печати (`buildIssueDocumentForm`), поэтому файл
   * повторяет лист; собирает файл main-процесс, он же ведёт «Сохранить как…».
   */
  async function exportIssueDocumentToWord() {
    const form = buildIssueDocumentForm();
    await window.matrica.exports.card({
      title: form.title,
      fileBaseName: form.title,
      sections: form.sections,
    });
  }

  const nomenclatureOptions = useMemo(
    () =>
      withRecents(
        'nomenclatureId',
        nomenclature.map((item) => ({ id: item.id, label: `${item.name} (${item.code})` })),
      ),
    [nomenclature, withRecents],
  );
  const nomenclatureCodeById = useMemo(
    () => new Map(nomenclature.map((item) => [String(item.id), String(item.code ?? '')])),
    [nomenclature],
  );
  const warehouseOptions = useMemo(() => withRecents('warehouseId', lookupToSelectOptions(lookups.warehouses)), [lookups.warehouses, withRecents]);
  const counterpartyOptions = useMemo(
    () => withRecents('counterpartyId', lookupToSelectOptions(lookups.counterparties)),
    [lookups.counterparties, withRecents],
  );
  const writeoffReasonOptions = useMemo(
    () => withRecents('writeoffReason', lookupToSelectOptions(lookups.writeoffReasons)),
    [lookups.writeoffReasons, withRecents],
  );
  const writeoffReasonOptionsForForm = writeoffByContract
    ? contractWriteoffReason
      ? [contractWriteoffReason]
      : []
    : writeoffReasonOptions;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {/* ИИваныч в разделе (промт КАРМАНА #176, разрез 4): кнопка в панели действий
            карточки, рядом с прочими действиями. */}
        <AiSectionButton section="stock_documents" />
        {canEditDocument ? <Button onClick={() => void saveDocument()}>Сохранить</Button> : null}
        {canEditDocument ? (
          <Button
            onClick={() =>
              void (async () => {
                const ok = await saveDocument();
                if (ok) props.onClose();
              })()
            }
          >
            Сохранить и выйти
          </Button>
        ) : null}
        {canEditDocument && isIncoming ? <Button onClick={() => void planDocument()}>Запланировать</Button> : null}
        {props.canEdit && ((isIncoming && document?.header.status === 'planned') || (!isIncoming && document?.header.status === 'draft')) ? (
          <Button onClick={() => void postDocument()}>Провести</Button>
        ) : null}
        {canEditDocument ? (
          <Button variant="ghost" style={{ color: 'var(--danger)' }} onClick={() => void cancelDocument()}>
            Отменить документ
          </Button>
        ) : null}
        {props.canRevert && document?.header.status === 'posted' && !document?.header.reversedByDocumentId && !document?.header.reversalOfId ? (
          <Button variant="ghost" style={{ color: 'var(--danger)' }} onClick={() => void reverseDocument()}>
            Сторнировать
          </Button>
        ) : null}
        {canEditDocument ? (
          <Button variant="ghost" onClick={() => setLines((prev) => [...prev, createEmptyLine(prev.length)])}>
            Добавить строку
          </Button>
        ) : null}
        {canEditDocument && isInventory ? (
          <Button variant="ghost" onClick={() => void loadInventoryLines()}>
            Заполнить по остаткам
          </Button>
        ) : null}
        {isAddressable ? (
          <Button variant="ghost" onClick={() => printIssueDocument()}>
            {isWriteoff ? 'Печать: акт списания' : 'Печать: требование-накладная'}
          </Button>
        ) : null}
        {isAddressable ? (
          <Button
            variant="ghost"
            data-stock-print-export="word"
            title="Сохранить форму в Word: те же разделы, что у печати"
            onClick={() => void exportIssueDocumentToWord()}
          >
            В Word
          </Button>
        ) : null}
        {isAddressable ? (
          <MailSendButton
            dataAttr="stock-document"
            subject={`${isWriteoff ? 'Акт списания' : 'Требование-накладная'}${docNo ? ` №${docNo}` : ''} — Матрица`}
            summary={() => {
              const form = buildIssueDocumentForm();
              return [form.title, ...(form.subtitle ? [form.subtitle] : [])];
            }}
            body={() => printSectionsToText(buildIssueDocumentForm().sections)}
            attachment={() => {
              const form = buildIssueDocumentForm();
              return { kind: 'card', spec: { title: form.title, fileBaseName: form.title, sections: form.sections } };
            }}
          />
        ) : null}
        <Button variant="ghost" onClick={() => void refreshRefs()}>
          Обновить справочники
        </Button>
        <Button variant="ghost" onClick={props.onClose}>
          Назад
        </Button>
      </div>

      {refsError ? <div style={{ color: 'var(--danger)' }}>Справочники склада: {refsError}</div> : null}
      {status ? <div style={{ color: status.startsWith('Ошибка') ? 'var(--danger)' : 'var(--subtle)' }}>{status}</div> : null}

      <div style={{ border: '1px solid var(--border)', padding: 12, display: 'grid', gap: 10 }}>
        <div style={{ display: 'grid', gridTemplateColumns: '180px 1fr', gap: 8, alignItems: 'center' }}>
          <div>Номер документа</div>
          <Input value={docNo} disabled={!canEditDocument} onChange={(e) => setDocNo(e.target.value)} />
          <div>Тип документа</div>
          <select value={docType} disabled={!canEditDocument} onChange={(e) => setDocType(e.target.value as WarehouseDocumentType)} style={{ padding: '8px 10px' }}>
            {WAREHOUSE_DOC_TYPE_OPTIONS.filter((item) => item.id).map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
          <div>Дата</div>
          <Input type="date" value={docDate} disabled={!canEditDocument} onChange={(e) => setDocDate(e.target.value)} />
          <div>Склад по умолчанию</div>
          <EntityReferenceField
            target="warehouse"
            targetLabel="Склад"
            value={warehouseId}
            disabled={!canEditDocument}
            options={warehouseOptions}
            placeholder="Склад"
            showAllWhenEmpty
            emptyQueryLimit={15}
            onChange={(next) => {
              setWarehouseId(next);
              pushRecent('warehouseId', next);
            }}
            {...(props.onOpenWarehouse ? { onOpen: props.onOpenWarehouse } : {})}
          />
          {isIncoming ? <div>Ожидаемая дата</div> : null}
          {isIncoming ? <Input type="date" value={expectedDate} disabled={!canEditDocument} onChange={(e) => setExpectedDate(e.target.value)} /> : null}
          {isIncoming ? <div>Источник прихода</div> : null}
          {isIncoming ? (
            <select
              value={sourceType}
              disabled={!canEditDocument}
              onChange={(e) => setSourceType(e.target.value as WarehouseIncomingSourceType)}
              style={{ padding: '8px 10px' }}
            >
              {INCOMING_SOURCE_OPTIONS.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          ) : null}
          {isIncoming ? <div>Источник / ссылка</div> : null}
          {isIncoming ? (
            <Input value={sourceRef} disabled={!canEditDocument} onChange={(e) => setSourceRef(e.target.value)} placeholder="Номер накладной, заказ, акт..." />
          ) : null}
          {isIncoming ? <div>Договор</div> : null}
          {isIncoming ? (
            <SearchSelect
              value={contractId || null}
              disabled={!canEditDocument}
              options={contractOptions}
              placeholder="Договор (опц.)"
              showAllWhenEmpty
              emptyQueryLimit={15}
              onChange={changeContractId}
            />
          ) : null}
          {isWriteoff ? <div>Договор</div> : null}
          {isWriteoff ? (
            <SearchSelect
              value={contractId || null}
              disabled={!canEditDocument}
              options={contractOptions}
              placeholder="Договор (опц.)"
              showAllWhenEmpty
              emptyQueryLimit={15}
              onChange={changeContractId}
            />
          ) : null}
          {writeoffByContract && !contractWriteoffReason ? (
            <div style={{ gridColumn: '1 / -1', color: 'var(--danger)' }}>
              В справочнике причин списания нет причины «{WAREHOUSE_WRITEOFF_REASON_CONTRACT_LABEL}» — заведите её
              (Администрирование → Причины списания), иначе списание по договору не сохранится.
            </div>
          ) : null}
          {isIncoming ? <div>Режим прихода</div> : null}
          {isIncoming ? (
            <select
              value={incomingSaveStatus}
              disabled={!canEditDocument}
              onChange={(e) => setIncomingSaveStatus(e.target.value === 'planned' ? 'planned' : 'draft')}
              style={{ padding: '8px 10px' }}
            >
              <option value="draft">Черновик</option>
              <option value="planned">Запланировано</option>
            </select>
          ) : null}
          {/* Документы вне списка приходов (например «Приход» из карточки контракта) —
              режим прихода не выбирают, но он в документе есть, и его видно (промт #877, п.8). */}
          {!isIncoming && document?.header.sourceType ? (
            <>
              <div>Режим прихода</div>
              <div>{warehouseIncomingSourceLabel(document.header.sourceType)}</div>
            </>
          ) : null}
          <div>Контрагент</div>
          <EntityReferenceField
            target="customer"
            targetLabel="Контрагент"
            value={counterpartyId}
            disabled={!canEditDocument}
            options={counterpartyOptions}
            placeholder="Контрагент"
            showAllWhenEmpty
            emptyQueryLimit={15}
            onChange={(next) => {
              setCounterpartyId(next);
              pushRecent('counterpartyId', next);
            }}
            {...(props.onOpenCounterparty ? { onOpen: props.onOpenCounterparty } : {})}
          />
          <div>Основание / причина</div>
          {isWriteoff ? (
            <SearchSelect
              value={reason || null}
              disabled={!canEditDocument || writeoffByContract}
              options={writeoffReasonOptionsForForm}
              placeholder="Причина списания"
              showAllWhenEmpty
              emptyQueryLimit={15}
              onChange={(value) => {
                setReason(value ?? '');
                pushRecent('writeoffReason', value ?? null);
              }}
            />
          ) : (
            <Input value={reason} disabled={!canEditDocument} onChange={(e) => setReason(e.target.value)} placeholder="Основание документа" />
          )}
          {needsEngineReference ? <div>{isDefectLinkedIncoming ? 'Двигатель дефектовки' : 'Двигатель (адресно)'}</div> : null}
          {needsEngineReference ? (
            <EntityReferenceField
              target="engine"
              targetLabel="Двигатель"
              value={engineId}
              disabled={!canEditDocument}
              options={engineOptions}
              placeholder={isDefectLinkedIncoming ? 'Двигатель — основание дефектовки' : 'Двигатель — куда уходят детали (опц.)'}
              showAllWhenEmpty
              emptyQueryLimit={15}
              onChange={(next) => {
                setEngineId(next);
                setLines((current) => current.map((line) => ({ ...line, defectOrigin: null })));
              }}
              {...(props.onOpenEngine ? { onOpen: props.onOpenEngine } : {})}
            />
          ) : null}
          {isAddressable ? <div>Наряд (адресно)</div> : null}
          {isAddressable ? (
            <EntityReferenceField
              target="work_order"
              targetLabel="Наряд"
              value={workOrderId}
              disabled={!canEditDocument}
              options={workOrderOptions}
              placeholder="Наряд — по какому наряду выдача (опц.)"
              showAllWhenEmpty
              emptyQueryLimit={15}
              onChange={(next) => {
                setWorkOrderId(next);
                setWorkOrderNo(next ? workOrderOptions.find((o) => o.id === next)?.number ?? '' : '');
              }}
              {...(props.onOpenWorkOrder ? { onOpen: props.onOpenWorkOrder } : {})}
            />
          ) : null}
          <div>Статус</div>
          <div>
            {warehouseDocumentStatusLabel(document?.header.status ?? 'draft')}
            {document?.header.warehouseName ? ` • ${document.header.warehouseName}` : ''}
            {document?.header.counterpartyName ? ` • ${document.header.counterpartyName}` : ''}
            {document?.header.reversalOfDocNo ? (
              <span style={{ color: 'var(--danger)', fontWeight: 700 }}> • Сторно документа № {document.header.reversalOfDocNo}</span>
            ) : null}
            {document?.header.reversedByDocNo ? (
              <span style={{ color: 'var(--danger)', fontWeight: 700 }}> • Сторнирован документом № {document.header.reversedByDocNo}</span>
            ) : null}
          </div>
        </div>
      </div>

      <div style={{ border: '1px solid var(--border)', padding: 12, display: 'grid', gap: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
          <div style={{ fontWeight: 700 }}>Строки документа</div>
          <div style={{ color: 'var(--subtle)', fontSize: 13 }}>
            Тип: {warehouseDocTypeLabel(docType)} | строк: {lines.length} | кол-во: {totals.qty}
            {isInventory ? ` | дельта: ${totals.delta}` : ''}
          </div>
        </div>
        <ListCount total={lines.length} shown={lines.length} />
        {/* Граница списка: перетаскивание считает строки ТОЛЬКО этого списка. */}
        <table className="list-table" ref={linesReorder.scopeRef}>
          <thead>
            <tr>
              <RowNumberHeaderCell />
              <th style={{ textAlign: 'left' }} data-col-kind="name">Номенклатура</th>
              <th style={{ textAlign: 'left' }} data-col-kind="name" title="Артикул / код / сборочный номер">Артикул</th>
              {isDefectLinkedIncoming ? <th style={{ textAlign: 'left' }}>Основание дефектовки</th> : null}
              {isTransfer ? <th style={{ textAlign: 'left' }} data-col-kind="name">Откуда</th> : <th style={{ textAlign: 'left' }} data-col-kind="name">Склад</th>}
              {isTransfer ? <th style={{ textAlign: 'left' }} data-col-kind="name">Куда</th> : null}
              {isInventory ? <th style={{ textAlign: 'left' }} data-col-kind="num" title="Учет">Учет</th> : null}
              {isInventory ? <th style={{ textAlign: 'left' }} data-col-kind="num" title="Факт">Факт</th> : null}
              {isInventory ? <th style={{ textAlign: 'left' }} data-col-kind="num" title="Корр.">Корр.</th> : null}
              {isInventory ? <th style={{ textAlign: 'left' }} data-col-kind="num" title="Дельта">Дельта</th> : null}
              {!isInventory ? <th style={{ textAlign: 'left' }} data-col-kind="num" title="Кол-во">Кол-во</th> : null}
              {showPartLotLink ? (
                <th style={{ textAlign: 'left' }} data-col-kind="text" title="Партия, движение которой идёт этим списанием">
                  Партия (учёт)
                </th>
              ) : null}
              {showPartLotLink ? (
                <th style={{ textAlign: 'left' }} data-col-kind="text" title="С какого этапа партии списываем">
                  Этап партии
                </th>
              ) : null}
              {showSerials ? <th style={{ textAlign: 'left' }} data-col-kind="text" title="Серийные номера — через запятую">Серийные номера</th> : null}
              <th style={{ textAlign: 'left' }} data-col-kind="num" title="Цена">Цена</th>
              <th style={{ textAlign: 'left' }}>Ед.</th>
              <th style={{ textAlign: 'left' }} data-col-kind="text">Партия</th>
              <th style={{ textAlign: 'left' }} data-col-kind="text">Причина</th>
              <th style={{ textAlign: 'left' }} data-col-kind="text">Примечание</th>
              {canEditDocument ? <th style={{ textAlign: 'center' }}>Действия</th> : null}
            </tr>
          </thead>
          <tbody>
            {lines.length === 0 ? (
              <tr>
                <td colSpan={20} style={{ textAlign: 'center', color: 'var(--subtle)', padding: 10 }}>
                  Нет строк. Добавьте строки вручную или загрузите остатки для инвентаризации.
                </td>
              </tr>
            ) : (
              lines.map((line, idx) => {
                const inventoryDelta =
                  Number(line.adjustmentQty || 0) ||
                  (line.bookQty.trim() || line.actualQty.trim() ? Number(line.actualQty || 0) - Number(line.bookQty || 0) : 0);
                const activeVersion = defectVersions.find((version) => version.status === 'active');
                const originOptions = activeVersion
                  ? defectHistory.filter(
                      (event) =>
                        event.conductedVersionId === activeVersion.id &&
                        event.nomenclatureId === line.nomenclatureId &&
                        event.eventType === 'replacement_required',
                    )
                  : [];
                const selectedPartLot = line.partLotId
                  ? partLots.find((lot) => lot.id === line.partLotId) ?? null
                  : null;
                const lotsForNomenclature = line.nomenclatureId
                  ? partLots.filter((lot) => lot.nomenclatureId === line.nomenclatureId)
                  : [];
                return (
                  <tr
                    key={line.id || idx}
                    // Маркер строки для кита перестановки (промт КАРМАНА #67).
                    data-list-row="true"
                    data-list-row-key={linesReorder.keys[idx] ?? ''}
                    style={linesReorder.rowStyle(linesReorder.keys[idx] ?? '')}
                    onDragOver={linesReorder.onDragOver}
                    onDrop={linesReorder.onDrop}
                  >
                    <RowNumberCell n={idx + 1} />
                    <td data-col-kind="name" style={{ minWidth: 280 }}>
                      <EntityReferenceField
                        target="nomenclature"
                        targetLabel="Номенклатура"
                        value={line.nomenclatureId}
                        disabled={!canEditDocument}
                        options={nomenclatureOptions}
                        placeholder="Номенклатура"
                        showAllWhenEmpty
                        emptyQueryLimit={20}
                        {...(props.canCreateParts
                          ? {
                              createLabel: 'Создать деталь и выбрать',
                              onCreate: async (label: string) => {
                                const trimmed = label.trim();
                                if (!trimmed) return null;
                                // Единый сценарий создания (промт КАРМАНА #494): артикул,
                                // запись, разблокировка и догоняющее перечитывание — как везде.
                                const outcome = await runNomenclatureCreateScenario({
                                  promptText,
                                  directoryKind: 'part',
                                  createConfig: PARTS_PRESET.createConfig,
                                  displayName: trimmed,
                                  create: async ({ article }) => {
                                    const r = await window.matrica.warehouse.nomenclatureDirectoryPartCreate({
                                      name: trimmed,
                                      code: article || null,
                                    });
                                    if (!r?.ok || !r.part?.id) {
                                      return {
                                        ok: false as const,
                                        error: String((r as { error?: string })?.error ?? 'Не удалось создать деталь'),
                                      };
                                    }
                                    return {
                                      ok: true as const,
                                      nomenclatureId: String(r.part.id),
                                      sourceId: String(r.part.id),
                                    };
                                  },
                                  refresh: refreshRefs,
                                  onStatus: setStatus,
                                });
                                if (outcome.kind === 'cancelled') return null;
                                if (outcome.kind !== 'created') {
                                  throw new Error(outcome.kind === 'error' ? outcome.message : outcome.message);
                                }
                                const partId = outcome.nomenclatureId;
                                const rowById = (nomenclature ?? []).find((row) => String(row.id) === partId);
                                if (rowById?.id) {
                                  return String(rowById.id);
                                }
                                const rowByMirror = (nomenclature ?? []).find((row) => {
                                  const parsed = tryParseWarehousePartNomenclatureMirror(row.specJson ?? null);
                                  return parsed?.partId === partId;
                                });
                                return rowByMirror?.id ? String(rowByMirror.id) : partId;
                              },
                            }
                          : {})}
                        onChange={(value) => {
                          pushRecent('nomenclatureId', value);
                          updateLine(idx, {
                            nomenclatureId: value,
                            ...(showPartLotLink ? { partLotId: null, partLotFromState: '' } : {}),
                          });
                        }}
                        {...(props.onOpenNomenclature ? { onOpen: props.onOpenNomenclature } : {})}
                      />
                    </td>
                    <td data-col-kind="name" style={{ color: 'var(--subtle)', whiteSpace: 'nowrap' }}>
                      {nomenclatureCodeById.get(line.nomenclatureId ?? '') || '—'}
                    </td>
                    {isDefectLinkedIncoming ? (
                      <td style={{ minWidth: 250 }}>
                        <select
                          value={line.defectOrigin?.sourceLineIds[0] ?? ''}
                          disabled={!canEditDocument || !engineId || !activeVersion}
                          onChange={(event) => {
                            const sourceLineId = event.target.value;
                            updateLine(idx, {
                              defectOrigin: sourceLineId && engineId && activeVersion
                                ? { engineId, conductedVersionId: activeVersion.id, sourceLineIds: [sourceLineId] }
                                : null,
                            });
                          }}
                          style={{ width: '100%', padding: '7px 8px' }}
                        >
                          <option value="">— не связано —</option>
                          {originOptions.map((event) => {
                            const label = String(event.payload?.partLabel ?? event.sourceLineId);
                            return <option key={event.sourceLineId} value={event.sourceLineId}>{label} · {event.qty} ед.</option>;
                          })}
                        </select>
                      </td>
                    ) : null}
                    <td data-col-kind="name" style={{ minWidth: 220 }}>
                      <EntityReferenceField
                        target="warehouse"
                        targetLabel="Склад"
                        value={isTransfer ? line.fromWarehouseId || warehouseId : line.warehouseId || warehouseId}
                        disabled={!canEditDocument}
                        options={warehouseOptions}
                        placeholder="Склад"
                        showAllWhenEmpty
                        emptyQueryLimit={15}
                        onChange={(value) => {
                          pushRecent('warehouseId', value);
                          updateLine(idx, isTransfer ? { fromWarehouseId: value } : { warehouseId: value });
                        }}
                        {...(props.onOpenWarehouse ? { onOpen: props.onOpenWarehouse } : {})}
                      />
                    </td>
                    {isTransfer ? (
                      <td data-col-kind="name" style={{ minWidth: 220 }}>
                        <EntityReferenceField
                          target="warehouse"
                          targetLabel="Склад назначения"
                          value={line.toWarehouseId}
                          disabled={!canEditDocument}
                          options={warehouseOptions}
                          placeholder="Склад назначения"
                          showAllWhenEmpty
                          emptyQueryLimit={15}
                          onChange={(value) => {
                            pushRecent('warehouseId', value);
                            updateLine(idx, { toWarehouseId: value });
                          }}
                          {...(props.onOpenWarehouse ? { onOpen: props.onOpenWarehouse } : {})}
                        />
                      </td>
                    ) : null}
                    {isInventory ? (
                      <td data-col-kind="num">
                        <Input type="number" value={line.bookQty} disabled={!canEditDocument} onChange={(e) => updateLine(idx, { bookQty: e.target.value })} />
                      </td>
                    ) : null}
                    {isInventory ? (
                      <td data-col-kind="num">
                        <Input type="number" value={line.actualQty} disabled={!canEditDocument} onChange={(e) => updateLine(idx, { actualQty: e.target.value })} />
                      </td>
                    ) : null}
                    {isInventory ? (
                      <td data-col-kind="num">
                        <Input type="number" value={line.adjustmentQty} disabled={!canEditDocument} onChange={(e) => updateLine(idx, { adjustmentQty: e.target.value })} />
                      </td>
                    ) : null}
                    {isInventory ? <td data-col-kind="num" style={{ color: inventoryDelta === 0 ? 'var(--subtle)' : inventoryDelta > 0 ? 'var(--success)' : 'var(--danger)' }}>{inventoryDelta}</td> : null}
                    {!isInventory ? (
                      <td data-col-kind="num">
                        <Input type="number" value={line.qty} disabled={!canEditDocument} onChange={(e) => updateLine(idx, { qty: e.target.value })} />
                      </td>
                    ) : null}
                    {showPartLotLink ? (
                      <td data-col-kind="text" style={{ minWidth: 240 }}>
                        <select
                          value={line.partLotId ?? ''}
                          disabled={!canEditDocument || !line.nomenclatureId}
                          onChange={(event) =>
                            updateLine(idx, { partLotId: event.target.value || null, partLotFromState: '' })
                          }
                          style={{ width: '100%', padding: '7px 8px' }}
                          data-part-lot-id
                        >
                          <option value="">— не указана —</option>
                          {lotsForNomenclature.map((lot) => (
                            <option key={lot.id} value={lot.id}>
                              {lot.lotNo} · {lot.contractLabel ?? 'без договора'} · на заводе {lot.balance.atPlant}
                            </option>
                          ))}
                        </select>
                      </td>
                    ) : null}
                    {showPartLotLink ? (
                      <td data-col-kind="text" style={{ minWidth: 160 }}>
                        <select
                          value={line.partLotFromState}
                          disabled={!canEditDocument || !line.partLotId}
                          onChange={(event) => updateLine(idx, { partLotFromState: event.target.value })}
                          style={{ width: '100%', padding: '7px 8px' }}
                          data-part-lot-state
                        >
                          <option value="">—</option>
                          {PART_LOT_IN_PLANT_STATES.map((state) => (
                            <option key={state} value={state}>
                              {PART_LOT_STATE_LABELS[state]} ({selectedPartLot?.balance.byState[state] ?? 0})
                            </option>
                          ))}
                        </select>
                      </td>
                    ) : null}
                    {showSerials ? (
                      <td data-col-kind="text" style={{ minWidth: 220 }}>
                        <Input
                          value={line.serialNumbers}
                          disabled={!canEditDocument}
                          onChange={(e) => updateLine(idx, { serialNumbers: e.target.value })}
                          placeholder="Номера через запятую"
                        />
                      </td>
                    ) : null}
                    <td data-col-kind="num">
                      <Input type="number" value={line.price} disabled={!canEditDocument} onChange={(e) => updateLine(idx, { price: e.target.value })} />
                    </td>
                    <td>
                      <Input value={line.unit} disabled={!canEditDocument} onChange={(e) => updateLine(idx, { unit: e.target.value })} placeholder="шт" />
                    </td>
                    <td data-col-kind="text">
                      <Input value={line.batch} disabled={!canEditDocument} onChange={(e) => updateLine(idx, { batch: e.target.value })} placeholder="Партия" />
                    </td>
                    <td data-col-kind="text">
                      <Input value={line.reason} disabled={!canEditDocument} onChange={(e) => updateLine(idx, { reason: e.target.value })} placeholder={isWriteoff ? 'Локальная причина / примечание' : 'Примечание'} />
                    </td>
                    <td data-col-kind="text">
                      <Input value={line.note} disabled={!canEditDocument} onChange={(e) => updateLine(idx, { note: e.target.value })} placeholder="Комментарий по строке" />
                    </td>
                    {canEditDocument ? (
                      <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                          <ListReorderHandle
                            {...linesReorder.handleProps(linesReorder.keys[idx] ?? '', {
                              label: `строка ${idx + 1}`,
                            })}
                          />
                          <Button
                            variant="ghost"
                            onClick={() => {
                              void (async () => {
                                const line = lines[idx];
                                const nom = line?.nomenclatureId
                                  ? nomenclature.find((n) => n.id === line.nomenclatureId)?.name ?? line.nomenclatureId
                                  : '';
                                const ok = await confirm({
                                  detail: `Будет удалена строка №${line?.lineNo ?? idx + 1} документа «${warehouseDocTypeLabel(docType)}» №${docNo.trim() || props.id}${nom ? ` (номенклатура: «${nom}»)` : ''}.`,
                                });
                                if (!ok) return;
                                setLines((prev) => normalizeLineOrder(prev.filter((_, lineIndex) => lineIndex !== idx)));
                              })();
                            }}
                          >
                            Удалить
                          </Button>
                        </div>
                      </td>
                    ) : null}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
