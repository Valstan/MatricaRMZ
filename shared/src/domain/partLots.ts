// Партии деталей по позиции договора (решение владельца 25.12.2026).
//
// Партия — это ПОЗИЦИЯ ДОГОВОРА: «люлька 1 — 24 шт» — одна карточка, приходы
// копятся в ней, отгрузки и переходы по этапам уменьшают остаток. Карточка на
// каждую деталь не заводится: единицы взаимозаменяемы и номера у них нет.
//
// Внутри партии ведётся КОЛИЧЕСТВО по этапам, а не строки «по детали». Каждое
// движение переводит qty из одного состояния в другое:
//   приход → incoming → оценка/дефектовка → ремонт → готово → отгружено
//                                                  ↘ списано
// Баланс по состояниям всегда сходится: поступило = на заводе + отгружено + списано.
//
// Чистые правила (баланс, допустимость перехода) здесь: их делят сервер и тесты,
// подписи берёт UI.

export const PART_LOT_STATES = ['incoming', 'in_defect', 'in_repair', 'ready', 'shipped', 'scrapped'] as const;
export type PartLotState = (typeof PART_LOT_STATES)[number];

/** Состояния, в которых единица ещё числится на заводе. */
export const PART_LOT_IN_PLANT_STATES: readonly PartLotState[] = ['incoming', 'in_defect', 'in_repair', 'ready'];

/** Терминальные состояния: из них движения уже нет. */
export const PART_LOT_TERMINAL_STATES: readonly PartLotState[] = ['shipped', 'scrapped'];

export const PART_LOT_STATE_LABELS: Record<PartLotState, string> = {
  incoming: 'поступило, ожидает',
  in_defect: 'дефектовка',
  in_repair: 'в ремонте',
  ready: 'готово',
  shipped: 'отгружено',
  scrapped: 'списано',
};

export function isPartLotState(value: unknown): value is PartLotState {
  return (PART_LOT_STATES as readonly string[]).includes(String(value ?? ''));
}

export function isPartLotInPlantState(value: unknown): boolean {
  return (PART_LOT_IN_PLANT_STATES as readonly string[]).includes(String(value ?? ''));
}

export function isPartLotTerminalState(value: unknown): boolean {
  return (PART_LOT_TERMINAL_STATES as readonly string[]).includes(String(value ?? ''));
}

export function partLotStateLabel(value: unknown): string {
  return isPartLotState(value) ? PART_LOT_STATE_LABELS[value] : String(value ?? '—');
}

export type PartLotBalance = {
  byState: Record<PartLotState, number>;
  /** Сколько всего поступило (приходы). */
  received: number;
  /** Сколько сейчас на заводе (сумма состояний на заводе). */
  atPlant: number;
  /** Отремонтировано: готово + отгружено. */
  repaired: number;
  shipped: number;
  scrapped: number;
};

export type PartLotMovementLike = {
  qty: number;
  fromState: string | null;
  toState: string;
};

function emptyBalance(): PartLotBalance {
  return {
    byState: { incoming: 0, in_defect: 0, in_repair: 0, ready: 0, shipped: 0, scrapped: 0 },
    received: 0,
    atPlant: 0,
    repaired: 0,
    shipped: 0,
    scrapped: 0,
  };
}

/**
 * Баланс партии из её движений. Приход — движение с пустым fromState.
 * Незнакомые состояния игнорируются (старые/битые строки не должны ломать отчёт).
 */
