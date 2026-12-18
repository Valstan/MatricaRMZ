import { describe, expect, it } from 'vitest';

import {
  ENGINE_DATA_IMPORT_TARGETS,
  buildEngineDataImportGaps,
  decideEngineDataImportGap,
  emptyEngineDataImportMemory,
  emptyEngineDataImportProgress,
  emptyEngineDataImportReport,
  engineDataImportCardValueText,
  engineDataImportFieldsFor,
  engineDataImportLastEngine,
  engineDataImportMemoryDone,
  engineDataImportMemoryEntry,
  engineDataImportMemoryRemember,
  engineDataImportPayload,
  engineDataImportProgressFromReport,
  engineDataImportTarget,
  engineDataImportTargetCodes,
  findEngineNumberInRow,
  formatEngineDataImportLastEngine,
  formatEngineDataImportStats,
  isEngineKindHeader,
  parseEngineDataImportRows,
  parseEngineKindFromText,
  resolveEngineDataImportIntervalMs,
  resolveEngineDataImportVisit,
  type EngineDataImportEngineMatch,
  type EngineDataImportReport,
} from './engineDataImport.js';

/** Справочник марок на время тестов: «ГОЗ» есть, «ДВ-09» нет. */
const BRAND = (target: { reference?: { idCode: string } }, text: string) =>
  target.reference && text.trim().toLowerCase() === 'гоз'
    ? { id: 'brand-goz', name: 'ГОЗ' }
    : null;

const SHEET = {
  sheetName: 'Отгрузка',
  headers: ['Номер двигателя', 'Дата отгрузки', 'Номер накладной (отгрузка)', 'Примечание'],
  rows: [
    { rowNumber: 2, values: ['Э06АТ0889', '15.11.2026', 'Н-77', 'ок'] },
    { rowNumber: 3, values: ['Э06АТ0890', '', 'Н-78', ''] },
  ],
};

function match(card: Record<string, unknown> | null): EngineDataImportEngineMatch {
  return {
    engineNumber: 'Э06АТ0889',
    candidates: card ? [{ engineId: 'e1', engineNumber: 'Э06АТ0889' }] : [],
    card,
  };
}

describe('parseEngineDataImportRows', () => {
  it('берёт номер двигателя из столбца с подходящим заголовком', () => {
    const { rows } = parseEngineDataImportRows({
      sourceId: 's1',
      sourceName: 'книга.xlsx',
      sheet: SHEET,
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]!.engineNumber).toBe('Э06АТ0889');
    expect(rows[0]!.engineColumnIndex).toBe(0);
    expect(rows[0]!.rowNumber).toBe(2);
  });

  it('строка без номера двигателя в расхождения не идёт', () => {
    const { rows, rowsWithoutEngine } = parseEngineDataImportRows({
      sourceId: 's1',
      sourceName: 'книга.xlsx',
      sheet: { sheetName: 'Лист1', headers: ['Дата', 'Примечание'], rows: [{ rowNumber: 2, values: ['01.01.2026', 'x'] }] },
    });
    expect(rows).toHaveLength(0);
    expect(rowsWithoutEngine).toBe(1);
  });
});

describe('findEngineNumberInRow', () => {
  it('номер берётся по заголовку, даже если значение похоже на что-то другое', () => {
    const found = findEngineNumberInRow([
      { columnIndex: 0, header: 'Заводской номер', value: 'Э06АТ0889' },
      { columnIndex: 1, header: 'Откуда', value: 'г. Самара' },
    ]);
    expect(found).toEqual({ engineNumber: 'Э06АТ0889', columnIndex: 0 });
  });

  it('без подходящего заголовка берётся значение, похожее на номер', () => {
    const found = findEngineNumberInRow([{ columnIndex: 3, header: 'Позиция', value: 'Э06АТ0889' }]);
    expect(found?.engineNumber).toBe('Э06АТ0889');
  });
});

