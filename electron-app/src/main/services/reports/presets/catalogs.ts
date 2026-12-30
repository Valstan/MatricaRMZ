
import { isNull } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import {
  STATUS_CODES,
  isEavFlagSet,
  computeObjectProgress,
  type ReportCellValue,
  type ReportPresetFilters,
  type ReportPresetPreviewResult,
  employmentStatusLabelRu,
  resolveEmploymentStatusCode,
  pickHumanText,
  } from '@matricarmz/shared';









import { toNumber, normalizeText, asArray, asBool, asNumberOrNull, readPeriod, msToDate } from '../format.js';
import { getPreset, getWorkshops, loadSnapshot, getIdsByType, type ReportBuildContext } from '../context.js';
import {
  buildOptions,
  buildCounterpartyOptions,
  resolveCounterpartyLabel,
  UNKNOWN_ENTITY_LABEL,
  NOT_SPECIFIED_LABEL,
} from '../options.js';
import { collectContractTotals, collectContractEngineQty } from './contracts.js';
import { listDirectoryServices } from '../../directoryServicesReplica.js';
import { erpToolInstances } from '../../../database/schema.js';

export async function buildEmployeesRosterReport(
  db: BetterSQLite3Database,
  filters: ReportPresetFilters | undefined,
  ctx?: ReportBuildContext,
): Promise<ReportPresetPreviewResult> {
  const period = readPeriod(filters);
  const departmentFilter = asArray(filters?.departmentIds);
  const workshopFilter = asArray(filters?.workshopIds);
  const employmentFilter = normalizeText(filters?.employmentStatus, 'all');
  const snapshot = await loadSnapshot(db);
  const departmentOptions = new Map(buildOptions(snapshot, 'department').map((o) => [o.value, o.label] as const));
  const workshopOptions = new Map((await getWorkshops(ctx)).map((row) => [row.id, row.name] as const));
  const rows: Array<Record<string, ReportCellValue>> = [];
  const periodStart = period.startMs ?? Number.NEGATIVE_INFINITY;

  for (const employeeId of getIdsByType(snapshot, 'employee')) {
    const attrs = snapshot.attrsByEntity.get(employeeId) ?? {};
    const hireDate = asNumberOrNull(attrs.hire_date);
    if (hireDate != null) {
      if (period.startMs != null && hireDate < period.startMs) continue;
      if (hireDate > period.endMs) continue;
    } else if (period.startMs != null) {
      continue;
    }

    const departmentId = normalizeText(attrs.department_id, '');
    const workshopId = normalizeText(attrs.workshop_id, '');
    if (
      (departmentFilter.length > 0 || workshopFilter.length > 0) &&
      !departmentFilter.includes(departmentId) &&
      !workshopFilter.includes(workshopId)
    ) continue;
    const terminationDate = asNumberOrNull(attrs.termination_date);
    const employmentCode = resolveEmploymentStatusCode(normalizeText(attrs.employment_status, ''), terminationDate);
    if (employmentFilter !== 'all' && employmentCode !== employmentFilter) continue;
    // Идентификатор в колонке «ФИО» — не подпись: у сотрудника без имени показываем это
    // прямо, иначе оператор принимает код за фамилию.
    const fullName =
      pickHumanText(
        attrs.full_name,
        [normalizeText(attrs.last_name, ''), normalizeText(attrs.first_name, ''), normalizeText(attrs.middle_name, '')]
          .filter(Boolean)
          .join(' ')
          .trim(),
      ) || UNKNOWN_ENTITY_LABEL;
    rows.push({
      fullName,
      personnelNumber: normalizeText(attrs.personnel_number, ''),
      position: normalizeText(attrs.role, ''),
      // Служебный ключ разреза: подытоги группируются ПО НЕМУ, а не по подписи ниже.
      // Иначе два подразделения, чьи карточки не доехали, слились бы в одну строку «Итого» —
      // подписи-то у них одинаковые. В колонки не входит, поэтому оператору не показывается
      // нигде: и таблица, и CSV, и 1С-XML, и «Мои отчёты» проецируют строго `columns`
      // (тот же приём — `_counterpartyKey` в «Потоке по контрагентам»).
      _departmentKey: departmentId,
      // Подпись — человеческая всегда. Идентификатор сюда не подставляется даже как
      // последний фолбэк: различать строки — работа ключа выше, а не текста в ячейке.
      departmentName:
        departmentOptions.get(departmentId) ??
        (pickHumanText(attrs.department) || (departmentId ? UNKNOWN_ENTITY_LABEL : NOT_SPECIFIED_LABEL)),
      // Цех приходит с сервера; при недоступном бэкенде карта пуста.
      workshopName: pickHumanText(workshopOptions.get(workshopId)) || (workshopId ? UNKNOWN_ENTITY_LABEL : ''),
      structureKind: workshopId ? 'Цех' : departmentId ? 'Подразделение' : 'Не назначено',
      structureName:
        pickHumanText(workshopOptions.get(workshopId), departmentOptions.get(departmentId), attrs.department) ||
        NOT_SPECIFIED_LABEL,
      birthDate: asNumberOrNull(attrs.birth_date),
      birthday: (() => {
        const birthDate = asNumberOrNull(attrs.birth_date);
        if (birthDate == null) return '';
        return new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit' }).format(new Date(birthDate));
      })(),
      hireDate,
      terminationDate,
      employmentStatus: employmentStatusLabelRu(employmentCode),
    });
  }

  rows.sort(
    (a, b) =>
      String(a.departmentName ?? '').localeCompare(String(b.departmentName ?? ''), 'ru') ||
      String(a.fullName ?? '').localeCompare(String(b.fullName ?? ''), 'ru'),
  );

  // Ключ — идентификатор подразделения, подпись живёт рядом: разные подразделения не сливаются
  // из-за одинакового текста, а одинаковый текст на разных строках честно повторяется.
  const totalsByDepartment = new Map<
    string,
    { label: string; totals: { employees: number; workingEmployees: number; firedEmployees: number } }
  >();
  let firedInPeriod = 0;
  for (const row of rows) {
    const groupKey = normalizeText(row._departmentKey, '');
    const entry = totalsByDepartment.get(groupKey) ?? {
      label: normalizeText(row.departmentName, NOT_SPECIFIED_LABEL),
      totals: { employees: 0, workingEmployees: 0, firedEmployees: 0 },
    };
    const current = entry.totals;
    current.employees += 1;
    if (String(row.employmentStatus) === 'уволен') current.firedEmployees += 1;
    else current.workingEmployees += 1;
    totalsByDepartment.set(groupKey, entry);

    const terminationDate = asNumberOrNull(row.terminationDate);
    if (terminationDate != null && terminationDate >= periodStart && terminationDate <= period.endMs) firedInPeriod += 1;
  }

  const preset = getPreset('employees_roster');
  return {
    ok: true,
    presetId: 'employees_roster',
    title: preset.title,
    subtitle: `${msToDate(period.startMs)} — ${msToDate(period.endMs)}`,
    columns: preset.columns,
    rows,
    totals: {
      employees: rows.length,
      workingEmployees: rows.filter((row) => String(row.employmentStatus) === 'работает').length,
      firedEmployees: rows.filter((row) => String(row.employmentStatus) === 'уволен').length,
      firedInPeriod,
    },
    totalsByGroup: Array.from(totalsByDepartment.values())
      .map(({ label, totals }) => ({ group: label, totals }))
      .sort((a, b) => a.group.localeCompare(b.group, 'ru')),
    generatedAt: Date.now(),
  };
}

