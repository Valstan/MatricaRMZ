/**
 * Починка уже испорченных карточек: отгрузка раньше прихода.
 *
 * Правило владельца: дата отгрузки не может быть раньше даты прихода. Если в
 * карточке это нарушено, отгрузочные поля принадлежат ПРОШЛОМУ заезду — их надо
 * перенести в отдельную карточку прошлого заезда, а текущую карточку оставить
 * без них и отметить повторным заездом.
 *
 * Здесь — чистое решение «что сделать», без чтения БД и записи: скрипт починки
 * только собирает факты и исполняет план, а тесты проверяют само правило.
 */

export type EngineVisitRepairCard = {
  id: string;
  arrivalDate: number | null;
  shipmentDate: number | null;
  shipmentInvoice: string | null;
  shipmentFlag: boolean;
  acceptedDate: number | null;
  acceptedFlag: boolean;
  repeatArrivalFlag: boolean;
  previousArrivalId: string | null;
};

export type EngineVisitRepairStage = {
  id: string;
  code: string | null;
  at: number | null;
  deleted: boolean;
};

export type EngineVisitRepairContext = {
  card: EngineVisitRepairCard;
  /** Карточка предыдущего заезда, если она есть. */
  previousCard: EngineVisitRepairCard | null;
  /** Живые карточки, которые ссылаются на эту как на предыдущий заезд. */
  laterCards: readonly EngineVisitRepairCard[];
  stages: readonly EngineVisitRepairStage[];
};

export type EngineVisitCardPatch = {
  arrival_date?: number | null;
  status_customer_sent_date?: number | null;
  status_customer_sent?: boolean;
  status_customer_accepted_date?: number | null;
  status_customer_accepted?: boolean;
  shipment_invoice?: string | null;
  repeat_arrival_flag?: boolean;
  previous_arrival_id?: string | null;
};

/** Поля новой карточки прошлого заезда. */
export type EngineVisitPastCardProposal = {
  arrivalDate: number;
  shipmentDate: number;
  shipmentInvoice: string | null;
  statusCustomerSent: boolean;
  statusCustomerAccepted: boolean;
  acceptedDate: number | null;
  repeatArrivalFlag: boolean;
};

export type EngineVisitRepairPlan =
  | { kind: 'coherent' }
  | { kind: 'fix_past_arrival'; engineId: string; arrivalDate: number }
  | {
      kind: 'clear_current_shipment';
      engineId: string;
      previousEngineId: string;
      patchCurrent: EngineVisitCardPatch;
      patchPrevious: EngineVisitCardPatch;
    }
  | {
      kind: 'split_visit';
      currentEngineId: string;
      createPastVisit: EngineVisitPastCardProposal;
      patchCurrent: EngineVisitCardPatch;
      moveStageIds: string[];
    };

function time(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : null;
}

function isIncoherent(card: EngineVisitRepairCard): boolean {
  const arrival = time(card.arrivalDate);
  const shipment = time(card.shipmentDate);
  return arrival != null && shipment != null && shipment < arrival;
}

function stageTime(stage: EngineVisitRepairStage): number | null {
  if (stage.deleted) return null;
  return time(stage.at);
}

/** Приход прошлого заезда: самая поздняя живая метка «Приемка на завод» не позже отгрузки. */
function pastArrivalFromStages(
  stages: readonly EngineVisitRepairStage[],
  shipmentDate: number,
): number | null {
  let found: number | null = null;
  for (const stage of stages) {
    if (String(stage.code ?? '').toLowerCase() !== 'arrival') continue;
    const at = stageTime(stage);
    if (at != null && at <= shipmentDate && (found == null || at > found)) found = at;
  }
  return found;
}

/** Отгрузка текущего заезда по живой метке «Отгрузка заказчику» после прихода. */
function currentShipmentFromStages(
  stages: readonly EngineVisitRepairStage[],
  arrivalDate: number,
): number | null {
  let found: number | null = null;
  for (const stage of stages) {
    if (String(stage.code ?? '').toLowerCase() !== 'shipped') continue;
    const at = stageTime(stage);
    if (at != null && at > arrivalDate && (found == null || at > found)) found = at;
  }
  return found;
}

