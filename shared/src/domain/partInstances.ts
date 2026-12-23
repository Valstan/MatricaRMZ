// Реестр экземпляров деталей (этап B плана engine-visits-and-part-instances-2026-12).
//
// Физический номерной экземпляр детали — одна строка `erp_part_instances`; события
// (приход, классификация, установка, снятие, ремонт, утиль) — журнал
// `erp_part_instance_events`. Ключ экземпляра — (nomenclatureId, serialNumber),
// с нормализацией пробелов и регистра номера. Для деталей без номера остаётся
// количественный учёт по остатку — экземпляр не создаётся.
//
// Здесь — чистая логика планирования прихода/захвата (без БД): правилом делят
// сервер и тесты, чтобы уникальность и идемпотентность не зависели от SQL.

export const PART_INSTANCE_STATUSES = [
  'in_fund',
  'reserved',
  'in_repair',
  'installed',
  'scrapped',
  'returned',
  'transferred',
] as const;

export type PartInstanceStatus = (typeof PART_INSTANCE_STATUSES)[number];

export const PART_INSTANCE_EVENT_TYPES = [
  'receipt',
  'classification',
  'reserve',
  'install',
  'uninstall',
  'repair_start',
  'repair_done',
  'transfer',
  'scrap',
] as const;

export type PartInstanceEventType = (typeof PART_INSTANCE_EVENT_TYPES)[number];

export type PartInstanceClassification = 'repairable' | 'scrap' | 'replace';

export function normalizePartSerialNumber(value: unknown): string {
  return String(value ?? '').trim();
}

export function normalizePartNomenclatureId(value: unknown): string {
  return String(value ?? '').trim();
}

/** Ключ экземпляра для дедупликации: номенклатура + номер без учёта регистра. */
export function partInstanceKey(nomenclatureId: unknown, serialNumber: unknown): string {
  const nom = normalizePartNomenclatureId(nomenclatureId);
  const serial = normalizePartSerialNumber(serialNumber).toLowerCase();
  return nom + '|' + serial;
}

export function partInstanceStatusLabel(status: string): string {
  switch (status) {
    case 'reserved':
      return 'зарезервирована';
    case 'in_repair':
      return 'в ремонте';
    case 'installed':
      return 'установлена';
    case 'scrapped':
      return 'в утиль';
    case 'returned':
      return 'возвращена';
    case 'transferred':
      return 'передана';
    case 'in_fund':
    default:
      return 'в ремфонде';
  }
}

export function partInstanceEventLabel(eventType: string): string {
  switch (eventType) {
    case 'receipt':
      return 'приход';
    case 'classification':
      return 'классификация';
    case 'reserve':
      return 'резерв';
    case 'install':
      return 'установка';
    case 'uninstall':
      return 'снятие';
    case 'repair_start':
      return 'в ремонт';
    case 'repair_done':
      return 'ремонт завершён';
    case 'transfer':
      return 'перемещение';
    case 'scrap':
      return 'в утиль';
    default:
      return String(eventType || 'событие');
  }
}

/** Статус из классификации дефектовки: годна → в ремфонде, утиль/замена → в утиль. */
export function partInstanceStatusFromClassification(classification: string): PartInstanceStatus {
  if (classification === 'scrap' || classification === 'replace') return 'scrapped';
  return 'in_fund';
}

/** Перевод старого статуса `repair_fund_instance` в статус реестра экземпляров. */
export function legacyPartInstanceStatus(status: string, classification: string): PartInstanceStatus {
  if (status === 'scrapped' || status === 'replaced') return 'scrapped';
  if (status === 'repaired') return 'in_fund';
  if (status === 'in_fund') return 'in_fund';
  return partInstanceStatusFromClassification(classification);
}

export type PartInstancePrior = {
  id: string;
  status: string;
  classification: string | null;
  location: string;
  sourceVisitId: string | null;
  sourceEngineEntityId: string | null;
};

export type PartInstanceCaptureInput = {
  nomenclatureId: string;
  serialNumber: string;
  partId?: string | null;
  partLabel?: string | null;
  classification: string;
  sourceVisitId?: string | null;
  sourceEngineEntityId?: string | null;
};

