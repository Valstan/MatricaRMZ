import { describe, expect, it } from 'vitest';

import {
  emptyEngineDataImportMemory,
  engineDataImportPayload,
  engineDataImportTarget,
  type EngineDataImportAdvice,
  type EngineDataImportAiRequest,
  type EngineDataImportEngineMatch,
  type EngineDataImportMemory,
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
  const candidates = card
    ? [
        {
          engineId: 'e1',
          engineNumber: 'Э06АТ0889',
          arrivalDate: typeof card.arrival_date === 'number' ? card.arrival_date : null,
        },
      ]
    : [];
  return {
    engineNumber: 'Э06АТ0889',
    candidates,
    card,
    cards: card ? { e1: card } : {},
  };
}

/** Двигателя в программе нет — карточку надо завести. */
const MISSING_ENGINE = { engineNumber: 'Э06АТ0899', candidates: [], card: null };

type Harness = {
  ports: EngineDataImportPorts;
  writes: { engineId: string; fields: Record<string, unknown> }[];
  created: { engineNumber: string; fields: Record<string, unknown> }[];
  aiRequests: EngineDataImportAiRequest[];
};

function harness(args: {
  sheets?: FileSearchExcelSheet[];
  match?: EngineDataImportEngineMatch;
  advice?: EngineDataImportAdvice | null;
}): Harness {
  const writes: { engineId: string; fields: Record<string, unknown> }[] = [];
  const created: { engineNumber: string; fields: Record<string, unknown> }[] = [];
  const aiRequests: EngineDataImportAiRequest[] = [];
  let memory: EngineDataImportMemory = emptyEngineDataImportMemory();
  // Карточка в тесте живая: запись видна в следующем проходе — как в бою,
  // где память переноса сверяется с тем, что реально лежит в карточке.
  const cardState: Record<string, unknown> = {
    ...(args.match?.card ?? { engine_number: 'Э06АТ0889' }),
  };
  const ports: EngineDataImportPorts = {
    readSourceSheets: async () => args.sheets ?? [],
    findEngines: async () => {
      const base = args.match ?? engine({ engine_number: 'Э06АТ0889' });
      if (!base.card) return base;
      // Карточки номера — те же живые значения, что и карточка заезда: запись
      // прохода видна в следующем (как в бою, где карточка перечитывается).
      const cards: Record<string, Record<string, unknown>> = { ...(base.cards ?? {}) };
      for (const candidate of base.candidates) {
        cards[candidate.engineId] = { ...(cards[candidate.engineId] ?? {}), ...cardState };
      }
      return { ...base, card: { ...cardState }, cards };
    },
    // Справочник марок на время теста: «ГОЗ» есть, остального нет.
    resolveReference: async (target, text) =>
      target.code === 'engine_kind' && text.trim().toLowerCase() === 'гоз'
        ? { id: 'brand-goz', name: 'ГОЗ' }
        : null,
    // Память переноса: живёт между проходами в тесте.
    memory: {
      load: async () => memory,
      save: async (next) => {
        memory = next;
      },
    },
    createEngineCard: async ({ engineNumber, fields }) => {
      created.push({ engineNumber, fields });
      return { ok: true as const, engineId: 'new-1' };
    },
    writeEngineFields: async (engineId, fields) => {
      writes.push({ engineId, fields });
      Object.assign(cardState, fields);
    },
    askAi: async (request) => {
      aiRequests.push(request);
      return args.advice ?? null;
    },
  };
  return { ports, writes, created, aiRequests };
}