export async function buildOrganizationStructureReport(
  db: BetterSQLite3Database,
  filters: ReportPresetFilters | undefined,
  ctx?: ReportBuildContext,
): Promise<ReportPresetPreviewResult> {
  const snapshot = await loadSnapshot(db);
  const kindFilter = normalizeText(filters?.structureKind, 'all');
  const includeInactive = asBool(filters?.includeInactive);
  const includeEmpty = filters?.includeEmpty !== false;
  const departments = buildOptions(snapshot, 'department');
  const workshops = await getWorkshops(ctx);
  const counts = new Map<string, { employees: number; workingEmployees: number; firedEmployees: number }>();

  for (const employeeId of getIdsByType(snapshot, 'employee')) {
    const attrs = snapshot.attrsByEntity.get(employeeId) ?? {};
    const structureId = normalizeText(attrs.workshop_id, '') || normalizeText(attrs.department_id, '');
    if (!structureId) continue;
    const terminationDate = asNumberOrNull(attrs.termination_date);
    const status = resolveEmploymentStatusCode(normalizeText(attrs.employment_status, ''), terminationDate);
    const current = counts.get(structureId) ?? { employees: 0, workingEmployees: 0, firedEmployees: 0 };
    current.employees += 1;
    if (status === 'fired') current.firedEmployees += 1;
    else current.workingEmployees += 1;
    counts.set(structureId, current);
  }

  const rows: Array<Record<string, ReportCellValue>> = [];
  if (kindFilter === 'all' || kindFilter === 'workshop') {
    for (const workshop of workshops) {
      if (!includeInactive && !workshop.isActive) continue;
      const c = counts.get(workshop.id) ?? { employees: 0, workingEmployees: 0, firedEmployees: 0 };
      if (!includeEmpty && c.employees === 0) continue;
      rows.push({
        structureKind: 'Цех',
        code: workshop.code,
        name: workshop.name,
        ...c,
        isActive: workshop.isActive ? 'Да' : 'Нет',
      });
    }
  }
  if (kindFilter === 'all' || kindFilter === 'department') {
    for (const department of departments) {
      const attrs = snapshot.attrsByEntity.get(department.value) ?? {};
      const c = counts.get(department.value) ?? { employees: 0, workingEmployees: 0, firedEmployees: 0 };
      if (!includeEmpty && c.employees === 0) continue;
      rows.push({
        structureKind: 'Подразделение',
        code: normalizeText(attrs.code, ''),
        name: department.label,
        ...c,
        isActive: 'Да',
      });
    }
  }
  rows.sort(
    (a, b) =>
      String(a.structureKind).localeCompare(String(b.structureKind), 'ru') ||
      String(a.name).localeCompare(String(b.name), 'ru', { numeric: true }),
  );
  const preset = getPreset('organization_structure');
  return {
    ok: true,
    presetId: 'organization_structure',
    title: preset.title,
    subtitle: 'Цеха и подразделения предприятия · численность по каждой единице',
    columns: preset.columns,
    rows,
    totals: {
      structures: rows.length,
      employees: rows.reduce((sum, row) => sum + toNumber(row.employees), 0),
      workingEmployees: rows.reduce((sum, row) => sum + toNumber(row.workingEmployees), 0),
      firedEmployees: rows.reduce((sum, row) => sum + toNumber(row.firedEmployees), 0),
    },
    generatedAt: Date.now(),
  };
}

