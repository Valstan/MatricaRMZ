import { describe, expect, it } from 'vitest';

import type { EngineDataImportAiRequest } from '@matricarmz/shared';

import { normalizeEngineDataImportAdvice } from '../services/ai/engineDataImportAdviceService.js';

const REQUEST: EngineDataImportAiRequest = {
  engineNumber: 'Э06АТ0889',
  engineCandidates: [{ engineId: 'e1', engineNumber: 'Э06АТ0889' }],
  columnHeader: 'Дт. отгр.',
  newValue: '15.11.2026',
  rowCells: [
    { header: 'Номер двигателя', value: 'Э06АТ0889' },
    { header: 'Дт. отгр.', value: '15.11.2026' },
  ],
  currentValue: null,
  doubt: 'target_unknown',
  sourceName: 'книга.xlsx',
  sheetName: 'Отгрузка',
  rowNumber: 2,
  knownFields: [
    { code: 'status_customer_sent_date', label: 'Дата отгрузки', kind: 'date' },
    { code: 'arrival_date', label: 'Дата прихода', kind: 'date' },
  ],
  cardMissing: false,
};

describe('normalizeEngineDataImportAdvice', () => {
  it('принимает названное поле из списка полей карточки', () => {
    const advice = normalizeEngineDataImportAdvice(
      {
        disposition: 'write',
        fieldCode: 'status_customer_sent_date',
        targetEngineId: 'e1',
        reason: 'это дата отгрузки',
        confidence: 0.9,
      },
      REQUEST,
    );
    expect(advice.disposition).toBe('write');
    expect(advice.fieldCode).toBe('status_customer_sent_date');
    expect(advice.targetEngineId).toBe('e1');
    expect(advice.source).toBe('ai');
  });

  it('нейросеть отвечает на три вопроса: что это, в какое поле, вносить ли', () => {
    const advice = normalizeEngineDataImportAdvice(
      {
        disposition: 'write',
        whatItIs: 'дата отгрузки двигателя',
        fieldCode: 'status_customer_sent_date',
        shouldEnter: true,
        reason: 'по заголовку и по строке видно',
        confidence: 0.8,
      },
      REQUEST,
    );
    expect(advice.whatItIs).toBe('дата отгрузки двигателя');
    expect(advice.shouldEnter).toBe(true);
  });

  it('«вносить не нужно» — это skip, а не запись', () => {
    const advice = normalizeEngineDataImportAdvice(
      { disposition: 'skip', shouldEnter: false, reason: 'к двигателю не относится' },
      REQUEST,
    );
    expect(advice.disposition).toBe('skip');
    expect(advice.shouldEnter).toBe(false);
    expect(advice.fieldCode).toBeNull();
  });

  it('выдуманное поле — не решение: отправляем на разбор человеку', () => {
    const advice = normalizeEngineDataImportAdvice(
      { disposition: 'write', fieldCode: 'поле_которого_нет', reason: 'кажется' },
      REQUEST,
    );
    expect(advice.disposition).toBe('review');
    expect(advice.fieldCode).toBeNull();
    expect(advice.reason).toContain('на разбор');
  });

  it('выдуманный двигатель — не решение', () => {
    const advice = normalizeEngineDataImportAdvice(
      { disposition: 'write', fieldCode: 'arrival_date', targetEngineId: 'чужой-id', reason: 'кажется' },
      REQUEST,
    );
    expect(advice.targetEngineId).toBeNull();
  });

  it('неизвестный ответ — разбор, а не запись', () => {
    const advice = normalizeEngineDataImportAdvice({ disposition: 'выдумка', reason: '' }, REQUEST);
    expect(advice.disposition).toBe('review');
    expect(advice.fieldCode).toBeNull();
  });

  it('уверенность зажата в 0..1', () => {
    expect(normalizeEngineDataImportAdvice({ disposition: 'review', confidence: 5 }, REQUEST).confidence).toBe(1);
    expect(normalizeEngineDataImportAdvice({ disposition: 'review', confidence: -2 }, REQUEST).confidence).toBe(0);
    expect(normalizeEngineDataImportAdvice({ disposition: 'review' }, REQUEST).confidence).toBe(0.5);
  });
});
