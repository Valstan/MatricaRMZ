// Очередь рекламаций двигателя: заезды по рекламации и их порядок.
//
// ПРОБЛЕМА (владелец 10.11.2026). Рекламация жила одним набором EAV-атрибутов
// карточки (`reclamation_flag`, `reclamation_accepted_date`, `reclamation_shipped_date`,
// …) — то есть рекламация могла быть только ОДНА. А двигатель может вернуться по
// рекламации несколько раз: первый заезд — основной цикл, второй — рекламация №1,
// третий — рекламация №2. И даты этих заездов не должны пересекаться: приехал по
// рекламации — значит, предыдущий заезд уже закрыт отгрузкой.
//
// ПРАВИЛО (порядок заездов):
//  · заезд №1 — основной цикл карточки (приход на завод → отправка заказчику);
//  · заезд №2 — рекламация №1, заезд №3 — рекламация №2 и так далее;
//  · дата приёма по рекламации не может быть раньше даты отправки предыдущего
//    заезда, а отгрузка из вкладки «Основное» не может быть позже прихода по
//    рекламации — иначе двигатель «уехал» бы раньше, чем приехал снова.
//
// Хранение — отдельная строгая таблица `erp_engine_reclamations` (EAV под заморозкой,
// AGENTS.md §EAV), одна строка — один заезд по рекламации.
//
// Договор и контрагент — СВОИ у каждого заезда (владелец 19.11.2026): движок мог
// вернуться по рекламации уже по другому договору и по другому контрагенту.

import { timestampMsLoose } from './dateTime.js';
import { resolveEngineCustomer, type EngineCustomerSource } from './engineCustomer.js';
import { findSlotForEngine, slotTotals, type ContractPayments } from './payments.js';

/** Одна рекламация (один заезд по рекламации) — как её видит клиент. */
export type EngineReclamationDto = {
  id: string;
  /** Двигатель (uuid карточки). */
  engineId: string;
  /** Порядок в очереди: 1, 2, 3 … Основной цикл — заезд №1, рекламация №1 — заезд №2. */
  queueNo: number;
  /** Дата приёма по рекламации (мс). */
  acceptedAt: number | null;
  /** Дата отправки заказчику после рекламации (мс). */
  shippedAt: number | null;
  /**
   * Договор заезда (uuid). У заезда свой: движок мог вернуться по рекламации уже по
   * другому договору (владелец 19.11.2026: «в каждом заезде могут быть разные
   * договоры, разные поставщики и заказчики»).
   */
  contractId: string | null;
  /**
   * Контрагент заезда (заказчик/поставщик) — запасной путь: если договора нет,
   * заказчик берётся отсюда. При договоре главный источник — договор
   * (`resolveEngineCustomer`), иначе появятся две правды.
   */
  customerId: string | null;
  /** Накладная прихода по заезду (номер). */
  arrivalInvoice: string | null;
  /** Накладная отгрузки по заезду (номер). */
  shipmentInvoice: string | null;
  /** Описание дефекта изделия (что заявил заказчик). */
  customerReason: string | null;
  /** Фактически установленный дефект (что увидели при разборе). */
  actualDefect: string | null;
  /** Установленный характер дефекта. */
  defectNature: string | null;
  /** Номер акта исследования. */
  actNumber: string | null;
  /** Дата акта исследования (мс). */
  actDate: number | null;
  /** Комментарий по рекламации. */
  comment: string | null;
};

export type EngineReclamationInput = {
  id?: string | null | undefined;
  queueNo?: number | undefined;
  acceptedAt?: number | null | undefined;
  shippedAt?: number | null | undefined;
  contractId?: string | null | undefined;
  customerId?: string | null | undefined;
  arrivalInvoice?: string | null | undefined;
  shipmentInvoice?: string | null | undefined;
  customerReason?: string | null | undefined;
  actualDefect?: string | null | undefined;
  defectNature?: string | null | undefined;
  actNumber?: string | null | undefined;
  actDate?: number | null | undefined;
  comment?: string | null | undefined;
};

function text(value: string | null | undefined): string | null {
  const t = String(value ?? '').trim();
  return t ? t : null;
}

/**
 * Очередь рекламаций по порядку: сортировка по номеру очереди.
 *
 * Номера могут прийти не по порядку (журнал доставляет строки как попало) — порядок
 * задаёт именно `queue_no`, а не позиция в массиве.
 */
export function sortEngineReclamations<T extends Pick<EngineReclamationDto, 'queueNo'>>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => Number(a.queueNo ?? 0) - Number(b.queueNo ?? 0));
}