export async function buildToolsInventoryReport(
  db: BetterSQLite3Database,
  filters: ReportPresetFilters | undefined,
): Promise<ReportPresetPreviewResult> {
  const period = readPeriod(filters);
  const departmentFilter = asArray(filters?.departmentIds);
  const statusFilter = normalizeText(filters?.status, 'all');
  const snapshot = await loadSnapshot(db);
  const departmentOptions = new Map(buildOptions(snapshot, 'department').map((o) => [o.value, o.label] as const));
  const rows: Array<Record<string, ReportCellValue>> = [];
  const tools = await db
    .select()
    .from(erpToolInstances)
    .where(isNull(erpToolInstances.deletedAt))
    .limit(20_000);

  for (const tool of tools) {
    const receivedAt = tool.receivedAt ?? null;
    if (receivedAt != null) {
      if (period.startMs != null && receivedAt < period.startMs) continue;
      if (receivedAt > period.endMs) continue;
    } else if (period.startMs != null) {
      continue;
    }

    const departmentId = tool.departmentId ? String(tool.departmentId) : '';
    if (departmentFilter.length > 0 && (!departmentId || !departmentFilter.includes(departmentId))) continue;

    const retiredAt = tool.retiredAt ?? null;
    const inventoryStatus = retiredAt != null && retiredAt > 0 ? 'retired' : 'in_inventory';
    if (statusFilter !== 'all' && statusFilter !== inventoryStatus) continue;

    rows.push({
      toolNumber: normalizeText(tool.toolNumber, ''),
      name: normalizeText(tool.name, '') || UNKNOWN_ENTITY_LABEL,
      serialNumber: normalizeText(tool.serialNumber, ''),
      // Ключ группировки подытогов (:271) — см. оговорку выше.
      departmentName: departmentOptions.get(departmentId) ?? normalizeText(departmentId, NOT_SPECIFIED_LABEL),
      receivedAt,
      retiredAt,
      retireReason: normalizeText(tool.retireReason, ''),
    });
  }

  rows.sort(
    (a, b) =>
      String(a.departmentName ?? '').localeCompare(String(b.departmentName ?? ''), 'ru') ||
      String(a.name ?? '').localeCompare(String(b.name ?? ''), 'ru') ||
      String(a.toolNumber ?? '').localeCompare(String(b.toolNumber ?? ''), 'ru'),
  );

  const totalsByDepartment = new Map<string, { tools: number; inInventory: number; retired: number }>();
  for (const row of rows) {
    const groupKey = normalizeText(row.departmentName, '(не указано)');
    const current = totalsByDepartment.get(groupKey) ?? { tools: 0, inInventory: 0, retired: 0 };
    current.tools += 1;
    if (row.retiredAt) current.retired += 1;
    else current.inInventory += 1;
    totalsByDepartment.set(groupKey, current);
  }

  const preset = getPreset('tools_inventory');
  return {
    ok: true,
    presetId: 'tools_inventory',
    title: preset.title,
    subtitle: `${msToDate(period.startMs)} — ${msToDate(period.endMs)}`,
    columns: preset.columns,
    rows,
    totals: {
      tools: rows.length,
      inInventory: rows.filter((row) => !row.retiredAt).length,
      retired: rows.filter((row) => Boolean(row.retiredAt)).length,
    },
    totalsByGroup: Array.from(totalsByDepartment.entries())
      .map(([group, totals]) => ({ group, totals }))
      .sort((a, b) => a.group.localeCompare(b.group, 'ru')),
    generatedAt: Date.now(),
  };
}