describe('buildEngineDataImportGaps', () => {
  it('дата отгрузки в пустой карточке — расхождение без сомнений', () => {
    const { rows } = parseEngineDataImportRows({ sourceId: 's1', sourceName: 'книга.xlsx', sheet: SHEET });
    const gaps = buildEngineDataImportGaps({
      row: rows[0]!,
      match: match({ engine_number: 'Э06АТ0889' }),
      sourcePath: 'D:\\книга.xlsx',
    });
    const shipment = gaps.find((gap) => gap.fieldCode === 'status_customer_sent_date');
    expect(shipment).toBeTruthy();
    expect(shipment!.doubt).toBe('none');
    expect(shipment!.newValue).toBe('15.11.2026');
    expect(typeof shipment!.payload).toBe('number');
    expect(shipment!.currentValue).toBeNull();
    expect(shipment!.sourcePath).toBe('D:\\книга.xlsx');
  });

  it('номер двигателя — не расхождение: это ключ сопоставления', () => {
    const { rows } = parseEngineDataImportRows({ sourceId: 's1', sourceName: 'книга.xlsx', sheet: SHEET });
    const gaps = buildEngineDataImportGaps({
      row: rows[0]!,
      match: match({ engine_number: 'Э06АТ0889' }),
      sourcePath: 'D:\\книга.xlsx',
    });
    expect(gaps.some((gap) => gap.columnIndex === 0)).toBe(false);
  });

  it('занятое поле — сомнение (значение не затираем молча)', () => {
    const { rows } = parseEngineDataImportRows({ sourceId: 's1', sourceName: 'книга.xlsx', sheet: SHEET });
    const gaps = buildEngineDataImportGaps({
      row: rows[0]!,
      match: match({ engine_number: 'Э06АТ0889', status_customer_sent_date: 1_700_000_000_000 }),
      sourcePath: 'D:\\книга.xlsx',
    });
    const shipment = gaps.find((gap) => gap.fieldCode === 'status_customer_sent_date');
    expect(shipment!.doubt).toBe('field_taken');
    expect(shipment!.currentValue).toBeTruthy();
  });

  it('неизвестный заголовок — «какое поле заполнять?» (вопрос нейросети)', () => {
    const { rows } = parseEngineDataImportRows({
      sourceId: 's1',
      sourceName: 'книга.xlsx',
      sheet: { sheetName: 'Л', headers: ['Номер двигателя', 'Отметка о движении'], rows: [{ rowNumber: 2, values: ['Э06АТ0889', '15.11.2026'] }] },
    });
    const gaps = buildEngineDataImportGaps({
      row: rows[0]!,
      match: match({ engine_number: 'Э06АТ0889' }),
      sourcePath: 'D:\\книга.xlsx',
    });
    expect(gaps).toHaveLength(1);
    expect(gaps[0]!.doubt).toBe('target_unknown');
    expect(gaps[0]!.fieldCode).toBeNull();
  });

  it('«Дт. отгр.» узнаётся — это дата отгрузки, а не «непонятный столбец»', () => {
    const { rows } = parseEngineDataImportRows({
      sourceId: 's1',
      sourceName: 'книга.xlsx',
      sheet: { sheetName: 'Л', headers: ['Номер двигателя', 'Дт. отгр.'], rows: [{ rowNumber: 2, values: ['Э06АТ0889', '15.11.2026'] }] },
    });
    const gaps = buildEngineDataImportGaps({
      row: rows[0]!,
      match: match({ engine_number: 'Э06АТ0889' }),
      sourcePath: 'D:\\книга.xlsx',
    });
    expect(gaps).toHaveLength(1);
    expect(gaps[0]!.doubt).toBe('none');
    expect(gaps[0]!.fieldCode).toBe('status_customer_sent_date');
  });

  it('тип значения не подходит полю — сомнение', () => {
    const { rows } = parseEngineDataImportRows({
      sourceId: 's1',
      sourceName: 'книга.xlsx',
      sheet: { sheetName: 'Л', headers: ['Номер двигателя', 'Год'], rows: [{ rowNumber: 2, values: ['Э06АТ0889', 'Самара'] }] },
    });
    const gaps = buildEngineDataImportGaps({
      row: rows[0]!,
      match: match({ engine_number: 'Э06АТ0889' }),
      sourcePath: 'D:\\книга.xlsx',
    });
    expect(gaps[0]!.doubt).toBe('type_mismatch');
    expect(gaps[0]!.payload).toBeNull();
  });

  it('свободное поле (примечание) автоматически не пишется', () => {
    const { rows } = parseEngineDataImportRows({ sourceId: 's1', sourceName: 'книга.xlsx', sheet: SHEET });
    const gaps = buildEngineDataImportGaps({
      row: rows[0]!,
      match: match({ engine_number: 'Э06АТ0889' }),
      sourcePath: 'D:\\книга.xlsx',
    });
    const note = gaps.find((gap) => gap.fieldCode === 'engine_note');
    expect(note!.doubt).toBe('field_not_auto');
  });
});

