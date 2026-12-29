// Платежи по двигателям контракта (план engine-payments-2026-07).
// Единственный источник истины — контрактный EAV-атрибут `contract_payments` (JSON):
// слоты (по одному на планируемый двигатель секции) с платежами. Карточка двигателя
// читает/пишет через контракт (`contract_id`), пустые слоты — деньги без двигателя.
// Никакого DDL: едет существующим EAV-sync.

import { canonicalContractSectionKey, PRIMARY_CONTRACT_SECTION_KEY } from './contract.js';
import { repairStageRank } from './repairStages.js';

export const CONTRACT_PAYMENTS_ATTR_CODE = 'contract_payments';

/**
 * Срок ремонта по умолчанию, дней. С 22.09.2026 срок задаётся в контракте
 * (`effectiveRepairDays`), а эта константа — лишь умолчание для контрактов без него.
 */
export const REPAIR_COUNTDOWN_DAYS = 90;
/** Порог «жёлтой» подсветки при сроке 90 дней: прошло больше половины. */
export const COUNTDOWN_WARNING_ELAPSED_DAYS = 45;
/** Порог «красной» подсветки при сроке 90 дней: осталось не больше стольких дней. */
export const COUNTDOWN_DANGER_LEFT_DAYS = 20;

/**
 * Пороги подсветки для произвольного срока — те же доли, что у прежних 90 дней
 * (половина срока до жёлтого, последние 20/90 до красного). Так контракт на 30 дней
 * не получает красную зону шириной в две трети срока.
 */
/**
 * Сколько дней без единой работы по двигателю считаем «карточка забыта».
 *
 * Зачем порог вообще: замер на проде 22.09 после v3.45.0 показал 335 красных двигателей,
 * из них у 198 не было работ два месяца, а 142 стоят больше года. Красным в таком виде
 * горела не просрочка ремонта, а незакрытый учёт — индикатор терял смысл ровно так же,
 * как поиск, подмешивавший похожее. Решение владельца: гореть должны те, кем занимаются.
 */
export const COUNTDOWN_STALE_DAYS = 60;

export function countdownThresholds(days: number): { warningElapsed: number; dangerLeft: number } {
  const total = Number.isFinite(days) && days > 0 ? Math.trunc(days) : REPAIR_COUNTDOWN_DAYS;
  return {
    warningElapsed: Math.round((total * COUNTDOWN_WARNING_ELAPSED_DAYS) / REPAIR_COUNTDOWN_DAYS),
    dangerLeft: Math.max(1, Math.round((total * COUNTDOWN_DANGER_LEFT_DAYS) / REPAIR_COUNTDOWN_DAYS)),
  };
}

export type PaymentKind = 'contract_price' | 'advance' | 'extra_advance' | 'final';

export const PAYMENT_KINDS: PaymentKind[] = ['contract_price', 'advance', 'extra_advance', 'final'];

export const PAYMENT_KIND_LABELS: Record<PaymentKind, string> = {
  contract_price: 'Стоимость по контракту',
  advance: 'Аванс',
  extra_advance: 'Доаванс',
  final: 'Окончательный расчёт',
};

export type PaymentRow = {
  id: string;
  /** ISO-дата платежа (yyyy-mm-dd) — когда оплата получена заводом. */
  date: string;
  /** Сумма в копейках (целое) — без float-дрейфа. */
  amountKop: number;
  kind: PaymentKind;
  note?: string;
  /** Старт отсчёта 90 дней на ремонт. Не больше одного на слот. */
  countdownStart?: boolean;
};

export type PaymentSlot = {
  /** Стабильный uuid слота — платежи привязаны к слоту, не к двигателю. */
  id: string;
  /** 'primary' | 'ДС {seq}' — совпадает с contract_section_number двигателя. */
  sectionKey: string;
  engineBrandId?: string;
  /** Заполняется при привязке двигателя; пусто = слот без двигателя. */
  engineId?: string;
  /** Стоимость двигателя по контракту, копейки (по умолчанию из unitPrice плана). */
  contractPriceKop?: number;
  payments: PaymentRow[];
};

export type ContractPayments = {
  version: 1;
  slots: PaymentSlot[];
};

export function emptyContractPayments(): ContractPayments {
  return { version: 1, slots: [] };
}

function asFiniteInt(v: unknown): number | null {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.round(n);
}

function isPaymentKind(v: unknown): v is PaymentKind {
  return v === 'contract_price' || v === 'advance' || v === 'extra_advance' || v === 'final';
}

/** Толерантный парс value_json: мусор и неполные строки отбрасываются, не роняя карточку. */
export function parseContractPayments(raw: unknown): ContractPayments {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return emptyContractPayments();
    }
  }
  if (!value || typeof value !== 'object') return emptyContractPayments();
  const slotsRaw = (value as { slots?: unknown }).slots;
  if (!Array.isArray(slotsRaw)) return emptyContractPayments();
  const slots: PaymentSlot[] = [];
  for (const s of slotsRaw) {
    if (!s || typeof s !== 'object') continue;
    const rec = s as Record<string, unknown>;
    const id = String(rec.id ?? '').trim();
    // Канонизация на чтении покрывает все места разом: в старых записях ключом
    // основного договора служил его номер, а после чьей-то правки номера — уже
    // осиротевшая строка. И то, и другое означает одну и ту же единственную секцию.
    const sectionKey = canonicalContractSectionKey(rec.sectionKey as string | null | undefined);
    if (!id || !sectionKey) continue;
    const payments: PaymentRow[] = [];
    if (Array.isArray(rec.payments)) {
      for (const p of rec.payments) {
        if (!p || typeof p !== 'object') continue;
        const pr = p as Record<string, unknown>;
        const pid = String(pr.id ?? '').trim();
        const date = String(pr.date ?? '').trim();
        const amountKop = asFiniteInt(pr.amountKop);
        if (!pid || amountKop == null || !isPaymentKind(pr.kind)) continue;
        payments.push({
          id: pid,
          date,
          amountKop,
          kind: pr.kind,
          ...(typeof pr.note === 'string' && pr.note.trim() ? { note: pr.note } : {}),
          ...(pr.countdownStart === true ? { countdownStart: true } : {}),
        });
      }
    }
    const engineBrandId = String(rec.engineBrandId ?? '').trim();
    const engineId = String(rec.engineId ?? '').trim();
    const contractPriceKop = asFiniteInt(rec.contractPriceKop);
    slots.push({
      id,
      sectionKey,
      ...(engineBrandId ? { engineBrandId } : {}),
      ...(engineId ? { engineId } : {}),
      ...(contractPriceKop != null ? { contractPriceKop } : {}),
      payments,
    });
  }
  return { version: 1, slots };
}

