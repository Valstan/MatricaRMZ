import React, { useCallback, useEffect, useMemo, useState } from 'react';

import {
  CONTRACT_KIND_LABELS,
  ENGINE_BULK_INTAKE_MAX,
  ENGINE_INVENTORY_STAGE,
  effectiveEngineBulkIntakeAction,
  engineBulkIntakeConflictingFields,
  engineBulkIntakeFieldList,
  engineBulkIntakeKey,
  engineBulkIntakeInternalNumberDuplicates,
  engineBulkIntakeMassValues,
  engineBulkIntakeMissingFields,
  engineBulkIntakeSummary,
  formatEngineInternalNumber,
  readBulkIntakeInternalNumber,
  splitEngineBulkIntakeNumbers,
  type ContractKind,
  type EngineBulkIntakeAction,
  type EngineBulkIntakeField,
  type EngineBulkIntakeMassField,
  type EngineBulkIntakeOffer,
  type EngineBulkIntakePreviewRow,
} from '@matricarmz/shared';

import { Button } from './Button.js';
import { EntityReferenceField } from './EntityReferenceField.js';
import { Input } from './Input.js';
import { Spinner } from './LoadingOverlay.js';
import { placeEngineIntoContractSlot } from '../utils/engineContractSlot.js';
import { listAllPartSpecs } from '../utils/partsPagination.js';
import { buildBrandRowsForStage, markScrapRow, toQtyValue, type ChecklistTableRow } from '../utils/repairChecklistRows.js';
import {
  buildSearchOption,
  mapEntityRowsToSearchOptions,
  sortSearchOptions,
  type SearchableSelectOption,
} from '../utils/selectOptions.js';
import { toInputDateValue } from '../utils/dateUtils.js';

export type EngineBulkIntakeResult = {
  created: number;
  /** Существующие карточки, в которые дописали недостающее. */
  updated: number;
  skipped: number;
  overPlan: number;
  slotErrors: number;
  /** Дата дефектовки была, а этап «Разборка/Дефектовка» не встал. */
  defectStageMissed: number;
  /** Входной контроль ОТК: акт комплектности поставлен / не поставлен / был другой. */
  otkApplied?: number;
  otkMissed?: number;
  otkError?: string | null;
  otkConflicts?: number;
  /** Акт комплектности лёг, а этап «Входной контроль ОТК» не встал (отказ субординации дат). */
  otkStageMissed?: number;
  otkStageError?: string | null;
  /** Утиль верхнего картера: помечено / марка не знает такой детали / отказ. */
  scrapApplied?: number;
  scrapMissing?: number;
  scrapError?: string | null;
  error?: string;
};