export function computePartLotBalance(movements: readonly PartLotMovementLike[] | null | undefined): PartLotBalance {
  const balance = emptyBalance();
  for (const raw of movements ?? []) {
    const qty = Math.trunc(Number(raw?.qty));
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const rawFrom = raw.fromState == null || raw.fromState === '' ? null : raw.fromState;
    // Битое состояние — не повод считать движение приходом: пропускаем строку целиком.
    const from: PartLotState | null = rawFrom == null ? null : isPartLotState(rawFrom) ? rawFrom : null;
    if (rawFrom != null && from == null) continue;
    const to = isPartLotState(raw.toState) ? raw.toState : null;
    if (!to) continue;
    if (from) balance.byState[from] -= qty;
    balance.byState[to] += qty;
    // Приход — единственное движение без исходного состояния.
    if (!from) balance.received += qty;
  }
  balance.atPlant = PART_LOT_IN_PLANT_STATES.reduce((sum, state) => sum + balance.byState[state], 0);
  balance.repaired = balance.byState.ready + balance.byState.shipped;
  balance.shipped = balance.byState.shipped;
  balance.scrapped = balance.byState.scrapped;
  return balance;
}

export type PartLotPlanResult = { ok: true } | { ok: false; error: string };

/** Приход: только положительное целое количество. */
export function planPartLotReceipt(qty: number): PartLotPlanResult {
  const n = Math.trunc(Number(qty));
  if (!Number.isFinite(n) || n <= 0) return { ok: false, error: 'Количество должно быть больше нуля' };
  return { ok: true };
}

/**
 * Переход количества между состояниями.
 *
 * Разрешено двигать только то, что ещё на заводе; отгрузить можно только готовое
 * (иначе «отгружено» начало бы считать недоремонт); списать — из любого состояния
 * на заводе. Назад в «поступило, ожидает» не возвращаем — это стартовая точка прихода.
 */
export function planPartLotMove(
  balance: PartLotBalance,
  fromState: string,
  toState: string,
  qty: number,
): PartLotPlanResult {
  const n = Math.trunc(Number(qty));
  if (!Number.isFinite(n) || n <= 0) return { ok: false, error: 'Количество должно быть больше нуля' };
  if (!isPartLotState(fromState)) return { ok: false, error: 'Не указан этап, с которого переводим' };
  if (!isPartLotState(toState)) return { ok: false, error: 'Не указан этап, на который переводим' };
  if (fromState === toState) return { ok: false, error: 'Этап «откуда» и «куда» не должны совпадать' };
  if (isPartLotTerminalState(fromState)) return { ok: false, error: `Из состояния «${partLotStateLabel(fromState)}» движение невозможно` };
  if (toState === 'incoming') return { ok: false, error: 'В «поступило, ожидает» возвращать нельзя' };
  if (toState === 'shipped' && fromState !== 'ready') {
    return { ok: false, error: 'Отгрузить можно только готовое — сначала переведите в «готово»' };
  }
  const available = Number(balance.byState[fromState] ?? 0);
  if (available < n) {
    return { ok: false, error: `Недостаточно на этапе «${partLotStateLabel(fromState)}»: есть ${available}, нужно ${n}` };
  }
  return { ok: true };
}

/** Куда можно перевести количество из данного состояния (для формы карточки). */
export function partLotNextStates(fromState: string): PartLotState[] {
  if (!isPartLotState(fromState) || isPartLotTerminalState(fromState)) return [];
  return PART_LOT_STATES.filter((state) => {
    if (state === fromState || state === 'incoming') return false;
    if (state === 'shipped') return fromState === 'ready';
    return true;
  });
}

export type PartLotRecord = {
  id: string;
  lotNo: string;
  contractId: string | null;
  contractSection: string | null;
  contractLabel: string | null;
  nomenclatureId: string;
  nomenclatureName: string | null;
  nomenclatureCode: string | null;
  plannedQty: number;
  note: string | null;
  createdBy: string | null;
  createdAt: number;
  updatedAt: number;
  balance: PartLotBalance;
};

export type PartLotMovementRecord = {
  id: string;
  lotId: string;
  movementType: string;
  qty: number;
  fromState: PartLotState | null;
  toState: PartLotState;
  occurredAt: number;
  documentRef: string | null;
  /** Складской документ-источник прихода по договору (null — ручной приход/перевод). */
  sourceDocumentId: string | null;
  note: string | null;
  createdBy: string | null;
  createdAt: number;
};