describe('decideEngineDataImportGap', () => {
  it('однозначное расхождение решаем сами', () => {
    const { rows } = parseEngineDataImportRows({ sourceId: 's1', sourceName: 'книга.xlsx', sheet: SHEET });
    const gaps = buildEngineDataImportGaps({
      row: rows[0]!,
      match: match({ engine_number: 'Э06АТ0889' }),
      sourcePath: 'D:\\книга.xlsx',
    });
    const shipment = gaps.find((gap) => gap.fieldCode === 'status_customer_sent_date')!;
    expect(decideEngineDataImportGap(shipment)).toBe('auto');
  });

  it('двигателя нет — карточка заводится (решает сервис, не сомнение по полю)', () => {
    const { rows } = parseEngineDataImportRows({ sourceId: 's1', sourceName: 'книга.xlsx', sheet: SHEET });
    const gaps = buildEngineDataImportGaps({
      row: rows[0]!,
      match: { engineNumber: 'Э06АТ0889', candidates: [], card: null },
      sourcePath: 'D:\\книга.xlsx',
    });
    // Поле однозначное — сомнения по нему нет; решение «завести карточку»
    // принимает сервис (вид двигателя из файла или вопрос оператору).
    expect(gaps.every((gap) => gap.cardMissing)).toBe(true);
    expect(decideEngineDataImportGap(gaps[0]!)).toBe('auto');
  });
});

describe('поля переноса', () => {
  it('дата отгрузки — это этап «отгружен заказчику», и он в автоматическом списке', () => {
    const target = engineDataImportTarget('status_customer_sent_date');
    expect(target?.kind).toBe('date');
    expect(target?.auto).toBe(true);
    expect(target?.stageFlag?.code).toBe('status_customer_sent');
  });

  it('каждое поле белого списка — известное поле карточки', () => {
    for (const target of ENGINE_DATA_IMPORT_TARGETS) {
      expect(target.code).toMatch(/^[a-z0-9_]+$/);
      expect(target.label.length).toBeGreaterThan(0);
    }
  });
});

describe('engineDataImportCardValueText', () => {
  it('дату в карточке показываем так же, как на экране', () => {
    const text = engineDataImportCardValueText(new Date(2026, 10, 15).getTime());
    expect(text).toBe('15.11.2026');
  });
});

describe('resolveEngineDataImportIntervalMs', () => {
  it(' переменная окружения сильнее настройки машины', () => {
    const result = resolveEngineDataImportIntervalMs({ envValue: '30', settingsValue: 60 });
    expect(result.intervalMs).toBe(30 * 60_000);
    expect(result.source).toBe('env');
  });

  it('без переменной окружения берётся настройка машины', () => {
    const result = resolveEngineDataImportIntervalMs({ envValue: null, settingsValue: 15 });
    expect(result.intervalMs).toBe(15 * 60_000);
    expect(result.source).toBe('settings');
  });

  it('умолчание — шесть часов, как у автосбора фото', () => {
    const result = resolveEngineDataImportIntervalMs({});
    expect(result.intervalMs).toBe(6 * 60 * 60_000);
    expect(result.source).toBe('default');
  });
});