/** Лейбл строки платежа с нумерацией доавансов («Доаванс №2»). */
export function paymentRowLabel(slot: PaymentSlot, row: PaymentRow): string {
  if (row.kind !== 'extra_advance') return PAYMENT_KIND_LABELS[row.kind];
  const extras = slot.payments.filter((p) => p.kind === 'extra_advance');
  if (extras.length <= 1) return PAYMENT_KIND_LABELS.extra_advance;
  const idx = extras.findIndex((p) => p.id === row.id);
  return `${PAYMENT_KIND_LABELS.extra_advance} №${idx + 1}`;
}

export type SlotTotals = {
  /** Оплачено всего (все виды платежей, кроме строк «стоимость по контракту»). */
  paidKop: number;
  /** Стоимость по контракту (contractPriceKop, fallback — строки kind=contract_price). */
  priceKop: number;
  /**
   * Авансовые платежи слота (аванс + доаванс) — отдельной колонкой, чтобы не затирать
   * общую сумму по двигателю (владелец 13.11.2026: «чтобы не затирать ту сумму,
   * которая показывается в целом»).
   */
  advanceKop: number;
  /** paid − price: >0 переплата, <0 недоплата. */
  deltaKop: number;
  lastPaymentDate?: string;
  firstAdvanceDate?: string;
  /** Дата старта отсчёта: флаг countdownStart, иначе самый ранний аванс/доаванс. */
  countdownStartDate?: string;
};

function isPaid(row: PaymentRow): boolean {
  return row.kind !== 'contract_price';
}

function isAdvance(row: PaymentRow): boolean {
  return row.kind === 'advance' || row.kind === 'extra_advance';
}

export function slotTotals(slot: PaymentSlot): SlotTotals {
  const paidRows = slot.payments.filter(isPaid);
  const paidKop = paidRows.reduce((s, p) => s + p.amountKop, 0);
  const priceFromRows = slot.payments
    .filter((p) => p.kind === 'contract_price')
    .reduce((s, p) => s + p.amountKop, 0);
  const priceKop = slot.contractPriceKop ?? priceFromRows;
  const advanceKop = slot.payments.filter(isAdvance).reduce((s, p) => s + p.amountKop, 0);
  const datedPaid = paidRows.filter((p) => p.date);
  const lastPaymentDate = datedPaid.map((p) => p.date).sort().at(-1);
  const advances = slot.payments.filter((p) => isAdvance(p) && p.date);
  const firstAdvanceDate = advances.map((p) => p.date).sort()[0];
  const flagged = slot.payments.find((p) => p.countdownStart && p.date);
  const countdownStartDate = flagged?.date ?? firstAdvanceDate;
  return {
    paidKop,
    priceKop,
    advanceKop,
    deltaKop: paidKop - priceKop,
    ...(lastPaymentDate ? { lastPaymentDate } : {}),
    ...(firstAdvanceDate ? { firstAdvanceDate } : {}),
    ...(countdownStartDate ? { countdownStartDate } : {}),
  };
}

/**
 * `stale` — срок формально вышел, но по двигателю давно ничего не делали
 * (владелец 22.09.2026, приёмка v3.45.0). Отдельное состояние, а не `none`:
 * такие карточки надо разобрать, а не спрятать.
 */
export type CountdownState = 'none' | 'ok' | 'warning' | 'danger' | 'stale';

export type CountdownStatus = {
  state: CountdownState;
  daysElapsed?: number;
  daysLeft?: number;
  /** Сколько дней по двигателю не было ни одной работы. Заполняется у `stale`. */
  daysIdle?: number;
};

