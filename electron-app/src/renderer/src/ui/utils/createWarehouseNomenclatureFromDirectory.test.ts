import { afterEach, describe, expect, it, vi } from 'vitest';

import { PARTS_PRESET, SERVICES_PRESET, TOOLS_PRESET } from '../pages/nomenclatureDirectoryPresets.js';

import {
  createNomenclatureLineFromPreset,
  createNomenclatureRowForSource,
} from './createWarehouseNomenclatureFromDirectory.js';

// Цепочка создания позиции (259 строк) тестами не была покрыта вовсе (промт КАРМАНА #494).
// Здесь проверяется порядок и состав записей, а главное — что деталь создаётся ОДНОЙ
// записью карточки детали и ОДНОЙ записью позиции номенклатуры, без повторной отправки.

type Harness = {
  partCreate: Array<{ name: string; code?: string | null }>;
  serviceSaves: Array<Record<string, unknown>>;
  upsert: Array<Record<string, unknown>>;
  entityCreates: number;
  lookupsCalls: number;
  templatesCalls: number;
};

const originalWindow = (globalThis as { window?: unknown }).window;

function installWindow(overrides?: {
  partResult?: { ok: boolean; part?: { id: string }; error?: string };
  upsertResult?: { ok: boolean; id?: string; error?: string };
  lookupsOk?: boolean;
  templatesOk?: boolean;
  listRows?: Array<Record<string, unknown>>;
}): Harness {
  const harness: Harness = { partCreate: [], serviceSaves: [], upsert: [], entityCreates: 0, lookupsCalls: 0, templatesCalls: 0 };
  const partResult = overrides?.partResult ?? { ok: true, part: { id: 'part-1' } };
  const upsertResult = overrides?.upsertResult ?? { ok: true, id: 'nom-1' };
  (globalThis as { window?: unknown }).window = {
    matrica: {
      warehouse: {
        lookupsGet: async () => {
          harness.lookupsCalls += 1;
          if (overrides?.lookupsOk === false) return { ok: false, error: 'справочники недоступны' };
          return {
            ok: true,
            lookups: {
              units: [{ id: 'unit-1', label: 'шт' }],
              nomenclatureGroups: [{ id: 'group-1', label: 'Детали' }],
            },
          };
        },
        nomenclatureTemplatesList: async () => {
          harness.templatesCalls += 1;
          if (overrides?.templatesOk === false) return { ok: false, error: 'шаблоны недоступны' };
          return {
            ok: true,
            rows: [
              { id: 'tpl-1', code: 'default_part', itemTypeCode: 'part', directoryKind: 'part' },
              { id: 'tpl-2', code: 'default_tool', itemTypeCode: 'tool', directoryKind: 'tool' },
              { id: 'tpl-3', code: 'default_service', itemTypeCode: 'service', directoryKind: 'service' },
            ],
          };
        },
        nomenclatureUpsert: async (args: Record<string, unknown>) => {
          harness.upsert.push(args);
          return upsertResult;
        },
        nomenclatureDirectoryPartCreate: async (args: { name: string; code?: string | null }) => {
          harness.partCreate.push(args);
          return partResult;
        },
        nomenclatureList: async () => ({ ok: true, rows: overrides?.listRows ?? [] }),
      },
      admin: {
        entityTypes: { list: async () => [{ id: 'type-1', code: 'tool_catalog' }] },
        services: {
          save: async (args: Record<string, unknown>) => {
            harness.serviceSaves.push(args);
            return { ok: true, row: { id: 'service-1', name: 'Диагностика' } };
          },
        },
        entities: {
          create: async () => {
            harness.entityCreates += 1;
            return { ok: true, id: 'entity-1' };
          },
          setAttr: async () => ({ ok: true }),
        },
      },
    },
  };
  return harness;
}

afterEach(() => {
  (globalThis as { window?: unknown }).window = originalWindow;
  vi.restoreAllMocks();
});

/** Первая запись позиции: без неё тест не имеет смысла — падаем громко. */
function firstUpsert(harness: Harness): Record<string, unknown> {
  const row = harness.upsert[0];
  if (!row) throw new Error('ожидалась запись позиции номенклатуры');
  return row;
}