export async function buildServicesPricelistReport(
  db: BetterSQLite3Database,
  filters: ReportPresetFilters | undefined,
): Promise<ReportPresetPreviewResult> {
  const onlyLinkedParts = asBool(filters?.onlyLinkedParts);
  const [snapshot, services] = await Promise.all([loadSnapshot(db), listDirectoryServices(db)]);
  const partNames = new Map(
    getIdsByType(snapshot, 'part').map((partId) => {
      const attrs = snapshot.attrsByEntity.get(partId) ?? {};
      const label = pickHumanText(attrs.name, attrs.article) || UNKNOWN_ENTITY_LABEL;
      return [partId, label] as const;
    }),
  );
  const rows: Array<Record<string, ReportCellValue>> = [];

  for (const service of services) {
    // part_ids still lives in EAV — the strict directory_services has no column for it.
    const attrs = snapshot.attrsByEntity.get(service.id) ?? {};
    const partIds = asArray(attrs.part_ids);
    if (onlyLinkedParts && partIds.length === 0) continue;
    // Деталь, которой нет в справочнике, прежде печаталась идентификатором прямо в ряду с
    // названиями. Выкидывать её нельзя — оператор увидел бы меньше привязок, чем есть;
    // поэтому она честно занимает своё место, но человеческой подписью.
    const linkedParts = partIds
      .map((partId) => partNames.get(partId) ?? (normalizeText(partId, '') ? UNKNOWN_ENTITY_LABEL : ''))
      .filter(Boolean)
      .join(', ');
    rows.push({
      serviceName: pickHumanText(service.name) || UNKNOWN_ENTITY_LABEL,
      unit: normalizeText(service.unit, ''),
      priceRub: Math.max(0, toNumber(service.price)),
      linkedParts,
    });
  }

  rows.sort((a, b) => String(a.serviceName ?? '').localeCompare(String(b.serviceName ?? ''), 'ru'));
  const preset = getPreset('services_pricelist');
  return {
    ok: true,
    presetId: 'services_pricelist',
    title: preset.title,
    subtitle: onlyLinkedParts ? 'Только услуги с привязкой к деталям' : 'Полный каталог услуг',
    columns: preset.columns,
    rows,
    totals: {
      services: rows.length,
      avgAmountRub: rows.length > 0 ? rows.reduce((acc, row) => acc + toNumber(row.priceRub), 0) / rows.length : 0,
    },
    generatedAt: Date.now(),
  };
}