export type PartInstanceReceiptInput = {
  nomenclatureId: string;
  serialNumber: string;
  partId?: string | null;
  partLabel?: string | null;
  sourceVisitId?: string | null;
  sourceEngineEntityId?: string | null;
  location?: string | null;
};

export type PartInstancePlanAction = 'create' | 'update' | 'noop' | 'conflict';

export type PartInstancePlanItem<T> = {
  key: string;
  action: PartInstancePlanAction;
  input: T;
  existing?: PartInstancePrior;
  reason?: string;
};

export type PartInstancePlan<T> = {
  items: PartInstancePlanItem<T>[];
  create: number;
  update: number;
  noop: number;
  conflict: number;
};

function emptyPlan<T>(): PartInstancePlan<T> {
  return { items: [], create: 0, update: 0, noop: 0, conflict: 0 };
}

/**
 * Захват номерных экземпляров с дефектовки: новый ключ → создать; смена
 * классификации → обновить; тот же ключ с той же классификацией → no-op
 * (идемпотентность), провенанс уже заведённого экземпляра не переписываем.
 */
export function planPartInstanceCapture(
  prior: ReadonlyMap<string, PartInstancePrior>,
  incoming: readonly PartInstanceCaptureInput[],
): PartInstancePlan<PartInstanceCaptureInput> {
  const plan = emptyPlan<PartInstanceCaptureInput>();
  const seen = new Set<string>();
  for (const raw of incoming ?? []) {
    const nomenclatureId = normalizePartNomenclatureId(raw.nomenclatureId);
    const serialNumber = normalizePartSerialNumber(raw.serialNumber);
    if (!nomenclatureId || !serialNumber) continue;
    const key = partInstanceKey(nomenclatureId, serialNumber);
    if (seen.has(key)) continue;
    seen.add(key);
    const input: PartInstanceCaptureInput = { ...raw, nomenclatureId, serialNumber };
    const existing = prior.get(key);
    if (!existing) {
      plan.items.push({ key, action: 'create', input });
      plan.create += 1;
      continue;
    }
    if (existing.classification !== input.classification) {
      plan.items.push({ key, action: 'update', input, existing });
      plan.update += 1;
      continue;
    }
    plan.items.push({ key, action: 'noop', input, existing });
    plan.noop += 1;
  }
  return plan;
}

/**
 * Приход в ремфонд (склад/изготовление): новый ключ → создать; уже в наличии →
 * no-op (повторное оприходование идемпотентно); экземпляр в ремонте/установлен/
 * утилизирован → конфликт (второй раз тот же физический номер не принимаем).
 */
export function planPartInstanceReceipt(
  prior: ReadonlyMap<string, PartInstancePrior>,
  incoming: readonly PartInstanceReceiptInput[],
): PartInstancePlan<PartInstanceReceiptInput> {
  const plan = emptyPlan<PartInstanceReceiptInput>();
  const seen = new Set<string>();
  for (const raw of incoming ?? []) {
    const nomenclatureId = normalizePartNomenclatureId(raw.nomenclatureId);
    const serialNumber = normalizePartSerialNumber(raw.serialNumber);
    if (!nomenclatureId || !serialNumber) continue;
    const key = partInstanceKey(nomenclatureId, serialNumber);
    if (seen.has(key)) continue;
    seen.add(key);
    const input: PartInstanceReceiptInput = { ...raw, nomenclatureId, serialNumber };
    const existing = prior.get(key);
    if (!existing) {
      plan.items.push({ key, action: 'create', input });
      plan.create += 1;
      continue;
    }
    if (existing.status === 'in_fund' || existing.status === 'returned') {
      plan.items.push({ key, action: 'noop', input, existing });
      plan.noop += 1;
      continue;
    }
    plan.items.push({
      key,
      action: 'conflict',
      input,
      existing,
      reason: 'Экземпляр уже в статусе «' + partInstanceStatusLabel(existing.status) + '»',
    });
    plan.conflict += 1;
  }
  return plan;
}