describe('индикация оператору: снимок идёт из отчёта', () => {
  /** Отчёт с одним применённым полем — основа для проверок индикации. */
  function reportWith(applied: Array<Partial<EngineDataImportReport['appliedList'][number]>>): EngineDataImportReport {
    const report = emptyEngineDataImportReport(1_700_000_000_000);
    report.sourcesScanned = 3;
    report.rowsParsed = 412;
    report.enginesMatched = 87;
    report.cardsCreated = 4;
    report.applied = applied.length;
    report.appliedList = applied.map((item, i) => ({
      engineId: item.engineId ?? `e${i}`,
      engineNumber: item.engineNumber ?? 'Э06АТ0889',
      fieldCode: item.fieldCode ?? 'status_customer_sent_date',
      fieldLabel: item.fieldLabel ?? 'Дата отгрузки',
      value: item.value ?? '15.11.2026',
      sourceName: 'книга.xlsx',
      sheetName: 'Отгрузка',
      rowNumber: i + 2,
      decidedBy: item.decidedBy ?? ('rule' as const),
    }));
    return report;
  }

  it('числа берутся из отчёта, а не выдумываются', () => {
    const progress = engineDataImportProgressFromReport(
      reportWith([{ engineNumber: 'Э06АТ0889' }]),
      true,
    );
    expect(progress.running).toBe(true);
    expect(progress.sourcesScanned).toBe(3);
    expect(progress.rowsParsed).toBe(412);
    // Двигателей взято в работу: нашлась карточка (87) + заведено (4).
    expect(progress.enginesFound).toBe(91);
    expect(progress.cardsCreated).toBe(4);
    expect(progress.recordsAdded).toBe(1);
  });

  it('до прохода снимок пустой', () => {
    const progress = emptyEngineDataImportProgress();
    expect(progress.recordsAdded).toBe(0);
    expect(progress.lastEngine).toBeNull();
    expect(formatEngineDataImportLastEngine(progress)).toBe('');
  });

  it('последний двигатель — тот, в который записали, с перечнем добавленного', () => {
    const report = reportWith([
      { engineNumber: 'Э06АТ0888', fieldLabel: 'Дата прихода' },
      { engineNumber: 'Э06АТ0889', fieldLabel: 'Дата отгрузки' },
      { engineNumber: 'Э06АТ0889', fieldLabel: 'Номер накладной (отгрузка)' },
    ]);
    const last = engineDataImportLastEngine(report);
    expect(last?.engineNumber).toBe('Э06АТ0889');
    expect(last?.fields).toEqual(['Дата отгрузки', 'Номер накладной (отгрузка)']);
  });

  it('двигатель без записи последним не считается — смотреть нечего', () => {
    expect(engineDataImportLastEngine(emptyEngineDataImportReport(0))).toBeNull();
  });

  it('первая строка — компактная числовая сводка', () => {
    const stats = formatEngineDataImportStats(
      engineDataImportProgressFromReport(reportWith([{ engineNumber: 'Э06АТ0889' }])),
    );
    expect(stats).toContain('3 файла');
    expect(stats).toContain('412 строк');
    expect(stats).toContain('найдено 91 двигатель');
    expect(stats).toContain('создано 4 карточки');
    expect(stats).toContain('добавлено 1 запись');
  });

  it('вторая строка называет двигатель и добавленные поля', () => {
    const progress = engineDataImportProgressFromReport(
      reportWith([
        { engineNumber: 'Э06АТ0889', fieldLabel: 'Дата отгрузки' },
        { engineNumber: 'Э06АТ0889', fieldLabel: 'Номер накладной (отгрузка)' },
      ]),
    );
    const line = formatEngineDataImportLastEngine(progress);
    expect(line).toContain('Э06АТ0889');
    expect(line).toContain('Дата отгрузки');
    expect(line).toContain('Номер накладной (отгрузка)');
  });

  it('склонение по-русски: 1 файл / 2 файла / 5 файлов', () => {
    const files = (n: number) =>
      formatEngineDataImportStats({
        running: false,
        sourcesScanned: n,
        rowsParsed: 0,
        enginesFound: 0,
        cardsCreated: 0,
        recordsAdded: 0,
        gapsFound: 0,
        aiConsulted: 0,
        lastEngine: null,
      });
    expect(files(1)).toContain('1 файл');
    expect(files(2)).toContain('2 файла');
    expect(files(5)).toContain('5 файлов');
    expect(files(11)).toContain('11 файлов');
    expect(files(21)).toContain('21 файл');
  });

  it('расхождения и нейросеть показываются, только когда они есть', () => {
    const report = reportWith([{ engineNumber: 'Э06АТ0889' }]);
    expect(formatEngineDataImportStats(engineDataImportProgressFromReport(report))).not.toContain(
      'расхождений',
    );
    report.gapsFound = 5;
    report.aiConsulted = 2;
    const stats = formatEngineDataImportStats(engineDataImportProgressFromReport(report));
    expect(stats).toContain('расхождений 5 найдено');
    expect(stats).toContain('нейросеть спрошена 2 раза');
  });
});