export async function buildProductsCatalogReport(db: BetterSQLite3Database): Promise<ReportPresetPreviewResult> {
  const snapshot = await loadSnapshot(db);
  const rows: Array<Record<string, ReportCellValue>> = [];

  for (const productId of getIdsByType(snapshot, 'product')) {
    const attrs = snapshot.attrsByEntity.get(productId) ?? {};
    rows.push({
      productName: pickHumanText(attrs.name) || UNKNOWN_ENTITY_LABEL,
      article: normalizeText(attrs.article, ''),
      unit: normalizeText(attrs.unit, ''),
      priceRub: Math.max(0, toNumber(attrs.price)),
    });
  }

  rows.sort((a, b) => String(a.productName ?? '').localeCompare(String(b.productName ?? ''), 'ru'));
  const preset = getPreset('products_catalog');
  return {
    ok: true,
    presetId: 'products_catalog',
    title: preset.title,
    subtitle: 'Полный каталог товаров',
    columns: preset.columns,
    rows,
    totals: {
      products: rows.length,
      avgAmountRub: rows.length > 0 ? rows.reduce((acc, row) => acc + toNumber(row.priceRub), 0) / rows.length : 0,
    },
    generatedAt: Date.now(),
  };
}

export async function buildPartsCompatibilityReport(
  db: BetterSQLite3Database,
  filters: ReportPresetFilters | undefined,
): Promise<ReportPresetPreviewResult> {
  const brandFilter = asArray(filters?.brandIds);
  const supplierFilter = asArray(filters?.supplierIds);
  const snapshot = await loadSnapshot(db);
  const brandOptions = new Map(buildOptions(snapshot, 'engine_brand').map((o) => [o.value, o.label] as const));
  const counterpartyOptions = new Map(buildCounterpartyOptions(snapshot).map((o) => [o.value, o.label] as const));
  const rows: Array<Record<string, ReportCellValue>> = [];
  const seenPartBrandPairs = new Set<string>();

  for (const linkId of getIdsByType(snapshot, 'part_engine_brand')) {
    const linkAttrs = snapshot.attrsByEntity.get(linkId) ?? {};
    const partId = normalizeText(linkAttrs.part_id, '');
    const brandId = normalizeText(linkAttrs.engine_brand_id, '');
    if (!partId || !brandId) continue;
    if (brandFilter.length > 0 && !brandFilter.includes(brandId)) continue;
    const partAttrs = snapshot.attrsByEntity.get(partId) ?? {};
    const supplierId = normalizeText(partAttrs.supplier_id, '');
    if (supplierFilter.length > 0 && (!supplierId || !supplierFilter.includes(supplierId))) continue;
    seenPartBrandPairs.add(`${partId}::${brandId}`);
    rows.push({
      partName: pickHumanText(partAttrs.name) || UNKNOWN_ENTITY_LABEL,
      article: normalizeText(partAttrs.article, ''),
      // Подпись — человеческая всегда. Прежний фолбэк `?? brandId` печатал оператору сам
      // идентификатор, когда марка в справочнике не нашлась (висячая ссылка): 49 строк из 840
      // на живой базе. Различать марки — работа `_brandId` ниже, а не текста в ячейке.
      engineBrand: brandOptions.get(brandId) ?? (pickHumanText(partAttrs.engine_brand) || UNKNOWN_ENTITY_LABEL),
      assemblyUnitNumber: normalizeText(linkAttrs.assembly_unit_number ?? partAttrs.assembly_unit_number, ''),
      qtyPerEngine: Math.max(0, toNumber(linkAttrs.quantity)),
      supplierName: supplierId ? resolveCounterpartyLabel(snapshot, counterpartyOptions, supplierId) : normalizeText(partAttrs.shop, ''),
      _partId: partId,
      _brandId: brandId,
    });
  }

  for (const partId of getIdsByType(snapshot, 'part')) {
    const attrs = snapshot.attrsByEntity.get(partId) ?? {};
    const brandIds = asArray(attrs.engine_brand_ids);
    if (brandIds.length === 0) continue;
    const qtyMapRaw = attrs.engine_brand_qty_map;
    const qtyMap = qtyMapRaw && typeof qtyMapRaw === 'object' && !Array.isArray(qtyMapRaw) ? (qtyMapRaw as Record<string, unknown>) : {};
    const supplierId = normalizeText(attrs.supplier_id, '');
    if (supplierFilter.length > 0 && (!supplierId || !supplierFilter.includes(supplierId))) continue;
    for (const brandId of brandIds) {
      if (!brandId) continue;
      if (brandFilter.length > 0 && !brandFilter.includes(brandId)) continue;
      const pairKey = `${partId}::${brandId}`;
      if (seenPartBrandPairs.has(pairKey)) continue;
      rows.push({
        partName: pickHumanText(attrs.name) || UNKNOWN_ENTITY_LABEL,
        article: normalizeText(attrs.article, ''),
        // Вторая ветка — марки из списка карточки детали; фолбэк тот же и по той же причине.
        engineBrand: brandOptions.get(brandId) ?? (pickHumanText(attrs.engine_brand) || UNKNOWN_ENTITY_LABEL),
        assemblyUnitNumber: normalizeText(attrs.assembly_unit_number, ''),
        qtyPerEngine: Math.max(0, toNumber(qtyMap[brandId])),
        supplierName: supplierId ? resolveCounterpartyLabel(snapshot, counterpartyOptions, supplierId) : normalizeText(attrs.shop, ''),
        _partId: partId,
        _brandId: brandId,
      });
    }
  }

  rows.sort(
    (a, b) =>
      String(a.engineBrand ?? '').localeCompare(String(b.engineBrand ?? ''), 'ru') ||
      String(a.partName ?? '').localeCompare(String(b.partName ?? ''), 'ru') ||
      String(a.assemblyUnitNumber ?? '').localeCompare(String(b.assemblyUnitNumber ?? ''), 'ru'),
  );

  const uniquePartIds = new Set<string>();
  const uniqueBrandIds = new Set<string>();
  const grouped = new Map<string, { label: string; partIds: Set<string>; totalQty: number }>();
  for (const row of rows) {
    const partId = normalizeText((row as any)._partId, '');
    const brandId = normalizeText((row as any)._brandId, '');
    if (partId) uniquePartIds.add(partId);
    if (brandId) uniqueBrandIds.add(brandId);
    // Разрез подытогов — по идентификатору марки, подпись живёт рядом (тот же приём, что у
    // подразделений). По подписи группировать нельзя: две марки, чьи карточки не доехали,
    // читаются одинаково — «(без названия)» — и слились бы в одну строку «Итого».
    const brandKey = brandId || '';
    const brandLabel = normalizeText(row.engineBrand, NOT_SPECIFIED_LABEL);
    const current = grouped.get(brandKey) ?? { label: brandLabel, partIds: new Set<string>(), totalQty: 0 };
    if (partId) current.partIds.add(partId);
    current.totalQty += Math.max(0, toNumber(row.qtyPerEngine));
    grouped.set(brandKey, current);
  }

  for (const row of rows) {
    delete (row as any)._partId;
    delete (row as any)._brandId;
  }

  const preset = getPreset('parts_compatibility');
  return {
    ok: true,
    presetId: 'parts_compatibility',
    title: preset.title,
    subtitle: rows.length > 0 ? `Строк: ${rows.length}` : 'Нет данных',
    columns: preset.columns,
    rows,
    totals: {
      parts: uniquePartIds.size,
      brands: uniqueBrandIds.size,
      totalQty: rows.reduce((acc, row) => acc + Math.max(0, toNumber(row.qtyPerEngine)), 0),
    },
    totalsByGroup: Array.from(grouped.values())
      .map((value) => ({
        group: value.label,
        totals: {
          parts: value.partIds.size,
          totalQty: Math.round(value.totalQty * 100) / 100,
        },
      }))
      .sort((a, b) => a.group.localeCompare(b.group, 'ru')),
    generatedAt: Date.now(),
  };
}

