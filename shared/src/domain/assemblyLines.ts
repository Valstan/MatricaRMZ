// Сборка заезда (этап C плана engine-visits-and-part-instances-2026-12).
//
// Строка сборки — что зарезервировано, установлено или снято по заезду. Номерная
// деталь ссылается на экземпляр реестра, количественная — на номенклатуру и qty.
// Чистые правила переходов и остатков живут здесь: сервер и тесты делят одно
// правило, а UI берёт подписи.

export const ASSEMBLY_LINE_STATUSES = ['reserved', 'installed', 'removed'] as const;
export type AssemblyLineStatus = (typeof ASSEMBLY_LINE_STATUSES)[number];

export function assemblyLineStatusLabel(status: string): string {
  switch (status) {
    case 'reserved':
      return 'зарезервирована';
    case 'installed':
      return 'установлена';
    case 'removed':
      return 'снята';
    default:
      return String(status || 'статус');
  }
}

export function assemblyRemovedReasonLabel(reason: string): string {
  switch (String(reason ?? '').trim()) {
    case 'cancelled':
      return 'резерв снят';
    case 'uninstalled':
      return 'снята в ремфонд';
    case 'scrapped':
      return 'снята в утиль';
    default:
      return String(reason || '—');
  }
}

/** Резерв номерного экземпляра: только живой в ремфонде. */
export function canReserveAssemblyInstance(status: string): boolean {
  return status === 'in_fund';
}

export function canCancelAssemblyLine(status: string): boolean {
  return status === 'reserved';
}

export function canInstallAssemblyLine(status: string): boolean {
  return status === 'reserved';
}

export function canUninstallAssemblyLine(status: string): boolean {
  return status === 'installed';
}

export type AssemblyStockState = { qty: number; reservedQty: number };

export type AssemblyStockPlan = {
  allowed: boolean;
  reason?: string;
  nextQty: number;
  nextReservedQty: number;
};

function normalizedQty(value: number): number {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function stateOf(current: AssemblyStockState | null): AssemblyStockState {
  return { qty: Number(current?.qty ?? 0), reservedQty: Number(current?.reservedQty ?? 0) };
}

/** Резерв на складе: доступно = qty − reservedQty; резерв увеличивает reservedQty. */
export function planAssemblyReserveStock(current: AssemblyStockState | null, qty: number): AssemblyStockPlan {
  const n = normalizedQty(qty);
  const state = stateOf(current);
  if (n <= 0) return { allowed: false, reason: 'Количество должно быть больше нуля', nextQty: state.qty, nextReservedQty: state.reservedQty };
  if (!current) return { allowed: false, reason: 'Нет остатка на складе', nextQty: 0, nextReservedQty: 0 };
  const available = state.qty - state.reservedQty;
  if (available < n) {
    return {
      allowed: false,
      reason: `Недостаточно остатка: нужно ${n}, доступно ${available}`,
      nextQty: state.qty,
      nextReservedQty: state.reservedQty,
    };
  }
  return { allowed: true, nextQty: state.qty, nextReservedQty: state.reservedQty + n };
}

/** Установка: списывает товар со склада и закрывает его резерв. */
export function planAssemblyInstallStock(current: AssemblyStockState | null, qty: number): AssemblyStockPlan {
  const n = normalizedQty(qty);
  const state = stateOf(current);
  if (n <= 0) return { allowed: false, reason: 'Количество должно быть больше нуля', nextQty: state.qty, nextReservedQty: state.reservedQty };
  if (!current) return { allowed: false, reason: 'Нет остатка на складе', nextQty: 0, nextReservedQty: 0 };
  if (state.qty < n) {
    return { allowed: false, reason: `Недостаточно остатка: нужно ${n}, есть ${state.qty}`, nextQty: state.qty, nextReservedQty: state.reservedQty };
  }
  if (state.reservedQty < n) {
    return { allowed: false, reason: `Нет резерва под установку: нужно ${n}, зарезервировано ${state.reservedQty}`, nextQty: state.qty, nextReservedQty: state.reservedQty };
  }
  return { allowed: true, nextQty: state.qty - n, nextReservedQty: state.reservedQty - n };
}

/** Отмена резерва: reservedQty уменьшается, qty не меняется (лишнее не уходит в минус). */
export function planAssemblyUnreserveStock(current: AssemblyStockState | null, qty: number): { nextQty: number; nextReservedQty: number } {
  const n = normalizedQty(qty);
  const state = stateOf(current);
  return { nextQty: state.qty, nextReservedQty: Math.max(0, state.reservedQty - n) };
}

/** Расход со склада в сборке (снятие установленной детали): qty уменьшается. */
export function planAssemblyConsumeStock(current: AssemblyStockState | null, qty: number): AssemblyStockPlan {
  const n = normalizedQty(qty);
  const state = stateOf(current);
  if (n <= 0) return { allowed: false, reason: 'Количество должно быть больше нуля', nextQty: state.qty, nextReservedQty: state.reservedQty };
  if (!current) return { allowed: false, reason: 'Нет остатка на складе', nextQty: 0, nextReservedQty: 0 };
  if (state.qty < n) {
    return { allowed: false, reason: `Недостаточно остатка: нужно ${n}, есть ${state.qty}`, nextQty: state.qty, nextReservedQty: state.reservedQty };
  }
  return { allowed: true, nextQty: state.qty - n, nextReservedQty: state.reservedQty };
}

/** Возврат на склад (ремфонд или утиль): qty увеличивается. */
export function planAssemblyReturnStock(current: AssemblyStockState | null, qty: number): { nextQty: number; nextReservedQty: number } {
  const n = normalizedQty(qty);
  const state = stateOf(current);
  return { nextQty: state.qty + n, nextReservedQty: state.reservedQty };
}

/** Строка сборки для UI (сервер отдаёт имя детали и серийный номер экземпляра). */
export type AssemblyLineRecord = {
  id: string;
  visitId: string;
  engineEntityId: string;
  nomenclatureId: string;
  partInstanceId: string | null;
  qty: number;
  status: string;
  note: string | null;
  createdBy: string | null;
  createdAt: number;
  updatedAt: number;
  installedAt?: number | null;
  removedAt?: number | null;
  removedReason?: string | null;
  visitSeq?: number | null;
  visitKind?: string | null;
  nomenclatureName?: string | null;
  nomenclatureCode?: string | null;
  serialNumber?: string | null;
};