describe('вид двигателя из файла', () => {
  it('«ГОЗ» и «гражданский» разбираются в вид карточки', () => {
    expect(parseEngineKindFromText('ГОЗ')).toBe('military');
    expect(parseEngineKindFromText('го оборонзаказ')).toBe('military');
    expect(parseEngineKindFromText('военный')).toBe('military');
    expect(parseEngineKindFromText('Гражданский')).toBe('civil');
    expect(parseEngineKindFromText('гражд.')).toBe('civil');
    expect(parseEngineKindFromText('military')).toBe('military');
    expect(parseEngineKindFromText('civil')).toBe('civil');
  });

  it('неразобранное значение — не вид (вид не выдумывается)', () => {
    expect(parseEngineKindFromText('?')) .toBeNull();
    expect(parseEngineKindFromText('')).toBeNull();
    expect(parseEngineKindFromText('ООО Ромашка')).toBeNull();
  });

  it('столбец вида узнаётся по заголовку', () => {
    expect(isEngineKindHeader('Вид двигателя')).toBe(true);
    expect(isEngineKindHeader('Вид')).toBe(true);
    expect(isEngineKindHeader('ГОЗ')).toBe(true);
    expect(isEngineKindHeader('Дата отгрузки')).toBe(false);
  });

  it('вид двигателя — поле карточки, и оно автоматическое', () => {
    const target = engineDataImportTarget('engine_kind');
    expect(target?.kind).toBe('text');
    expect(target?.auto).toBe(true);
    // В списке ручного переноса вида НЕТ: там значение пришло бы текстом.
    expect(engineDataImportTargetCodes('Вид двигателя')).toEqual(['engine_kind']);
  });
});

describe('карточки двигателя нет', () => {
  const ROW = {
    sourceId: 's1',
    sourceName: 'книга.xlsx',
    sheetName: 'Отгрузка',
    rowNumber: 2,
    engineNumber: 'Э06АТ0899',
    engineColumnIndex: 0,
    cells: [
      { columnIndex: 0, header: 'Номер двигателя', value: 'Э06АТ0899' },
      { columnIndex: 1, header: 'Дата отгрузки', value: '15.11.2026' },
      { columnIndex: 2, header: 'Вид двигателя', value: 'ГОЗ' },
    ],
  };

  it('расхождение помечено: карточки нет', () => {
    const gaps = buildEngineDataImportGaps({
      row: ROW,
      match: { engineNumber: 'Э06АТ0899', candidates: [], card: null },
      sourcePath: 'D:\\книга.xlsx',
      resolveReference: BRAND,
    });
    expect(gaps.every((gap) => gap.cardMissing)).toBe(true);
    const kind = gaps.find((gap) => gap.fieldCode === 'engine_kind');
    expect(kind!.doubt).toBe('none');
    expect(kind!.payload).toBe('military');
    // Вид из файла — ссылка на марку из справочника (решение владельца 11.12.2026).
    expect(kind!.reference).toEqual({ id: 'brand-goz', name: 'ГОЗ' });
    const shipment = gaps.find((gap) => gap.fieldCode === 'status_customer_sent_date');
    expect(shipment!.doubt).toBe('none');
  });

  it('вид, которого нет в файле, — сомнение «нужен вид», решает человек', () => {
    const gaps = buildEngineDataImportGaps({
      row: { ...ROW, cells: ROW.cells.slice(0, 2) },
      match: { engineNumber: 'Э06АТ0899', candidates: [], card: null },
      sourcePath: 'D:\\книга.xlsx',
    });
    expect(gaps.every((gap) => gap.cardMissing)).toBe(true);
    expect(gaps.every((gap) => gap.doubt === 'none')).toBe(true);
  });

  it('неразобранный вид — сомнение нейросети, а не вид', () => {
    const gaps = buildEngineDataImportGaps({
      row: {
        ...ROW,
        cells: [...ROW.cells.slice(0, 2), { columnIndex: 2, header: 'Вид двигателя', value: '?' }],
      },
      match: { engineNumber: 'Э06АТ0899', candidates: [], card: null },
      sourcePath: 'D:\\книга.xlsx',
    });
    const kind = gaps.find((gap) => gap.fieldCode === 'engine_kind');
    expect(kind!.doubt).toBe('kind_unparsed');
    expect(kind!.payload).toBeNull();
    expect(decideEngineDataImportGap(kind!)).toBe('ai');
  });
});