export async function buildCounterpartiesSummaryReport(
  db: BetterSQLite3Database,
  filters: ReportPresetFilters | undefined,
): Promise<ReportPresetPreviewResult> {
  const period = readPeriod(filters);
  const counterpartyFilter = asArray(filters?.counterpartyIds);
  const snapshot = await loadSnapshot(db);
  const counterpartyOptions = new Map(buildCounterpartyOptions(snapshot).map((o) => [o.value, o.label] as const));
  const progressByContract = new Map<string, { sum: number; count: number }>();

  for (const engineId of getIdsByType(snapshot, 'engine')) {
    const attrs = snapshot.attrsByEntity.get(engineId) ?? {};
    const contractId = normalizeText(attrs.contract_id, '');
    if (!contractId) continue;
    const statusFlags: Partial<Record<(typeof STATUS_CODES)[number], boolean>> = {};
    for (const code of STATUS_CODES) statusFlags[code] = isEavFlagSet(attrs[code]);
    const progress = computeObjectProgress(statusFlags);
    const current = progressByContract.get(contractId) ?? { sum: 0, count: 0 };
    current.sum += progress;
    current.count += 1;
    progressByContract.set(contractId, current);
  }

  const byCounterparty = new Map<
    string,
    { counterpartyName: string; inn: string; contractsCount: number; enginesCount: number; totalAmountRub: number; progressSum: number; progressWeight: number }
  >();

  for (const contractId of getIdsByType(snapshot, 'contract')) {
    const attrs = snapshot.attrsByEntity.get(contractId) ?? {};
    const { sections, totalAmountRub } = collectContractTotals(attrs);
    const signedAt = sections.primary.signedAt ?? asNumberOrNull(attrs.date);
    if (signedAt != null) {
      if (period.startMs != null && signedAt < period.startMs) continue;
      if (signedAt > period.endMs) continue;
    } else if (period.startMs != null) {
      continue;
    }

    const counterpartyId = normalizeText(sections.primary.customerId ?? attrs.customer_id, '');
    if (counterpartyFilter.length > 0 && (!counterpartyId || !counterpartyFilter.includes(counterpartyId))) continue;
    const counterpartyAttrs = counterpartyId ? snapshot.attrsByEntity.get(counterpartyId) : undefined;
    const counterpartyName = counterpartyId
      ? resolveCounterpartyLabel(snapshot, counterpartyOptions, counterpartyId)
      : '(не указан)';
    const inn = normalizeText(counterpartyAttrs?.inn, '');
    const counterpartyKey = counterpartyId || `name:${counterpartyName.toLowerCase()}`;
    const contractAmount = totalAmountRub > 0 ? totalAmountRub : Math.max(0, toNumber(attrs.contract_amount_rub));
    const engineQty = collectContractEngineQty(attrs);
    const progress = progressByContract.get(contractId) ?? { sum: 0, count: 0 };
    const current = byCounterparty.get(counterpartyKey) ?? {
      counterpartyName,
      inn,
      contractsCount: 0,
      enginesCount: 0,
      totalAmountRub: 0,
      progressSum: 0,
      progressWeight: 0,
    };
    current.contractsCount += 1;
    current.enginesCount += engineQty;
    current.totalAmountRub += contractAmount;
    current.progressSum += progress.sum;
    current.progressWeight += progress.count;
    if (!current.inn && inn) current.inn = inn;
    byCounterparty.set(counterpartyKey, current);
  }

  const rows = Array.from(byCounterparty.values())
    .map((row) => ({
      counterpartyName: row.counterpartyName,
      inn: row.inn,
      contractsCount: row.contractsCount,
      enginesCount: row.enginesCount,
      totalAmountRub: Math.round(row.totalAmountRub * 100) / 100,
      progressPct: row.progressWeight > 0 ? row.progressSum / row.progressWeight : 0,
    }))
    .sort((a, b) => String(a.counterpartyName).localeCompare(String(b.counterpartyName), 'ru'));

  const totalProgressSum = Array.from(byCounterparty.values()).reduce((acc, row) => acc + row.progressSum, 0);
  const totalProgressWeight = Array.from(byCounterparty.values()).reduce((acc, row) => acc + row.progressWeight, 0);
  const preset = getPreset('counterparties_summary');
  return {
    ok: true,
    presetId: 'counterparties_summary',
    title: preset.title,
    subtitle: `${msToDate(period.startMs)} — ${msToDate(period.endMs)}`,
    columns: preset.columns,
    rows,
    totals: {
      counterparties: rows.length,
      contracts: rows.reduce((acc, row) => acc + toNumber(row.contractsCount), 0),
      engines: rows.reduce((acc, row) => acc + toNumber(row.enginesCount), 0),
      totalAmountRub: rows.reduce((acc, row) => acc + toNumber(row.totalAmountRub), 0),
      progressPct: totalProgressWeight > 0 ? totalProgressSum / totalProgressWeight : 0,
    },
    generatedAt: Date.now(),
  };
}