/** Старые этапы заезда, которые уходят в карточку прошлого заезда. */
function oldStageIdsToMove(
  stages: readonly EngineVisitRepairStage[],
  shipmentDate: number,
): string[] {
  return stages
    .filter((stage) => {
      const at = stageTime(stage);
      if (at == null || at > shipmentDate) return false;
      const code = String(stage.code ?? '').toLowerCase();
      return code !== 'card_created';
    })
    .map((stage) => stage.id);
}

function clearShipmentPatch(card: EngineVisitRepairCard, arrivalDate: number): EngineVisitCardPatch {
  const staleAccepted =
    time(card.acceptedDate) != null && time(card.acceptedDate)! < arrivalDate;
  return {
    status_customer_sent_date: null,
    status_customer_sent: false,
    shipment_invoice: null,
    ...(staleAccepted
      ? { status_customer_accepted_date: null, status_customer_accepted: false }
      : {}),
  };
}

function previousShipmentPatch(
  previous: EngineVisitRepairCard | null,
  card: EngineVisitRepairCard,
  arrivalDate: number,
): EngineVisitCardPatch {
  if (!previous) return {};
  const patch: EngineVisitCardPatch = {};
  const shipmentDate = time(card.shipmentDate);
  const acceptedDate = time(card.acceptedDate);
  const previousShipment = time(previous.shipmentDate);
  const previousAccepted = time(previous.acceptedDate);
  if (shipmentDate != null && previousShipment == null) {
    patch.status_customer_sent_date = shipmentDate;
    patch.status_customer_sent = true;
  }
  if (card.shipmentInvoice && !previous.shipmentInvoice) {
    patch.shipment_invoice = card.shipmentInvoice;
  }
  if (acceptedDate != null && acceptedDate < arrivalDate && previousAccepted == null) {
    patch.status_customer_accepted_date = acceptedDate;
    patch.status_customer_accepted = true;
  }
  return patch;
}

export function resolveEngineVisitRepair(ctx: EngineVisitRepairContext): EngineVisitRepairPlan {
  const { card } = ctx;
  if (!isIncoherent(card)) return { kind: 'coherent' };

  const arrivalDate = time(card.arrivalDate)!;
  const shipmentDate = time(card.shipmentDate)!;

  // Карточка — более поздний заезд: отгрузка раньше её прихода принадлежит
  // предыдущему заезду. Ничего нового не заводим.
  if (card.previousArrivalId) {
    return {
      kind: 'clear_current_shipment',
      engineId: card.id,
      previousEngineId: card.previousArrivalId,
      patchCurrent: clearShipmentPatch(card, arrivalDate),
      patchPrevious: previousShipmentPatch(ctx.previousCard, card, arrivalDate),
    };
  }

  // На эту карточку уже ссылаются как на прошлый заезд: значит, её дата прихода
  // — от более позднего заезда, а сама она должна остаться прошлой. Её приход
  // восстанавливаем по старому этапу, а без него — по дню отгрузки.
  if (ctx.laterCards.length > 0) {
    const pastArrival = pastArrivalFromStages(ctx.stages, shipmentDate) ?? shipmentDate;
    return { kind: 'fix_past_arrival', engineId: card.id, arrivalDate: pastArrival };
  }

  const pastArrival = pastArrivalFromStages(ctx.stages, shipmentDate) ?? shipmentDate;
  const staleAccepted =
    time(card.acceptedDate) != null && time(card.acceptedDate)! < arrivalDate;
  const acceptedDate = staleAccepted ? time(card.acceptedDate) : null;
  const currentShipment = currentShipmentFromStages(ctx.stages, arrivalDate);
  const patchCurrent: EngineVisitCardPatch = {
    ...clearShipmentPatch(card, arrivalDate),
    repeat_arrival_flag: true,
    ...(currentShipment != null
      ? { status_customer_sent_date: currentShipment, status_customer_sent: true }
      : {}),
  };
  return {
    kind: 'split_visit',
    currentEngineId: card.id,
    createPastVisit: {
      arrivalDate: pastArrival,
      shipmentDate,
      shipmentInvoice: card.shipmentInvoice,
      statusCustomerSent: true,
      statusCustomerAccepted: acceptedDate != null,
      acceptedDate,
      repeatArrivalFlag: true,
    },
    patchCurrent,
    moveStageIds: oldStageIdsToMove(ctx.stages, shipmentDate),
  };
}
