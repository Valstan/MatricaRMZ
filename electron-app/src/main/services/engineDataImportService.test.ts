import { describe, expect, it } from 'vitest';

import {
  type EngineDataImportAdvice,
  type EngineDataImportAiRequest,
  type EngineDataImportEngineMatch,
  type FileSearchExcelSheet,
  type FileSearchSource,
} from '@matricarmz/shared';

import { runEngineDataImport, type EngineDataImportPorts } from './engineDataImportService.js';

const SOURCE: FileSearchSource = {
  id: 's1',
  path: 'D:\\книга.xlsx',
  name: 'книга.xlsx',
  kind: 'excel',
  addedAt: 0,
  size: 1024,
  modifiedAt: 0,
};

function sheet(headers: string[], rows: string[][]): FileSearchExcelSheet {
  return {
    sheetName: 'Отгрузка',
    headers,
    rows: rows.map((values, i) => ({ rowNumber: i + 2, values })),
  };
}

function engine(card: Record<string, unknown> | null): EngineDataImportEngineMatch {
  return {
    engineNumber: 'Э06АТ0889',
    candidates: card ? [{ engineId: 'e1', engineNumber: 'Э06АТ0889' }] : [],
    card,
  };
}

type Harness = {
  ports: EngineDataImportPorts;
  writes: { engineId: string; fields: Record<string, unknown> }[];
  aiRequests: EngineDataImportAiRequest[];
};

function harness(args: {
  sheets?: FileSearchExcelSheet[];
  match?: EngineDataImportEngineMatch;
  advice?: EngineDataImportAdvice | null;
}): Harness {
  const writes: { engineId: string; fields: Record<string, unknown> }[] = [];
  const aiRequests: EngineDataImportAiRequest[] = [];
  const ports: EngineDataImportPorts = {
    readSourceSheets: async () => args.sheets ?? [],
    findEngines: async () => args.match ?? engine({ engine_number: 'Э06АТ0889' }),
    writeEngineFields: async (engineId, fields) => {
      writes.push({ engineId, fields });
    },
    askAi: async (request) => {
      aiRequests.push(request);
      return args.advice ?? null;
    },
  };
  return { ports, writes, aiRequests };
}

describe('runEngineDataImport', () => {
  it('однозначное расхождение пишется без вопроса', async () => {
    const h = harness({
      sheets: [sheet(['Номер двигателя', 'Дата отгрузки'], [['Э06АТ0889', '15.11.2026']])],
    });
    const report = await runEngineDataImport({
      ports: h.ports,
      sources: [SOURCE],
      log: () => {},
    });
    expect(report.gapsFound).toBe(1);
    expect(report.applied).toBe(1);
    expect(report.questions).toHaveLength(0);
    expect(h.writes).toHaveLength(1);
    expect(h.writes[0]!.engineId).toBe('e1');
    expect(h.writes[0]!.fields.status_customer_sent_date).toBeTypeOf('number');
    // Дата отгрузки тянет за собой этап «отгружен заказчику».
    expect(h.writes[0]!.fields.status_customer_sent).toBe(true);
  });

  it('занятое поле не затирается молча: нейросеть спрошена, потом вопрос оператору', async () => {
    const h = harness({
      sheets: [sheet(['Номер двигателя', 'Дата отгрузки'], [['Э06АТ0889', '15.11.2026']])],
      match: engine({ engine_number: 'Э06АТ0889', status_customer_sent_date: 1_700_000_000_000 }),
    });
    const report = await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });
    expect(h.aiRequests).toHaveLength(1);
    expect(h.aiRequests[0]!.doubt).toBe('field_taken');
    expect(report.applied).toBe(0);
    expect(report.questions).toHaveLength(1);
    const question = report.questions[0]!;
    // Вопрос показывает ИСТОЧНИК и ЦЕЛЬ.
    expect(question.sourceName).toBe('книга.xlsx');
    expect(question.sourcePath).toBe('D:\\книга.xlsx');
    expect(question.sheetName).toBe('Отгрузка');
    expect(question.rowNumber).toBe(2);
    expect(question.columnHeader).toBe('Дата отгрузки');
    expect(question.fieldLabel).toBe('Дата отгрузки');
    expect(question.currentValue).toBeTruthy();
    expect(question.newValue).toBe('15.11.2026');
    expect(question.options.map((option) => option.id)).toEqual(['write', 'skip']);
  });

  it('нейросеть сняла сомнение — поле записано, и видно, что решила она', async () => {
    const h = harness({
      sheets: [sheet(['Номер двигателя', 'Дт. отгр.'], [['Э06АТ0889', '15.11.2026']])],
      advice: {
        disposition: 'write',
        fieldCode: 'status_customer_sent_date',
        targetEngineId: 'e1',
        reason: 'это дата отгрузки',
        confidence: 0.9,
        source: 'ai',
        askedAt: 0,
      },
    });
    const report = await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });
    expect(h.aiRequests).toHaveLength(1);
    expect(report.applied).toBe(1);
    expect(report.appliedList[0]!.decidedBy).toBe('ai');
    expect(h.writes[0]!.fields.status_customer_sent_date).toBeTypeOf('number');
  });

  it('нейросеть не ответила — вопрос остаётся оператору', async () => {
    const h = harness({
      sheets: [sheet(['Номер двигателя', 'Дт. отгр.'], [['Э06АТ0889', '15.11.2026']])],
      advice: null,
    });
    const report = await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });
    expect(report.aiConsulted).toBe(1);
    expect(report.applied).toBe(0);
    expect(report.questions).toHaveLength(1);
    expect(report.questions[0]!.aiAdvice).toBeNull();
    expect(report.questions[0]!.doubt).toBe('target_unknown');
  });

  it('двигателя нет — это отчёт, а не вопрос', async () => {
    const h = harness({
      sheets: [sheet(['Номер двигателя', 'Дата отгрузки'], [['Э06АТ0999', '15.11.2026']])],
      match: { engineNumber: 'Э06АТ0999', candidates: [], card: null },
    });
    const report = await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });
    expect(report.questions).toHaveLength(0);
    expect(report.skipped[0]!.reason).toBe('engine_not_found');
  });

  it('без источников проход ничего не делает', async () => {
    const h = harness({});
    const report = await runEngineDataImport({ ports: h.ports, sources: [], log: () => {} });
    expect(report.sourcesScanned).toBe(0);
    expect(report.notes[0]).toContain('Источники не добавлены');
  });

  it('содержимое источника читается заново на каждом проходе', async () => {
    let reads = 0;
    const ports: EngineDataImportPorts = {
      readSourceSheets: async () => {
        reads += 1;
        return [];
      },
      findEngines: async () => engine({}),
      writeEngineFields: async () => {},
      askAi: async () => null,
    };
    await runEngineDataImport({ ports, sources: [SOURCE], log: () => {} });
    await runEngineDataImport({ ports, sources: [SOURCE], log: () => {} });
    expect(reads).toBe(2);
  });
});
