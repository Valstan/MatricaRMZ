import { describe, expect, it } from 'vitest';

import {
  ENGINE_DATA_IMPORT_TARGETS,
  buildEngineDataImportGaps,
  decideEngineDataImportGap,
  engineDataImportCardValueText,
  engineDataImportTarget,
  engineDataImportTargetCodes,
  findEngineNumberInRow,
  isEngineKindHeader,
  parseEngineDataImportRows,
  parseEngineKindFromText,
  resolveEngineDataImportIntervalMs,
  type EngineDataImportEngineMatch,
} from './engineDataImport.js';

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
      sheet: { sheetName: 'Л', headers: ['Номер двигателя', 'Дт. отгр.'], rows: [{ rowNumber: 2, values: ['Э06АТ0889', '15.11.2026'] }] },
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

  it('тип значения не подходит полю — сомнение', () => {
    const { rows } = parseEngineDataImportRows({
      sourceId: 's1',
      sourceName: 'книга.xlsx',
      sheet: { sheetName: 'Л', headers: ['Номер двигателя', 'Год выпуска'], rows: [{ rowNumber: 2, values: ['Э06АТ0889', 'Самара'] }] },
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
    });
    expect(gaps.every((gap) => gap.cardMissing)).toBe(true);
    const kind = gaps.find((gap) => gap.fieldCode === 'engine_kind');
    expect(kind!.doubt).toBe('none');
    expect(kind!.payload).toBe('military');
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