describe('индикация оператору: снимок идёт ПО ХОДУ прохода', () => {
  it('снимок приходит до конца прохода и несёт факты отчёта', async () => {
    const h = harness({
      sheets: [sheet(['Номер двигателя', 'Дата отгрузки'], [['Э06АТ0889', '15.11.2026']])],
    });
    const seen: Array<{ running: boolean; recordsAdded: number; last: string | null }> = [];
    await runEngineDataImport({
      ports: h.ports,
      sources: [SOURCE],
      log: () => {},
      onProgress: (progress) =>
        seen.push({
          running: progress.running,
          recordsAdded: progress.recordsAdded,
          last: progress.lastEngine?.engineNumber ?? null,
        }),
    });
    // Снимок был ещё ДО окончания прохода (running = true) — значит цифры
    // видны оператору во время работы, а не только после неё.
    const during = seen.find((item) => item.running);
    expect(during, 'снимок не отдан по ходу прохода').toBeTruthy();
    // И последний снимок — уже с итоговыми числами.
    const last = seen[seen.length - 1]!;
    expect(last.running).toBe(false);
    expect(last.recordsAdded).toBe(1);
    expect(last.last).toBe('Э06АТ0889');
  });

  it('счётчики снимка совпадают с отчётом (индикация не выдумывает)', async () => {
    const h = harness({
      sheets: [sheet(['Номер двигателя', 'Дата отгрузки'], [['Э06АТ0889', '15.11.2026']])],
    });
    const snapshots: Array<{
      sourcesScanned: number;
      rowsParsed: number;
      enginesFound: number;
      recordsAdded: number;
      fields: string[];
    }> = [];
    const report = await runEngineDataImport({
      ports: h.ports,
      sources: [SOURCE],
      log: () => {},
      onProgress: (progress) =>
        snapshots.push({
          sourcesScanned: progress.sourcesScanned,
          rowsParsed: progress.rowsParsed,
          enginesFound: progress.enginesFound,
          recordsAdded: progress.recordsAdded,
          fields: progress.lastEngine?.fields ?? [],
        }),
    });
    const last = snapshots[snapshots.length - 1]!;
    expect(last.sourcesScanned).toBe(report.sourcesScanned);
    expect(last.rowsParsed).toBe(report.rowsParsed);
    expect(last.enginesFound).toBe(report.enginesMatched);
    expect(last.recordsAdded).toBe(report.applied);
    // «Что именно добавили» — подпись поля из отчёта.
    expect(last.fields).toEqual(['Дата отгрузки']);
  });

  it('заведённая карточка тоже видна в индикации', async () => {
    const h = harness({
      sheets: [
        sheet(
          ['Номер двигателя', 'Дата отгрузки', 'Вид двигателя'],
          [['Э06АТ0899', '15.11.2026', 'ГОЗ']],
        ),
      ],
      match: MISSING_ENGINE,
    });
    const seen: Array<{ cardsCreated: number; last: string | null; fields: string[] }> = [];
    await runEngineDataImport({
      ports: h.ports,
      sources: [SOURCE],
      log: () => {},
      onProgress: (progress) =>
        seen.push({
          cardsCreated: progress.cardsCreated,
          last: progress.lastEngine?.engineNumber ?? null,
          fields: progress.lastEngine?.fields ?? [],
        }),
    });
    const last = seen[seen.length - 1]!;
    expect(last.cardsCreated).toBe(1);
    expect(last.last).toBe('Э06АТ0899');
    expect(last.fields).toContain('Дата отгрузки');
  });

  it('без порта onProgress проход идёт как раньше (индикация не обязательна)', async () => {
    const h = harness({
      sheets: [sheet(['Номер двигателя', 'Дата отгрузки'], [['Э06АТ0889', '15.11.2026']])],
    });
    const report = await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });
    expect(report.applied).toBe(1);
  });

  it('падающий порт индикации не роняет перенос', async () => {
    const h = harness({
      sheets: [sheet(['Номер двигателя', 'Дата отгрузки'], [['Э06АТ0889', '15.11.2026']])],
    });
    const report = await runEngineDataImport({
      ports: h.ports,
      sources: [SOURCE],
      log: () => {},
      onProgress: () => {
        throw new Error('индикация сломалась');
      },
    });
    expect(report.applied).toBe(1);
    expect(h.writes).toHaveLength(1);
  });
});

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
    // Столбец «Номер накладной» без уточнения — сомнение: и приход, и отгрузка.
    const h = harness({
      sheets: [sheet(['Номер двигателя', 'Номер накладной'], [['Э06АТ0889', 'Н-77']])],
      advice: {
        disposition: 'write',
        whatItIs: 'номер накладной отгрузки',
        fieldCode: 'shipment_invoice',
        shouldEnter: true,
        targetEngineId: 'e1',
        reason: 'это накладная отгрузки',
        confidence: 0.9,
        source: 'ai',
        askedAt: 0,
      },
    });
    const report = await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });
    expect(h.aiRequests).toHaveLength(1);
    expect(h.aiRequests[0]!.doubt).toBe('target_ambiguous');
    expect(report.applied).toBe(1);
    expect(report.appliedList[0]!.decidedBy).toBe('ai');
    expect(h.writes[0]!.fields.shipment_invoice).toBe('Н-77');
  });

  it('нейросеть не ответила — вопрос остаётся оператору', async () => {
    const h = harness({
      sheets: [sheet(['Номер двигателя', 'Отметка о движении'], [['Э06АТ0889', '15.11.2026']])],
      advice: null,
    });
    const report = await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });
    expect(report.aiConsulted).toBe(1);
    expect(report.applied).toBe(0);
    expect(report.questions).toHaveLength(1);
    expect(report.questions[0]!.aiAdvice).toBeNull();
    expect(report.questions[0]!.doubt).toBe('target_unknown');
  });

  it('двигателя нет и вида нет — вопрос оператору о заведении карточки', async () => {
    const h = harness({
      sheets: [sheet(['Номер двигателя', 'Дата отгрузки'], [['Э06АТ0999', '15.11.2026']])],
      match: { engineNumber: 'Э06АТ0999', candidates: [], card: null },
    });
    const report = await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });
    expect(report.questions).toHaveLength(1);
    expect(report.questions[0]!.createCard).toBe(true);
    expect(report.questions[0]!.engineNumber).toBe('Э06АТ0999');
    expect(report.skipped[0]!.reason).toBe('kind_required');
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
      createEngineCard: async () => ({ ok: true as const, engineId: 'new-1' }),
      writeEngineFields: async () => {},
      askAi: async () => null,
    };
    await runEngineDataImport({ ports, sources: [SOURCE], log: () => {} });
    await runEngineDataImport({ ports, sources: [SOURCE], log: () => {} });
    expect(reads).toBe(2);
  });
});

