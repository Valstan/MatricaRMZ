import { describe, expect, it } from 'vitest';

import {
  ENGINE_LIST_TEMPLATE_ALL_NAME,
  ENGINE_LIST_TEMPLATE_MODE_ALL,
  ENGINE_LIST_TEMPLATE_MODE_AT_PLANT,
  applyEngineListTemplatePayload,
  buildEngineListTemplatePayload,
  engineListTemplateModeOf,
  isTemplateExcludedFacet,
} from './engineListFilterTemplates.js';
import type { EngineFacetSelection } from './engineListFacets.js';

// Шаблон фильтров списка двигателей (промт КАРМАНА #181, пункты 5–8; режим списка —
// промт КАРМАНА #493, пункт 4).
//
// Шаблон хранит параметры фильтра: значения ступеней, перечень включённых ступеней,
// перечень отключённых фильтров и РЕЖИМ списка. Выбор ЗАКАЗЧИКА и ДОГОВОРА — это данные
// из базы, а не параметры фильтра: по шаблону список должен открываться по всем заказчикам
// и договорам.

const KNOWN = ['customer', 'contract', 'brand', 'repairStage', 'hasStage', 'scrap'];

describe('шаблон фильтров списка двигателей', () => {
  it('значения ступеней сохраняются, включённые ступени — перечисляются', () => {
    const selection: EngineFacetSelection = {
      repairStage: ['repair:ukladka'],
      brand: ['БМЗ'],
      scrap: ['no'],
    };
    const payload = buildEngineListTemplatePayload(selection, KNOWN);
    expect(payload.filters).toEqual({ repairStage: ['repair:ukladka'], brand: ['БМЗ'], scrap: ['no'] });
    expect(payload.enabled).toEqual(['repairStage', 'brand', 'scrap']);
    // Отключённые фильтры — ступени, в шаблон не вошедшие.
    expect(payload.disabled).toEqual(['customer', 'contract', 'hasStage']);
  });

  it('выбранный заказчик и договор в шаблон НЕ попадают (владелец)', () => {
    const selection: EngineFacetSelection = {
      customer: ['c-1'],
      contract: ['k-1'],
      brand: ['БМЗ'],
    };
    const payload = buildEngineListTemplatePayload(selection, KNOWN);
    expect(Object.keys(payload.filters)).not.toContain('customer');
    expect(Object.keys(payload.filters)).not.toContain('contract');
    expect(payload.filters.customer).toBeUndefined();
    expect(payload.filters.contract).toBeUndefined();
    expect(isTemplateExcludedFacet('customer')).toBe(true);
    expect(isTemplateExcludedFacet('contract')).toBe(true);
    expect(isTemplateExcludedFacet('brand')).toBe(false);
  });

  it('применение шаблона даёт те же значения, а заказчик и договор пусты', () => {
    const payload = buildEngineListTemplatePayload({ repairStage: ['repair:ukladka'], customer: ['c-1'] }, KNOWN);
    const applied = applyEngineListTemplatePayload(payload);
    expect(applied.selection.repairStage).toEqual(['repair:ukladka']);
    expect(applied.selection.customer).toBeUndefined();
    expect(applied.selection.contract).toBeUndefined();
  });

  it('применение шаблона не оставляет чужих ступеней отбора', () => {
    // В шаблоне «Заказчик» нет — значит после применения его быть не должно, даже если
    // до применения в списке стоял другой заказчик.
    const payload = buildEngineListTemplatePayload({ brand: ['БМЗ'] }, KNOWN);
    const applied = applyEngineListTemplatePayload(payload);
    expect(Object.keys(applied.selection)).toEqual(['brand']);
  });

  it('пустые значения в шаблон не попадают', () => {
    const payload = buildEngineListTemplatePayload({ brand: [], scrap: ['no'] }, KNOWN);
    expect(Object.keys(payload.filters)).toEqual(['scrap']);
  });
});

// Промт КАРМАНА #493, пункт 4: режим «Сейчас на заводе» должен сохраняться в шаблоне.
// Без этого шаблон «Сейчас на заводе» сохранял бы только набор ступеней, а срез не
// восстанавливался — и владелец решил бы, что шаблоны не работают.
describe('режим списка едет в шаблоне', () => {
  it('шаблон, собранный в режиме «Сейчас на заводе», помнит режим', () => {
    const payload = buildEngineListTemplatePayload({ brand: ['БМЗ'] }, KNOWN, { mode: ENGINE_LIST_TEMPLATE_MODE_AT_PLANT });
    expect(payload.mode).toBe('atPlant');
  });

  it('обычный шаблон помнит режим «весь список»', () => {
    const payload = buildEngineListTemplatePayload({ brand: ['БМЗ'] }, KNOWN);
    expect(payload.mode).toBe(ENGINE_LIST_TEMPLATE_MODE_ALL);
    expect(buildEngineListTemplatePayload({ brand: ['БМЗ'] }, KNOWN, { mode: ENGINE_LIST_TEMPLATE_MODE_ALL }).mode).toBe('all');
  });

  it('применение шаблона возвращает и ступени, и срез', () => {
    const payload = buildEngineListTemplatePayload(
      { brand: ['БМЗ'] },
      KNOWN,
      { mode: ENGINE_LIST_TEMPLATE_MODE_AT_PLANT },
    );
    const applied = applyEngineListTemplatePayload(payload);
    expect(applied.mode).toBe('atPlant');
    expect(applied.selection.brand).toEqual(['БМЗ']);
  });

  it('шаблон, сохранённый до появления режима, читается как «весь список»', () => {
    // Старые шаблоны в базе поля `mode` не содержат — молчаливый «срез» был бы хуже.
    const applied = applyEngineListTemplatePayload({ filters: { brand: ['БМЗ'] }, enabled: ['brand'], disabled: [] });
    expect(applied.mode).toBe('all');
    expect(engineListTemplateModeOf({ mode: 'что-то' })).toBe('all');
    expect(engineListTemplateModeOf(undefined)).toBe('all');
  });

  it('главный шаблон «Все» — чистый лист: он есть всегда и не запись в базе', () => {
    expect(ENGINE_LIST_TEMPLATE_ALL_NAME).toBe('Все');
  });
});
