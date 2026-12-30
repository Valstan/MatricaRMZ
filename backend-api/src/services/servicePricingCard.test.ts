import { beforeEach, describe, expect, it, vi } from 'vitest';

// B5a-2 2b-2: строка приказа о ценах ключуется на id карточки услуги, а вступившая цена
// пишется в строгую `directory_services` (её развозит публикатор словарей), а не EAV-атрибутом.

const state = vi.hoisted(() => ({
  selectByTable: new Map<unknown, any[][]>(),
  updates: [] as Array<{ table: unknown; set: Record<string, unknown> }>,
  inserts: [] as Array<{ table: unknown; values: Record<string, unknown> }>,
}));

vi.mock('../database/db.js', () => {
  const db = {
    select: vi.fn(() => {
      let currentTable: unknown;
      const chain: any = {
        from: vi.fn((table: unknown) => {
          currentTable = table;
          return chain;
        }),
        leftJoin: vi.fn(() => chain),
        innerJoin: vi.fn(() => chain),
        where: vi.fn(() => chain),
        limit: vi.fn(() => chain),
        orderBy: vi.fn(() => chain),
        offset: vi.fn(() => chain),
        then: (resolve: (v: any[]) => any, reject?: (e: any) => any) => {
          const queue = state.selectByTable.get(currentTable);
          const result = queue && queue.length > 0 ? queue.shift()! : [];
          return Promise.resolve(result).then(resolve, reject);
        },
      };
      return chain;
    }),
    update: vi.fn((table: unknown) => ({
      set: vi.fn((values: Record<string, unknown>) => {
        state.updates.push({ table, set: values });
        return { where: vi.fn(async () => undefined) };
      }),
    })),
    insert: vi.fn((table: unknown) => ({
      values: vi.fn(async (values: Record<string, unknown>) => {
        state.inserts.push({ table, values });
        return undefined;
      }),
    })),
  };
  return { db };
});

const { directoryServices, servicePriceHistory, servicePriceOrders } = await import('../database/schema.js');
const { applyEffectiveServicePriceToCard, getCurrentServicePrice, setServicePriceByServiceCard, sweepDueServicePrices } = await import(
  './servicePricingService.js'
);

const CARD = 'cccccccc-0000-0000-0000-000000000001';
const ORDER = 'aaaaaaaa-0000-0000-0000-000000000002';
const DAY = 86_400_000;
// Применение цены в карточку смотрит на реальное «сейчас», поэтому точка отсчёта — живая.
const NOW = Date.now();

const historyRow = (price: number, effectiveFrom: number) => ({
  id: 'h1',
  serviceId: CARD,
  nomenclatureId: null,
  orderId: ORDER,
  price,
  priceCurrency: 'RUB',
  effectiveFrom,
  notes: null,
  createdAt: 1,
  updatedAt: 1,
});

const orderRow = [{ id: ORDER, effectiveFrom: NOW - DAY }];

beforeEach(() => {
  state.selectByTable.clear();
  state.updates.length = 0;
  state.inserts.length = 0;
});

describe('строка приказа по карточке услуги', () => {
  it('пишет строку с ключом карточки и применяет цену в строгую таблицу', async () => {
    state.selectByTable.set(servicePriceOrders, [orderRow]);
    state.selectByTable.set(directoryServices, [[{ price: 1000 }], [{ price: 1000 }]]);
    state.selectByTable.set(servicePriceHistory, [[], [historyRow(1500, NOW - DAY)]]);

    const r = await setServicePriceByServiceCard({ serviceId: CARD, orderId: ORDER, price: 1500 });

    expect(r).toMatchObject({ ok: true, applied: true, appliedPrice: 1500 });
    expect(state.inserts).toHaveLength(1);
    expect(state.inserts[0]?.values).toMatchObject({ serviceId: CARD, orderId: ORDER, price: 1500 });
    expect(state.inserts[0]?.values.nomenclatureId).toBeUndefined();
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0]?.table).toBe(directoryServices);
    expect(state.updates[0]?.set).toMatchObject({ price: 1500, syncStatus: 'pending' });
  });

  it('отказывает, если карточки услуги нет', async () => {
    state.selectByTable.set(servicePriceOrders, [orderRow]);
    state.selectByTable.set(directoryServices, [[]]);

    const r = await setServicePriceByServiceCard({ serviceId: CARD, orderId: ORDER, price: 1500 });

    expect(r).toEqual({ ok: false, error: 'Карточка услуги не найдена' });
    expect(state.inserts).toHaveLength(0);
    expect(state.updates).toHaveLength(0);
  });

  it('не трогает карточку, если цена уже совпадает', async () => {
    state.selectByTable.set(servicePriceOrders, [orderRow]);
    state.selectByTable.set(directoryServices, [[{ price: 1500 }], [{ price: 1500 }]]);
    state.selectByTable.set(servicePriceHistory, [[], [historyRow(1500, NOW - DAY)]]);

    const r = await setServicePriceByServiceCard({ serviceId: CARD, orderId: ORDER, price: 1500 });

    expect(r).toMatchObject({ ok: true, applied: false, appliedPrice: 1500, applyReason: 'цена уже совпадает' });
    expect(state.updates).toHaveLength(0);
  });
});

describe('применение действующей цены к карточке', () => {
  it('будущая строка карточку не трогает', async () => {
    state.selectByTable.set(servicePriceHistory, [[historyRow(1500, NOW + DAY)]]);

    const r = await applyEffectiveServicePriceToCard(CARD, NOW);

    expect(r).toMatchObject({ ok: true, applied: false, price: null, reason: 'нет вступившей в силу строки' });
    expect(state.updates).toHaveLength(0);
  });

  it('действующая строка возвращается по карточке', async () => {
    state.selectByTable.set(servicePriceHistory, [[historyRow(1500, NOW - DAY)]]);

    const r = await getCurrentServicePrice(CARD);

    expect(r.ok).toBe(true);
    if (r.ok) expect(r.row).toMatchObject({ serviceId: CARD, price: 1500 });
  });
});

describe('ночной проход по карточкам услуг', () => {
  it('наступившая цена применяется в карточку', async () => {
    state.selectByTable.set(servicePriceHistory, [
      [{ nomenclatureId: null, serviceId: CARD }],
      [historyRow(1500, NOW - DAY)],
      [historyRow(1500, NOW - DAY)],
    ]);
    state.selectByTable.set(directoryServices, [[{ price: 1000 }], [{ price: 1000 }]]);

    const r = await sweepDueServicePrices(NOW);

    expect(r).toMatchObject({ checked: 1, applied: 1, skipped: 0, failed: 0 });
    expect(state.updates[0]?.set).toMatchObject({ price: 1500, syncStatus: 'pending' });
  });

  it('сошедшаяся цена карточку не трогает', async () => {
    state.selectByTable.set(servicePriceHistory, [
      [{ nomenclatureId: null, serviceId: CARD }],
      [historyRow(1500, NOW - DAY)],
    ]);
    state.selectByTable.set(directoryServices, [[{ price: 1500 }]]);

    const r = await sweepDueServicePrices(NOW);

    expect(r).toMatchObject({ checked: 1, applied: 0, skipped: 1, failed: 0 });
    expect(state.updates).toHaveLength(0);
  });
});