describe('карточки, которых нет в программе', () => {
  const MISSING = MISSING_ENGINE;

  it('карточка заводится сама, если вид двигателя есть в файле', async () => {
    const h = harness({
      sheets: [
        sheet(
          ['Номер двигателя', 'Дата отгрузки', 'Вид двигателя'],
          [['Э06АТ0899', '15.11.2026', 'ГОЗ']],
        ),
      ],
      match: MISSING,
    });
    const report = await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });
    expect(h.created).toHaveLength(1);
    expect(h.created[0]!.engineNumber).toBe('Э06АТ0899');
    expect(h.created[0]!.fields.engine_number).toBe('Э06АТ0899');
    expect(h.created[0]!.fields.engine_kind).toBe('military');
    expect(h.created[0]!.fields.status_customer_sent_date).toBeTypeOf('number');
    expect(report.cardsCreated).toBe(1);
    expect(report.createdList[0]!.kind).toBe('military');
    expect(report.questions).toHaveLength(0);
  });

  it('без вида в файле карточка ждёт оператора: вид выбирает человек', async () => {
    const h = harness({
      sheets: [sheet(['Номер двигателя', 'Дата отгрузки'], [['Э06АТ0899', '15.11.2026']])],
      match: MISSING,
    });
    const report = await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });
    expect(h.created).toHaveLength(0);
    expect(report.cardsCreated).toBe(0);
    expect(report.questions).toHaveLength(1);
    const question = report.questions[0]!;
    expect(question.createCard).toBe(true);
    expect(question.doubt).toBe('kind_required');
    expect(question.engineNumber).toBe('Э06АТ0899');
    // Оператору видно, что поедет в карточку.
    expect(question.plannedFields.map((field) => field.code)).toContain('status_customer_sent_date');
    expect(report.skipped[0]!.reason).toBe('kind_required');
  });

  it('вид двигателя — поле карточки, а не отдельный вопрос', async () => {
    const h = harness({
      sheets: [
        sheet(
          ['Номер двигателя', 'Вид двигателя'],
          [['Э06АТ0899', 'ГОЗ']],
        ),
      ],
      match: MISSING,
    });
    const report = await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });
    expect(h.created).toHaveLength(1);
    expect(report.questions).toHaveLength(0);
  });
});

