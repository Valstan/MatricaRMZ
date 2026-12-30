import React, { useEffect, useMemo, useRef, useState } from 'react';

import type { EntityReferenceTarget, IncomingLinkInfo } from '@matricarmz/shared';

import { Button } from '../components/Button.js';
import { AiSectionButton } from '../ai/AiSectionButton.js';
import { DeletionIntentDialog } from '../components/DeletionIntentDialog.js';
import { EntityReferenceField } from '../components/EntityReferenceField.js';
import { Input } from '../components/Input.js';
import { SearchModeToggle, searchModeOf } from '../components/SearchModeToggle.js';
import { SearchModeEmptyHint } from '../components/SearchModeHint.js';
import { useSearchMode } from '../hooks/useSearchMode.js';
import { ListCount } from '../components/ListCount.js';
import { RowNumberCell, RowNumberHeaderCell } from '../components/RowNumberCell.js';
import { SearchSelect } from '../components/SearchSelect.js';
import { MultiSearchSelect } from '../components/MultiSearchSelect.js';
import { buildLinkTypeOptions, normalizeForMatch, suggestLinkTargetCodeWithRules, type LinkRule } from '@matricarmz/shared';
import { applyClassicMasterdataPreset } from './masterdataClassicPreset.js';
import { matchesQueryInRecord } from '../utils/search.js';
import { fromInputDateValue, toInputDateValue } from '../utils/dateUtils.js';
import {
  createEngineBrandSummarySyncState,
  persistEngineBrandSummaries as persistEngineBrandSummariesShared,
  type EngineBrandSummarySyncState,
} from '../utils/engineBrandSummary.js';
import {
  deletePartSpecBrandLink,
  invalidateListAllPartSpecsCache,
  listAllPartSpecs,
  listPartSpecBrandLinks,
  upsertPartSpecBrandLink,
} from '../utils/partsPagination.js';

type EntityTypeRow = { id: string; code: string; name: string; updatedAt: number; deletedAt: number | null };
type AttrDefRow = {
  id: string;
  entityTypeId: string;
  code: string;
  name: string;
  dataType: string;
  isRequired: boolean;
  sortOrder: number;
  metaJson: string | null;
  updatedAt: number;
  deletedAt: number | null;
};

type EntityRow = { id: string; typeId: string; updatedAt: number; syncStatus: string; displayName?: string; searchText?: string };

const MASTERDATA_GROUPS: Array<{ key: string; title: string; subtitle: string; icon: string; color: string; tint: string }> = [
  {
    key: 'production',
    title: 'Производство',
    subtitle: 'Двигатели, детали, инструменты, операции, услуги',
    icon: '🏭',
    color: '#b45309',
    tint: 'rgba(180,83,9,0.08)',
  },
  {
    key: 'logistics',
    title: 'Снабжение и склад',
    subtitle: 'Контрагенты, склады, номенклатура, договоры',
    icon: '📦',
    color: '#1d4ed8',
    tint: 'rgba(37,99,235,0.08)',
  },
  {
    key: 'people',
    title: 'Персонал и оргструктура',
    subtitle: 'Сотрудники, подразделения, участки, должности',
    icon: '👥',
    color: '#7c3aed',
    tint: 'rgba(124,58,237,0.08)',
  },
  {
    key: 'finance',
    title: 'Финансы и учет',
    subtitle: 'Центры затрат, начисления, статьи',
    icon: '📊',
    color: '#0f766e',
    tint: 'rgba(15,118,110,0.08)',
  },
  {
    key: 'other',
    title: 'Прочее',
    subtitle: 'Дополнительные справочники',
    icon: '🧩',
    color: '#475569',
    tint: 'rgba(71,85,105,0.08)',
  },
];

function resolveMasterdataGroupKey(codeRaw: string): string {
  const code = String(codeRaw ?? '').trim().toLowerCase();
  if (
    code === 'engine_brand' ||
    code === 'part' ||
    code === 'service' ||
    code === 'tool' ||
    code === 'tool_catalog' ||
    code === 'tool_property' ||
    code === 'machine_operation' ||
    code === 'workshop_ref' ||
    code === 'product'
  ) {
    return 'production';
  }
  if (
    code === 'customer' ||
    code === 'contract' ||
    code === 'supplier_ref' ||
    code === 'warehouse_ref' ||
    code === 'storage_zone' ||
    code === 'stock_write_off_reason' ||
    code === 'nomenclature_group' ||
    code === 'unit'
  ) {
    return 'logistics';
  }
  if (
    code === 'employee' ||
    code === 'department' ||
    code === 'section' ||
    code === 'position_ref'
  ) {
    return 'people';
  }
  if (code === 'payroll_item' || code === 'cost_center') {
    return 'finance';
  }
  return 'other';
}

const TECHNICAL_HIDDEN_CODES = new Set<string>([
  'engine',
  'part',
  'link_field_rule',
  'telegram_chat',
  'telegram_message',
  'sync_event',
  // Цеха живут в `directory_workshops`, склады — в `warehouse_locations`; читают их
  // оттуда и это же меню, и карточки. Пока эти два EAV-типа оставались открытыми на
  // запись, «Добавить цех/склад» заводил запись, которую потом не видел никто.
  'workshop_ref',
  'warehouse_ref',
]);