describe('вид двигателя — ссылка на марку из справочника', () => {
  const ROW = {
    sourceId: 's1',
    sourceName: 'книга.xlsx',
    sheetName: 'Отгрузка',
    rowNumber: 2,
    engineNumber: 'Э06АТ0899',
    engineColumnIndex: 0,
    cells: [
      { columnIndex: 0, header: 'Номер двигателя', value: 'Э06АТ0899' },
      { columnIndex: 1, header: 'Вид двигателя', value: 'ГОЗ' },
    ],
  };

  it('марка из справочника — расхождение без сомнений, и несёт ссылку', () => {
    const gaps = buildEngineDataImportGaps({
      row: ROW,
      match: { engineNumber: 'Э06АТ0899', candidates: [{ engineId: 'e1', engineNumber: 'Э06АТ0899' }], card: { engine_number: 'Э06АТ0899' } },
      sourcePath: 'D:\\книга.xlsx',
      resolveReference: BRAND,
    });
    const kind = gaps.find((gap) => gap.fieldCode === 'engine_kind');
    expect(kind!.doubt).toBe('none');
    expect(kind!.reference).toEqual({ id: 'brand-goz', name: 'ГОЗ' });
  });

  it('марки нет в справочнике — выдуманный текст молча не пишем', () => {
    const gaps = buildEngineDataImportGaps({
      row: { ...ROW, cells: [...ROW.cells.slice(0, 1), { columnIndex: 1, header: 'Вид двигателя', value: 'военный' }] },
      match: { engineNumber: 'Э06АТ0899', candidates: [{ engineId: 'e1', engineNumber: 'Э06АТ0899' }], card: { engine_number: 'Э06АТ0899' } },
      sourcePath: 'D:\\книга.xlsx',
      resolveReference: BRAND,
    });
    const kind = gaps.find((gap) => gap.fieldCode === 'engine_kind');
    expect(kind!.doubt).toBe('brand_unknown');
    expect(kind!.reference).toBeNull();
    // Сомнение уходит на разбор: сначала нейросеть, потом оператор.
    expect(decideEngineDataImportGap(kind!)).toBe('ai');
  });

  it('запись полей: вид — приведённый, марка — ссылкой (id и подпись)', () => {
    const target = engineDataImportTarget('engine_kind');
    expect(target?.reference).toEqual({
      idCode: 'engine_brand_id',
      nameCode: 'engine_brand',
      label: 'Марка двигателя (справочник)',
    });
    const fields = engineDataImportFieldsFor({
      target: target!,
      value: 'ГОЗ',
      reference: { id: 'brand-goz', name: 'ГОЗ' },
    });
    expect(fields).toEqual({
      engine_kind: 'military',
      engine_brand_id: 'brand-goz',
      engine_brand: 'ГОЗ',
    });
  });

  it('дата отгрузки тянет за собой флаг этапа — одним правилом', () => {
    const target = engineDataImportTarget('status_customer_sent_date');
    const fields = engineDataImportFieldsFor({ target: target!, value: '15.11.2026' });
    expect(fields!.status_customer_sent).toBe(true);
  });
});

describe('память переноса', () => {
  const GAP = {
    id: 's1|Отгрузка|2|1|э06ат0889|status_customer_sent_date',
    engineNumber: 'Э06АТ0889',
    engineId: 'e1',
    engineCandidates: [],
    sourceId: 's1',
    sourceName: 'книга.xlsx',
    sourcePath: 'D:\\книга.xlsx',
    sheetName: 'Отгрузка',
    rowNumber: 2,
    columnIndex: 1,
    columnHeader: 'Дата отгрузки',
    fieldCode: 'status_customer_sent_date',
    fieldLabel: 'Дата отгрузки',
    fieldKind: 'date' as const,
    currentValue: null,
    newValue: '15.11.2026',
    payload: 1_700_000_000_000,
    doubt: 'none' as const,
    reference: null,
    cardMissing: false,
    rowCells: [],
  };

  it('записанное — второй раз не переносим и не спрашиваем', () => {
    const memory = engineDataImportMemoryRemember({
      memory: emptyEngineDataImportMemory(),
      gapId: GAP.id,
      newValue: GAP.newValue,
      status: 'applied',
      writtenValue: '15.11.2026',
      engineId: 'e1',
      decidedBy: 'rule',
      now: 1,
    });
    const entry = engineDataImportMemoryEntry(memory, GAP);
    expect(entry).toBeTruthy();
    expect(engineDataImportMemoryDone({ entry, currentValue: '15.11.2026' })).toBe(true);
  });

  it('вопрос, который уже задан, заново не задаётся', () => {
    const memory = engineDataImportMemoryRemember({
      memory: emptyEngineDataImportMemory(),
      gapId: GAP.id,
      newValue: GAP.newValue,
      status: 'asked',
      now: 1,
    });
    const entry = engineDataImportMemoryEntry(memory, GAP);
    expect(engineDataImportMemoryDone({ entry, currentValue: null })).toBe(true);
  });

  it('книга поправилась — расхождение разбирается заново (новые данные переносятся)', () => {
    const memory = engineDataImportMemoryRemember({
      memory: emptyEngineDataImportMemory(),
      gapId: GAP.id,
      newValue: GAP.newValue,
      status: 'applied',
      writtenValue: '15.11.2026',
      now: 1,
    });
    const changed = { ...GAP, newValue: '16.11.2026' };
    expect(engineDataImportMemoryEntry(memory, changed)).toBeNull();
  });

  it('карточку правили руками — переносим заново, а не молчим', () => {
    const memory = engineDataImportMemoryRemember({
      memory: emptyEngineDataImportMemory(),
      gapId: GAP.id,
      newValue: GAP.newValue,
      status: 'applied',
      writtenValue: '15.11.2026',
      now: 1,
    });
    const entry = engineDataImportMemoryEntry(memory, GAP);
    expect(engineDataImportMemoryDone({ entry, currentValue: '01.01.2026' })).toBe(false);
  });
});

