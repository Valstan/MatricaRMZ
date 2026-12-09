import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  EMPTY_EMPLOYEE_SIZES,
  EMPLOYEE_DEPARTMENT_ATTR_CODE,
  HUMAN_LABEL_DASH,
  addWearMonths,
  buildEmployeeLinks,
  buildPpeIssueCard,
  nextIssueDates,
  normalizeLookupCompact,
  normalizeLookupText,
  PPE_DAY_MS,
  PPE_KIND_RU,
  PPE_SIZE_ATTRIBUTE_CODES,
  ppeIssueRemainders,
  ppeSizeKindForName,
  resolveEmployeeNorms,
  type EmployeeSizes,
  type PpeEmployeeLink,
  type PpeKind,
  type PpeNextIssue,
  type PpeSizeKind,
  type PpeWearKind,
} from '@matricarmz/shared';

import { Button } from '../components/Button.js';
// Кнопка «Нейросеть» в разделе — одна на всю программу (промт КАРМАНА #176, разрез 4).
import { AiSectionButton } from '../ai/AiSectionButton.js';
import { useConfirm } from '../components/ConfirmContext.js';
import { FormField } from '../components/FormField.js';
import { FormGrid } from '../components/FormGrid.js';
import { Input } from '../components/Input.js';
import { ListCount } from '../components/ListCount.js';
import { MailSendButton } from '../components/MailSendButton.js';
import { RowNumberCell, RowNumberHeaderCell } from '../components/RowNumberCell.js';
import { SearchSelect, type SearchSelectOption } from '../components/SearchSelect.js';
import { SectionCard } from '../components/SectionCard.js';
import { useLiveDataRefresh } from '../hooks/useLiveDataRefresh.js';
import { ensureAttributeDefs, type AttributeDefRow } from '../utils/fieldOrder.js';
import { printSectionsToText } from '../utils/mailText.js';
import {
  applyPrintTemplate,
  buildPrintTemplateLayout,
  parsePrintTemplateLayout,
  PPE_PRINT_FORM_KEY,
  type PpePrintTemplateLayout,
} from '../utils/ppePrintTemplate.js';
import { escapeHtml, formatMomentLabel, openPrintPreview, type PrintSection } from '../utils/printPreview.js';
import { fromInputDateValue } from '../utils/dateUtils.js';
import { PrintFormsDialog } from '../components/PrintFormsDialog.js';
import { printPpeIssueCard } from '../utils/ppeIssueCardPrint.js';
import { buildTradeByNom, resolveTradePosition } from '../utils/ppeTradePosition.js';

type CardDto = {
  id: string;
  employeeId: string;
  openedAt: number;
  closedAt: number | null;
  norms: Array<{ normSetId: string; name: string; assignedAt: number }>;
  entries: Array<{
    id: string;
    nomenclatureId: string;
    qty: number;
    issuedAt: number;
    documentId: string | null;
    /** Возврат СИЗ (миграция 0126): дата «получил обратно», кто принял, износ. */
    returnedAt: number | null;
    returnedBy: string | null;
    wearPercent: number | null;
  }>;
};

type NormOption = { id: string; name: string; postTitle: string | null; kind?: 'workwear' | 'soap' };
type IssueLine = { nomenclatureId: string; qty: string };
type AbsenceRow = { id: string; employeeId: string; fromMs: number; toMs: number; kind: string };

/**
 * Личная карточка СИЗ по форме приложения №3 приказа Минтруда 767н.
 * Реквизиты — снимок на момент выдачи: приказ (п. 12) требует зафиксировать ФИО и
 * должность так, как они были, а карточка сотрудника может измениться задним числом.
 */
type PpeEmployeeCardDto = {
  id: string;
  employeeId: string;
  fullName: string | null;
  lastName: string | null;
  firstName: string | null;
  middleName: string | null;
  personnelNo: string | null;
  departmentId: string | null;
  departmentName: string | null;
  occupationId: string | null;
  postTitle: string | null;
  gender: 'M' | 'F' | null;
  height: string | null;
  sizeClothes: string | null;
  sizeShoes: string | null;
  sizeGloves: string | null;
  sizeHeadgear: string | null;
  sizeRespirator: string | null;
  sizeOd: string | null;
  sizeHands: string | null;
  hireDate: number | null;
  positionChangedDate: number | null;
  occupationNotes: string | null;
  issuedBy: string | null;
  preparedBy: string | null;
  preparedAt: number | null;
};

/** Строка нормы для печати: четыре колонки формы приложения №3. */
type PpeCardNormRow = {
  /** id строки нормы — по нему кладовщик проставляет срок носки по позиции. */
  id: string;
  name: string;
  sourceLabel: string | null;
  unit: string | null;
  qty: number;
  wearKind: PpeWearKind | null;
  wearMonths: number | null;
  qtyText: string;
  /** Срок носки — отдельной величиной, с указанием, чей это выбор. */
  wearText: string;
  /** Сертификат позиции (миграция 0127): вид СИЗ. */
  certificate: string | null;
};

/**
 * Семь размеров формы приложения №3 (размер одежды, обуви, перчаток, головного убора,
 * противогаза, СИЗ ОД и СИЗ рук) + рост. Подписи — как в форме приказа.
 */
function personalCardSizeFields(pc: PpeEmployeeCardDto | null): Array<{ label: string; value: string | null }> {
  return [
    { label: 'одежды', value: pc?.sizeClothes ?? null },
    { label: 'обуви', value: pc?.sizeShoes ?? null },
    { label: 'перчаток', value: pc?.sizeGloves ?? null },
    { label: 'головного убора', value: pc?.sizeHeadgear ?? null },
    { label: 'противогаза', value: pc?.sizeRespirator ?? null },
    { label: 'СИЗ ОД', value: pc?.sizeOd ?? null },
    { label: 'СИЗ рук', value: pc?.sizeHands ?? null },
  ];
}

/** Фактические размеры сотрудника — из EAV-карточки employee (та же, где их правит оператор). */
function sizeMatchKey(raw: string): string {
  const compact = normalizeLookupCompact(String(raw ?? ''));
  return compact.match(/\d+/)?.[0] ?? compact;
}
function sizeWordTokens(name: string): string[] {
  return normalizeLookupText(String(name ?? ''))
    .split(/[^0-9a-zа-яё]+/i)
    .map(normalizeLookupCompact)
    .filter(Boolean);
}
const SIZE_LABEL_RU: Array<[PpeSizeKind, string]> = [
  ['clothes', 'одежда'],
  ['shoes', 'обувь'],
];

function sizesSummary(sizes: EmployeeSizes): string {
  const parts = SIZE_LABEL_RU.filter(([kind]) => sizes[kind]).map(([kind, label]) => `${label} ${sizes[kind]}`);
  if (sizes.height) parts.push(`рост ${sizes.height}`);
  return parts.join(' · ');
}

const ABSENCE_KIND_RU: Record<string, string> = {
  vacation: 'отпуск',
  sick: 'больничный',
  unpaid: 'без сохранения',
};

const ROWNUM_STYLE: React.CSSProperties = { width: '1%', whiteSpace: 'nowrap', textAlign: 'right', color: '#6b7280' };