describe('заголовки, которые модуль раньше не узнавал', () => {
  it('«Дт. отгр.» — дата отгрузки: пишется сама, без вопроса', async () => {
    const h = harness({
      sheets: [sheet(['Номер двигателя', 'Дт. отгр.'], [['Э06АТ0889', '15.11.2026']])],
    });
    const report = await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });
    expect(report.applied).toBe(1);
    expect(report.questions).toHaveLength(0);
    expect(h.aiRequests).toHaveLength(0);
    expect(h.writes[0]!.fields.status_customer_sent_date).toBeTypeOf('number');
    // Дата отгрузки тянет за собой флаг этапа «отгружен заказчику».
    expect(h.writes[0]!.fields.status_customer_sent).toBe(true);
  });

  it('«Номер накладной» без уточнения — сомнение: модель, потом оператор', async () => {
    const h = harness({
      sheets: [sheet(['Номер двигателя', 'Номер накладной'], [['Э06АТ0889', 'Н-77']])],
      advice: null,
    });
    const report = await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });
    expect(h.aiRequests).toHaveLength(1);
    expect(h.aiRequests[0]!.doubt).toBe('target_ambiguous');
    expect(report.applied).toBe(0);
    expect(report.questions).toHaveLength(1);
  });
});

describe('память переноса', () => {
  it('повторный проход по той же книге не спрашивает ни модель, ни оператора', async () => {
    const h = harness({
      sheets: [sheet(['Номер двигателя', 'Дата отгрузки'], [['Э06АТ0889', '15.11.2026']])],
    });
    const first = await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });
    expect(first.applied).toBe(1);
    expect(first.alreadyDone).toBe(0);

    const second = await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });
    expect(second.alreadyDone).toBe(1);
    expect(second.applied).toBe(0);
    expect(second.questions).toHaveLength(0);
    expect(h.aiRequests).toHaveLength(0);
    // И второй раз не записывали.
    expect(h.writes).toHaveLength(1);
  });

  it('вопрос, заданный в прошлом проходе, заново не задаётся', async () => {
    const h = harness({
      sheets: [sheet(['Номер двигателя', 'Отметка о движении'], [['Э06АТ0889', 'х']])],
      advice: null,
    });
    const first = await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });
    expect(first.questions).toHaveLength(1);
    expect(h.aiRequests).toHaveLength(1);

    const second = await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });
    expect(second.questions).toHaveLength(0);
    expect(second.alreadyDone).toBe(1);
    // Модель про то же самое второй раз не спрашивали.
    expect(h.aiRequests).toHaveLength(1);
  });

  it('книга поправилась — новое значение разбирается заново (память не мешает)', async () => {
    const args = {
      sheets: [sheet(['Номер двигателя', 'Дата отгрузки'], [['Э06АТ0889', '15.11.2026']])],
    };
    const h = harness(args);
    await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });
    args.sheets = [sheet(['Номер двигателя', 'Дата отгрузки'], [['Э06АТ0889', '16.11.2026']])];
    const second = await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });
    expect(second.alreadyDone).toBe(0);
  });
});

describe('вид двигателя — ссылка на марку из справочника', () => {
  it('марка из справочника пишется ссылкой, а не набранным текстом', async () => {
    const h = harness({
      sheets: [sheet(['Номер двигателя', 'Вид двигателя'], [['Э06АТ0889', 'ГОЗ']])],
      match: engine({ engine_number: 'Э06АТ0889' }),
    });
    const report = await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });
    expect(report.applied).toBe(1);
    expect(h.writes[0]!.fields.engine_brand_id).toBe('brand-goz');
    expect(h.writes[0]!.fields.engine_brand).toBe('ГОЗ');
    expect(h.writes[0]!.fields.engine_kind).toBe('military');
  });

  it('марки нет в справочнике — молча не пишем: сначала модель, потом оператор', async () => {
    const h = harness({
      sheets: [sheet(['Номер двигателя', 'Вид двигателя'], [['Э06АТ0889', 'военный']])],
      match: engine({ engine_number: 'Э06АТ0889' }),
      advice: null,
    });
    const report = await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });
    expect(h.writes).toHaveLength(0);
    expect(h.aiRequests).toHaveLength(1);
    expect(h.aiRequests[0]!.doubt).toBe('brand_unknown');
    expect(report.questions).toHaveLength(1);
    expect(report.questions[0]!.doubt).toBe('brand_unknown');
  });
});