// Дата прихода/дефекта здесь разбирается по полдню (`T12:00:00`): приёмка двигателя
// — целый день, и полночная метка уводила бы событие на предыдущие сутки.
function fromInputDate(value: string): number | null {
  const v = String(value ?? '').trim();
  if (!v) return null;
  const ms = Date.parse(`${v}T12:00:00`);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Утиль верхнего картера: галочка в строке списка (владелец 21.10.2026). Строку берём
 * из спецификации марки тем же построителем, что и панель акта, — иначе авто-resync
 * панели завёл бы вторую строку той же детали.
 */
async function markUpperCarterScrap(
  engineId: string,
  brandId: string | null,
): Promise<'ok' | 'no-part' | 'error'> {
  const parts = await listAllPartSpecs({ ...(brandId ? { engineBrandId: brandId } : {}) });
  if (!parts.ok) return 'error';
  const part = (parts.parts as Array<Record<string, unknown>>).find((p) => /картер\s+верхн/i.test(String(p?.name ?? '')));
  if (!part) return 'no-part';
  const [fresh] = buildBrandRowsForStage([part], brandId ?? undefined, ENGINE_INVENTORY_STAGE);
  if (!fresh) return 'no-part';
  const qty = toQtyValue((fresh as Record<string, unknown>).quantity) || 1;
  const scrapRow: ChecklistTableRow = {
    ...fresh,
    present: true,
    actual_qty: qty,
    scrap_qty: qty,
    repairable_qty: 0,
  };
  const leaf = await window.matrica.checklists.engineGet({ engineId, stage: ENGINE_INVENTORY_STAGE });
  if (!leaf?.ok) return 'error';
  let templateId = String(leaf.payload?.templateId ?? '');
  if (!templateId) {
    const t = await window.matrica.checklists.templatesList({ stage: ENGINE_INVENTORY_STAGE });
    const first = t?.ok ? (t.templates ?? [])[0] : null;
    if (!first?.id) return 'error';
    templateId = String(first.id);
  }
  const answers = (leaf.payload?.answers ?? {}) as Record<string, unknown>;
  const rawTable = answers.engine_inventory_items;
  const table =
    rawTable && typeof rawTable === 'object' && (rawTable as Record<string, unknown>).kind === 'table'
      ? (rawTable as { kind: 'table'; rows: ChecklistTableRow[] })
      : { kind: 'table' as const, rows: [] as ChecklistTableRow[] };
  const currentRows: ChecklistTableRow[] = Array.isArray(table.rows) ? table.rows : [];
  const { rows } = markScrapRow(currentRows, scrapRow);
  const saved = await window.matrica.checklists.engineSave({
    engineId,
    stage: ENGINE_INVENTORY_STAGE,
    templateId,
    operationId: leaf.operationId ?? null,
    answers: { ...answers, engine_inventory_items: { kind: 'table', rows } },
    auto: true,
  });
  return saved?.ok ? 'ok' : 'error';
}

function formatArrival(ms: number | null): string {
  const input = toInputDateValue(ms);
  if (!input) return 'дата не указана';
  const [y, m, d] = input.split('-');
  return `${d}.${m}.${y}`;
}

type RowState = { action: EngineBulkIntakeAction };

/** «Опечатка?» — оператор привязывает строку к найденному двигателю, а не заводит двойника. */
type RowBinding = { id: string; engineNumber: string };

/** Один список номеров одной марки: своя марка/договор/накладная/дата и свои номера. */
type BrandGroup = {
  id: string;
  brandId: string;
  customerId: string;
  contractId: string;
  arrivalDate: string;
  waybillNumber: string;
  text: string;
};

function makeBrandGroup(): BrandGroup {
  return {
    id: crypto.randomUUID(),
    brandId: '',
    customerId: '',
    contractId: '',
    arrivalDate: '',
    waybillNumber: '',
    text: '',
  };
}

type PreviewRowWithGroup = EngineBulkIntakePreviewRow & { groupId: string | null };

type ContractAttrRow = { id: string; attributes?: Record<string, unknown> };

function buildContractOptions(
  rows: ContractAttrRow[],
  customerLabels: Map<string, string>,
): { options: SearchableSelectOption[]; customerById: Record<string, string> } {
  const customerById: Record<string, string> = {};
  const options: SearchableSelectOption[] = [];
  for (const row of rows) {
    const attrs = row.attributes ?? {};
    const number = String(attrs.number ?? attrs.name ?? '').trim() || row.id;
    const internal = String(attrs.internal_number ?? '').trim();
    const customerId = String(attrs.customer_id ?? '').trim();
    const customerName = customerId ? customerLabels.get(customerId) ?? '' : '';
    if (customerId) customerById[row.id] = customerId;
    const hint = [internal ? `внутр. ${internal}` : '', customerName].filter(Boolean).join(' • ');
    options.push(
      buildSearchOption({
        id: row.id,
        label: number,
        ...(hint ? { hintText: hint } : {}),
        searchText: [number, internal, customerId, customerName, row.id, attrs.goz_name]
          .map((v) => String(v ?? '').trim())
          .filter(Boolean)
          .join(' '),
      }),
    );
  }
  return { options: sortSearchOptions(options), customerById };
}

/**
 * Пакетный приём двигателей списком («накладная»): номера вставляются из документа,
 * общие поля (марка, контрагент, договор, номер накладной, даты) — по желанию,
 * на весь список.
 *
 * Решение по дублю принимает оператор: «пропустить» (двигатель уже есть),
 * «обновить» (дописать в карточку то, чего в ней нет — заполненное не трогаем) или
 * «повторный заезд» (тот же двигатель вернулся — новая карточка с флагом и
 * ссылкой на прежний заезд). Коллизию номера и рекламацию разбирают в карточке,
 * где видно весь контекст, — в списке таких путей нет.
 *
 * Внутренний номер — НЕ общее поле пачки: он уникален для двигателя (пара
 * номер+год), поэтому вводится построчно. Столбец из таблицы вставляется в первую
 * строку и расходится вниз.
 */
export function EngineBulkIntakeDialog(props: {
  open: boolean;
  canViewMasterData: boolean;
  /** Право вести справочники: создание марки прямо из приёма списком. */
  canEditMasterData?: boolean;
  onClose: () => void;
  /** Пачка обработана: родитель обновляет список и говорит оператору итог. */
  onCreated: (result: EngineBulkIntakeResult) => void | Promise<void>;
}) {
  const [brands, setBrands] = useState<SearchableSelectOption[]>([]);
  const [customers, setCustomers] = useState<SearchableSelectOption[]>([]);
  const [contracts, setContracts] = useState<SearchableSelectOption[]>([]);
  const [contractCustomers, setContractCustomers] = useState<Record<string, string>>({});
  const [brandTypeId, setBrandTypeId] = useState('');
  const [listsBusy, setListsBusy] = useState(false);
  const [brandId, setBrandId] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [contractId, setContractId] = useState('');
  // Ручной вид двигателя для карточек пачки (промты КАРМАНА #36/#37): без договора
  // вид обязателен при заведении — иначе карточка завёлась бы «без вида» и молча
  // выпала бы из отбора «военка/гражданка».
  const [engineKind, setEngineKind] = useState('');
  const [arrivalDate, setArrivalDate] = useState(toInputDateValue(Date.now()));
  const [defectDate, setDefectDate] = useState('');
  const [waybillNumber, setWaybillNumber] = useState('');
  const [groups, setGroups] = useState<BrandGroup[]>(() => [makeBrandGroup()]);
  const [rows, setRows] = useState<PreviewRowWithGroup[]>([]);
  const [overflow, setOverflow] = useState(0);
  const [decisions, setDecisions] = useState<Record<string, RowState>>({});
  const [internalNumbers, setInternalNumbers] = useState<Record<string, string>>({});
  // Блок «Индивидуально по каждому»: у каждого двигателя свои марка, контрагент,
  // договор, накладная и даты.
  const [rowBrands, setRowBrands] = useState<Record<string, string>>({});
  const [rowCustomers, setRowCustomers] = useState<Record<string, string>>({});
  const [rowContracts, setRowContracts] = useState<Record<string, string>>({});
  const [rowOtk, setRowOtk] = useState<Record<string, string>>({});
  const [rowWaybills, setRowWaybills] = useState<Record<string, string>>({});
  const [rowDefect, setRowDefect] = useState<Record<string, string>>({});
  /** Отмеченные двигатели списка — им применяются общие поля пачки (владелец 02.11.2026). */
  const [selectedRows, setSelectedRows] = useState<Record<string, boolean>>({});
  /** Какие общие поля пачки раскладываются по строкам (галочки у полей). */
  const [massFields, setMassFields] = useState<Record<string, boolean>>({});
  /** Утиль верхнего картера — галочка строки списка (заводская просьба 21.10.2026). */
  const [rowScrap, setRowScrap] = useState<Record<string, boolean>>({});
  const [bindings, setBindings] = useState<Record<string, RowBinding>>({});
  const [previewBusy, setPreviewBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const nowMs = useMemo(() => Date.now(), []);

  useEffect(() => {
    if (!props.open) return;
    setError('');
    setGroups([makeBrandGroup()]);
    setRows([]);
    setOverflow(0);
    setDecisions({});
    setInternalNumbers({});
    setRowBrands({});
    setRowCustomers({});
    setRowContracts({});
    setRowOtk({});
    setRowWaybills({});
    setRowDefect({});
    setRowScrap({});
    setSelectedRows({});
    setMassFields({});
    setBindings({});
    setBrandId('');
    setCustomerId('');
    setContractId('');
    setArrivalDate(toInputDateValue(Date.now()));
    setDefectDate('');
    setWaybillNumber('');
    if (!props.canViewMasterData) {
      setError(
        'Нет доступа к справочникам: марку, контрагента и договор выбрать не из чего. Двигатели заведутся с номерами — марку и договор дозаполните позже.',
      );
      return;
    }
    let alive = true;
    setListsBusy(true);
    void (async () => {
      try {
        const types = await window.matrica.admin.entityTypes.list();
        const byCode = new Map(types.map((t) => [String(t.code), String(t.id)] as const));
        setBrandTypeId(byCode.get('engine_brand') ?? '');
        const load = async (code: string): Promise<SearchableSelectOption[]> => {
          const typeId = byCode.get(code);
          if (!typeId) return [];
          try {
            return mapEntityRowsToSearchOptions(await window.matrica.admin.entities.listByEntityType(typeId));
          } catch {
            // Справочник в чужом разделе отказывает исключением — остальные не валим.
            return [];
          }
        };
        const loadContracts = async (): Promise<ContractAttrRow[]> => {
          const typeId = byCode.get('contract');
          if (!typeId) return [];
          try {
            return (await window.matrica.admin.entities.listByEntityTypeWithAttrs(typeId)) as ContractAttrRow[];
          } catch {
            // Справочник в чужом разделе отказывает исключением — остальные не валим.
            return [];
          }
        };
        const [brandOptions, customerOptions, contractRows] = await Promise.all([
          load('engine_brand'),
          load('customer'),
          loadContracts(),
        ]);
        if (!alive) return;
        const customerLabels = new Map(customerOptions.map((o) => [o.id, o.label] as const));
        const built = buildContractOptions(contractRows, customerLabels);
        setBrands(brandOptions);
        setCustomers(customerOptions);
        setContracts(built.options);
        setContractCustomers(built.customerById);
      } catch (e) {
        if (alive) setError(`Справочники не загрузились: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        if (alive) setListsBusy(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [props.open, props.canViewMasterData]);

  const combinedText = useMemo(
    () => groups.map((group) => group.text).filter((text) => text.trim()).join('\n'),
    [groups],
  );

  // Превью дублей считает main: там реплика карточек, этапы и те же гейты, что у записи.
  useEffect(() => {
    if (!props.open) return;
    const text = combinedText.trim();
    if (!text) {
      setRows([]);
      setOverflow(0);
      setPreviewBusy(false);
      return;
    }
    let alive = true;
    setPreviewBusy(true);
    const timer = setTimeout(() => {
      const keyToGroup = new Map<string, string>();
      for (const group of groups) {
        for (const token of splitEngineBulkIntakeNumbers(group.text)) {
          const key = engineBulkIntakeKey(token);
          if (key && !keyToGroup.has(key)) keyToGroup.set(key, group.id);
        }
      }
      void window.matrica.engines.bulkIntake
        .preview({ text })
        .then((r) => {
          if (!alive) return;
          if (r.ok) {
            setRows(r.preview.rows.map((row) => ({ ...row, groupId: keyToGroup.get(row.key) ?? null })));
            setOverflow(r.preview.overflow);
          } else {
            setRows([]);
            setOverflow(0);
            setError(`Не удалось проверить список: ${r.error}`);
          }
        })
        .catch((e: unknown) => {
          if (alive) setError(`Не удалось проверить список: ${e instanceof Error ? e.message : String(e)}`);
        })
        .finally(() => {
          if (alive) setPreviewBusy(false);
        });
    }, 400);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [combinedText, groups, props.open]);

  const contractOptionsFor = useCallback(
    (customer: string) => contracts.filter((o) => !customer || contractCustomers[o.id] === customer),
    [contracts, contractCustomers],
  );

  const contractOptions = useMemo(() => contractOptionsFor(customerId), [contractOptionsFor, customerId]);

  const canCreateBrand = Boolean(brandTypeId) && props.canViewMasterData && props.canEditMasterData === true;

  /** Создать марку прямо из поля выбора: имя + запись в справочник, затем выбрать её. */
  const createBrand = useCallback(
    async (label: string): Promise<string | null> => {
      const name = label.trim();
      if (!name) return null;
      if (!brandTypeId) {
        setError('Не удалось создать марку: справочник марок не загружен.');
        return null;
      }
      try {
        const created = await window.matrica.admin.entities.create(brandTypeId);
        if (!created || !created.ok) {
          setError(
            `Не удалось создать марку «${name}»: ${created && !created.ok ? created.error : 'нет ответа справочника'}`,
          );
          return null;
        }
        const saved = await window.matrica.admin.entities.setAttr(created.id, 'name', name);
        if (!saved || !saved.ok) {
          await window.matrica.admin.entities.softDelete(created.id).catch(() => null);
          setError(
            `Не удалось сохранить марку «${name}»: ${saved && !saved.ok ? saved.error : 'нет ответа справочника'}`,
          );
          return null;
        }
        const option = buildSearchOption({
          id: created.id,
          label: name,
          searchText: `${name} ${created.id}`,
        });
        setBrands((prev) => sortSearchOptions([...prev, option]));
        return created.id;
      } catch (e) {
        setError(`Не удалось создать марку «${name}»: ${e instanceof Error ? e.message : String(e)}`);
        return null;
      }
    },
    [brandTypeId],
  );

  const addGroup = useCallback(() => setGroups((prev) => [...prev, makeBrandGroup()]), []);
  const updateGroup = useCallback(
    (id: string, patch: Partial<BrandGroup>) =>
      setGroups((prev) => prev.map((group) => (group.id === id ? { ...group, ...patch } : group))),
    [],
  );
  const removeGroup = useCallback(
    (id: string) => setGroups((prev) => (prev.length > 1 ? prev.filter((group) => group.id !== id) : prev)),
    [],
  );

  // Раскладка общих полей пачки по строкам (владелец 02.11.2026): общие поля — это
  // шаблон. «Ко всем» раскладывает его на весь список, «к отмеченным» — только на
  // отмеченные галочками двигатели. Раскладываются только те поля, у которых стоит
  // галочка, и только заполненные: пустым значением своё не стереть.
  const massFieldList = useMemo(
    () => (Object.keys(massFields) as EngineBulkIntakeMassField[]).filter((field) => massFields[field]),
    [massFields],
  );

  const applyMassTemplate = useCallback(
    (target: 'all' | 'selected') => {
      const values = engineBulkIntakeMassValues(massFieldList, {
        brandId: brandId || null,
        customerId: customerId || null,
        contractId: contractId || null,
        engineKind: engineKind || null,
        arrivalDate: fromInputDate(arrivalDate),
        internalNumber: null,
        internalNumberYear: null,
        defectDate: fromInputDate(defectDate),
        waybillNumber: waybillNumber.trim() || null,
      });
      if (values.length === 0) {
        setError('Не выбрано ни одного поля для раскладки — поставьте галочку у нужного поля выше.');
        return;
      }
      const keys = rows
        .map((row) => row.key)
        .filter((key) => (target === 'all' ? true : selectedRows[key] === true));
      if (keys.length === 0) {
        setError('Не отмечено ни одного двигателя — отметьте их галочками в списке.');
        return;
      }
      setError('');
      for (const value of values) {
        for (const key of keys) {
          if (value.field === 'engineBrand') {
            setRowBrands((prev) => ({ ...prev, [key]: String(value.value) }));
          } else if (value.field === 'customer') {
            setRowCustomers((prev) => ({ ...prev, [key]: String(value.value) }));
          } else if (value.field === 'contract') {
            setRowContracts((prev) => ({ ...prev, [key]: String(value.value) }));
          } else if (value.field === 'arrivalDate') {
            setRowOtk((prev) => ({ ...prev, [key]: toInputDateValue(Number(value.value)) }));
          } else if (value.field === 'defectDate') {
            setRowDefect((prev) => ({ ...prev, [key]: toInputDateValue(Number(value.value)) }));
          } else if (value.field === 'waybillNumber') {
            setRowWaybills((prev) => ({ ...prev, [key]: String(value.value) }));
          }
        }
      }
    },
    [arrivalDate, brandId, contractId, customerId, defectDate, engineKind, massFieldList, rows, selectedRows, waybillNumber],
  );

  const selectedCount = useMemo(() => Object.values(selectedRows).filter(Boolean).length, [selectedRows]);

  const groupById = useMemo(() => new Map(groups.map((group) => [group.id, group] as const)), [groups]);
  const brandLabelById = useMemo(() => new Map(brands.map((o) => [o.id, o.label] as const)), [brands]);
  const contractLabelById = useMemo(() => new Map(contracts.map((o) => [o.id, o.label] as const)), [contracts]);

  const items = useMemo(() => {
    const base: Omit<EngineBulkIntakeOffer, 'internalNumber' | 'internalNumberYear'> = {
      brandId: brandId || null,
      customerId: customerId || null,
      contractId: contractId || null,
      engineKind: engineKind || null,
      arrivalDate: fromInputDate(arrivalDate),
      defectDate: fromInputDate(defectDate),
      waybillNumber: waybillNumber.trim() || null,
    };
    return rows.map((row) => {
      const group = row.groupId ? groupById.get(row.groupId) ?? null : null;
      const rawInternal = internalNumbers[row.key] ?? '';
      const internal = readBulkIntakeInternalNumber(rawInternal, nowMs);
      const binding = bindings[row.key] ?? null;
      const effectiveBrandId = rowBrands[row.key] || group?.brandId || base.brandId || '';
      let effectiveCustomerId = rowCustomers[row.key] || group?.customerId || base.customerId || '';
      const effectiveContractId = rowContracts[row.key] || group?.contractId || base.contractId || '';
      if (!effectiveCustomerId && effectiveContractId) {
        effectiveCustomerId = contractCustomers[effectiveContractId] ?? '';
      }
      const effectiveArrivalDate =
        fromInputDate(rowOtk[row.key] ?? '') ?? fromInputDate(group?.arrivalDate ?? '') ?? base.arrivalDate;
      const effectiveDefectDate = fromInputDate(rowDefect[row.key] ?? '') ?? base.defectDate;
      const effectiveWaybillNumber =
        (rowWaybills[row.key] ?? '').trim() || (group?.waybillNumber ?? '').trim() || base.waybillNumber;
      const offer: EngineBulkIntakeOffer = {
        ...base,
        brandId: effectiveBrandId || null,
        customerId: effectiveCustomerId || null,
        contractId: effectiveContractId || null,
        arrivalDate: effectiveArrivalDate,
        defectDate: effectiveDefectDate,
        waybillNumber: effectiveWaybillNumber || null,
        internalNumber: internal.number,
        internalNumberYear: internal.year,
      };
      // Привязанная строка — это «номер с опечаткой», а не новая карточка: дополняем
      // найденный двигатель. Чего в нём не хватает, скажет main по своим данным.
      const existing = binding ? null : row.existing;
      const missing = (existing ? engineBulkIntakeMissingFields(existing, offer) : []) as EngineBulkIntakeField[];
      return {
        ...row,
        existing,
        action: binding
          ? 'update'
          : effectiveEngineBulkIntakeAction(row.existing, decisions[row.key]?.action, missing.length > 0),
        binding,
        rawInternal,
        internal,
        missing,
        conflicts: (existing ? engineBulkIntakeConflictingFields(existing, offer) : []) as EngineBulkIntakeField[],
        effectiveBrandId,
        effectiveCustomerId,
        effectiveContractId,
        effectiveArrivalDate,
        effectiveDefectDate,
        effectiveWaybillNumber,
        groupId: row.groupId,
      };
    });
  }, [
    rows,
    decisions,
    internalNumbers,
    rowBrands,
    rowCustomers,
    rowContracts,
    rowOtk,
    rowWaybills,
    rowDefect,
    bindings,
    brandId,
    customerId,
    contractId,
    engineKind,
    arrivalDate,
    defectDate,
    waybillNumber,
    nowMs,
    groupById,
    contractCustomers,
  ]);

  const summary = engineBulkIntakeSummary(items);
  const toCreate = summary.create + summary.repeat;
  const toUpdate = summary.update;
  const duplicates = items.filter((item) => item.existing);

  function setAllDuplicates(action: EngineBulkIntakeAction) {
    setDecisions((prev) => {
      const next = { ...prev };
      for (const item of duplicates) {
        // «Обновить» имеет смысл только там, где есть чего дописывать.
        if (action === 'update' && item.missing.length === 0) continue;
        next[item.key] = { action };
      }
      return next;
    });
  }

  /** Вставка столбца из таблицы: значения расходятся по строкам ниже, занятые пропускаем. */
  function pasteInternalNumbers(startIndex: number, raw: string): boolean {
    const tokens = splitEngineBulkIntakeNumbers(raw);
    if (tokens.length < 2) return false;
    setInternalNumbers((prev) => {
      const next = { ...prev };
      for (let i = 0; i < tokens.length; i += 1) {
        const target = items[startIndex + i];
        if (!target) break;
        if (target.existing?.internalNumber) continue;
        next[target.key] = tokens[i] ?? '';
      }
      return next;
    });
    return true;
  }

  async function apply() {
    setError('');
    if (overflow > 0) {
      setError(
        `В списке ${rows.length} номеров, а за один раз принимаем не больше ${ENGINE_BULK_INTAKE_MAX}. ` +
          'Разделите список на части — иначе часть номеров молча потеряется.',
      );
      return;
    }
    if (toCreate === 0 && toUpdate === 0) {
      setError('Делать нечего: все номера уже есть в базе (или помечены «пропустить»).');
      return;
    }
    const repeatedInternal = engineBulkIntakeInternalNumberDuplicates(
      items
        .filter((item) => item.action !== 'skip' && item.internal.number)
        .map((item) => ({ number: String(item.internal.number), year: item.internal.year })),
    );
    if (repeatedInternal.length > 0) {
      setError(
        `Внутренний номер «${repeatedInternal.join('», «')}» указан у двух двигателей — в журнале пара номер+год одна. Поправьте столбец.`,
      );
      return;
    }
    setBusy(true);
    try {
      const r = await window.matrica.engines.bulkIntake.apply({
        brandId: brandId || null,
        customerId: customerId || null,
        contractId: contractId || null,
        engineKind: engineKind || null,
        arrivalDate: fromInputDate(arrivalDate),
        defectDate: fromInputDate(defectDate),
        waybillNumber: waybillNumber.trim() || null,
        rows: items
          .filter((item) => item.action !== 'skip')
          .map((item) => ({
            // Привязка к найденному номеру: заводим не двойника, а дополняем его карточку.
            number: item.binding?.engineNumber ?? item.number,
            action: item.action,
            ...(item.action === 'repeat_arrival' && item.existing ? { previousEngineId: item.existing.id } : {}),
            ...(item.rawInternal.trim() ? { internalNumber: item.rawInternal.trim() } : {}),
            ...(item.effectiveBrandId ? { brandId: item.effectiveBrandId } : {}),
            ...(item.effectiveCustomerId ? { customerId: item.effectiveCustomerId } : {}),
            ...(item.effectiveContractId ? { contractId: item.effectiveContractId } : {}),
            ...(item.effectiveArrivalDate ? { incomingOtkDate: item.effectiveArrivalDate } : {}),
            ...(item.effectiveWaybillNumber ? { waybillNumber: item.effectiveWaybillNumber } : {}),
            ...(item.effectiveDefectDate ? { defectDate: item.effectiveDefectDate } : {}),
          })),
      });
      const createdIds = r.ok ? r.createdIds : (r.createdIds ?? []);
      // Двигатель в договоре занимает плановое место: без этого шага он есть, а денег
      // под него в плане договора нет. Сбой слота карточку не отменяет — сообщаем итогом.
      // Дополненные карточки, которым договор дописали только сейчас, — тоже сюда.
      const slotTargets = [...createdIds, ...(r.ok ? r.contractedIds : (r.contractedIds ?? []))];
      let overPlan = 0;
      let slotErrors = 0;
      for (const id of slotTargets) {
        // Договор и марку берём из самой карточки: в пачке могут быть разные договоры.
        const card = (await window.matrica.admin.entities.get(id).catch(() => null)) as {
          attributes?: Record<string, unknown>;
        } | null;
        const cardContractId = String(card?.attributes?.contract_id ?? '').trim();
        if (!cardContractId) continue;
        const cardBrandId = String(card?.attributes?.engine_brand_id ?? '').trim();
        const placed = await placeEngineIntoContractSlot({
          contractId: cardContractId,
          engineId: id,
          ...(cardBrandId ? { engineBrandId: cardBrandId } : {}),
        });
        if (!placed) {
          slotErrors += 1;
          continue;
        }
        if (placed.overPlan) overPlan += 1;
        if (!placed.sectionKey) continue;
        try {
          await window.matrica.engines.card.save({ id, fields: { contract_section_number: placed.sectionKey } });
        } catch {
          slotErrors += 1;
        }
      }
      // Утиль верхнего картера — после карточек: строка помечается в списке деталей двигателя
      // (даже в проведённом акте). Марка нужна своя, из строки; нет карточки в списке —
      // говорим итогом, а не молчим.
      let scrapApplied = 0;
      let scrapMissing = 0;
      let scrapError: string | null = null;
      const scrapKeys = items.filter((item) => item.action !== 'skip' && rowScrap[item.key]).map((item) => item.key);
      if (scrapKeys.length > 0) {
        const engineIdsByNumber = new Map<string, string>();
        for (const entry of r.applied ?? []) engineIdsByNumber.set(entry.number, entry.engineId);
        for (const key of scrapKeys) {
          const item = items.find((i) => i.key === key);
          if (!item) continue;
          const engineId = engineIdsByNumber.get(item.binding?.engineNumber ?? item.number);
          if (!engineId) {
            scrapMissing += 1;
            continue;
          }
          const ownBrand = item.effectiveBrandId || null;
          try {
            const result = await markUpperCarterScrap(engineId, ownBrand);
            if (result === 'ok') scrapApplied += 1;
            else if (result === 'no-part') scrapMissing += 1;
            else {
              scrapMissing += 1;
              scrapError ??= 'Не удалось записать утиль верхнего картера в список деталей.';
            }
          } catch (e) {
            scrapMissing += 1;
            scrapError ??= String(e);
          }
        }
      }
      if (!r.ok) {
        await props.onCreated({
          created: createdIds.length,
          updated: r.updated ?? 0,
          skipped: summary.skip,
          overPlan,
          slotErrors,
          defectStageMissed: r.defectStageMissed ?? 0,
          otkApplied: r.otkApplied ?? 0,
          otkMissed: r.otkMissed ?? 0,
          otkError: r.otkError ?? null,
          otkConflicts: r.otkConflicts ?? 0,
          otkStageMissed: r.otkStageMissed ?? 0,
          otkStageError: r.otkStageError ?? null,
          scrapApplied,
          scrapMissing,
          scrapError,
          error: r.error,
        });
        return;
      }
      // Пропущенные оператором строки в main не уходят — считаем их здесь, иначе итог
      // «пропущено: 0» выглядит как потеря номеров.
      await props.onCreated({
        created: r.created,
        updated: r.updated,
        skipped: r.skipped + summary.skip,
        overPlan,
        slotErrors,
        defectStageMissed: r.defectStageMissed,
        otkApplied: r.otkApplied,
        otkMissed: r.otkMissed,
        otkError: r.otkError,
        otkConflicts: r.otkConflicts,
        otkStageMissed: r.otkStageMissed,
        otkStageError: r.otkStageError,
        scrapApplied,
        scrapMissing,
        scrapError,
      });
    } catch (e) {
      setError(`Не удалось завести карточки: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  if (!props.open) return null;

  const canApply = !busy && toCreate + toUpdate > 0 && !overflow;
  const hintStyle: React.CSSProperties = { fontSize: 12, color: 'var(--muted, #64748b)' };
  const applyLabel = busy
    ? 'Сохраняю…'
    : toCreate > 0 && toUpdate > 0
      ? `Завести ${toCreate} · дополнить ${toUpdate}`
      : toUpdate > 0
        ? `Дополнить карточки: ${toUpdate}`
        : `Завести карточки: ${toCreate}`;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 200,
        background: 'rgba(15,23,42,0.45)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <div
        data-bulk-intake-dialog="true"
        style={{
          background: 'var(--surface, #fff)',
          borderRadius: 14,
          width: 'min(1080px, 96vw)',
          maxHeight: '92vh',
          overflow: 'auto',
          padding: 18,
          display: 'grid',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ fontWeight: 800, fontSize: 16, flex: '1 1 auto' }}>Принять двигатели списком</div>
          <Button variant="ghost" onClick={props.onClose} disabled={busy}>
            ✕ Закрыть
          </Button>
        </div>
        <div style={hintStyle}>
          Все поля ниже — по желанию: можно принять пачку только с номерами, а марку, договор, номер накладной,
          внутренние номера и даты дозаполнить позже тем же списком кнопкой «Обновить». Номера разделяйте пробелом,
          запятой, точкой с запятой или переводом строки.
        </div>

        {listsBusy && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, ...hintStyle }}>
            <Spinner size={18} /> Загрузка справочников…
          </div>
        )}

        <div style={hintStyle}>
          Общие поля ниже — значения по умолчанию для всех списков. Галочка у поля означает «это свойство
          раскладывается по списку»: можно разложить его на все двигатели или только на отмеченные.
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(220px, 1fr))', gap: 12 }}>
          <label style={{ display: 'grid', gap: 4 }}>
            <span style={hintStyle}>
              <input
                type="checkbox"
                checked={massFields.engineBrand === true}
                disabled={busy}
                data-bulk-intake-mass="engineBrand"
                onChange={(e) => setMassFields((prev) => ({ ...prev, engineBrand: e.target.checked }))}
                style={{ marginRight: 6 }}
              />
              Марка по умолчанию
            </span>
            <EntityReferenceField
              target="engine_brand"
              targetLabel="Марка двигателя"
              value={brandId || null}
              options={brands}
              placeholder={brands.length ? 'Начните набирать марку…' : 'Справочник марок пуст'}
              onChange={(next) => setBrandId(next ?? '')}
              canCreate={canCreateBrand}
              onCreate={createBrand}
              disabled={busy}
            />
          </label>
          <label style={{ display: 'grid', gap: 4 }}>
            <span style={hintStyle}>
              <input
                type="checkbox"
                checked={massFields.arrivalDate === true}
                disabled={busy}
                data-bulk-intake-mass="arrivalDate"
                onChange={(e) => setMassFields((prev) => ({ ...prev, arrivalDate: e.target.checked }))}
                style={{ marginRight: 6 }}
              />
              Входной контроль ОТК
            </span>
            <Input
              type="date"
              value={arrivalDate}
              onChange={(e) => setArrivalDate(e.target.value)}
              disabled={busy}
              data-bulk-intake-arrival="true"
            />
            <span style={hintStyle}>
              Одна дата на три действия: дата прихода на завод, акт комплектности и этап «Входной контроль ОТК».
            </span>
          </label>
          <label style={{ display: 'grid', gap: 4 }}>
            <span style={hintStyle}>
              <input
                type="checkbox"
                checked={massFields.customer === true}
                disabled={busy}
                data-bulk-intake-mass="customer"
                onChange={(e) => setMassFields((prev) => ({ ...prev, customer: e.target.checked }))}
                style={{ marginRight: 6 }}
              />
              Контрагент
            </span>
            <EntityReferenceField
              target="customer"
              targetLabel="Контрагент"
              value={customerId || null}
              options={customers}
              placeholder={customers.length ? 'Начните набирать контрагента…' : 'Справочник контрагентов пуст'}
              onChange={(next) => {
                setCustomerId(next ?? '');
                setContractId('');
              }}
              disabled={busy}
            />
          </label>
          <label style={{ display: 'grid', gap: 4 }}>
            <span style={hintStyle}>
              <input
                type="checkbox"
                checked={massFields.contract === true}
                disabled={busy}
                data-bulk-intake-mass="contract"
                onChange={(e) => setMassFields((prev) => ({ ...prev, contract: e.target.checked }))}
                style={{ marginRight: 6 }}
              />
              Номер договора
            </span>
            <EntityReferenceField
              target="contract"
              targetLabel="Договор"
              value={contractId || null}
              options={contractOptions}
              placeholder={
                contracts.length === 0
                  ? 'В справочнике нет договоров'
                  : customerId
                    ? 'Начните набирать номер договора…'
                    : 'Начните набирать договор или выберите контрагента…'
              }
              onChange={(next) => {
                const nextId = next ?? '';
                setContractId(nextId);
                const contractCustomer = nextId ? contractCustomers[nextId] ?? '' : '';
                if (contractCustomer && !customerId) setCustomerId(contractCustomer);
              }}
              disabled={busy}
            />
            <span style={hintStyle}>Нет нужного договора? Создайте его в разделе «Договоры».</span>
          </label>
          <label style={{ display: 'grid', gap: 4 }}>
            <span style={hintStyle}>
              <input
                type="checkbox"
                checked={massFields.waybillNumber === true}
                disabled={busy}
                data-bulk-intake-mass="waybillNumber"
                onChange={(e) => setMassFields((prev) => ({ ...prev, waybillNumber: e.target.checked }))}
                style={{ marginRight: 6 }}
              />
              Номер накладной
            </span>
            <Input
              value={waybillNumber}
              onChange={(e) => setWaybillNumber(e.target.value)}
              placeholder="например, 12345"
              disabled={busy}
              data-bulk-intake-waybill="true"
            />
            <span style={hintStyle}>
              Один номер на всю пачку. У списка марки или отдельной строки можно указать свой номер.
            </span>
          </label>
          {/* Вид двигателя (промты КАРМАНА #36/#37): при заведении вид обязателен — с
              договором он возьмётся сам, без договора оператор ставит его руками. */}
          <div style={{ display: 'grid', gap: 4 }} data-bulk-intake-kind>
            <span style={hintStyle}>Вид двигателя</span>
            {contractId ? (
              <span style={hintStyle} data-bulk-intake-kind-from-contract="true">
                Возьмётся из договора — вручную ставить не нужно.
              </span>
            ) : (
              <div style={{ display: 'flex', gap: 6 }}>
                {(Object.keys(CONTRACT_KIND_LABELS) as ContractKind[]).map((kind) => {
                  const on = engineKind === kind;
                  return (
                    <button
                      key={kind}
                      type="button"
                      data-bulk-intake-kind-option={kind}
                      disabled={busy}
                      onClick={() => setEngineKind(on ? '' : kind)}
                      title={`Отметить двигатели как «${CONTRACT_KIND_LABELS[kind]}»`}
                      style={{
                        flex: 1,
                        padding: '6px 10px',
                        borderRadius: 8,
                        border: '1px solid var(--border)',
                        background: on ? 'rgba(37, 99, 235, 0.15)' : 'var(--surface)',
                        fontWeight: on ? 700 : 400,
                        cursor: busy ? 'default' : 'pointer',
                      }}
                    >
                      {CONTRACT_KIND_LABELS[kind]}
                    </button>
                  );
                })}
              </div>
            )}
            {!contractId && !engineKind ? (
              <span style={hintStyle} data-bulk-intake-kind-required="true">
                Для строк без договора вид обязателен: без него такие карточки не заведутся.
              </span>
            ) : null}
          </div>
          <label style={{ display: 'grid', gap: 4 }}>
            <span style={hintStyle}>
              <input
                type="checkbox"
                checked={massFields.defectDate === true}
                disabled={busy}
                data-bulk-intake-mass="defectDate"
                onChange={(e) => setMassFields((prev) => ({ ...prev, defectDate: e.target.checked }))}
                style={{ marginRight: 6 }}
              />
              Дата дефектовки
            </span>
            <Input
              type="date"
              value={defectDate}
              onChange={(e) => setDefectDate(e.target.value)}
              disabled={busy}
              data-bulk-intake-defect="true"
            />
            <span style={hintStyle}>
              Ставится этапом «Разборка/Дефектовка» тем двигателям, у которых его ещё нет.
            </span>
          </label>
        </div>

        {(customers.length === 0 || contracts.length === 0) && !listsBusy && props.canViewMasterData && (
          <div style={{ fontSize: 13, color: '#b45309' }}>
            {customers.length === 0
              ? 'В базе нет контрагентов — двигатели заведутся без контрагента. Заведите его в справочнике, чтобы привязать пачку.'
              : 'В базе нет договоров — двигатели заведутся без договора. Создайте договор в разделе «Договоры», чтобы пачка заняла места в плане.'}
          </div>
        )}

        <div data-bulk-intake-groups="true" style={{ display: 'grid', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 700, fontSize: 13 }}>Списки по маркам</span>
            <span style={hintStyle}>
              У каждой марки свой список номеров. Пустые поля списка берут значение из общих полей выше.
              Если марки нет в справочнике — введите её название в поле марки и выберите «Создать».
              Один и тот же номер в двух списках склеится в один — марка берётся из первого списка.
            </span>
            <Button size="sm" variant="outline" tone="neutral" disabled={busy} onClick={addGroup}>
              + Добавить марку
            </Button>
          </div>
          {groups.map((group, index) => {
            const groupCustomerId = group.customerId || customerId;
            const groupContractOptions = contractOptionsFor(groupCustomerId);
            const groupNumberCount = new Set(
              splitEngineBulkIntakeNumbers(group.text)
                .map((number) => engineBulkIntakeKey(number))
                .filter(Boolean),
            ).size;
            return (
              <div
                key={group.id}
                data-bulk-intake-group="true"
                data-group-id={group.id}
                style={{
                  border: '1px solid var(--border, #e2e8f0)',
                  borderRadius: 10,
                  padding: 10,
                  display: 'grid',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontWeight: 600 }}>Список {index + 1}</span>
                  <span style={hintStyle}>номеров: {groupNumberCount}</span>
                  {groups.length > 1 && (
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => removeGroup(group.id)}>
                      Удалить список
                    </Button>
                  )}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(180px, 1fr))', gap: 8 }}>
                  <label style={{ display: 'grid', gap: 4 }}>
                    <span style={hintStyle}>Марка двигателя</span>
                    <EntityReferenceField
                      target="engine_brand"
                      targetLabel="Марка двигателя"
                      value={group.brandId || null}
                      options={brands}
                      placeholder={brands.length ? 'Начните набирать марку…' : 'Справочник марок пуст'}
                      onChange={(next) => updateGroup(group.id, { brandId: next ?? '' })}
                      canCreate={canCreateBrand}
                      onCreate={createBrand}
                      disabled={busy}
                    />
                  </label>
                  <label style={{ display: 'grid', gap: 4 }}>
                    <span style={hintStyle}>Контрагент списка</span>
                    <EntityReferenceField
                      target="customer"
                      targetLabel="Контрагент"
                      value={group.customerId || null}
                      options={customers}
                      placeholder={customerId ? 'как в общих' : 'не выбран'}
                      onChange={(next) => updateGroup(group.id, { customerId: next ?? '', contractId: '' })}
                      disabled={busy}
                    />
                  </label>
                  <label style={{ display: 'grid', gap: 4 }}>
                    <span style={hintStyle}>Договор списка</span>
                    <EntityReferenceField
                      target="contract"
                      targetLabel="Договор"
                      value={group.contractId || null}
                      options={groupContractOptions}
                      placeholder="Начните набирать договор…"
                      onChange={(next) => {
                        const nextId = next ?? '';
                        const contractCustomer = nextId ? contractCustomers[nextId] ?? '' : '';
                        updateGroup(group.id, {
                          contractId: nextId,
                          ...(contractCustomer && !group.customerId ? { customerId: contractCustomer } : {}),
                        });
                      }}
                      disabled={busy}
                    />
                  </label>
                  <label style={{ display: 'grid', gap: 4 }}>
                    <span style={hintStyle}>Дата прихода списка</span>
                    <Input
                      type="date"
                      value={group.arrivalDate}
                      onChange={(e) => updateGroup(group.id, { arrivalDate: e.target.value })}
                      disabled={busy}
                    />
                  </label>
                  <label style={{ display: 'grid', gap: 4 }}>
                    <span style={hintStyle}>Номер накладной списка</span>
                    <Input
                      value={group.waybillNumber}
                      onChange={(e) => updateGroup(group.id, { waybillNumber: e.target.value })}
                      placeholder={waybillNumber.trim() ? 'как в общих' : 'накладная'}
                      disabled={busy}
                    />
                  </label>
                </div>
                <label style={{ display: 'grid', gap: 4 }}>
                  <span style={hintStyle}>Номера двигателей этой марки — вставьте список</span>
                  <textarea
                    {...(index === 0 ? { 'data-bulk-intake-numbers': 'true' } : {})}
                    data-bulk-intake-group-numbers="true"
                    value={group.text}
                    onChange={(e) => updateGroup(group.id, { text: e.target.value })}
                    disabled={busy}
                    rows={4}
                    placeholder={'Например:\n1234567\n7654321, 1112223\n4567890'}
                    style={{
                      width: '100%',
                      resize: 'vertical',
                      padding: 8,
                      borderRadius: 8,
                      border: '1px solid var(--input-border, #cbd5e1)',
                      background: 'var(--input-bg, #fff)',
                      fontFamily: 'monospace',
                      fontSize: 13,
                      lineHeight: 1.45,
                    }}
                  />
                </label>
              </div>
            );
          })}
        </div>

        {previewBusy && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, ...hintStyle }}>
            <Spinner size={18} /> Проверяю номера на дубли…
          </div>
        )}

        {rows.length > 0 && (
          <>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <span style={{ fontSize: 13 }}>
                Номеров: <b>{rows.length}</b> · заведём: <b>{toCreate}</b> · дополним: <b>{toUpdate}</b> · пропустим:{' '}
                <b>{summary.skip}</b> · списков: <b>{groups.length}</b>
              </span>
              <Button size="sm" variant="outline" tone="neutral" disabled={busy} onClick={() => applyMassTemplate('all')}>
                Разложить по всем
              </Button>
              <Button
                size="sm"
                variant="outline"
                tone="neutral"
                disabled={busy || selectedCount === 0}
                data-bulk-intake-mass-apply-selected="true"
                onClick={() => applyMassTemplate('selected')}
              >
                Разложить по отмеченным ({selectedCount})
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  const allSelected = rows.every((row) => selectedRows[row.key] === true);
                  const next: Record<string, boolean> = {};
                  if (!allSelected) for (const row of rows) next[row.key] = true;
                  setSelectedRows(next);
                }}
              >
                {rows.every((row) => selectedRows[row.key] === true) ? 'Снять отметки' : 'Отметить все'}
              </Button>
              {duplicates.length > 0 && (
                <>
                  <span style={hintStyle}>Дубли ({duplicates.length}):</span>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAllDuplicates('skip')}>
                    всем «пропустить»
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAllDuplicates('update')}>
                    всем «обновить»
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAllDuplicates('repeat_arrival')}>
                    всем «повторный заезд»
                  </Button>
                </>
              )}
            </div>
            <details
              data-bulk-intake-individual="true"
              style={{ border: '1px solid var(--border, #e2e8f0)', borderRadius: 10, padding: '6px 10px' }}
            >
              <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>Индивидуально по каждому</summary>
              <div style={hintStyle}>
                Значение списка или общее поле — по умолчанию. Пустая ячейка значит «как в списке / общих».
              </div>
              <div style={{ maxHeight: 300, overflow: 'auto' }}>
                <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12 }}>
                  <thead>
                    <tr style={{ textAlign: 'left', color: 'var(--muted, #64748b)' }}>
                      <th style={{ padding: '4px 6px' }} />
                      <th style={{ padding: '4px 6px' }}>Номер</th>
                      <th style={{ padding: '4px 6px' }}>Марка</th>
                      <th style={{ padding: '4px 6px' }}>Контрагент</th>
                      <th style={{ padding: '4px 6px' }}>Договор</th>
                      <th style={{ padding: '4px 6px' }}>Входной контроль ОТК</th>
                      <th style={{ padding: '4px 6px' }}>Номер накладной</th>
                      <th style={{ padding: '4px 6px' }}>Дата дефектовки</th>
                      <th style={{ padding: '4px 6px' }}>Картер верхний — утиль</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((item) => {
                      const rowGroup = item.groupId ? groupById.get(item.groupId) ?? null : null;
                      const rowCustomer = rowCustomers[item.key] || rowGroup?.customerId || customerId || '';
                      const rowContractOptions = contractOptionsFor(rowCustomer);
                      return (
                        <tr key={`ind#${item.key}`} style={{ borderTop: '1px solid var(--border, #e2e8f0)' }}>
                          <td style={{ padding: '4px 6px', textAlign: 'center' }}>
                            <input
                              type="checkbox"
                              aria-label={`Отметить двигатель ${item.number}`}
                              data-bulk-intake-row-select="true"
                              checked={selectedRows[item.key] === true}
                              disabled={busy}
                              onChange={(e) => setSelectedRows((prev) => ({ ...prev, [item.key]: e.target.checked }))}
                            />
                          </td>
                          <td style={{ padding: '4px 6px', fontFamily: 'monospace' }}>{item.number}</td>
                          <td style={{ padding: '4px 6px', minWidth: 180 }}>
                            <EntityReferenceField
                              target="engine_brand"
                              targetLabel="Марка двигателя"
                              value={rowBrands[item.key] || null}
                              options={brands}
                              placeholder={
                                rowGroup?.brandId ? 'как в списке' : brandId ? 'как в общих' : 'марка не выбрана'
                              }
                              onChange={(next) => setRowBrands((prev) => ({ ...prev, [item.key]: next ?? '' }))}
                              canCreate={canCreateBrand}
                              onCreate={createBrand}
                              disabled={busy}
                            />
                          </td>
                          <td style={{ padding: '4px 6px', minWidth: 170 }}>
                            <EntityReferenceField
                              target="customer"
                              targetLabel="Контрагент"
                              value={rowCustomers[item.key] || null}
                              options={customers}
                              placeholder={
                                rowGroup?.customerId
                                  ? 'как в списке'
                                  : customerId
                                    ? 'как в общих'
                                    : 'контрагент не выбран'
                              }
                              onChange={(next) => {
                                setRowCustomers((prev) => ({ ...prev, [item.key]: next ?? '' }));
                                setRowContracts((prev) => ({ ...prev, [item.key]: '' }));
                              }}
                              disabled={busy}
                            />
                          </td>
                          <td style={{ padding: '4px 6px', minWidth: 170 }}>
                            <EntityReferenceField
                              target="contract"
                              targetLabel="Договор"
                              value={rowContracts[item.key] || null}
                              options={rowContractOptions}
                              placeholder={
                                rowGroup?.contractId
                                  ? 'как в списке'
                                  : contractId
                                    ? 'как в общих'
                                    : 'договор не выбран'
                              }
                              onChange={(next) => {
                                const nextId = next ?? '';
                                setRowContracts((prev) => ({ ...prev, [item.key]: nextId }));
                                const contractCustomer = nextId ? contractCustomers[nextId] ?? '' : '';
                                if (contractCustomer) {
                                  setRowCustomers((prev) => ({
                                    ...prev,
                                    [item.key]: prev[item.key] || contractCustomer,
                                  }));
                                }
                              }}
                              disabled={busy}
                            />
                          </td>
                          <td style={{ padding: '4px 6px' }}>
                            <Input
                              type="date"
                              value={rowOtk[item.key] ?? ''}
                              placeholder={rowGroup?.arrivalDate || arrivalDate || ''}
                              disabled={busy}
                              data-bulk-intake-row-otk="true"
                              onChange={(e) => setRowOtk((prev) => ({ ...prev, [item.key]: e.target.value }))}
                            />
                          </td>
                          <td style={{ padding: '4px 6px' }}>
                            <Input
                              value={rowWaybills[item.key] ?? ''}
                              placeholder={
                                rowGroup?.waybillNumber
                                  ? 'как в списке'
                                  : waybillNumber.trim()
                                    ? 'как в общих'
                                    : 'накладная'
                              }
                              disabled={busy}
                              data-bulk-intake-row-waybill="true"
                              onChange={(e) => setRowWaybills((prev) => ({ ...prev, [item.key]: e.target.value }))}
                              style={{ width: 130 }}
                            />
                          </td>
                          <td style={{ padding: '4px 6px' }}>
                            <Input
                              type="date"
                              value={rowDefect[item.key] ?? ''}
                              placeholder={defectDate || ''}
                              disabled={busy}
                              data-bulk-intake-row-defect="true"
                              onChange={(e) => setRowDefect((prev) => ({ ...prev, [item.key]: e.target.value }))}
                            />
                          </td>
                          <td style={{ padding: '4px 6px', textAlign: 'center' }}>
                            <input
                              type="checkbox"
                              aria-label={`Картер верхний в утиль — двигатель ${item.number}`}
                              data-bulk-intake-row-scrap="true"
                              checked={Boolean(rowScrap[item.key])}
                              disabled={busy}
                              onChange={(e) => setRowScrap((prev) => ({ ...prev, [item.key]: e.target.checked }))}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </details>

            <div
              style={{
                maxHeight: 360,
                overflow: 'auto',
                border: '1px solid var(--border, #e2e8f0)',
                borderRadius: 10,
              }}
            >
              <table data-bulk-intake-preview="true" style={{ borderCollapse: 'collapse', width: '100%', fontSize: 13 }}>
                <thead>
                  <tr style={{ textAlign: 'left', color: 'var(--muted, #64748b)', fontSize: 12 }}>
                    <th style={{ padding: '6px 8px' }}>№</th>
                    <th style={{ padding: '6px 8px' }}>Номер</th>
                    <th style={{ padding: '6px 8px' }}>Марка</th>
                    <th style={{ padding: '6px 8px' }}>Договор</th>
                    <th style={{ padding: '6px 8px' }}>Накладная</th>
                    <th style={{ padding: '6px 8px' }}>Внутренний номер</th>
                    <th style={{ padding: '6px 8px' }}>Что с ним</th>
                    <th style={{ padding: '6px 8px' }}>Действие</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item, index) => (
                    <tr key={`${item.key}#${index}`} style={{ borderTop: '1px solid var(--border, #e2e8f0)' }}>
                      <td style={{ padding: '6px 8px', color: 'var(--muted, #64748b)' }}>{index + 1}</td>
                      <td style={{ padding: '6px 8px', fontFamily: 'monospace' }}>{item.number}</td>
                      <td style={{ padding: '6px 8px' }}>{brandLabelById.get(item.effectiveBrandId) ?? '—'}</td>
                      <td style={{ padding: '6px 8px' }}>{contractLabelById.get(item.effectiveContractId) ?? '—'}</td>
                      <td style={{ padding: '6px 8px' }}>{item.effectiveWaybillNumber || '—'}</td>
                      <td style={{ padding: '6px 8px' }}>
                        {item.existing?.internalNumber ? (
                          <span
                            style={{ color: 'var(--muted, #64748b)' }}
                            title="В карточке уже стоит — «Обновить» его не перезапишет"
                          >
                            {formatEngineInternalNumber(item.existing.internalNumber, item.existing.internalNumberYear)}
                          </span>
                        ) : (
                          <Input
                            value={item.rawInternal}
                            placeholder="41/26"
                            disabled={busy}
                            data-bulk-intake-internal="true"
                            onChange={(e) =>
                              setInternalNumbers((prev) => ({ ...prev, [item.key]: e.target.value }))
                            }
                            onPaste={(e) => {
                              if (pasteInternalNumbers(index, e.clipboardData.getData('text'))) e.preventDefault();
                            }}
                            style={{ width: 110, fontFamily: 'monospace', fontSize: 12 }}
                          />
                        )}
                      </td>
                      <td style={{ padding: '6px 8px' }}>
                        {item.existing ? (
                          <span style={{ color: '#b45309' }}>
                            уже есть · приход {formatArrival(item.existing.arrivalDate)}
                            {item.existing.engineBrand ? ` · ${item.existing.engineBrand}` : ''}
                            {item.missing.length > 0 ? (
                              <div style={{ color: '#15803d' }}>
                                не хватает: {engineBulkIntakeFieldList(item.missing)}
                              </div>
                            ) : (
                              <div style={{ color: 'var(--muted, #64748b)' }}>всё уже есть</div>
                            )}
                            {item.conflicts.length > 0 && (
                              <div style={{ color: 'var(--muted, #64748b)', fontSize: 12 }}>
                                в карточке другое: {engineBulkIntakeFieldList(item.conflicts)} — не перезаписываю
                              </div>
                            )}
                          </span>
                        ) : (
                          <span style={{ color: '#15803d' }}>новый</span>
                        )}
                        {item.binding && (
                          <div style={{ marginTop: 4, fontSize: 12, color: 'var(--muted, #64748b)' }}>
                            привязано к {item.binding.engineNumber} — дополняем его карточку
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={busy}
                              onClick={() =>
                                setBindings((prev) => {
                                  const next = { ...prev };
                                  delete next[item.key];
                                  return next;
                                })
                              }
                            >
                              Отвязать
                            </Button>
                          </div>
                        )}
                        {!item.existing && !item.binding && item.similar.length > 0 && (
                          <div style={{ marginTop: 4, fontSize: 12, color: '#b45309' }}>
                            возможно, опечатка — в базе есть{' '}
                            {item.similar.map((candidate) => (
                              <Button
                                key={candidate.id}
                                size="sm"
                                variant="ghost"
                                disabled={busy}
                                title={`Вместо новой карточки дополнить двигатель ${candidate.engineNumber}`}
                                onClick={() =>
                                  setBindings((prev) => ({
                                    ...prev,
                                    [item.key]: { id: candidate.id, engineNumber: candidate.engineNumber },
                                  }))
                                }
                              >
                                {candidate.engineNumber}
                              </Button>
                            ))}
                          </div>
                        )}
                        {item.repeatedInBatch && (
                          <span style={{ marginLeft: 8, fontSize: 11, color: 'var(--muted, #64748b)' }}>
                            в списке дважды
                          </span>
                        )}
                      </td>
                      <td style={{ padding: '6px 8px' }}>
                        {item.existing ? (
                          <span style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
                            <Button
                              size="sm"
                              variant={item.action === 'update' ? 'primary' : 'ghost'}
                              disabled={busy || item.missing.length === 0}
                              title={
                                item.missing.length === 0
                                  ? 'В карточке уже всё есть — дописывать нечего'
                                  : 'Дописать в карточку только то, чего в ней нет (по умолчанию)'
                              }
                              onClick={() => setDecisions((p) => ({ ...p, [item.key]: { action: 'update' } }))}
                            >
                              Обновить
                            </Button>
                            <Button
                              size="sm"
                              variant={item.action === 'repeat_arrival' ? 'primary' : 'ghost'}
                              disabled={busy}
                              onClick={() => setDecisions((p) => ({ ...p, [item.key]: { action: 'repeat_arrival' } }))}
                            >
                              Повторный заезд
                            </Button>
                            <Button
                              size="sm"
                              variant={item.action === 'skip' ? 'primary' : 'ghost'}
                              disabled={busy}
                              onClick={() => setDecisions((p) => ({ ...p, [item.key]: { action: 'skip' } }))}
                            >
                              Пропустить
                            </Button>
                          </span>
                        ) : (
                          <span style={{ color: 'var(--muted, #64748b)' }}>завести карточку</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {overflow > 0 && (
          <div style={{ fontSize: 13, color: '#b91c1c' }}>
            Номеров {rows.length} — это больше предела в {ENGINE_BULK_INTAKE_MAX} за один заход. Разделите список.
          </div>
        )}

        {error && <div style={{ fontSize: 13, color: '#b91c1c' }}>{error}</div>}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button variant="ghost" disabled={busy} onClick={props.onClose}>
            Отмена
          </Button>
          <Button disabled={!canApply} onClick={() => void apply()}>
            {applyLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
