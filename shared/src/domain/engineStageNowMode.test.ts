import { describe, expect, it } from 'vitest';

import type { EngineListItem, EngineStageEntry } from '../ipc/types.js';
import {
  engineHasRepeatStagePass,
  mergedStageFacet,
  retargetStageSelection,
  type EngineFacetSelection,
} from './engineListFacets.js';
import { facetOptions } from './listFacets.js';

// Режим ступени «Этапы и место» (владелец 05.12.2026): переключатель в шапке ступени меняет
// СМЫСЛ строки этапа — «проходил когда-то» (`stage:`) ⇄ «стоит СЕЙЧАС» (`stageNow:`).
// Без этого слоя вопрос мастера «кто стоит на сборке» был бы потерян: `currentPassRows`
// отсекает прошлый ЗАЕЗД, а внутри заезда действуют все его этапы.

function engine(partial: Partial<EngineListItem>): EngineListItem {
  return { id: 'e1', ...partial } as EngineListItem;
}

function entry(code: string, at: number, pass = 1): EngineStageEntry {
  return { code, name: code, at, pass };
}

describe('ступень «Этапы и место» — режим смысла строки', () => {
  const row = engine({
    stageCodes: ['ukladka', 'sborka'],
    stageEntries: [entry('ukladka', 100), entry('sborka', 200)],
    lastStageCode: 'sborka',
    lastStageName: 'Сборка',
  });

  it('выключенный режим: этап значит «проходил когда-то»', () => {
    const facet = mergedStageFacet(undefined, undefined);
    const value = facet.valueOf(row);
    expect(value?.values ?? []).toContain('stage:sborka');
    expect(value?.values ?? []).not.toContain('stageNow:sborka');
    expect(facet.options?.some((o) => o.value === 'stage:sborka')).toBe(true);
  });

  it('включённый режим: этап значит «стоит СЕЙЧАС» — только последний', () => {
    const facet = mergedStageFacet(undefined, undefined, { nowMode: true });
    const value = facet.valueOf(row);
    expect(value?.values ?? []).toContain('stageNow:sborka');
    // Прошлые этапы в этом режиме отсекаются — «кто дошёл до сборки» больше не ловится.
    expect(value?.values ?? []).not.toContain('stage:sborka');
    expect(value?.values ?? []).not.toContain('stage:ukladka');
    expect(facet.options?.some((o) => o.value === 'stageNow:sborka')).toBe(true);
    expect(facet.options?.some((o) => o.value === 'stage:sborka')).toBe(false);
  });

  it('включённый режим помечает ступень: признак виден на кнопке ступени', () => {
    // Панель фильтров сворачивается за кнопку «Фильтры», а список при этом укорочен —
    // без метки на кнопке ступени оператор не видит, почему строк меньше.
    expect(mergedStageFacet(undefined, undefined, { nowMode: true }).modeBadge).toBe('сейчас');
    expect(mergedStageFacet(undefined, undefined).modeBadge).toBeUndefined();
  });

  it('счётчик у этапа в режиме «сейчас» считает тех, кто стоит на нём СЕЙЧАС', () => {
    const rows = [row, engine({ id: 'e2', stageCodes: ['sborka'], stageEntries: [entry('sborka', 300)], lastStageCode: 'sborka' })];
    const facet = mergedStageFacet(undefined, undefined, { nowMode: true });
    const options = facetOptions([facet], rows, {}, 'stage');
    const sborka = options.find((o) => o.value === 'stageNow:sborka');
    expect(sborka?.count).toBe(2);
  });
});

describe('перевод выбора этапа под смысл режима', () => {
  it('«проходил» → «стоит сейчас» и обратно', () => {
    const selection: EngineFacetSelection = { stage: ['stage:sborka'] };
    expect(retargetStageSelection(selection, true).stage).toEqual(['stageNow:sborka']);
    expect(retargetStageSelection({ stage: ['stageNow:sborka'] }, false).stage).toEqual(['stage:sborka']);
  });

  it('места и «этапов нет» не трогаются: место — другой вопрос', () => {
    const selection: EngineFacetSelection = { stage: ['scrap', 'none', 'stage:sborka'] };
    expect(retargetStageSelection(selection, true).stage).toEqual(['scrap', 'none', 'stageNow:sborka']);
  });

  it('пустой выбор не меняется', () => {
    const selection: EngineFacetSelection = {};
    expect(retargetStageSelection(selection, true)).toBe(selection);
  });
});

describe('повторный проход этапа — в границах заезда', () => {
  it('этап, пройденный дважды в одном заезде, — повтор', () => {
    const row = engine({
      stageEntries: [entry('arrival', 100), entry('sborka', 200, 1), entry('sborka', 300, 2)],
    });
    expect(engineHasRepeatStagePass(row)).toBe(true);
    expect(engineHasRepeatStagePass(row, 'sborka')).toBe(true);
    expect(engineHasRepeatStagePass(row, 'obkatka')).toBe(false);
  });

  it('повтор из ПРОШЛОГО заезда повтором текущего не считается', () => {
    // Двигатель пришёл, прошёл сборку с возвратом, потом вернулся по рекламации (новая
    // приёмка — новая граница заезда). Повтор остался в прошлом заезде.
    const row = engine({
      stageEntries: [
        entry('arrival', 100),
        entry('sborka', 200, 1),
        entry('sborka', 300, 2),
        entry('arrival_reclamation', 400),
        entry('obkatka', 500, 1),
      ],
    });
    expect(engineHasRepeatStagePass(row)).toBe(false);
  });

  it('двигатель без этапов повтором не считается', () => {
    expect(engineHasRepeatStagePass(engine({ stageEntries: [] }))).toBe(false);
  });
});
