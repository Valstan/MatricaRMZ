import { describe, expect, it } from 'vitest';

import {
  resolveEngineVisitRepair,
  type EngineVisitRepairCard,
  type EngineVisitRepairStage,
} from './engineVisitRepair.js';

const DAY = 24 * 60 * 60 * 1000;
const card = (over): EngineVisitRepairCard => ({
  id: 'e1',
  arrivalDate: Date.UTC(2026, 8, 16),
  shipmentDate: Date.UTC(2024, 6, 13),
  shipmentInvoice: null,
  shipmentFlag: true,
  acceptedDate: null,
  acceptedFlag: false,
  repeatArrivalFlag: false,
  previousArrivalId: null,
  ...over,
});

const stage = (over): EngineVisitRepairStage => ({
  id: 's1',
  code: 'arrival',
  at: Date.UTC(2024, 5, 9),
  deleted: false,
  ...over,
});

describe('resolveEngineVisitRepair', () => {
  it('не трогает карточку, где отгрузка не раньше прихода', () => {
    const plan = resolveEngineVisitRepair({
      card: card({ shipmentDate: Date.UTC(2026, 8, 16) }),
      previousCard: null,
      laterCards: [],
      stages: [],
    });
    expect(plan.kind).toBe('coherent');
  });

  it('карточка повторного заезда: старые отгрузочные поля очищаются, если прошлый заезд их уже знает', () => {
    const previous = card({
      id: 'prev',
      arrivalDate: Date.UTC(2025, 11, 25),
      shipmentDate: Date.UTC(2026, 0, 30),
      shipmentInvoice: '№ 21',
    });
    const plan = resolveEngineVisitRepair({
      card: card({ id: 'cur', previousArrivalId: 'prev', repeatArrivalFlag: true }),
      previousCard: previous,
      laterCards: [],
      stages: [],
    });
    expect(plan).toMatchObject({
      kind: 'clear_current_shipment',
      engineId: 'cur',
      previousEngineId: 'prev',
      patchPrevious: {},
    });
    if (plan.kind !== 'clear_current_shipment') throw new Error('ожидался clear_current_shipment');
    expect(plan.patchCurrent).toMatchObject({
      status_customer_sent_date: null,
      status_customer_sent: false,
      shipment_invoice: null,
    });
  });

  it('карточка повторного заезда: недостающие отгрузочные поля прошлого заезда дописываются', () => {
    const previous = card({
      id: 'prev',
      arrivalDate: Date.UTC(2025, 11, 25),
      shipmentDate: null,
      shipmentInvoice: null,
    });
    const plan = resolveEngineVisitRepair({
      card: card({
        id: 'cur',
        previousArrivalId: 'prev',
        shipmentDate: Date.UTC(2026, 0, 30),
        shipmentInvoice: '21 от 30.01.2026',
      }),
      previousCard: previous,
      laterCards: [],
      stages: [],
    });
    if (plan.kind !== 'clear_current_shipment') throw new Error('ожидался clear_current_shipment');
    expect(plan.patchPrevious).toMatchObject({
      status_customer_sent_date: Date.UTC(2026, 0, 30),
      status_customer_sent: true,
      shipment_invoice: '21 от 30.01.2026',
    });
  });

  it('прошлый заезд ссылается на карточку: приход восстанавливается по старому этапу', () => {
    const plan = resolveEngineVisitRepair({
      card: card({ id: 'past' }),
      previousCard: null,
      laterCards: [card({ id: 'later', arrivalDate: Date.UTC(2026, 8, 16), shipmentDate: null })],
      stages: [stage({ id: 's1', code: 'arrival', at: Date.UTC(2024, 5, 9) })],
    });
    expect(plan).toEqual({
      kind: 'fix_past_arrival',
      engineId: 'past',
      arrivalDate: Date.UTC(2024, 5, 9),
    });
  });

  it('прошлый заезд без старого этапа: приход ставится по дню отгрузки', () => {
    const shipmentDate = Date.UTC(2024, 6, 13);
    const plan = resolveEngineVisitRepair({
      card: card({ id: 'past', shipmentDate }),
      previousCard: null,
      laterCards: [card({ id: 'later', shipmentDate: null })],
      stages: [],
    });
    expect(plan).toEqual({
      kind: 'fix_past_arrival',
      engineId: 'past',
      arrivalDate: shipmentDate,
    });
  });

  it('одинокая испорченная карточка: отгрузка уходит в новый прошлый заезд, текущая помечается повторной', () => {
    const shipmentDate = Date.UTC(2024, 6, 13);
    const plan = resolveEngineVisitRepair({
      card: card({
        id: 'cur',
        shipmentDate,
        shipmentInvoice: '21 от 13.07.2024',
        acceptedDate: shipmentDate,
        acceptedFlag: true,
      }),
      previousCard: null,
      laterCards: [],
      stages: [],
    });
    if (plan.kind !== 'split_visit') throw new Error('ожидался split_visit');
    expect(plan.createPastVisit).toEqual({
      arrivalDate: shipmentDate,
      shipmentDate,
      shipmentInvoice: '21 от 13.07.2024',
      statusCustomerSent: true,
      statusCustomerAccepted: true,
      acceptedDate: shipmentDate,
      repeatArrivalFlag: true,
    });
    expect(plan.patchCurrent).toMatchObject({
      status_customer_sent_date: null,
      status_customer_sent: false,
      status_customer_accepted_date: null,
      status_customer_accepted: false,
      shipment_invoice: null,
      repeat_arrival_flag: true,
    });
    expect(plan.moveStageIds).toEqual([]);
  });

  it('старый этап прихода и поздняя живая отгрузка: прошлый заезд получает старый приход, текущая — позднюю отгрузку', () => {
    const oldArrival = Date.UTC(2025, 8, 23);
    const oldShipment = Date.UTC(2026, 1, 4);
    const currentShipment = Date.UTC(2026, 9, 11);
    const plan = resolveEngineVisitRepair({
      card: card({
        id: 'cur',
        arrivalDate: Date.UTC(2026, 5, 24),
        shipmentDate: oldShipment,
      }),
      previousCard: null,
      laterCards: [],
      stages: [
        stage({ id: 'old-arrival', code: 'arrival', at: oldArrival }),
        stage({ id: 'old-shipped', code: 'shipped', at: oldShipment }),
        stage({ id: 'current-arrival', code: 'arrival', at: Date.UTC(2026, 5, 24) }),
        stage({ id: 'current-shipped', code: 'shipped', at: currentShipment }),
        stage({ id: 'card', code: 'card_created', at: oldShipment + DAY }),
      ],
    });
    if (plan.kind !== 'split_visit') throw new Error('ожидался split_visit');
    expect(plan.createPastVisit.arrivalDate).toBe(oldArrival);
    expect(plan.createPastVisit.shipmentDate).toBe(oldShipment);
    expect(plan.patchCurrent).toMatchObject({
      status_customer_sent_date: currentShipment,
      status_customer_sent: true,
      shipment_invoice: null,
      repeat_arrival_flag: true,
    });
    expect(plan.moveStageIds).toEqual(['old-arrival', 'old-shipped']);
  });
});
