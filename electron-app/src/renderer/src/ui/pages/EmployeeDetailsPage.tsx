import React, { useEffect, useMemo, useRef, useState } from 'react';

import { Button } from '../components/Button.js';
// Кнопка «Нейросеть» в разделе — одна на всю программу (промт КАРМАНА #176, разрез 4).
import { AiSectionButton } from '../ai/AiSectionButton.js';
import { EntityReferenceField } from '../components/EntityReferenceField.js';
import { useConfirm } from '../components/ConfirmContext.js';
import { CardActionBar } from '../components/CardActionBar.js';
import { buildCardActions } from '../utils/objectActions.js';
import type { CardCloseActions } from '../cardCloseTypes.js';
import { Input } from '../components/Input.js';
import { SearchSelectWithCreate } from '../components/SearchSelectWithCreate.js';
import { DraggableFieldList } from '../components/DraggableFieldList.js';
import { AttachmentsPanel } from '../components/AttachmentsPanel.js';
import { EntityCardShell } from '../components/EntityCardShell.js';
import { CardTabs, type CardTab } from '../components/CardTabs.js';

type EmployeeCardTab = 'main' | 'transfers' | 'extra' | 'access' | 'files';
const EMPLOYEE_CARD_TABS: CardTab<EmployeeCardTab>[] = [
  { key: 'main', label: 'Основное' },
  { key: 'transfers', label: 'Переводы' },
  { key: 'extra', label: 'Дополнительные поля' },
  { key: 'access', label: 'Доступ' },
  { key: 'files', label: 'Фото и документы' },
];
import { ListReorderHandle } from '../components/ListReorderHandle.js';
import { useListReorder } from '../hooks/useListReorder.js';
import { RowActions } from '../components/RowActions.js';
import { SectionCard } from '../components/SectionCard.js';
import { ACCESS_SECTION_CATALOG, SECTION_ACCESS_ATTR, SYSTEM_ROLE_CATALOG, accessSectionMeta, dependentsOfSection, isAssignableSystemRole, missingSectionDependencies, operatorRolePermissions, parseSectionMembership, sectionEditorRoleWarning, systemRoleTitleRu, parseEmploymentStatusAttr, permAdminOnly, permGroupRu, permTitleRu } from '@matricarmz/shared';
import type { AccessSection, EntityReferenceTarget, QuickCreateRequest, QuickCreateResult, SectionMembership } from '@matricarmz/shared';
import { buildLinkTypeOptions, normalizeForMatch, suggestLinkTargetCodeWithRules, type LinkRule } from '@matricarmz/shared';
import { EMPLOYEE_SIZE_ATTR_CODES } from '@matricarmz/shared';
import { findPpeEmployeeIdByPersonnelNo } from '@matricarmz/shared';
import { escapeHtml, fileListHtml, keyValueTable, openPrintPreview } from '../utils/printPreview.js';
import { formatMoscowDate, fromInputDateValue, toInputDateValue } from '../utils/dateUtils.js';
import { ensureAttributeDefs, orderFieldsByDefs, persistFieldOrder, type AttributeDefRow } from '../utils/fieldOrder.js';
import { useLiveDataRefresh } from '../hooks/useLiveDataRefresh.js';
import type { SearchSelectOption } from '../components/SearchSelect.js';
import { mapEntityRowsToSearchOptions } from '../utils/selectOptions.js';
import { quickCreateEntity } from '../utils/quickCreateEntity.js';
import { useDraftWriteGuard } from '../hooks/useDraftWriteGuard.js';

type EmployeeAccount = {
  id: string;
  username: string;
  login?: string | undefined;
  role: string;
  isActive: boolean;
};

type Employee = {
  id: string;
  attributes: Record<string, unknown>;
};

type Option = SearchSelectOption;
type TextLookupMeta = { targetTypeCode: string; storeAs: 'id' | 'label' };
const COMPACT_QUICK_CREATE_TARGETS = new Set([
  'nomenclature',
  'part',
  'product',
  'service',
  'customer',
  'engine_brand',
  'unit',
  'department',
  'section',
  'workshop',
]);

type AttrDef = {
  id: string;
  entityTypeId: string;
  code: string;
  name: string;
  dataType: string;
  isRequired: boolean;
  sortOrder: number;
  metaJson: string | null;
};

type EntityTypeRow = { id: string; code: string; name: string };
function buildFullName(lastName: string, firstName: string, middleName: string) {
  return [lastName, firstName, middleName].map((p) => p.trim()).filter(Boolean).join(' ').trim();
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
  if (!out) out = 'field';
  if (/^[0-9]/.test(out)) out = `f_${out}`;
  return out;
}

function getLinkTargetTypeCode(def: AttrDef): string | null {
  if (def.dataType !== 'link') return null;
  if (!def.metaJson) return null;
  try {
    const json = JSON.parse(def.metaJson);
    return typeof json?.linkTargetTypeCode === 'string' ? json.linkTargetTypeCode : null;
  } catch {
    return null;
  }
}

function normalizeLookupBaseCode(code: string): string {
  const cleaned = code.trim().toLowerCase();
  if (!cleaned) return '';
  if (cleaned.endsWith('_id')) return cleaned.slice(0, -3);
  if (cleaned.endsWith('_ref')) return cleaned.slice(0, -4);
  return cleaned;
}

function getTextLookupConfig(def: AttrDef, knownTypeCodes: Set<string>): TextLookupMeta | null {
  if (def.dataType !== 'text') return null;
  const baseCode = normalizeLookupBaseCode(def.code);
  if (!baseCode) return null;
  let meta: Record<string, unknown> | null = null;
  if (def.metaJson) {
    try {
      const parsed = JSON.parse(def.metaJson);
      if (parsed && typeof parsed === 'object') meta = parsed as Record<string, unknown>;
    } catch {
      meta = null;
    }
  }
  const aliases: Record<string, string> = {
    brand: 'engine_brand',
    enginebrand: 'engine_brand',
    ctr: 'customer',
    counterparty: 'customer',
    contractor: 'customer',
    partner: 'customer',
    pos: 'position_ref',
    position: 'position_ref',
    position_ref: 'position_ref',
  };
  const explicitTarget = typeof meta?.lookupTargetTypeCode === 'string' ? meta.lookupTargetTypeCode.trim().toLowerCase() : '';
  const targetTypeCode = aliases[explicitTarget] ?? aliases[baseCode] ?? baseCode;
  if (!targetTypeCode || !knownTypeCodes.has(targetTypeCode)) return null;
  const explicitStoreAs = typeof meta?.lookupStoreAs === 'string' ? meta.lookupStoreAs.trim().toLowerCase() : '';
  const storeAs: 'id' | 'label' = explicitStoreAs === 'label' ? 'label' : baseCode.endsWith('_id') ? 'id' : 'label';
  return { targetTypeCode, storeAs };
}