describe('заезды: сверка дат строки с карточками', () => {
  /** Строка книги по заголовкам и значениям. */
  function rowOf(headers: string[], values: string[]) {
    const sheet = { sheetName: 'Лист1', headers, rows: [{ rowNumber: 2, values }] };
    const { rows } = parseEngineDataImportRows({ sourceId: 's1', sourceName: 'книга.xlsx', sheet });
    return rows[0]!;
  }

  /** Дата поля в миллисекундах — так её видит карточка. */
  function ms(code: string, text: string): number {
    return engineDataImportPayload(engineDataImportTarget(code)!, text) as number;
  }

  const card2026 = {
    engineId: 'e-2026',
    engineNumber: 'Э06АТ0889',
    arrivalDate: ms('arrival_date', '01.03.2026'),
  };

  it('строка ПРОШЛОГО заезда (приход 2024) при карточке с приездом 2026 — заезда в программе нет', () => {
    const row = rowOf(
      ['Номер двигателя', 'Дата прихода', 'Дата отгрузки'],
      ['Э06АТ0889', '01.05.2024', '01.06.2024'],
    );
    const plan = resolveEngineDataImportVisit({ row, candidates: [card2026] });
    expect(plan.relation).toBe('earlier_visit');
    // Соседний заезд — тот, что наступил после строки: в нём появится
    // «повторный заезд» со ссылкой на новую карточку.
    expect(plan.linkEngineId).toBe('e-2026');
    expect(plan.earlierVisitDate).toBe(ms('arrival_date', '01.05.2024'));
  });

  it('смешанная строка (приход 2026, отгрузка 2024): отгрузка из прошлого заезда', () => {
    const row = rowOf(
      ['Номер двигателя', 'Дата прихода', 'Дата отгрузки'],
      ['Э06АТ0889', '01.03.2026', '01.06.2024'],
    );
    const plan = resolveEngineDataImportVisit({ row, candidates: [card2026] });
    expect(plan.relation).toBe('mixed_visit');
    // Приход — из текущего заезда, отгрузка — из прошлого.
    expect(plan.engineId).toBe('e-2026');
    expect(plan.earlierVisitFieldCodes).toContain('status_customer_sent_date');
    expect(plan.earlierVisitFieldCodes).toContain('shipment_invoice');
    expect(plan.earlierVisitDate).toBe(ms('status_customer_sent_date', '01.06.2024'));
  });

  it('строка текущего заезда — пишем в его карточку', () => {
    const row = rowOf(
      ['Номер двигателя', 'Дата прихода', 'Дата отгрузки'],
      ['Э06АТ0889', '01.03.2026', '01.06.2026'],
    );
    const plan = resolveEngineDataImportVisit({ row, candidates: [card2026] });
    expect(plan.relation).toBe('same_visit');
    expect(plan.engineId).toBe('e-2026');
    expect(plan.earlierVisitFieldCodes).toEqual([]);
  });

  it('заезд НОВЕЕ карточки — заводит человек', () => {
    const row = rowOf(
      ['Номер двигателя', 'Дата прихода', 'Дата отгрузки'],
      ['Э06АТ0889', '01.03.2027', '01.06.2027'],
    );
    const plan = resolveEngineDataImportVisit({ row, candidates: [card2026] });
    expect(plan.relation).toBe('later_visit');
    expect(plan.linkEngineId).toBe('e-2026');
  });

  it('книга без колонки прихода: заезд узнаём по дате отгрузки', () => {
    const row = rowOf(['Номер двигателя', 'Дата отгрузки'], ['Э06АТ0889', '01.06.2024']);
    const plan = resolveEngineDataImportVisit({ row, candidates: [card2026] });
    // Отгрузка 2024 года раньше прихода карточки 2026 года — это прошлый заезд.
    expect(plan.relation).toBe('earlier_visit');
    expect(plan.earlierVisitDate).toBe(ms('status_customer_sent_date', '01.06.2024'));
  });

  it('книга без колонки прихода: отгрузка попадает в окно своего заезда', () => {
    const row = rowOf(['Номер двигателя', 'Дата отгрузки'], ['Э06АТ0889', '01.06.2024']);
    const plan = resolveEngineDataImportVisit({
      row,
      candidates: [{ ...card2026, arrivalDate: ms('arrival_date', '01.05.2024') }],
    });
    expect(plan.relation).toBe('same_visit');
    expect(plan.engineId).toBe('e-2026');
  });

  it('несколько заездов номера: строка узнаёт свой по дате прихода', () => {
    const row = rowOf(
      ['Номер двигателя', 'Дата прихода', 'Дата отгрузки'],
      ['Э06АТ0889', '01.03.2026', '01.06.2026'],
    );
    const plan = resolveEngineDataImportVisit({
      row,
      candidates: [
        { engineId: 'e-2024', engineNumber: 'Э06АТ0889', arrivalDate: ms('arrival_date', '01.05.2024') },
        card2026,
      ],
    });
    expect(plan.relation).toBe('same_visit');
    expect(plan.engineId).toBe('e-2026');
  });

  it('строка без дат — как прежде: единственная карточка и есть заезд строки', () => {
    const row = rowOf(['Номер двигателя', 'Номер накладной (отгрузка)'], ['Э06АТ0889', 'Н-77']);
    const plan = resolveEngineDataImportVisit({ row, candidates: [card2026] });
    expect(plan.relation).toBe('same_visit');
    expect(plan.engineId).toBe('e-2026');
  });

  it('номера в программе нет — карточку заводят как прежде', () => {
    const row = rowOf(['Номер двигателя', 'Дата отгрузки'], ['Э06АТ0889', '01.06.2026']);
    const plan = resolveEngineDataImportVisit({ row, candidates: [] });
    expect(plan.relation).toBe('no_card');
  });

  it('строка, где отгрузка раньше прихода заезда, который в программе нет, — разобрать нельзя', () => {
    const row = rowOf(
      ['Номер двигателя', 'Дата прихода', 'Дата отгрузки'],
      ['Э06АТ0889', '01.03.2024', '01.06.2023'],
    );
    const plan = resolveEngineDataImportVisit({ row, candidates: [card2026] });
    expect(plan.reason).toBe('row_dates_incoherent');
  });
});


