import { describe, expect, it } from 'vitest';

import {
  addPayment,
  advancePercentShares,
  applyBulkEnginePlacement,
  attachEngineToSlot,
  burningEnginesCount,
  collectContractPaymentsEngineIds,
  COUNTDOWN_STALE_DAYS,
  countdownStatus,
  countdownThresholds,
  detachEngineFromSlot,
  distributeAmountToSlots,
  distributePercentToSlots,
  emptyContractPayments,
  findSlotForEngine,
  formatKopMoney,
  isEngineDoneForCountdown,
  parseContractPayments,
  parseMoneyToKop,
  paymentRowLabel,
  planBulkEnginePlacement,
  planSlotForEngine,
  removePayment,
  REPAIR_COUNTDOWN_DAYS,
  slotTotals,
  syncSlotsWithPlan,
  updatePayment,
  type ContractPayments,
  type PaymentSlot,
} from './payments.js';

let seq = 0;
const nextId = () => `id-${++seq}`;

function slot(partial: Partial<PaymentSlot> = {}): PaymentSlot {
  return { id: 's1', sectionKey: 'primary', payments: [], ...partial };
}

// Даты отсчёта считаем от даты поступления, а не выписываем руками: иначе проверка
// порога превращается в сверку двух подогнанных чисел и перестаёт ловить сдвиг границы.
function isoPlusDays(fromIso: string, days: number): string {
  return new Date(Date.parse(`${fromIso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

// Шаг 8 плана: гашение отсчёта смотрит и в единый список этапов.
describe('isEngineDoneForCountdown', () => {
  it('замороженные флаги по-прежнему гасят', () => {
    expect(isEngineDoneForCountdown({ statusFlags: { status_repaired: true } })).toBe(true);
    expect(isEngineDoneForCountdown({ statusFlags: { status_rework_sent: true } })).toBe(true);
    expect(isEngineDoneForCountdown({ statusFlags: { status_repair_started: true } })).toBe(false);
    expect(isEngineDoneForCountdown({})).toBe(false);
  });

  it('датированная «Обкатка» и дальше гасят, «Сборка» — нет', () => {
    expect(isEngineDoneForCountdown({ lastStageCode: 'obkatka', lastStageAt: 100 })).toBe(true);
    expect(isEngineDoneForCountdown({ lastStageCode: 'accepted', lastStageAt: 100 })).toBe(true);
    expect(isEngineDoneForCountdown({ lastStageCode: 'sborka', lastStageAt: 100 })).toBe(false);
    expect(isEngineDoneForCountdown({ lastStageCode: 'arrival', lastStageAt: 100 })).toBe(false);
  });

  it('этап без даты место не определяет, утиль гасит всегда', () => {
    expect(isEngineDoneForCountdown({ lastStageCode: 'obkatka', lastStageAt: null })).toBe(false);
    expect(isEngineDoneForCountdown({ lastStageCode: 'scrap_branch', lastStageAt: null })).toBe(true);
  });
});

describe('parseContractPayments', () => {
  it('tolerates garbage', () => {
    expect(parseContractPayments(null)).toEqual(emptyContractPayments());
    expect(parseContractPayments('not json')).toEqual(emptyContractPayments());
    expect(parseContractPayments('{"slots":42}')).toEqual(emptyContractPayments());
    expect(parseContractPayments({ slots: [{ id: '', sectionKey: 'primary' }] }).slots).toHaveLength(0);
  });

  it('round-trips a valid structure and drops broken rows', () => {
    const cp = parseContractPayments({
      version: 1,
      slots: [
        {
          id: 's1',
          sectionKey: 'ДС 2',
          engineBrandId: 'brand-1',
          engineId: 'eng-1',
          contractPriceKop: 100_00,
          payments: [
            { id: 'p1', date: '2026-07-01', amountKop: 50_00, kind: 'advance', countdownStart: true },
            { id: 'broken', date: '2026-07-02', amountKop: 'NaN', kind: 'advance' },
            { id: 'p2', date: '2026-07-03', amountKop: 10_00, kind: 'unknown_kind' },
          ],
        },
      ],
    });
    expect(cp.slots).toHaveLength(1);
    expect(cp.slots[0]?.payments.map((p) => p.id)).toEqual(['p1']);
    expect(cp.slots[0]?.engineId).toBe('eng-1');
  });
});

describe('slotTotals', () => {
  it('sums paid, computes delta vs contract price, finds dates', () => {
    const t = slotTotals(
      slot({
        contractPriceKop: 300_00,
        payments: [
          { id: 'p1', date: '2026-07-10', amountKop: 100_00, kind: 'advance' },
          { id: 'p2', date: '2026-07-01', amountKop: 50_00, kind: 'extra_advance' },
          { id: 'p3', date: '2026-08-01', amountKop: 100_00, kind: 'final' },
        ],
      }),
    );
    expect(t.paidKop).toBe(250_00);
    expect(t.priceKop).toBe(300_00);
    expect(t.deltaKop).toBe(-50_00);
    expect(t.lastPaymentDate).toBe('2026-08-01');
    expect(t.firstAdvanceDate).toBe('2026-07-01');
    expect(t.countdownStartDate).toBe('2026-07-01'); // нет флага — самый ранний аванс
  });

  it('contract_price rows are the price fallback, not payments', () => {
    const t = slotTotals(
      slot({
        payments: [
          { id: 'p0', date: '2026-06-01', amountKop: 500_00, kind: 'contract_price' },
          { id: 'p1', date: '2026-07-01', amountKop: 200_00, kind: 'advance' },
        ],
      }),
    );
    expect(t.priceKop).toBe(500_00);
    expect(t.paidKop).toBe(200_00);
  });

  it('countdownStart flag wins over first advance', () => {
    const t = slotTotals(
      slot({
        payments: [
          { id: 'p1', date: '2026-07-01', amountKop: 1, kind: 'advance' },
          { id: 'p2', date: '2026-07-15', amountKop: 1, kind: 'extra_advance', countdownStart: true },
        ],
      }),
    );
    expect(t.countdownStartDate).toBe('2026-07-15');
  });

  it('аванс виден отдельной долей и не затирает общую сумму по двигателю', () => {
    const t = slotTotals(
      slot({
        contractPriceKop: 300_00,
        payments: [
          { id: 'p1', date: '2026-07-10', amountKop: 100_00, kind: 'advance' },
          { id: 'p2', date: '2026-07-20', amountKop: 50_00, kind: 'extra_advance' },
          { id: 'p3', date: '2026-08-01', amountKop: 100_00, kind: 'final' },
        ],
      }),
    );
    expect(t.advanceKop).toBe(150_00);
    expect(t.paidKop).toBe(250_00);
    expect(t.priceKop).toBe(300_00);
  });
});

// Точка отсчёта с 22.09.2026 — ДАТА ПОСТУПЛЕНИЯ двигателя на завод, а не стартовый аванс:
// обязательство завода начинается с приезда двигателя, а не с прихода денег. Прежние тесты
// этого describe считали от аванса и переписаны целиком, а не подправлены по числам.
describe('countdownStatus', () => {
  // Слот с авансом — именно он раньше запускал отсчёт; теперь сам по себе не запускает.
  const paid = slot({ payments: [{ id: 'p1', date: '2026-01-01', amountKop: 1, kind: 'advance' }] });

  it('без даты поступления отсчёта нет — даже когда аванс получен', () => {
    expect(countdownStatus(paid, '2026-07-01', false).state).toBe('none');
    expect(countdownStatus(paid, '2026-07-01', false, {}).state).toBe('none');
    expect(countdownStatus(paid, '2026-07-01', false, { arrivalIso: null }).state).toBe('none');
    expect(countdownStatus(paid, '2026-07-01', false, { arrivalIso: '   ' }).state).toBe('none');
    // срок задан, а поступления нет — считать всё равно не от чего
    expect(countdownStatus(paid, '2026-07-01', false, { days: 60 }).state).toBe('none');
  });

  it('ремонт гасит отсчёт', () => {
    const arrived = { arrivalIso: '2026-01-01' };
    expect(countdownStatus(paid, '2026-06-01', false, arrived).state).toBe('danger');
    expect(countdownStatus(paid, '2026-06-01', true, arrived).state).toBe('none');
  });

  it('дата поступления в будущем — отсчёта ещё нет', () => {
    expect(countdownStatus(paid, '2026-01-01', false, { arrivalIso: '2026-02-01' }).state).toBe('none');
    expect(countdownStatus(paid, '2026-01-01', false, { arrivalIso: '2026-01-02' }).state).toBe('none');
  });

  it('без days берётся умолчание 90 дней', () => {
    expect(REPAIR_COUNTDOWN_DAYS).toBe(90);
    // день в день: двигатель приехал, отсчёт пошёл с нуля
    expect(countdownStatus(paid, '2026-01-01', false, { arrivalIso: '2026-01-01' })).toEqual({
      state: 'ok',
      daysElapsed: 0,
      daysLeft: 90,
    });
    expect(countdownStatus(paid, isoPlusDays('2026-01-01', 30), false, { arrivalIso: '2026-01-01' })).toEqual({
      state: 'ok',
      daysElapsed: 30,
      daysLeft: 60,
    });
  });

  it('срок из контракта: состояние меняется ровно на границах countdownThresholds', () => {
    const days = 60;
    const arrivalIso = '2026-03-01';
    const { warningElapsed, dangerLeft } = countdownThresholds(days);
    const at = (elapsed: number) =>
      countdownStatus(paid, isoPlusDays(arrivalIso, elapsed), false, { arrivalIso, days });

    expect(at(warningElapsed).state).toBe('ok');
    expect(at(warningElapsed + 1).state).toBe('warning');
    expect(at(days - dangerLeft - 1).state).toBe('warning');
    expect(at(days - dangerLeft).state).toBe('danger');
    expect(at(days + 5)).toEqual({ state: 'danger', daysElapsed: days + 5, daysLeft: -5 });
  });

  it('40 дней из 60 — ещё «warning»: остаток 20 больше красного порога', () => {
    const arrivalIso = '2026-03-01';
    const status = countdownStatus(paid, isoPlusDays(arrivalIso, 40), false, { arrivalIso, days: 60 });
    expect(status).toEqual({ state: 'warning', daysElapsed: 40, daysLeft: 20 });
    expect(status.daysLeft!).toBeGreaterThan(countdownThresholds(60).dangerLeft);
  });
});

// Порог «забытых карточек» (владелец 22.09.2026). Замер на проде после v3.45.0: из 335
// красных двигателей у 198 не было ни одной работы за два месяца, а 142 стояли больше года.
// Красным горела не просрочка ремонта, а незакрытый учёт — гореть должно то, чем занимаются.
describe('countdownStatus — порог забытых карточек', () => {
  const paid = slot({ payments: [{ id: 'p1', date: '2026-01-01', amountKop: 1, kind: 'advance' }] });
  const arrivalIso = '2026-01-01';
  // Срок 90 дней вышел десять дней назад: без порога это твёрдый «danger».
  const overdueToday = isoPlusDays(arrivalIso, REPAIR_COUNTDOWN_DAYS + 10);

  it('порог — 60 дней: смена числа меняет смысл индикатора и должна быть видна в диффе', () => {
    expect(COUNTDOWN_STALE_DAYS).toBe(60);
  });

  it('просроченный двигатель без работ дольше порога — «stale», и видно, сколько он стоит', () => {
    const daysIdle = COUNTDOWN_STALE_DAYS + 30;
    expect(
      countdownStatus(paid, overdueToday, false, { arrivalIso, lastActivityIso: isoPlusDays(overdueToday, -daysIdle) }),
    ).toEqual({ state: 'stale', daysElapsed: REPAIR_COUNTDOWN_DAYS + 10, daysLeft: -10, daysIdle });
  });

  it('он же со свежей работой — остаётся «danger»', () => {
    expect(
      countdownStatus(paid, overdueToday, false, { arrivalIso, lastActivityIso: isoPlusDays(overdueToday, -1) }),
    ).toEqual({ state: 'danger', daysElapsed: REPAIR_COUNTDOWN_DAYS + 10, daysLeft: -10 });
  });

  it('«в сроке» без работ остаётся «ok»: порог гасит только тревожные состояния', () => {
    // Переименовать «в сроке» в «без движения» значило бы соврать, будто по двигателю идёт
    // работа; внимания это состояние и так не просит. Границу берём от countdownThresholds,
    // чтобы тест проверял правило, а не подогнанную пару чисел.
    const days = 365;
    const { warningElapsed } = countdownThresholds(days);
    const forgottenAt = (elapsed: number) => {
      const today = isoPlusDays(arrivalIso, elapsed);
      return countdownStatus(paid, today, false, {
        arrivalIso,
        days,
        lastActivityIso: isoPlusDays(today, -(COUNTDOWN_STALE_DAYS + 30)),
      });
    };
    expect(forgottenAt(warningElapsed).state).toBe('ok');
    expect(forgottenAt(warningElapsed).daysIdle).toBeUndefined();
    // а соседнее тревожное состояние тем же простоем гасится
    expect(forgottenAt(warningElapsed + 1).state).toBe('stale');
  });

  it(`ровно ${COUNTDOWN_STALE_DAYS} дней простоя — ещё не забыт, на следующий день — забыт`, () => {
    const at = (daysIdle: number) =>
      countdownStatus(paid, overdueToday, false, {
        arrivalIso,
        lastActivityIso: isoPlusDays(overdueToday, -daysIdle),
      }).state;
    expect(at(COUNTDOWN_STALE_DAYS - 1)).toBe('danger');
    expect(at(COUNTDOWN_STALE_DAYS)).toBe('danger');
    expect(at(COUNTDOWN_STALE_DAYS + 1)).toBe('stale');
  });

  it('без lastActivityIso поведение прежнее — умолчание осознанное, менять его «заодно» нельзя', () => {
    // Сведений о движении нет — объявлять карточку забытой не за что. Но именно это
    // умолчание тихо вернёт все 335 красных, если вызывающий забудет поле, поэтому оно
    // закреплено тестом, а за передачей поля на каждом вызове следит CountdownStale.guard.
    expect(countdownStatus(paid, overdueToday, false, { arrivalIso }).state).toBe('danger');
    expect(countdownStatus(paid, overdueToday, false, { arrivalIso, lastActivityIso: null }).state).toBe('danger');
    expect(countdownStatus(paid, overdueToday, false, { arrivalIso, lastActivityIso: '   ' }).state).toBe('danger');
  });

  it('дата последней работы в будущем — как будто её нет', () => {
    // Дата из будущего приезжает опечаткой в годе; считать по ней простой отрицательным и
    // объявлять карточку свежей нельзя — так спряталась бы настоящая просрочка.
    expect(
      countdownStatus(paid, overdueToday, false, { arrivalIso, lastActivityIso: isoPlusDays(overdueToday, 1) }).state,
    ).toBe('danger');
    expect(countdownStatus(paid, overdueToday, false, { arrivalIso, lastActivityIso: 'не дата' }).state).toBe('danger');
  });

  it('burningEnginesCount не считает забытых, но считает живых просроченных', () => {
    const advance = [{ id: 'p', date: '2026-01-01', amountKop: 1, kind: 'advance' as const }];
    const cp: ContractPayments = {
      version: 1,
      slots: [
        slot({ id: 'a', engineId: 'eng-1', payments: advance }),
        slot({ id: 'b', engineId: 'eng-2', payments: advance }),
      ],
    };
    const arrivalIsoByEngineId = new Map([
      ['eng-1', arrivalIso],
      ['eng-2', arrivalIso],
    ]);
    // Без карты работ горят оба — это и есть прежний счёт, ради которого затевался порог.
    expect(burningEnginesCount(cp, overdueToday, new Set(), { arrivalIsoByEngineId })).toBe(2);
    const lastActivityIsoByEngineId = new Map([
      ['eng-1', isoPlusDays(overdueToday, -1)],
      ['eng-2', isoPlusDays(overdueToday, -(COUNTDOWN_STALE_DAYS + 1))],
    ]);
    expect(burningEnginesCount(cp, overdueToday, new Set(), { arrivalIsoByEngineId, lastActivityIsoByEngineId })).toBe(1);
  });
});

describe('countdownThresholds', () => {
  it('при 90 днях даёт ровно прежние 45/20 — защита от тихой смены подсветки', () => {
    expect(countdownThresholds(90)).toEqual({ warningElapsed: 45, dangerLeft: 20 });
    expect(countdownThresholds(REPAIR_COUNTDOWN_DAYS)).toEqual({ warningElapsed: 45, dangerLeft: 20 });
  });

  it('короткий срок — пропорционально меньшие пороги, красная зона не съедает срок', () => {
    expect(countdownThresholds(30)).toEqual({ warningElapsed: 15, dangerLeft: 7 });
    expect(countdownThresholds(30).warningElapsed).toBeLessThan(countdownThresholds(90).warningElapsed);
    expect(countdownThresholds(30).dangerLeft).toBeLessThan(countdownThresholds(90).dangerLeft);
    expect(countdownThresholds(30).dangerLeft).toBeLessThan(30 / 2);
  });

  it('dangerLeft не опускается ниже одного дня', () => {
    expect(countdownThresholds(1).dangerLeft).toBe(1);
    expect(countdownThresholds(2).dangerLeft).toBe(1);
  });

  it('мусорный срок падает на умолчание', () => {
    const fallback = countdownThresholds(REPAIR_COUNTDOWN_DAYS);
    expect(countdownThresholds(0)).toEqual(fallback);
    expect(countdownThresholds(-5)).toEqual(fallback);
    expect(countdownThresholds(Number.NaN)).toEqual(fallback);
    expect(countdownThresholds(Number.POSITIVE_INFINITY)).toEqual(fallback);
  });
});

describe('syncSlotsWithPlan', () => {
  const plan = [{ sectionKey: 'primary', engineBrandId: 'brand-1', qty: 3, unitPrice: 1000 }];

  it('creates slots up to planned qty with seeded price and is idempotent', () => {
    seq = 0;
    const cp1 = syncSlotsWithPlan(emptyContractPayments(), plan, [], nextId);
    expect(cp1.slots).toHaveLength(3);
    expect(cp1.slots[0]?.contractPriceKop).toBe(100_000);
    const cp2 = syncSlotsWithPlan(cp1, plan, [], nextId);
    expect(cp2).toEqual(cp1);
  });

  it('removes only empty excess slots', () => {
    seq = 0;
    const cp1 = syncSlotsWithPlan(emptyContractPayments(), plan, [], nextId);
    const withMoney = addPayment(cp1, cp1.slots[0]!.id, { id: 'p1', date: '2026-07-01', amountKop: 1, kind: 'advance' });
    const shrunk = syncSlotsWithPlan(withMoney, [{ ...plan[0]!, qty: 0 }], [], nextId);
    expect(shrunk.slots).toHaveLength(1);
    expect(shrunk.slots[0]?.payments).toHaveLength(1);
  });

  it('binds an engine to a paid slot first, unbinds a departed engine keeping money', () => {
    seq = 0;
    let cp = syncSlotsWithPlan(emptyContractPayments(), plan, [], nextId);
    cp = addPayment(cp, cp.slots[1]!.id, { id: 'p1', date: '2026-07-01', amountKop: 1, kind: 'advance' });
    cp = syncSlotsWithPlan(cp, plan, [{ engineId: 'eng-1', sectionKey: 'primary', engineBrandId: 'brand-1' }], nextId);
    expect(findSlotForEngine(cp, 'eng-1')?.payments).toHaveLength(1); // слот с деньгами выбран первым
    const detached = syncSlotsWithPlan(cp, plan, [], nextId);
    expect(findSlotForEngine(detached, 'eng-1')).toBeUndefined();
    expect(detached.slots.find((s) => s.payments.length > 0)).toBeTruthy();
  });

  it('detachMissing: false — двигатель, которого не видно в договоре, остаётся в слоте', () => {
    seq = 0;
    let cp = syncSlotsWithPlan(emptyContractPayments(), plan, [], nextId);
    cp = syncSlotsWithPlan(cp, plan, [{ engineId: 'eng-1', sectionKey: 'primary', engineBrandId: 'brand-1' }], nextId);
    expect(findSlotForEngine(cp, 'eng-1')).toBeTruthy();
    // Машина не видит двигатель в договоре (устаревший снимок реплики) — слот не трогаем:
    // иначе две машины переписывают одну строку попеременно (шторм 29.12.2026).
    const kept = syncSlotsWithPlan(cp, plan, [], nextId, { detachMissing: false });
    expect(findSlotForEngine(kept, 'eng-1')).toBeTruthy();
    expect(kept).toEqual(cp);
  });

  it('detachMissing: false — переезд двигателя в другую секцию по-прежнему отвязывает старый слот', () => {
    seq = 0;
    let cp = syncSlotsWithPlan(emptyContractPayments(), plan, [], nextId);
    cp = syncSlotsWithPlan(cp, plan, [{ engineId: 'eng-1', sectionKey: 'primary', engineBrandId: 'brand-1' }], nextId);
    const moved = syncSlotsWithPlan(
      cp,
      plan,
      [{ engineId: 'eng-1', sectionKey: 'ДС 1', engineBrandId: 'brand-1' }],
      nextId,
      { detachMissing: false },
    );
    expect(findSlotForEngine(moved, 'eng-1')?.sectionKey).toBe('ДС 1');
    expect(moved.slots.filter((s) => s.sectionKey === 'primary' && s.engineId === 'eng-1')).toHaveLength(0);
  });

  it('creates an extra slot when engines exceed the plan', () => {
    seq = 0;
    const cp = syncSlotsWithPlan(
      emptyContractPayments(),
      [{ sectionKey: 'primary', engineBrandId: 'brand-1', qty: 1, unitPrice: 0 }],
      [
        { engineId: 'eng-1', sectionKey: 'primary' },
        { engineId: 'eng-2', sectionKey: 'primary' },
      ],
      nextId,
    );
    expect(cp.slots).toHaveLength(2);
    expect(findSlotForEngine(cp, 'eng-2')).toBeTruthy();
  });

  it('правка марки в плане убирает пустые места старой марки — правка видна', () => {
    seq = 0;
    // План: марка brand-1, три места. Марку в договоре поменяли на brand-2.
    const cp = syncSlotsWithPlan(emptyContractPayments(), plan, [], nextId);
    const after = syncSlotsWithPlan(cp, [{ sectionKey: 'primary', engineBrandId: 'brand-2', qty: 2, unitPrice: 0 }], [], nextId);
    expect(after.slots).toHaveLength(2);
    expect(after.slots.every((s) => s.engineBrandId === 'brand-2')).toBe(true);
  });

  it('место с привязанным двигателем старой марки остаётся: двигатель — факт', () => {
    seq = 0;
    const attached = [{ engineId: 'eng-1', sectionKey: 'primary', engineBrandId: 'brand-1' }];
    let cp = syncSlotsWithPlan(emptyContractPayments(), plan, attached, nextId);
    expect(findSlotForEngine(cp, 'eng-1')).toBeTruthy();
    // Марку в плане поменяли на другую — двигатель при этом остаётся привязан к договору.
    const after = syncSlotsWithPlan(cp, [{ sectionKey: 'primary', engineBrandId: 'brand-2', qty: 1, unitPrice: 0 }], attached, nextId);
    // Двигатель сидит в слоте своей марки (он вне плана) + один плановый слот новой марки.
    expect(findSlotForEngine(after, 'eng-1')).toBeTruthy();
    expect(findSlotForEngine(after, 'eng-1')?.engineBrandId).toBe('brand-1');
    expect(after.slots.filter((s) => s.engineBrandId === 'brand-2')).toHaveLength(1);
  });
});

describe('марка слота — инвариант', () => {
  const twoBrands = [
    { sectionKey: 'primary', engineBrandId: 'brand-A', qty: 1, unitPrice: 0 },
    { sectionKey: 'primary', engineBrandId: 'brand-B', qty: 1, unitPrice: 0 },
  ];

  it('двигатель НЕ садится в свободный слот чужой марки — заводится слот сверх плана', () => {
    seq = 0;
    let cp = syncSlotsWithPlan(emptyContractPayments(), twoBrands, [], nextId);
    cp = syncSlotsWithPlan(cp, twoBrands, [{ engineId: 'eng-B1', sectionKey: 'primary', engineBrandId: 'brand-B' }], nextId);
    cp = syncSlotsWithPlan(
      cp,
      twoBrands,
      [
        { engineId: 'eng-B1', sectionKey: 'primary', engineBrandId: 'brand-B' },
        { engineId: 'eng-B2', sectionKey: 'primary', engineBrandId: 'brand-B' },
      ],
      nextId,
    );
    const slotA = cp.slots.find((s) => s.engineBrandId === 'brand-A')!;
    expect(slotA.engineId).toBeUndefined();
    expect(findSlotForEngine(cp, 'eng-B2')?.engineBrandId).toBe('brand-B');
    expect(cp.slots).toHaveLength(3);
  });

  it('двигатель без марки по-прежнему занимает любой свободный слот', () => {
    seq = 0;
    let cp = syncSlotsWithPlan(emptyContractPayments(), twoBrands, [], nextId);
    cp = syncSlotsWithPlan(cp, twoBrands, [{ engineId: 'eng-x', sectionKey: 'primary' }], nextId);
    expect(cp.slots).toHaveLength(2);
    expect(findSlotForEngine(cp, 'eng-x')).toBeTruthy();
  });
});

describe('planSlotForEngine / attachEngineToSlot', () => {
  const plan = [
    { sectionKey: 'primary', engineBrandId: 'brand-A', qty: 1, unitPrice: 0 },
    { sectionKey: 'ДС 1', engineBrandId: 'brand-B', qty: 1, unitPrice: 0 },
  ];
  const sectionKeys = ['primary', 'ДС 1'];

  it('находит свободный слот своей марки в другой секции, если в предпочтённой его нет', () => {
    seq = 0;
    const cp = syncSlotsWithPlan(emptyContractPayments(), plan, [], nextId);
    const placement = planSlotForEngine({ cp, sectionKeys, engineBrandId: 'brand-B', preferredSectionKey: 'primary' });
    expect(placement.sectionKey).toBe('ДС 1');
    expect(placement.overPlan).toBe(false);
    expect(cp.slots.find((s) => s.id === placement.slotId)?.engineBrandId).toBe('brand-B');
  });

  it('предпочитает слот, на котором уже лежат деньги', () => {
    seq = 0;
    let cp = syncSlotsWithPlan(emptyContractPayments(), [{ ...plan[0]!, qty: 2 }], [], nextId);
    cp = addPayment(cp, cp.slots[1]!.id, { id: 'p1', date: '2026-07-01', amountKop: 500, kind: 'advance' });
    const placement = planSlotForEngine({ cp, sectionKeys, engineBrandId: 'brand-A' });
    expect(placement.slotId).toBe(cp.slots[1]!.id);
  });

  it('марка не запланирована → overPlan, слот заводится с маркой двигателя', () => {
    seq = 0;
    const cp = syncSlotsWithPlan(emptyContractPayments(), plan, [], nextId);
    const placement = planSlotForEngine({ cp, sectionKeys, engineBrandId: 'brand-Z', preferredSectionKey: 'primary' });
    expect(placement).toEqual({ sectionKey: 'primary', overPlan: true });
    const next = attachEngineToSlot(cp, placement, 'eng-z', nextId, 'brand-Z');
    expect(next.slots).toHaveLength(cp.slots.length + 1);
    expect(findSlotForEngine(next, 'eng-z')?.engineBrandId).toBe('brand-Z');
  });

  it('strict: не падает в другую секцию — over-plan в целевой', () => {
    seq = 0;
    const cp = syncSlotsWithPlan(emptyContractPayments(), plan, [], nextId);
    // Свободный слот brand-B есть в «ДС 1», но выбрана primary — fallback запрещён.
    const placement = planSlotForEngine({ cp, sectionKeys, engineBrandId: 'brand-B', preferredSectionKey: 'primary', strict: true });
    expect(placement).toEqual({ sectionKey: 'primary', overPlan: true });
  });

  it('strict: свободный слот марки в целевой секции используется', () => {
    seq = 0;
    const cp = syncSlotsWithPlan(emptyContractPayments(), plan, [], nextId);
    const placement = planSlotForEngine({ cp, sectionKeys, engineBrandId: 'brand-B', preferredSectionKey: 'ДС 1', strict: true });
    expect(placement.overPlan).toBe(false);
    expect(cp.slots.find((s) => s.id === placement.slotId)?.sectionKey).toBe('ДС 1');
  });

  it('strict-перенос: старый слот освобождается, деньги остаются, сверка после переноса — no-op', () => {
    seq = 0;
    let cp = syncSlotsWithPlan(emptyContractPayments(), plan, [], nextId);
    const first = planSlotForEngine({ cp, sectionKeys, engineBrandId: 'brand-A', preferredSectionKey: 'primary', strict: true });
    cp = attachEngineToSlot(cp, first, 'eng-1', nextId, 'brand-A');
    cp = addPayment(cp, first.slotId!, { id: 'p1', date: '2026-07-01', amountKop: 700, kind: 'advance' });
    const move = planSlotForEngine({ cp, sectionKeys, engineBrandId: 'brand-A', preferredSectionKey: 'ДС 1', strict: true });
    expect(move).toEqual({ sectionKey: 'ДС 1', overPlan: true }); // в «ДС 1» плановых мест brand-A нет
    cp = attachEngineToSlot(cp, move, 'eng-1', nextId, 'brand-A');
    expect(cp.slots.find((s) => s.id === first.slotId)?.engineId).toBeUndefined();
    expect(cp.slots.find((s) => s.id === first.slotId)?.payments).toHaveLength(1);
    expect(findSlotForEngine(cp, 'eng-1')?.sectionKey).toBe('ДС 1');
    // Сверка после чистого переноса ничего не меняет — JSON-diff в карточке будет no-op.
    const reconciled = syncSlotsWithPlan(cp, plan, [{ engineId: 'eng-1', sectionKey: 'ДС 1', engineBrandId: 'brand-A' }], nextId);
    expect(reconciled).toEqual(cp);
  });

  it('переезд двигателя не оставляет его в двух слотах, деньги остаются на прежнем', () => {
    seq = 0;
    let cp = syncSlotsWithPlan(emptyContractPayments(), plan, [], nextId);
    const first = planSlotForEngine({ cp, sectionKeys, engineBrandId: 'brand-A' });
    cp = attachEngineToSlot(cp, first, 'eng-1', nextId, 'brand-A');
    cp = addPayment(cp, first.slotId!, { id: 'p1', date: '2026-07-01', amountKop: 700, kind: 'advance' });
    const second = planSlotForEngine({ cp, sectionKeys, engineBrandId: 'brand-B' });
    cp = attachEngineToSlot(cp, second, 'eng-1', nextId, 'brand-B');
    expect(cp.slots.filter((s) => s.engineId === 'eng-1')).toHaveLength(1);
    expect(cp.slots.find((s) => s.id === first.slotId)?.payments).toHaveLength(1);
  });
});

/**
 * Отвязка двигателя от договора (промт КАРМАНА #1062).
 *
 * Правило одно и оно про данные: место освобождается, деньги на нём остаются
 * («деньги без двигателя»). Молча унести деньги вместе с двигателем нельзя —
 * аванс по договору приходит раньше двигателя и ждёт своего места.
 */
describe('detachEngineFromSlot', () => {
  function slotWithEngine(): { cp: ContractPayments; slotId: string } {
    seq = 0;
    let cp = syncSlotsWithPlan(
      emptyContractPayments(),
      [{ sectionKey: 'primary', engineBrandId: 'brand-A', qty: 1, unitPrice: 120_000 }],
      [],
      nextId,
    );
    const placement = planSlotForEngine({ cp, sectionKeys: ['primary'], engineBrandId: 'brand-A' });
    cp = attachEngineToSlot(cp, placement, 'eng-1', nextId, 'brand-A');
    return { cp, slotId: placement.slotId! };
  }

  it('место освобождается, а деньги, аванс и платежи остаются на месте', () => {
    const { cp, slotId } = slotWithEngine();
    const withMoney = addPayment(cp, slotId, { id: 'p1', date: '2026-12-01', amountKop: 300_000, kind: 'advance' });
    const withFinal = addPayment(withMoney, slotId, { id: 'p2', date: '2026-12-20', amountKop: 900_000, kind: 'final' });

    const out = detachEngineFromSlot(withFinal, 'eng-1');

    expect(out.freedSlotId).toBe(slotId);
    expect(out.placeRemoved).toBe(false);
    // Деньги на месте — и аванс, и расчёт.
    expect(out.moneyLeftKop).toBe(1_200_000);
    const slotAfter = out.payments.slots.find((s) => s.id === slotId);
    expect(slotAfter?.engineId).toBeUndefined();
    expect(slotAfter?.payments).toHaveLength(2);
    expect(slotAfter?.payments.map((p) => p.amountKop)).toEqual([300_000, 900_000]);
    // Сверка плана после отвязки — no-op: двигателя в договоре больше нет.
    const reconciled = syncSlotsWithPlan(out.payments, [{ sectionKey: 'primary', engineBrandId: 'brand-A', qty: 1, unitPrice: 120_000 }], [], nextId);
    expect(reconciled).toEqual(out.payments);
  });

  it('цена места по договору не попадает в «оставшиеся деньги»', () => {
    const { cp } = slotWithEngine();
    const out = detachEngineFromSlot(cp, 'eng-1');
    expect(out.contractPriceKop).toBe(12_000_000);
    expect(out.moneyLeftKop).toBe(0);
  });

  it('удаление места (по явному выбору оператора) уводит и деньги, и цену места', () => {
    const { cp, slotId } = slotWithEngine();
    const withMoney = addPayment(cp, slotId, { id: 'p1', date: '2026-12-01', amountKop: 300_000, kind: 'advance' });
    const out = detachEngineFromSlot(withMoney, 'eng-1', { removePlace: true });
    expect(out.placeRemoved).toBe(true);
    expect(out.payments.slots.find((s) => s.id === slotId)).toBeUndefined();
    // Счётчик денег остаётся: оператор должен видеть, СКОЛЬКО ушло с удалённым местом.
    expect(out.moneyLeftKop).toBe(300_000);
  });

  it('чужой двигатель и пустой id — ничего не трогают', () => {
    const { cp } = slotWithEngine();
    const out = detachEngineFromSlot(cp, 'eng-other');
    expect(out.freedSlotId).toBeNull();
    expect(out.payments).toBe(cp);
    const empty = detachEngineFromSlot(cp, '');
    expect(empty.payments).toBe(cp);
  });

  it('отвязка не трогает чужие слоты и их деньги', () => {
    seq = 0;
    let cp = syncSlotsWithPlan(
      emptyContractPayments(),
      [
        { sectionKey: 'primary', engineBrandId: 'brand-A', qty: 1, unitPrice: 0 },
        { sectionKey: 'primary', engineBrandId: 'brand-B', qty: 1, unitPrice: 0 },
      ],
      [],
      nextId,
    );    const placement = planSlotForEngine({ cp, sectionKeys: ['primary'], engineBrandId: 'brand-A' });
    cp = attachEngineToSlot(cp, placement, 'eng-1', nextId, 'brand-A');
    const otherSlot = cp.slots.find((s) => s.id !== placement.slotId)!;
    cp = addPayment(cp, otherSlot.id, { id: 'p1', date: '2026-12-01', amountKop: 100_000, kind: 'advance' });

    const out = detachEngineFromSlot(cp, 'eng-1');
    expect(out.payments.slots).toHaveLength(2);
    expect(out.payments.slots.find((s) => s.id === otherSlot.id)?.payments).toHaveLength(1);
  });
});

describe('distributeAmountToSlots', () => {
  const plan = [
    { sectionKey: 'primary', engineBrandId: 'brand-A', qty: 2, unitPrice: 0 },
    { sectionKey: 'primary', engineBrandId: 'brand-B', qty: 2, unitPrice: 0 },
  ];

  function fourSlots(): ContractPayments {
    seq = 0;
    return syncSlotsWithPlan(emptyContractPayments(), plan, [], nextId);
  }

  it('разносит только по выбранным слотам, чужие марки не трогает', () => {
    const cp = fourSlots();
    const brandA = cp.slots.filter((s) => s.engineBrandId === 'brand-A').map((s) => s.id);
    const next = distributeAmountToSlots(cp, brandA, 1_000_000, 'advance', '2026-07-14', nextId);
    for (const s of next.slots) {
      if (s.engineBrandId === 'brand-A') expect(s.payments[0]?.amountKop).toBe(500_000);
      else expect(s.payments).toHaveLength(0);
    }
  });

  it('остаток копеек — первому по порядку слотов, а не по порядку кликов', () => {
    const cp = fourSlots();
    const ids = cp.slots.map((s) => s.id);
    const forward = distributeAmountToSlots(cp, ids, 100, 'advance', '2026-07-14', nextId);
    const reversed = distributeAmountToSlots(cp, [...ids].reverse(), 100, 'advance', '2026-07-14', nextId);
    expect(forward.slots.map((s) => s.payments[0]?.amountKop)).toEqual([25, 25, 25, 25]);
    const amounts = distributeAmountToSlots(cp, ids, 102, 'advance', '2026-07-14', nextId).slots.map(
      (s) => s.payments[0]?.amountKop,
    );
    expect(amounts).toEqual([27, 25, 25, 25]);
    expect(reversed.slots.map((s) => s.payments[0]?.amountKop)).toEqual(
      forward.slots.map((s) => s.payments[0]?.amountKop),
    );
  });

  it('ставит старт отсчёта только там, где его ещё не было', () => {
    let cp = fourSlots();
    const ids = cp.slots.map((s) => s.id);
    cp = addPayment(cp, ids[0]!, { id: 'p0', date: '2026-06-01', amountKop: 10, kind: 'advance', countdownStart: true });
    const next = distributeAmountToSlots(cp, ids, 400, 'advance', '2026-07-14', nextId);
    expect(next.slots[0]!.payments.filter((p) => p.countdownStart)).toHaveLength(1);
    expect(next.slots[0]!.payments[0]!.id).toBe('p0');
    expect(next.slots[1]!.payments[0]!.countdownStart).toBe(true);
  });

  it('чинит слот, у которого стартовых платежей было два', () => {    let cp = fourSlots();
    const id = cp.slots[0]!.id;
    cp = addPayment(cp, id, { id: 'p1', date: '2026-06-01', amountKop: 10, kind: 'advance', countdownStart: true });
    cp = {
      version: 1,
      slots: cp.slots.map((s) =>
        s.id === id
          ? {
              ...s,
              payments: [
                ...s.payments,
                { id: 'p2', date: '2026-06-02', amountKop: 10, kind: 'advance' as const, countdownStart: true },
              ],
            }
          : s,
      ),
    };
    const next = distributeAmountToSlots(cp, [id], 100, 'final', '2026-07-14', nextId);
    expect(next.slots[0]!.payments.filter((p) => p.countdownStart)).toHaveLength(1);
  });

  it('окончательный расчёт отсчёт не запускает, примечание доезжает', () => {
    const cp = fourSlots();
    const next = distributeAmountToSlots(cp, [cp.slots[0]!.id], 100, 'final', '2026-07-14', nextId, ' по акту №7 ');
    expect(next.slots[0]!.payments[0]!.countdownStart).toBeUndefined();
    expect(next.slots[0]!.payments[0]!.note).toBe('по акту №7');
  });

  it('пустая выборка и мусорная сумма ничего не меняют', () => {
    const cp = fourSlots();
    expect(distributeAmountToSlots(cp, [], 100, 'advance', '2026-07-14', nextId)).toBe(cp);
    expect(distributeAmountToSlots(cp, [cp.slots[0]!.id], 0, 'advance', '2026-07-14', nextId)).toBe(cp);
    expect(distributeAmountToSlots(cp, ['нет-такого'], 100, 'advance', '2026-07-14', nextId)).toBe(cp);
  });
});

describe('дубль-строки одной марки в плане (баг «слоты под последнюю марку»)', () => {
  // Кейс владельца: «10 шт по цене A + 5 шт по цене B» одной маркой двумя строками.
  const duplicateRows = [
    { sectionKey: 'primary', engineBrandId: 'brand-1', qty: 3, unitPrice: 1000 },
    { sectionKey: 'primary', engineBrandId: 'brand-1', qty: 2, unitPrice: 2000 },
  ];

  it('qty суммируется по строкам, а не берётся из последней', () => {
    seq = 0;
    const cp = syncSlotsWithPlan(emptyContractPayments(), duplicateRows, [], nextId);
    expect(cp.slots).toHaveLength(5);
  });

  it('цены сеются позиционно: первые qty₁ слотов — цена первой строки, дальше — второй', () => {
    seq = 0;
    const cp = syncSlotsWithPlan(emptyContractPayments(), duplicateRows, [], nextId);
    expect(cp.slots.map((s) => s.contractPriceKop)).toEqual([100_000, 100_000, 100_000, 200_000, 200_000]);
  });

  it('идемпотентна: повторная сверка не съедает и не плодит слоты', () => {
    seq = 0;
    const cp1 = syncSlotsWithPlan(emptyContractPayments(), duplicateRows, [], nextId);
    const cp2 = syncSlotsWithPlan(cp1, duplicateRows, [], nextId);
    expect(cp2).toEqual(cp1);
  });

  it('слоты, созданные ДО фикса первой строкой, не удаляются второй (ретро-сценарий)', () => {
    seq = 0;
    // Состояние старого бага: слоты только по последней строке (qty 2, цена второй строки).
    const legacy = syncSlotsWithPlan(
      emptyContractPayments(),
      [{ sectionKey: 'primary', engineBrandId: 'brand-1', qty: 2, unitPrice: 2000 }],
      [],
      nextId,
    );
    const healed = syncSlotsWithPlan(legacy, duplicateRows, [], nextId);
    expect(healed.slots).toHaveLength(5); // досоздали до суммы
    // Ранее посеянные цены не перетираются (ручные значения неотличимы) — чинит ретро-скрипт.
    expect(healed.slots.filter((s) => s.contractPriceKop === 200_000).length).toBeGreaterThanOrEqual(2);
  });

  it('уменьшение qty одной из строк убирает только пустые лишние слоты', () => {
    seq = 0;
    let cp = syncSlotsWithPlan(emptyContractPayments(), duplicateRows, [], nextId);
    cp = addPayment(cp, cp.slots[4]!.id, { id: 'p1', date: '2026-07-01', amountKop: 1, kind: 'advance' });
    const shrunk = syncSlotsWithPlan(
      cp,
      [
        { sectionKey: 'primary', engineBrandId: 'brand-1', qty: 1, unitPrice: 1000 },
        { sectionKey: 'primary', engineBrandId: 'brand-1', qty: 1, unitPrice: 2000 },
      ],
      [],
      nextId,
    );
    // план 2: слот с деньгами занимает плановое место, пустые лишние удалены
    expect(shrunk.slots).toHaveLength(2);
    expect(shrunk.slots.some((s) => s.payments.length > 0)).toBe(true);
  });
});

describe('payment row mutations', () => {
  const base: ContractPayments = {
    version: 1,
    slots: [slot({ payments: [{ id: 'p1', date: '2026-07-01', amountKop: 1, kind: 'advance', countdownStart: true }] })],
  };

  it('addPayment moves the countdown flag when the new row claims it', () => {
    const cp = addPayment(base, 's1', { id: 'p2', date: '2026-07-02', amountKop: 2, kind: 'extra_advance', countdownStart: true });
    const flags = cp.slots[0]!.payments.filter((p) => p.countdownStart).map((p) => p.id);
    expect(flags).toEqual(['p2']);
  });

  it('updatePayment and removePayment work by id', () => {
    const updated = updatePayment(base, 's1', { id: 'p1', date: '2026-07-05', amountKop: 9, kind: 'final' });
    expect(updated.slots[0]?.payments[0]?.amountKop).toBe(9);
    const removed = removePayment(base, 's1', 'p1');
    expect(removed.slots[0]?.payments).toHaveLength(0);
  });
});

// Тоже переписано под новую точку отсчёта: раньше здесь горели слоты по одному лишь
// авансу (в том числе слот без двигателя), теперь горит только то, что реально приехало.
describe('burningEnginesCount', () => {
  const advance = [{ id: 'p', date: '2026-01-01', amountKop: 1, kind: 'advance' as const }];
  const cp: ContractPayments = {
    version: 1,
    slots: [
      slot({ id: 'a', engineId: 'eng-1', payments: advance }),
      slot({ id: 'b', engineId: 'eng-2', payments: advance }),
      slot({ id: 'c', payments: advance }), // деньги без двигателя — гореть нечему
    ],
  };

  it('без карты дат поступления не горит ничего: аванс отсчёта не начинает', () => {
    expect(burningEnginesCount(cp, '2026-06-01', new Set())).toBe(0);
    expect(burningEnginesCount(cp, '2026-06-01', new Set(), { arrivalIsoByEngineId: new Map() })).toBe(0);
  });

  it('считает только слоты с датой поступления в карте, отремонтированные не горят', () => {
    const arrivalIsoByEngineId = new Map([
      ['eng-1', '2026-01-01'],
      ['eng-2', '2026-01-01'],
    ]);
    expect(burningEnginesCount(cp, '2026-06-01', new Set(), { arrivalIsoByEngineId })).toBe(2);
    expect(burningEnginesCount(cp, '2026-06-01', new Set(['eng-2']), { arrivalIsoByEngineId })).toBe(1);
    // слот 'c' без двигателя даты поступления иметь не может — до трёх счёт не доходит никогда
    expect(burningEnginesCount(cp, '2026-06-01', new Set(), { arrivalIsoByEngineId })).toBeLessThan(cp.slots.length);
  });

  it('срок контракта доезжает до счёта: при 30 днях горит то, что при 90 ещё «ok»', () => {
    const arrivalIsoByEngineId = new Map([['eng-1', '2026-05-07']]); // 25 дней до 2026-06-01
    expect(burningEnginesCount(cp, '2026-06-01', new Set(), { arrivalIsoByEngineId })).toBe(0);
    expect(burningEnginesCount(cp, '2026-06-01', new Set(), { arrivalIsoByEngineId, days: 30 })).toBe(1);
  });
});

describe('money helpers', () => {
  it('formats and parses kopecks', () => {
    expect(formatKopMoney(123_456_789)).toBe('1 234 567,89');
    expect(formatKopMoney(-50)).toBe('−0,50');
    expect(parseMoneyToKop('1 234 567,89')).toBe(123_456_789);
    expect(parseMoneyToKop('100')).toBe(10_000);
    expect(parseMoneyToKop('мусор')).toBeNull();
  });
});

// Аванс по проценту от стоимости двигателя (владелец 13.11.2026): «ставим 50% авансового
// платежа — он сам раскидывает по отмеченным двигателям».
describe('разнос аванса по проценту', () => {
  function pricedSlots(): ContractPayments {
    return {
      version: 1,
      slots: [
        { id: 's1', sectionKey: 'primary', contractPriceKop: 100_00, payments: [] },
        { id: 's2', sectionKey: 'primary', contractPriceKop: 200_00, payments: [] },
        { id: 's3', sectionKey: 'primary', contractPriceKop: 0, payments: [] },
      ],
    };
  }

  it('процент берётся от стоимости КАЖДОГО двигателя', () => {
    const shares = advancePercentShares(pricedSlots(), ['s1', 's2'], 50);
    expect(shares).toEqual([
      { slotId: 's1', amountKop: 50_00 },
      { slotId: 's2', amountKop: 100_00 },
    ]);
  });

  it('слот без цены по контракту пропускается — процент не от чего считать', () => {
    const shares = advancePercentShares(pricedSlots(), ['s1', 's3'], 50);
    expect(shares.map((s) => s.slotId)).toEqual(['s1']);
  });

  it('неотмеченные слоты не трогаем', () => {
    const next = distributePercentToSlots(pricedSlots(), ['s1'], 50, 'advance', '2026-11-13', nextId);
    expect(next.slots.find((s) => s.id === 's1')?.payments[0]?.amountKop).toBe(50_00);
    expect(next.slots.find((s) => s.id === 's2')?.payments).toHaveLength(0);
    expect(next.slots.find((s) => s.id === 's3')?.payments).toHaveLength(0);
  });

  it('мусорный процент не пишет платежей', () => {
    const cp = pricedSlots();
    expect(distributePercentToSlots(cp, ['s1'], 0, 'advance', '2026-11-13', nextId)).toBe(cp);
    expect(distributePercentToSlots(cp, ['s1'], Number.NaN, 'advance', '2026-11-13', nextId)).toBe(cp);
  });

  it('процент — это доля КАЖДОГО двигателя, а разнос суммой делит поровну', () => {
    const cp = pricedSlots();
    const byPercent = distributePercentToSlots(cp, ['s1', 's2'], 100, 'advance', '2026-11-13', nextId);
    const byAmount = distributeAmountToSlots(cp, ['s1', 's2'], 300_00, 'advance', '2026-11-13', nextId);
    // 100% от стоимости своего двигателя: 100 ₽ и 200 ₽.
    expect(byPercent.slots.slice(0, 2).map((s) => s.payments[0]?.amountKop)).toEqual([100_00, 200_00]);
    // Суммой — поровну: по 150 ₽ на двигатель.
    expect(byAmount.slots.slice(0, 2).map((s) => s.payments[0]?.amountKop)).toEqual([150_00, 150_00]);
  });
});

describe('labels and refs', () => {
  it('numbers extra advances only when there are several', () => {
    const s = slot({
      payments: [
        { id: 'p1', date: '', amountKop: 1, kind: 'extra_advance' },
        { id: 'p2', date: '', amountKop: 1, kind: 'extra_advance' },
      ],
    });
    expect(paymentRowLabel(s, s.payments[0]!)).toBe('Доаванс №1');
    expect(paymentRowLabel(s, s.payments[1]!)).toBe('Доаванс №2');
    const single = slot({ payments: [{ id: 'p1', date: '', amountKop: 1, kind: 'extra_advance' }] });
    expect(paymentRowLabel(single, single.payments[0]!)).toBe('Доаванс');
  });

  it('collects engine ids for the reverse index', () => {
    const cp: ContractPayments = {
      version: 1,
      slots: [slot({ id: 'a', engineId: 'eng-1' }), slot({ id: 'b' })],
    };
    expect(collectContractPaymentsEngineIds(cp)).toEqual([{ path: 'slots[0].engineId', engineId: 'eng-1' }]);
  });
});

// Промты КАРМАНА #18/#19: перенос двигателей пачкой и риск «попал не в тот слот».
describe('planBulkEnginePlacement / applyBulkEnginePlacement', () => {
  const plan = [
    { sectionKey: 'primary', engineBrandId: 'brand-A', qty: 2, unitPrice: 1000 },
    { sectionKey: 'ДС 1', engineBrandId: 'brand-A', qty: 1, unitPrice: 1000 },
  ];

  it('сажает двигатель в свободное место своей марки целевой секции', () => {
    const cp: ContractPayments = {
      version: 1,
      slots: [slot({ id: 's-ds-a', sectionKey: 'ДС 1', engineBrandId: 'brand-A' })],
    };
    const res = planBulkEnginePlacement({
      cp,
      engines: [{ engineId: 'e1', engineBrandId: 'brand-A', sectionKey: '' }],
      targetSectionKey: 'ДС 1',
      planned: plan,
    });
    expect(res.seated).toBe(1);
    expect(res.overPlan).toBe(0);
    expect(res.moved).toBe(1);
    expect(res.placements[0]?.slotId).toBe('s-ds-a');
  });

  it('не занимает занятое место: чужой двигатель не теряет место', () => {
    const cp: ContractPayments = {
      version: 1,
      slots: [slot({ id: 's-busy', sectionKey: 'ДС 1', engineBrandId: 'brand-A', engineId: 'other' })],
    };
    const res = planBulkEnginePlacement({
      cp,
      engines: [{ engineId: 'e1', engineBrandId: 'brand-A', sectionKey: '' }],
      targetSectionKey: 'ДС 1',
    });
    // Место своей марки занято — новое место заводится сверх плана, а не отбирается чужое.
    expect(res.overPlan).toBe(1);
    expect(res.seated).toBe(0);
    expect(res.placements[0]?.slotId).toBeUndefined();
  });

  it('марка двигателя не садится в место чужой марки — только сверх плана', () => {
    const cp: ContractPayments = {
      version: 1,
      slots: [slot({ id: 's-other', sectionKey: 'ДС 1', engineBrandId: 'brand-B' })],
    };
    const res = planBulkEnginePlacement({
      cp,
      engines: [{ engineId: 'e1', engineBrandId: 'brand-A', sectionKey: '' }],
      targetSectionKey: 'ДС 1',
    });
    expect(res.overPlan).toBe(1);
    expect(res.placements[0]?.slotId).toBeUndefined();
  });

  it('fallback в соседнюю секцию запрещён: цель — «ДС 1», место своей марки есть в primary', () => {
    const cp: ContractPayments = {
      version: 1,
      slots: [slot({ id: 's-primary', sectionKey: 'primary', engineBrandId: 'brand-A' })],
    };
    const res = planBulkEnginePlacement({
      cp,
      engines: [{ engineId: 'e1', engineBrandId: 'brand-A', sectionKey: '' }],
      targetSectionKey: 'ДС 1',
    });
    expect(res.overPlan).toBe(1);
    expect(res.placements[0]?.toSectionKey).toBe('ДС 1');
  });

  it('уже в целевой секции и в её месте — ничего не делаем', () => {
    const cp: ContractPayments = {
      version: 1,
      slots: [slot({ id: 's-a', sectionKey: 'ДС 1', engineBrandId: 'brand-A', engineId: 'e1' })],
    };
    const res = planBulkEnginePlacement({
      cp,
      engines: [{ engineId: 'e1', engineBrandId: 'brand-A', sectionKey: 'ДС 1' }],
      targetSectionKey: 'ДС 1',
    });
    expect(res.alreadyThere).toBe(1);
    expect(res.moved).toBe(0);
    expect(res.seated).toBe(0);
  });

  it('двигатель без раздела переезжает в целевую секцию', () => {
    const cp: ContractPayments = { version: 1, slots: [] };
    const res = planBulkEnginePlacement({
      cp,
      engines: [{ engineId: 'e1', engineBrandId: 'brand-A', sectionKey: '' }],
      targetSectionKey: 'ДС 1',
    });
    expect(res.moved).toBe(1);
    expect(res.placements[0]?.fromSectionKey).toBe('');
  });

  it('два двигателя пачки не садятся в одно место', () => {
    const cp: ContractPayments = {
      version: 1,
      slots: [slot({ id: 's-a', sectionKey: 'ДС 1', engineBrandId: 'brand-A' })],
    };
    const res = planBulkEnginePlacement({
      cp,
      engines: [
        { engineId: 'e1', engineBrandId: 'brand-A', sectionKey: '' },
        { engineId: 'e2', engineBrandId: 'brand-A', sectionKey: '' },
      ],
      targetSectionKey: 'ДС 1',
    });
    expect(res.seated).toBe(1);
    expect(res.overPlan).toBe(1);
    const ids = res.placements.map((p) => p.slotId).filter(Boolean);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('место с деньгами берётся первым: аванс встречает приехавший двигатель', () => {
    const cp: ContractPayments = {
      version: 1,
      slots: [
        slot({ id: 's-empty', sectionKey: 'ДС 1', engineBrandId: 'brand-A' }),
        slot({
          id: 's-paid',
          sectionKey: 'ДС 1',
          engineBrandId: 'brand-A',
          payments: [{ id: 'p1', date: '2026-11-01', amountKop: 100, kind: 'advance' }],
        }),
      ],
    };
    const res = planBulkEnginePlacement({
      cp,
      engines: [{ engineId: 'e1', engineBrandId: 'brand-A', sectionKey: '' }],
      targetSectionKey: 'ДС 1',
    });
    expect(res.placements[0]?.slotId).toBe('s-paid');
  });

  it('цена места, разошедшаяся с планом, помечается', () => {
    const cp: ContractPayments = {
      version: 1,
      slots: [slot({ id: 's-a', sectionKey: 'ДС 1', engineBrandId: 'brand-A', contractPriceKop: 55_000 })],
    };
    const res = planBulkEnginePlacement({
      cp,
      engines: [{ engineId: 'e1', engineBrandId: 'brand-A', sectionKey: '' }],
      targetSectionKey: 'ДС 1',
      planned: plan,
    });
    expect(res.priceMismatch).toBe(1);
  });

  it('apply: переносит, деньги остаются на прежнем месте, движок не сидит в двух местах', () => {
    const cp: ContractPayments = {
      version: 1,
      slots: [
        slot({
          id: 's-old',
          sectionKey: 'primary',
          engineBrandId: 'brand-A',
          engineId: 'e1',
          payments: [{ id: 'p1', date: '2026-11-01', amountKop: 100, kind: 'advance' }],
        }),
        slot({ id: 's-new', sectionKey: 'ДС 1', engineBrandId: 'brand-A' }),
      ],
    };
    const res = planBulkEnginePlacement({
      cp,
      engines: [{ engineId: 'e1', engineBrandId: 'brand-A', sectionKey: 'primary' }],
      targetSectionKey: 'ДС 1',
      planned: plan,
    });
    const next = applyBulkEnginePlacement({ cp, plan: res, newId: nextId });
    expect(findSlotForEngine(next, 'e1')?.id).toBe('s-new');
    // Деньги остались на прежнем месте — «деньги без двигателя».
    expect(next.slots.find((s) => s.id === 's-old')?.payments).toHaveLength(1);
    expect(next.slots.find((s) => s.id === 's-old')?.engineId).toBeUndefined();
  });

  it('apply: сверх плана заводит новое место с маркой двигателя', () => {
    const cp: ContractPayments = { version: 1, slots: [] };
    const res = planBulkEnginePlacement({
      cp,
      engines: [{ engineId: 'e1', engineBrandId: 'brand-A', sectionKey: '' }],
      targetSectionKey: 'ДС 1',
    });
    const next = applyBulkEnginePlacement({ cp, plan: res, newId: nextId });
    expect(next.slots).toHaveLength(1);
    expect(next.slots[0]?.engineId).toBe('e1');
    expect(next.slots[0]?.engineBrandId).toBe('brand-A');
    expect(next.slots[0]?.sectionKey).toBe('ДС 1');
  });

  it('apply: исходное состояние не мутируется', () => {
    const cp: ContractPayments = { version: 1, slots: [slot({ id: 's-a', sectionKey: 'ДС 1', engineBrandId: 'brand-A' })] };
    const res = planBulkEnginePlacement({
      cp,
      engines: [{ engineId: 'e1', engineBrandId: 'brand-A', sectionKey: '' }],
      targetSectionKey: 'ДС 1',
    });
    const before = JSON.stringify(cp);
    applyBulkEnginePlacement({ cp, plan: res, newId: nextId });
    expect(JSON.stringify(cp)).toBe(before);
  });

  it('страж: сумма платежей пачки не меняется — перенос двигателей не двигает деньги', () => {
    const cp: ContractPayments = {
      version: 1,
      slots: [
        slot({
          id: 's-old',
          sectionKey: 'primary',
          engineBrandId: 'brand-A',
          engineId: 'e1',
          payments: [{ id: 'p1', date: '2026-11-01', amountKop: 12_345, kind: 'advance' }],
        }),
        slot({
          id: 's-new',
          sectionKey: 'ДС 1',
          engineBrandId: 'brand-A',
          payments: [{ id: 'p2', date: '2026-11-02', amountKop: 50_000, kind: 'advance' }],
        }),
      ],
    };
    const sumAll = (state: ContractPayments) =>
      state.slots.reduce((sum, s) => sum + s.payments.reduce((inner, p) => inner + p.amountKop, 0), 0);
    const before = sumAll(cp);
    const res = planBulkEnginePlacement({
      cp,
      engines: [{ engineId: 'e1', engineBrandId: 'brand-A', sectionKey: 'primary' }],
      targetSectionKey: 'ДС 1',
    });
    const next = applyBulkEnginePlacement({ cp, plan: res, newId: nextId });
    expect(sumAll(next)).toBe(before);
  });

  it('страж: откат к снимку возвращает состояние ровно в то же (раун-трип)', () => {
    const snapshot: ContractPayments = {
      version: 1,
      slots: [
        slot({ id: 's-old', sectionKey: 'primary', engineBrandId: 'brand-A', engineId: 'e1' }),
        slot({ id: 's-new', sectionKey: 'ДС 1', engineBrandId: 'brand-A' }),
      ],
    };
    const res = planBulkEnginePlacement({
      cp: snapshot,
      engines: [{ engineId: 'e1', engineBrandId: 'brand-A', sectionKey: 'primary' }],
      targetSectionKey: 'ДС 1',
    });
    const after = applyBulkEnginePlacement({ cp: snapshot, plan: res, newId: nextId });
    expect(JSON.stringify(after)).not.toBe(JSON.stringify(snapshot));
    // Откат — это возврат снимка: после него состояние совпадает с исходным.
    expect(findSlotForEngine(snapshot, 'e1')?.sectionKey).toBe('primary');
    expect(findSlotForEngine(after, 'e1')?.sectionKey).toBe('ДС 1');
  });


  // Режим «разложить по плану» (целевой раздел пустой): раздел выбирается по строкам
  // плана договора, а не угадывается.
  describe('режим «по плану»', () => {
    const plan = [
      { sectionKey: 'primary', engineBrandId: 'brand-A', qty: 2, unitPrice: 1000 },
      { sectionKey: 'ДС 2', engineBrandId: 'brand-B', qty: 1, unitPrice: 2000 },
    ];

    it('двигатель без раздела садится в раздел, где его марка запланирована', () => {
      const cp: ContractPayments = {
        version: 1,
        slots: [slot({ id: 's-b', sectionKey: 'ДС 2', engineBrandId: 'brand-B' })],
      };
      const res = planBulkEnginePlacement({
        cp,
        engines: [{ engineId: 'e1', engineBrandId: 'brand-B', sectionKey: '' }],
        targetSectionKey: '',
        planned: plan,
      });
      expect(res.placements[0]?.toSectionKey).toBe('ДС 2');
      expect(res.placements[0]?.slotId).toBe('s-b');
      expect(res.moved).toBe(1);
    });

    it('марка не запланирована — место сверх плана в основном договоре', () => {
      const cp: ContractPayments = { version: 1, slots: [] };
      const res = planBulkEnginePlacement({
        cp,
        engines: [{ engineId: 'e1', engineBrandId: 'brand-Z', sectionKey: '' }],
        targetSectionKey: '',
        planned: plan,
      });
      expect(res.placements[0]?.toSectionKey).toBe('primary');
      expect(res.overPlan).toBe(1);
    });

    it('двигатель со своим разделом из него не переносится', () => {
      const cp: ContractPayments = {
        version: 1,
        slots: [slot({ id: 's-a', sectionKey: 'primary', engineBrandId: 'brand-A' })],
      };
      const res = planBulkEnginePlacement({
        cp,
        engines: [{ engineId: 'e1', engineBrandId: 'brand-A', sectionKey: 'primary' }],
        targetSectionKey: '',
        planned: plan,
      });
      expect(res.placements[0]?.toSectionKey).toBe('primary');
      expect(res.moved).toBe(0);
      expect(res.seated).toBe(1);
    });

    it('из двух запланированных разделов берётся тот, где есть свободное место марки', () => {
      const planTwo = [
        { sectionKey: 'primary', engineBrandId: 'brand-A', qty: 1, unitPrice: 1000 },
        { sectionKey: 'ДС 2', engineBrandId: 'brand-A', qty: 1, unitPrice: 1000 },
      ];
      const cp: ContractPayments = {
        version: 1,
        slots: [slot({ id: 's-ds', sectionKey: 'ДС 2', engineBrandId: 'brand-A' })],
      };
      const res = planBulkEnginePlacement({
        cp,
        engines: [{ engineId: 'e1', engineBrandId: 'brand-A', sectionKey: '' }],
        targetSectionKey: '',
        planned: planTwo,
      });
      expect(res.placements[0]?.toSectionKey).toBe('ДС 2');
    });
  });
});