describe('номер двигателя подходит нескольким карточкам', () => {
  const AMBIGUOUS = {
    engineNumber: 'Э06АТ0889',
    candidates: [
      { engineId: 'e1', engineNumber: 'Э06АТ0889' },
      { engineId: 'e2', engineNumber: 'Э06АТ0889' },
    ],
    card: null,
  };

  it('карточка не выбирается молча: модель получает кандидатов, вопрос — оператору', async () => {
    const h = harness({
      sheets: [sheet(['Номер двигателя', 'Дата отгрузки'], [['Э06АТ0889', '15.11.2026']])],
      match: AMBIGUOUS,
      advice: null,
    });
    const report = await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });
    // Ничего не записали и карточку не завели.
    expect(h.writes).toHaveLength(0);
    expect(h.created).toHaveLength(0);
    expect(report.enginesMatched).toBe(0);
    // Модель спрошена, и она видит обоих кандидатов.
    expect(h.aiRequests).toHaveLength(1);
    expect(h.aiRequests[0]!.doubt).toBe('engine_ambiguous');
    expect(h.aiRequests[0]!.engineCandidates).toHaveLength(2);
    // Вопрос оператору: источник и цель показаны.
    expect(report.questions).toHaveLength(1);
    const question = report.questions[0]!;
    expect(question.doubt).toBe('engine_ambiguous');
    expect(question.sourceName).toBe('книга.xlsx');
    expect(question.fieldLabel).toBe('Дата отгрузки');
  });
});

describe('вопрос нейросети получает всю строку файла', () => {
  it('в запросе — строка целиком, а не одно значение', async () => {
    const h = harness({
      sheets: [
        sheet(
          ['Номер двигателя', 'Дт. отгр.', 'Номер накладной'],
          [['Э06АТ0889', '15.11.2026', 'Н-77']],
        ),
      ],
      advice: null,
    });
    await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });
    expect(h.aiRequests.length).toBeGreaterThan(0);
    const request = h.aiRequests[0]!;
    expect(request.rowCells.map((cell) => cell.header)).toContain('Дт. отгр.');
    expect(request.rowCells.map((cell) => cell.value)).toContain('Н-77');
  });
});
describe('вид двигателя в существующей карточке', () => {
  it('вида в карточке нет — вид из файла пишется', async () => {
    const h = harness({
      sheets: [sheet(['Номер двигателя', 'Вид двигателя'], [['Э06АТ0889', 'ГОЗ']])],
      match: engine({ engine_number: 'Э06АТ0889' }),
    });
    const report = await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });
    expect(h.writes).toHaveLength(1);
    expect(h.writes[0]!.fields.engine_kind).toBe('military');
    expect(report.applied).toBe(1);
  });

  it('в карточке вид другой — не затираем: вопрос оператору', async () => {
    const h = harness({
      sheets: [sheet(['Номер двигателя', 'Вид двигателя'], [['Э06АТ0889', 'ГОЗ']])],
      match: engine({ engine_number: 'Э06АТ0889', engine_kind: 'civil' }),
      advice: null,
    });
    const report = await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });
    expect(h.writes).toHaveLength(0);
    expect(report.questions).toHaveLength(1);
    expect(report.questions[0]!.doubt).toBe('field_taken');
  });
});