export function MasterdataPage(props: {
  canViewMasterData: boolean;
  canEditMasterData: boolean;
  userRole: string;
}) {

  const [types, setTypes] = useState<EntityTypeRow[]>([]);
  const [selectedTypeId, setSelectedTypeId] = useState<string>('');
  const [defs, setDefs] = useState<AttrDefRow[]>([]);
  const [entities, setEntities] = useState<EntityRow[]>([]);
  const [selectedEntityId, setSelectedEntityId] = useState<string>('');
  const [entityQuery, setEntityQuery] = useState<string>('');
  const { similar: entitySearchSimilar, toggle: toggleEntitySearchSimilar } = useSearchMode({ query: entityQuery });
  const [entityAttrs, setEntityAttrs] = useState<Record<string, unknown>>({});
  // Кнопочное сохранение карточки записи: правки копятся локально, пишутся по «Сохранить».
  const [dirtyAttrCodes, setDirtyAttrCodes] = useState<Set<string>>(new Set());
  const [brandCardDirty, setBrandCardDirty] = useState(false);
  const [status, setStatus] = useState<string>('');
  const [linkRules, setLinkRules] = useState<LinkRule[]>([]);
  const [entityFilter, setEntityFilter] = useState<'all' | 'named' | 'empty'>('all');
  const [showDefsPanel, setShowDefsPanel] = useState(false);
  const [advancedMode, setAdvancedMode] = useState(false);
  const [expandedTreeGroups, setExpandedTreeGroups] = useState<Record<string, boolean>>({});
  const [engineBrandName, setEngineBrandName] = useState<string>('');
  const [partsOptions, setPartsOptions] = useState<Array<{ id: string; label: string }>>([]);
  const [engineBrandPartIds, setEngineBrandPartIds] = useState<string[]>([]);
  const committedBrandPartIdsRef = useRef<string[]>([]);
  const [partsStatus, setPartsStatus] = useState<string>('');
  const autoResyncedTypes = useRef<Set<string>>(new Set());
  const summaryPersistState = useRef<EngineBrandSummarySyncState>(createEngineBrandSummarySyncState());
  const summaryDeps = useMemo(
    () => ({
      entityTypesList: async () => (await window.matrica.admin.entityTypes.list()) as unknown[],
      upsertAttributeDef: async (args: {
        entityTypeId: string;
        code: string;
        name: string;
        dataType: 'number';
        sortOrder: number;
      }) => window.matrica.admin.attributeDefs.upsert(args),
      setEntityAttr: async (entityId: string, code: string, value: number) =>
        window.matrica.admin.entities.setAttr(entityId, code, value) as Promise<{ ok: boolean; error?: string }>,
      listPartsByBrand: async (args: { engineBrandId: string; limit: number; offset?: number }) =>
        (args.offset ?? 0) > 0
          ? { ok: true as const, parts: [] as unknown[] }
          : listAllPartSpecs({ engineBrandId: args.engineBrandId }),
    }),
    [],
  );

  const [deleteDialog, setDeleteDialog] = useState<
    | {
        open: true;
        entityId: string;
        entityLabel: string;
        loading: boolean;
        error: string | null;
        links: IncomingLinkInfo[] | null;
      }
    | { open: false }
  >({ open: false });

  const [intentDelete, setIntentDelete] = useState<{ entityId: string; entityLabel: string } | null>(null);

  const [incomingLinks, setIncomingLinks] = useState<{ loading: boolean; error: string | null; links: IncomingLinkInfo[] }>({
    loading: false,
    error: null,
    links: [],
  });

  const [typeDeleteDialog, setTypeDeleteDialog] = useState<
    | {
        open: true;
        typeId: string;
        typeName: string;
        loading: boolean;
        error: string | null;
        counts: { entities: number; defs: number } | null;
        deleteEntities: boolean;
        deleteDefs: boolean;
      }
    | { open: false }
  >({ open: false });

  const [defDeleteDialog, setDefDeleteDialog] = useState<
    | {
        open: true;
        defId: string;
        defName: string;
        defDataType: string;
        loading: boolean;
        error: string | null;
        counts: { values: number } | null;
        deleteValues: boolean;
      }
    | { open: false }
  >({ open: false });

  const selectedType = useMemo(() => types.find((t) => t.id === selectedTypeId) ?? null, [types, selectedTypeId]);
  const selectedEntity = useMemo(() => entities.find((e) => e.id === selectedEntityId) ?? null, [entities, selectedEntityId]);
  const canUseDangerActions = props.canEditMasterData && advancedMode;
  const canForceDelete = props.userRole === 'admin' || props.userRole === 'superadmin';

  const addEntityLabel = useMemo(() => {
    if (!selectedType) return 'Добавить запись';
    const nameMap: Record<string, string> = {
      engine_brand: 'Добавить марку двигателя',
      part: 'Добавить деталь',
      service: 'Добавить услугу',
      tool: 'Добавить инструмент',
      product: 'Добавить товар',
      customer: 'Добавить заказчика',
      contract: 'Добавить контракт',
      employee: 'Добавить сотрудника',
      unit: 'Добавить ед. измерения',
      department: 'Добавить подразделение',
      nomenclature_group: 'Добавить группу номенклатуры',
      supplier_ref: 'Добавить поставщика',
      warehouse_ref: 'Добавить склад',
      position_ref: 'Добавить должность',
      section: 'Добавить участок',
      tool_catalog: 'Добавить каталог инструментов',
      tool_property: 'Добавить свойство инструмента',
      machine_operation: 'Добавить операцию',
      workshop_ref: 'Добавить цех',
      payroll_item: 'Добавить статью начисления',
      cost_center: 'Добавить центр затрат',
    };
    return nameMap[selectedType.code] ?? `Добавить ${selectedType.name.toLowerCase()}`;
  }, [selectedType]);

  const sortedNonTechnicalTypes = useMemo(() => {
    return types
      .filter((t) => !TECHNICAL_HIDDEN_CODES.has(t.code))
      .slice()
      .sort((a, b) => {
        return String(a.name).localeCompare(String(b.name), 'ru');
      });
  }, [types]);

  const visibleTypes = useMemo(() => sortedNonTechnicalTypes, [sortedNonTechnicalTypes]);
  const masterdataTreeGroups = useMemo(() => {
    const byGroup = new Map<string, EntityTypeRow[]>();
    for (const t of visibleTypes) {
      const key = resolveMasterdataGroupKey(t.code);
      if (!byGroup.has(key)) byGroup.set(key, []);
      byGroup.get(key)!.push(t);
    }
    return MASTERDATA_GROUPS
      .map((group) => ({ ...group, items: byGroup.get(group.key) ?? [] }))
      .filter((group) => group.items.length > 0);
  }, [visibleTypes]);

  const visibleDefs = useMemo(() => defs.filter((d) => d.code !== 'category_id'), [defs]);

  const filteredEntities = useMemo(() => {
    let list = entities;
    if (entityFilter === 'named') list = list.filter((e) => String(e.displayName ?? '').trim());
    if (entityFilter === 'empty') list = list.filter((e) => !String(e.displayName ?? '').trim());
    return list.filter((row) => matchesQueryInRecord(entityQuery, row, undefined, searchModeOf(entitySearchSimilar)));
  }, [entities, entityQuery, entityFilter, entitySearchSimilar]);

  const linkTargetByCode: Record<string, string> = {
    customer_id: 'customer',
    contract_id: 'contract',
    work_order_id: 'work_order',
    workshop_id: 'workshop',
    section_id: 'section',
  };

  function safeParseMetaJson(metaJson: string | null): any | null {
    if (!metaJson) return null;
    try {
      return JSON.parse(metaJson);
    } catch {
      return null;
    }
  }

  function getLinkTargetTypeCode(def: AttrDefRow): string | null {
    const meta = safeParseMetaJson(def.metaJson);
    const fromMeta = meta?.linkTargetTypeCode;
    if (typeof fromMeta === 'string' && fromMeta.trim()) return fromMeta.trim();
    return linkTargetByCode[def.code] ?? null;
  }

  function normalizeLookupBaseCode(baseCodeRaw: string): string {
    const baseCode = String(baseCodeRaw ?? '').trim().toLowerCase();
    if (baseCode === 'shop' || baseCode === 'supplier' || baseCode === 'counterparty') return 'customer';
    if (baseCode === 'position') return 'position_ref';
    // 'workshop' намеренно не редиректится на legacy workshop_ref — канон цеха в
    // directory_workshops, link-поля резолвятся в refreshLinkOptions.
    return baseCode;
  }

  function getTextLookupConfig(def: AttrDefRow): { targetTypeCode: string; storeAs: 'id' | 'label' } | null {
    if (def.dataType !== 'text') return null;
    const meta = safeParseMetaJson(def.metaJson);
    const explicitTarget = typeof meta?.lookupTargetTypeCode === 'string' ? String(meta.lookupTargetTypeCode).trim() : '';
    const explicitStore = meta?.lookupStoreAs === 'id' ? 'id' : meta?.lookupStoreAs === 'label' ? 'label' : null;
    if (explicitTarget) {
      return { targetTypeCode: explicitTarget, storeAs: explicitStore ?? (def.code.endsWith('_id') ? 'id' : 'label') };
    }
    const code = String(def.code ?? '').trim().toLowerCase();
    if (!code) return null;
    if (code.endsWith('_id')) {
      const baseCode = normalizeLookupBaseCode(code.slice(0, -3));
      if (!baseCode) return null;
      return { targetTypeCode: baseCode, storeAs: 'id' };
    }
    const aliases: Record<string, string> = {
      unit: 'unit',
      shop: 'customer',
      supplier: 'customer',
      customer: 'customer',
      counterparty: 'customer',
      department: 'department',
      section: 'section',
      position: 'position_ref',
      employee: 'employee',
      contract: 'contract',
    };
    const targetTypeCode = aliases[code];
    if (!targetTypeCode) return null;
    return { targetTypeCode, storeAs: 'label' };
  }

  function formatDefDataType(def: AttrDefRow): string {
    if (def.dataType !== 'link') return def.dataType;
    const targetCode = getLinkTargetTypeCode(def);
    if (!targetCode) return 'link';
    const t = types.find((x) => x.code === targetCode);
    return `link → ${t ? t.name : targetCode}`;
  }

  const [linkOptions, setLinkOptions] = useState<Record<string, { id: string; label: string }[]>>({});
  const [lookupOptionsByCode, setLookupOptionsByCode] = useState<Record<string, { id: string; label: string }[]>>({});
  const lookupMetaByAttrCode = useRef<Record<string, { typeId: string; storeAs: 'id' | 'label' }>>({});

  const outgoingLinks = useMemo(() => {
    const linkDefs = visibleDefs.filter((d) => d.dataType === 'link');
    return linkDefs.map((d) => {
      const targetTypeCode = getLinkTargetTypeCode(d);
      const targetType = targetTypeCode ? types.find((t) => t.code === targetTypeCode) ?? null : null;
      const targetTypeName = targetType?.name ?? (targetTypeCode ?? '—');
      const raw = entityAttrs[d.code];
      const targetEntityId = typeof raw === 'string' && raw.trim() ? raw.trim() : null;
      const opt = targetEntityId ? (linkOptions[d.code] ?? []).find((x) => x.id === targetEntityId) ?? null : null;
      return {
        defId: d.id,
        attributeCode: d.code,
        attributeName: d.name,
        targetTypeId: targetType?.id ?? null,
        targetTypeName,
        targetEntityId,
        targetEntityLabel: opt?.label ?? null,
      };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- getLinkTargetTypeCode is a pure body-declared helper over def.metaJson/code; its identity changes every render (it closes over a per-render literal map), so listing it would defeat memoization without changing results
  }, [visibleDefs, entityAttrs, linkOptions, types]);

  async function refreshTypes() {
    const rows = await window.matrica.admin.entityTypes.list();
    setTypes(rows);
    setSelectedTypeId((prev) => {
      const nextVisible = rows.filter((t) => !TECHNICAL_HIDDEN_CODES.has(t.code));
      if (prev && nextVisible.some((t) => t.id === prev)) return prev;
      return nextVisible[0]?.id ?? '';
    });
    if (rows.length > 0) {
      void loadLinkRules(rows as any);
    }
  }

  async function resyncSelectedType(
    typeId: string | null | undefined,
    opts?: { skipTypesRefresh?: boolean; silent?: boolean },
  ) {
    const targetTypeId = String(typeId ?? '').trim();
    if (!targetTypeId) return;
    try {
      if (!opts?.silent) setStatus('Подгружаем справочник с сервера…');
      const r = await window.matrica.admin.entityTypes.resyncFromServer(targetTypeId);
      if (!r?.ok) {
        if (!opts?.silent) setStatus(`Ошибка подгрузки: ${r?.error ?? 'unknown'}`);
        return;
      }
      if (r.sync && r.sync.ok === false) {
        if (!opts?.silent) setStatus(`Синхронизация не завершилась: ${r.sync.error ?? 'unknown'}`);
        return;
      }
      const resolvedId = r?.resync?.resolvedId ? String(r.resync.resolvedId) : null;
      const needsRefresh = !opts?.skipTypesRefresh || (resolvedId && resolvedId !== targetTypeId);
      if (needsRefresh) {
        await refreshTypes();
      }
      const nextTypeId = resolvedId && resolvedId !== targetTypeId ? resolvedId : targetTypeId;
      if (nextTypeId !== targetTypeId) setSelectedTypeId(nextTypeId);
      await refreshDefs(nextTypeId);
      await refreshEntities(nextTypeId);
      if (!opts?.silent) {
        setStatus('Справочник обновлён.');
        setTimeout(() => setStatus(''), 1200);
      }
    } catch (e) {
      if (!opts?.silent) setStatus(`Ошибка: ${String(e)}`);
    }
  }

  async function resyncAllMasterdata() {
    try {
      setStatus('Подгружаем все справочники и карточки…');
      const r = await window.matrica.admin.entityTypes.resyncAllFromServer();
      if (!r?.ok) {
        setStatus(`Ошибка подгрузки: ${r?.error ?? 'unknown'}`);
        return;
      }
      if (r.sync && r.sync.ok === false) {
        setStatus(`Синхронизация не завершилась: ${r.sync.error ?? 'unknown'}`);
        return;
      }
      autoResyncedTypes.current.clear();
      await refreshTypes();
      if (selectedTypeId) {
        await refreshDefs(selectedTypeId);
        await refreshEntities(selectedTypeId);
      }
      setStatus('Справочники обновлены.');
      setTimeout(() => setStatus(''), 1200);
    } catch (e) {
      setStatus(`Ошибка: ${String(e)}`);
    }
  }

  async function refreshLookupOptions(defsForType: AttrDefRow[]) {
    try {
      const nextOptions: Record<string, { id: string; label: string }[]> = {};
      const nextMeta: Record<string, { typeId: string; storeAs: 'id' | 'label' }> = {};
      for (const d of defsForType) {
        const cfg = getTextLookupConfig(d);
        if (!cfg) continue;
        const targetType = types.find((t) => t.code === cfg.targetTypeCode);
        if (!targetType?.id) continue;
        const rows = await window.matrica.admin.entities.listByEntityType(String(targetType.id));
        nextOptions[d.code] = (rows as any[])
          .map((r) => ({ id: String(r.id), label: String(r.displayName ?? r.id) }))
          .sort((a, b) => a.label.localeCompare(b.label, 'ru'));
        nextMeta[d.code] = { typeId: String(targetType.id), storeAs: cfg.storeAs };
      }
      lookupMetaByAttrCode.current = nextMeta;
      setLookupOptionsByCode(nextOptions);
    } catch {
      lookupMetaByAttrCode.current = {};
      setLookupOptionsByCode({});
    }
  }

  async function createLookupEntity(attrCode: string, label: string): Promise<string | null> {
    const cfg = lookupMetaByAttrCode.current[attrCode];
    const typeId = cfg?.typeId;
    const name = label.trim();
    if (!typeId || !name) return null;
    // B5b-2: складские справочники — строгие таблицы, пишутся дверью (онлайн).
    const targetType = types.find((t) => String(t.id) === String(typeId));
    const code = String(targetType?.code ?? '');
    if (code === 'nomenclature_group' || code === 'unit' || code === 'stock_write_off_reason') {
      const saved =
        code === 'nomenclature_group'
          ? await window.matrica.warehouse.nomenclatureGroupCreate({ name })
          : code === 'unit'
            ? await window.matrica.warehouse.unitCreate({ name })
            : await window.matrica.warehouse.writeoffReasonCreate({ name });
      if (!saved.ok) return null;
      await refreshLookupOptions(visibleDefs);
      return saved.row.id;
    }
    // B5c-2: инструмент и свойства инструмента — строгие таблицы (EAV-коды заморожены).
    if (code === 'tool') {
      const saved = await window.matrica.tools.create();
      if (!saved.ok) return null;
      await window.matrica.tools.setAttr({ toolId: saved.tool.id, code: 'name', value: name });
      await refreshLookupOptions(visibleDefs);
      return saved.tool.id;
    }
    if (code === 'tool_property') {
      const saved = await window.matrica.tools.properties.create();
      if (!saved.ok) return null;
      await window.matrica.tools.properties.setAttr({ id: saved.id, code: 'name', value: name });
      await refreshLookupOptions(visibleDefs);
      return saved.id;
    }
    const created = await window.matrica.admin.entities.create(typeId);
    if (!created.ok || !created.id) return null;
    await window.matrica.admin.entities.setAttr(created.id, 'name', name);
    await refreshLookupOptions(visibleDefs);
    return created.id;
  }

  async function loadLinkRules(rows?: EntityTypeRow[]) {
    try {
      const list = rows ?? (await window.matrica.admin.entityTypes.list());
      const ruleType = (list as any[]).find((t) => t.code === 'link_field_rule');
      if (!ruleType?.id) {
        setLinkRules([]);
        return;
      }
      const items = await window.matrica.admin.entities.listByEntityType(String(ruleType.id));
      const rules: LinkRule[] = [];
      for (const row of items as any[]) {
        const details = await window.matrica.admin.entities.get(String(row.id));
        const attrs = details.attributes ?? {};
        const fieldName = String(attrs.field_name ?? '').trim();
        const targetTypeCode = String(attrs.target_type_code ?? '').trim();
        const priority = Number(attrs.priority ?? 0) || 0;
        if (fieldName && targetTypeCode) rules.push({ fieldName, targetTypeCode, priority });
      }
      setLinkRules(rules);
    } catch {
      setLinkRules([]);
    }
  }

  async function upsertLinkRule(fieldName: string, targetTypeCode: string) {
    const ruleType = types.find((t) => t.code === 'link_field_rule');
    if (!ruleType) return;
    const list = await window.matrica.admin.entities.listByEntityType(ruleType.id);
    const normalized = normalizeForMatch(fieldName);
    for (const row of list as any[]) {
      const details = await window.matrica.admin.entities.get(String(row.id));
      const attrs = details.attributes ?? {};
      const existingName = normalizeForMatch(String(attrs.field_name ?? ''));
      if (existingName && existingName === normalized) {
        await window.matrica.admin.entities.setAttr(String(row.id), 'target_type_code', targetTypeCode);
        if (!attrs.priority) await window.matrica.admin.entities.setAttr(String(row.id), 'priority', 100);
        await loadLinkRules();
        return;
      }
    }
    const created = await window.matrica.admin.entities.create(ruleType.id);
    if (!created.ok || !created.id) return;
    await window.matrica.admin.entities.setAttr(created.id, 'field_name', fieldName);
    await window.matrica.admin.entities.setAttr(created.id, 'target_type_code', targetTypeCode);
    await window.matrica.admin.entities.setAttr(created.id, 'priority', 100);
    await loadLinkRules();
  }

  async function refreshDefs(typeId: string) {
    const rows = await window.matrica.admin.attributeDefs.listByEntityType(typeId);
    setDefs(rows);
  }

  async function refreshEntities(typeId: string, opts?: { selectId?: string }) {
    const rows = await window.matrica.admin.entities.listByEntityType(typeId);
    setEntities(rows as any);
    const desired = opts?.selectId ?? selectedEntityId;
    if (desired && rows.find((r) => r.id === desired)) setSelectedEntityId(desired);
    else setSelectedEntityId(rows[0]?.id ?? '');
  }

  function closeDeleteDialog() {
    setDeleteDialog({ open: false });
  }

  function closeTypeDeleteDialog() {
    setTypeDeleteDialog({ open: false });
  }

  async function openTypeDeleteDialog(typeId: string) {
    const name = types.find((t) => t.id === typeId)?.name ?? '';
    setTypeDeleteDialog({
      open: true,
      typeId,
      typeName: name || '—',
      loading: true,
      error: null,
      counts: null,
      deleteEntities: false,
      deleteDefs: false,
    });
    const r = await window.matrica.admin.entityTypes.deleteInfo(typeId).catch((e) => ({ ok: false as const, error: String(e) }));
    if (!r.ok) {
      setTypeDeleteDialog({
        open: true,
        typeId,
        typeName: name || '—',
        loading: false,
        error: r.error ?? 'unknown',
        counts: { entities: 0, defs: 0 },
        deleteEntities: false,
        deleteDefs: false,
      });
      return;
    }
    setTypeDeleteDialog((p) =>
      p.open
        ? {
            ...p,
            loading: false,
            error: null,
            typeName: r.type?.name ?? p.typeName,
            counts: r.counts ?? { entities: 0, defs: 0 },
          }
        : p,
    );
  }

  async function doDeleteType() {
    if (!typeDeleteDialog.open) return;
    setTypeDeleteDialog((p) => (p.open ? { ...p, loading: true, error: null } : p));
    const args = {
      entityTypeId: typeDeleteDialog.typeId,
      deleteEntities: !!typeDeleteDialog.deleteEntities,
      deleteDefs: !!typeDeleteDialog.deleteDefs,
    };
    setStatus('Удаление раздела...');
    const r = await window.matrica.admin.entityTypes.delete(args).catch((e) => ({ ok: false as const, error: String(e) }));
    if (!r.ok) {
      setTypeDeleteDialog((p) => (p.open ? { ...p, loading: false, error: r.error ?? 'unknown' } : p));
      setStatus(`Ошибка: ${r.error ?? 'unknown'}`);
      return;
    }
    setStatus(`Раздел удалён (записей удалено: ${r.deletedEntities ?? 0})`);
    await refreshTypes();
    setSelectedTypeId('');
    setSelectedEntityId('');
    setDefs([]);
    setEntities([]);
    setEntityAttrs({});
    closeTypeDeleteDialog();
  }

  function closeDefDeleteDialog() {
    setDefDeleteDialog({ open: false });
  }

  async function openDefDeleteDialog(def: AttrDefRow) {
    setDefDeleteDialog({
      open: true,
      defId: def.id,
      defName: def.name,
      defDataType: formatDefDataType(def),
      loading: true,
      error: null,
      counts: null,
      deleteValues: false,
    });
    const r = await window.matrica.admin.attributeDefs.deleteInfo(def.id).catch((e) => ({ ok: false as const, error: String(e) }));
    if (!r.ok) {
      setDefDeleteDialog({
        open: true,
        defId: def.id,
        defName: def.name,
        defDataType: formatDefDataType(def),
        loading: false,
        error: r.error ?? 'unknown',
        counts: { values: 0 },
        deleteValues: false,
      });
      return;
    }
    setDefDeleteDialog((p) => (p.open ? { ...p, loading: false, error: null, counts: r.counts ?? { values: 0 } } : p));
  }

  async function doDeleteDef() {
    if (!defDeleteDialog.open) return;
    setDefDeleteDialog((p) => (p.open ? { ...p, loading: true, error: null } : p));
    setStatus('Удаление свойства...');
    const r = await window.matrica.admin.attributeDefs
      .delete({ attributeDefId: defDeleteDialog.defId, deleteValues: !!defDeleteDialog.deleteValues })
      .catch((e) => ({ ok: false as const, error: String(e) }));
    if (!r.ok) {
      setDefDeleteDialog((p) => (p.open ? { ...p, loading: false, error: r.error ?? 'unknown' } : p));
      setStatus(`Ошибка: ${r.error ?? 'unknown'}`);
      return;
    }
    setStatus(defDeleteDialog.deleteValues ? 'Свойство и значения удалены' : 'Свойство удалено');
    if (selectedTypeId) await refreshDefs(selectedTypeId);
    // Перезагрузим карточку записи (если открыта), чтобы исчезло поле.
    if (selectedEntityId) {
      await loadEntity(selectedEntityId);
      await refreshIncomingLinks(selectedEntityId);
    }
    closeDefDeleteDialog();
  }

  async function openDeleteDialog(entityId: string) {
    const label =
      entities.find((e) => e.id === entityId)?.displayName ??
      (entityId ? entityId.slice(0, 8) : '');

    // Ф2b: админ получает диалог намерения (все хранилища ссылок + 4 действия).
    // Не-админ остаётся на легаси-просмотре зависимостей («Перейти», без разрушения).
    if (canForceDelete) {
      setIntentDelete({ entityId, entityLabel: label });
      return;
    }
    setDeleteDialog({ open: true, entityId, entityLabel: label, loading: true, error: null, links: null });
    const r = await window.matrica.admin.entities.deleteInfo(entityId).catch((e) => ({ ok: false as const, error: String(e) }));
    if (!r.ok) {
      setDeleteDialog({ open: true, entityId, entityLabel: label, loading: false, error: r.error ?? 'unknown', links: [] });
      return;
    }
    setDeleteDialog({ open: true, entityId, entityLabel: label, loading: false, error: null, links: r.links ?? [] });
  }

  async function doSoftDelete(entityId: string) {
    setDeleteDialog((p) => (p.open ? { ...p, loading: true, error: null } : p));
    setStatus('Удаление...');
    const r = await window.matrica.admin.entities.softDelete(entityId);
    if (!r.ok) {
      setDeleteDialog((p) => (p.open ? { ...p, error: r.error ?? 'unknown' } : p));
      setStatus(`Ошибка: ${r.error ?? 'unknown'}`);
      setDeleteDialog((p) => (p.open ? { ...p, loading: false } : p));
      return;
    }
    setStatus('Удалено');
    if (selectedTypeId) await refreshEntities(selectedTypeId);
    setSelectedEntityId('');
    setEntityAttrs({});
    closeDeleteDialog();
  }

  /** Кнопочное сохранение карточки записи: пишет только изменённые поля. */
  async function saveEntityCard() {
    if (!props.canEditMasterData || !selectedEntityId) return;
    setStatus('Сохранение...');
    // Карточка марки двигателя: имя + набор деталей.
    if (selectedType?.code === 'engine_brand') {
      if (brandCardDirty) {
        const nextName = engineBrandName.trim();
        const r = await window.matrica.admin.entities.setAttr(selectedEntityId, 'name', nextName || null);
        if (!r.ok) {
          setStatus(`Ошибка: ${r.error ?? 'unknown'}`);
          return;
        }
        await updateBrandParts(engineBrandPartIds);
        setBrandCardDirty(false);
      }
      await refreshEntities(selectedTypeId);
      setStatus('Сохранено');
      return;
    }
    // Общий случай: изменённые атрибуты. json-поля редактируются строкой — парсим при записи.
    let failed = 0;
    const savedCodes = new Set<string>();
    for (const code of dirtyAttrCodes) {
      const def = defs.find((d) => d.code === code);
      let value = entityAttrs[code];
      if (def?.dataType === 'json' && typeof value === 'string') {
        try {
          value = value.trim() ? JSON.parse(value) : null;
        } catch {
          setStatus(`Ошибка: поле «${def.name}» — некорректный JSON`);
          failed += 1;
          continue;
        }
      }
      const r = await window.matrica.admin.entities.setAttr(selectedEntityId, code, value);
      if (!r.ok) {
        setStatus(`Ошибка: ${r.error ?? 'unknown'}`);
        failed += 1;
        continue;
      }
      savedCodes.add(code);
    }
    if (savedCodes.size > 0) {
      setDirtyAttrCodes((prev) => {
        const next = new Set(prev);
        for (const c of savedCodes) next.delete(c);
        return next;
      });
      await refreshEntities(selectedTypeId);
    }
    if (failed === 0) setStatus('Сохранено');
  }

  async function loadEntity(id: string) {
    const d = await window.matrica.admin.entities.get(id);
    setEntityAttrs(d.attributes ?? {});
    setDirtyAttrCodes(new Set());
    setBrandCardDirty(false);
  }

  async function loadPartsOptions() {
    setPartsStatus('Загрузка списка деталей...');
    const r = await listAllPartSpecs();
    if (!r.ok) {
      setPartsOptions([]);
      setPartsStatus(`Ошибка: ${r.error ?? 'unknown'}`);
      return;
    }
    const opts = r.parts.map((p: any) => ({
      id: String(p.id),
      label: String(p.name ?? p.article ?? p.id),
    }));
    opts.sort((a, b) => a.label.localeCompare(b.label, 'ru'));
    setPartsOptions(opts);
    setPartsStatus('');
  }

  async function persistEngineBrandSummaries(brandIds: string[]) {
    await persistEngineBrandSummariesShared(summaryDeps, summaryPersistState.current, brandIds);
  }

  async function loadBrandParts(brandId: string) {
    if (!brandId) return;
    const allIds: string[] = [];
    const seen = new Set<string>();
    const r = await listAllPartSpecs({ engineBrandId: brandId }).catch(() => ({ ok: false as const, error: 'unknown' }));
    if (!r.ok) {
      setEngineBrandPartIds([]);
      setPartsStatus(`Ошибка: ${r.error ?? 'unknown'}`);
      return;
    }
    for (const part of r.parts) {
      const partId = String((part as any)?.id || '').trim();
      if (!partId || seen.has(partId)) continue;
      seen.add(partId);
      allIds.push(partId);
    }
    setEngineBrandPartIds(allIds);
    committedBrandPartIdsRef.current = allIds;
  }

  async function updateBrandParts(nextIds: string[]) {
    const brandId = selectedEntityId;
    if (!brandId) return;
    if (!props.canEditMasterData) return;
    const committed = committedBrandPartIdsRef.current;
    const prev = new Set(committed);
    const next = new Set(nextIds);
    const toAdd = nextIds.filter((id) => !prev.has(id));
    const toRemove = committed.filter((id) => !next.has(id));

    for (const partId of toAdd) {
      const links = await listPartSpecBrandLinks({ partId });
      if (!links.ok) {
        setPartsStatus(`Ошибка: ${links.error ?? 'не удалось загрузить связи'}`);
        return;
      }
      const exists = links.brandLinks.find((l) => l.engineBrandId === brandId);
      if (exists?.id) continue;
      const fallbackAssembly = links.brandLinks.find((l) => l.assemblyUnitNumber?.trim())?.assemblyUnitNumber?.trim() || 'не задано';
      const up = await upsertPartSpecBrandLink({
        partId,
        engineBrandId: brandId,
        assemblyUnitNumber: fallbackAssembly || 'не задано',
        quantity: 0,
      });
      if (!up.ok) {
        setPartsStatus(`Ошибка: ${up.error ?? 'не удалось создать связь'}`);
        return;
      }
    }

    for (const partId of toRemove) {
      const links = await listPartSpecBrandLinks({ partId });
      if (!links.ok) {
        setPartsStatus(`Ошибка: ${links.error ?? 'не удалось загрузить связи'}`);
        return;
      }
      const current = links.brandLinks.find((l) => l.engineBrandId === brandId);
      if (!current?.id) continue;
      const del = await deletePartSpecBrandLink({ partId, linkId: String(current.id) });
      if (!del.ok) {
        setPartsStatus(`Ошибка: ${del.error ?? 'не удалось удалить связь'}`);
        return;
      }
    }
    committedBrandPartIdsRef.current = nextIds;
    setPartsStatus('Сохранено');
    invalidateListAllPartSpecsCache();
    void persistEngineBrandSummaries([brandId]);
    setTimeout(() => setPartsStatus(''), 900);
  }

  async function refreshIncomingLinks(entityId: string) {
    setIncomingLinks((p) => ({ ...p, loading: true, error: null }));
    const r = await window.matrica.admin.entities.deleteInfo(entityId).catch((e) => ({ ok: false as const, error: String(e) }));
    if (!r.ok) {
      setIncomingLinks({ loading: false, error: r.error ?? 'unknown', links: [] });
      return;
    }
    setIncomingLinks({ loading: false, error: null, links: r.links ?? [] });
  }

  async function jumpToEntity(typeId: string, entityId: string) {
    setSelectedTypeId(typeId);
    await refreshDefs(typeId);
    await refreshEntities(typeId, { selectId: entityId });
    setSelectedEntityId(entityId);
  }

  async function refreshLinkOptions(defsForType: AttrDefRow[]) {
    // Для link полей подгружаем списки записей целевого типа.
    const map: Record<string, { id: string; label: string }[]> = {};
    // Канон «цеха» — таблица directory_workshops, а не EAV entity-type. Легаси-коды
    // 'workshop'/'workshop_ref' резолвим на канон (см. docs/PROJECT_STATE.md).
    let workshopCanon: { id: string; label: string }[] | null = null;
    for (const d of defsForType) {
      if (d.dataType !== 'link') continue;
      const targetCode = getLinkTargetTypeCode(d);
      if (!targetCode) continue;
      if (targetCode === 'workshop' || targetCode === 'workshop_ref') {
        if (!workshopCanon) {
          try {
            const wr = await window.matrica.workshops.list({ activeOnly: true });
            workshopCanon = wr?.ok ? wr.rows.map((w) => ({ id: String(w.id), label: String(w.name) })) : [];
          } catch {
            workshopCanon = [];
          }
        }
        map[d.code] = workshopCanon;
        continue;
      }
      const targetType = types.find((t) => t.code === targetCode);
      if (!targetType) continue;
      const list = await window.matrica.admin.entities.listByEntityType(targetType.id);
      map[d.code] = list.map((x) => ({ id: x.id, label: x.displayName ? `${x.displayName}` : x.id }));
    }
    setLinkOptions(map);
  }

  useEffect(() => {
    void refreshTypes();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only initial load of entity types; refreshTypes is body-declared and re-running it on identity churn would refetch the type list every render
  }, []);

  useEffect(() => {
    if (!selectedTypeId) return;
    void (async () => {
      await refreshDefs(selectedTypeId);
      await refreshEntities(selectedTypeId);
      if (!autoResyncedTypes.current.has(selectedTypeId)) {
        autoResyncedTypes.current.add(selectedTypeId);
        await resyncSelectedType(selectedTypeId, { skipTypesRefresh: true, silent: true });
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally keyed on selectedTypeId only; refreshDefs/refreshEntities/resyncSelectedType are body-declared helpers whose per-render identity would otherwise trigger a refetch + server resync on every render
  }, [selectedTypeId]);

  useEffect(() => {
    if (!types.length) return;
    setSelectedTypeId((prev) => {
      if (prev && visibleTypes.some((t) => t.id === prev)) return prev;
      return visibleTypes[0]?.id ?? '';
    });
  }, [types, visibleTypes]);

  useEffect(() => {
    if (masterdataTreeGroups.length === 0) return;
    setExpandedTreeGroups((prev) => {
      const next = { ...prev };
      for (const group of masterdataTreeGroups) {
        if (!(group.key in next)) next[group.key] = true;
      }
      return next;
    });
  }, [masterdataTreeGroups]);

  useEffect(() => {
    if (!selectedEntityId) return;
    void loadEntity(selectedEntityId);
    void refreshIncomingLinks(selectedEntityId);
  }, [selectedEntityId]);

  useEffect(() => {
    if (selectedType?.code !== 'engine_brand') return;
    if (!selectedEntityId) return;
    setEngineBrandName(String(entityAttrs.name ?? ''));
    void loadPartsOptions();
    void loadBrandParts(selectedEntityId);
  }, [selectedType?.code, selectedEntityId, entityAttrs.name]);

  useEffect(() => {
    if (!selectedTypeId) return;
    void refreshLinkOptions(visibleDefs);
    void refreshLookupOptions(visibleDefs);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refreshLinkOptions/refreshLookupOptions are body-declared fetchers; their reactive inputs (visibleDefs, types) are already in the deps, and listing the functions themselves would refetch options on every render
  }, [selectedTypeId, visibleDefs, types]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {!props.canViewMasterData && (
        <div style={{ padding: 16, color: '#6b7280' }}>У вас нет доступа к мастер-данным.</div>
      )}

      {props.canViewMasterData && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', flex: 1, minHeight: 0, overflow: 'hidden' }}>
          {/* === LEFT PANEL — sections === */}
          <div style={{ borderRight: '1px solid var(--border, #e5e7eb)', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--border, #e5e7eb)', display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 14 }}>Разделы</strong>
              {/* Управляющие кнопки влево (владелец 24.11.2026, промт КАРМАНА #141):
                  «Расширенный режим» — сразу за заголовком, не у правого края панели. */}
              {props.canEditMasterData && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setAdvancedMode((v) => !v)}
                  style={advancedMode ? { border: '1px solid #b91c1c', color: '#b91c1c', background: '#fef2f2' } : undefined}
                >
                  {advancedMode ? 'Расш.' : 'Расш.'}
                </Button>
              )}
              <Button variant="ghost" size="sm" onClick={() => void resyncAllMasterdata()}>Синхр.</Button>
              <Button variant="ghost" size="sm" onClick={() => void refreshTypes()}>Обн.</Button>
              {/* ИИваныч в разделе (промт КАРМАНА #176, разрез 4): открывает тот же чат
                  «ИИваныча» с вопросом, в котором едет контекст раздела «Справочники». */}
              <AiSectionButton section="masterdata" />
              {props.canEditMasterData && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    void (async () => {
                      try {
                        setStatus('Применяем классический шаблон справочников...');
                        const r = await applyClassicMasterdataPreset((m) => setStatus(m));
                        if (!r.ok) { setStatus('Ошибка применения шаблона'); return; }
                        await refreshTypes();
                        if (selectedTypeId) { await refreshDefs(selectedTypeId); await refreshEntities(selectedTypeId); }
                      } catch (e) { setStatus(`Ошибка: ${String(e)}`); }
                    })()
                  }
                >
                  Шаблон
                </Button>
              )}
            </div>

            <div style={{ flex: 1, overflow: 'auto', padding: 8 }}>
              <div style={{ display: 'grid', gap: 8 }}>
                {masterdataTreeGroups.map((group) => {
                  const expanded = expandedTreeGroups[group.key] !== false;
                  return (
                    <div key={group.key} style={{ border: '1px solid #f3f4f6', borderRadius: 8, padding: 8, background: group.tint }}>
                      <button
                        type="button"
                        onClick={() => setExpandedTreeGroups((prev) => ({ ...prev, [group.key]: !expanded }))}
                        style={{ width: '100%', border: 'none', background: 'transparent', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, padding: 0, color: group.color, fontSize: 12, textAlign: 'left' }}
                      >
                        <span style={{ width: 12 }}>{expanded ? '▾' : '▸'}</span>
                        <span>{group.icon}</span>
                        <span style={{ fontWeight: 700 }}>{group.title}</span>
                        <span style={{ marginLeft: 'auto', color: '#64748b' }}>{group.items.length}</span>
                      </button>
                      {expanded && (
                        <div style={{ marginTop: 6, display: 'grid', gap: 4 }}>
                          {group.items.map((t) => {
                            const active = t.id === selectedTypeId;
                            return (
                              <div
                                key={t.id}
                                style={{
                                  borderRadius: 6,
                                  border: active ? '1px solid #1e40af' : '1px solid #dbeafe',
                                  background: active ? 'linear-gradient(135deg, #2563eb 0%, #1d4ed8 70%)' : '#fff',
                                  color: active ? '#fff' : '#0f172a',
                                  display: 'flex',
                                  alignItems: 'center',
                                }}
                              >
                                <button
                                  type="button"
                                  onClick={() => setSelectedTypeId(t.id)}
                                  style={{ flex: 1, border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', padding: '6px 8px', textAlign: 'left', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}
                                >
                                  <span style={{ fontWeight: 600, fontSize: 13 }}>{t.name}</span>
                                  <span style={{ fontSize: 10, opacity: active ? 0.9 : 0.6 }}>{t.code}</span>
                                </button>
                                {props.canEditMasterData && (
                                  <button
                                    type="button"
                                    title="Удалить раздел"
                                    onClick={(ev) => { ev.stopPropagation(); void openTypeDeleteDialog(t.id); }}
                                    style={{ border: 'none', background: 'transparent', color: active ? 'rgba(255,255,255,0.7)' : '#b91c1c', cursor: 'pointer', padding: '4px 6px', fontSize: 12, lineHeight: 1, borderRadius: 4, flexShrink: 0 }}
                                  >
                                    ✕
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
                {visibleTypes.length === 0 && <div style={{ color: '#6b7280', fontSize: 13 }}>(справочники не настроены)</div>}
              </div>
            </div>

            {props.canEditMasterData && (
              <div style={{ padding: '8px 12px', borderTop: '1px solid var(--border, #e5e7eb)' }}>
                <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 4 }}>Добавить раздел справочника</div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 6 }}>
                  <NewEntityTypeForm
                    existingCodes={types.map((t) => t.code)}
                    onSubmit={async (code, name) => {
                      setStatus('Сохранение раздела...');
                      const r = await window.matrica.admin.entityTypes.upsert({ code, name });
                      setStatus(r.ok ? 'Раздел сохранён' : `Ошибка: ${r.error ?? 'unknown'}`);
                      await refreshTypes();
                      if (r.ok && r.id) setSelectedTypeId(String(r.id));
                    }}
                  />
                </div>
              </div>
            )}
          </div>

          {/* === RIGHT PANEL — entity list + editor === */}
          <div style={{ display: 'grid', gridTemplateRows: '1fr 1fr', minHeight: 0, overflow: 'hidden' }}>
            {/* --- RIGHT TOP — entity list --- */}
            <div style={{ borderBottom: '1px solid var(--border, #e5e7eb)', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
              <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--border, #e5e7eb)', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <strong style={{ fontSize: 14 }}>{selectedType ? selectedType.name : 'Список'}</strong>
                <span style={{ flex: 1 }} />
                <select
                  value={entityFilter}
                  onChange={(e) => setEntityFilter(e.target.value as any)}
                  style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid #d1d5db', fontSize: 12 }}
                >
                  <option value="all">Все</option>
                  <option value="named">С названием</option>
                  <option value="empty">Без названия</option>
                </select>
                <Button variant="ghost" size="sm" disabled={!selectedTypeId} onClick={() => setShowDefsPanel(true)}>Свойства</Button>
                <Button variant="ghost" size="sm" disabled={!selectedTypeId} onClick={() => void resyncSelectedType(selectedTypeId)}>Синхр.</Button>
                {props.canEditMasterData && selectedTypeId && (
                  <Button
                    size="sm"
                    onClick={async () => {
                      setStatus('Создание записи...');
                      const r = await window.matrica.admin.entities.create(selectedTypeId);
                      if (!r.ok) { setStatus(`Ошибка: ${r.error}`); return; }
                      setStatus('Запись создана');
                      await refreshEntities(selectedTypeId);
                      setSelectedEntityId(r.id);
                    }}
                  >
                    {addEntityLabel}
                  </Button>
                )}
              </div>
              <div style={{ padding: '4px 12px', display: 'flex', gap: 6, alignItems: 'center' }}>
                <Input value={entityQuery} onChange={(e) => setEntityQuery(e.target.value)} placeholder="Поиск…" />
                <SearchModeToggle similar={entitySearchSimilar} onToggle={toggleEntitySearchSimilar} />
              </div>
              <div style={{ flex: 1, overflow: 'auto', minHeight: 0 }}>
                {!selectedTypeId ? (
                  <div style={{ padding: 16, color: '#6b7280' }}>Выберите раздел справочника</div>
                ) : (
                  <>
                    {filteredEntities.map((e) => {
                      const active = e.id === selectedEntityId;
                      const label = e.displayName?.trim() ? e.displayName : 'Без названия';
                      return (
                        <div
                          key={e.id}
                          onClick={() => setSelectedEntityId(e.id)}
                          className="list-row"
                          style={{ cursor: 'pointer', borderLeft: active ? '3px solid #22c55e' : '3px solid transparent', background: active ? 'var(--list-row-green-hover)' : undefined, display: 'flex', alignItems: 'center', gap: 8, padding: '6px 12px' }}
                        >
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ fontWeight: 700, color: '#111827', lineHeight: 1.2, fontSize: 13 }}>{label}</div>
                            <div style={{ marginTop: 1, fontSize: 11, color: '#6b7280' }}>{e.id.slice(0, 8)}</div>
                          </div>
                          {props.canEditMasterData && (
                            <Button
                              variant="ghost"
                              size="sm"
                              style={{ color: '#b91c1c', flexShrink: 0 }}
                              onClick={(event) => { event.stopPropagation(); void openDeleteDialog(e.id); }}
                            >
                              Удалить
                            </Button>
                          )}
                        </div>
                      );
                    })}
                    {filteredEntities.length === 0 && (
                      <div style={{ padding: 12, color: '#6b7280' }}>
                        (пусто)
                        <SearchModeEmptyHint similar={entitySearchSimilar} query={entityQuery} />
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>

            {/* --- RIGHT BOTTOM — entity editor --- */}
            <div style={{ overflow: 'auto', padding: 12 }}>
              {selectedEntity ? (
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6, flexWrap: 'wrap' }}>
                    <div style={{ fontWeight: 800, color: 'var(--text)' }}>Карточка записи</div>
                    <div style={{ color: '#64748b', fontSize: 12 }}>
                      {selectedType?.name ? `Справочник: ${selectedType.name}` : ''}
                    </div>
                    {/* Управляющие кнопки влево (владелец 24.11.2026, промт КАРМАНА #141):
                        «Сохранить» — сразу за подписью карточки, не у правого края. */}
                    {props.canEditMasterData ? (
                      <>
                        {dirtyAttrCodes.size > 0 || brandCardDirty ? (
                          <span style={{ color: 'var(--danger)', fontSize: 12 }}>Есть несохранённые изменения</span>
                        ) : null}
                        <Button
                          size="sm"
                          disabled={dirtyAttrCodes.size === 0 && !brandCardDirty}
                          onClick={() => void saveEntityCard()}
                        >
                          Сохранить
                        </Button>
                      </>
                    ) : null}
                  </div>
                  <div style={{ color: '#6b7280', fontSize: 12, marginBottom: 8 }}>
                    {props.canEditMasterData ? 'Редактирование свойств' : 'Свойства (только просмотр)'}
                  </div>

                  {selectedType?.code === 'engine_brand' ? (
                    <div style={{ display: 'grid', gridTemplateColumns: '180px 1fr', gap: 10, alignItems: 'center' }}>
                      <div style={{ color: '#6b7280' }}>Марка двигателя</div>
                      <Input
                        value={engineBrandName}
                        disabled={!props.canEditMasterData}
                        onChange={(e) => {
                          setEngineBrandName(e.target.value);
                          setBrandCardDirty(true);
                        }}
                      />
                      <div style={{ color: '#6b7280', alignSelf: 'start', paddingTop: 6 }}>Детали</div>
                      <div style={{ display: 'grid', gap: 8 }}>
                        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                          <Button variant="ghost" onClick={() => void loadPartsOptions()}>Обновить список</Button>
                          <span style={{ color: '#6b7280', fontSize: 12 }}>Выбрано: {engineBrandPartIds.length}</span>
                        </div>
                        <MultiSearchSelect
                          values={engineBrandPartIds}
                          options={partsOptions}
                          disabled={!props.canEditMasterData}
                          placeholder="Выберите детали для этой марки"
                          onChange={(next) => {
                            const labelById = new Map(partsOptions.map((o) => [o.id, o.label]));
                            const sorted = [...next].sort((a, b) => String(labelById.get(a) ?? a).localeCompare(String(labelById.get(b) ?? b), 'ru'));
                            setEngineBrandPartIds(sorted);
                            setBrandCardDirty(true);
                          }}
                        />
                        {partsStatus && <div style={{ color: partsStatus.startsWith('Ошибка') ? '#b91c1c' : '#6b7280', fontSize: 12 }}>{partsStatus}</div>}
                      </div>
                    </div>
                  ) : (
                    <>
                      <div style={{ display: 'grid', gridTemplateColumns: '180px 1fr', gap: 10, alignItems: 'center' }}>
                        {visibleDefs.map((d) => {
                          const lookupMeta = lookupMetaByAttrCode.current[d.code] ?? null;
                          return (
                            <React.Fragment key={d.id}>
                              <div style={{ color: '#6b7280' }}>{d.name}</div>
                              <FieldEditor
                                def={d}
                                canEdit={props.canEditMasterData}
                                value={entityAttrs[d.code]}
                                linkOptions={linkOptions[d.code] ?? []}
                                {...(lookupMeta ? { lookupOptions: lookupOptionsByCode[d.code] ?? [] } : {})}
                                {...(lookupMeta ? { lookupStoreAs: lookupMeta.storeAs } : {})}
                                {...(lookupMeta ? { lookupCreate: async (label: string) => await createLookupEntity(d.code, label) } : {})}
                                onChange={(v) => {
                                  setEntityAttrs((p) => ({ ...p, [d.code]: v }));
                                  setDirtyAttrCodes((prev) => new Set(prev).add(d.code));
                                }}
                              />
                            </React.Fragment>
                          );
                        })}
                      </div>

                      <div style={{ marginTop: 14, borderTop: '1px solid #f3f4f6', paddingTop: 12 }}>
                        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                          <strong>Связи</strong>
                          {/* Управляющие кнопки влево (владелец 24.11.2026, промт КАРМАНА #141):
                              «Обновить» — сразу за заголовком, не у правого края. */}
                          <Button variant="ghost" onClick={() => { if (selectedEntityId) void refreshIncomingLinks(selectedEntityId); }}>Обновить</Button>
                        </div>
                        <div style={{ marginTop: 10, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 12 }}>
                          <div style={{ border: '1px solid #f3f4f6', borderRadius: 12, padding: 12 }}>
                            <div style={{ fontWeight: 800, marginBottom: 8 }}>Исходящие</div>
                            {outgoingLinks.length === 0 ? (
                              <div style={{ color: '#6b7280' }}>Нет связанных полей.</div>
                            ) : (
                              <div style={{ display: 'grid', gap: 8 }}>
                                {outgoingLinks.map((l) => (
                                  <div key={l.defId} style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                                    <div style={{ flex: 1 }}>
                                      <div style={{ color: '#111827', fontWeight: 700 }}>{l.attributeName}</div>
                                      <div style={{ fontSize: 12, color: '#6b7280' }}>
                                        → {l.targetTypeName}
                                        {l.targetEntityId ? (
                                          <>{' '}| <span style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>{l.targetEntityId.slice(0, 8)}</span>{l.targetEntityLabel ? ` — ${l.targetEntityLabel}` : ''}</>
                                        ) : ' | (не выбрано)'}
                                      </div>
                                    </div>
                                    <Button variant="ghost" disabled={!l.targetTypeId || !l.targetEntityId} onClick={() => { if (l.targetTypeId && l.targetEntityId) void jumpToEntity(l.targetTypeId, l.targetEntityId); }}>Перейти</Button>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                          <div style={{ border: '1px solid #f3f4f6', borderRadius: 12, padding: 12 }}>
                            <div style={{ fontWeight: 800, marginBottom: 8 }}>Входящие</div>
                            {incomingLinks.loading ? (
                              <div style={{ color: '#6b7280' }}>Загрузка…</div>
                            ) : incomingLinks.error ? (
                              <div style={{ color: '#b91c1c' }}>Ошибка: {incomingLinks.error}</div>
                            ) : incomingLinks.links.length === 0 ? (
                              <div style={{ color: '#6b7280' }}>Никто не ссылается на эту запись.</div>
                            ) : (
                              <div style={{ display: 'grid', gap: 8 }}>
                                {incomingLinks.links.map((l, idx) => (
                                  <div key={`${l.fromEntityId}:${l.attributeDefId}:${idx}`} style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                                    <div style={{ flex: 1 }}>
                                      <div style={{ fontWeight: 700, color: '#111827' }}>{l.fromEntityTypeName}: {l.fromEntityDisplayName ?? l.fromEntityId.slice(0, 8)}</div>
                                      <div style={{ fontSize: 12, color: '#6b7280' }}>по свойству "{l.attributeName}" | <span style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>{l.fromEntityId.slice(0, 8)}</span></div>
                                    </div>
                                    <Button variant="ghost" onClick={() => { void jumpToEntity(l.fromEntityTypeId, l.fromEntityId); }}>Перейти</Button>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <div style={{ color: '#6b7280', padding: 16 }}>Выберите запись справочника.</div>
              )}
            </div>
          </div>
        </div>
      )}

      {status && (
        <div style={{ padding: '4px 12px', borderTop: '1px solid var(--border, #e5e7eb)', fontSize: 12, color: status.startsWith('Ошибка') ? '#b91c1c' : '#6b7280' }}>
          {status}
        </div>
      )}
      {typeDeleteDialog.open && (
        <div onClick={() => { if (!typeDeleteDialog.loading) closeTypeDeleteDialog(); }} style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, zIndex: 9998 }}>
          <div onClick={(e) => e.stopPropagation()} style={{ width: 720, maxWidth: '100%', maxHeight: '90vh', overflow: 'auto', background: '#fff', borderRadius: 16, boxShadow: '0 24px 60px rgba(0,0,0,0.35)', padding: 16 }}>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <div style={{ fontWeight: 800, fontSize: 16, color: '#111827' }}>Удалить раздел справочника</div>
              {/* Управляющие кнопки влево (владелец 24.11.2026, промт КАРМАНА #141):
                  «Закрыть» — рядом с названием окна, не у правого края. */}
              <Button variant="ghost" onClick={closeTypeDeleteDialog} disabled={typeDeleteDialog.loading}>Закрыть</Button>
            </div>
            <div style={{ marginTop: 10, color: '#6b7280', fontSize: 12 }}>Раздел: <span style={{ fontWeight: 800, color: '#111827' }}>{typeDeleteDialog.typeName || '—'}</span></div>
            {typeDeleteDialog.loading ? (
              <div style={{ marginTop: 12, color: '#6b7280' }}>Проверяем содержимое…</div>
            ) : (
              <>
                <div style={{ marginTop: 12, border: '1px solid #f3f4f6', borderRadius: 12, padding: 12 }}>
                  <div style={{ display: 'flex', gap: 16, color: '#111827' }}>
                    <div><div style={{ fontSize: 12, color: '#6b7280' }}>Записей</div><div style={{ fontWeight: 900, fontSize: 18 }}>{typeDeleteDialog.counts?.entities ?? 0}</div></div>
                    <div><div style={{ fontSize: 12, color: '#6b7280' }}>Свойств</div><div style={{ fontWeight: 900, fontSize: 18 }}>{typeDeleteDialog.counts?.defs ?? 0}</div></div>
                  </div>
                  <div style={{ marginTop: 10, color: '#6b7280', fontSize: 12 }}>Если удалить только раздел, а записи/свойства не удалять — они будут «в архиве» (скрыты из интерфейса), но останутся в базе.</div>
                </div>
                <div style={{ marginTop: 12, display: 'grid', gap: 8 }}>
                  <label style={{ display: 'flex', gap: 10, alignItems: 'center', color: '#111827' }}><input type="checkbox" checked={typeDeleteDialog.deleteEntities} disabled={typeDeleteDialog.loading} onChange={(e) => setTypeDeleteDialog((p) => (p.open ? { ...p, deleteEntities: e.target.checked } : p))} />Удалить записи этого раздела (умно: с отвязкой входящих связей)</label>
                  <label style={{ display: 'flex', gap: 10, alignItems: 'center', color: '#111827' }}><input type="checkbox" checked={typeDeleteDialog.deleteDefs} disabled={typeDeleteDialog.loading} onChange={(e) => setTypeDeleteDialog((p) => (p.open ? { ...p, deleteDefs: e.target.checked } : p))} />Удалить свойства этого раздела</label>
                </div>
                {typeDeleteDialog.error && <div style={{ marginTop: 12, padding: 10, borderRadius: 12, background: '#fee2e2', color: '#991b1b' }}>Ошибка: {typeDeleteDialog.error}</div>}
                <div style={{ marginTop: 14, display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
                  <Button variant="ghost" onClick={closeTypeDeleteDialog} disabled={typeDeleteDialog.loading}>Отмена</Button>
                  <Button onClick={() => void doDeleteType()} disabled={typeDeleteDialog.loading} style={{ background: '#b91c1c', border: '1px solid #991b1b' }}>Удалить раздел</Button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {intentDelete && (
        <DeletionIntentDialog
          entityId={intentDelete.entityId}
          entityLabel={intentDelete.entityLabel}
          targetLabelGenitive="запись"
          replaceTarget={(selectedType?.code ?? 'customer') as EntityReferenceTarget}
          replaceOptions={entities
            .filter((e) => e.id !== intentDelete.entityId)
            .map((e) => ({ id: e.id, label: e.displayName?.trim() ? e.displayName : e.id.slice(0, 8) }))}
          onClose={(didDelete) => {
            setIntentDelete(null);
            if (didDelete) {
              setStatus('Удалено');
              if (selectedTypeId) void refreshEntities(selectedTypeId);
              setSelectedEntityId('');
              setEntityAttrs({});
            }
          }}
        />
      )}
      {deleteDialog.open && (
        <div onClick={() => { if (!deleteDialog.loading) closeDeleteDialog(); }} style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, zIndex: 9999 }}>
          <div onClick={(e) => e.stopPropagation()} style={{ width: 760, maxWidth: '100%', maxHeight: '90vh', overflow: 'auto', background: '#fff', borderRadius: 16, border: '1px solid rgba(255,255,255,0.25)', boxShadow: '0 24px 60px rgba(0,0,0,0.35)', padding: 16 }}>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <div style={{ fontWeight: 800, fontSize: 16, color: '#111827' }}>Удалить запись</div>
              {/* Управляющие кнопки влево (владелец 24.11.2026, промт КАРМАНА #141):
                  «Закрыть» — рядом с названием окна, не у правого края. */}
              <Button variant="ghost" onClick={closeDeleteDialog} disabled={deleteDialog.loading}>Закрыть</Button>
            </div>
            <div style={{ marginTop: 8, color: '#6b7280', fontSize: 12 }}>
              Запись: <span style={{ fontWeight: 700, color: '#111827' }}>{deleteDialog.entityLabel}</span>{' '}
              <span style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>({deleteDialog.entityId.slice(0, 8)})</span>
            </div>
            {deleteDialog.loading ? (
              <div style={{ marginTop: 12, color: '#6b7280' }}>Проверяем связи…</div>
            ) : (
              <>
                {deleteDialog.links && deleteDialog.links.length > 0 ? (
                  <>
                    <div style={{ marginTop: 12, padding: 10, borderRadius: 12, background: '#fff7ed', color: '#9a3412' }}>
                      Запись связана с другими ({deleteDialog.links.length}). Удаление доступно только администратору. Вы можете перейти к зависимым записям и изменить их.
                    </div>
                    <ListCount total={deleteDialog.links.length} shown={Math.min(deleteDialog.links.length, 10)} />
                    <div style={{ marginTop: 12, border: '1px solid #f3f4f6', borderRadius: 12, overflow: 'clip' }}>
                      <table className="list-table list-table--catalog">
                        <thead>
                          <tr style={{ background: 'linear-gradient(135deg, #f97316 0%, #ea580c 120%)', color: '#fff' }}>
                            <RowNumberHeaderCell style={{ padding: 10, borderBottom: '1px solid rgba(255,255,255,0.25)' }} />
                            <th data-col-kind="name" style={{ textAlign: 'left', padding: 10, borderBottom: '1px solid rgba(255,255,255,0.25)' }}>Тип</th>
                            <th data-col-kind="name" style={{ textAlign: 'left', padding: 10, borderBottom: '1px solid rgba(255,255,255,0.25)' }}>Запись</th>
                            <th data-col-kind="name" style={{ textAlign: 'left', padding: 10, borderBottom: '1px solid rgba(255,255,255,0.25)' }}>Свойство</th>
                            <th style={{ textAlign: 'left', padding: 10, borderBottom: '1px solid rgba(255,255,255,0.25)', width: 80 }}></th>
                          </tr>
                        </thead>
                        <tbody>
                          {deleteDialog.links.slice(0, 10).map((l, idx) => (
                            <tr key={`${l.fromEntityId}:${l.attributeDefId}:${idx}`}>
                              <RowNumberCell n={idx + 1} style={{ borderBottom: '1px solid #f3f4f6', padding: 10 }} />
                              <td data-col-kind="name" style={{ borderBottom: '1px solid #f3f4f6', padding: 10 }}>{l.fromEntityTypeName}</td>
                              <td data-col-kind="name" style={{ borderBottom: '1px solid #f3f4f6', padding: 10 }}>
                                <div style={{ fontWeight: 700, color: '#111827' }}>{l.fromEntityDisplayName ?? l.fromEntityId.slice(0, 8)}</div>
                                <div style={{ fontSize: 12, color: '#6b7280', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>{l.fromEntityId.slice(0, 8)}</div>
                              </td>
                              <td data-col-kind="name" style={{ borderBottom: '1px solid #f3f4f6', padding: 10 }}>{l.attributeName}</td>
                              <td style={{ borderBottom: '1px solid #f3f4f6', padding: 10 }}>
                                <Button variant="ghost" size="sm" onClick={() => { closeDeleteDialog(); void jumpToEntity(l.fromEntityTypeId, l.fromEntityId); }}>Перейти</Button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {deleteDialog.links.length > 10 && (
                        <div style={{ padding: '8px 12px', color: '#6b7280', fontSize: 12, borderTop: '1px solid #f3f4f6' }}>…и ещё {deleteDialog.links.length - 10} зависимых записей</div>
                      )}
                    </div>
                  </>
                ) : (
                  <div style={{ marginTop: 12, padding: 10, borderRadius: 12, background: '#ecfeff', color: '#155e75' }}>Связей не найдено. Можно удалить запись.</div>
                )}
                {deleteDialog.error && <div style={{ marginTop: 12, padding: 10, borderRadius: 12, background: '#fee2e2', color: '#991b1b' }}>Ошибка: {deleteDialog.error}</div>}
                <div style={{ marginTop: 12, display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
                  <Button variant="ghost" onClick={closeDeleteDialog} disabled={deleteDialog.loading}>Отмена</Button>
                  {(!deleteDialog.links || deleteDialog.links.length === 0) && (
                    <Button onClick={() => void doSoftDelete(deleteDialog.entityId)} disabled={deleteDialog.loading} style={{ background: '#b91c1c', border: '1px solid #991b1b' }}>Удалить</Button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}
      {showDefsPanel && (
        <div onClick={() => setShowDefsPanel(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, zIndex: 9996 }}>
          <div onClick={(e) => e.stopPropagation()} style={{ width: 920, maxWidth: '100%', maxHeight: '90vh', overflow: 'auto', background: '#fff', borderRadius: 16, boxShadow: '0 24px 60px rgba(0,0,0,0.35)', padding: 16 }}>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <div style={{ fontWeight: 800, fontSize: 16, color: '#111827' }}>{selectedType ? `Свойства справочника: ${selectedType.name}` : 'Свойства справочника'}</div>
              {/* Управляющие кнопки влево (владелец 24.11.2026, промт КАРМАНА #141):
                  «Закрыть» — рядом с названием окна, не у правого края. */}
              <Button variant="ghost" onClick={() => setShowDefsPanel(false)}>Закрыть</Button>
            </div>
            <div style={{ marginTop: 12 }}>
              {selectedTypeId ? (
                <>
                  {props.canEditMasterData && (
                    <NewAttrDefForm
                      entityTypeId={selectedTypeId}
                      types={types}
                      linkRules={linkRules}
                      onStandardLink={async (fieldName, targetTypeCode) => { await upsertLinkRule(fieldName, targetTypeCode); }}
                      onSubmit={async (payload) => {
                        setStatus('Сохранение свойства...');
                        const r = await window.matrica.admin.attributeDefs.upsert(payload);
                        setStatus(r.ok ? 'Свойство сохранено' : `Ошибка: ${r.error ?? 'unknown'}`);
                        await refreshDefs(selectedTypeId);
                      }}
                    />
                  )}
                  <ListCount total={visibleDefs.length} shown={visibleDefs.length} />
                  <div style={{ marginTop: 12, border: '1px solid #f3f4f6', borderRadius: 12, overflow: 'clip' }}>
                    <table className="list-table list-table--catalog">
                      <thead>
                        <tr style={{ background: 'linear-gradient(135deg, #db2777 0%, #9d174d 120%)', color: '#fff' }}>
                          <RowNumberHeaderCell style={{ borderBottom: '1px solid rgba(255,255,255,0.25)', padding: 10 }} />
                          <th data-col-kind="name" style={{ textAlign: 'left', borderBottom: '1px solid rgba(255,255,255,0.25)', padding: 10 }}>Код</th>
                          <th data-col-kind="name" style={{ textAlign: 'left', borderBottom: '1px solid rgba(255,255,255,0.25)', padding: 10 }}>Название</th>
                          <th data-col-kind="name" style={{ textAlign: 'left', borderBottom: '1px solid rgba(255,255,255,0.25)', padding: 10 }}>Тип</th>
                          <th data-col-kind="flag" title="Обяз." style={{ textAlign: 'left', borderBottom: '1px solid rgba(255,255,255,0.25)', padding: 10 }}>Обяз.</th>
                          {canUseDangerActions && <th style={{ textAlign: 'left', borderBottom: '1px solid rgba(255,255,255,0.25)', padding: 10, width: 120 }}>Действия</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {visibleDefs.map((d, i) => (
                          <tr key={d.id}>
                            <RowNumberCell n={i + 1} style={{ borderBottom: '1px solid #f3f4f6', padding: 10 }} />
                            <td data-col-kind="name" style={{ borderBottom: '1px solid #f3f4f6', padding: 10 }}>{d.code}</td>
                            <td data-col-kind="name" style={{ borderBottom: '1px solid #f3f4f6', padding: 10 }}>{d.name}</td>
                            <td data-col-kind="name" style={{ borderBottom: '1px solid #f3f4f6', padding: 10 }}>{formatDefDataType(d)}</td>
                            <td data-col-kind="flag" style={{ borderBottom: '1px solid #f3f4f6', padding: 10 }}>{d.isRequired ? 'да' : 'нет'}</td>
                            {canUseDangerActions && (
                              <td style={{ borderBottom: '1px solid #f3f4f6', padding: 10 }} onClick={(e) => e.stopPropagation()}>
                                <Button variant="ghost" style={{ color: '#b91c1c' }} onClick={() => { void openDefDeleteDialog(d); }}>Удалить</Button>
                              </td>
                            )}
                          </tr>
                        ))}
                        {visibleDefs.length === 0 && <tr><td style={{ padding: 12, color: '#6b7280' }} colSpan={canUseDangerActions ? 6 : 5}>Свойств нет</td></tr>}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : (
                <div style={{ color: '#6b7280' }}>Выберите справочник.</div>
              )}
            </div>
          </div>
        </div>
      )}

      {defDeleteDialog.open && (
        <div onClick={() => { if (!defDeleteDialog.loading) closeDefDeleteDialog(); }} style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, zIndex: 9997 }}>
          <div onClick={(e) => e.stopPropagation()} style={{ width: 720, maxWidth: '100%', maxHeight: '90vh', overflow: 'auto', background: '#fff', borderRadius: 16, boxShadow: '0 24px 60px rgba(0,0,0,0.35)', padding: 16 }}>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <div style={{ fontWeight: 800, fontSize: 16, color: '#111827' }}>Удалить свойство</div>
              {/* Управляющие кнопки влево (владелец 24.11.2026, промт КАРМАНА #141):
                  «Закрыть» — рядом с названием окна, не у правого края. */}
              <Button variant="ghost" onClick={closeDefDeleteDialog} disabled={defDeleteDialog.loading}>Закрыть</Button>
            </div>
            <div style={{ marginTop: 10, color: '#6b7280', fontSize: 12 }}>Свойство: <span style={{ fontWeight: 800, color: '#111827' }}>{defDeleteDialog.defName}</span></div>
            {defDeleteDialog.defDataType && <div style={{ marginTop: 4, color: '#6b7280', fontSize: 12 }}>Тип: {defDeleteDialog.defDataType}</div>}
            {defDeleteDialog.loading ? (
              <div style={{ marginTop: 12, color: '#6b7280' }}>Проверяем использование…</div>
            ) : (
              <>
                <div style={{ marginTop: 12, border: '1px solid #f3f4f6', borderRadius: 12, padding: 12 }}>
                  <div style={{ fontSize: 12, color: '#6b7280' }}>Значений у этого свойства</div>
                  <div style={{ fontWeight: 900, fontSize: 18, color: '#111827' }}>{defDeleteDialog.counts?.values ?? 0}</div>
                  <div style={{ marginTop: 8, fontSize: 12, color: '#6b7280' }}>Можно удалить только свойство (значения останутся в базе, но будут скрыты), либо удалить и значения.</div>
                </div>
                <div style={{ marginTop: 12 }}>
                  <label style={{ display: 'flex', gap: 10, alignItems: 'center', color: '#111827' }}>
                    <input type="checkbox" checked={defDeleteDialog.deleteValues} disabled={defDeleteDialog.loading || (defDeleteDialog.counts?.values ?? 0) === 0} onChange={(e) => setDefDeleteDialog((p) => (p.open ? { ...p, deleteValues: e.target.checked } : p))} />
                    Удалить также значения этого свойства
                  </label>
                </div>
                {defDeleteDialog.error && <div style={{ marginTop: 12, padding: 10, borderRadius: 12, background: '#fee2e2', color: '#991b1b' }}>Ошибка: {defDeleteDialog.error}</div>}
                <div style={{ marginTop: 14, display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
                  <Button variant="ghost" onClick={closeDefDeleteDialog} disabled={defDeleteDialog.loading}>Отмена</Button>
                  <Button onClick={() => void doDeleteDef()} disabled={defDeleteDialog.loading} style={{ background: '#b91c1c', border: '1px solid #991b1b' }}>Удалить свойство</Button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function NewEntityTypeForm(props: { existingCodes: string[]; onSubmit: (code: string, name: string) => Promise<void> }) {
  const [name, setName] = useState('');

  function normalizeForMatch(s: string) {
    return String(s ?? '').trim().toLowerCase();
  }

  function translitRuToLat(s: string): string {
    const map: Record<string, string> = {
      а: 'a',
      б: 'b',
      в: 'v',
      г: 'g',
      д: 'd',
      е: 'e',
      ё: 'e',
      ж: 'zh',
      з: 'z',
      и: 'i',
      й: 'y',
      к: 'k',
      л: 'l',
      м: 'm',
      н: 'n',
      о: 'o',
      п: 'p',
      р: 'r',
      с: 's',
      т: 't',
      у: 'u',
      ф: 'f',
      х: 'h',
      ц: 'ts',
      ч: 'ch',
      ш: 'sh',
      щ: 'sch',
      ъ: '',
      ы: 'y',
      ь: '',
      э: 'e',
      ю: 'yu',
      я: 'ya',
    };
    const src = normalizeForMatch(s);
    let out = '';
    for (const ch of src) out += map[ch] ?? ch;
    return out;
  }

  function slugifyCode(s: string): string {
    let out = translitRuToLat(s);
    out = out.replace(/&/g, ' and ');
    out = out.replace(/[^a-z0-9]+/g, '_');
    out = out.replace(/_+/g, '_').replace(/^_+/, '').replace(/_+$/, '');
    if (!out) out = 'type';
    if (/^[0-9]/.test(out)) out = `t_${out}`;
    return out;
  }

  function suggestCode(name: string): string {
    const dict: Record<string, string> = {
      услуга: 'service',
      услуги: 'service',
      товар: 'product',
      товары: 'product',
      категория: 'category',
      категории: 'category',
      деталь: 'part',
      детали: 'parts',
      заказчик: 'customer',
      заказчики: 'customers',
    };
    const key = normalizeForMatch(name);
    const base = dict[key] ?? slugifyCode(name);
    const taken = new Set(props.existingCodes.map((c) => normalizeForMatch(c)));
    if (!taken.has(base)) return base;
    let i = 2;
    while (taken.has(`${base}_${i}`)) i += 1;
    return `${base}_${i}`;
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps -- suggestCode is a pure body-declared helper whose only reactive input is props.existingCodes, deliberately keyed via join('|') so the memo tracks content instead of per-render array identity
  const computedCode = useMemo(() => (name.trim() ? suggestCode(name) : ''), [name, props.existingCodes.join('|')]);
  return (
    <>
      <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="название (например: Услуга)" />
      <div style={{ gridColumn: '1 / -1', fontSize: 12, color: '#6b7280' }}>
        {computedCode ? (
          <>
            Код будет создан автоматически: <span style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>{computedCode}</span>
          </>
        ) : (
          'Код будет создан автоматически.'
        )}
      </div>
      <div style={{ gridColumn: '1 / -1', display: 'flex', gap: 10 }}>
        <Button
          onClick={() => {
            if (!name.trim()) return;
            const code = suggestCode(name);
            void props.onSubmit(code, name.trim());
            setName('');
          }}
        >
          Добавить
        </Button>
      </div>
    </>
  );
}

function NewAttrDefForm(props: {
  entityTypeId: string;
  types: EntityTypeRow[];
  linkRules: LinkRule[];
  onStandardLink: (fieldName: string, targetTypeCode: string) => Promise<void>;
  onSubmit: (payload: {
    entityTypeId: string;
    code: string;
    name: string;
    dataType: string;
    isRequired?: boolean;
    sortOrder?: number;
    metaJson?: string | null;
  }) => Promise<void>;
}) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [dataType, setDataType] = useState('text');
  const [isRequired, setIsRequired] = useState(false);
  const [sortOrder, setSortOrder] = useState('0');
  const [metaJson, setMetaJson] = useState('');
  const [linkTargetTypeCode, setLinkTargetTypeCode] = useState('');
  const [linkTouched, setLinkTouched] = useState(false);

  useEffect(() => {
    if (dataType !== 'link') setLinkTargetTypeCode('');
    if (dataType !== 'link') setLinkTouched(false);
  }, [dataType]);

  const recommendedLinkCode = useMemo(
    () => suggestLinkTargetCodeWithRules(name, props.linkRules),
    [name, props.linkRules],
  );

  useEffect(() => {
    if (dataType !== 'link') return;
    if (linkTouched) return;
    if (recommendedLinkCode) setLinkTargetTypeCode(recommendedLinkCode);
  }, [dataType, linkTouched, recommendedLinkCode]);

  const standardType = useMemo(
    () => (linkTouched ? props.types.find((t) => t.code === linkTargetTypeCode) ?? null : null),
    [linkTouched, linkTargetTypeCode, props.types],
  );
  const recommendedType = useMemo(
    () => props.types.find((t) => t.code === recommendedLinkCode) ?? null,
    [props.types, recommendedLinkCode],
  );
  const linkTypeOptions = useMemo(
    () => buildLinkTypeOptions(props.types, standardType?.code ?? null, recommendedType?.code ?? null),
    [props.types, standardType?.code, recommendedType?.code],
  );

  return (
    <div style={{ border: '1px solid #f3f4f6', borderRadius: 12, padding: 12 }}>
      <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 6 }}>Добавить свойство</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 8 }}>
        <Input value={code} onChange={(e) => setCode(e.target.value)} placeholder="code (например: passport_details)" />
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="название (например: Паспорт)" />
        <select
          value={dataType}
          onChange={(e) => setDataType(e.target.value)}
          style={{ padding: '8px 10px', borderRadius: 10, border: '1px solid #d1d5db' }}
        >
          <option value="text">text</option>
          <option value="number">number</option>
          <option value="boolean">boolean</option>
          <option value="date">date</option>
          <option value="json">json</option>
          <option value="link">link</option>
        </select>
        <Input value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} placeholder="sortOrder" />
        {dataType === 'link' && (
          <div style={{ display: 'grid', gap: 6, gridColumn: '1 / -1' }}>
            <select
              value={linkTargetTypeCode}
              onChange={(e) => {
                setLinkTargetTypeCode(e.target.value);
                setLinkTouched(true);
              }}
              style={{ padding: '8px 10px', borderRadius: 10, border: '1px solid #d1d5db' }}
            >
              <option value="">связь с (раздел)…</option>
              {linkTypeOptions.map((opt) => (
                <option key={opt.type.id} value={opt.type.code}>
                  {opt.tag === 'standard'
                    ? `${opt.type.name} (стандартный)`
                    : opt.tag === 'recommended'
                      ? `${opt.type.name} (рекомендуется)`
                      : opt.type.name}
                </option>
              ))}
            </select>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <Button
                variant="ghost"
                onClick={() => {
                  setLinkTouched(false);
                  if (recommendedLinkCode) setLinkTargetTypeCode(recommendedLinkCode);
                }}
                disabled={!recommendedLinkCode}
              >
                Сбросить к рекомендуемому
              </Button>
              {!recommendedLinkCode && <span style={{ color: '#6b7280', fontSize: 12 }}>Нет рекомендации</span>}
            </div>
            {(standardType || recommendedType) && (
              <div style={{ color: '#6b7280', fontSize: 12 }}>
                {standardType && (
                  <>
                    Стандартный: <strong>{standardType.name}</strong>
                  </>
                )}
                {standardType && recommendedType && recommendedType.code !== standardType.code && ' • '}
                {recommendedType && recommendedType.code !== standardType?.code && (
                  <>
                    Рекомендуется: <strong>{recommendedType.name}</strong>
                  </>
                )}
              </div>
            )}
          </div>
        )}
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', color: '#111827', fontSize: 14 }}>
          <input type="checkbox" checked={isRequired} onChange={(e) => setIsRequired(e.target.checked)} />
          обязательное
        </label>
        {dataType === 'link' ? (
          <div style={{ display: 'flex', alignItems: 'center', color: '#6b7280', fontSize: 12 }}>
            target будет сохранён в metaJson как <span style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>{`{"linkTargetTypeCode":"${linkTargetTypeCode || '...'}"}`}</span>
          </div>
        ) : (
          <Input value={metaJson} onChange={(e) => setMetaJson(e.target.value)} placeholder="metaJson (опц., JSON строка)" />
        )}
        <div style={{ gridColumn: '1 / -1', display: 'flex', gap: 10 }}>
          <Button
            onClick={() => {
              if (!code.trim() || !name.trim()) return;
              if (dataType === 'link' && !linkTargetTypeCode) return;
              if (dataType === 'link' && linkTouched && linkTargetTypeCode) void props.onStandardLink(name, linkTargetTypeCode);
              void props.onSubmit({
                entityTypeId: props.entityTypeId,
                code,
                name,
                dataType,
                isRequired,
                sortOrder: Number(sortOrder) || 0,
                metaJson: dataType === 'link' ? JSON.stringify({ linkTargetTypeCode }) : metaJson.trim() ? metaJson : null,
              });
              setCode('');
              setName('');
              setMetaJson('');
              setLinkTargetTypeCode('');
            }}
          >
            Добавить
          </Button>
        </div>
      </div>
    </div>
  );
}

function FieldEditor(props: {
  def: AttrDefRow;
  canEdit: boolean;
  value: unknown;
  linkOptions: { id: string; label: string }[];
  lookupOptions?: { id: string; label: string }[];
  lookupStoreAs?: 'id' | 'label';
  lookupCreate?: (label: string) => Promise<string | null>;
  onChange: (v: unknown) => void;
}) {
  const dt = props.def.dataType;
  const linkTargetTypeCode = useMemo(() => {
    if (!props.def.metaJson) return '';
    try {
      const json = JSON.parse(String(props.def.metaJson));
      return typeof json?.linkTargetTypeCode === 'string' ? json.linkTargetTypeCode : '';
    } catch {
      return '';
    }
  }, [props.def.metaJson]);

  async function createLinkedEntity(label: string): Promise<string | null> {
    if (!linkTargetTypeCode) return null;
    const types = await window.matrica.admin.entityTypes.list();
    const target = types.find((t) => String((t as any).code) === linkTargetTypeCode) ?? null;
    if (!target?.id) return null;
    const created = await window.matrica.admin.entities.create(String(target.id));
    if (!created.ok || !created.id) return null;
    const defs = await window.matrica.admin.attributeDefs.listByEntityType(String(target.id));
    const labelKeys = ['name', 'number', 'engine_number', 'full_name'];
    const labelDef = defs.find((d) => labelKeys.includes(String((d as any).code))) ?? null;
    if (labelDef?.code) {
      await window.matrica.admin.entities.setAttr(created.id, String(labelDef.code), label);
    }
    return created.id;
  }

  // date хранится как ms number (unix ms); разбор и формат — в `dateUtils`.

  if (dt === 'boolean') {
    const checked = Boolean(props.value);
    return (
      <label style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        <input
          type="checkbox"
          checked={checked}
          disabled={!props.canEdit}
          onChange={(e) => {
            if (!props.canEdit) return;
            props.onChange(e.target.checked);
          }}
        />
        <span style={{ color: '#6b7280', fontSize: 12 }}>{checked ? 'да' : 'нет'}</span>
      </label>
    );
  }

  if (dt === 'date') {
    const ms = typeof props.value === 'number' ? props.value : null;
    return (
      <Input
        type="date"
        value={ms ? toInputDateValue(ms) : ''}
        disabled={!props.canEdit}
        onChange={(e) => {
          if (!props.canEdit) return;
          props.onChange(fromInputDateValue(e.target.value));
        }}
      />
    );
  }

  if (dt === 'number') {
    const s = props.value == null ? '' : String(props.value);
    return (
      <Input
        value={s}
        disabled={!props.canEdit}
        onChange={(e) => {
          if (!props.canEdit) return;
          props.onChange(e.target.value === '' ? null : Number(e.target.value));
        }}
        placeholder="число"

      />
    );
  }

  if (dt === 'json') {
    const s = props.value == null ? '' : JSON.stringify(props.value);
    return (
      <Input
        value={s}
        disabled={!props.canEdit}
        onChange={(e) => {
          if (!props.canEdit) return;
          props.onChange(e.target.value);
        }}
        placeholder="json"

      />
    );
  }

  if (dt === 'link') {
    const current = typeof props.value === 'string' ? props.value : null;
    return (
      <EntityReferenceField
        target={(linkTargetTypeCode || 'nomenclature') as EntityReferenceTarget}
        targetLabel={props.def.name}
        value={current}
        disabled={!props.canEdit}
        options={props.linkOptions}
        placeholder="(не выбрано)"
        onChange={(next) => {
          if (!props.canEdit) return;
          props.onChange(next);
        }}
        {...(props.canEdit && linkTargetTypeCode
          ? {
              canCreate: true,
              onCreate: async (label: string) => {
                const id = await createLinkedEntity(label);
                if (!id) return null;
                props.onChange(id);
                return id;
              },
            }
          : {})}
        {...(linkTargetTypeCode
          ? { createLabel: linkTargetTypeCode === 'category' ? 'Новая категория' : `Новая запись (${linkTargetTypeCode})` }
          : {})}
      />
    );
  }

  if (dt === 'text' && props.lookupOptions) {
    const opts = props.lookupOptions ?? [];
    const storeAs = props.lookupStoreAs ?? 'label';
    const currentRaw = typeof props.value === 'string' ? props.value : '';
    const currentId = storeAs === 'id' ? (currentRaw || null) : opts.find((o) => o.label === currentRaw)?.id ?? null;
    return (
      <SearchSelect
        value={currentId}
        disabled={!props.canEdit}
        options={opts}
        placeholder="(не выбрано)"
        onChange={(next) => {
          if (!props.canEdit) return;
          if (storeAs === 'id') {
            props.onChange(next);
            return;
          }
          props.onChange(opts.find((o) => o.id === next)?.label ?? '');
        }}
        {...(props.canEdit && props.lookupCreate
          ? {
              onCreate: async (label: string) => {
                const lookupCreate = props.lookupCreate;
                if (!lookupCreate) return null;
                const id = await lookupCreate(label);
                if (!id) return null;
                const nextValue = storeAs === 'id' ? id : label.trim();
                props.onChange(nextValue);
                return id;
              },
            }
          : {})}
        createLabel={`Новая запись (${props.def.code})`}
      />
    );
  }

  // text / fallback
  const text = props.value == null ? '' : String(props.value);
  return (
    <Input
      value={text}
      disabled={!props.canEdit}
      onChange={(e) => {
        if (!props.canEdit) return;
        props.onChange(e.target.value);
      }}
      placeholder={props.def.code}
    />
  );
}