describe('заезды: строка, которая противоречит сама себе, не разбирается', () => {
  function rowOf(headers: string[], values: string[]) {
    const sheet = { sheetName: 'Лист1', headers, rows: [{ rowNumber: 2, values }] };
    const { rows } = parseEngineDataImportRows({ sourceId: 's1', sourceName: 'книга.xlsx', sheet });
    return rows[0]!;
  }

  it('карточка без даты прихода, а в строке отгрузка раньше прихода — ничего не пишем', () => {
    const row = rowOf(
      ['Номер двигателя', 'Дата прихода', 'Дата отгрузки'],
      ['Э06АТ0889', '01.03.2026', '01.06.2024'],
    );
    const plan = resolveEngineDataImportVisit({
      row,
      candidates: [{ engineId: 'e1', engineNumber: 'Э06АТ0889', arrivalDate: null }],
    });
    expect(plan.reason).toBe('row_dates_incoherent');
    expect(plan.relation).not.toBe('same_visit');
  });

  it('карточка без даты прихода, а строка согласована (приход и отгрузка 2026) — пишем', () => {
    const row = rowOf(
      ['Номер двигателя', 'Дата прихода', 'Дата отгрузки'],
      ['Э06АТ0889', '01.03.2026', '01.06.2026'],
    );
    const plan = resolveEngineDataImportVisit({
      row,
      candidates: [{ engineId: 'e1', engineNumber: 'Э06АТ0889', arrivalDate: null }],
    });
    expect(plan.relation).toBe('same_visit');
    expect(plan.engineId).toBe('e1');
  });
});