describe('заезды: данные прошлого заезда не попадают в карточку текущего', () => {
  /** Дата прихода карточки текущего заезда (2026 год) — мс, как в карточке. */
  const arrival2026 = engineDataImportPayload(
    engineDataImportTarget('arrival_date')!,
    '01.03.2026',
  ) as number;

  /** Программа знает только текущий заезд: приход 2026 года, отгрузки нет. */
  const CURRENT_VISIT: EngineDataImportEngineMatch = {
    engineNumber: 'Э06АТ0889',
    candidates: [
      { engineId: 'e1', engineNumber: 'Э06АТ0889', arrivalDate: arrival2026 },
    ],
    card: { engine_number: 'Э06АТ0889', arrival_date: arrival2026 },
    cards: { e1: { engine_number: 'Э06АТ0889', arrival_date: arrival2026 } },
  };

  it('строка прошлого заезда: карточка заводится, текущая становится повторным заездом', async () => {
    const h = harness({
      sheets: [
        sheet(
          ['Номер двигателя', 'Дата прихода', 'Дата отгрузки', 'Вид двигателя'],
          [
            ['Э06АТ0889', '01.05.2024', '01.06.2024', 'ГОЗ'],
            ['Э06АТ0889', '01.03.2026', '', 'ГОЗ'],
          ],
        ),
      ],
      match: CURRENT_VISIT,
    });
    const report = await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });

    // Карточка ПРОШЛОГО заезда заведена — с его датами.
    expect(report.cardsCreated).toBe(1);
    const created = h.created[0]!;
    expect(created.engineNumber).toBe('Э06АТ0889');
    expect(created.fields.arrival_date).toBeTruthy();
    expect(created.fields.status_customer_sent_date).toBeTruthy();
    // У номера теперь несколько заездов — карточка идёт с флагом заездов
    // (иначе её не примет гейт номера, ни на клиенте, ни на сервере).
    expect(created.fields.repeat_arrival_flag).toBe(true);

    // Карточка ТЕКУЩЕГО заезда — повторная, со ссылкой на прошлый заезд.
    const repeat = h.writes.find((w) => w.engineId === 'e1');
    expect(repeat).toBeTruthy();
    expect(repeat!.fields.repeat_arrival_flag).toBe(true);
    expect(repeat!.fields.previous_arrival_id).toBe('new-1');

    // Отгрузка 2024 года в карточку текущего заезда НЕ попала.
    expect(
      h.writes.some((w) => w.engineId === 'e1' && 'status_customer_sent_date' in w.fields),
    ).toBe(false);
  });

  it('смешанная строка (приход 2026, отгрузка 2024): отгрузка уходит в карточку прошлого заезда', async () => {
    const h = harness({
      sheets: [
        sheet(
          ['Номер двигателя', 'Дата прихода', 'Дата отгрузки', 'Вид двигателя'],
          [['Э06АТ0889', '01.03.2026', '01.06.2024', 'ГОЗ']],
        ),
      ],
      match: CURRENT_VISIT,
    });
    const report = await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });

    // Карточка прошлого заезда заведена — с отгрузкой 2024 года.
    expect(report.cardsCreated).toBe(1);
    const created = h.created[0]!;
    expect(created.fields.status_customer_sent_date).toBeTruthy();
    // Прихода прошлого заезда в файле нет — он проставлен по дате отгрузки.
    expect(created.fields.arrival_date).toBeTruthy();

    // В карточку текущего заезда отгрузка 2024 года НЕ попала.
    expect(h.writes.some((w) => 'status_customer_sent_date' in w.fields)).toBe(false);

    // Текущий заезд — повторный, со ссылкой на прошлый.
    const repeat = h.writes.find((w) => w.engineId === 'e1');
    expect(repeat).toBeTruthy();
    expect(repeat!.fields.repeat_arrival_flag).toBe(true);
    expect(repeat!.fields.previous_arrival_id).toBe('new-1');
  });

  it('заезд новее карточки — карточку заводит оператор, а не модуль', async () => {
    const h = harness({
      sheets: [
        sheet(
          ['Номер двигателя', 'Дата прихода', 'Дата отгрузки', 'Вид двигателя'],
          [['Э06АТ0889', '01.03.2027', '01.06.2027', 'ГОЗ']],
        ),
      ],
      match: CURRENT_VISIT,
    });
    const report = await runEngineDataImport({ ports: h.ports, sources: [SOURCE], log: () => {} });

    // Модуль сам карточку НЕ заводит: такой заезд меняет «текущий».
    expect(report.cardsCreated).toBe(0);
    expect(h.created).toHaveLength(0);
    expect(report.questions.length).toBe(1);
    expect(report.questions[0]!.createCard).toBe(true);
    expect(report.questions[0]!.visitLink?.newCardIsEarlier).toBe(false);
  });
});