function fmtDate(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return '—';
  const d = new Date(ms);
  return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`;
}

const STATUS_RU: Record<PpeNextIssue['status'], string> = {
  overdue: 'просрочено',
  dueSoon: 'скоро выдавать',
  ok: 'в сроке',
  neverIssued: 'не выдавалось',
  // Возврат (миграция 0126): вещь сдали — срок от выдачи больше не значит, но норма
  // остаётся (после новой выдачи срок считается заново).
  returned: 'сдано',
};

/**
 * Личная карточка выдачи СИЗ в отдельной вкладке: сотрудник + назначенные наборы норм +
 * история выдач + сроки. Сроки считает ядро shared/ppe — тем же, которым считает список
 * карточек и отчёты. Печать и Word собираются из ОДНОЙ модели секций: иначе лист и файл
 * разъедутся, и чинить придётся дважды.
 */
export function PpeCardDetailsPage(props: {
  employeeId: string;
  canEdit: boolean;
  canIssue: boolean;
  /** Сквозной переход: карточка СИЗ → карточка сотрудника (промт КАРМАНА #40). */
  onOpenEmployee?: (employeeId: string) => void;
  /**
   * Право править карточку сотрудника (кадровое `employees.create`). Ровно то же,
   * что и в карточке сотрудника: без него поля подразделения и размеров — только
   * для чтения. Правы сотрудников не расширяем.
   */
  canEditEmployee?: boolean;
  /**
   * Узкое право на фактические размеры (`employees.sizes.edit`): кладовщик меряет
   * сотрудника при выдаче СИЗ и вносит размеры прямо здесь (решение владельца
   * 19.11.2026). Подразделение при этом остаётся кадровым.
   */
  canEditSizes?: boolean;
  /**
   * Право править ОБЩИЕ печатные формы (`erp.dictionary.edit`): без него в окне
   * печати доступна правка только своего личного шаблона.
   */
  canEditSharedTemplates?: boolean;
  onBack?: () => void;
}) {
  const { employeeId } = props;
  /**
   * Вид карточки СИЗ: 'workwear' — спецодежда, 'soap' — мыло (промты КАРМАНА #21/#26:
   * «нужна отдельная карточка на мыло: выдаётся отдельно от карточки по спецодежде,
   * по своей норме»). У сотрудника карточек может быть две — переключатель в шапке.
   */
  const [kind, setKind] = useState<PpeKind>('workwear');
  const [employees, setEmployees] = useState<SearchSelectOption[]>([]);
  const [card, setCard] = useState<CardDto | null>(null);
  const [cardMissing, setCardMissing] = useState(false);
  const [normOptions, setNormOptions] = useState<NormOption[]>([]);
  const [normToAssign, setNormToAssign] = useState<string | null>(null);
  const [normLines, setNormLines] = useState<
    Array<{
      nomenclatureId: string;
      qty: number;
      wearMonths: number | null;
      wearKind: PpeWearKind | null;
      /** Торговое наименование позиции набора («Костюм МОТОР») — промты #20/#25. */
      tradeName?: string | null;
      /** Сертификат позиции набора: свой у позиции, внутри набора — разный. */
      certificate?: string | null;
    }>
  >([]);
  const [groupNormIds, setGroupNormIds] = useState<string[]>([]);
  const [absences, setAbsences] = useState<AbsenceRow[]>([]);
  const [absenceFrom, setAbsenceFrom] = useState('');
  const [absenceTo, setAbsenceTo] = useState('');
  const [nomNames, setNomNames] = useState<Map<string, string>>(new Map());
  /**
   * Размерный вариант → база. Выдача записывается по конкретной вещи (с размером),
   * а торговое наименование и сертификат живут у позиции набора — у базы.
   */
  const [nomParents, setNomParents] = useState<Map<string, string>>(new Map());
  /** Справочник номенклатуры для пикера позиции (заведение набора из карточки). */
  const [nomenclatureOptions, setNomenclatureOptions] = useState<SearchSelectOption[]>([]);
  /**
   * Черновик набора, который заводится прямо из карточки (промт КАРМАНА #21):
   * позиции берутся из норм карточки, кладовщик может добавить свою (например «Мыло»).
   */
  const [newSetName, setNewSetName] = useState('');
  const [newSetLines, setNewSetLines] = useState<Array<{ nomenclatureId: string; qty: string; wearMonths: string }>>([]);
  const [newSetNom, setNewSetNom] = useState<string | null>(null);
  const [newSetQty, setNewSetQty] = useState('1');
  const [newSetWear, setNewSetWear] = useState('12');
  /** Сертификат позиции (вид СИЗ) по id номенклатуры — из списка номенклатуры. */
  const [nomCertificates, setNomCertificates] = useState<Map<string, string>>(new Map());
  const [personnelByEmployee, setPersonnelByEmployee] = useState<Map<string, string>>(new Map());
  /**
   * Связь «карточка СИЗ ↔ карточка сотрудника» по табельному номеру: карточка СИЗ
   * знает строгого сотрудника (id из erp_employee_cards), а карточка сотрудника и
   * размеры живут в EAV — общий ключ один (промт КАРМАНА #40).
   */
  const [employeeLinks, setEmployeeLinks] = useState<Map<string, PpeEmployeeLink>>(new Map());
  /** Тип сущности сотрудника и его определения атрибутов — для регистрации полей размеров. */
  const [employeeTypeId, setEmployeeTypeId] = useState('');
  const [employeeDefs, setEmployeeDefs] = useState<AttributeDefRow[]>([]);
  const [sizes, setSizes] = useState<EmployeeSizes>(EMPTY_EMPLOYEE_SIZES);
  /** Подразделения — справочник для правки `department_id` в карточке сотрудника. */
  const [departmentOptions, setDepartmentOptions] = useState<SearchSelectOption[]>([]);
  /** Черновики правки данных сотрудника из карточки СИЗ (размеры, подразделение). */
  const [sizeDrafts, setSizeDrafts] = useState<EmployeeSizes>(EMPTY_EMPLOYEE_SIZES);
  const [departmentDraft, setDepartmentDraft] = useState<string | null>(null);
  const [warehouses, setWarehouses] = useState<SearchSelectOption[]>([]);
  const [issueOpen, setIssueOpen] = useState(false);
  const [issueWarehouse, setIssueWarehouse] = useState<string | null>(null);
  const [issueLines, setIssueLines] = useState<IssueLine[]>([{ nomenclatureId: '', qty: '1' }]);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  // Личная карточка СИЗ по форме приложения №3: реквизиты сотрудника и строки нормы
  // для печати. Грузится по сотруднику — сервер заводит карточку по факту и подставляет
  // значения из карточки сотрудника (ФИО, пол, рост, размеры, должность, даты).
  const [personalCard, setPersonalCard] = useState<PpeEmployeeCardDto | null>(null);
  const [personalCardRows, setPersonalCardRows] = useState<PpeCardNormRow[]>([]);
  /**
   * Черновики срока носки по позиции: id строки нормы → месяцы (пусто — срок снять).
   * У годовой нормы («1 шт.», «12 пар») срока в приказе нет — его проставляет кладовщик
   * (решение владельца от 05.11). Выводить срок из количества нельзя: это разные величины.
   */
  const [periodDrafts, setPeriodDrafts] = useState<Record<string, string>>({});
  /** Предупреждение автоподбора: профессию не опознали — кладовщик выбирает норму вручную. */
  const [postWarning, setPostWarning] = useState<string | null>(null);
  /**
   * Шаблон печатной формы (серверный): какие блоки печатать. Раньше набор колонок жил
   * в localStorage и не переезжал между машинами — теперь шаблон в БД.
   */
  const [printTemplate, setPrintTemplate] = useState<PpePrintTemplateLayout>({});

  /** Окно общей печатной формы (промт КАРМАНА #4): выбор шаблона и правка на лету. */
  const [printFormsOpen, setPrintFormsOpen] = useState(false);
  const [personalCardTitle, setPersonalCardTitle] = useState('');
  const [personalCardSections, setPersonalCardSections] = useState<PrintSection[]>([]);

  const { confirm } = useConfirm();
  const canEdit = props.canEdit;
  /** Право править карточку сотрудника — то же, что и в самой карточке сотрудника. */
  const canEditEmployee = props.canEditEmployee === true;
  /** Узкое право на размеры — кладовщик вносит их из карточки СИЗ. */
  const canEditSizes = props.canEditSizes === true || canEditEmployee;
  /** Подразделение — кадровое поле: узкое право на размеры его не открывает. */
  const canEditDepartment = canEditEmployee;
  /** Позиции без срока носки: годовая норма, срок проставляет кладовщик. */
  const rowsWithoutPeriod = personalCardRows.filter((r) => r.wearKind === 'annual');

  /**
   * Карточки сотрудников из EAV (`employee`): размеры, подразделение и id карточки
   * — по общему ключу «табельный номер». Карточка СИЗ и EAV-карточка живут разными
   * id, поэтому связь строим по номеру. Читаем тем же правом `masterdata.view`, что и
   * справочник сотрудников (оно в базе роли оператора).
   */
  const loadEmployeeLinks = useCallback(async () => {
    const types = await window.matrica.admin.entityTypes.list().catch(() => null as any);
    const employeeType = (types ?? []).find((t: any) => String(t.code ?? '') === 'employee');
    if (!employeeType) return;
    const typeId = String(employeeType.id);
    setEmployeeTypeId(typeId);
    const rows = await window.matrica.admin.entities
      .listByEntityTypeWithAttrs(typeId)
      .catch(() => [] as Array<{ id: string; attributes: Record<string, unknown> }>);
    setEmployeeLinks(buildEmployeeLinks(rows));
    // Определения атрибутов нужны для правки размеров: без них дверь записи отвечает
    // «Неизвестный атрибут». Читаем тем же правом `masterdata.view`.
    const defs = await window.matrica.admin.attributeDefs
      .listByEntityType(typeId)
      .catch(() => [] as AttributeDefRow[]);
    setEmployeeDefs(defs as AttributeDefRow[]);
  }, []);

  const loadEmployees = useCallback(async () => {
    const emp = await window.matrica.ppe.employees.list().catch(() => null);
    const empRows = emp?.ok ? emp.employees : [];
    setEmployees(
      empRows.map((e) => ({
        id: e.id,
        label: e.fullName.trim() || e.id,
        ...(e.isActive === false ? { disabled: true, hintText: 'уволен' } : e.roleCode ? { hintText: e.roleCode } : {}),
        searchText: `${e.fullName} ${e.personnelNo ?? ''} ${e.roleCode ?? ''}`,
      })),
    );
    setPersonnelByEmployee(new Map(empRows.map((e) => [String(e.id), String(e.personnelNo ?? '')])));
    await loadEmployeeLinks();
  }, [loadEmployeeLinks]);

  /**
   * Связь текущего сотрудника СИЗ с карточкой сотрудника — по табельному номеру.
   * Неоднозначный номер (два сотрудника) переход не даёт: открыли бы чужую карточку.
   */
  const employeeLink = useMemo(() => {
    const personnelNo = personnelByEmployee.get(employeeId) ?? '';
    if (!personnelNo) return undefined;
    return employeeLinks.get(personnelNo);
  }, [employeeId, personnelByEmployee, employeeLinks]);

  /** Карточка сотрудника, в которую пишем размеры и подразделение (одна правда). */
  const employeeEntityId = employeeLink && !employeeLink.ambiguous ? employeeLink.entityId : null;

  /** Название подразделения по справочнику — для показа и сверки с импортом ЗУП. */
  const departmentLabel = useMemo(
    () => departmentOptions.find((o) => o.id === departmentDraft)?.label ?? '',
    [departmentOptions, departmentDraft],
  );

  /**
   * Размеры и подразделение на экране следуют за фактом: приехали новые данные
   * сотрудника — переносим их и в черновики. Черновик operator'а не затирается
   * фоновым обновлением, пока факт не изменился (ключ — сам факт).
   */
  const lastFactRef = useRef<string>('');
  useEffect(() => {
    const fact = JSON.stringify([employeeLink?.sizes ?? null, employeeLink?.departmentId ?? null]);
    if (fact === lastFactRef.current) return;
    lastFactRef.current = fact;
    const next = employeeLink?.sizes ?? EMPTY_EMPLOYEE_SIZES;
    setSizes(next);
    setSizeDrafts(next);
    setDepartmentDraft(employeeLink?.departmentId ?? null);
  }, [employeeLink]);

  /**
   * Правка данных сотрудника прямо из карточки СИЗ.
   *
   * Пишем в карточку сотрудника (EAV), а не в карточку СИЗ: размеры и подразделение
   * принадлежат сотруднику, своя копия в карточке СИЗ развела бы значения («в карточке
   * СИЗ одно, у сотрудника другое»). Дверь — та же единственная, что и в карточке
   * сотрудника (`employees:setAttr`), поэтому права и гейт дублей те же.
   */
  const saveEmployeeData = useCallback(async () => {
    if (!employeeEntityId) {
      setStatus('Карточка сотрудника не найдена по табельному номеру — править нельзя');
      return;
    }
    const current = employeeLink?.sizes ?? EMPTY_EMPLOYEE_SIZES;
    const writes: Array<{ code: string; value: unknown; label: string }> = [];
    if (canEditSizes) {
      if (sizeDrafts.clothes.trim() !== current.clothes) {
        writes.push({ code: PPE_SIZE_ATTRIBUTE_CODES.clothes, value: sizeDrafts.clothes.trim(), label: 'Размер одежды' });
      }
      if (sizeDrafts.shoes.trim() !== current.shoes) {
        writes.push({ code: PPE_SIZE_ATTRIBUTE_CODES.shoes, value: sizeDrafts.shoes.trim(), label: 'Размер обуви' });
      }
      if (sizeDrafts.height.trim() !== current.height) {
        writes.push({ code: PPE_SIZE_ATTRIBUTE_CODES.height, value: sizeDrafts.height.trim(), label: 'Рост' });
      }
    }
    if (canEditDepartment && (departmentDraft ?? null) !== (employeeLink?.departmentId ?? null)) {
      writes.push({
        code: EMPLOYEE_DEPARTMENT_ATTR_CODE,
        value: departmentDraft ?? null,
        label: 'Структурное подразделение',
      });
    }
    if (!writes.length) {
      setStatus('Изменений нет');
      return;
    }
    setBusy(true);
    try {
      // Определения атрибутов размеров могли не быть заведены на этой машине (карточку
      // сотрудника никто не открывал) — тогда дверь записи ответит «Неизвестный атрибут».
      // Регистрируем те же коды, что и карточка сотрудника (новых атрибутов не заводим).
      if (employeeTypeId) {
        await ensureAttributeDefs(
          employeeTypeId,
          [
            { code: PPE_SIZE_ATTRIBUTE_CODES.clothes, name: 'Размер одежды', dataType: 'text', sortOrder: 106 },
            { code: PPE_SIZE_ATTRIBUTE_CODES.shoes, name: 'Размер обуви', dataType: 'text', sortOrder: 107 },
            { code: PPE_SIZE_ATTRIBUTE_CODES.height, name: 'Рост', dataType: 'text', sortOrder: 108 },
          ],
          employeeDefs,
        ).catch(() => null);
      }
      for (const write of writes) {
        const res = await window.matrica.employees.setAttr(employeeEntityId, write.code, write.value);
        if (!res?.ok) {
          const unknownAttr = String(res?.error ?? '').includes('Неизвестный атрибут');
          setStatus(
            res?.blockReason
              ? `Гейт дублей остановил запись «${write.label}» (${res.error ?? 'совпадение по карточке'}). Разберите дубль в карточке сотрудника.`
              : unknownAttr
                ? `«${write.label}» не заведено в карточке сотрудника (нет атрибута ${write.code}) — заведите поле в карточке сотрудника.`
                : `Ошибка: ${res?.error ?? 'не удалось сохранить'}`,
          );
          return;
        }
      }
      setStatus('Сохранено в карточке сотрудника');
      await loadEmployeeLinks();
    } finally {
      setBusy(false);
    }
  }, [employeeEntityId, employeeLink, sizeDrafts, departmentDraft, loadEmployeeLinks, employeeTypeId, employeeDefs, canEditSizes, canEditDepartment]);

  // Вкладка живёт в keep-alive: без импульса размеры и табельные, поправленные в карточке
  // сотрудника, не подтянулись бы до перезапуска клиента.
  //
  // Домены: 'directories' — это `attribute_values`, где живут размеры. Без него правка
  // размеров в карточке сотрудника не обновляла бы карточку СИЗ (связь должна работать
  // в обе стороны, решение владельца 19.11.2026) — она ждала бы минутного интервала.
  useLiveDataRefresh(loadEmployees, {
    intervalMs: 60_000,
    domains: ['ppe', 'warehouse', 'employees', 'directories'],
  });

  useEffect(() => {
    void (async () => {
      const [norms, wh, deps] = await Promise.all([
        window.matrica.ppe.norms.list().catch(() => null),
        window.matrica.warehouseLocations.list({ activeOnly: true }).catch(() => null),
        window.matrica.employees.departmentsList().catch(() => null as unknown as any[]),
      ]);
      await loadEmployees();
      if (norms?.ok) setNormOptions(norms.rows);
      if (wh?.ok) {
        setWarehouses((wh.rows ?? []).map((w: any) => ({ id: String(w.id), label: String(w.name ?? w.code ?? '') })));
      }
      // Справочник подразделений — для правки `department_id` в карточке сотрудника.
      const depOptions = (deps ?? []).map((r: any) => ({
        id: String(r.id),
        label: r.displayName ? String(r.displayName) : String(r.id).slice(0, 8),
      }));
      depOptions.sort((a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label, 'ru'));
      setDepartmentOptions(depOptions);
      const noms = await window.matrica.warehouse.nomenclatureList({ limit: 2000, offset: 0 }).catch(() => null);
      if (noms?.ok) {
        const rows = (noms.rows ?? []) as any[];
        setNomNames(new Map(rows.map((r) => [String(r.id), String(r.name ?? '')])));
        setNomParents(
          new Map(
            rows
              .filter((r) => r.parentNomenclatureId)
              .map((r) => [String(r.id), String(r.parentNomenclatureId)]),
          ),
        );
        setNomenclatureOptions(
          rows.map((r) => ({
            id: String(r.id),
            label: String(r.name ?? ''),
            ...(r.code ? { hintText: String(r.code) } : {}),
            searchText: `${r.name ?? ''} ${r.code ?? ''}`,
          })),
        );
        setNomCertificates(
          new Map(
            rows
              .filter((r) => String(r.certificate ?? '').trim())
              .map((r) => [String(r.id), String(r.certificate).trim()]),
          ),
        );
      }
    })();
  }, [loadEmployees]);

  // Нет названия — прочерк, а не идентификатор: эти подписи уезжают в карточку СИЗ
  // (печать и Word), а оператор читает наименование, а не `8f14e45f-…`.
  const nomName = useCallback((id: string) => nomNames.get(id) || HUMAN_LABEL_DASH, [nomNames]);
  const empName = useCallback(
    (id: string) => employees.find((e) => e.id === id)?.label || HUMAN_LABEL_DASH,
    [employees],
  );

  /**
   * Личная карточка СИЗ (форма приложения №3) + строки нормы для печати.
   * Строки берём по наборам норм карточки: сервер сам знает «приказную» строку,
   * пункт приложения, единицу измерения и количество на год.
   */
  const loadPersonalCard = useCallback(async (employeeIdArg: string, normSetIds: string[]) => {
    const res = await window.matrica.ppe.employees.card(employeeIdArg).catch(() => null);
    if (!res?.ok) {
      setPersonalCard(null);
      setPersonalCardRows([]);
      return;
    }
    setPersonalCard((res.card ?? null) as PpeEmployeeCardDto | null);
    if (normSetIds.length === 0) {
      setPersonalCardRows([]);
      return;
    }
    const rows = await window.matrica.ppe.cardNormRows({ normSetIds }).catch(() => null);
    setPersonalCardRows(rows?.ok ? ((rows.rows ?? []) as PpeCardNormRow[]) : []);
  }, []);

  const loadCard = useCallback(async (id: string) => {
    const res = await window.matrica.ppe.cards.get(id);
    if (!res.ok) {
      setStatus(`Ошибка: ${res.error}`);
      return;
    }
    setCard(res.card);
    setCardMissing(false);
    const abs = await window.matrica.ppe.absences.list({ employeeId: res.card.employeeId }).catch(() => null);
    setAbsences(abs?.ok ? abs.rows : []);
    // Нормы сотрудника = личные привязки + нормы его групп (ядро сливает с дедупом
    // и минимальным сроком) — групповые строки видны и учитываются здесь же.
    const resolved = await window.matrica.ppe.employees.normSets(res.card.employeeId, kind).catch(() => null);
    const groupIds = resolved?.ok ? resolved.group : [];
    setGroupNormIds(groupIds);
    const setIds = [...new Set([...res.card.norms.map((n) => n.normSetId), ...groupIds])];
    const allLines: Array<{
      nomenclatureId: string;
      qty: number;
      wearMonths: number | null;
      wearKind: PpeWearKind | null;
      tradeName?: string | null;
      certificate?: string | null;
    }> = [];
    for (const setId of setIds) {
      const det = await window.matrica.ppe.norms.get(setId).catch(() => null);
      if (det?.ok) allLines.push(...det.normSet.lines);
    }
    setNormLines(allLines);
    // Черновик набора «из позиций карточки»: по умолчанию — текущие позиции карточки.
    setNewSetLines(
      allLines.map((l) => ({
        nomenclatureId: l.nomenclatureId,
        qty: String(l.qty),
        wearMonths: l.wearMonths == null ? '' : String(l.wearMonths),
      })),
    );
    setNewSetName(kind === 'soap' ? 'Мыло — всем' : 'Нормы по карточке');
    await loadPersonalCard(res.card.employeeId, setIds);
  }, [loadPersonalCard, kind]);

  /**
   * Срок носки по позиции проставляет кладовщик (решение владельца от 05.11): у годовой
   * нормы («1 шт.», «12 пар») срока в приказе нет, а выводить его из количества нельзя —
   * это разные величины. Строка нормы общая для профессии, поэтому срок действует на всех
   * сотрудников этой профессии — об этом предупреждаем.
   */
  const saveWearPeriod = useCallback(
    async (row: PpeCardNormRow) => {
      const raw = (periodDrafts[row.id] ?? '').trim();
      const months = raw === '' ? null : Number(raw);
      if (months != null && (!Number.isInteger(months) || months <= 0)) {
        setStatus('Срок носки — целое число месяцев больше нуля (пусто — срок снять)');
        return;
      }
      setBusy(true);
      try {
        const res = await window.matrica.ppe.norms.setWearPeriod({ id: row.id, wearMonths: months });
        if (!res.ok) {
          setStatus(`Ошибка: ${res.error}`);
          return;
        }
        setStatus('Срок сохранён. Он действует на всех сотрудников этой профессии.');
        if (card) await loadCard(card.id);
      } finally {
        setBusy(false);
      }
    },
    [periodDrafts, card, loadCard],
  );

  // Карточку открываем по сотруднику: список карточек ведёт сюда кликом по строке, а
  // «карточки нет» — законный случай (её заводят первой выдачей или кнопкой).
  const findCard = useCallback(async () => {
    setBusy(true);
    try {
      const res = await window.matrica.ppe.cards.byEmployee(employeeId, kind);
      if (!res.ok) {
        setCard(null);
        setCardMissing(true);
        setAbsences([]);
        setGroupNormIds([]);
        setNormLines([]);
        // Личная карточка по форме приложения №3 заводится по факту — её реквизиты
        // нужны кладовщику и без открытой карточки выдачи.
        await loadPersonalCard(employeeId, []);
        return;
      }
      await loadCard(res.card.id);
    } finally {
      setBusy(false);
    }
  }, [employeeId, kind, loadCard, loadPersonalCard]);

  useEffect(() => {
    void findCard();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- карточка перечитывается при смене сотрудника и после первого прихода справочника: findCard зависит от карт размеров, которые приезжают позже
  }, [employeeId, kind, personnelByEmployee.size]);

  /**
   * Шаблон печатной формы — с сервера. Личный шаблон перекрывает общий по ключу формы,
   * поэтому берём первый подходящий: сервер отдаёт сначала личные.
   */
  const loadPrintTemplate = useCallback(async () => {
    const res = await window.matrica.ppe.printTemplates.list({ formKey: PPE_PRINT_FORM_KEY }).catch(() => null);
    if (!res?.ok || !Array.isArray(res.rows) || res.rows.length === 0) {
      setPrintTemplate({});
      return;
    }
    const def = res.rows.find((r) => r.isDefault) ?? res.rows[0];
    setPrintTemplate(parsePrintTemplateLayout(def?.layoutJson));
  }, []);

  useEffect(() => {
    void loadPrintTemplate();
  }, [loadPrintTemplate]);

  /** Сохранение текущего набора блоков как личного шаблона печати. */
  async function savePrintTemplate() {
    const form = buildPersonalCardForm();
    const layout = buildPrintTemplateLayout({ sections: form.sections });
    const res = await window.matrica.ppe.printTemplates.save({
      formKey: PPE_PRINT_FORM_KEY,
      name: `Личная карточка СИЗ (${employeeLabel})`,
      layoutJson: JSON.stringify(layout),
    });
    if (!res.ok) {
      setStatus(`Ошибка сохранения шаблона: ${res.error}`);
      return;
    }
    setStatus('Шаблон печати сохранён');
    await loadPrintTemplate();
  }

  /**
   * Назначение норм по должности: сервер сопоставляет должность сотрудника с
   * профессией приказа и отдаёт наборы норм (основной и зимний 766н). Дальше —
   * обычное назначение наборов на карточку выдачи.
   */
  async function assignNormsByPost() {
    const postTitle = (personalCard?.postTitle ?? '').trim();
    if (!postTitle) {
      setPostWarning('Должность сотрудника не заполнена — норму выберите вручную');
      return;
    }
    setBusy(true);
    setPostWarning(null);
    try {
      const res = await window.matrica.ppe.normsByPost({ postTitle });
      if (!res.ok) {
        setPostWarning(`Ошибка: ${res.error}`);
        return;
      }
      if (!res.occupation || res.normSetIds.length === 0) {
        setPostWarning(res.warning ?? 'Профессия не найдена в справочнике приказа — норму выберите вручную');
        return;
      }
      // Карточки выдачи может ещё не быть — заводим её сами: кладовщику не нужно
      // сначала «Завести карточку», а потом ещё раз назначать нормы.
      let cardId = card?.id ?? null;
      if (!cardId) {
        const opened = await window.matrica.ppe.cards.open({ employeeId, kind });
        if (!opened.ok) {
          setPostWarning(`Не удалось завести карточку выдачи: ${opened.error}`);
          return;
        }
        cardId = opened.id;
      }
      const already = new Set((card?.norms ?? []).map((n) => n.normSetId));
      const toAdd = res.normSetIds.filter((id) => !already.has(id));
      if (toAdd.length === 0) {
        setStatus('Нормы по этой должности уже назначены');
        await loadCard(cardId);
        return;
      }
      const assigned = await window.matrica.ppe.cards.assignNorms({
        cardId,
        normSetIds: [...already, ...toAdd],
      });
      if (!assigned.ok) {
        setPostWarning(`Ошибка: ${assigned.error}`);
        return;
      }
      setStatus(`Назначено наборов норм: ${toAdd.length}`);
      await loadCard(cardId);
    } finally {
      setBusy(false);
    }
  }

  /**
   * Набор норм заводится прямо из карточки — одним действием (промт КАРМАНА #21:
   * «набор норм должен заводиться прямо из карточки СИЗ, без ручной правки приказа — в том
   * числе набор на мыло, которого в приказе сейчас нет»).
   *
   * Набор уходит на сервер вместе с назначением карточке: для вида «мыло» он
   * назначается всем открытым карточкам по мылу («мыло выдаём всем стандартно»).
   */
  async function createSetFromCard() {
    if (!card) return;
    const name = newSetName.trim();
    if (!name) {
      setStatus('Укажите название набора');
      return;
    }
    const lines = newSetLines
      .map((l) => ({
        nomenclatureId: l.nomenclatureId,
        qty: Math.trunc(Number(String(l.qty).replace(',', '.'))),
        wearMonths: l.wearMonths.trim() === '' ? null : Math.trunc(Number(String(l.wearMonths).replace(',', '.'))),
      }))
      .filter((l) => l.nomenclatureId && Number.isInteger(l.qty) && l.qty > 0);
    if (lines.length === 0) {
      setStatus('Добавьте хотя бы одну позицию с количеством');
      return;
    }
    setBusy(true);
    try {
      const res = await window.matrica.ppe.cards.createNormSet({
        cardId: card.id,
        name,
        kind,
        lines: lines.map((l) => ({ nomenclatureId: l.nomenclatureId, qty: l.qty, wearMonths: l.wearMonths })),
      });
      if (!res.ok) {
        setStatus(`Ошибка: ${res.error}`);
        return;
      }
      setStatus(
        kind === 'soap'
          ? 'Набор по мылу заведён и назначен карточкам по мылу'
          : 'Набор заведён и назначен карточке',
      );
      await loadCard(card.id);
    } finally {
      setBusy(false);
    }
  }

  async function openCard() {
    setBusy(true);
    try {
      const res = await window.matrica.ppe.cards.open({ employeeId, kind });
      if (!res.ok) {
        const existing = await window.matrica.ppe.cards.byEmployee(employeeId, kind).catch(() => null);
        if (existing?.ok) {
          setStatus('');
          await loadCard(existing.card.id);
          return;
        }
        setStatus(`Ошибка: ${res.error}`);
        return;
      }
      setStatus('Карточка открыта');
      await loadCard(res.id);
    } finally {
      setBusy(false);
    }
  }

  async function assignNorm() {
    if (!card || !normToAssign) return;
    setBusy(true);
    try {
      const res = await window.matrica.ppe.cards.assignNorms({ cardId: card.id, normSetIds: [normToAssign] });
      if (!res.ok) {
        setStatus(`Ошибка: ${res.error}`);
        return;
      }
      setNormToAssign(null);
      setStatus(res.assigned > 0 ? 'Норма назначена' : 'Норма уже была назначена');
      await loadCard(card.id);
    } finally {
      setBusy(false);
    }
  }

  async function closeCard() {
    if (!card) return;
    const ok = await confirm({
      title: 'Закрыть карточку?',
      detail: `Карточка ${empName(card.employeeId)}. Выдачи останутся в истории, новые — невозможны.`,
      confirmLabel: 'Закрыть',
    });
    if (!ok) return;
    setBusy(true);
    try {
      const res = await window.matrica.ppe.cards.close(card.id);
      if (!res.ok) {
        setStatus(`Ошибка: ${res.error}`);
        return;
      }
      setStatus('Карточка закрыта');
      await loadCard(card.id);
    } finally {
      setBusy(false);
    }
  }

  async function addAbsence() {
    if (!card) return;
    const fromMs = fromInputDateValue(absenceFrom);
    const toMs = fromInputDateValue(absenceTo);
    if (fromMs == null || toMs == null) return setStatus('Заполните период отпуска: с и по');
    if (toMs <= fromMs) return setStatus('Дата «По» должна быть позже даты «С»');
    setBusy(true);
    try {
      const res = await window.matrica.ppe.absences.create({ employeeId: card.employeeId, fromMs, toMs });
      if (!res.ok) {
        setStatus(`Ошибка: ${res.error}`);
        return;
      }
      setAbsenceFrom('');
      setAbsenceTo('');
      setStatus('Отпуск добавлен — сроки носки сдвинуты');
      await loadCard(card.id);
    } finally {
      setBusy(false);
    }
  }

  async function removeAbsence(row: AbsenceRow) {
    if (!card) return;
    const ok = await confirm({
      title: 'Убрать отпуск?',
      detail: `${fmtDate(row.fromMs)} — ${fmtDate(row.toMs)} (${ABSENCE_KIND_RU[row.kind] ?? row.kind}). Сроки вернутся назад.`,
      confirmLabel: 'Убрать',
    });
    if (!ok) return;
    setBusy(true);
    try {
      const res = await window.matrica.ppe.absences.delete(row.id);
      if (!res.ok) {
        setStatus(`Ошибка: ${res.error}`);
        return;
      }
      setStatus('Отпуск убран');
      await loadCard(card.id);
    } finally {
      setBusy(false);
    }
  }

  const merged = useMemo(
    () =>
      resolveEmployeeNorms(
        normLines.map((l) => ({ normSetId: '', nomenclatureId: l.nomenclatureId, qty: l.qty, wearMonths: l.wearMonths, wearKind: l.wearKind })),
      ),
    [normLines],
  );

  /**
   * Торговое наименование и сертификат позиции набора (промты КАРМАНА #20/#25).
   *
   * В должностной карточке выдачи у владельца наименование и № сертификата — по
   * должности: «Костюм МОТОР» — одна вещь на всех, а сертификат у перчаток по
   * профессиям разный. Поэтому печатаем торговые данные позиции, а справочные
   * (номенклатура) — только если торговых нет (старые наборы).
   */
  const tradeByNom = useMemo(
    () =>
      buildTradeByNom(
        normLines.map((l) => ({
          nomenclatureId: String(l.nomenclatureId),
          tradeName: l.tradeName ?? null,
          certificate: l.certificate ?? null,
        })),
        nomParents,
      ),
    [normLines, nomParents],
  );

  // Позиции размерного ряда, совпавшие с размером сотрудника (подсказка при выдаче).
  // Сравниваем внутри набора норм карточки, по целому слову: «8» ≠ «р. 48».
  const hintedIds = useMemo(() => {
    const result = new Set<string>();
    const byKind = new Map<PpeSizeKind, string[]>();
    for (const m of merged) {
      const kind = ppeSizeKindForName(nomName(m.nomenclatureId));
      if (!kind) continue;
      const size = sizes[kind];
      if (!size) continue;
      const sizeKey = sizeMatchKey(size);
      if (!sizeWordTokens(nomName(m.nomenclatureId)).includes(sizeKey)) continue;
      const arr = byKind.get(kind) ?? [];
      arr.push(m.nomenclatureId);
      byKind.set(kind, arr);
    }
    for (const ids of byKind.values()) {
      if (ids.length === 1) result.add(ids[0]!);
    }
    return result;
  }, [merged, nomName, sizes]);

  const upcoming = useMemo(
    () =>
      nextIssueDates(
        merged,
        card?.entries ?? [],
        Date.now(),
        undefined,
        absences.map((a) => ({ fromMs: a.fromMs, toMs: a.toMs })),
      ),
    [merged, card, absences],
  );

  /**
   * Остаток по норме — для вида «мыло» (правило «сверх нормы не выдаём»).
   * Тот же расчёт, что на сервере: остаток = норма за период − выданное за период.
   */
  const remainders = useMemo(
    () => ppeIssueRemainders(merged, card?.entries ?? [], Date.now()),
    [merged, card],
  );
  const remainderByNom = useMemo(() => new Map(remainders.map((r) => [r.nomenclatureId, r])), [remainders]);
  /** Остаток по позиции; `null` — позиции нет в норме (для мыла это запрет). */
  const remainderOf = useCallback(
    (nomenclatureId: string) => remainderByNom.get(nomenclatureId) ?? null,
    [remainderByNom],
  );

  async function doIssue() {
    if (!card) return;
    if (!issueWarehouse) return setStatus('Выберите склад выдачи');
    const parsed = issueLines
      .filter((l) => l.nomenclatureId)
      .map((l) => ({ nomenclatureId: l.nomenclatureId, qty: Math.trunc(Number(String(l.qty).replace(',', '.'))) }));
    if (parsed.length === 0) return setStatus('Добавьте хотя бы одну позицию');
    if (parsed.some((l) => !Number.isInteger(l.qty) || l.qty <= 0)) return setStatus('Количество — целое больше нуля');
    // Гейт «сверх нормы не выдаём» (вид «мыло»): сервер проверит и откажет, но клиент
    // говорит о том же раньше — без проводки склада и без лишнего запроса.
    if (kind === 'soap') {
      for (const l of parsed) {
        const rem = remainderOf(l.nomenclatureId);
        if (!rem) {
          setStatus(`«${nomName(l.nomenclatureId)}» нет в норме по мылу — сверх нормы не выдаём`);
          return;
        }
        if (l.qty > rem.remaining) {
          setStatus(
            `«${nomName(l.nomenclatureId)}»: по норме осталось ${rem.remaining} шт за ${rem.periodMonths} мес., а выдать ${l.qty} шт — сверх нормы не выдаём`,
          );
          return;
        }
      }
    }
    const ok = await confirm({
      title: 'Выдать СИЗ?',
      detail: `${empName(card.employeeId)}: ${parsed.map((l) => `${nomName(l.nomenclatureId)} — ${l.qty} шт`).join('; ')}. Документ расхода будет проведён сразу.`,
      confirmLabel: 'Выдать',
    });
    if (!ok) return;
    setBusy(true);
    try {
      const res = await window.matrica.ppe.cards.issue({ cardId: card.id, warehouseId: issueWarehouse, lines: parsed });
      if (!res.ok) {
        setStatus(`Ошибка: ${res.error}`);
        return;
      }
      setIssueOpen(false);
      setIssueLines([{ nomenclatureId: '', qty: '1' }]);
      setStatus('Выдано, документ расхода проведён');
      await loadCard(card.id);
    } finally {
      setBusy(false);
    }
  }

  const closed = card?.closedAt != null;
  const personalNormIds = new Set((card?.norms ?? []).map((n) => n.normSetId));
  const groupOnlyNormIds = groupNormIds.filter((id) => !personalNormIds.has(id));
  const hasAnyNorms = (card?.norms.length ?? 0) + groupOnlyNormIds.length > 0;
  const employeeLabel = empName(employeeId) || 'Сотрудник';

  /**
   * Отметка «получил обратно» (миграция 0126).
   *
   * Правило владельца (09.11.2026): отработал меньше года → спецодежда подлежит
   * возврату; уволился → сдал. Кладовщик отмечает, кладовщик же и снимает отметку.
   * Возврат не отменяет выдачу и не трогает норму: после новой выдачи срок носки
   * считается заново от новой даты.
   */
  async function markReturned(entryId: string) {
    if (!card) return;
    setBusy(true);
    try {
      const res = await window.matrica.ppe.issueEntries.markReturned({ entryId });
      if (!res.ok) {
        setStatus(`Ошибка: ${res.error}`);
        return;
      }
      setStatus('Отмечено: вещь получена обратно');
      await loadCard(card.id);
    } finally {
      setBusy(false);
    }
  }

  async function undoReturn(entryId: string) {
    if (!card) return;
    const ok = await confirm({
      title: 'Снять отметку о возврате?',
      detail: 'Позиция снова числится выданной: срок носки продолжит идти от даты выдачи.',
      confirmLabel: 'Снять отметку',
    });
    if (!ok) return;
    setBusy(true);
    try {
      const res = await window.matrica.ppe.issueEntries.undoReturn({ entryId });
      if (!res.ok) {
        setStatus(`Ошибка: ${res.error}`);
        return;
      }
      setStatus('Отметка о возврате снята');
      await loadCard(card.id);
    } finally {
      setBusy(false);
    }
  }

  /**
   * Печатная форма личной карточки по форме приложения №3 приказа Минтруда 767н.
   *
   * Отдельная от рабочей карточки выдачи: в форме приказа нет истории выдач и сроков —
   * там реквизиты сотрудника и таблица норм. История выдач оставлена ОТДЕЛЬНОЙ
   * секцией и по умолчанию ВЫКЛЮЧЕНА: по умолчанию лист совпадает с формой приказа.
   *
   * Собирается здесь, а не в JSX: печать и Word обязаны показать один и тот же лист.
   */
  function buildPersonalCardForm() {
    const e = (v: unknown) => escapeHtml(String(v ?? ''));
    const pc = personalCard;
    const title = 'ЛИЧНАЯ КАРТОЧКА № ____ учета выдачи средств индивидуальной защиты';
    const val = (v: string | null | undefined): string => (v && String(v).trim() ? e(v) : '—');

    // Реквизиты формы приложения №3: левый столбец — ФИО и должность, правый — пол,
    // рост и семь размеров.
    const requisitesHtml = `<table><tbody>
      <tr>
        <td style="vertical-align:top;width:58%;">
          <table><tbody>
            <tr><th style="text-align:left;white-space:nowrap;">Фамилия</th><td>${val(pc?.lastName)}</td></tr>
            <tr><th style="text-align:left;white-space:nowrap;">Имя</th><td>${val(pc?.firstName)}</td></tr>
            <tr><th style="text-align:left;white-space:nowrap;">Отчество</th><td>${val(pc?.middleName)}</td></tr>
            <tr><th style="text-align:left;white-space:nowrap;">Табельный номер</th><td>${val(pc?.personnelNo)}</td></tr>
            <tr><th style="text-align:left;white-space:nowrap;">Структурное подразделение</th><td>${val(pc?.departmentName)}</td></tr>
            <tr><th style="text-align:left;white-space:nowrap;">Профессия (должность)</th><td>${val(pc?.postTitle)}</td></tr>
            <tr><th style="text-align:left;white-space:nowrap;">Дата поступления на работу</th><td>${val(fmtDate(pc?.hireDate ?? null))}</td></tr>
            <tr><th style="text-align:left;">Дата изменения профессии (должности) или переводе в другое структурное подразделение</th><td>${val(fmtDate(pc?.positionChangedDate ?? null))}</td></tr>
          </tbody></table>
        </td>
        <td style="vertical-align:top;">
          <table><tbody>
            <tr><th style="text-align:left;white-space:nowrap;">Пол</th><td>${val(pc?.gender === 'M' ? 'М' : pc?.gender === 'F' ? 'Ж' : null)}</td></tr>
            <tr><th style="text-align:left;white-space:nowrap;">Рост</th><td>${val(pc?.height)}</td></tr>
            <tr><th style="text-align:left;">Размер</th><td>
              <table><tbody>
                <tr><td>одежды</td><td>${val(pc?.sizeClothes)}</td><td>обуви</td><td>${val(pc?.sizeShoes)}</td></tr>
                <tr><td>перчаток</td><td>${val(pc?.sizeGloves)}</td><td>головного убора</td><td>${val(pc?.sizeHeadgear)}</td></tr>
                <tr><td>противогаза</td><td>${val(pc?.sizeRespirator)}</td><td>СИЗ ОД</td><td>${val(pc?.sizeOd)}</td></tr>
                <tr><td>СИЗ рук</td><td>${val(pc?.sizeHands)}</td><td></td><td></td></tr>
              </tbody></table>
            </td></tr>
          </tbody></table>
        </td>
      </tr>
    </tbody></table>`;

    // Таблица норм формы приложения №3: наименование СИЗ, пункт ТОН, единица, количество.
    const normRows = personalCardRows
      .map(
        (r, i) =>
          `<tr><td style="text-align:right;">${i + 1}</td><td>${e(r.name)}</td><td>${val(r.sourceLabel)}</td><td>${val(r.unit)}</td><td style="text-align:right;">${e(r.qtyText)}</td><td>${val(r.certificate)}</td></tr>`,
      )
      .join('');
    // Сертификат — дополнительная колонка к форме приложения №3: в приказной форме её
    // нет, но решение владельца от 09.11 требует, чтобы «свой сертификат» был виден
    // на бланке выдачи.
    const normsHtml = normRows
      ? `<table><thead><tr><th>№</th><th style="text-align:left;">Наименование средств индивидуальной защиты</th><th style="text-align:left;">Пункт типовых отраслевых норм</th><th style="text-align:left;">Единица измерения</th><th style="text-align:right;">Количество на год</th><th style="text-align:left;">Сертификат</th></tr></thead><tbody>${normRows}</tbody></table>`
      : '<div class="muted">Нормы не назначены.</div>';

    // История выдач — по умолчанию выключена (в форме приказа её нет).
    // Дата возврата («получил обратно», миграция 0126) — в этой же строке: решение
    // владельца от 09.11 — дата возврата живёт в бланке выдачи и в ведомости.
    const historyRows = (card?.entries ?? [])
      .slice()
      .sort((a, b) => b.issuedAt - a.issuedAt)
      .map(
        (row, i) =>
          `<tr><td style="text-align:right;">${i + 1}</td><td>${e(fmtDate(row.issuedAt))}</td><td>${e(nomName(row.nomenclatureId))}</td><td style="text-align:right;">${row.qty}</td><td>${e(fmtDate(row.returnedAt ?? null))}</td><td style="text-align:right;">${row.wearPercent == null ? '—' : e(row.wearPercent)}</td></tr>`,
      )
      .join('');
    const historyHtml = historyRows
      ? `<table><thead><tr><th>№</th><th style="text-align:left;">Дата</th><th style="text-align:left;">Позиция</th><th style="text-align:right;">Кол-во</th><th style="text-align:left;">Дата возврата</th><th style="text-align:right;">Износ, %</th></tr></thead><tbody>${historyRows}</tbody></table>`
      : '<div class="muted">Выдач пока не было.</div>';

    const sign = `<div style="margin-top:18px;">
  <div><b>Разработал: Специалист по ОТ</b> ______________________ (Ф.И.О., должность) ______________________ (подпись)</div>
  <div style="margin-top:10px;"><b>Выдал (кладовщик):</b> ______________________ (Ф.И.О., подпись)</div>
  <div style="margin-top:10px;"><b>Получил:</b> ______________________ (Ф.И.О., подпись)</div>
</div>`;

    const sections: PrintSection[] = [
      { id: 'title', title: 'Заголовок', html: `<div style="text-align:center;font-size:16px;font-weight:700;">${e(title)}</div>`, hideTitle: true },
      { id: 'requisites', title: 'Реквизиты', html: requisitesHtml },
      { id: 'norms', title: 'Нормы', html: normsHtml },
      { id: 'history', title: 'История выдач', html: historyHtml, checked: false },
      { id: 'sign', title: 'Подписи', html: sign },
    ];
    // Шаблон печати снимает выключенные блоки; порядок остаётся приказным.
    return { title, sections: applyPrintTemplate(sections, printTemplate), rawSections: sections };
  }

  /**
   * Карточка выдачи сотрудника — форма, которой владелец пользуется на бумаге:
   * наименование, сертификат, выдано (дата, кол-во, износ) и возвращено (те же графы).
   * Пустые графы под подписи остаются подписывать от руки.
   */
  function printIssueCard() {
    if (!card) return;
    const model = buildPpeIssueCard({
      positions: merged.map((m) => {
        const id = String(m.nomenclatureId);
        const trade = resolveTradePosition(tradeByNom, id);
        return {
          nomenclatureId: id,
          // Торговое наименование позиции набора; нет — справочное (старые наборы).
          name: trade?.name ?? nomName(id),
          certificate: trade?.certificate ?? nomCertificates.get(id) ?? null,
          unit: null,
        };
      }),
      facts: (card.entries ?? []).map((e) => {
        const id = String(e.nomenclatureId);
        const trade = resolveTradePosition(tradeByNom, id);
        return {
          nomenclatureId: id,
          issuedAt: e.issuedAt,
          qty: e.qty,
          wearPercent: e.wearPercent ?? null,
          returnedAt: e.returnedAt ?? null,
          name: trade?.name ?? nomName(id),
          certificate: trade?.certificate ?? nomCertificates.get(id) ?? null,
        };
      }),
    });
    printPpeIssueCard({
      title: `Карточка выдачи СИЗ — ${empName(card.employeeId)}`,
      card: model,
    });
  }

  /**
   * Печать личной карточки — через общий модуль печатных форм (промт КАРМАНА #4):
   * оператор выбирает шаблон, видит лист «как на бумаге» и может отключить пункты
   * или на лету поправить саму форму. Старый шаблон `ppe_print_templates` остаётся
   * запасным: если новых шаблонов нет (сервер недоступен, миграция не применена),
   * печать идёт по нему, а не «просто без шаблона».
   */
  function printPersonalCard() {
    const form = buildPersonalCardForm();
    setPrintFormsOpen(true);
    setPersonalCardTitle(form.title);
    setPersonalCardSections(form.rawSections);
  }

  async function exportPersonalCardToWord() {
    const form = buildPersonalCardForm();
    await window.matrica.exports.card({ title: form.title, fileBaseName: 'Личная карточка СИЗ', sections: form.sections });
  }

  /**
   * Выгрузка для 1С: файл по фиксированной структуре, который забирает бухгалтер.
   * Формат — Excel (по умолчанию) и CSV.
   */
  async function exportOneC(kind: 'norms' | 'issues') {
    setBusy(true);
    try {
      const res = await window.matrica.ppe.oneCExport({
        kind,
        format: 'xlsx',
        period: fmtDate(new Date().getTime()),
        who: employeeLabel,
      });
      if (!res.ok) setStatus(`Ошибка выгрузки: ${res.error}`);
      else setStatus(`Выгружено: ${res.name}`);
    } finally {
      setBusy(false);
    }
  }

  /**
   * Печатная форма карточки — одна на печать и на Word. Таблицы собираются здесь, а не в
   * JSX: печать и выгрузка обязаны показывать один и тот же лист.
   */
  function buildCardForm() {
    const title = `Личная карточка СИЗ: ${employeeLabel}`;
    const e = (v: unknown) => escapeHtml(String(v ?? ''));
    const head = `<table><tbody>
      <tr><th style="text-align:left;white-space:nowrap;">Сотрудник</th><td>${e(employeeLabel)}</td></tr>
      <tr><th style="text-align:left;">Табельный номер</th><td>${e(personnelByEmployee.get(employeeId) || '—')}</td></tr>
      <tr><th style="text-align:left;">Размеры</th><td>${e(sizesSummary(sizes) || 'не заполнены')}</td></tr>
      <tr><th style="text-align:left;">Карточка</th><td>${e(card ? `открыта ${fmtDate(card.openedAt)}${closed ? `, закрыта ${fmtDate(card.closedAt)}` : ''}` : 'не заведена')}</td></tr>
    </tbody></table>`;

    const normsRows = [
      ...(card?.norms ?? []).map((n, i) => `<tr><td>${i + 1}</td><td>${e(n.name)}</td><td>${e(fmtDate(n.assignedAt))}</td></tr>`),
      ...groupOnlyNormIds.map(
        (id, gi) =>
          `<tr><td>${(card?.norms.length ?? 0) + gi + 1}</td><td>${e(normOptions.find((o) => o.id === id)?.name ?? HUMAN_LABEL_DASH)} (от группы)</td><td>—</td></tr>`,
      ),
    ].join('');
    const normsHtml = normsRows
      ? `<table><thead><tr><th>№</th><th>Набор норм</th><th>Назначен</th></tr></thead><tbody>${normsRows}</tbody></table>`
      : '<div class="muted">Нормы не назначены.</div>';

    const dueRows = upcoming
      .map(
        (u, i) =>
          `<tr><td>${i + 1}</td><td>${e(nomName(u.nomenclatureId))}</td><td>${e(nomCertificates.get(u.nomenclatureId) ?? '—')}</td><td style="text-align:right;">${u.qty}</td><td>${e(fmtDate(u.lastIssuedAt))}</td><td>${e(fmtDate(u.nextDueAt))}</td><td>${e(STATUS_RU[u.status])}</td></tr>`,
      )
      .join('');
    const dueHtml = dueRows
      ? `<table><thead><tr><th>№</th><th>Позиция</th><th>Сертификат</th><th>Кол-во</th><th>Последняя выдача</th><th>Следующая</th><th>Состояние</th></tr></thead><tbody>${dueRows}</tbody></table>`
      : '<div class="muted">Нет назначенных норм — сроки считать не из чего.</div>';

    const absenceHtml = absences.length
      ? `<table><thead><tr><th>№</th><th>Период</th><th>Вид</th></tr></thead><tbody>${[...absences]
          .sort((a, b) => b.fromMs - a.fromMs)
          .map((a, i) => `<tr><td>${i + 1}</td><td>${e(`${fmtDate(a.fromMs)} — ${fmtDate(a.toMs)}`)}</td><td>${e(ABSENCE_KIND_RU[a.kind] ?? a.kind)}</td></tr>`)
          .join('')}</tbody></table>`
      : '<div class="muted">Отпусков нет.</div>';

    const historyHtml = card && card.entries.length
      ? `<table><thead><tr><th>№</th><th>Дата</th><th>Позиция</th><th>Кол-во</th><th>Дата возврата</th><th>Износ, %</th></tr></thead><tbody>${[...card.entries]
          .sort((a, b) => b.issuedAt - a.issuedAt)
          .map((row, i) => `<tr><td>${i + 1}</td><td>${e(fmtDate(row.issuedAt))}</td><td>${e(nomName(row.nomenclatureId))}</td><td style="text-align:right;">${row.qty}</td><td>${e(fmtDate(row.returnedAt ?? null))}</td><td style="text-align:right;">${row.wearPercent == null ? '—' : e(row.wearPercent)}</td></tr>`)
          .join('')}</tbody></table>`
      : '<div class="muted">Выдач пока не было.</div>';

    const sign = `<div style="margin-top:18px;">
  <div><b>Выдал (кладовщик):</b> ______________________ (Ф.И.О., подпись)</div>
  <div style="margin-top:10px;"><b>Получил:</b> ______________________ (Ф.И.О., подпись)</div>
</div>`;

    const sections: PrintSection[] = [
      { id: 'title', title: 'Заголовок', html: `<div style="text-align:center;font-size:18px;font-weight:700;">${e(title)}</div>`, hideTitle: true },
      { id: 'main', title: 'Сотрудник', html: head },
      { id: 'norms', title: 'Наборы норм', html: normsHtml },
      { id: 'due', title: 'Сроки следующих выдач', html: dueHtml },
      { id: 'absences', title: 'Отпуска (сдвигают сроки носки)', html: absenceHtml },
      { id: 'history', title: 'История выдач', html: historyHtml },
      { id: 'sign', title: 'Подписи', html: sign },
    ];
    return { title, sections };
  }

  function printCard() {
    const form = buildCardForm();
    openPrintPreview({
      title: form.title,
      sections: form.sections,
      printHeader: { title: form.title, meta: `Напечатано: ${formatMomentLabel(new Date())}` },
    });
  }

  async function exportCardToWord() {
    const form = buildCardForm();
    await window.matrica.exports.card({ title: form.title, fileBaseName: form.title, sections: form.sections });
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {props.onBack ? (
        <div>
          <Button variant="ghost" onClick={props.onBack}>
            ← К списку карточек
          </Button>
        </div>
      ) : null}

      {/* Вид карточки: спецодежда и мыло — разные следы выдачи (промты КАРМАНА #21/#26). */}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <span style={{ color: 'var(--muted)', fontSize: 12 }}>Вид карточки:</span>
        {(['workwear', 'soap'] as PpeKind[]).map((k) => (
          <Button key={k} variant={kind === k ? 'primary' : 'ghost'} onClick={() => setKind(k)} disabled={busy}>
            {PPE_KIND_RU[k]}
          </Button>
        ))}
        {kind === 'soap' ? (
          <span style={{ color: 'var(--muted)', fontSize: 12 }}>норма мыла одна на всех — выдаётся отдельно от спецодежды</span>
        ) : null}
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {/* Нейросеть в разделе (промт КАРМАНА #176, разрез 4): кнопка в панели действий
            карточки, рядом с прочими действиями. */}
        <AiSectionButton section="ppe_cards" />
        <Button variant="ghost" onClick={() => printCard()} disabled={busy}>
          Печать
        </Button>
        <Button variant="ghost" onClick={() => void exportCardToWord()} disabled={busy}>
          В Word
        </Button>
        <Button variant="ghost" onClick={() => printPersonalCard()} disabled={busy}>
          Печать по форме приказа
        </Button>
        <Button variant="ghost" onClick={() => printIssueCard()} disabled={busy}>
          Карточка выдачи
        </Button>
        <Button variant="ghost" onClick={() => void exportPersonalCardToWord()} disabled={busy}>
          Форма приказа в Word
        </Button>
        <Button variant="ghost" onClick={() => void exportOneC('norms')} disabled={busy}>
          Выгрузка для 1С (нормы)
        </Button>
        <Button variant="ghost" onClick={() => void exportOneC('issues')} disabled={busy}>
          Выгрузка для 1С (выдача)
        </Button>
        {canEdit ? (
          <Button variant="ghost" onClick={() => void savePrintTemplate()} disabled={busy}>
            Сохранить шаблон печати
          </Button>
        ) : null}
        <MailSendButton
          subject={`Личная карточка СИЗ: ${employeeLabel}`}
          summary={[
            `Личная карточка СИЗ: ${employeeLabel}`,
            sizesSummary(sizes) ? `Размеры: ${sizesSummary(sizes)}` : 'Размеры не заполнены',
            `Позиций по нормам: ${merged.length}`,
          ]}
          body={(() => {
            const form = buildCardForm();
            return printSectionsToText(form.sections);
          })()}
          attachment={() => {
            const form = buildCardForm();
            return {
              kind: 'card',
              spec: { title: form.title, fileBaseName: form.title, sections: form.sections },
            };
          }}
        />
        {canEdit && cardMissing ? (
          <Button variant="primary" onClick={() => void openCard()} disabled={busy}>
            Завести карточку
          </Button>
        ) : null}
        {props.onOpenEmployee ? (
          <Button
            variant="outline"
            onClick={() => {
              if (!employeeEntityId) {
                setStatus('Карточка сотрудника не найдена по табельному номеру — перехода нет');
                return;
              }
              props.onOpenEmployee?.(employeeEntityId);
            }}
            disabled={busy || !employeeEntityId}
          >
            Открыть карточку сотрудника
          </Button>
        ) : null}
      </div>

      {cardMissing ? (
        <SectionCard title={`Карточка: ${employeeLabel}`}>
          <div style={{ color: 'var(--muted)' }}>
            Карточка СИЗ на этого сотрудника ещё не заведена. Её заводит первая выдача — или кнопка «Завести карточку».
          </div>
        </SectionCard>
      ) : null}

      {!card && !cardMissing ? (
        <SectionCard title="Личная карточка СИЗ">
          <div style={{ color: 'var(--muted)' }}>{busy ? 'Загружаем карточку…' : 'Карточка не найдена.'}</div>
        </SectionCard>
      ) : null}

      {/*
        Личная карточка по форме приложения №3 — самостоятельный документ, а не часть
        карточки выдачи: показываем её ВСЕГДА, даже если выдачи ещё не было (иначе
        кладовщик не увидит форму, за которую отвечает). Назначение норм по должности
        требует карточки выдачи — без неё кнопка объясняет, что делать.
      */}
      <SectionCard title="Личная карточка СИЗ (форма приложения №3)">
        {personalCard ? (
          <>
            <div style={{ color: 'var(--muted)', fontSize: 12, marginBottom: 8 }}>
              Реквизиты подставляются из карточки сотрудника. Фамилия, имя и отчество — по частям, как в форме
              приказа; недостающие размеры дописывает кладовщик.
            </div>
            <table className="table" style={{ width: '100%' }}>
              <tbody>
                <tr>
                  <th style={{ textAlign: 'left', whiteSpace: 'nowrap' }}>Фамилия, имя, отчество</th>
                  <td>
                    {[personalCard.lastName, personalCard.firstName, personalCard.middleName]
                      .filter(Boolean)
                      .join(' ') || '—'}
                  </td>
                  <th style={{ textAlign: 'left', whiteSpace: 'nowrap' }}>Табельный номер</th>
                  <td>{personalCard.personnelNo || '—'}</td>
                </tr>
                <tr>
                  <th style={{ textAlign: 'left' }}>Структурное подразделение</th>
                  <td>{personalCard.departmentName || '—'}</td>
                  <th style={{ textAlign: 'left' }}>Профессия (должность)</th>
                  <td>{personalCard.postTitle || '—'}</td>
                </tr>
                <tr>
                  <th style={{ textAlign: 'left' }}>Пол</th>
                  <td>{personalCard.gender === 'M' ? 'М' : personalCard.gender === 'F' ? 'Ж' : '—'}</td>
                  <th style={{ textAlign: 'left' }}>Рост</th>
                  <td>{personalCard.height || '—'}</td>
                </tr>
                <tr>
                  <th style={{ textAlign: 'left' }}>Размеры</th>
                  <td colSpan={3}>
                    {personalCardSizeFields(personalCard).map(({ label, value }) => (
                      <span key={label} style={{ marginRight: 14 }}>
                        {label}: {value || '—'}
                      </span>
                    ))}
                  </td>
                </tr>
                <tr>
                  <th style={{ textAlign: 'left' }}>Дата поступления на работу</th>
                  <td>{fmtDate(personalCard.hireDate)}</td>
                  <th style={{ textAlign: 'left' }}>Дата изменения профессии (должности) или перевода</th>
                  <td>{fmtDate(personalCard.positionChangedDate)}</td>
                </tr>
              </tbody>
            </table>
            {canEdit ? (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
                {kind === 'workwear' ? (
                  <Button variant="primary" onClick={() => void assignNormsByPost()} disabled={busy}>
                    Назначить нормы по должности
                  </Button>
                ) : (
                  <span style={{ color: 'var(--muted)', fontSize: 12 }}>
                    Нормы по должности — это приказ о спецодежде. Для мыла норма своя, заводится из карточки.
                  </span>
                )}
              </div>
            ) : null}
            {postWarning ? (
              <div style={{ color: 'var(--warn, #b45309)', fontSize: 12, marginTop: 8 }}>{postWarning}</div>
            ) : null}
          </>
        ) : (
          <div style={{ color: 'var(--muted)' }}>
            {busy ? 'Загружаем личную карточку…' : 'Личная карточка не заведена.'}
          </div>
        )}
      </SectionCard>

      {/*
        Данные сотрудника: подтянуты в карточку СИЗ из карточки сотрудника — здесь же и
        правятся. Пишем ТУДА ЖЕ (в карточку сотрудника): своя копия в карточке СИЗ развела
        бы значения. Право — то же, что и в карточке сотрудника, без него поля только для
        чтения (промт КАРМАНА #40).
      */}
      <SectionCard title="Данные сотрудника">
        <div style={{ color: 'var(--muted)', fontSize: 12, marginBottom: 8 }}>
          Подразделение и размеры берутся из карточки сотрудника. Правка идёт туда же — в карточку
          сотрудника: своя копия здесь развела бы значения.
        </div>
        {employeeLink?.ambiguous ? (
          <div style={{ color: 'var(--warn, #b45309)', fontSize: 12 }}>
            На табельный номер «{employeeLink.personnelNo}» найдено два сотрудника — связь неоднозначна:
            и перехода, и правки нет. Разберите дубль сотрудников.
          </div>
        ) : !employeeEntityId ? (
          <div style={{ color: 'var(--muted)' }}>
            Карточка сотрудника по табельному номеру не найдена — править нельзя.
          </div>
        ) : (
          <>
            <FormGrid>
              <FormField label="Структурное подразделение">
                <SearchSelect
                  value={departmentDraft}
                  options={departmentOptions}
                  placeholder="Подразделение"
                  showAllWhenEmpty
                  onChange={setDepartmentDraft}
                  disabled={!canEditDepartment}
                />
              </FormField>
              <FormField label="Размер одежды">
                <Input
                  value={sizeDrafts.clothes}
                  onChange={(e) => setSizeDrafts((s) => ({ ...s, clothes: e.target.value }))}
                  disabled={!canEditSizes}
                  placeholder="не заполнен"
                />
              </FormField>
              <FormField label="Размер обуви">
                <Input
                  value={sizeDrafts.shoes}
                  onChange={(e) => setSizeDrafts((s) => ({ ...s, shoes: e.target.value }))}
                  disabled={!canEditSizes}
                  placeholder="не заполнен"
                />
              </FormField>
              <FormField label="Рост">
                <Input
                  value={sizeDrafts.height}
                  onChange={(e) => setSizeDrafts((s) => ({ ...s, height: e.target.value }))}
                  disabled={!canEditSizes}
                  placeholder="не заполнен"
                />
              </FormField>
            </FormGrid>
            {personalCard?.departmentName && personalCard.departmentName !== departmentLabel ? (
              <div style={{ color: 'var(--muted)', fontSize: 12, marginTop: 6 }}>
                В импорте ЗУП указано подразделение «{personalCard.departmentName}» — оно не совпадает с
                карточкой сотрудника.
              </div>
            ) : null}
            {canEditSizes || canEditDepartment ? (
              <div style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'center' }}>
                <Button variant="primary" onClick={() => void saveEmployeeData()} disabled={busy}>
                  Сохранить в карточке сотрудника
                </Button>
                <span style={{ color: 'var(--muted)', fontSize: 12 }}>
                  {canEditSizes
                    ? 'Размеры и подразделение пишутся в карточку сотрудника — одна правда.'
                    : 'Размеры сохраняются в карточку сотрудника.'}
                </span>
              </div>
            ) : (
              <div style={{ color: 'var(--muted)', fontSize: 12, marginTop: 6 }}>
                Правка доступна с тем же правом, что и в карточке сотрудника.
              </div>
            )}
          </>
        )}
      </SectionCard>

      {card ? (
        <>
          <SectionCard title={`Карточка: ${employeeLabel}${closed ? ' (закрыта)' : ''}`}>
            <div style={{ color: 'var(--muted)', fontSize: 12, marginBottom: 8 }}>
              Открыта {fmtDate(card.openedAt)}
              {sizesSummary(sizes) ? ` · размеры: ${sizesSummary(sizes)}` : ' · размеры не заполнены'}
            </div>
            {!hasAnyNorms ? (
              <div style={{ color: 'var(--muted)' }}>Нормы не назначены.</div>
            ) : (
              <table className="table" style={{ width: '100%' }}>
                <thead>
                  <tr>
                    <RowNumberHeaderCell style={ROWNUM_STYLE} />
                    <th>Набор норм</th>
                    <th>Назначен</th>
                  </tr>
                </thead>
                <tbody>
                  {card.norms.map((n, i) => (
                    <tr key={n.normSetId}>
                      <RowNumberCell n={i + 1} style={ROWNUM_STYLE} />
                      <td>{n.name}</td>
                      <td>{fmtDate(n.assignedAt)}</td>
                    </tr>
                  ))}
                  {groupOnlyNormIds.map((id, gi) => (
                    <tr key={id}>
                      <RowNumberCell n={card.norms.length + gi + 1} style={ROWNUM_STYLE} />
                      <td>
                        {normOptions.find((o) => o.id === id)?.name ?? id}
                        <span style={{ color: 'var(--muted)', fontSize: 12 }}> · от группы</span>
                      </td>
                      <td>—</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {canEdit && !closed ? (
              <div style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'end' }}>
                <div style={{ flex: 1 }}>
                  <FormField label="Назначить набор">
                    <SearchSelect
                      value={normToAssign}
                      options={normOptions
                        .filter((o) => (o.kind ?? 'workwear') === kind)
                        .filter((o) => !card.norms.some((n) => n.normSetId === o.id))
                        .map((o) => ({
                          id: o.id,
                          label: o.name,
                          ...(o.postTitle ? { hintText: o.postTitle } : {}),
                          searchText: `${o.name} ${o.postTitle ?? ''}`,
                        }))}
                      placeholder="Набор норм"
                      showAllWhenEmpty
                      onChange={setNormToAssign}
                    />
                  </FormField>
                </div>
                <Button variant="primary" onClick={() => void assignNorm()} disabled={busy || !normToAssign}>
                  Назначить
                </Button>
                <Button variant="ghost" tone="danger" onClick={() => void closeCard()} disabled={busy}>
                  Закрыть карточку
                </Button>
              </div>
            ) : null}
          </SectionCard>

          {canEdit && !closed ? (
            <SectionCard title="Набор из позиций карточки">
              <div style={{ color: 'var(--muted)', fontSize: 12, marginBottom: 8 }}>
                Набор заводится прямо из карточки — без ручной правки приказа. Позиции взяты из норм карточки;
                добавьте свою (например «Мыло»). Набор сразу назначается карточке
                {kind === 'soap' ? ' и всем карточкам по мылу' : ''}.
              </div>
              <FormGrid>
                <FormField label="Название набора">
                  <Input value={newSetName} onChange={(e) => setNewSetName(e.target.value)} placeholder="Мыло — всем" />
                </FormField>
              </FormGrid>
              {newSetLines.length > 0 ? (
                <table className="table" style={{ width: '100%', marginBottom: 8 }}>
                  <thead>
                    <tr>
                      <RowNumberHeaderCell style={ROWNUM_STYLE} />
                      <th>Позиция</th>
                      <th style={{ width: 90 }}>Кол-во</th>
                      <th style={{ width: 110 }}>Носка, мес</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {newSetLines.map((l, i) => (
                      <tr key={`${l.nomenclatureId}-${i}`}>
                        <RowNumberCell n={i + 1} style={ROWNUM_STYLE} />
                        <td>{nomName(l.nomenclatureId)}</td>
                        <td>
                          <Input
                            value={l.qty}
                            onChange={(e) => setNewSetLines((prev) => prev.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))}
                            inputMode="numeric"
                          />
                        </td>
                        <td>
                          <Input
                            value={l.wearMonths}
                            onChange={(e) => setNewSetLines((prev) => prev.map((x, j) => (j === i ? { ...x, wearMonths: e.target.value } : x)))}
                            inputMode="numeric"
                            placeholder="—"
                          />
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <Button variant="ghost" tone="danger" onClick={() => setNewSetLines((prev) => prev.filter((_, j) => j !== i))} disabled={busy}>
                            Убрать
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <div style={{ color: 'var(--muted)', marginBottom: 8 }}>В карточке нет позиций — добавьте свою ниже.</div>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 2fr) 90px 110px auto', gap: 8, alignItems: 'end' }}>
                <FormField label="Позиция">
                  <SearchSelect value={newSetNom} options={nomenclatureOptions} placeholder="Выберите позицию" showAllWhenEmpty onChange={setNewSetNom} />
                </FormField>
                <FormField label="Кол-во">
                  <Input value={newSetQty} onChange={(e) => setNewSetQty(e.target.value)} inputMode="numeric" />
                </FormField>
                <FormField label="Носка, мес">
                  <Input value={newSetWear} onChange={(e) => setNewSetWear(e.target.value)} inputMode="numeric" />
                </FormField>
                <Button
                  variant="ghost"
                  onClick={() => {
                    if (!newSetNom) {
                      setStatus('Выберите позицию');
                      return;
                    }
                    setNewSetLines((prev) => [...prev, { nomenclatureId: newSetNom, qty: newSetQty, wearMonths: newSetWear }]);
                    setNewSetNom(null);
                    setNewSetQty('1');
                  }}
                  disabled={busy}
                >
                  + Позиция
                </Button>
              </div>
              <div style={{ marginTop: 12 }}>
                <Button variant="primary" onClick={() => void createSetFromCard()} disabled={busy}>
                  Завести набор и назначить
                </Button>
              </div>
            </SectionCard>
          ) : null}

          <SectionCard title="Сроки следующих выдач">
            {upcoming.length === 0 ? (
              <div style={{ color: 'var(--muted)' }}>Нет назначенных норм — сроки считать не из чего.</div>
            ) : (
              <table className="table" style={{ width: '100%' }}>
                <thead>
                  <tr>
                    <RowNumberHeaderCell style={ROWNUM_STYLE} />
                    <th>Позиция</th>
                    <th style={{ textAlign: 'right' }}>Кол-во</th>
                    <th>Последняя выдача</th>
                    <th>Следующая</th>
                    <th>Состояние</th>
                  </tr>
                </thead>
                <tbody>
                  {upcoming.map((u, i) => (
                    <tr key={u.nomenclatureId} style={u.status === 'overdue' ? { background: 'var(--danger-soft, rgba(200,0,0,0.06))' } : undefined}>
                      <RowNumberCell n={i + 1} style={ROWNUM_STYLE} />
                      <td>{nomName(u.nomenclatureId)}</td>
                      <td style={{ textAlign: 'right' }}>{u.qty}</td>
                      <td>{fmtDate(u.lastIssuedAt)}</td>
                      <td>
                        {fmtDate(u.nextDueAt)}
                        {u.lastIssuedAt != null && u.nextDueAt != null && u.wearMonths != null
                          ? (() => {
                              const days = Math.round((u.nextDueAt - addWearMonths(u.lastIssuedAt, u.wearMonths)) / PPE_DAY_MS);
                              return days > 0 ? <div style={{ color: 'var(--muted)', fontSize: 12 }}>+{days} дн. отпуск</div> : null;
                            })()
                          : null}
                      </td>
                      <td>{STATUS_RU[u.status]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {props.canIssue && !closed ? (
              <div style={{ marginTop: 8 }}>
                <Button variant="primary" onClick={() => setIssueOpen(true)} disabled={busy}>
                  Выдать СИЗ
                </Button>
              </div>
            ) : null}
          </SectionCard>

          <SectionCard title="Сроки носки по позициям">
            {rowsWithoutPeriod.length === 0 ? (
              <div style={{ color: 'var(--muted)' }}>
                Незаданных сроков нет: у всех позиций срок либо задан приказом, либо проставлен кладовщиком.
              </div>
            ) : (
              <table className="table" style={{ width: '100%' }}>
                <thead>
                  <tr>
                    <th>Позиция</th>
                    <th style={{ textAlign: 'right' }}>Кол-во на год</th>
                    <th style={{ width: 140 }}>Срок носки, мес.</th>
                    <th style={{ width: 120 }} />
                  </tr>
                </thead>
                <tbody>
                  {rowsWithoutPeriod.map((r) => (
                    <tr key={r.id}>
                      <td>{r.name}</td>
                      <td style={{ textAlign: 'right' }}>{r.qtyText}</td>
                      <td>
                        <Input
                          type="number"
                          min={1}
                          placeholder="мес."
                          value={periodDrafts[r.id] ?? ''}
                          onChange={(e) => setPeriodDrafts((prev) => ({ ...prev, [r.id]: e.target.value }))}
                        />
                      </td>
                      <td>
                        <Button onClick={() => void saveWearPeriod(r)} disabled={busy}>
                          Сохранить
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <div style={{ marginTop: 8, color: 'var(--muted)', fontSize: 12 }}>
              Срок проставляет кладовщик: в приказе у годовой нормы («1 шт.», «12 пар») срока нет, а выводить
              его из количества нельзя — «срок носки» и «количество на год» это разные величины. Срок действует
              на всех сотрудников профессии.
            </div>
          </SectionCard>

          <SectionCard title="Отпуска (сдвигают сроки носки)">
            {absences.length === 0 ? (
              <div style={{ color: 'var(--muted)' }}>Отпусков нет.</div>
            ) : (
              <table className="table" style={{ width: '100%' }}>
                <thead>
                  <tr>
                    <RowNumberHeaderCell style={ROWNUM_STYLE} />
                    <th>Период</th>
                    <th>Вид</th>
                    {canEdit && !closed ? <th /> : null}
                  </tr>
                </thead>
                <tbody>
                  {[...absences].sort((a, b) => b.fromMs - a.fromMs).map((a, i) => (
                    <tr key={a.id}>
                      <RowNumberCell n={i + 1} style={ROWNUM_STYLE} />
                      <td>
                        {fmtDate(a.fromMs)} — {fmtDate(a.toMs)}
                      </td>
                      <td>{ABSENCE_KIND_RU[a.kind] ?? a.kind}</td>
                      {canEdit && !closed ? (
                        <td style={{ textAlign: 'right' }}>
                          <Button variant="ghost" onClick={() => void removeAbsence(a)} disabled={busy}>
                            Убрать
                          </Button>
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {canEdit && !closed ? (
              <div style={{ display: 'grid', gridTemplateColumns: '160px 160px auto', gap: 8, alignItems: 'end', marginTop: 8 }}>
                <FormField label="С">
                  <Input type="date" value={absenceFrom} onChange={(e) => setAbsenceFrom(e.target.value)} />
                </FormField>
                <FormField label="По">
                  <Input type="date" value={absenceTo} onChange={(e) => setAbsenceTo(e.target.value)} />
                </FormField>
                <Button variant="primary" style={{ justifySelf: 'start' }} onClick={() => void addAbsence()} disabled={busy}>
                  Добавить отпуск
                </Button>
              </div>
            ) : null}
          </SectionCard>

          {issueOpen ? (
            <SectionCard title="Выдача">
              {sizesSummary(sizes) ? (
                <div style={{ color: 'var(--muted)', fontSize: 12, marginBottom: 8 }}>Размер сотрудника: {sizesSummary(sizes)}</div>
              ) : null}
              <FormGrid>
                <FormField label="Склад выдачи">
                  <SearchSelect value={issueWarehouse} options={warehouses} placeholder="Склад" showAllWhenEmpty onChange={setIssueWarehouse} />
                </FormField>
              </FormGrid>
              {issueLines.map((l, i) => (
                <div key={i} style={{ display: 'grid', gridTemplateColumns: '1fr 110px auto', gap: 8, alignItems: 'end', marginTop: 8 }}>
                  <FormField label={i === 0 ? 'Позиция' : ''}>
                    <SearchSelect
                      value={l.nomenclatureId || null}
                      options={merged.map((m) => ({
                        id: m.nomenclatureId,
                        label: nomName(m.nomenclatureId),
                        searchText: nomName(m.nomenclatureId),
                        ...(hintedIds.has(m.nomenclatureId) ? { hintText: 'размер сотрудника' } : {}),
                      }))}
                      placeholder="Позиция из норм"
                      showAllWhenEmpty
                      onChange={(next) => setIssueLines((prev) => prev.map((p, j) => (j === i ? { ...p, nomenclatureId: next ?? '' } : p)))}
                    />
                  </FormField>
                  <FormField label={i === 0 ? 'Кол-во' : ''}>
                    <Input
                      value={l.qty}
                      inputMode="numeric"
                      onChange={(e) => setIssueLines((prev) => prev.map((p, j) => (j === i ? { ...p, qty: e.target.value } : p)))}
                    />
                    {kind === 'soap' && l.nomenclatureId ? (
                      <div style={{ color: 'var(--muted)', fontSize: 12 }}>
                        {(() => {
                          const rem = remainderOf(l.nomenclatureId);
                          if (!rem) return 'нет в норме по мылу';
                          return `по норме осталось ${rem.remaining} шт за ${rem.periodMonths} мес.`;
                        })()}
                      </div>
                    ) : null}
                  </FormField>
                  <Button variant="ghost" onClick={() => setIssueLines((prev) => prev.filter((_, j) => j !== i))} disabled={busy || issueLines.length <= 1}>
                    Убрать
                  </Button>
                </div>
              ))}
              <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                <Button variant="ghost" onClick={() => setIssueLines((prev) => [...prev, { nomenclatureId: '', qty: '1' }])} disabled={busy}>
                  + Позиция
                </Button>
                <Button variant="primary" onClick={() => void doIssue()} disabled={busy}>
                  Выдать и провести
                </Button>
                <Button variant="ghost" onClick={() => setIssueOpen(false)} disabled={busy}>
                  Отмена
                </Button>
              </div>
            </SectionCard>
          ) : null}

          <SectionCard title="История выдач">
            {card.entries.length === 0 ? (
              <div style={{ color: 'var(--muted)' }}>Выдач пока не было.</div>
            ) : (
              <>
                <ListCount total={card.entries.length} shown={card.entries.length} />
                <table className="table" style={{ width: '100%' }}>
                  <thead>
                    <tr>
                      <RowNumberHeaderCell style={ROWNUM_STYLE} />
                      <th>Дата</th>
                      <th>Позиция</th>
                      <th style={{ textAlign: 'right' }}>Кол-во</th>
                      <th>Дата возврата</th>
                      <th style={{ textAlign: 'right' }}>Износ, %</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {[...card.entries].sort((a, b) => b.issuedAt - a.issuedAt).map((e, i) => (
                      <tr key={e.id}>
                        <RowNumberCell n={i + 1} style={ROWNUM_STYLE} />
                        <td>{fmtDate(e.issuedAt)}</td>
                        <td>{nomName(e.nomenclatureId)}</td>
                        <td style={{ textAlign: 'right' }}>{e.qty}</td>
                        <td>{fmtDate(e.returnedAt ?? null)}</td>
                        <td style={{ textAlign: 'right' }}>{e.wearPercent ?? '—'}</td>
                        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                          {props.canEdit ? (
                            e.returnedAt == null ? (
                              <Button variant="ghost" onClick={() => void markReturned(e.id)} disabled={busy}>
                                Получил обратно
                              </Button>
                            ) : (
                              <Button variant="ghost" onClick={() => void undoReturn(e.id)} disabled={busy}>
                                Снять отметку
                              </Button>
                            )
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </SectionCard>
        </>
      ) : null}

      {status ? <div style={{ color: status.startsWith('Ошибка') ? 'var(--danger, #b00)' : 'var(--muted)' }}>{status}</div> : null}

      {printFormsOpen ? (
        <PrintFormsDialog
          title={personalCardTitle}
          entityKey="ppe_card"
          buildSections={() => personalCardSections}
          fallbackLayout={printTemplate}
          canEdit={props.canEdit}
          canEditShared={props.canEditSharedTemplates === true}
          onClose={() => setPrintFormsOpen(false)}
        />
      ) : null}
    </div>
  );
}
