import { describe, expect, it, vi } from 'vitest';

import { PARTS_PRESET } from '../pages/nomenclatureDirectoryPresets.js';

import {
  NOMENCLATURE_WRITE_PENDING_MESSAGE,
  catchUpNomenclatureList,
  runNomenclatureCreateScenario,
  type PulseSource,
} from './nomenclatureCreateScenario.js';

// Импульсы синка в тесте не нужны: догоняющее перечитывание проверяется отдельно,
// здесь важны потолок ожидания, разблокировка интерфейса и тексты оператору.
const noPulse: PulseSource = { subscribe: () => () => {} };

describe('сценарий создания позиции номенклатуры (промт КАРМАНА #494)', () => {
  it('отмена в диалоге артикула ничего не создаёт, но интерфейс разблокирован', async () => {
    const create = vi.fn();
    const busy: boolean[] = [];
    const outcome = await runNomenclatureCreateScenario({
      promptText: async () => null,
      directoryKind: PARTS_PRESET.directoryKind,
      createConfig: PARTS_PRESET.createConfig,
      displayName: 'Фильтр масляный',
      create: create as never,
      onBusy: (b) => busy.push(b),
    });
    expect(outcome.kind).toBe('cancelled');
    expect(create).not.toHaveBeenCalled();
    expect(busy).toEqual([true, false]);
  });

  it('после неудачного создания кнопка «Добавить позицию» снова доступна, а ошибка видна текстом', async () => {
    const statuses: string[] = [];
    const busy: boolean[] = [];
    const outcome = await runNomenclatureCreateScenario({
      promptText: async () => '3301-15-30',
      directoryKind: PARTS_PRESET.directoryKind,
      createConfig: PARTS_PRESET.createConfig,
      displayName: 'Фильтр масляный',
      create: async () => ({ ok: false as const, error: 'сервер отказал' }),
      onStatus: (s) => statuses.push(s),
      onBusy: (b) => busy.push(b),
    });
    expect(outcome.kind).toBe('error');
    expect(statuses.join(' | ')).toContain('сервер отказал');
    // Флаг «Создаём…» снят — оператор может завести вторую позицию.
    expect(busy.at(-1)).toBe(false);
  });

  it('зависший синк: по потолку ожидания оператор получает понятный текст, интерфейс разблокирован', async () => {
    const statuses: string[] = [];
    const busy: boolean[] = [];
    const outcome = await runNomenclatureCreateScenario({
      promptText: async () => '3301-15-30',
      directoryKind: PARTS_PRESET.directoryKind,
      createConfig: PARTS_PRESET.createConfig,
      displayName: 'Фильтр масляный',
      // Ответ на запись не приходит никогда — как при зависшем прогоне синка.
      create: () => new Promise(() => {}),
      writeTimeoutMs: 20,
      listCatchUpTimeoutMs: 20,
      pulseSource: noPulse,
      onStatus: (s) => statuses.push(s),
      onBusy: (b) => busy.push(b),
    });
    expect(outcome.kind).toBe('pending');
    expect(statuses).toContain(NOMENCLATURE_WRITE_PENDING_MESSAGE);
    expect(busy.at(-1)).toBe(false);
  });

  it('успех: карточка открыта, управление оператору вернулось сразу, список догоняет запись сам', async () => {
    let refreshCalls = 0;
    const releaseRefresh: Array<() => void> = [];
    const opened: string[] = [];
    const outcome = await runNomenclatureCreateScenario({
      promptText: async () => '3301-15-30',
      directoryKind: PARTS_PRESET.directoryKind,
      createConfig: PARTS_PRESET.createConfig,
      displayName: 'Фильтр масляный',
      create: async () => ({ ok: true as const, nomenclatureId: 'nom-1', sourceId: 'src-1' }),
      // Перечитывание висит — сценарий всё равно не должен его ждать.
      refresh: () => {
        refreshCalls += 1;
        return new Promise<void>((resolve) => {
          releaseRefresh.push(resolve);
        });
      },
      onOpen: (id) => {
        opened.push(id);
      },
      listCatchUpTimeoutMs: 30,
      pulseSource: noPulse,
    });
    expect(outcome.kind).toBe('created');
    expect(opened).toEqual(['nom-1']);
    // Список начали перечитывать — но сценарий на этом не стоял.
    expect(refreshCalls).toBeGreaterThan(0);
    releaseRefresh[0]?.();
    await new Promise((r) => setTimeout(r, 60));
  });

  it('дубль: открывается существующая карточка, вторая позиция не заводится', async () => {
    const opened: string[] = [];
    const statuses: string[] = [];
    const outcome = await runNomenclatureCreateScenario({
      promptText: async () => '3301-15-30',
      directoryKind: PARTS_PRESET.directoryKind,
      createConfig: PARTS_PRESET.createConfig,
      displayName: 'Фильтр масляный',
      create: async () => ({
        ok: false as const,
        duplicateNomenclatureId: 'nom-9',
        message: 'duplicate part exists: part-1',
      }),
      onOpen: (id) => {
        opened.push(id);
      },
      onStatus: (s) => statuses.push(s),
    });
    expect(outcome.kind).toBe('duplicate');
    expect(opened).toEqual(['nom-9']);
    expect(statuses.join(' | ')).toContain('уже существовала');
  });

  it('сбой записи (исключение) доходит до оператора текстом, а не тишиной', async () => {
    const statuses: string[] = [];
    const busy: boolean[] = [];
    const outcome = await runNomenclatureCreateScenario({
      promptText: async () => '3301-15-30',
      directoryKind: PARTS_PRESET.directoryKind,
      createConfig: PARTS_PRESET.createConfig,
      displayName: 'Фильтр масляный',
      create: async () => {
        throw new Error('сеть отвалилась');
      },
      onStatus: (s) => statuses.push(s),
      onBusy: (b) => busy.push(b),
    });
    expect(outcome.kind).toBe('error');
    expect(statuses.join(' | ')).toContain('сеть отвалилась');
    expect(busy.at(-1)).toBe(false);
  });
});