/** Факты отслеживания рекламации двигателя — то, что читают список, отчёты и статусы. */
export type EngineReclamationFacts = {
  /** Стоит ли на двигателе рекламация (очередь непуста). */
  isReclamation: boolean;
  /** Дата приёма по текущей рекламации (мс). */
  acceptedAt: number | null;
  /** Дата отгрузки по текущей рекламации (мс). */
  shippedAt: number | null;
};

/**
 * Факты отслеживания из очереди заездов.
 *
 * «Текущая» рекламация — последняя в очереди (по `queue_no`): она и есть текущий
 * заезд двигателя, её даты — источник правды по датам (`resolveEngineTruthDates`).
 * Признак «рекламационный» — очередь непуста.
 *
 * Раньше эти факты брались из EAV-зеркала (`reclamation_flag` и соседи), которое
 * поддерживалось только при сохранении карточки: «Сохранить очередь» очередь писал,
 * а отслеживание в отчётах и фильтрах оставалось прежним. Теперь факты считаются
 * из самой очереди — она и есть источник правды.
 */
export function engineReclamationFacts(
  rows: readonly Pick<EngineReclamationDto, 'queueNo' | 'acceptedAt' | 'shippedAt'>[],
): EngineReclamationFacts {
  const queue = sortEngineReclamations(rows ?? []);
  if (queue.length === 0) return { isReclamation: false, acceptedAt: null, shippedAt: null };
  // «Текущий заезд» — последняя рекламация, по которой движок УЖЕ вернулся (есть
  // дата приёма). Рекламация может быть заявлена, но ещё не принята — тогда заезда
  // не было, и даты основного цикла остаются правдой о движке.
  const visited = queue.filter((row) => timestampMsLoose(row.acceptedAt) != null);
  const current = visited.length > 0 ? visited[visited.length - 1] : null;
  return {
    isReclamation: true,
    acceptedAt: current ? timestampMsLoose(current.acceptedAt) : null,
    shippedAt: current ? timestampMsLoose(current.shippedAt) : null,
  };
}

/**
 * Приёмки по рекламации — то, что материализуется этапами ремонта.
 *
 * Приёмка по рекламации — это ПРИХОД двигателя на завод (владелец 11.11.2026: «приход по
 * рекламации приравнивается к приемке двигателя на заводе»), поэтому она должна быть
 * этапом единого списка, а не отдельной строчкой в истории. Эта функция — правило
 * «какие приёмки у двигателя»: рекламация без даты приёма ещё не была заездом, и этап
 * для неё не заводится.
 */
export type EngineReclamationArrival = {
  /** Номер рекламации в очереди заездов. */
  queueNo: number;
  /** Дата приёма (мс). */
  at: number;
};

export function engineReclamationArrivals(
  rows: readonly Pick<EngineReclamationDto, 'queueNo' | 'acceptedAt'>[],
): EngineReclamationArrival[] {
  const out: EngineReclamationArrival[] = [];
  for (const row of sortEngineReclamations(rows ?? [])) {
    const at = timestampMsLoose(row.acceptedAt);
    if (at == null) continue;
    out.push({ queueNo: Number(row.queueNo ?? 0), at });
  }
  return out;
}

/**
 * Отгрузки по рекламации — то, что материализуется этапами.
 *
 * Отправка двигателя заказчику после ремонта по рекламации — такой же участник процесса,
 * как приёмка (владелец 13.11.2026: «надо его в историю ремонта тоже добавить, чтобы
 * и показывалось в истории, и фильтровалось, и было полноценным участником процесса, и в
 * отчётах и в списках»). Поэтому она материализуется этапом — как приёмка, правилом
 * «какие отгрузки у двигателя»: рекламация без даты отправки ещё не уехала, и этапа для
 * неё не заводим.
 */
export type EngineReclamationShipment = {
  /** Номер рекламации в очереди заездов. */
  queueNo: number;
  /** Дата отправки (мс). */
  at: number;
};

export function engineReclamationShipments(
  rows: readonly Pick<EngineReclamationDto, 'queueNo' | 'shippedAt'>[],
): EngineReclamationShipment[] {
  const out: EngineReclamationShipment[] = [];
  for (const row of sortEngineReclamations(rows ?? [])) {
    const at = timestampMsLoose(row.shippedAt);
    if (at == null) continue;
    out.push({ queueNo: Number(row.queueNo ?? 0), at });
  }
  return out;
}

/**
 * Проверка очереди рекламаций: номера без пропусков и даты заездов по порядку.
 *
 * Возвращает текст ошибки (по-русски, для оператора) или null — если всё в порядке.
 * Гейт строгий: путаница в заездах ломает учёт (двигатель «уехал» раньше, чем
 * приехал снова), поэтому молчать здесь нельзя.
 */
