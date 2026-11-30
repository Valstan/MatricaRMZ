// Совет нейросети по спорной находке автосбора (промт КАРМАНА #279).
//
// Главное правило проверяем здесь: нейросеть — СОВЕТЧИК, а не судья. Она может
// выбрать только того двигателя, который был в кандидатах; выдуманный id — это
// фото в чужой карточке, и такой ответ обязан превратиться в «на разбор».

import { describe, expect, it, vi } from 'vitest';

vi.mock('../database/db.js', () => ({
  pool: { query: vi.fn(async () => ({ rows: [] })) },
  db: {},
}));

vi.mock('../services/warehouseForecastService.js', () => ({
  computeAssemblyForecastFromServer: vi.fn(async () => ({
    rows: [],
    warnings: [],
    horizonMissingByBrand: [],
    horizonComponentNeeds: [],
  })),
}));

const { adviseEnginePhotoFolderMock } = vi.hoisted(() => ({
  adviseEnginePhotoFolderMock: vi.fn(async () => null as unknown),
}));

// Подменяем ТОЛЬКО обращение к нейросети: чистая функция нормализации ответа
// проверяется по-настоящему.
vi.mock('../services/ai/enginePhotoAdviceService.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/ai/enginePhotoAdviceService.js')>();
  return { ...actual, adviseEnginePhotoFolder: adviseEnginePhotoFolderMock };
});

import { normalizeEnginePhotoAdvice } from '../services/ai/enginePhotoAdviceService.js';
import { FULL_TOOL_NAMES, executeTool } from '../services/ai/llmTools.js';

const REQUEST = {
  folderName: 'Э06АТ0889-Э06АТ0890',
  numberTail: '0890',
  reason: 'multiple_engines' as const,
  photoCount: 3,
  fileNames: ['1.jpg', '2.jpg'],
  candidates: [
    { engineId: 'e1', engineNumber: 'Э06АТ0889' },
    { engineId: 'e2', engineNumber: 'Э06АТ0890' },
  ],
  duplicateNote: null,
};

describe('совет нейросети по спорной находке', () => {
  it('инструмент есть в реестре и требует права на запись в карточку', () => {
    expect(FULL_TOOL_NAMES).toContain('advise_engine_photo_folder');
  });

  it('без права engines.edit инструмент отвечает отказом', async () => {
    const res = await executeTool(
      {
        id: 'x',
        name: 'advise_engine_photo_folder',
        input: { folderName: 'Э06АТ0889', reason: 'engine_not_found' },
      },
      { actorId: 'u1', permissions: {} },
    );
    expect(res.isError).toBe(true);
    expect(res.content).toContain('engines.edit');
    expect(adviseEnginePhotoFolderMock).not.toHaveBeenCalled();
  });

  it('с правом engines.edit инструмент спрашивает нейросеть', async () => {
    adviseEnginePhotoFolderMock.mockResolvedValueOnce({
      disposition: 'review',
      targetEngineId: null,
      duplicatePolicy: 'keep_existing',
      reason: 'на разбор',
      confidence: 0.4,
      source: 'ai',
      askedAt: 0,
    });
    const res = await executeTool(
      {
        id: 'x',
        name: 'advise_engine_photo_folder',
        input: { folderName: 'Э06АТ0889', reason: 'engine_not_found' },
      },
      { actorId: 'u1', permissions: { 'engines.edit': true } },
    );
    expect(adviseEnginePhotoFolderMock).toHaveBeenCalledTimes(1);
    expect(res.isError).toBeFalsy();
    expect(res.content).toContain('review');
  });

  it('нормальный ответ: карточка названного двигателя и объяснение', () => {
    const advice = normalizeEnginePhotoAdvice(
      {
        disposition: 'engine_card',
        targetEngineId: 'e2',
        duplicatePolicy: 'keep_both',
        reason: 'фото по виду — двигатель Э06АТ0890',
        confidence: 0.8,
      },
      REQUEST,
    );
    expect(advice.disposition).toBe('engine_card');
    expect(advice.targetEngineId).toBe('e2');
    expect(advice.duplicatePolicy).toBe('keep_both');
    expect(advice.reason).toContain('Э06АТ0890');
    expect(advice.confidence).toBe(0.8);
    expect(advice.source).toBe('ai');
  });

  it('выдуманный двигатель не проходит: решение уходит человеку', () => {
    const advice = normalizeEnginePhotoAdvice(
      { disposition: 'engine_card', targetEngineId: 'чужой-id', reason: 'похоже' },
      REQUEST,
    );
    expect(advice.disposition).toBe('review');
    expect(advice.targetEngineId).toBeNull();
    expect(advice.reason).toContain('на разбор');
  });

  it('неизвестное решение — тоже на разбор', () => {
    const advice = normalizeEnginePhotoAdvice({ disposition: 'выкинуть', reason: 'хм' }, REQUEST);
    expect(advice.disposition).toBe('review');
    expect(advice.targetEngineId).toBeNull();
  });

  it('уверенность не выходит за 0..1, а дубль по умолчанию — прежний', () => {
    expect(normalizeEnginePhotoAdvice({ disposition: 'review', confidence: 7 }, REQUEST).confidence).toBe(1);
    expect(normalizeEnginePhotoAdvice({ disposition: 'review', confidence: -3 }, REQUEST).confidence).toBe(0);
    expect(normalizeEnginePhotoAdvice({ disposition: 'review' }, REQUEST).duplicatePolicy).toBe('keep_existing');
  });

  it('без ответа совета находку решает человек (решение не выдумывается)', () => {
    const advice = normalizeEnginePhotoAdvice(null, REQUEST);
    expect(advice.disposition).toBe('review');
    expect(advice.targetEngineId).toBeNull();
  });
});