describe('догоняющее перечитывание списка', () => {
  it('список перечитывается, пока новая позиция не видна, и останавливается', async () => {
    let reads = 0;
    const visibleIds = new Set<string>();
    const visible = await catchUpNomenclatureList({
      refresh: () => {
        reads += 1;
        // Реплика догнала запись только со второго перечитывания.
        if (reads >= 2) visibleIds.add('nom-1');
      },
      nomenclatureId: 'nom-1',
      isVisible: (id) => visibleIds.has(id),
      timeoutMs: 2000,
      fallbackIntervalMs: 20,
      maxReads: 10,
      pulseSource: noPulse,
    });
    expect(visible).toBe(true);
    expect(reads).toBeGreaterThanOrEqual(2);
  });

  it('фоновое перечитывание ограничено потолком — работа не бесконечна', async () => {
    let reads = 0;
    const visible = await catchUpNomenclatureList({
      refresh: () => {
        reads += 1;
      },
      nomenclatureId: 'nom-1',
      isVisible: () => false,
      timeoutMs: 2000,
      fallbackIntervalMs: 20,
      maxReads: 3,
      pulseSource: noPulse,
    });
    expect(visible).toBe(false);
    expect(reads).toBeLessThanOrEqual(3);
  });

  it('ошибка перечитывания не роняет догоняющий цикл', async () => {
    let reads = 0;
    const visible = await catchUpNomenclatureList({
      refresh: () => {
        reads += 1;
        throw new Error('реплика недоступна');
      },
      nomenclatureId: 'nom-1',
      isVisible: () => false,
      timeoutMs: 2000,
      fallbackIntervalMs: 20,
      maxReads: 2,
      pulseSource: noPulse,
    });
    expect(visible).toBe(false);
    expect(reads).toBeGreaterThan(0);
  });
});