function formatValue(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.map((x) => formatValue(x)).filter(Boolean).join(', ');
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

 

export function EmployeeDetailsPage(props: {
  employeeId: string;
  canEdit: boolean;
  /** Узкое право на должность: правит только её, остальные поля — за кадровиком. */
  canEditPosition?: boolean;
  /** Узкое право на фактические размеры (решение владельца 19.11.2026). */
  canEditSizes?: boolean;
  canViewFiles: boolean;
  canUploadFiles: boolean;
  canManageUsers: boolean;
  onAccessChanged?: () => void;
  onOpenEmployee?: (employeeId: string) => void;
  /** Сквозной переход: карточка сотрудника → карточка СИЗ (промт КАРМАНА #40). */
  onOpenPpeCard?: (ppeEmployeeId: string) => void;
  onOpenCounterparty?: (counterpartyId: string) => void;
  onOpenContract?: (contractId: string) => void;
  onOpenByCode?: Record<string, ((id: string) => void) | undefined>;
  me?: { id: string; role: string; username: string } | null;
  onClose: () => void;
  registerCardCloseActions?: (actions: CardCloseActions | null) => void;
  requestClose?: () => void;
}) {
  const { confirm, pickChoice, promptText } = useConfirm();
  // Должность — единственное поле, которое правит узкое право (кладовщик).
  const canEditPosition = props.canEdit || props.canEditPosition === true;
  /** Узкое право на фактические размеры (кладовщик, решение владельца 19.11.2026). */
  const canEditSizes = props.canEdit || props.canEditSizes === true;
  const [employee, setEmployee] = useState<Employee | null>(null);
  const [status, setStatus] = useState('');
  const [activeTab, setActiveTab] = useState<EmployeeCardTab>('main');

  const [lastName, setLastName] = useState('');
  const [firstName, setFirstName] = useState('');
  const [middleName, setMiddleName] = useState('');
  const [position, setPosition] = useState('');
  const [departmentId, setDepartmentId] = useState<string | null>(null);
  const [workshopId, setWorkshopId] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<unknown>([]);
  const [personnelNumber, setPersonnelNumber] = useState('');
  const [birthDate, setBirthDate] = useState('');
  const [employmentStatus, setEmploymentStatus] = useState('working');
  const [hireDate, setHireDate] = useState('');
  const [terminationDate, setTerminationDate] = useState('');
  const [transfers, setTransfers] = useState<Array<{ id: string; kind: string; date: number | null; value: string }>>([]);
  const [transferKind, setTransferKind] = useState('position');
  const [transferDate, setTransferDate] = useState('');
  const [transferValue, setTransferValue] = useState('');
  /**
   * Карточка СИЗ этого сотрудника (строгая строка `erp_employee_cards` — зеркало ЗУП).
   * Связь по табельному номеру: у карточки сотрудника и карточки СИЗ разные id.
   */
  const [ppeEmployeeId, setPpeEmployeeId] = useState<string | null>(null);
  /** Сотрудника нет в зеркале СИЗ (например, заведён в программе руками) — карточки СИЗ у него нет. */
  const [ppeEmployeeMissing, setPpeEmployeeMissing] = useState(false);

  const [customDefs, setCustomDefs] = useState<AttrDef[]>([]);
  const [customStatus, setCustomStatus] = useState('');
  const [customName, setCustomName] = useState('');
  const [customDataType, setCustomDataType] = useState('text');
  const [customLinkTargetCode, setCustomLinkTargetCode] = useState('');
  const [customLinkTouched, setCustomLinkTouched] = useState(false);
  const [customDraftValues, setCustomDraftValues] = useState<Record<string, unknown>>({});
  const [entityTypes, setEntityTypes] = useState<EntityTypeRow[]>([]);
  const [employeeTypeId, setEmployeeTypeId] = useState<string>('');
  const [employeeDefs, setEmployeeDefs] = useState<AttrDef[]>([]);
  const [coreDefsReady, setCoreDefsReady] = useState(false);
  const [linkOptionsByDefId, setLinkOptionsByDefId] = useState<Record<string, { id: string; label: string }[]>>({});
  const [linkLoadingByDefId, setLinkLoadingByDefId] = useState<Record<string, boolean>>({});
  const [textLookupOptionsByDefId, setTextLookupOptionsByDefId] = useState<Record<string, Option[]>>({});
  const [textLookupLoadingByDefId, setTextLookupLoadingByDefId] = useState<Record<string, boolean>>({});
  const [textLookupMetaByDefId, setTextLookupMetaByDefId] = useState<Record<string, TextLookupMeta>>({});
  const [linkRules, setLinkRules] = useState<LinkRule[]>([]);

  const dirtyRef = useRef(false);
  // Phase 3d: recovery-draft движок пилота. Снимок = локальные несохранённые поля карточки
  // (батч saveAllAndClose, включая кастомные атрибуты); аккаунт/доступ пишутся сразу.
  const draftTimerRef = useRef<number | null>(null);
  const draftRestoredRef = useRef(false);
  const { guardDraftWrite, clearDraftSafely } = useDraftWriteGuard();
  const DRAFT_CARD_TYPE = 'employee';

  type EmployeeDraftSnapshot = {
    lastName: string;
    firstName: string;
    middleName: string;
    position: string;
    departmentId: string | null;
    workshopId: string | null;
    attachments: unknown;
    personnelNumber: string;
    birthDate: string;
    employmentStatus: string;
    hireDate: string;
    terminationDate: string;
    transfers: Array<{ id: string; kind: string; date: number | null; value: string }>;
    customDraftValues: Record<string, unknown>;
  };

  function currentDraftSnapshot(): EmployeeDraftSnapshot {
    return {
      lastName, firstName, middleName, position, departmentId, workshopId, attachments,
      personnelNumber, birthDate, employmentStatus, hireDate, terminationDate, transfers,
      customDraftValues,
    };
  }

  function buildDraftTitle(s: EmployeeDraftSnapshot): string {
    const fio = [s.lastName, s.firstName, s.middleName].map((x) => x.trim()).filter(Boolean).join(' ');
    return `Сотрудник «${fio || 'без имени'}»`;
  }

  async function saveDraftNow(s: EmployeeDraftSnapshot, kind: 'recovery' | 'explicit' = 'recovery') {
    if (!props.canEdit) return false;
    return guardDraftWrite(async () => {
      try {
        const r = await window.matrica.drafts.save({
          cardType: DRAFT_CARD_TYPE,
          cardId: props.employeeId,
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
        dirtyRef.current = false;
      },
      cancelTimer: cancelPendingDraftSave,
      clear: () => window.matrica.drafts.clear({ cardType: DRAFT_CARD_TYPE, cardId: props.employeeId }),
    });
  }

  function cancelPendingDraftSave() {
    if (draftTimerRef.current != null) {
      window.clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
  }

  function applyDraftSnapshot(s: Partial<EmployeeDraftSnapshot>) {
    setLastName(String(s.lastName ?? ''));
    setFirstName(String(s.firstName ?? ''));
    setMiddleName(String(s.middleName ?? ''));
    setPosition(String(s.position ?? ''));
    setDepartmentId(typeof s.departmentId === 'string' && s.departmentId.trim() ? s.departmentId : null);
    setWorkshopId(typeof s.workshopId === 'string' && s.workshopId.trim() ? s.workshopId : null);
    setAttachments(Array.isArray(s.attachments) ? s.attachments : []);
    setPersonnelNumber(String(s.personnelNumber ?? ''));
    setBirthDate(String(s.birthDate ?? ''));
    setEmploymentStatus(String(s.employmentStatus ?? 'working'));
    setHireDate(String(s.hireDate ?? ''));
    setTerminationDate(String(s.terminationDate ?? ''));
    setTransfers(Array.isArray(s.transfers) ? s.transfers : []);
    if (s.customDraftValues && typeof s.customDraftValues === 'object') {
      setCustomDraftValues(s.customDraftValues as Record<string, unknown>);
    }
  }

  const [departments, setDepartments] = useState<Option[]>([]);
  const [positionOptions, setPositionOptions] = useState<Option[]>([]);
  const [departmentsStatus, setDepartmentsStatus] = useState('');
  const [workshops, setWorkshops] = useState<Option[]>([]);
  const [workshopsStatus, setWorkshopsStatus] = useState('');

  const [accountPerms, setAccountPerms] = useState<{
    user: { id: string; username: string; login?: string; role: string; isActive?: boolean };
    allCodes: string[];
    base: Record<string, boolean>;
    overrides: Record<string, boolean>;
    effective: Record<string, boolean>;
  } | null>(null);
  const [accountStatus, setAccountStatus] = useState('');
  /**
   * Состояние учётной записи: `loading` | `account` | `none` | `error`.
   *
   * `error` — сервер не ответил (нет права, сеть, сбой): состояние НЕИЗВЕСТНО.
   * Показывать в этом состоянии форму «создать учётную запись» нельзя — учётная
   * запись может уже существовать (владелец 23.11.2026: «логин вижу, а пароль
   * сменить не могу — есть только кнопка "Создать учётную запись", а учётная запись
   * уже есть»). Раньше любой отказ приравнивался к «записи нет», и форма создания
   * появлялась поверх существующей.
   */
  const [accountState, setAccountState] = useState<'loading' | 'account' | 'none' | 'error'>('loading');
  const [permQuery, setPermQuery] = useState('');
  const [accountLogin, setAccountLogin] = useState('');
  const [accountPassword, setAccountPassword] = useState('');
  const [accountRole, setAccountRole] = useState('viewer');
  const [accountActive, setAccountActive] = useState(true);

  const [createLogin, setCreateLogin] = useState('');
  const [createPassword, setCreatePassword] = useState('');
  const [createRole, setCreateRole] = useState('viewer');
  const [createActive, setCreateActive] = useState(true);
  // B3/R4b: показ зеркала доступов — из реплики (EAV замерзает). null = реплика не
  // налита: показываем EAV-карточку как раньше (фолбэк до первого pull'а).
  const [replicaMembership, setReplicaMembership] = useState<Record<string, 'viewer' | 'editor'> | null>(null);

  const meRole = String(props.me?.role ?? '').toLowerCase();
  // Assignable role list comes from the shared catalog — the legacy full-access
  // 'user' is deliberately absent (it only kept coming back through hardcoded
  // dropdowns; 2026-08-28). Per-option availability follows the same shared
  // helper the backend validates with — no local copy to drift.
  const assignableRoleOptions = SYSTEM_ROLE_CATALOG.filter((m) => isAssignableSystemRole('superadmin', m.key));
  const roleOptionDisabled = (key: string) => !isAssignableSystemRole(meRole, key);

  const accountUser = useMemo<EmployeeAccount | null>(() => {
    if (!accountPerms?.user) return null;
    return {
      id: accountPerms.user.id,
      username: accountPerms.user.username,
      login: accountPerms.user.login,
      role: accountPerms.user.role,
      isActive: !!accountPerms.user.isActive,
    };
  }, [accountPerms?.user]);
  // Admin manages rank-and-file accounts only (mirrors backend
  // isAdminManageableTarget) — the old literal `role === 'user'` locked admins
  // out of every account the moment real roles replaced legacy 'user'.
  const accountRoleLower = String(accountUser?.role ?? '').toLowerCase();
  const canEditLoginPassword =
    props.canManageUsers &&
    (meRole === 'superadmin' || (meRole === 'admin' && accountRoleLower !== 'admin' && accountRoleLower !== 'superadmin'));
  const canEditRole = props.canManageUsers && meRole === 'superadmin';
  const canToggleAccess = props.canManageUsers && meRole === 'superadmin';
  const canEditPermissions = canEditLoginPassword;

  useEffect(() => {
    void loadEmployee();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load keyed by employeeId only; loadEmployee is recreated each render and writes state, so listing it would re-run the fetch after every render
  }, [props.employeeId]);

  // ПЕРЕВОДЫ СОТРУДНИКА — по общему киту (промт КАРМАНА #67): ручка «⠿» с
  // перетаскиванием и стрелками вместо кнопок ↑/↓.
  const transfersReorder = useListReorder({
    rows: transfers,
    canReorder: props.canEdit,
    onReorder: (rows) => {
      dirtyRef.current = true;
      setTransfers(rows);
    },
  });

  useEffect(() => {
    void loadDepartments();
  }, []);

  useEffect(() => {
    void loadWorkshops();
  }, []);

  // Карточка СИЗ сотрудника — по табельному номеру (общий ключ у карточек разный id).
  useEffect(() => {
    void loadPpeEmployeeLink();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the personnel number only; the loader is recreated each render and writes state
  }, [personnelNumber]);

  useEffect(() => {
    void loadCustomDefs();
  }, []);

  useEffect(() => {
    if (!props.canEdit || !employeeTypeId || employeeDefs.length === 0 || coreDefsReady) return;
    const desired = [
      { code: 'last_name', name: 'Фамилия', dataType: 'text', sortOrder: 10 },
      { code: 'first_name', name: 'Имя', dataType: 'text', sortOrder: 20 },
      { code: 'middle_name', name: 'Отчество', dataType: 'text', sortOrder: 30 },
      { code: 'personnel_number', name: 'Табельный номер', dataType: 'text', sortOrder: 40 },
      { code: 'birth_date', name: 'Дата рождения', dataType: 'date', sortOrder: 50 },
      { code: 'role', name: 'Должность', dataType: 'text', sortOrder: 60 },
      { code: 'employment_status', name: 'Статус', dataType: 'text', sortOrder: 70 },
      { code: 'hire_date', name: 'Дата приема', dataType: 'date', sortOrder: 80 },
      { code: 'termination_date', name: 'Дата увольнения', dataType: 'date', sortOrder: 90 },
      { code: 'department_id', name: 'Подразделение', dataType: 'link', sortOrder: 100, metaJson: JSON.stringify({ linkTargetTypeCode: 'department' }) },
      // Цех — справочник directory_workshops (не EAV-entity), поэтому text-атрибут с UUID цеха; UI резолвит имя по workshops.list().
      { code: 'workshop_id', name: 'Цех', dataType: 'text', sortOrder: 105 },
      // Кладовщик (СИЗ), MVP: фактические размеры сотрудника для подбора размера выдачи.
      { code: 'ppe_size_clothes', name: 'Размер одежды', dataType: 'text', sortOrder: 106 },
      { code: 'ppe_size_shoes', name: 'Размер обуви', dataType: 'text', sortOrder: 107 },
      { code: 'ppe_height', name: 'Рост', dataType: 'text', sortOrder: 108 },
    ];
    void ensureAttributeDefs(employeeTypeId, desired, employeeDefs as unknown as AttributeDefRow[]).then((next) => {
      if (next.length !== employeeDefs.length) setEmployeeDefs(next as AttrDef[]);
      setCoreDefsReady(true);
    });
  }, [props.canEdit, employeeTypeId, employeeDefs, employeeDefs.length, coreDefsReady]);

  useEffect(() => {
    if (customDataType !== 'link') setCustomLinkTargetCode('');
    if (customDataType !== 'link') setCustomLinkTouched(false);
  }, [customDataType]);

  const recommendedLinkCode = useMemo(
    () => suggestLinkTargetCodeWithRules(customName, linkRules),
    [customName, linkRules],
  );

  useEffect(() => {
    if (customDataType !== 'link') return;
    if (customLinkTouched) return;
    if (recommendedLinkCode) setCustomLinkTargetCode(recommendedLinkCode);
  }, [customDataType, customLinkTouched, recommendedLinkCode]);

  useEffect(() => {
    void loadEntityTypes();
  }, []);

  useEffect(() => {
    if (entityTypes.length === 0) return;
    void loadLinkRules();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on entityTypes only; loadLinkRules is recreated each render and setLinkRules(new array) would re-trigger the effect endlessly
  }, [entityTypes]);

  useEffect(() => {
    for (const def of customDefs) {
      if (def.dataType === 'link') void ensureLinkOptions(def);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ensureLinkOptions is recreated each render (declared below this effect) and is internally guarded by per-def option/loading caches; re-run keyed on defs/types only
  }, [customDefs, entityTypes]);

  useEffect(() => {
    for (const def of customDefs) {
      if (def.dataType !== 'text') continue;
      const knownTypeCodes = new Set(entityTypes.map((t) => t.code));
      if (!getTextLookupConfig(def, knownTypeCodes)) continue;
      if (textLookupOptionsByDefId[def.id] || textLookupLoadingByDefId[def.id]) continue;
      void ensureTextLookupOptions(def);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ensureTextLookupOptions is recreated each render (declared below this effect) and is internally guarded by per-def option/loading caches; re-run keyed on the listed data deps only
  }, [customDefs, entityTypes, textLookupOptionsByDefId, textLookupLoadingByDefId]);

  useEffect(() => {
    void loadAccountPerms();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load keyed by employeeId only; loadAccountPerms is recreated each render and writes state, so listing it would re-run the fetch after every render
  }, [props.employeeId]);

  useEffect(() => {
    if (!accountUser) return;
    setAccountLogin(accountUser.login ?? '');
    setAccountRole(String(accountUser.role ?? ''));
    setAccountActive(!!accountUser.isActive);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deps track the primitive fields read; the accountUser object gets a new identity on every 20s permissions poll, and re-running on it would clobber unsaved login/role/active edits
  }, [accountUser?.id, accountUser?.login, accountUser?.role, accountUser?.isActive]);

  useLiveDataRefresh(
    async () => {
      if (dirtyRef.current) return;
      await loadEmployee();
      await loadAccountPerms();
    },
    { intervalMs: 20000, domains: ['employees', 'directories', 'users', 'drafts'] },
  );

  useEffect(() => {
    if (meRole !== 'superadmin') {
      setCreateRole('viewer');
      setCreateActive(false);
    }
  }, [meRole]);

  async function loadEmployee() {
    try {
      setStatus('Загрузка…');
      const data = await window.matrica.employees.get(props.employeeId);
      setEmployee({ id: data.id, attributes: data.attributes ?? {} });
      setStatus('');
    } catch (e) {
      setStatus(`Ошибка: ${String(e)}`);
    }
  }

  async function loadDepartments() {
    try {
      setDepartmentsStatus('Загрузка списка подразделений…');
      const list = await window.matrica.employees.departmentsList();
      const opts = (list as any[]).map((r) => ({
        id: String(r.id),
        label: r.displayName ? String(r.displayName) : String(r.id).slice(0, 8),
      }));
      opts.sort((a, b) => a.label.localeCompare(b.label, 'ru'));
      setDepartments(opts);
      setDepartmentsStatus('');
    } catch (e) {
      setDepartmentsStatus(`Ошибка: ${String(e)}`);
    }
  }

  /**
   * Карточка СИЗ этого сотрудника: строгая строка `erp_employee_cards` (зеркало ЗУП).
   * Общий ключ с карточкой сотрудника — табельный номер (id у них разные).
   */
  async function loadPpeEmployeeLink() {
    try {
      const res = await window.matrica.ppe.employees.list().catch(() => null);
      const rows = res?.ok ? res.employees : [];
      const found = findPpeEmployeeIdByPersonnelNo(
        rows as Array<{ id: string; personnelNo?: string | null }>,
        personnelNumber,
      );
      setPpeEmployeeId(found);
      setPpeEmployeeMissing(!found);
    } catch {
      setPpeEmployeeId(null);
      setPpeEmployeeMissing(false);
    }
  }

  async function loadWorkshops() {
    try {
      setWorkshopsStatus('Загрузка списка цехов…');
      const r = await window.matrica.workshops.list();
      const rows = r && (r as any).ok && Array.isArray((r as any).rows) ? (r as any).rows : [];
      const opts = (rows as any[]).map((w) => ({ id: String(w.id), label: String(w.name ?? w.id) }));
      opts.sort((a, b) => a.label.localeCompare(b.label, 'ru'));
      setWorkshops(opts);
      setWorkshopsStatus(opts.length === 0 ? 'Справочник цехов пуст' : '');
    } catch {
      // Сырое сообщение IPC («Error invoking remote method 'workshop'») в поле цеха
      // оператору ничего не говорит: показываем человеческое объяснение, детали
      // остаются в журнале main-процесса.
      setWorkshopsStatus('Список цехов не загрузился — обновите карточку');
    }
  }

  async function loadAccountPerms() {
    const r = await window.matrica.employees.permissionsGet(props.employeeId);
    if (!r.ok) {
      const err = r.error ?? 'unknown';
      setAccountPerms(null);
      // 404 — учётной записи нет (строгая таблица `users` не знает этого сотрудника).
      // Любая другая ошибка — состояние НЕИЗВЕСТНО: показываем ошибку, а не форму
      // «создать» (иначе можно создать вторую запись поверх существующей).
      if (err.includes('employee not found') || err.includes('HTTP 404') || err.includes('сотрудник не найден')) {
        setAccountStatus('Учётной записи нет.');
        setAccountState('none');
      } else {
        setAccountStatus(`Ошибка: ${err}`);
        setAccountState('error');
      }
      return;
    }
    setAccountPerms(r);
    setAccountStatus('');
    setAccountState(r.user ? 'account' : 'none');
    try {
      const m = await window.matrica.employees.sectionMembershipGet(props.employeeId);
      setReplicaMembership(m && m.ok ? (m.membership ?? null) : null);
    } catch {
      setReplicaMembership(null);
    }
  }

  /**
   * Разбор отказа гейта дублей — общий для всех дверей записи.
   *
   * Три уровня:
   *  - 'personnel' — табельный номер занят: обхода нет (номер идентифицирует человека);
   *  - 'exact' — совпал полный ключ личности: обход только с обоснованием, оно уходит
   *    в журнал критических событий на сервере;
   *  - 'name' — совпало только ФИО (однофамильцы бывают): достаточно подтверждения.
   *
   * `retry` выполняет саму запись повторно; для обхода ему передаётся force.
   */
  async function resolveDuplicateRefusal(
    r: {
      ok: boolean;
      error?: string;
      blockReason?: 'name' | 'exact' | 'personnel';
      duplicates?: Array<{ id: string; fullName: string; login: string | null; personnelNumber: string | null; conflicts?: string[] }>;
    },
    retry: (opts: { force: boolean }) => Promise<{ ok: boolean; error?: string }>,
  ): Promise<boolean> {
    const duplicates = r.duplicates ?? [];
    const listed = duplicates
      .slice(0, 5)
      .map((d) => {
        const diff = (d.conflicts ?? []).length > 0 ? ` (расходятся: ${(d.conflicts ?? []).join(', ')})` : '';
        return `${d.fullName || 'без имени'}${d.personnelNumber ? ` (таб. ${d.personnelNumber})` : ''}${d.login ? ` · ${d.login}` : ''}${diff}`;
      });
    const found = listed.length > 0 ? `Найдено: ${listed.join('; ')}\n\n` : '';

    // Табельный номер занят — обхода нет: номер идентифицирует человека.
    if (r.blockReason === 'personnel') {
      setStatus(`Ошибка: ${r.error ?? 'табельный номер уже занят'}`);
      return false;
    }

    // Совпал полный ключ личности — это почти наверняка тот же человек. Предлагаем
    // открыть найденную карточку; если обоснования нет — запись не идёт.
    if (r.blockReason === 'exact') {
      const openEmployee = props.onOpenEmployee;
      const openFound = duplicates[0]?.id;
      const choice = await pickChoice({
        title: 'Найден сотрудник с тем же ключом',
        detail:
          `${r.error ?? 'Найден сотрудник с тем же ключом личности.'}\n\n${found}` +
          'Откройте найденную карточку и дополните её. Если это всё-таки другой человек — обоснуйте, и запись пройдёт.',
        choices: [
          ...(openFound && openEmployee ? [{ id: 'open', label: 'Открыть найденную карточку' }] : []),
          { id: 'justify', label: 'Это другой человек — обосновать' },
        ],
      });
      if (!choice) {
        setStatus('Сохранение отменено');
        setTimeout(() => setStatus(''), 2000);
        return false;
      }
      if (choice === 'open' && openFound && openEmployee) {
        openEmployee(openFound);
        setStatus('Открыта найденная карточка — дополните её');
        setTimeout(() => setStatus(''), 3000);
        return false;
      }
      const reason = await promptText({
        title: 'Обоснуйте, что это другой человек',
        detail:
          'Обоснование попадёт в журнал критических событий на сервере: без него дубль завёсти нельзя.',
        placeholder: 'Например: однофамилец, другой отдел, табельный номер ошибочен',
        confirmLabel: 'Записать с обоснованием',
      });
      if (!reason) {
        setStatus('Сохранение отменено');
        setTimeout(() => setStatus(''), 2000);
        return false;
      }
      await reportDuplicateOverride(reason);
      const forced = await retry({ force: true });
      if (!forced.ok) {
        setStatus(`Ошибка: ${forced.error ?? 'unknown'}`);
        return false;
      }
      setStatus('Сохранено');
      setTimeout(() => setStatus(''), 1200);
      return true;
    }

    // Совпало только ФИО — однофамильцы бывают, это не ошибка учёта: подтверждаем.
    const ok = await confirm({
      title: 'Такой сотрудник уже есть',
      detail:
        `${r.error ?? 'Такой сотрудник уже есть.'}\n\n${found}` +
        'Если это другой человек — подтвердите заведение, иначе откройте найденную карточку.',
      confirmLabel: 'Это другой человек — записать',
      cancelLabel: 'Отменить сохранение',
      confirmTone: 'warn',
    });
    if (!ok) {
      setStatus('Сохранение отменено');
      setTimeout(() => setStatus(''), 2000);
      return false;
    }
    const forced = await retry({ force: true });
    if (!forced.ok) {
      setStatus(`Ошибка: ${forced.error ?? 'unknown'}`);
      return false;
    }
    setStatus('Сохранено');
    setTimeout(() => setStatus(''), 1200);
    return true;
  }

  async function saveAttr(code: string, value: unknown): Promise<boolean> {
    // Кладовщик (узкие права) правит ровно те атрибуты, которые ему выдали:
    // должность (03.11.2026) и фактические размеры (19.11.2026 — он меряет
    // сотрудника при выдаче СИЗ). Остальные поля карточки остаются за кадровым правом.
    const attrCode = String(code ?? '').trim().toLowerCase();
    const isPosition = attrCode === 'role';
    const isSize = EMPLOYEE_SIZE_ATTR_CODES.includes(attrCode);
    if (!props.canEdit && !((isPosition && canEditPosition) || (isSize && canEditSizes))) return false;
    setStatus('Сохранение…');
    const r = await window.matrica.employees.setAttr(props.employeeId, code, value);
    if (!r.ok) {
      return resolveDuplicateRefusal(r, (opts) =>
        window.matrica.employees.setAttr(props.employeeId, code, value, opts),
      );
    }
    setStatus('Сохранено');
    setTimeout(() => setStatus(''), 1200);
    return true;
  }

  async function createDepartment(label: string): Promise<string | null> {
    if (!props.canEdit) return null;
    const clean = label.trim();
    if (!clean) return null;
    const departmentType = entityTypes.find((t) => t.code === 'department');
    if (!departmentType) {
      setDepartmentsStatus('Ошибка: тип "department" не найден');
      return null;
    }
    const created = await window.matrica.admin.entities.create(String(departmentType.id));
    if (!created.ok || !created.id) {
      setDepartmentsStatus(`Ошибка: ${(created as any).error ?? 'не удалось создать подразделение'}`);
      return null;
    }
    await window.matrica.admin.entities.setAttr(created.id, 'name', clean);
    await loadDepartments();
    return created.id;
  }

  async function createPosition(label: string): Promise<string | null> {
    if (!canEditPosition) return null;
    const clean = label.trim();
    if (!clean) return null;
    // Узкая дверь карточки (`employees.create`), а не общая `admin.entities.create`
    // с masterdata.edit: кадровику нужен только справочник должностей.
    const created = await window.matrica.employees.positionsCreate(clean);
    if (!created.ok) {
      setStatus(`Ошибка: ${created.error}`);
      return null;
    }
    setPositionOptions((prev) =>
      prev.some((o) => o.id === created.id) ? prev : [...prev, { id: created.id, label: clean }].sort((a, b) => a.label.localeCompare(b.label, 'ru')),
    );
    setPosition(clean);
    dirtyRef.current = true;
    return created.id;
  }

  /**
   * Должность хранится свободным текстом (атрибут `role`), а выпадающий список — из
   * справочника `position_ref`. Чтобы они не расходились, при сохранении карточки
   * заводим должность в справочник, если её там ещё нет (кейс-нечувствительно, ё→е).
   */
  async function ensurePositionInDirectory(label: string): Promise<void> {
    if (!canEditPosition) return;
    const clean = label.trim();
    if (!clean) return;
    const key = clean.toLowerCase().replace(/ё/g, 'е');
    const exists = positionOptions.some((o) => o.label.trim().toLowerCase().replace(/ё/g, 'е') === key);
    if (exists) return;
    await createPosition(clean);
  }

  async function saveAllAndClose(): Promise<boolean> {
    // Узкие права: пишем ТОЛЬКО те поля, которые выданы (должность и/или размеры) —
    // остальные поля карточки кладовщик не трогает (и не должен: кадрового права
    // у него нет).
    if (!props.canEdit && (canEditPosition || canEditSizes)) {
      if (canEditPosition && !(await saveAttr('role', position.trim() || null))) return false;
      if (canEditSizes) {
        for (const code of EMPLOYEE_SIZE_ATTR_CODES) {
          if (!Object.prototype.hasOwnProperty.call(customDraftValues, code)) continue;
          const next = (customDraftValues as Record<string, unknown>)[code];
          const current = employee?.attributes?.[code];
          if (String(next ?? '') === String(current ?? '')) continue;
          if (!(await saveAttr(code, next))) return false;
        }
      }
      await ensurePositionInDirectory(position);
      dirtyRef.current = false;
      return true;
    }
    if (props.canEdit) {
      const attrs: Array<[string, unknown]> = [
        ['last_name', lastName.trim() || null],
        ['first_name', firstName.trim() || null],
        ['middle_name', middleName.trim() || null],
        ['full_name', computedFullName || null],
        ['personnel_number', personnelNumber.trim() || null],
        ['birth_date', fromInputDateValue(birthDate)],
        ['role', position.trim() || null],
        ['employment_status', employmentStatus],
        ['hire_date', fromInputDateValue(hireDate)],
        ['termination_date', fromInputDateValue(terminationDate)],
        ['department_id', departmentId || null],
        ['workshop_id', workshopId || null],
        ['transfers', transfers],
        ['attachments', attachments],
      ];
      for (const def of customDefs) {
        attrs.push([def.code, (customDraftValues as any)[def.code] ?? null]);
      }
      // Карточка пишется ЦЕЛИКОМ одной дверью: гейт дублей считает полный ключ
      // личности (ФИО + табельный номер + должность + дата приёма + ДР) из всех полей
      // разом. По одному атрибуту ключ не собрать — ФИО пишется первым, даты позже,
      // и проверка успела бы сработать на половине ключа.
      const fields: Record<string, unknown> = {};
      for (const [code, value] of attrs) fields[code] = value;
      const saved = await saveCardThroughDoor(fields);
      if (!saved) return false;
      await ensurePositionInDirectory(position);
      if (employmentStatus === 'fired' && canToggleAccess) {
        const r = await window.matrica.admin.users.update(props.employeeId, { accessEnabled: false });
        setAccountStatus(r.ok ? 'Доступ отключён (уволен)' : `Ошибка: ${r.error ?? 'unknown'}`);
        if (r.ok) props.onAccessChanged?.();
        else return false;
      }
      // Полный коммит вытесняет recovery-снимок; отменяем отложенный автосейв,
      // чтобы он не переписал черновик после очистки.
      cancelPendingDraftSave();
      await clearDraft();
    }
    dirtyRef.current = false;
    return true;
  }

  /**
   * Запись карточки через единую дверь с гейтом дублей по полному ключу.
   *
   * Карточка пишется ЦЕЛИКОМ: гейт считает ключ личности (ФИО + табельный номер +
   * должность + дата приёма + ДР) из всех полей разом. По одному атрибуту ключ не
   * собрать — ФИО пишется первым, даты позже, и проверка успела бы сработать на
   * половине ключа.
   */
  async function saveCardThroughDoor(fields: Record<string, unknown>): Promise<boolean> {
    setStatus('Сохранение…');
    const r = await window.matrica.employees.cardSave(props.employeeId, fields);
    if (!r.ok) {
      return resolveDuplicateRefusal(r, (opts) =>
        window.matrica.employees.cardSave(props.employeeId, fields, opts),
      );
    }
    setStatus('Сохранено');
    setTimeout(() => setStatus(''), 1200);
    return true;
  }

  /**
   * Обоснование обхода гейта дублей уходит на сервер и ложится в журнал критических
   * событий: обойти гейт молча нельзя, но можно — с объяснением, которое видно потом.
   */
  async function reportDuplicateOverride(reason: string): Promise<void> {
    try {
      await window.matrica.employees.dedupeOverride({
        employeeId: props.employeeId,
        reason,
      });
    } catch {
      // Обоснование не дошло — запись всё равно идёт, но след в журнале не останется.
      // Это лучше, чем сорвать запись: оператор уже подтвердил, что человек другой.
    }
  }

  async function handleDelete() {
    if (!props.canEdit) return;
    const isSuper = meRole === 'superadmin';
    try {
      setStatus(isSuper ? 'Удаление…' : 'Запрос на удаление…');
      const r = await window.matrica.employees.delete(props.employeeId);
      if (!r.ok) {
        setStatus(`Ошибка: ${r.error ?? 'unknown'}`);
        return;
      }
      if ((r as any).mode === 'merged') {
        // Дубль погашен слиянием: ссылки перевешены на настоящую карточку, карточка
        // ушла из списка и из реплики (план владельца 09.11.2026).
        setStatus('Дубль слит: данные перенесены на основную карточку');
        setTimeout(() => setStatus(''), 1800);
        props.onClose();
      } else if ((r as any).mode === 'deleted') {
        setStatus('Удалено');
        setTimeout(() => setStatus(''), 900);
        props.onClose();
      } else {
        setStatus('Запрос на удаление отправлен');
        setTimeout(() => setStatus(''), 1500);
      }
    } catch (e) {
      setStatus(`Ошибка: ${String(e)}`);
    }
  }

  async function loadCustomDefs() {
    try {
      const defs = await window.matrica.employees.defs();
      setEmployeeDefs(defs as AttrDef[]);
      const base = new Set([
        'last_name',
        'first_name',
        'middle_name',
        'full_name',
        'role',
        'department_id',
        'workshop_id',
        'section_id',
        'attachments',
        'personnel_number',
        'birth_date',
        'employment_status',
        'hire_date',
        'termination_date',
        'transfers',
        'login',
        'password_hash',
        'system_role',
        'access_enabled',
        'section_access',
        'chat_display_name',
        // служебная метка слияния дублей, не поле карточки
        'merged_into',
      ]);
      const filtered = (defs as AttrDef[]).filter((d) => !base.has(String(d.code)));
      setCustomDefs(filtered);
    } catch (e) {
      setCustomStatus(`Ошибка загрузки доп. полей: ${String(e)}`);
    }
  }

  async function loadEntityTypes() {
    // Должности — своей дверью (`employees.view`), отдельно от списка типов:
    // карточку ведёт кадровик, у которого может не быть masterdata.view на общий
    // справочник, а должность ему нужна в любом случае.
    const positionRows = await window.matrica.employees.positionsList().catch(() => []);
    setPositionOptions(mapEntityRowsToSearchOptions(positionRows, { fallbackToShortId: true }));
    try {
      const rows = await window.matrica.admin.entityTypes.list();
      const list = (rows as any[]).map((t) => ({ id: String(t.id), code: String(t.code), name: String(t.name) }));
      list.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
      setEntityTypes(list);
      const employeeType = list.find((t) => t.code === 'employee');
      setEmployeeTypeId(employeeType?.id ?? '');
    } catch {
      setEntityTypes([]);
    }
  }

  async function loadLinkRules() {
    try {
      const ruleType = entityTypes.find((t) => t.code === 'link_field_rule');
      if (!ruleType) {
        setLinkRules([]);
        return;
      }
      const list = await window.matrica.admin.entities.listByEntityType(ruleType.id);
      const rules: LinkRule[] = [];
      for (const row of list as any[]) {
        const details = await window.matrica.admin.entities.get(String(row.id));
        const attrs = details.attributes ?? {};
        const fieldName = String(attrs.field_name ?? '').trim();
        const targetTypeCode = String(attrs.target_type_code ?? '').trim();
        const priority = Number(attrs.priority ?? 0) || 0;
        if (fieldName && targetTypeCode) {
          rules.push({ fieldName, targetTypeCode, priority });
        }
      }
      setLinkRules(rules);
    } catch {
      setLinkRules([]);
    }
  }

  async function upsertLinkRule(fieldName: string, targetTypeCode: string) {
    const ruleType = entityTypes.find((t) => t.code === 'link_field_rule');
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
        return;
      }
    }
    const created = await window.matrica.admin.entities.create(ruleType.id);
    if (!created.ok || !created.id) return;
    await window.matrica.admin.entities.setAttr(created.id, 'field_name', fieldName);
    await window.matrica.admin.entities.setAttr(created.id, 'target_type_code', targetTypeCode);
    await window.matrica.admin.entities.setAttr(created.id, 'priority', 100);
  }

  async function ensureLinkOptions(def: AttrDef) {
    if (def.dataType !== 'link') return;
    if (linkOptionsByDefId[def.id]) return;
    if (linkLoadingByDefId[def.id]) return;
    const targetCode = getLinkTargetTypeCode(def);
    if (!targetCode) return;
    const targetType = entityTypes.find((t) => t.code === targetCode);
    if (!targetType) return;
    setLinkLoadingByDefId((p) => ({ ...p, [def.id]: true }));
    try {
      const list = await window.matrica.admin.entities.listByEntityType(targetType.id);
      setLinkOptionsByDefId((p) => ({ ...p, [def.id]: mapEntityRowsToSearchOptions(list, { fallbackToShortId: true }) }));
    } finally {
      setLinkLoadingByDefId((p) => ({ ...p, [def.id]: false }));
    }
  }

  async function ensureTextLookupOptions(def: AttrDef) {
    const knownTypeCodes = new Set(entityTypes.map((t) => t.code));
    const config = getTextLookupConfig(def, knownTypeCodes);
    if (!config) return;
    if (textLookupOptionsByDefId[def.id]) return;
    if (textLookupLoadingByDefId[def.id]) return;
    const targetType = entityTypes.find((t) => t.code === config.targetTypeCode);
    if (!targetType?.id) return;
    setTextLookupLoadingByDefId((prev) => ({ ...prev, [def.id]: true }));
    try {
      const list = await window.matrica.admin.entities.listByEntityType(targetType.id);
      setTextLookupOptionsByDefId((prev) => ({ ...prev, [def.id]: mapEntityRowsToSearchOptions(list) }));
      setTextLookupMetaByDefId((prev) => ({ ...prev, [def.id]: config }));
    } finally {
      setTextLookupLoadingByDefId((prev) => ({ ...prev, [def.id]: false }));
    }
  }

  async function createLinkedEntity(def: AttrDef, label: string): Promise<string | null> {
    const targetCode = getLinkTargetTypeCode(def);
    if (!targetCode) return null;
    const targetType = entityTypes.find((t) => t.code === targetCode);
    if (!targetType?.id) return null;
    const created = await window.matrica.admin.entities.create(targetType.id);
    if (!created.ok || !created.id) return null;
    const defs = await window.matrica.admin.attributeDefs.listByEntityType(targetType.id);
    const labelKeys = ['name', 'number', 'engine_number', 'full_name'];
    const labelDef = (defs as any[]).find((d) => labelKeys.includes(String(d.code))) ?? null;
    if (labelDef?.code) {
      await window.matrica.admin.entities.setAttr(created.id, String(labelDef.code), label);
    }
    const next = linkOptionsByDefId[def.id] ?? [];
    setLinkOptionsByDefId((p) => ({ ...p, [def.id]: [...next, { id: created.id, label }] }));
    return created.id;
  }

  async function quickCreateLinkedEntity(def: AttrDef, request: QuickCreateRequest): Promise<QuickCreateResult | null> {
    const result = await quickCreateEntity(request);
    if (result) await ensureLinkOptions(def);
    return result;
  }

  async function createTextLookupEntity(def: AttrDef, label: string): Promise<string | null> {
    const knownTypeCodes = new Set(entityTypes.map((t) => t.code));
    const config = textLookupMetaByDefId[def.id] ?? getTextLookupConfig(def, knownTypeCodes);
    if (!config) return null;
    const targetType = entityTypes.find((t) => t.code === config.targetTypeCode);
    if (!targetType?.id) return null;
    const created = await window.matrica.admin.entities.create(targetType.id);
    if (!created.ok || !created.id) return null;
    const defs = await window.matrica.admin.attributeDefs.listByEntityType(targetType.id);
    const labelKeys = ['name', 'number', 'engine_number', 'full_name'];
    const labelDef = (defs as any[]).find((d) => labelKeys.includes(String(d.code))) ?? null;
    if (labelDef?.code) {
      await window.matrica.admin.entities.setAttr(created.id, String(labelDef.code), label);
    }
    const list = await window.matrica.admin.entities.listByEntityType(targetType.id);
    setTextLookupOptionsByDefId((prev) => ({ ...prev, [def.id]: mapEntityRowsToSearchOptions(list) }));
    setTextLookupMetaByDefId((prev) => ({ ...prev, [def.id]: config }));
    return created.id;
  }

  async function createCustomField() {
    const name = customName.trim();
    if (!name) {
      setCustomStatus('Укажите название поля.');
      return;
    }
    if (customDataType === 'link' && !customLinkTargetCode) {
      setCustomStatus('Выберите справочник для link‑поля.');
      return;
    }
    setCustomStatus('Создание поля...');
    try {
      const types = await window.matrica.admin.entityTypes.list();
      const employeeType = (types as any[]).find((t) => String(t.code) === 'employee') ?? null;
      if (!employeeType?.id) {
        setCustomStatus('Не найден раздел "Сотрудник".');
        return;
      }
      const code = slugifyCode(name);
      const metaJson =
        customDataType === 'link' ? JSON.stringify({ linkTargetTypeCode: customLinkTargetCode }) : null;
      const r = await window.matrica.admin.attributeDefs.upsert({
        entityTypeId: String(employeeType.id),
        code,
        name,
        dataType: customDataType,
        sortOrder: 500,
        metaJson,
      });
      if (!r.ok) {
        setCustomStatus(`Ошибка: ${r.error ?? 'unknown'}`);
        return;
      }
      if (customDataType === 'link' && customLinkTouched && customLinkTargetCode) {
        await upsertLinkRule(name, customLinkTargetCode);
        await loadLinkRules();
      }
      setCustomName('');
      await loadCustomDefs();
      setCustomStatus('Поле добавлено');
    } catch (e) {
      setCustomStatus(`Ошибка: ${String(e)}`);
    }
  }

  function renderCustomField(def: AttrDef) {
    const value = Object.prototype.hasOwnProperty.call(customDraftValues, def.code)
      ? customDraftValues[def.code]
      : employee?.attributes?.[def.code];
    if (def.dataType === 'boolean') {
      return (
        <label style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <input
            type="checkbox"
            checked={value === true}
            disabled={!props.canEdit}
            onChange={(e) => {
              if (!props.canEdit) return;
              dirtyRef.current = true;
              setCustomDraftValues((prev) => ({ ...prev, [def.code]: e.target.checked }));
            }}
          />
          <span style={{ color: 'var(--subtle)', fontSize: 12 }}>{value === true ? 'да' : 'нет'}</span>
        </label>
      );
    }
    if (def.dataType === 'date') {
      const ms = typeof value === 'number' ? value : value != null ? Number(value) : null;
      const dateValue = toInputDateValue(Number.isFinite(ms as number) ? (ms as number) : null);
      return (
        <Input
          type="date"
          value={dateValue}
          disabled={!props.canEdit}
          onChange={(e) => {
            if (!props.canEdit) return;
            dirtyRef.current = true;
            setCustomDraftValues((prev) => ({ ...prev, [def.code]: fromInputDateValue(e.target.value) }));
          }}
        />
      );
    }
    if (def.dataType === 'number') {
      const s = value == null ? '' : String(value);
      return (
        <Input
          value={s}
          disabled={!props.canEdit}
          onChange={(e) => {
            if (!props.canEdit) return;
            const next = e.target.value === '' ? null : Number(e.target.value);
            dirtyRef.current = true;
            setCustomDraftValues((prev) => ({ ...prev, [def.code]: Number.isFinite(next as number) ? next : null }));
          }}
          placeholder="число"
        />
      );
    }
    if (def.dataType === 'json') {
      const s = value == null ? '' : JSON.stringify(value);
      return (
        <Input
          value={s}
          disabled={!props.canEdit}
          onChange={(e) => {
            if (!props.canEdit) return;
            try {
              const next = e.target.value ? JSON.parse(e.target.value) : null;
              dirtyRef.current = true;
              setCustomDraftValues((prev) => ({ ...prev, [def.code]: next }));
            } catch {
              // ignore parse errors while typing
            }
          }}
          placeholder="json"
        />
      );
    }
    if (def.dataType === 'link') {
      const current = typeof value === 'string' ? value : null;
      const options = linkOptionsByDefId[def.id] ?? [];
      const loading = linkLoadingByDefId[def.id] === true;
      const targetCode = getLinkTargetTypeCode(def);
      const openByTarget =
        targetCode && !['department', 'unit'].includes(targetCode) ? props.onOpenByCode?.[targetCode] : undefined;
      const createHandler =
        props.canEdit && targetCode && COMPACT_QUICK_CREATE_TARGETS.has(targetCode)
          ? async (label: string) => {
              const id = await createLinkedEntity(def, label);
              if (!id) return null;
              await ensureLinkOptions(def);
              dirtyRef.current = true;
              setCustomDraftValues((prev) => ({ ...prev, [def.code]: id }));
              return id;
            }
          : null;
      return (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 8, alignItems: 'start' }}>
          <EntityReferenceField
            target={(targetCode || 'nomenclature') as EntityReferenceTarget}
            targetLabel={def.name}
            value={current}
            disabled={!props.canEdit}
            options={options}
            optionsReady={!loading}
            placeholder={loading ? 'Загрузка…' : '(не выбрано)'}
            onChange={(next) => {
              if (!props.canEdit) return;
              dirtyRef.current = true;
              setCustomDraftValues((prev) => ({ ...prev, [def.code]: next || null }));
            }}
            {...(createHandler ? { onCreate: createHandler, createLabel: `Новая запись (${targetCode})`, canCreate: true } : {})}
            {...(createHandler && targetCode && COMPACT_QUICK_CREATE_TARGETS.has(targetCode)
              ? { onQuickCreate: (request: QuickCreateRequest) => quickCreateLinkedEntity(def, request) }
              : {})}
            {...(openByTarget ? { onOpen: openByTarget } : {})}
          />
        </div>
      );
    }
    const textLookupMeta = textLookupMetaByDefId[def.id] ?? null;
    if (textLookupMeta) {
      const options = textLookupOptionsByDefId[def.id] ?? [];
      const loading = textLookupLoadingByDefId[def.id] === true;
      const currentText = value == null ? '' : String(value);
      const selectedId =
        textLookupMeta.storeAs === 'id'
          ? currentText || null
          : (options.find((o) => o.label === currentText)?.id ?? null);
      const openByTarget =
        textLookupMeta.storeAs === 'id' && !['department', 'unit'].includes(textLookupMeta.targetTypeCode)
          ? props.onOpenByCode?.[textLookupMeta.targetTypeCode]
          : undefined;
      return (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 8, alignItems: 'start' }}>
          <SearchSelectWithCreate
            value={selectedId}
            options={options}
            disabled={!props.canEdit}
            canCreate={props.canEdit}
            createLabel={`Новая запись (${textLookupMeta.targetTypeCode})`}
            placeholder={loading ? 'Загрузка…' : '(не выбрано)'}
            onChange={(next) => {
              if (!props.canEdit) return;
              const selected = options.find((o) => o.id === (next ?? ''));
              const nextValue = textLookupMeta.storeAs === 'id' ? (next ?? '') : (selected?.label ?? '');
              dirtyRef.current = true;
              setCustomDraftValues((prev) => ({ ...prev, [def.code]: nextValue }));
            }}
            onCreate={async (label) => {
              const id = await createTextLookupEntity(def, label);
              if (!id) return null;
              const clean = label.trim();
              dirtyRef.current = true;
              setCustomDraftValues((prev) => ({
                ...prev,
                [def.code]: textLookupMeta.storeAs === 'id' ? id : clean,
              }));
              return id;
            }}
          />
          {textLookupMeta.storeAs === 'id' && currentText && openByTarget ? (
            <Button variant="outline" tone="neutral" size="sm" onClick={() => openByTarget(currentText)}>
              Открыть
            </Button>
          ) : null}
        </div>
      );
    }
    const text = value == null ? '' : String(value);
    // Узкие права: кладовщик правит ровно те поля, которые ему выдали (должность,
    // фактические размеры). Остальные — только для чтения.
    const defCode = String(def.code ?? '').trim().toLowerCase();
    const editable =
      props.canEdit ||
      (defCode === 'role' && canEditPosition) ||
      (EMPLOYEE_SIZE_ATTR_CODES.includes(defCode) && canEditSizes);
    return (
      <Input
        value={text}
        disabled={!editable}
        onChange={(e) => {
          if (!editable) return;
          dirtyRef.current = true;
          setCustomDraftValues((prev) => ({ ...prev, [def.code]: e.target.value }));
        }}
        placeholder={def.code}
      />
    );
  }

  useEffect(() => {
    if (!employee) return;
    // Перезагрузка поверх несохранённых правок запрещена (канон #1240): фоновая
    // перезагрузка (customDefs/дolive-refresh) иначе затирала форму — deps несут
    // объект attributes целиком, и эффект перезапускается на каждый релоад.
    if (dirtyRef.current) return;
    const attrs = employee.attributes ?? {};
    const vLast = attrs.last_name;
    const vFirst = attrs.first_name;
    const vMiddle = attrs.middle_name;
    const vPos = attrs.role;
    const vDept = attrs.department_id;
    const vWorkshop = attrs.workshop_id;
    const vAttach = attrs.attachments;
    const vPersonnel = attrs.personnel_number;
    const vBirth = attrs.birth_date;
    const vStatus = attrs.employment_status;
    const vHire = attrs.hire_date;
    const vTermination = attrs.termination_date;
    const vTransfers = attrs.transfers;

    setLastName(vLast == null ? '' : String(vLast));
    setFirstName(vFirst == null ? '' : String(vFirst));
    setMiddleName(vMiddle == null ? '' : String(vMiddle));
    setPosition(vPos == null ? '' : String(vPos));
    setDepartmentId(typeof vDept === 'string' && vDept.trim() ? vDept : null);
    setWorkshopId(typeof vWorkshop === 'string' && vWorkshop.trim() ? vWorkshop : null);
    setAttachments(Array.isArray(vAttach) ? vAttach : []);
    setPersonnelNumber(vPersonnel == null ? '' : String(vPersonnel));
    const birthMs = typeof vBirth === 'number' ? vBirth : vBirth != null ? Number(vBirth) : null;
    setBirthDate(toInputDateValue(Number.isFinite(birthMs as number) ? (birthMs as number) : null));
    setEmploymentStatus(parseEmploymentStatusAttr(vStatus == null ? '' : String(vStatus)));
    const hireMs = typeof vHire === 'number' ? vHire : vHire != null ? Number(vHire) : null;
    setHireDate(toInputDateValue(Number.isFinite(hireMs as number) ? (hireMs as number) : null));
    const termMs = typeof vTermination === 'number' ? vTermination : vTermination != null ? Number(vTermination) : null;
    setTerminationDate(toInputDateValue(Number.isFinite(termMs as number) ? (termMs as number) : null));
    setTransfers(Array.isArray(vTransfers) ? vTransfers : []);
    const draft: Record<string, unknown> = {};
    for (const def of customDefs) draft[def.code] = (attrs as any)?.[def.code];
    setCustomDraftValues(draft);
    const hasAnyData = Boolean(vLast || vFirst || vMiddle || vPos || vPersonnel);
    dirtyRef.current = !hasAnyData;
    // Phase 3d: несохранённый снимок (крах / «оставить черновик») побеждает committed-копию.
    // Один раз на маунт (draftRestoredRef) — «Сброс» перезагружает committed.
    if (props.canEdit && !draftRestoredRef.current) {
      void (async () => {
        try {
          const d = await window.matrica.drafts.get({ cardType: DRAFT_CARD_TYPE, cardId: props.employeeId });
          if (d.ok && d.draft?.payloadJson) {
            applyDraftSnapshot(JSON.parse(d.draft.payloadJson) as Partial<EmployeeDraftSnapshot>);
            dirtyRef.current = true;
            draftRestoredRef.current = true;
          }
        } catch {
          // битый/отсутствующий черновик → остаёмся на committed-копии
        }
      })();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- seed-from-committed intentionally keyed on employee id/attributes + customDefs; applyDraftSnapshot & co are recreated each render, and listing them would re-seed the form (clobbering the restored draft) on every render
  }, [employee?.id, employee?.attributes, customDefs]);

  // Phase 3d: debounced recovery-автосейв (~1.5с после последней правки, пока карточка dirty).
  useEffect(() => {
    if (!props.canEdit || !dirtyRef.current) return;
    const snapshot = currentDraftSnapshot();
    const timer = window.setTimeout(() => {
      void saveDraftNow(snapshot);
    }, 1500);
    draftTimerRef.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (draftTimerRef.current === timer) draftTimerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- debounce deliberately keyed on the snapshot fields; currentDraftSnapshot/saveDraftNow are recreated each render and listing them would reset the 1.5s timer on every render, so the autosave would never fire
  }, [lastName, firstName, middleName, position, departmentId, workshopId, attachments, personnelNumber, birthDate, employmentStatus, hireDate, terminationDate, transfers, customDraftValues, props.canEdit]);

  useEffect(() => {
    if (!props.registerCardCloseActions) return;
    props.registerCardCloseActions({
      isDirty: () => dirtyRef.current,
      saveAndClose: async () => {
        if (!(await saveAllAndClose())) throw new Error('сохранение не удалось — панель оставлена открытой');
      },
      reset: async () => {
        dirtyRef.current = false;
        cancelPendingDraftSave();
        await clearDraft();
        draftRestoredRef.current = false;
        await loadEmployee();
        await loadAccountPerms();
      },
      closeWithoutSave: () => {
        cancelPendingDraftSave();
        dirtyRef.current = false;
        void clearDraft();
      },
      keepDraft: async () => {
        cancelPendingDraftSave();
        if (props.canEdit) await saveDraftNow(currentDraftSnapshot());
        dirtyRef.current = false;
      },
      copyToNew: async () => {
        const r = await window.matrica.employees.create();
        if (!r?.ok || !r?.id) return;
        const full = buildFullName(lastName, firstName, middleName);
        // ФИО первым: карточка материализуется на первом успешном атрибуте, и гейт
        // дублей (если такой сотрудник уже есть) остановит запись ДО её появления.
        if (full) {
          const nameWrite = await window.matrica.employees.setAttr(r.id, 'full_name', full);
          if (!nameWrite.ok) {
            setStatus(`Ошибка: ${nameWrite.error ?? 'unknown'}`);
            return;
          }
        }
        if (lastName.trim()) await window.matrica.employees.setAttr(r.id, 'last_name', lastName.trim());
        if (firstName.trim()) await window.matrica.employees.setAttr(r.id, 'first_name', firstName.trim());
        if (middleName.trim()) await window.matrica.employees.setAttr(r.id, 'middle_name', middleName.trim());
        if (position.trim()) await window.matrica.employees.setAttr(r.id, 'role', position.trim());
        if (personnelNumber.trim()) await window.matrica.employees.setAttr(r.id, 'personnel_number', personnelNumber.trim());
        if (departmentId) await window.matrica.employees.setAttr(r.id, 'department_id', departmentId);
        if (workshopId) await window.matrica.employees.setAttr(r.id, 'workshop_id', workshopId);
        dirtyRef.current = false;
      },
    });
    return () => {
      props.registerCardCloseActions?.(null);
    };
    // Даты/статус/переводы/вложения в deps: keepDraft/saveAndClose снимают снимок из
    // замыкания — без них зарегистрированные actions видели бы устаревшие значения.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deps enumerate the state the registered actions must capture; the props object and the helper functions (saveAllAndClose, clearDraft, saveDraftNow, ...) are recreated each render, and listing them would re-register the actions on every render
  }, [lastName, firstName, middleName, position, personnelNumber, departmentId, workshopId, attachments, birthDate, employmentStatus, hireDate, terminationDate, transfers, props.registerCardCloseActions, customDefs, customDraftValues]);

  const computedFullName = buildFullName(lastName, firstName, middleName);
  const departmentOptions = departments;
  const departmentLabel = departmentOptions.find((d) => d.id === departmentId)?.label ?? null;
  const workshopOptions = workshops;
  const workshopLabel = workshopOptions.find((w) => w.id === workshopId)?.label ?? null;
  const standardType = useMemo(
    () => (customLinkTouched ? entityTypes.find((t) => t.code === customLinkTargetCode) ?? null : null),
    [customLinkTouched, customLinkTargetCode, entityTypes],
  );
  const recommendedType = useMemo(
    () => entityTypes.find((t) => t.code === recommendedLinkCode) ?? null,
    [entityTypes, recommendedLinkCode],
  );
  const linkTypeOptions = useMemo(
    () => buildLinkTypeOptions(entityTypes, standardType?.code ?? null, recommendedType?.code ?? null),
    [entityTypes, standardType?.code, recommendedType?.code],
  );

  const mainFields = orderFieldsByDefs(
    [
      {
        code: 'last_name',
        defaultOrder: 10,
        label: 'Фамилия',
        value: lastName,
        render: (
          <Input
            value={lastName}
            onChange={(e) => {
              dirtyRef.current = true;
              setLastName(e.target.value);
            }}
            disabled={!props.canEdit}
            placeholder="Фамилия"
          />
        ),
      },
      {
        code: 'first_name',
        defaultOrder: 20,
        label: 'Имя',
        value: firstName,
        render: (
          <Input
            value={firstName}
            onChange={(e) => {
              dirtyRef.current = true;
              setFirstName(e.target.value);
            }}
            disabled={!props.canEdit}
            placeholder="Имя"
          />
        ),
      },
      {
        code: 'middle_name',
        defaultOrder: 30,
        label: 'Отчество',
        value: middleName,
        render: (
          <Input
            value={middleName}
            onChange={(e) => {
              dirtyRef.current = true;
              setMiddleName(e.target.value);
            }}
            disabled={!props.canEdit}
            placeholder="Отчество"
          />
        ),
      },
      {
        code: 'personnel_number',
        defaultOrder: 40,
        label: 'Табельный номер',
        value: personnelNumber,
        render: (
          <Input
            value={personnelNumber}
            onChange={(e) => {
              dirtyRef.current = true;
              setPersonnelNumber(e.target.value);
            }}
            disabled={!props.canEdit}
            placeholder="Табельный номер"
          />
        ),
      },
      {
        code: 'birth_date',
        defaultOrder: 50,
        label: 'Дата рождения',
        value: birthDate || '',
        render: (
          <Input
            type="date"
            value={birthDate}
            onChange={(e) => {
              dirtyRef.current = true;
              setBirthDate(e.target.value);
            }}
            disabled={!props.canEdit}
          />
        ),
      },
      {
        code: 'role',
        defaultOrder: 60,
        label: 'Должность',
        value: position,
        render: (
          <SearchSelectWithCreate
            value={
              (
                (positionOptions.some((opt) => normalizeForMatch(opt.label) === normalizeForMatch(position))
                  ? positionOptions
                  : position.trim()
                    ? [...positionOptions, { id: `__legacy__:${position}`, label: position }]
                    : positionOptions
                ).find((opt) => normalizeForMatch(opt.label) === normalizeForMatch(position))?.id ?? null
              )
            }
            options={
              positionOptions.some((opt) => normalizeForMatch(opt.label) === normalizeForMatch(position))
                ? positionOptions
                : position.trim()
                  ? [...positionOptions, { id: `__legacy__:${position}`, label: position }]
                  : positionOptions
            }
            onChange={(next) => {
              dirtyRef.current = true;
              const optionList = positionOptions.some((opt) => normalizeForMatch(opt.label) === normalizeForMatch(position))
                ? positionOptions
                : position.trim()
                  ? [...positionOptions, { id: `__legacy__:${position}`, label: position }]
                  : positionOptions;
              const label = optionList.find((opt) => opt.id === next)?.label ?? (next ? position : '');
              setPosition(label);
            }}
            onCreate={createPosition}
            canCreate={canEditPosition}
            createLabel="Новая должность"
            disabled={!canEditPosition}
            placeholder="Должность"
          />
        ),
      },
      {
        code: 'employment_status',
        defaultOrder: 70,
        label: 'Статус',
        value: employmentStatus === 'fired' ? 'уволен' : 'работает',
        render: (
          <select
            value={employmentStatus}
            onChange={(e) => {
              const next = e.target.value === 'fired' ? 'fired' : 'working';
              dirtyRef.current = true;
              setEmploymentStatus(next);
            }}
            disabled={!props.canEdit}
            style={{ padding: '8px 10px', borderRadius: 0, border: '1px solid var(--border)' }}
          >
            <option value="working">работает</option>
            <option value="fired">уволен</option>
          </select>
        ),
      },
      {
        code: 'hire_date',
        defaultOrder: 80,
        label: 'Дата приема',
        value: hireDate || '',
        render: (
          <Input
            type="date"
            value={hireDate}
            onChange={(e) => {
              dirtyRef.current = true;
              setHireDate(e.target.value);
            }}
            disabled={!props.canEdit}
          />
        ),
      },
      {
        code: 'termination_date',
        defaultOrder: 90,
        label: 'Дата увольнения',
        value: terminationDate || '',
        render: (
          <Input
            type="date"
            value={terminationDate}
            onChange={(e) => {
              dirtyRef.current = true;
              setTerminationDate(e.target.value);
            }}
            disabled={!props.canEdit}
          />
        ),
      },
      {
        code: 'department_id',
        defaultOrder: 100,
        label: 'Подразделение',
        value: departmentLabel || '',
        render: (
          <EntityReferenceField
            target="department"
            targetLabel="Подразделение"
            value={departmentId}
            options={departmentOptions}
            disabled={!props.canEdit}
            placeholder={departmentsStatus || 'Выберите подразделение'}
            canCreate={props.canEdit}
            createLabel="Новое подразделение"
            onChange={(next) => {
              dirtyRef.current = true;
              setDepartmentId(next);
            }}
            onCreate={async (label) => {
              const id = await createDepartment(label);
              if (!id) return null;
              dirtyRef.current = true;
              setDepartmentId(id);
              return id;
            }}
            onQuickCreate={async (request) => {
              const result = await quickCreateEntity(request);
              if (result) await loadDepartments();
              return result;
            }}
          />
        ),
      },
      {
        code: 'workshop_id',
        defaultOrder: 105,
        label: 'Цех',
        value: workshopLabel || '',
        render: (
          <EntityReferenceField
            target="workshop"
            targetLabel="Цех"
            value={workshopId}
            options={workshopOptions}
            disabled={!props.canEdit}
            placeholder={workshopsStatus || 'Выберите цех'}
            canCreate={false}
            createLabel="Новый цех"
            onChange={(next) => {
              dirtyRef.current = true;
              setWorkshopId(next);
            }}
            onCreate={async () => null}
          />
        ),
      },
    ],
    employeeDefs as unknown as AttributeDefRow[],
  );

  function printEmployeeCard() {
    const attrs = employee?.attributes ?? {};
    const mainRows: Array<[string, string]> = mainFields.map((f) => [f.label, String(f.value ?? '')]);
    const transfersHtml =
      transfers.length === 0
        ? '<div class="muted">Нет данных</div>'
        : `<ul>${transfers
            .map((t) => {
              const dt = t.date ? formatMoscowDate(t.date) : '';
              return `<li>${escapeHtml(dt)}: ${escapeHtml(String(t.kind ?? ''))} — ${escapeHtml(String(t.value ?? ''))}</li>`;
            })
            .join('')}</ul>`;
    const extraRows = orderFieldsByDefs(customDefs, employeeDefs as unknown as AttributeDefRow[]).map((d) => [
      d.name || d.code,
      formatValue((attrs as any)[d.code]),
    ]);

    openPrintPreview({
      title: 'Карточка сотрудника',
      ...(computedFullName ? { subtitle: `Сотрудник: ${computedFullName}` } : {}),
      sections: [
        { id: 'main', title: 'Основное', html: keyValueTable(mainRows) },
        { id: 'transfers', title: 'Кадровые перемещения', html: transfersHtml },
        {
          id: 'extra',
          title: 'Дополнительные поля',
          html: extraRows.length > 0 ? keyValueTable(extraRows as Array<[string, string]>) : '<div class="muted">Нет данных</div>',
        },
        { id: 'files', title: 'Вложения', html: fileListHtml(attachments) },
      ],
    });
  }

  const headerTitle = computedFullName ? `Сотрудник: ${computedFullName}` : 'Карточка сотрудника';

  return (
    <EntityCardShell
      title={headerTitle}
      layout="two-column"
      contentMaxWidth={1280}
      cardActions={
        <CardActionBar
          canEdit={canEditPosition}
          // Нейросеть в разделе (промт КАРМАНА #176, разрез 4): кнопка в шапке карточки,
          // рядом с прочими действиями карточки.
          extraActionsCenter={<AiSectionButton section="employees" />}
          extraActionsLeft={
            props.onOpenPpeCard ? (
              <Button
                variant="outline"
                onClick={() => {
                  if (!ppeEmployeeId) {
                    setStatus(
                      ppeEmployeeMissing
                        ? 'Сотрудника нет в зеркале СИЗ (импорт ЗУП) — карточка СИЗ у него не заведена'
                        : 'Карточка СИЗ не найдена по табельному номеру',
                    );
                    return;
                  }
                  props.onOpenPpeCard?.(ppeEmployeeId);
                }}
                disabled={!ppeEmployeeId}
              >
                Карточка СИЗ
              </Button>
            ) : undefined
          }
          deleteConfirmDetail={
            meRole === 'superadmin'
              ? `Будет удалён сотрудник «${computedFullName || props.employeeId}». Это действие нельзя отменить.`
              : `Будет отправлен запрос на удаление сотрудника «${computedFullName || props.employeeId}».`
          }
          actions={buildCardActions({
            kind: 'employee',
            canEdit: canEditPosition,
            handlers: {
              copy_to_new: props.canEdit
                  ? async () => {
                      const r = await window.matrica.employees.create();
                      if (!r?.ok || !r?.id) return;
                      const full = buildFullName(lastName, firstName, middleName);
                      // ФИО первым: карточка материализуется на первом успешном атрибуте, и
                      // гейт дублей остановит запись ДО её появления.
                      if (full) {
                        const nameWrite = await window.matrica.employees.setAttr(r.id, 'full_name', full);
                        if (!nameWrite.ok) {
                          setStatus(`Ошибка: ${nameWrite.error ?? 'unknown'}`);
                          return;
                        }
                      }
                      if (lastName.trim()) await window.matrica.employees.setAttr(r.id, 'last_name', lastName.trim());
                      if (firstName.trim()) await window.matrica.employees.setAttr(r.id, 'first_name', firstName.trim());
                      if (middleName.trim()) await window.matrica.employees.setAttr(r.id, 'middle_name', middleName.trim());
                      if (position.trim()) await window.matrica.employees.setAttr(r.id, 'role', position.trim());
                      if (personnelNumber.trim()) await window.matrica.employees.setAttr(r.id, 'personnel_number', personnelNumber.trim());
                      if (departmentId) await window.matrica.employees.setAttr(r.id, 'department_id', departmentId);
                      dirtyRef.current = false;
                    }
                  : undefined,
              save: canEditPosition
                  ? () => void saveAllAndClose().catch(() => undefined)
                  : undefined,
              save_and_close: canEditPosition
                  ? () => void saveAllAndClose().then((ok) => { if (ok) props.onClose(); }).catch(() => undefined)
                  : undefined,
              save_as_draft: props.canEdit
                  ? () => {
                      void (async () => {
                        // Явная парковка в черновик: без записи в EAV; отменяем отложенный
                        // автосейв, чтобы он не перештамповал kind обратно в recovery.
                        cancelPendingDraftSave();
                        const ok = await saveDraftNow(currentDraftSnapshot(), 'explicit');
                        if (!ok) {
                          setStatus('Ошибка: не удалось сохранить черновик');
                          return;
                        }
                        dirtyRef.current = false;
                        props.onClose();
                      })();
                    }
                  : undefined,
              reset: props.canEdit
                  ? () =>
                      void (async () => {
                        dirtyRef.current = false;
                        cancelPendingDraftSave();
                        await clearDraft();
                        draftRestoredRef.current = false;
                        await loadEmployee();
                        await loadAccountPerms();
                      })()
                  : undefined,
              delete: props.canEdit ? () => void handleDelete() : undefined,
              close: props.requestClose ? () => props.requestClose?.() : undefined,
            },
          })}
        />
      }
      actions={
        <RowActions>
          <Button variant="ghost" tone="info" onClick={printEmployeeCard}>
            Распечатать
          </Button>
        </RowActions>
      }
      status={departmentLabel ? <span style={{ color: 'var(--subtle)' }}>{departmentLabel}</span> : null}
    >
      {/* Карточка шла одним полотном; разложена по вкладкам. Панели НЕ размонтируются
          (hidden) — сохранение при закрытии и черновики читают их state. */}
      <CardTabs tabs={EMPLOYEE_CARD_TABS} active={activeTab} onChange={setActiveTab} />
      <div data-card-tab="main" hidden={activeTab !== 'main'} className="entity-card-span-full">
      <SectionCard style={{ padding: 12 }}>
      <DraggableFieldList
        items={mainFields}
        getKey={(f) => f.code}
        canDrag={props.canEdit}
        onReorder={(next) => {
          if (!employeeTypeId) return;
          void persistFieldOrder(
            next.map((f) => f.code),
            employeeDefs as unknown as AttributeDefRow[],
            { entityTypeId: employeeTypeId },
          ).then(() => setEmployeeDefs([...employeeDefs]));
        }}
        renderItem={(field, itemProps, _dragHandleProps, state) => (
          <div
            {...itemProps}
            className="card-row"
            style={{
              display: 'grid',
              gridTemplateColumns: '220px 1fr',
              gap: 8,
              alignItems: 'center',
              maxWidth: 820,
              padding: '4px 6px',
              border: state.isOver ? '1px dashed var(--input-border-focus)' : '1px solid var(--card-row-border)',
              background: state.isDragging ? 'var(--card-row-drag-bg)' : undefined,
            }}
          >
            <div style={{ color: 'var(--subtle)' }}>{field.label}</div>
            {field.render}
          </div>
        )}
      />
      </SectionCard>

      </div>
      <div data-card-tab="transfers" hidden={activeTab !== 'transfers'} className="entity-card-span-full">
      <SectionCard title="Переводы" style={{ border: '1px solid var(--border)' }}>
        {/* Граница списка: перетаскивание считает строки ТОЛЬКО этого списка. */}
        <div style={{ marginTop: 10, display: 'grid', gap: 8 }} ref={transfersReorder.scopeRef}>
          {transfers.length === 0 && <div style={{ color: 'var(--subtle)' }}>Переводов нет</div>}
          {transfers.map((t, idx) => (
            <div
              key={t.id}
              // Маркер строки для кита перестановки (промт КАРМАНА #67).
              data-list-row="true"
              data-list-row-key={transfersReorder.keys[idx] ?? ''}
              style={{
                display: 'grid',
                gridTemplateColumns: props.canEdit ? 'repeat(auto-fit, minmax(min(160px, 100%), 1fr)) auto' : 'repeat(auto-fit, minmax(min(160px, 100%), 1fr))',
                gap: 8,
                alignItems: 'center',
                ...transfersReorder.rowStyle(transfersReorder.keys[idx] ?? ''),
              }}
              onDragOver={transfersReorder.onDragOver}
              onDrop={transfersReorder.onDrop}
            >
              <div style={{ color: 'var(--text)' }}>{t.kind === 'department' ? 'Подразделение' : 'Должность'}</div>
              <div style={{ color: 'var(--subtle)' }}>{t.date ? formatMoscowDate(t.date) : '—'}</div>
              <div style={{ color: 'var(--text)' }}>{t.value || '—'}</div>
              {props.canEdit ? (
                <div style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                  <ListReorderHandle
                    {...transfersReorder.handleProps(transfersReorder.keys[idx] ?? '', {
                      label: `перевод ${idx + 1}`,
                    })}
                  />
                  <Button
                    variant="ghost"
                    onClick={() => {
                      void (async () => {
                        if (!props.canEdit) return;
                        const kindRu = t.kind === 'department' ? 'подразделение' : 'должность';
                        const ok = await confirm({
                          detail: `Будет удалена запись о переводе (${kindRu}) от ${t.date ? formatMoscowDate(t.date) : '—'}: «${t.value || '—'}».`,
                        });
                        if (!ok) return;
                        const next = transfers.filter((x) => x.id !== t.id);
                        dirtyRef.current = true;
                        setTransfers(next);
                      })();
                    }}
                    disabled={!props.canEdit}
                  >
                    Удалить
                  </Button>
                </div>
              ) : null}
            </div>
          ))}
        </div>
        <div style={{ marginTop: 12, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(180px, 100%), 1fr))', gap: 8, alignItems: 'center' }}>
          <select
            value={transferKind}
            onChange={(e) => setTransferKind(e.target.value)}
            disabled={!props.canEdit}
            style={{ padding: '8px 10px', borderRadius: 0, border: '1px solid var(--border)' }}
          >
            <option value="position">Перевод на должность</option>
            <option value="department">Перевод в подразделение</option>
          </select>
          <Input type="date" value={transferDate} onChange={(e) => setTransferDate(e.target.value)} disabled={!props.canEdit} />
          <Input value={transferValue} onChange={(e) => setTransferValue(e.target.value)} placeholder="Описание / новое значение" disabled={!props.canEdit} />
          <Button
            onClick={async () => {
              if (!props.canEdit) return;
              const value = transferValue.trim();
              const date = fromInputDateValue(transferDate);
              if (!value || !date) {
                setStatus('Заполните дату и описание перевода.');
                return;
              }
              const next = [
                ...transfers,
                { id: String(Date.now()), kind: transferKind, date, value },
              ];
              dirtyRef.current = true;
              setTransfers(next);
              setTransferValue('');
              setTransferDate('');
            }}
            disabled={!props.canEdit}
          >
            Добавить
          </Button>
        </div>
      </SectionCard>

      </div>
      <div data-card-tab="files" hidden={activeTab !== 'files'} className="entity-card-span-full">
      <div className="entity-card-span-full">
        <AttachmentsPanel
          title="Вложения сотрудника"
          value={attachments}
          canView={props.canViewFiles}
          // Право редактирования — часть гейта: у оператора без него карточка НЕ пишет
          // вложения при закрытии (saveAllAndClose их пропускает), а кнопки добавления
          // были видны — оператор получал «Успешно» и терял файл при закрытии.
          canUpload={props.canUploadFiles && props.canEdit}
          // Путь записи объявлен явно: вложения уходят в базу снимком при закрытии
          // карточки, а не сразу, — панель говорит об этом оператору.
          writeMode="onClose"
          scope={{ ownerType: 'employee', ownerId: props.employeeId, category: 'attachments' }}
          onChange={async (next) => {
            // Без права редактирования вложение не сохранится — говорим это ДО закрытия
            // карточки и не присоединяем файл: тишина здесь стоила оператору файла.
            if (!props.canEdit) {
              return {
                ok: false as const,
                error: 'нет права редактирования карточки — вложение не присоединено и при закрытии не сохранится',
              };
            }
            dirtyRef.current = true;
            setAttachments(next);
            return { ok: true as const, persisted: false };
          }}
        />
      </div>

      </div>
      <div data-card-tab="extra" hidden={activeTab !== 'extra'} className="entity-card-span-full">
      <SectionCard
        className="entity-card-span-full"
        title="Дополнительные поля"
        style={{ border: '1px solid var(--border)' }}
        actions={undefined}
      >

        <div style={{ marginTop: 10 }}>
          {customDefs.length === 0 ? (
            <div style={{ color: 'var(--subtle)' }}>(доп. полей нет)</div>
          ) : (
            <DraggableFieldList
              items={orderFieldsByDefs(customDefs, employeeDefs as unknown as AttributeDefRow[])}
              getKey={(def) => def.id}
              canDrag={props.canEdit}
              onReorder={(next) => {
                if (!employeeTypeId) return;
                void persistFieldOrder(
                  next.map((d) => d.code),
                  employeeDefs as unknown as AttributeDefRow[],
                  { entityTypeId: employeeTypeId, startAt: 300 },
                ).then(() => setEmployeeDefs([...employeeDefs]));
              }}
              renderItem={(def, itemProps, _dragHandleProps, state) => (
                <div
                  {...itemProps}
                  className="card-row"
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '200px 1fr',
                    gap: 8,
                    alignItems: 'center',
                    maxWidth: 820,
                    padding: '4px 6px',
                    border: state.isOver ? '1px dashed var(--input-border-focus)' : '1px solid var(--card-row-border)',
                    background: state.isDragging ? 'var(--card-row-drag-bg)' : undefined,
                  }}
                >
                  <div style={{ color: 'var(--subtle)' }}>{def.name}</div>
                  {renderCustomField(def)}
                </div>
              )}
            />
          )}
        </div>

        {props.canEdit && (
          <div style={{ marginTop: 12, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
            <div style={{ fontSize: 12, color: 'var(--subtle)', marginBottom: 6 }}>Добавить поле</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 180px 200px 140px', gap: 8, alignItems: 'center' }}>
              <Input value={customName} onChange={(e) => setCustomName(e.target.value)} placeholder="Название поля" />
              <select
                value={customDataType}
                onChange={(e) => setCustomDataType(e.target.value)}
                style={{ padding: '8px 10px', borderRadius: 0, border: '1px solid var(--border)' }}
              >
                <option value="text">Текст</option>
                <option value="number">Число</option>
                <option value="boolean">Да/нет</option>
                <option value="date">Дата</option>
                <option value="json">JSON</option>
                <option value="link">Ссылка на справочник</option>
              </select>
              {customDataType === 'link' ? (
                <div style={{ display: 'grid', gap: 6 }}>
                  <select
                    value={customLinkTargetCode}
                    onChange={(e) => {
                      setCustomLinkTargetCode(e.target.value);
                      setCustomLinkTouched(true);
                    }}
                    style={{ padding: '8px 10px', borderRadius: 0, border: '1px solid var(--border)' }}
                  >
                    <option value="">выберите справочник…</option>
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
                        setCustomLinkTouched(false);
                        if (recommendedLinkCode) setCustomLinkTargetCode(recommendedLinkCode);
                      }}
                      disabled={!recommendedLinkCode}
                    >
                      Сбросить к рекомендуемому
                    </Button>
                    {!recommendedLinkCode && <span style={{ color: 'var(--subtle)', fontSize: 12 }}>Нет рекомендации</span>}
                  </div>
                  {(standardType || recommendedType) && (
                    <div style={{ color: 'var(--subtle)', fontSize: 12 }}>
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
              ) : (
                <div style={{ color: 'var(--subtle)', fontSize: 12 }}>Тип данных</div>
              )}
              <Button onClick={async () => void createCustomField()} disabled={!customName.trim()}>
                Добавить
              </Button>
            </div>
            {customStatus && <div style={{ marginTop: 8, color: customStatus.startsWith('Ошибка') ? 'var(--danger)' : 'var(--subtle)' }}>{customStatus}</div>}
          </div>
        )}
      </SectionCard>

      </div>
      <div data-card-tab="access" hidden={activeTab !== 'access'} className="entity-card-span-full">
      <div style={{ marginTop: 18, border: '1px solid var(--border)', borderRadius: 0, padding: 12 }}>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <strong>Пользователи и права доступа</strong>
          <span style={{ flex: 1 }} />
        </div>

          {accountState === 'account' && accountUser ? (
            <div style={{ marginTop: 10, display: 'grid', gap: 10 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '140px 1fr 140px', gap: 10, alignItems: 'center' }}>
                <div style={{ color: 'var(--subtle)', fontSize: 12 }}>Логин</div>
                <Input value={accountLogin} onChange={(e) => setAccountLogin(e.target.value)} placeholder="логин" disabled={!canEditLoginPassword} />
                <Button
                  variant="ghost"
                  onClick={async () => {
                    const next = accountLogin.trim().toLowerCase();
                    if (!next) return;
                    setAccountStatus('Сохранение...');
                    const r = await window.matrica.admin.users.update(props.employeeId, { login: next });
                    setAccountStatus(r.ok ? 'Логин обновлён' : `Ошибка: ${r.error ?? 'unknown'}`);
                    await loadAccountPerms();
                  }}
                  disabled={!canEditLoginPassword || !accountLogin.trim()}
                >
                  Сохранить
                </Button>
              </div>

              <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center', color: 'var(--text)', fontSize: 14 }}>
                  Роль
                  <select
                    value={accountRole}
                    onChange={async (e) => {
                      const nextRole = e.target.value;
                      setAccountStatus('Обновление роли...');
                      const r = await window.matrica.admin.users.update(props.employeeId, { role: nextRole });
                      setAccountStatus(r.ok ? 'Роль обновлена' : `Ошибка: ${r.error ?? 'unknown'}`);
                      await loadAccountPerms();
                    }}
                    disabled={!canEditRole}
                    style={{ padding: '8px 10px', borderRadius: 0, border: '1px solid var(--border)' }}
                  >
                    {accountRole !== 'superadmin' && !assignableRoleOptions.some((m) => m.key === accountRole) && (
                      <option value={accountRole} disabled>
                        {accountRole ? systemRoleTitleRu(accountRole) : '(роль не задана)'}
                      </option>
                    )}
                    {assignableRoleOptions.map((m) => (
                      <option key={m.key} value={m.key} disabled={roleOptionDisabled(m.key)}>
                        {m.titleRu}
                      </option>
                    ))}
                    <option value="superadmin" disabled>
                      {systemRoleTitleRu('superadmin')}
                    </option>
                  </select>
                </label>

                <label style={{ display: 'flex', gap: 8, alignItems: 'center', color: 'var(--text)', fontSize: 14 }}>
                  <input
                    type="checkbox"
                    checked={accountActive}
                    onChange={async (e) => {
                      if (!canToggleAccess) return;
                      const next = e.target.checked;
                      setAccountStatus('Обновление активности...');
                      const r = await window.matrica.admin.users.update(props.employeeId, { accessEnabled: next });
                      setAccountStatus(r.ok ? 'Активность обновлена' : `Ошибка: ${r.error ?? 'unknown'}`);
                      await loadAccountPerms();
                      if (r.ok) props.onAccessChanged?.();
                    }}
                    disabled={!canToggleAccess}
                  />
                  доступ к программе
                </label>
              </div>

              <SectionAccessMirror
                employeeId={props.employeeId}
                membership={replicaMembership ?? parseSectionMembership((employee?.attributes ?? {})[SECTION_ACCESS_ATTR])}
                // Роль — из СЕРВЕРА (`permissions-view` → `normalizeRole`), а не из
                // EAV-атрибута `system_role`: после cutover 0103 зеркальные триггеры
                // снесены, и EAV-роль заморожена — у администратора она показывала
                // «Наблюдатель» (владелец 23.11.2026). Пустая роль = «не знаем»:
                // предупреждение о разделе тогда просто не показывается.
                employeeRole={accountUser?.role ?? ''}
                canEdit={meRole === 'superadmin'}
                onSaved={() => {
                  // Зеркало сохранило свой раздел само: форму трогаем только когда она чистая,
                  // иначе ресид затёр бы несохранённые правки; права обновляем всегда.
                  void loadAccountPerms();
                  if (dirtyRef.current) return;
                  void loadEmployee();
                }}
              />

              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <Input
                  value={accountPassword}
                  onChange={(e) => setAccountPassword(e.target.value)}
                  placeholder="новый пароль"
                  disabled={!canEditLoginPassword}
                />
                <Button
                  variant="ghost"
                  onClick={async () => {
                    if (!accountPassword.trim()) return;
                    setAccountStatus('Смена пароля...');
                    const r = await window.matrica.admin.users.update(props.employeeId, { password: accountPassword });
                    setAccountStatus(r.ok ? 'Пароль обновлён' : `Ошибка: ${r.error ?? 'unknown'}`);
                    setAccountPassword('');
                  }}
                  disabled={!canEditLoginPassword}
                >
                  Сменить пароль
                </Button>
              </div>
            </div>
          ) : accountState === 'error' ? (
            <div style={{ marginTop: 10, display: 'grid', gap: 8 }}>
              <div style={{ color: 'var(--danger)' }}>{accountStatus}</div>
              <div style={{ color: 'var(--subtle)', fontSize: 12 }}>
                Состояние учётной записи неизвестно — пока сервер не ответил, создавать её нельзя:
                учётная запись может уже существовать. Обновите и попробуйте снова.
              </div>
              <div>
                <Button variant="ghost" onClick={() => void loadAccountPerms()}>
                  Обновить
                </Button>
              </div>
            </div>
          ) : accountState === 'loading' ? (
            <div style={{ marginTop: 10, color: 'var(--subtle)' }}>Проверяем учётную запись…</div>
          ) : (
            <div style={{ marginTop: 10, display: 'grid', gap: 10 }}>
              <div style={{ color: 'var(--subtle)' }}>Учётной записи нет.</div>
              <div style={{ display: 'grid', gridTemplateColumns: '140px 1fr', gap: 10, alignItems: 'center' }}>
                <div style={{ color: 'var(--subtle)' }}>Логин</div>
                <Input value={createLogin} onChange={(e) => setCreateLogin(e.target.value)} placeholder="логин" disabled={!canEditLoginPassword} />
                <div style={{ color: 'var(--subtle)' }}>Пароль</div>
                <Input
                  type="password"
                  value={createPassword}
                  onChange={(e) => setCreatePassword(e.target.value)}
                  placeholder="пароль"
                  disabled={!canEditLoginPassword}
                />
                <div style={{ color: 'var(--subtle)' }}>Роль</div>
                <select
                  value={createRole}
                  onChange={(e) => setCreateRole(e.target.value)}
                  style={{ padding: '8px 10px', borderRadius: 0, border: '1px solid var(--border)' }}
                  disabled={!canEditRole}
                >
                  {assignableRoleOptions.map((m) => (
                    <option key={m.key} value={m.key} disabled={roleOptionDisabled(m.key)}>
                      {m.titleRu}
                    </option>
                  ))}
                </select>
                <div style={{ color: 'var(--subtle)' }}>Активность</div>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input type="checkbox" checked={createActive} onChange={(e) => setCreateActive(e.target.checked)} disabled={!canToggleAccess} />
                  доступ к программе
                </label>
              </div>
              <div>
                <Button
                  onClick={async () => {
                    const login = createLogin.trim().toLowerCase();
                    const password = createPassword.trim();
                    if (!login || !password) {
                      setAccountStatus('Заполните логин и пароль.');
                      return;
                    }
                    setAccountStatus('Создание учётной записи...');
                    const r = await window.matrica.admin.users.create({
                      employeeId: props.employeeId,
                      login,
                      password,
                      role: createRole,
                      accessEnabled: createActive,
                    });
                    setAccountStatus(r.ok ? 'Учётная запись создана' : `Ошибка: ${r.error ?? 'unknown'}`);
                    if (r.ok) {
                      setCreateLogin('');
                      setCreatePassword('');
                      await loadAccountPerms();
                      props.onAccessChanged?.();
                    }
                  }}
                  disabled={!canEditLoginPassword}
                >
                  Создать учётную запись
                </Button>
              </div>
            </div>
          )}

          {accountPerms && (
            <div style={{ marginTop: 14, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                <strong>Права</strong>
                <span style={{ flex: 1 }} />
              </div>

              <div style={{ marginTop: 10, display: 'flex', gap: 10, alignItems: 'center' }}>
                <Input value={permQuery} onChange={(e) => setPermQuery(e.target.value)} placeholder="Поиск прав…" />
                <div style={{ color: 'var(--subtle)', fontSize: 12, whiteSpace: 'nowrap' }}>
                  Пользователь:{' '}
                  <span style={{ fontWeight: 800, color: 'var(--text)' }}>{accountPerms.user.username}</span> ({accountPerms.user.role})
                </div>
              </div>

              <div style={{ marginTop: 12, border: '1px solid var(--border)', borderRadius: 0, overflow: 'hidden' }}>
                <div style={{ maxHeight: 520, overflowY: 'auto', padding: 12 }}>
                  {Object.entries(
                    (accountPerms.allCodes ?? [])
                      .slice()
                      .sort((a, b) => (permGroupRu(a) + permTitleRu(a)).localeCompare(permGroupRu(b) + permTitleRu(b), 'ru'))
                      .reduce((acc: Record<string, string[]>, code: string) => {
                        const q = permQuery.trim().toLowerCase();
                        const hay = `${permGroupRu(code)} ${permTitleRu(code)} ${code}`.toLowerCase();
                        if (q && !hay.includes(q)) return acc;
                        const g = permGroupRu(code);
                        if (!acc[g]) acc[g] = [];
                        acc[g].push(code);
                        return acc;
                      }, {}),
                  ).map(([group, codes]) => (
                    <div key={group} style={{ marginBottom: 14 }}>
                      <div style={{ fontWeight: 900, color: 'var(--text)', marginBottom: 8 }}>{group}</div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 8 }}>
                        {codes.map((code) => {
                          const effective = accountPerms.effective?.[code] === true;
                          const override = code in (accountPerms.overrides ?? {}) ? accountPerms.overrides[code] : null;
                          const adminOnly = permAdminOnly(code);
                          const selectedRole = String(accountPerms.user.role ?? '').toLowerCase();
                          const selectedIsAdmin = selectedRole === 'admin' || selectedRole === 'superadmin';
                          const disabled = adminOnly && !selectedIsAdmin;
                          const locked = disabled || !canEditPermissions;

                          return (
                            <div
                              key={code}
                              style={{
                                display: 'grid',
                                gridTemplateColumns: '1fr 140px',
                                gap: 10,
                                alignItems: 'center',
                                border: '1px solid var(--border)',
                                borderRadius: 0,
                                padding: 10,
                                background: locked ? 'var(--surface-2)' : 'var(--surface)',
                              }}
                            >
                              <div>
                                <div style={{ fontWeight: 800, color: 'var(--text)', lineHeight: 1.2 }}>
                                  {permTitleRu(code)}
                                  {adminOnly && (
                                    <span style={{ marginLeft: 8, fontSize: 12, color: 'var(--danger)', fontWeight: 800 }}>
                                      только admin
                                    </span>
                                  )}
                                  {override !== null && (
                                    <span style={{ marginLeft: 8, fontSize: 12, color: 'var(--subtle)' }}>(настроено вручную)</span>
                                  )}
                                </div>
                                <div style={{ marginTop: 2, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12, color: 'var(--subtle)' }}>
                                  {code}
                                </div>
                              </div>

                              <label style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'flex-end' }}>
                                <input
                                  type="checkbox"
                                  checked={effective}
                                  disabled={locked}
                                  onChange={async (e) => {
                                    if (locked) return;
                                    const next = e.target.checked;
                                    setAccountStatus('Сохранение права...');
                                    const r = await window.matrica.admin.users.permissionsSet(props.employeeId, { [code]: next });
                                    setAccountStatus(r.ok ? 'Сохранено' : `Ошибка: ${r.error ?? 'unknown'}`);
                                    await loadAccountPerms();
                                  }}
                                />
                                <span style={{ fontSize: 12, color: 'var(--subtle)' }}>{effective ? 'вкл' : 'выкл'}</span>
                              </label>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}

                  {accountPerms.allCodes.length === 0 && <div style={{ color: 'var(--subtle)' }}>(права не загружены)</div>}
                </div>
              </div>
            </div>
          )}

          {accountStatus && <div style={{ marginTop: 10, color: accountStatus.startsWith('Ошибка') ? 'var(--danger)' : 'var(--subtle)' }}>{accountStatus}</div>}
        </div>
      </div>
      {status && <div style={{ marginTop: 10, color: status.startsWith('Ошибка') ? 'var(--danger)' : 'var(--subtle)' }}>{status}</div>}
    </EntityCardShell>
  );
}

/**
 * Зеркало «доступа по разделам» в карточке пользователя (Ф1): тот же EAV-атрибут
 * `section_access`, что правит страница «Доступы по разделам» — источник один,
 * изменения видны с обеих сторон. Правка — только суперадмин (как и страница).
 */
function SectionAccessMirror(props: {
  employeeId: string;
  membership: Partial<Record<string, 'viewer' | 'editor'>>;
  employeeRole: string;
  canEdit: boolean;
  onSaved: () => void;
}) {
  const { confirm } = useConfirm();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function setLevel(sectionId: string, level: '' | 'viewer' | 'editor') {
    // Нестандартная семантика уровней («Наряды закрытые»: editor = ограниченный владелец,
    // видит ТОЛЬКО свои) — подтверждение до записи, зеркально AccessSectionsPage.
    const hint = level ? accessSectionMeta(sectionId)?.levelHintsRu?.[level] : undefined;
    if (hint && hint.includes('⚠️')) {
      const ok = await confirm({
        title: `Выдать «${accessSectionMeta(sectionId)?.titleRu ?? sectionId}» (${level === 'editor' ? 'редактор' : 'наблюдатель'})?`,
        detail: hint,
        confirmLabel: 'Выдать',
        confirmTone: 'warn',
      });
      if (!ok) return;
    }
    // При снятии — предупредить о зависящих разделах (зеркально AccessSectionsPage).
    if (!level) {
      const dependents = dependentsOfSection(props.membership as SectionMembership, sectionId as AccessSection);
      if (dependents.length > 0) {
        const listRu = dependents
          .map((d) => `• «${accessSectionMeta(d.section)?.titleRu ?? d.section}» — ${d.reasonRu}`)
          .join('\n');
        const ok = await confirm({
          title: `Снять «${accessSectionMeta(sectionId)?.titleRu ?? sectionId}»?`,
          detail:
            `Этот раздел нужен другим выданным разделам пользователя:\n\n${listRu}\n\n` +
            'После снятия перечисленные разделы останутся, но поиск/подстановка этих данных в них перестанут работать. Снять всё равно?',
          confirmLabel: 'Снять всё равно',
          confirmTone: 'warn',
        });
        if (!ok) return;
      }
    }

    // При выдаче editor — сверка с ролью (сервер проверяет и раздел, и права роли).
    if (level === 'editor') {
      const roleWarn = sectionEditorRoleWarning({
        role: props.employeeRole,
        sectionId: sectionId as AccessSection,
        rolePermissions: operatorRolePermissions(props.employeeRole),
      });
      if (roleWarn) {
        const ok = await confirm({
          title: `Редактор «${accessSectionMeta(sectionId)?.titleRu ?? sectionId}»?`,
          detail: roleWarn,
          confirmLabel: 'Выдать всё равно',
          confirmTone: 'warn',
        });
        if (!ok) return;
      }
    }

    // Правки уходят по одной (дельта-дверь), поэтому копим их списком.
    const edits: Array<{ sectionId: string; level: 'viewer' | 'editor' | null }> = [{ sectionId, level: level || null }];
    const next: Record<string, 'viewer' | 'editor'> = { ...props.membership } as Record<string, 'viewer' | 'editor'>;
    if (level) next[sectionId] = level;
    else delete next[sectionId];

    // Тема H: при выдаче раздела подсказать недостающие связанные (зеркально AccessSectionsPage).
    if (level) {
      const missing = missingSectionDependencies(next as SectionMembership, sectionId as AccessSection);
      if (missing.length > 0) {
        const listRu = missing
          .map((d) => `• «${accessSectionMeta(d.section)?.titleRu ?? d.section}» (${d.level === 'editor' ? 'редактор' : 'наблюдатель'}) — ${d.reasonRu}`)
          .join('\n');
        const add = await confirm({
          title: 'Добавить связанные доступы?',
          detail:
            `Для полноценной работы с разделом «${accessSectionMeta(sectionId)?.titleRu ?? sectionId}» обычно нужны ещё:\n\n${listRu}\n\n` +
            'Добавить их сейчас? (Если такие данные заполнять не нужно — можно отказаться.)',
          confirmLabel: 'Добавить связанные',
          cancelLabel: 'Только этот раздел',
          confirmTone: 'info',
        });
        if (add) {
          for (const d of missing) {
            next[d.section] = d.level;
            edits.push({ sectionId: d.section, level: d.level });
          }
        }
      }
    }

    setSaving(true);
    setError('');
    try {
      // B3/R4a: шлём ПРАВКУ, а не весь набор (см. коммент в AccessSectionsPage —
      // база из локального EAV после cutover откатывала бы чужие правки).
      // onSaved перечитывает карточку, поэтому нормализованный ответ отдельно
      // применять не нужно.
      for (const edit of edits) {
        const r = await window.matrica.admin.users.sectionAccessSetOne(props.employeeId, edit.sectionId, edit.level);
        if (r && (r as { ok?: boolean }).ok === false) {
          setError((r as { error?: string }).error ?? 'ошибка сохранения');
          // Часть правок уже сохранена — карточку перечитываем, чтобы экран не
          // показывал состояние, которого на сервере нет.
          props.onSaved();
          return;
        }
      }
      props.onSaved();
    } finally {
      setSaving(false);
    }
  }

  const seeded = Object.keys(props.membership).length > 0;
  return (
    <div style={{ display: 'grid', gap: 6 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
        <strong style={{ fontSize: 13 }}>Доступ по разделам</strong>
        <span style={{ color: 'var(--subtle)', fontSize: 12 }}>
          {seeded ? 'не выбран = раздел скрыт' : 'не настроено — действуют текущие права роли'}
        </span>
        {error ? <span style={{ color: 'var(--danger, #dc2626)', fontSize: 12 }}>{error}</span> : null}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 6 }}>
        {ACCESS_SECTION_CATALOG.map((section) => (
          <label
            key={section.id}
            title={section.levelHintsRu ? `наблюдатель: ${section.levelHintsRu.viewer}\nредактор: ${section.levelHintsRu.editor}` : undefined}
            style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}
          >
            <select
              value={props.membership[section.id] ?? ''}
              disabled={!props.canEdit || saving}
              onChange={(e) => void setLevel(section.id, e.target.value as '' | 'viewer' | 'editor')}
              style={{ padding: '4px 6px', border: '1px solid var(--border)', minWidth: 110 }}
            >
              <option value="">— нет —</option>
              <option value="viewer">наблюдатель</option>
              <option value="editor">редактор</option>
            </select>
            {section.titleRu}
          </label>
        ))}
      </div>
    </div>
  );
}