export type PartLotReportRow = {
  nomenclatureId: string;
  nomenclatureName: string | null;
  nomenclatureCode: string | null;
  lots: number;
  plan: number;
  received: number;
  incoming: number;
  inDefect: number;
  inRepair: number;
  ready: number;
  atPlant: number;
  repaired: number;
  shipped: number;
  scrapped: number;
};

/** Позиция договора, ещё не получившая партию: нужна в отчёте, чтобы план был виден целиком. */
export type PartLotContractPosition = {
  nomenclatureId: string;
  nomenclatureName: string | null;
  nomenclatureCode: string | null;
  plannedQty: number;
};

function emptyReportRow(nomenclatureId: string, nomenclatureName: string | null, nomenclatureCode: string | null): PartLotReportRow {
  return {
    nomenclatureId,
    nomenclatureName,
    nomenclatureCode,
    lots: 0,
    plan: 0,
    received: 0,
    incoming: 0,
    inDefect: 0,
    inRepair: 0,
    ready: 0,
    atPlant: 0,
    repaired: 0,
    shipped: 0,
    scrapped: 0,
  };
}

/**
 * Итог по позициям договора из уже прочитанных партий: одна строка на номенклатуру
 * плюс строка «Итого». Чистое правило — сервер и тесты считают его одинаково.
 */
export function buildPartLotReportFromLots(
  lots: readonly PartLotRecord[],
  contractPositions: readonly PartLotContractPosition[] = [],
): {
  rows: PartLotReportRow[];
  total: PartLotReportRow;
} {
  const byNomenclature = new Map<string, PartLotReportRow>();
  for (const lot of lots ?? []) {
    const row = byNomenclature.get(lot.nomenclatureId) ?? emptyReportRow(
      lot.nomenclatureId,
      lot.nomenclatureName,
      lot.nomenclatureCode,
    );
    row.lots += 1;
    row.plan += lot.plannedQty;
    row.received += lot.balance.received;
    row.incoming += lot.balance.byState.incoming;
    row.inDefect += lot.balance.byState.in_defect;
    row.inRepair += lot.balance.byState.in_repair;
    row.ready += lot.balance.byState.ready;
    row.atPlant += lot.balance.atPlant;
    row.repaired += lot.balance.repaired;
    row.shipped += lot.balance.shipped;
    row.scrapped += lot.balance.scrapped;
    byNomenclature.set(lot.nomenclatureId, row);
  }
  // Позиции договора без единого прихода не должны пропадать из отчёта:
  // показываем план и нулевые факты. Если партия уже есть, её план (с учётом
  // ручной правки оператора) остаётся главнее.
  for (const position of contractPositions ?? []) {
    if (byNomenclature.has(position.nomenclatureId)) continue;
    const row = emptyReportRow(
      position.nomenclatureId,
      position.nomenclatureName,
      position.nomenclatureCode,
    );
    row.plan = Math.max(0, Math.trunc(Number(position.plannedQty) || 0));
    byNomenclature.set(position.nomenclatureId, row);
  }
  const rows = [...byNomenclature.values()].sort((a, b) =>
    String(a.nomenclatureName ?? '').localeCompare(String(b.nomenclatureName ?? ''), 'ru'),
  );
  const total = emptyReportRow('', 'Итого', null);
  for (const row of rows) {
    total.lots += row.lots;
    total.plan += row.plan;
    total.received += row.received;
    total.incoming += row.incoming;
    total.inDefect += row.inDefect;
    total.inRepair += row.inRepair;
    total.ready += row.ready;
    total.atPlant += row.atPlant;
    total.repaired += row.repaired;
    total.shipped += row.shipped;
    total.scrapped += row.scrapped;
  }
  return { rows, total };
}