describe('цепочка создания позиции номенклатуры', () => {
  it('деталь: карточка детали и позиция номенклатуры — две записи, обе без повторов', async () => {
    const harness = installWindow();
    const result = await createNomenclatureLineFromPreset({
      directoryKind: 'part',
      createConfig: PARTS_PRESET.createConfig,
      displayName: 'Фильтр масляный',
      article: '3301-15-30',
    });
    expect(result.ok).toBe(true);
    expect(harness.partCreate).toEqual([{ name: 'Фильтр масляный', code: '3301-15-30' }]);
    expect(harness.upsert).toHaveLength(1);
    const upsert = firstUpsert(harness);
    expect(upsert.code).toBe('3301-15-30');
    expect(upsert.directoryKind).toBe('part');
    expect(upsert.directoryRefId).toBe('part-1');
    expect(upsert.name).toBe('Фильтр масляный');
    // Шаблон номенклатуры подставляется в specJson — иначе карточка осталась бы без пресета.
    expect(String(upsert.specJson ?? '')).toContain('tpl-1');
  });

  it('деталь без артикула: код пустой, а не выдуманный', async () => {
    const harness = installWindow();
    await createNomenclatureLineFromPreset({
      directoryKind: 'part',
      createConfig: PARTS_PRESET.createConfig,
      displayName: 'Прокладка',
      article: '',
    });
    expect(harness.partCreate).toEqual([{ name: 'Прокладка', code: null }]);
    expect(firstUpsert(harness).code).toBe('');
  });

  it('инструмент: карточка-источник создаётся, позиция ссылается на неё', async () => {
    const harness = installWindow();
    const result = await createNomenclatureLineFromPreset({
      directoryKind: 'tool',
      createConfig: TOOLS_PRESET.createConfig,
      displayName: 'Ключ рожковый',
      article: '',
    });
    expect(result.ok).toBe(true);
    expect(harness.entityCreates).toBe(1);
    expect(harness.upsert).toHaveLength(1);
    expect(firstUpsert(harness).directoryRefId).toBe('entity-1');
    // Карточка детали для инструмента не заводится — это вид «деталь».
    expect(harness.partCreate).toHaveLength(0);
  });

  it('услуга: карточка создаётся дверью services.save, позиция ссылается на неё', async () => {
    const harness = installWindow();
    const result = await createNomenclatureLineFromPreset({
      directoryKind: 'service',
      createConfig: SERVICES_PRESET.createConfig,
      displayName: 'Диагностика',
      article: '',
    });
    expect(result.ok).toBe(true);
    expect(harness.serviceSaves).toEqual([{ fields: { name: 'Диагностика' } }]);
    expect(harness.entityCreates).toBe(0);
    expect(harness.upsert).toHaveLength(1);
    expect(firstUpsert(harness).directoryRefId).toBe('service-1');
    expect(firstUpsert(harness).directoryKind).toBe('service');
  });

  it('отказ сервера на карточке детали доходит до вызывающего текстом', async () => {
    installWindow({ partResult: { ok: false, error: 'имя обязательно' } });
    const result = await createNomenclatureLineFromPreset({
      directoryKind: 'part',
      createConfig: PARTS_PRESET.createConfig,
      displayName: '',
      article: '',
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('ожидался отказ');
    if ('duplicateNomenclatureId' in result) throw new Error('ожидался отказ, а не дубль');
    expect(result.error).toContain('имя обязательно');
  });

  it('дубль детали: клиент ищет существующую позицию и отдаёт её id', async () => {
    installWindow({
      partResult: { ok: false, error: 'duplicate part exists: 11111111-2222-3333-4444-555555555555' },
      listRows: [{ id: 'nom-existing' }],
    });
    const result = await createNomenclatureLineFromPreset({
      directoryKind: 'part',
      createConfig: PARTS_PRESET.createConfig,
      displayName: 'Фильтр масляный',
      article: '3301-15-30',
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('ожидался дубль');
    if (!('duplicateNomenclatureId' in result)) throw new Error('ожидался дубль, а не ошибка');
    expect(result.duplicateNomenclatureId).toBe('nom-existing');
  });

  it('без справочников склада позиция не создаётся, а ошибка объясняет причину', async () => {
    installWindow({ lookupsOk: false });
    const result = await createNomenclatureRowForSource({
      directoryKind: 'part',
      createConfig: PARTS_PRESET.createConfig,
      displayName: 'Фильтр масляный',
      sourceId: 'part-1',
      article: '',
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('ожидался отказ');
    expect(result.error).toContain('справочники недоступны');
  });

  it('без шаблона номенклатуры позиция не создаётся, а ошибка говорит, что настроить', async () => {
    installWindow({ templatesOk: false });
    const result = await createNomenclatureRowForSource({
      directoryKind: 'part',
      createConfig: PARTS_PRESET.createConfig,
      displayName: 'Фильтр масляный',
      sourceId: 'part-1',
      article: '',
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('ожидался отказ');
    expect(result.error).toContain('шаблоны недоступны');
  });
});
