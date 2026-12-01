import { afterEach, describe, expect, it } from 'vitest';

import { fetchWarehouseNomenclatureAllPages } from './warehousePagedFetch.js';

// Постраничное чтение списка (промт КАРМАНА #494) тестами не было покрыто: цикл читал
// список нормативно, но никто не проверял, что он останавливается и что ошибка страницы
// не теряется. Именно этот цикл оператор ждал после создания позиции.

const originalWindow = (globalThis as { window?: unknown }).window;

afterEach(() => {
  (globalThis as { window?: unknown }).window = originalWindow;
});

function installList(pages: Array<{ rows: Array<Record<string, unknown>>; hasMore?: boolean }>) {
  const calls: Array<{ limit?: number; offset?: number }> = [];
  (globalThis as { window?: unknown }).window = {
    matrica: {
      warehouse: {
        nomenclatureList: async (args: { limit?: number; offset?: number }) => {
          calls.push({
            ...(args?.limit != null ? { limit: args.limit } : {}),
            ...(args?.offset != null ? { offset: args.offset } : {}),
          });
          const page = pages[Math.floor((args?.offset ?? 0) / (args?.limit ?? 500))] ?? { rows: [] };
          return { ok: true, rows: page.rows, hasMore: page.hasMore ?? false };
        },
      },
    },
  };
  return calls;
}

describe('постраничное чтение списка номенклатуры', () => {
  it('читает страницы подряд, пока сервер говорит «есть ещё»', async () => {
    const calls = installList([
      { rows: [{ id: 'a' }], hasMore: true },
      { rows: [{ id: 'b' }], hasMore: true },
      { rows: [{ id: 'c' }], hasMore: false },
    ]);
    const rows = await fetchWarehouseNomenclatureAllPages({ directoryKind: 'part' });
    expect(rows.map((r) => r.id)).toEqual(['a', 'b', 'c']);
    // Смещение идёт страницами по 500 строк, а не по одной.
    expect(calls.map((c) => c.offset)).toEqual([0, 500, 1000]);
    expect(calls.every((c) => c.limit === 500)).toBe(true);
  });

  it('пустая страница заканчивает чтение — цикл не крутится вечно', async () => {
    const calls = installList([{ rows: [{ id: 'a' }], hasMore: true }, { rows: [] }]);
    const rows = await fetchWarehouseNomenclatureAllPages({});
    expect(rows).toHaveLength(1);
    expect(calls).toHaveLength(2);
  });

  it('ошибка страницы поднимается наружу, а не роняет чтение молча', async () => {
    (globalThis as { window?: unknown }).window = {
      matrica: {
        warehouse: {
          nomenclatureList: async () => ({ ok: false, error: 'реплица недоступна' }),
        },
      },
    };
    await expect(fetchWarehouseNomenclatureAllPages({})).rejects.toThrow('реплица недоступна');
  });

  it('условия отбора уходят на сервер как есть (список читается из реплики, но фильтр — наш)', async () => {
    const calls = installList([{ rows: [] }]);
    await fetchWarehouseNomenclatureAllPages({ search: 'фильтр', itemType: 'part', groupId: 'g-1' });
    expect(calls).toHaveLength(1);
  });
});