export function validateEngineReclamationQueue(args: {
  rows: readonly EngineReclamationInput[];
  /** Дата прихода по основному циклу (вкладка «Основное»). */
  mainArrivalDate?: number | null | undefined;
  /** Дата отгрузки по основному циклу (вкладка «Основное»). */
  mainShippingDate?: number | null | undefined;
}): string | null {
  const rows = [...args.rows];

  const mainArrival = timestampMsLoose(args.mainArrivalDate);
  const mainShipping = timestampMsLoose(args.mainShippingDate);
  if (mainArrival != null && mainShipping != null && mainShipping < mainArrival) {
    return 'Отгрузка по основному циклу раньше прихода — проверьте даты на вкладке «Основное».';
  }

  if (rows.length === 0) return null;

  const queueNos = rows.map((r) => Number(r.queueNo ?? 0));
  for (const no of queueNos) {
    if (!Number.isFinite(no) || no <= 0) return 'Номер рекламации должен быть положительным числом.';
  }
  const sorted = [...queueNos].sort((a, b) => a - b);
  for (let i = 0; i < sorted.length; i += 1) {
    if (sorted[i] !== i + 1) {
      return `Номера рекламаций должны идти подряд с первой: нет рекламации №${i + 1}.`;
    }
  }

  const byNo = new Map(rows.map((r) => [Number(r.queueNo ?? 0), r]));
  let previousDeparture = mainShipping;
  let previousLabel = 'основного цикла';
  for (let no = 1; no <= rows.length; no += 1) {
    const row = byNo.get(no);
    if (!row) continue;
    const accepted = timestampMsLoose(row.acceptedAt);
    const shipped = timestampMsLoose(row.shippedAt);
    if (accepted != null && shipped != null && shipped < accepted) {
      return `Рекламация №${no}: отправка раньше приёма.`;
    }
    if (accepted != null && previousDeparture != null && accepted < previousDeparture) {
      return `Рекламация №${no}: приём раньше отгрузки ${previousLabel} (${formatQueueDate(previousDeparture)}). Заезды должны идти друг за дружкой.`;
    }
    if (shipped != null) {
      previousDeparture = shipped;
      previousLabel = `рекламации №${no}`;
    }
  }
  return null;
}