function daysBetweenIso(fromIso: string, toIso: string): number | null {
  const from = Date.parse(`${fromIso}T00:00:00Z`);
  const to = Date.parse(`${toIso}T00:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  return Math.floor((to - from) / 86_400_000);
}

export type CountdownInput = {
  /** ISO-дата поступления двигателя на завод — точка отсчёта. */
  arrivalIso?: string | null;
  /** Срок ремонта по контракту, дней. Пусто — общий по умолчанию. */
  days?: number;
  /**
   * ISO-дата последней работы по двигателю (любая операция: история ремонта, акт, этап).
   * Пусто — сведений о движении нет, и карточку забытой НЕ объявляем: умолчание сохраняет
   * прежнее поведение. За тем, что поле передают все вызывающие, следит сторож — забытый
   * аргумент тихо вернул бы те самые 335 красных.
   */
  lastActivityIso?: string | null;
};

/**
 * Статус отсчёта срока ремонта. Гасится фактом ремонта двигателя (`engineRepaired`),
 * не оплатой — решение владельца 2026-07-29.
 *
 * Считаем ОТ ДАТЫ ПОСТУПЛЕНИЯ на завод и на срок из контракта (владелец 22.09.2026).
 * Прежде точкой отсчёта был стартовый аванс, а срок был один на весь завод — но
 * обязательство завода начинается с приезда двигателя, а не с прихода денег, и у
 * каждого контракта свой срок.
 *
 * Без даты поступления отсчёта НЕТ (`none`), а не «посчитаем от аванса»: иначе цех
 * видел бы срок, посчитанный не от того события, и верил бы ему. Такие двигатели
 * видны в фасете «Срок ремонта» значением «без даты поступления» — это тоже работа,
 * которую надо сделать, а не тишина.
 */
export function countdownStatus(
  slot: PaymentSlot,
  todayIso: string,
  engineRepaired: boolean,
  input?: CountdownInput,
): CountdownStatus {
  if (engineRepaired) return { state: 'none' };
  const startIso = String(input?.arrivalIso ?? '').trim();
  if (!startIso) return { state: 'none' };
  const daysElapsed = daysBetweenIso(startIso, todayIso);
  if (daysElapsed == null || daysElapsed < 0) return { state: 'none' };
  const total = Number.isFinite(input?.days) && (input?.days ?? 0) > 0 ? Math.trunc(input!.days!) : REPAIR_COUNTDOWN_DAYS;
  const { warningElapsed, dangerLeft } = countdownThresholds(total);
  const daysLeft = total - daysElapsed;
  const state: CountdownState =
    daysLeft <= dangerLeft ? 'danger'
    : daysElapsed > warningElapsed ? 'warning'
    : 'ok';
  // Забытую карточку не красим: она не про срыв срока, а про неразобранный учёт.
  // Гасим только тревожные состояния: «в сроке» внимания и так не просит, а переименовать
  // его в «без движения» значило бы соврать, будто по двигателю идёт работа.
  const daysIdle = idleDays(input?.lastActivityIso, todayIso);
  if (daysIdle != null && daysIdle > COUNTDOWN_STALE_DAYS && (state === 'danger' || state === 'warning')) {
    return { state: 'stale', daysElapsed, daysLeft, daysIdle };
  }
  return { state, daysElapsed, daysLeft };
}

/** Сколько дней прошло с последней работы. `null`, если даты нет или она в будущем. */
function idleDays(lastActivityIso: string | null | undefined, todayIso: string): number | null {
  const iso = String(lastActivityIso ?? '').trim();
  if (!iso) return null;
  const days = daysBetweenIso(iso, todayIso);
  return days != null && days >= 0 ? days : null;
}

export function findSlotForEngine(cp: ContractPayments, engineId: string): PaymentSlot | undefined {
  return cp.slots.find((s) => s.engineId === engineId);
}

export type AttachedEngineRef = {
  engineId: string;
  /** 'primary' | 'ДС {seq}' из contract_section_number двигателя. */
  sectionKey: string;
  engineBrandId?: string;
};

export type PlannedSectionBrand = {
  sectionKey: string;
  engineBrandId: string;
  qty: number;
  /** Цена за двигатель, рубли (как в contract_sections). */
  unitPrice: number;
};

/**
 * Сверка слотов с планом контракта и привязанными двигателями. Идемпотентна.
 * — по каждой (секция, марка) доводит число слотов до плановой qty, где qty —
 *   СУММА по всем строкам плана этой марки (в секции легально несколько строк одной
 *   марки с разными ценами: «10 шт по A + 5 шт по B»);
 * — лишние ПУСТЫЕ слоты (без платежей и двигателя) убирает; слоты с деньгами/двигателем — никогда;
 * — сеет contractPriceKop из unitPrice ПОЗИЦИОННО по строкам плана (первые qty₁ слотов
 *   получают цену первой строки, следующие qty₂ — второй, …), если цена слота не задана;
 * — привязывает двигатели к свободным слотам секции (сначала слоты с платежами — деньги
 *   «встречают» приехавший двигатель), отвязывает уехавшие (платежи остаются на слоте).
 *
 * `detachMissing: false` — НЕ отвязывать двигатели, которых нет в `attached`.
 *
 * Зачем: «двигателя нет в списке договора» — это не доказательство, что он уехал. Две
 * машины с разными снимками реплики (или две открытые карточки) видят состав договора
 * по-разному и автоматическая сверка начинает ПЕРЕПИСЫВАТЬ одну и ту же строку слота
 * попеременно — 29.12.2026 это дало 486 записей одного слота за 50 минут и мигание
 * «то слот есть, то слота нет» у оператора. Отвязка остаётся явным действием человека
 * (кнопка «отвязать» в карточке договора и перецепка двигателя в его карточке).
 */
export function syncSlotsWithPlan(
  cp: ContractPayments,
  planned: PlannedSectionBrand[],
  attached: AttachedEngineRef[],
  newId: () => string,
  opts?: { detachMissing?: boolean },
): ContractPayments {
  const slots = cp.slots.map((s) => ({ ...s, payments: [...s.payments] }));

  // 1. Слоты по плану. Строки агрегируются по (секция, марка): раньше вторая строка
  // той же марки не суммировала qty, а «подгоняла» число слотов под своё — слоты
  // оставались только по последней строке (баг «слоты под последнюю марку»).
  const groups = new Map<string, { sectionKey: string; engineBrandId: string; qty: number; pricesKop: number[] }>();
  for (const plan of planned) {
    // Разделитель составного ключа — только escape-последовательностью. Здесь стоял
    // СЫРОЙ байт NUL, и из-за него grep/ripgrep считали весь файл бинарным и молча его
    // пропускали: он не попадал ни в один сплошной поиск по коду. Поймано 07.09.2026
    // ровно так — аудитом, который этот файл не увидел.
    const key = `${plan.sectionKey}\u0000${plan.engineBrandId}`;
    const g = groups.get(key) ?? { sectionKey: plan.sectionKey, engineBrandId: plan.engineBrandId, qty: 0, pricesKop: [] };
    const priceKop = Math.round(plan.unitPrice * 100);
    for (let i = 0; i < plan.qty; i += 1) g.pricesKop.push(priceKop);
    g.qty += plan.qty;
    groups.set(key, g);
  }
  for (const plan of groups.values()) {
    const matching = slots.filter((s) => s.sectionKey === plan.sectionKey && s.engineBrandId === plan.engineBrandId);
    // Позиционные цены: слот №i группы ← цена строки, «владеющей» позицией i.
    matching.forEach((s, idx) => {
      const priceKop = plan.pricesKop[idx] ?? 0;
      if (s.contractPriceKop == null && priceKop > 0) s.contractPriceKop = priceKop;
    });
    if (matching.length < plan.qty) {
      for (let i = matching.length; i < plan.qty; i += 1) {
        const priceKop = plan.pricesKop[i] ?? 0;
        slots.push({
          id: newId(),
          sectionKey: plan.sectionKey,
          engineBrandId: plan.engineBrandId,
          ...(priceKop > 0 ? { contractPriceKop: priceKop } : {}),
          payments: [],
        });
      }
    } else if (matching.length > plan.qty) {
      let excess = matching.length - plan.qty;
      for (let i = slots.length - 1; i >= 0 && excess > 0; i -= 1) {
        const s = slots[i]!;
        if (s.sectionKey !== plan.sectionKey || s.engineBrandId !== plan.engineBrandId) continue;
        if (s.engineId || s.payments.length > 0) continue;
        slots.splice(i, 1);
        excess -= 1;
      }
    }
  }

  // 1b. Хвосты плана: слоты марки, которой в плане больше нет. Пустые — вон: при правке
  // марки в договоре старые места должны исчезнуть, иначе оператор видит две группы марок
  // и думает, что правка не сработала. Слоты с двигателем или с деньгами не трогаем:
  // двигатель привязан — это факт, и его видно отдельной пометкой «вне плана».
  if (groups.size > 0) {
    const planKeys = new Set(groups.keys());
    for (let i = slots.length - 1; i >= 0; i -= 1) {
      const s = slots[i]!;
      if (planKeys.has(`${s.sectionKey}\u0000${s.engineBrandId ?? ''}`)) continue;
      if (s.engineId || s.payments.length > 0) continue;
      slots.splice(i, 1);
    }
  }

  // 2. Отвязка уехавших двигателей (двигатель сменил секцию/контракт — деньги остаются).
  const attachedBySection = new Map<string, string>();
  for (const a of attached) attachedBySection.set(a.engineId, a.sectionKey);
  for (const s of slots) {
    if (!s.engineId) continue;
    const sectionKey = attachedBySection.get(s.engineId);
    // Двигатель ВИДЕН в договоре, но в другой секции — он переезжает: отвязываем всегда.
    if (sectionKey !== undefined && sectionKey !== s.sectionKey) {
      delete (s as { engineId?: string }).engineId;
      continue;
    }
    // Двигателя в списке договора нет. При `detachMissing: false` — НЕ трогаем: «не вижу»
    // не значит «уехал», а две машины с разными снимками реплики иначе переписывают одну
    // строку попеременно (шторм 29.12.2026).
    if (sectionKey === undefined && opts?.detachMissing !== false) {
      delete (s as { engineId?: string }).engineId;
    }
  }

  // 3. Привязка новых двигателей к свободным слотам.
  const bound = new Set(slots.filter((s) => s.engineId).map((s) => s.engineId as string));
  for (const a of attached) {
    if (bound.has(a.engineId)) continue;
    const free = slots.filter((s) => s.sectionKey === a.sectionKey && !s.engineId);
    // Двигатель с известной маркой садится ТОЛЬКО на слот своей марки. Раньше при
    // отсутствии такого слота он молча занимал чужое плановое место — и аванс, выписанный
    // под другую марку, доставался не тому двигателю. Нет своего слота → заводим сверх
    // плана (ветка ниже). Марка не указана — сверять нечем, берём любой свободный.
    const pool = a.engineBrandId ? free.filter((s) => s.engineBrandId === a.engineBrandId) : free;
    const target = pool.find((s) => s.payments.length > 0) ?? pool[0];
    if (!target) {
      // Двигателей больше плана — заводим слот сверх плана, деньги на него лягут позже.
      slots.push({
        id: newId(),
        sectionKey: a.sectionKey,
        ...(a.engineBrandId ? { engineBrandId: a.engineBrandId } : {}),
        engineId: a.engineId,
        payments: [],
      });
    } else {
      target.engineId = a.engineId;
    }
    bound.add(a.engineId);
  }

  return { version: 1, slots };
}

/**
 * Добавить платёж в слоты, у которых сумма задана явно (по слоту).
 * Общая часть для разноса суммой и разноса по проценту.
 */
function addPaymentsToSlots(
  cp: ContractPayments,
  amounts: ReadonlyMap<string, number>,
  kind: PaymentKind,
  date: string,
  newId: () => string,
  note?: string,
): ContractPayments {
  const slots = cp.slots.map((s) => {
    const amount = amounts.get(s.id);
    if (amount == null || amount <= 0) return s;
    const hasStart = s.payments.some((p) => p.countdownStart);
    const startsCountdown = !hasStart && (kind === 'advance' || kind === 'extra_advance');
    const row: PaymentRow = {
      id: newId(),
      date,
      amountKop: amount,
      kind,
      ...(note?.trim() ? { note: note.trim() } : {}),
      ...(startsCountdown ? { countdownStart: true } : {}),
    };
    // В отличие от distributeAmount прогоняем нормализацию флагов: слот, уже испорченный
    // двумя стартовыми платежами, чинится, а не только «не портится дальше».
    return { ...s, payments: normalizeCountdownFlags([...s.payments, row], startsCountdown ? row.id : undefined) };
  });
  return { version: 1, slots };
}

/**
 * Разнести сумму по ЯВНО выбранным слотам (галочки в карточке контракта).
 *
 * Legacy `distributeAmount` («первые N слотов секции в порядке массива») снесена 2026-08-08:
 * в приложении не вызывалась, а её семантика — источник жалобы владельца «любой аванс
 * ложится с 1-го по N-й». Здесь цели заданы списком `slotIds` — секция не при чём,
 * можно смешивать марки и ДС.
 *
 * Остаток копеек — первому слоту в порядке `cp.slots` (а не в порядке `slotIds`), чтобы
 * повторный вызов с той же выборкой дал тот же результат независимо от порядка кликов.
 */
export function distributeAmountToSlots(
  cp: ContractPayments,
  slotIds: readonly string[],
  amountKop: number,
  kind: PaymentKind,
  date: string,
  newId: () => string,
  note?: string,
): ContractPayments {
  const wanted = new Set(slotIds);
  const targets = cp.slots.filter((s) => wanted.has(s.id));
  if (targets.length === 0 || !Number.isFinite(amountKop) || amountKop <= 0) return cp;
  const per = Math.floor(amountKop / targets.length);
  const remainder = amountKop - per * targets.length;
  const amounts = new Map<string, number>();
  let first = true;
  for (const slot of targets) {
    amounts.set(slot.id, per + (first ? remainder : 0));
    first = false;
  }
  return addPaymentsToSlots(cp, amounts, kind, date, newId, note);
}

/** Доля аванса по слоту при разносе по проценту от стоимости двигателя. */
export type AdvancePercentShare = { slotId: string; amountKop: number };

/**
 * Аванс по проценту от стоимости по контракту (владелец 13.11.2026: «ставим 50%
 * авансового платежа — он сам раскидывает по отмеченным двигателям»).
 *
 * Процент берётся от стоимости КАЖДОГО двигателя: 50% от двигателя за 100 000 — это
 * 50 000, итого по отмеченным двигателям — ровно половина их суммы. Слоты без
 * стоимости по контракту (цена не заведена) пропускаются: процент от нуля — ноль.
 *
 * Округление — до копейки на слот, поэтому итог может отличаться от процента от
 * суммы на копейку-другую; показываем оператору именно тот итог, который запишем.
 */
export function advancePercentShares(
  cp: ContractPayments,
  slotIds: readonly string[],
  percent: number,
): AdvancePercentShare[] {
  if (!Number.isFinite(percent) || percent <= 0) return [];
  const wanted = new Set(slotIds);
  const out: AdvancePercentShare[] = [];
  for (const slot of cp.slots) {
    if (!wanted.has(slot.id)) continue;
    const priceKop = slotTotals(slot).priceKop;
    if (priceKop <= 0) continue;
    const amountKop = Math.round((priceKop * percent) / 100);
    if (amountKop > 0) out.push({ slotId: slot.id, amountKop });
  }
  return out;
}

/** Разнести аванс по проценту от стоимости по выбранным слотам. */
export function distributePercentToSlots(
  cp: ContractPayments,
  slotIds: readonly string[],
  percent: number,
  kind: PaymentKind,
  date: string,
  newId: () => string,
  note?: string,
): ContractPayments {
  const shares = advancePercentShares(cp, slotIds, percent);
  if (shares.length === 0) return cp;
  return addPaymentsToSlots(cp, new Map(shares.map((s) => [s.slotId, s.amountKop])), kind, date, newId, note);
}

/** Куда сядет двигатель при привязке к контракту. */
export type EngineSlotPlacement = {
  /** Токен секции для `contract_section_number` двигателя. */
  sectionKey: string;
  /** Свободный слот своей марки, если нашёлся. */
  slotId?: string;
  /**
   * Плановых мест под эту марку не осталось — слот придётся завести сверх плана.
   * Оператору об этом говорим вслух: это либо ошибка марки в карточке двигателя,
   * либо недобитый план контракта, и молча решать за него нельзя.
   */
  overPlan: boolean;
};

/**
 * Выбрать слот под двигатель по его МАРКЕ. Порядок: предпочтённая секция (выбранная
 * оператором), затем остальные в переданном порядке — primary, потом ДС.
 *
 * Двигатель с известной маркой рассматривает только слоты этой марки; без марки —
 * любой свободный (сверять нечем).
 */
export function planSlotForEngine(args: {
  cp: ContractPayments;
  /** Токены секций контракта в порядке предпочтения: primary, затем ДС по возрастанию seq. */
  sectionKeys: readonly string[];
  engineBrandId?: string;
  /** Секция, уже выбранная оператором в карточке двигателя. */
  preferredSectionKey?: string;
  /**
   * Явный перенос в выбранную секцию (дропдаун в карточке контракта): fallback в другие
   * секции запрещён — либо свободный слот марки в целевой, либо over-plan там же.
   * Авто-подбор терпит «соседнюю» секцию, но пользователь, выбравший «ДС 2», воспримет
   * молчаливую посадку в primary как баг.
   */
  strict?: boolean;
}): EngineSlotPlacement {
  const preferred = String(args.preferredSectionKey ?? '').trim();
  const order = args.strict === true && preferred
    ? [preferred]
    : [
        ...(preferred ? [preferred] : []),
        ...args.sectionKeys.filter((key) => key !== preferred),
      ];
  for (const sectionKey of order) {
    const free = args.cp.slots.filter((s) => s.sectionKey === sectionKey && !s.engineId);
    const pool = args.engineBrandId ? free.filter((s) => s.engineBrandId === args.engineBrandId) : free;
    // Слот с уже лежащими деньгами берём первым: аванс «встречает» приехавший двигатель.
    const target = pool.find((s) => s.payments.length > 0) ?? pool[0];
    if (target) return { sectionKey, slotId: target.id, overPlan: false };
  }
  return { sectionKey: order[0] ?? '', overPlan: true };
}

/** Посадить двигатель в выбранный слот (или завести слот сверх плана). Иммутабельно. */
export function attachEngineToSlot(
  cp: ContractPayments,
  placement: EngineSlotPlacement,
  engineId: string,
  newId: () => string,
  engineBrandId?: string,
): ContractPayments {
  // Двигатель не может занимать два слота сразу: снимаем прежнюю привязку, деньги
  // остаются на старом слоте («деньги без двигателя») — как и при смене секции.
  const cleared = cp.slots.map((s) => {
    if (s.engineId !== engineId) return s;
    const { engineId: _drop, ...rest } = s;
    return rest;
  });
  if (placement.slotId) {
    return {
      version: 1,
      slots: cleared.map((s) => (s.id === placement.slotId ? { ...s, engineId } : s)),
    };
  }
  return {
    version: 1,
    slots: [
      ...cleared,
      {
        id: newId(),
        sectionKey: placement.sectionKey,
        ...(engineBrandId ? { engineBrandId } : {}),
        engineId,
        payments: [],
      },
    ],
  };
}

/**
 * Итог снятия привязки двигателя к договору.
 *
 * - `freedSlotId` — место, из которого снят двигатель (пусто, если двигатель нигде не сидел);
 * - `moneyLeftKop` — деньги, остающиеся на месте (аванс и платежи, копейки);
 * - `contractPriceKop` — стоимость места по договору (копейки): она уходит вместе с местом;
 * - `placeRemoved` — место удалено (только по явному выбору оператора).
 */
export type DetachEngineOutcome = {
  payments: ContractPayments;
  freedSlotId: string | null;
  moneyLeftKop: number;
  contractPriceKop: number;
  placeRemoved: boolean;
};

/**
 * Снять привязку двигателя к договору (промт КАРМАНА #1062).
 *
 * ПРАВИЛО: место освобождается, деньги на нём остаются — «деньги без двигателя».
 * То же, что при смене секции (`attachEngineToSlot`): деньги привязаны к МЕСТУ, а не к
 * двигателю, и молча уносить их вместе с двигателем нельзя.
 *
 * Место по умолчанию НЕ удаляется — оно снова свободное (в том числе для следующего
 * двигателя той же марки). Удаление места — отдельное решение оператора (`removePlace`),
 * и оно требует подтверждения: вместе с местом уходят деньги и цена места по договору.
 */
export function detachEngineFromSlot(
  cp: ContractPayments,
  engineId: string,
  opts?: { removePlace?: boolean },
): DetachEngineOutcome {
  const id = String(engineId ?? '').trim();
  const empty: DetachEngineOutcome = {
    payments: cp,
    freedSlotId: null,
    moneyLeftKop: 0,
    contractPriceKop: 0,
    placeRemoved: false,
  };
  if (!id) return empty;
  const slot = cp.slots.find((s) => s.engineId === id);
  if (!slot) return empty;
  // Деньги места: платежи (аванс, доаванс, расчёт). Цена по договору — не деньги,
  // а стоимость самого места, поэтому в «оставшиеся деньги» она не входит.
  const moneyLeftKop = slot.payments
    .filter((p) => p.kind !== 'contract_price')
    .reduce((sum, p) => sum + (Number(p.amountKop) || 0), 0);
  const contractPriceKop = Number(slot.contractPriceKop) || 0;
  const removePlace = opts?.removePlace === true;
  const slots = removePlace
    ? cp.slots.filter((s) => s.id !== slot.id).map((s) => ({ ...s, payments: [...s.payments] }))
    : cp.slots.map((s) => {
        if (s.id !== slot.id) return { ...s, payments: [...s.payments] };
        const { engineId: _drop, ...rest } = s;
        return { ...rest, payments: [...s.payments] };
      });
  return {
    payments: { version: 1, slots },
    freedSlotId: slot.id,
    moneyLeftKop,
    contractPriceKop,
    placeRemoved: removePlace,
  };
}

function withSlot(cp: ContractPayments, slotId: string, fn: (slot: PaymentSlot) => PaymentSlot): ContractPayments {
  return { version: 1, slots: cp.slots.map((s) => (s.id === slotId ? fn(s) : s)) };
}

function normalizeCountdownFlags(payments: PaymentRow[], keepId?: string): PaymentRow[] {
  // Не больше одного стартового флага: выигрывает keepId (последняя правка пользователя).
  let seen = false;
  return payments.map((p) => {
    if (!p.countdownStart) return p;
    if (keepId != null && p.id !== keepId) {
      const { countdownStart: _drop, ...rest } = p;
      return rest;
    }
    if (seen) {
      const { countdownStart: _drop, ...rest } = p;
      return rest;
    }
    seen = true;
    return p;
  });
}

export function addPayment(cp: ContractPayments, slotId: string, row: PaymentRow): ContractPayments {
  return withSlot(cp, slotId, (s) => ({
    ...s,
    payments: normalizeCountdownFlags([...s.payments, row], row.countdownStart ? row.id : undefined),
  }));
}

export function updatePayment(cp: ContractPayments, slotId: string, row: PaymentRow): ContractPayments {
  return withSlot(cp, slotId, (s) => ({
    ...s,
    payments: normalizeCountdownFlags(
      s.payments.map((p) => (p.id === row.id ? row : p)),
      row.countdownStart ? row.id : undefined,
    ),
  }));
}

export function removePayment(cp: ContractPayments, slotId: string, paymentId: string): ContractPayments {
  return withSlot(cp, slotId, (s) => ({ ...s, payments: s.payments.filter((p) => p.id !== paymentId) }));
}

/**
 * «Отремонтирован» для гашения отсчёта: сам ремонт или любой терминальный исход
 * (отгружен / принят заказчиком / утиль отправлен) — двигатель больше не «горит».
 */
export function isEngineRepairedForCountdown(flags: Partial<Record<string, boolean>> | null | undefined): boolean {
  if (!flags) return false;
  return Boolean(
    flags.status_repaired || flags.status_customer_sent || flags.status_customer_accepted || flags.status_rework_sent,
  );
}

/**
 * То же правило, но поверх единого списка этапов (шаг 8 плана): замороженные
 * флаги — верная история старых двигателей, а у новых решает последний
 * датированный этап. Порог — «Обкатка»: собран (сборочный наряд закрыт), но не
 * обкатан — ещё горит; это честно (собран ≠ отремонтирован) и не даёт выдаче
 * наряда досрочно гасить отсчёт. Ветка утиля гасит всегда, дате не смотрим —
 * отметка утиля и есть решение.
 */
export function isEngineDoneForCountdown(e: {
  statusFlags?: Partial<Record<string, boolean>> | null;
  lastStageCode?: string | null | undefined;
  lastStageAt?: number | null | undefined;
}): boolean {
  if (isEngineRepairedForCountdown(e.statusFlags)) return true;
  const code = String(e.lastStageCode ?? '').trim().toLowerCase();
  if (!code) return false;
  if (code === 'scrap_branch') return true;
  const at = typeof e.lastStageAt === 'number' && Number.isFinite(e.lastStageAt) && e.lastStageAt > 0 ? e.lastStageAt : null;
  if (at === null) return false;
  return repairStageRank(code) >= repairStageRank('obkatka');
}

/**
 * Число «горящих» (danger) двигателей контракта — для колонки в списке контрактов.
 * Даты поступления приходят картой по id двигателя: слот их не знает, а считать
 * срок не от поступления нельзя (см. countdownStatus).
 */
export function burningEnginesCount(
  cp: ContractPayments,
  todayIso: string,
  repairedEngineIds: ReadonlySet<string>,
  input?: {
    arrivalIsoByEngineId?: ReadonlyMap<string, string>;
    /** Дата последней работы по каждому двигателю — забытые карточки в счёт не идут. */
    lastActivityIsoByEngineId?: ReadonlyMap<string, string>;
    days?: number;
  },
): number {
  return cp.slots.filter((s) => {
    const repaired = s.engineId != null && repairedEngineIds.has(s.engineId);
    const arrivalIso = s.engineId != null ? input?.arrivalIsoByEngineId?.get(s.engineId) : undefined;
    const lastActivityIso = s.engineId != null ? input?.lastActivityIsoByEngineId?.get(s.engineId) : undefined;
    return (
      countdownStatus(s, todayIso, repaired, {
        ...(arrivalIso ? { arrivalIso } : {}),
        ...(lastActivityIso ? { lastActivityIso } : {}),
        ...(input?.days != null ? { days: input.days } : {}),
      }).state === 'danger'
    );
  }).length;
}

/** Копейки → «1 234 567,89». Для UI и отчётов — единый формат. */
export function formatKopMoney(kop: number): string {
  const sign = kop < 0 ? '−' : '';
  const abs = Math.abs(Math.round(kop));
  const rub = Math.floor(abs / 100);
  const rest = String(abs % 100).padStart(2, '0');
  const rubStr = String(rub).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${sign}${rubStr},${rest}`;
}

/** «1 234 567,89» / «1234567.89» → копейки (null при мусоре). */
export function parseMoneyToKop(input: string): number | null {
  const cleaned = input.replace(/[\s\u00A0\u202F]/g, '').replace(',', '.');
  if (!cleaned || !/^-?\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  return Math.round(Number(cleaned) * 100);
}

/**
 * Массовая раскладка двигателей по местам (промты КАРМАНА #18/#19).
 *
 * ЗАЧЕМ. Владельцу нужно было «отметить галочками и перенести в ДС списком, скопом,
 * целым блоком», а перенос шёл по одному — через дропдаун в каждой строке. Вместе с этим
 * он назвал риск прямо: при автораскладке двигатель может попасть не в тот слот.
 *
 * РИСК ЗАКРЫТ ТРЕМЯ ПРАВИЛАМИ:
 *  1. место выбирается ТОЛЬКО своей марки — двигатель с известной маркой не сядет в место
 *     чужой марки (иначе аванс, выписанный под другую марку, достался бы не тому двигателю);
 *  2. занятое место не трогаем — чужой двигатель не теряет место;
 *  3. мест своей марки не хватило — место заводится СВЕРХ ПЛАНА, и это видно отдельным
 *     счётчиком, а не проходит молча.
 *
 * Расчёт ЧИСТОЙ функцией и показывается оператору ДО записи: «куда кто сядет» видно
 * до того, как что-то изменится.
 */

/** Двигатель на входе раскладки: он и место, где он сейчас. */
export type BulkEngineInput = {
  engineId: string;
  engineBrandId?: string;
  /** Канонический токен текущей секции двигателя; '' — раздела не было. */
  sectionKey: string;
};

export type BulkPlacementOutcome =
  /** сядет в свободное место своей марки целевой секции */
  | 'seated'
  /** мест своей марки в целевой секции нет — место заводится сверх плана */
  | 'overPlan'
  /** двигатель уже в целевой секции и уже сидит в её месте — ничего не делаем */
  | 'alreadyThere';

export type BulkEnginePlacement = {
  engineId: string;
  engineBrandId?: string;
  /** Откуда переносим: токен секции ('' — раздела не было). */
  fromSectionKey: string;
  /** Куда переносим: целевая секция. */
  toSectionKey: string;
  outcome: BulkPlacementOutcome;
  /** Место, в которое сядет (для 'seated'). */
  slotId?: string;
  /** Цена места в копейках — оператор видит, во сколько обошёлся двигатель. */
  slotPriceKop?: number;
  /** Цена места разошлась с ценой плана по этой марке — предупреждение. */
  priceMismatch?: boolean;
  /** Марка двигателя неизвестна — место выбрано без сверки марки. */
  brandUnknown?: boolean;
};

export type BulkPlacementPlan = {
  placements: BulkEnginePlacement[];
  /** Перенесено в целевую секцию (из другой секции или из «без раздела»). */
  moved: number;
  /** Получили место своей марки. */
  seated: number;
  /** Сели сверх плана — мест своей марки не хватило. */
  overPlan: number;
  /** Уже были в целевой секции и в её месте. */
  alreadyThere: number;
  /** Мест, цена которых разошлась с планом по марке. */
  priceMismatch: number;
};

/**
 * Посчитать раскладку пачки по целевой секции. Ничего не меняет — только считает.
 *
 * Места своей марки берём из СВОБОДНЫХ мест целевой секции; если своих нет, двигатель
 * получает место сверх плана (см. `BulkPlacementOutcome`). Fallback в соседние секции
 * запрещён: оператор выбрал «ДС 2» — молчаливая посадка в основной договор он счёл бы
 * ошибкой (то же правило, что у одиночного переноса: `strict`).
 *
 * `targetSectionKey` пустой — режим «разложить по плану»: раздел выбирается по строкам
 * плана договора (марка двигателя ищется там, где она запланирована), а не угадывается.
 * Двигатель, у которого раздел уже есть, из своего раздела не переносится — его только
 * сажают в место.
 */
export function planBulkEnginePlacement(args: {
  cp: ContractPayments;
  engines: readonly BulkEngineInput[];
  /**
   * Куда переносим. '' — «разложить по плану»: раздел выбирается по плану договора.
   */
  targetSectionKey: string;
  /** План договора — по нему выбирается раздел и сверяется цена места. */
  planned?: readonly PlannedSectionBrand[];
}): BulkPlacementPlan {
  const target = String(args.targetSectionKey ?? '').trim();
  const placements: BulkEnginePlacement[] = [];

  // Цены плана по (секция, марка): место должно стоить столько, сколько весит марка.
  const planPrices = new Map<string, Set<number>>();
  // Разделы, где марка запланирована, — в порядке плана (основной договор, затем ДС).
  const planSectionsByBrand = new Map<string, string[]>();
  for (const p of args.planned ?? []) {
    const key = `${p.sectionKey}\u0000${p.engineBrandId}`;
    const set = planPrices.get(key) ?? new Set<number>();
    set.add(Math.round(p.unitPrice * 100));
    planPrices.set(key, set);
    const sections = planSectionsByBrand.get(p.engineBrandId) ?? [];
    if (!sections.includes(p.sectionKey)) sections.push(p.sectionKey);
    planSectionsByBrand.set(p.engineBrandId, sections);
  }

  const currentSlotByEngine = new Map<string, PaymentSlot>();
  for (const s of args.cp.slots) {
    if (s.engineId) currentSlotByEngine.set(s.engineId, s);
  }
  // Занятые места — снимок на момент расчёта, чтобы два двигателя из пачки не задумали
  // сесть в одно и то же место.
  const occupied = new Set(args.cp.slots.filter((s) => s.engineId).map((s) => s.id));

  const freeSlotsOf = (sectionKey: string) =>
    args.cp.slots.filter((s) => s.sectionKey === sectionKey && !occupied.has(s.id));

  for (const engine of args.engines) {
    const currentSlot = currentSlotByEngine.get(engine.engineId);
    const fromSectionKey = currentSlot ? currentSlot.sectionKey : String(engine.sectionKey ?? '');
    // Куда садим этот двигатель. Явный раздел — строго он. Пустой раздел цели — «по плану».
    let effectiveTarget = target;
    if (!effectiveTarget) {
      if (fromSectionKey) {
        effectiveTarget = fromSectionKey;
      } else {
        const plannedSections = engine.engineBrandId ? planSectionsByBrand.get(engine.engineBrandId) ?? [] : [];
        const withFreeSlot = plannedSections.find((sectionKey) => {
          const free = freeSlotsOf(sectionKey);
          return free.some((s) => !engine.engineBrandId || s.engineBrandId === engine.engineBrandId);
        });
        effectiveTarget = withFreeSlot ?? plannedSections[0] ?? PRIMARY_CONTRACT_SECTION_KEY;
      }
    }
    const base = {
      engineId: engine.engineId,
      ...(engine.engineBrandId ? { engineBrandId: engine.engineBrandId } : {}),
      fromSectionKey,
      toSectionKey: effectiveTarget,
    };
    // Уже в целевой секции и уже сидит в её месте — трогать нечего.
    if (currentSlot && currentSlot.sectionKey === effectiveTarget) {
      placements.push({
        ...base,
        outcome: 'alreadyThere',
        slotId: currentSlot.id,
        ...(currentSlot.contractPriceKop != null ? { slotPriceKop: currentSlot.contractPriceKop } : {}),
      });
      continue;
    }
    const free = freeSlotsOf(effectiveTarget);
    const pool = engine.engineBrandId ? free.filter((s) => s.engineBrandId === engine.engineBrandId) : free;
    // Место с деньгами берём первым: аванс «встречает» приехавший двигатель.
    const seat = pool.find((s) => s.payments.length > 0) ?? pool[0];
    if (!seat) {
      placements.push({ ...base, outcome: 'overPlan', ...(engine.engineBrandId ? {} : { brandUnknown: true }) });
      continue;
    }
    occupied.add(seat.id);
    const planPrice = planPrices.get(`${effectiveTarget}\u0000${engine.engineBrandId ?? ''}`);
    const mismatch = Boolean(
      planPrice && planPrice.size > 0 && seat.contractPriceKop != null && !planPrice.has(seat.contractPriceKop),
    );
    placements.push({
      ...base,
      outcome: 'seated',
      slotId: seat.id,
      ...(seat.contractPriceKop != null ? { slotPriceKop: seat.contractPriceKop } : {}),
      ...(mismatch ? { priceMismatch: true } : {}),
      ...(engine.engineBrandId ? {} : { brandUnknown: true }),
    });
  }

  return {
    placements,
    moved: placements.filter((p) => p.outcome !== 'alreadyThere' && p.fromSectionKey !== p.toSectionKey).length,
    seated: placements.filter((p) => p.outcome === 'seated').length,
    overPlan: placements.filter((p) => p.outcome === 'overPlan').length,
    alreadyThere: placements.filter((p) => p.outcome === 'alreadyThere').length,
    priceMismatch: placements.filter((p) => p.priceMismatch).length,
  };
}

/**
 * Применить раскладку к состоянию платежей. Иммутабельно.
 *
 * Пишем через `attachEngineToSlot` — ту же дверь, что и одиночный перенос: двигатель
 * не может сидеть в двух местах сразу, а деньги за ним остаются на прежнем месте.
 */
export function applyBulkEnginePlacement(args: {
  cp: ContractPayments;
  plan: BulkPlacementPlan;
  newId: () => string;
}): ContractPayments {
  let next = args.cp;
  for (const placement of args.plan.placements) {
    if (placement.outcome === 'alreadyThere') continue;
    next = attachEngineToSlot(
      next,
      {
        sectionKey: placement.toSectionKey,
        ...(placement.slotId ? { slotId: placement.slotId } : {}),
        overPlan: placement.outcome === 'overPlan',
      },
      placement.engineId,
      args.newId,
      placement.engineBrandId,
    );
  }
  return next;
}

/** Исходящие ссылки contract_payments (engineId слотов) — зеркало для реверс-индекса удаления. */
export function collectContractPaymentsEngineIds(cp: ContractPayments): Array<{ path: string; engineId: string }> {
  const result: Array<{ path: string; engineId: string }> = [];
  // engineBrandId тоже ссылка, но реверс-индекс марок уже закрыт contract_sections.
  for (const [index, slot] of cp.slots.entries()) {
    if (slot.engineId) result.push({ path: `slots[${index}].engineId`, engineId: slot.engineId });
  }
  return result;
}
