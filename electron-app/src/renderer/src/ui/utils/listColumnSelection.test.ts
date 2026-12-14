import { beforeEach, describe, expect, it, vi } from 'vitest';

// Раскладка печати: мастер печати идёт по раскладке СПИСКА оператора (состав и
// порядок), помнит сортировку и группировку, а легаси-запись переносится без потерь.

const store = new Map<string, string>();

vi.stubGlobal('window', {
  localStorage: {
    get length() {
      return store.size;
    },
    key: (i: number) => [...store.keys()][i] ?? null,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
});

const {
  persistPrintColumnIds,
  persistPrintListLayout,
  readPrintListLayout,
  resolvePrintColumnIds,
} = await import('./listColumnSelection.js');

const KEY = 'list:engines:printFields';

/** Все колонки страницы — в порядке объявления (как в коде страницы). */
const COLUMNS = [{ id: 'number' }, { id: 'brand' }, { id: 'state' }, { id: 'note' }];

/** Колонки, видимые в списке, — в порядке раскладки оператора. */
const VISIBLE = ['state', 'brand', 'number'];

beforeEach(() => {
  store.clear();
});

describe('состав и порядок колонок печати', () => {
  it('без записи печать идёт по раскладке списка — и в её порядке', () => {
    expect(resolvePrintColumnIds({ storageKey: KEY, columns: COLUMNS, visibleColumnIds: VISIBLE })).toEqual([
      'state',
      'brand',
      'number',
    ]);
  });

  it('перестановка колонок в списке доезжает до печати', () => {
    // Порядок объявления — number, brand, state; оператор переставил их в списке.
    const printed = resolvePrintColumnIds({
      storageKey: KEY,
      columns: COLUMNS,
      visibleColumnIds: ['number', 'state', 'brand'],
    });
    expect(printed).toEqual(['number', 'state', 'brand']);
  });

  it('легаси-набор переносится как был: печаталось ровно то, что в нём было', () => {
    // В старом наборе печатались «note» и «brand» — значит, «state» и «number»
    // оператор снял в мастере, и они не печатаются.
    store.set(KEY, JSON.stringify(['note', 'brand']));
    const printed = resolvePrintColumnIds({
      storageKey: KEY,
      columns: COLUMNS,
      visibleColumnIds: ['state', 'brand', 'number'],
    });
    expect(printed).toEqual(['brand']);
  });

  it('убранная в списке колонка не возвращается на печать', () => {
    // Оператор открыл мастер (запись без отклонений), потом убрал колонку в списке.
    persistPrintColumnIds(KEY, ['state', 'brand', 'number'], VISIBLE);
    const printed = resolvePrintColumnIds({
      storageKey: KEY,
      columns: COLUMNS,
      visibleColumnIds: ['state', 'brand'],
    });
    expect(printed).toEqual(['state', 'brand']);
  });

  it('пустой набор — поломка записи, а не замысел: печатаем видимое', () => {
    // Запись мастера (или старая легаси-запись) закрыла собой все видимые колонки —
    // оператор получил бы пустую печатную форму без объяснений. Лечится само.
    store.set(KEY, JSON.stringify({ v: 2, off: VISIBLE, on: [] }));
    expect(resolvePrintColumnIds({ storageKey: KEY, columns: COLUMNS, visibleColumnIds: VISIBLE })).toEqual([
      'state',
      'brand',
      'number',
    ]);
  });

  it('колонка, снятая в мастере, не печатается — но и в следующий раз не вернётся сама', () => {    persistPrintColumnIds(KEY, ['state', 'number'], VISIBLE);
    expect(resolvePrintColumnIds({ storageKey: KEY, columns: COLUMNS, visibleColumnIds: VISIBLE })).toEqual([
      'state',
      'number',
    ]);
    // Оператор убрал «brand» из списка — снятие в мастере не забылось.
    expect(
      resolvePrintColumnIds({ storageKey: KEY, columns: COLUMNS, visibleColumnIds: ['state', 'number'] }),
    ).toEqual(['state', 'number']);
  });

  it('колонка, включённая в мастере, печатается, даже если её нет в списке', () => {
    persistPrintColumnIds(KEY, ['state', 'brand', 'number', 'note'], VISIBLE);
    expect(resolvePrintColumnIds({ storageKey: KEY, columns: COLUMNS, visibleColumnIds: VISIBLE })).toEqual([
      'state',
      'brand',
      'number',
      'note',
    ]);
  });
});

describe('легаси-запись (v1: набор колонок печати)', () => {
  it('переносится: печатает ровно то, что печатала раньше', () => {
    store.set(KEY, JSON.stringify(['brand', 'number']));
    expect(resolvePrintColumnIds({ storageKey: KEY, columns: COLUMNS, visibleColumnIds: VISIBLE })).toEqual([
      'brand',
      'number',
    ]);
  });

  it('колонка, убранная из списка после легаси-записи, не возвращается', () => {
    // В старом наборе была, но в списке её уже нет — печататься не должна.
    store.set(KEY, JSON.stringify(['note', 'brand']));
    const printed = resolvePrintColumnIds({
      storageKey: KEY,
      columns: COLUMNS,
      visibleColumnIds: ['state', 'brand', 'number'],
    });
    expect(printed).not.toContain('note');
    // Старый набор печати переносится как есть: печаталось «brand» — печатается и теперь.
    expect(printed).toEqual(['brand']);
  });

  it('порядок легаси-набора уступает порядку списка', () => {
    store.set(KEY, JSON.stringify(['number', 'brand']));
    expect(resolvePrintColumnIds({ storageKey: KEY, columns: COLUMNS, visibleColumnIds: VISIBLE })).toEqual([
      'brand',
      'number',
    ]);
  });
});

describe('сортировка и группировка', () => {
  it('запоминаются рядом с набором колонок', () => {
    persistPrintListLayout(KEY, { sort: { key: 'engineNumber', dir: 'desc' }, groupBy: 'stage' });
    const layout = readPrintListLayout(KEY);
    expect(layout?.sort).toEqual({ key: 'engineNumber', dir: 'desc' });
    expect(layout?.groupBy).toBe('stage');
  });

  it('переживают смену набора колонок', () => {
    persistPrintListLayout(KEY, { sort: { key: 'engineNumber', dir: 'desc' }, groupBy: 'stage' });
    persistPrintColumnIds(KEY, ['state'], VISIBLE);
    const layout = readPrintListLayout(KEY);
    expect(layout?.sort).toEqual({ key: 'engineNumber', dir: 'desc' });
    expect(layout?.groupBy).toBe('stage');
    expect(layout?.off).toContain('brand');
  });

  it('битая запись не ломает печать', () => {
    store.set(KEY, '{ это не json');
    expect(resolvePrintColumnIds({ storageKey: KEY, columns: COLUMNS, visibleColumnIds: VISIBLE })).toEqual([
      'state',
      'brand',
      'number',
    ]);
  });
});