/** Дата в формате ДД.ММ.ГГГГ — для текста ошибки. */
export function formatQueueDate(msValue: number): string {
  const d = new Date(msValue);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`;
}

/**
 * Заезды двигателя по порядку: основной цикл и рекламации следом.
 *
 * Это то, что показывается в истории двигателя: «приехал → уехал» по заездам,
 * без пересечений и с рекламациями в своём порядке.
 */
export type EngineVisit = {
  /** Номер заезда: 1 — основной цикл, 2 и далее — рекламации. */
  visitNo: number;
  /** Рекламация, породившая заезд (null — основной цикл). */
  reclamation: EngineReclamationDto | null;
  /** Вид заезда: основной цикл карточки, возврат по рекламации или прежняя карточка того же номера. */
  kind: 'main' | 'reclamation' | 'archived';
  /** Дата прихода (мс). */
  arrivalDate: number | null;
  /** Дата отгрузки (мс). */
  shippingDate: number | null;
  /** Договор заезда: у основного цикла — с карточки, у рекламации — свой. */
  contractId: string | null;
  /** Контрагент заезда — запасной путь, если договора нет. */
  customerId: string | null;
  /** Накладная прихода по заезду (номер). */
  arrivalInvoice: string | null;
  /** Накладная отгрузки по заезду (номер). */
  shipmentInvoice: string | null;
  /** Подпись заезда для истории. */
  label: string;
};

export function buildEngineVisits(args: {
  mainArrivalDate?: number | null | undefined;
  mainShippingDate?: number | null | undefined;
  /** Договор основного цикла — с карточки двигателя. */
  mainContractId?: string | null | undefined;
  /** Контрагент основного цикла — с карточки двигателя (запасной путь). */
  mainCustomerId?: string | null | undefined;
  /** Накладные основного цикла — с карточки двигателя. */
  mainArrivalInvoice?: string | null | undefined;
  mainShipmentInvoice?: string | null | undefined;
  reclamations?: readonly EngineReclamationDto[] | null | undefined;
}): EngineVisit[] {
  const visits: EngineVisit[] = [];
  const mainArrival = timestampMsLoose(args.mainArrivalDate);
  const mainShipping = timestampMsLoose(args.mainShippingDate);
  if (mainArrival != null || mainShipping != null) {
    visits.push({
      visitNo: 1,
      reclamation: null,
      kind: 'main',
      arrivalDate: mainArrival,
      shippingDate: mainShipping,
      contractId: text(args.mainContractId),
      customerId: text(args.mainCustomerId),
      arrivalInvoice: text(args.mainArrivalInvoice),
      shipmentInvoice: text(args.mainShipmentInvoice),
      label: 'Основной цикл',
    });
  }
  const queue = sortEngineReclamations(args.reclamations ?? []);
  for (const reclamation of queue) {
    visits.push({
      visitNo: visits.length + 1,
      reclamation,
      kind: 'reclamation',
      arrivalDate: timestampMsLoose(reclamation.acceptedAt),
      shippingDate: timestampMsLoose(reclamation.shippedAt),
      contractId: text(reclamation.contractId),
      customerId: text(reclamation.customerId),
      arrivalInvoice: text(reclamation.arrivalInvoice),
      shipmentInvoice: text(reclamation.shipmentInvoice),
      label: `Рекламация №${reclamation.queueNo}`,
    });
  }
  return visits;
}

/**
 * Контрагент (заказчик/поставщик) заезда — тем же правилом, что и у карточки
 * двигателя: сначала договор заезда, и только если его нет — поле самой строки.
 *
 * Договор у заезда свой (движок мог вернуться по рекламации уже по другому
 * договору), поэтому заказчика заезда нельзя брать из карточки: у карточки он
 * один, а заездов у номера — несколько.
 */
export function resolveEngineVisitCustomer(
  visit: Pick<EngineVisit, 'contractId' | 'customerId'>,
  contractCustomerById: ReadonlyMap<string, string>,
): { id: string; source: EngineCustomerSource } {
  return resolveEngineCustomer(
    { contractId: visit?.contractId ?? null, customerId: visit?.customerId ?? null },
    contractCustomerById,
  );
}

/**
 * Платежи заезда — сколько по его договору оплачено (владелец 20.11.2026: «сколько по
 * контракту наверно там оплачено было»).
 *
 * Считается ТЕМ ЖЕ правилом, что и вкладка «Платежи» двигателя: платежи лежат в
 * договоре (`contract_payments`), слот — по двигателю, сумма — `slotTotals`. Одна
 * правда на две точки: лента заездов и вкладка платежей не могут разойтись.
 *
 * У заезда свой договор — значит и свой слот: деньги по договору основного цикла не
 * показываем в заезде по рекламации.
 */
export type EngineVisitPayments = {
  /** Оплачено по слоту двигателя в договоре заезда (копейки). */
  paidKop: number;
  /** Цена по договору для этого двигателя (копейки) — null, если цена не задана. */
  priceKop: number | null;
  /** Дата последнего платежа по заезду (ISO) — null, если платежей не было. */
  lastPaymentDate: string | null;
  /** Слот найден (двигатель есть в договоре) — иначе платежей нет вовсе. */
  hasSlot: boolean;
};

export function engineVisitPayments(args: {
  /** Платежи договора заезда (разобранный `contract_payments`). */
  contractPayments?: ContractPayments | null | undefined;
  /** Двигатель, чей слот ищем. */
  engineId: string;
}): EngineVisitPayments {
  const empty: EngineVisitPayments = { paidKop: 0, priceKop: null, lastPaymentDate: null, hasSlot: false };
  if (!args.contractPayments || !args.engineId) return empty;
  const slot = findSlotForEngine(args.contractPayments, args.engineId);
  if (!slot) return empty;
  const totals = slotTotals(slot);
  return {
    paidKop: totals.paidKop,
    priceKop: totals.priceKop ?? null,
    lastPaymentDate: totals.lastPaymentDate ?? null,
    hasSlot: true,
  };
}

/**
 * Подпись заезда для истории двигателя: «Приём по рекламации №1» / «Отправка по
 * рекламации №1» — заезды видны по порядку, включая рекламации (владелец
 * 10.11.2026: «чтоб мы видели, что там с ним происходило, по порядку, в том числе
 * и рекламации»).
 */
export function engineReclamationHistoryLines(reclamation: EngineReclamationDto): string[] {
  const lines: string[] = [];
  const accepted = timestampMsLoose(reclamation.acceptedAt);
  const shipped = timestampMsLoose(reclamation.shippedAt);
  if (accepted != null) lines.push(`Приём по рекламации №${reclamation.queueNo} — ${formatQueueDate(accepted)}`);
  if (shipped != null) lines.push(`Отправка по рекламации №${reclamation.queueNo} — ${formatQueueDate(shipped)}`);
  const nature = text(reclamation.defectNature);
  if (nature) lines.push(`Характер дефекта: ${nature}`);
  const act = text(reclamation.actNumber);
  if (act) lines.push(`Акт исследования: ${act}`);
  return lines;
}
