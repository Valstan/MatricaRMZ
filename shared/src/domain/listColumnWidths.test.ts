import { describe, expect, it } from 'vitest';

import {
  LIST_COLUMN_HARD_MIN_CH,
  LIST_COLUMN_MIN_CH,
  LIST_COLUMN_NUMERIC_MAX_CH,
  fitColumnWidthsToWidth,
  isNumericText,
  naturalColumnWidth,
  screenColumnBounds,
  type ListColumnWidthCandidate,
} from './listColumnWidths.js';

/**
 * Ширина колонок списка — по содержимому (владелец 09.12.2026). Проверяем чистое
 * ядро: ширина считается по данным, важные колонки получают больше места, сумма
 * ширин не превышает ширину контейнера, длинный номер сжимается.
 */
function cand(index: number, kind: keyof typeof LIST_COLUMN_MIN_CH, content: number, numeric = false): ListColumnWidthCandidate {
  const bounds = screenColumnBounds(kind, numeric);
  return {
    index,
    natural: content,
    min: bounds.min,
    max: bounds.max,
    eagerness: bounds.eagerness,
    surplusPriority: bounds.surplusPriority,
  };
}

describe('границы колонки по виду данных', () => {
  it('длинный заголовок не влияет на ширину — решает содержимое', () => {
    // Колонка с двумя символами в данных остаётся узкой: длина подписи в шапке
    // («Сумма контракта (контракт плюс ДС)») в расчёт не входит.
    const narrow = naturalColumnWidth(cand(1, 'name', 3));
    const wide = naturalColumnWidth(cand(2, 'name', 30));
    expect(narrow).toBeLessThan(wide);
    expect(narrow).toBe(LIST_COLUMN_MIN_CH.name);
  });

  it('минимум держится: значение не схлопывается в ниточку', () => {
    expect(naturalColumnWidth(cand(1, 'num', 1))).toBe(LIST_COLUMN_MIN_CH.num);
    expect(naturalColumnWidth(cand(2, 'date', 2))).toBe(LIST_COLUMN_MIN_CH.date);
  });

  it('максимум держится: одна колонка не забирает всё место', () => {
    const wide = naturalColumnWidth(cand(1, 'name', 500));
    expect(wide).toBeLessThan(500);
    expect(wide).toBeGreaterThanOrEqual(LIST_COLUMN_MIN_CH.name);
  });

  it('длинное наименование и описание получают места больше прежних 44/30ch (29.12.2026)', () => {
    expect(naturalColumnWidth(cand(1, 'name', 80))).toBeGreaterThan(44);
    expect(naturalColumnWidth(cand(2, 'text', 60))).toBeGreaterThan(30);
  });

  it('длинный номер контракта упирается в потолок цифровой колонки', () => {
    const numeric = naturalColumnWidth(cand(1, 'name', 60, true));
    expect(numeric).toBe(LIST_COLUMN_NUMERIC_MAX_CH);
  });
});

describe('цифровой текст', () => {
  it('номер контракта и сумма — цифровые', () => {
    expect(isNumericText('2325187913551442245231239/27')).toBe(true);
    expect(isNumericText('125 000,00')).toBe(true);
  });

  it('наименование — не цифровое', () => {
    expect(isNumericText('ООО Ромашка')).toBe(false);
    expect(isNumericText('')).toBe(false);
  });
});

describe('раздача ширин по ширине контейнера', () => {
  it('сумма ширин не превышает ширину контейнера — горизонтальной прокрутки нет', () => {
    const plan = fitColumnWidthsToWidth(
      [cand(1, 'name', 40), cand(2, 'name', 34), cand(3, 'date', 11), cand(4, 'num', 8), cand(5, 'text', 30)],
      100,
    );
    expect(plan.total).toBeLessThanOrEqual(100);
    expect(plan.overflow).toBe(false);
  });

  it('наименование получает больше места, чем техническая колонка', () => {
    const plan = fitColumnWidthsToWidth([cand(1, 'name', 40), cand(2, 'num', 14)], 50);
    expect(plan.widths[1]).toBeGreaterThan(plan.widths[2]!);
  });

  it('при нехватке места сжимается в первую очередь цифровая колонка', () => {
    const plan = fitColumnWidthsToWidth([cand(1, 'name', 40), cand(2, 'name', 20, true)], 40);
    // Наименование держит больше, чем длинный номер.
    expect(plan.widths[1]!).toBeGreaterThan(plan.widths[2]!);
    expect(plan.total).toBeLessThanOrEqual(40);
  });

  it('свободное место достаётся наименованию', () => {
    const plan = fitColumnWidthsToWidth([cand(1, 'name', 20), cand(2, 'date', 10)], 90);
    expect(plan.widths[1]!).toBeGreaterThan(20);
    expect(plan.total).toBeLessThanOrEqual(90);
  });

  it('не влезает даже по минимумам — переполнение помечено честно, минимум не нарушен', () => {
    const many: ListColumnWidthCandidate[] = [];
    for (let i = 1; i <= 12; i += 1) many.push(cand(i, 'name', 40));
    const plan = fitColumnWidthsToWidth(many, 30);
    expect(plan.overflow).toBe(true);
    // Минимумы ужаты пропорционально, но не ниже жёсткого пола: колонка не «полоска».
    for (const w of Object.values(plan.widths)) {
      expect(w).toBeGreaterThanOrEqual(LIST_COLUMN_HARD_MIN_CH);
    }
  });

  it('узкое окно при многих колонках: список всё равно помещается в ширину', () => {
    // 16 колонок в окне 129ch: по минимумам (160ch) не влезает, и без ужимания
    // минимумов список уехал бы вбок (жалоба владельца 09.12.2026). Ужим минимумов —
    // опция экрана (`scaleMinimums`).
    const many: ListColumnWidthCandidate[] = [];
    for (let i = 1; i <= 16; i += 1) many.push(cand(i, 'name', 10));
    const plan = fitColumnWidthsToWidth(many, 129, { scaleMinimums: true });
    expect(plan.overflow).toBe(false);
    expect(plan.total).toBeLessThanOrEqual(129);
    for (const w of Object.values(plan.widths)) {
      expect(w).toBeGreaterThanOrEqual(LIST_COLUMN_HARD_MIN_CH);
    }
  });

  it('без ужима минимумов правило честно помечает переполнение — так печать называет урезанные колонки', () => {
    const many: ListColumnWidthCandidate[] = [];
    for (let i = 1; i <= 16; i += 1) many.push(cand(i, 'name', 10));
    const plan = fitColumnWidthsToWidth(many, 129);
    expect(plan.overflow).toBe(true);
    // Минимумы не нарушены: колонка не схлопнулась в ниточку.
    for (const w of Object.values(plan.widths)) {
      expect(w).toBeGreaterThanOrEqual(LIST_COLUMN_MIN_CH.name);
    }
  });

  it('колонка с большим минимумом (кнопка в ячейке) одна не выталкивает список за край', () => {
    const cols: ListColumnWidthCandidate[] = [];
    for (let i = 1; i <= 16; i += 1) {
      const c = cand(i, 'name', i === 1 ? 22 : 10);
      cols.push(i === 1 ? { ...c, min: 22 } : c);
    }
    const plan = fitColumnWidthsToWidth(cols, 129, { scaleMinimums: true });
    expect(plan.overflow).toBe(false);
    expect(plan.total).toBeLessThanOrEqual(129);
    // Колонка с кнопкой остаётся заметно шире соседних — её минимум выше.
    expect(plan.widths[1]!).toBeGreaterThan(plan.widths[2]!);
  });

  it('ширина контейнера неизвестна — план ничего не режет', () => {
    const plan = fitColumnWidthsToWidth([cand(1, 'name', 40), cand(2, 'name', 30)], 0);
    expect(plan.overflow).toBe(false);
    expect(plan.widths[1]).toBe(40);
  });

  it('план не зависит от порядка колонок на входе', () => {
    const a = fitColumnWidthsToWidth([cand(1, 'name', 30), cand(2, 'date', 12), cand(3, 'num', 9)], 60);
    const b = fitColumnWidthsToWidth([cand(3, 'num', 9), cand(1, 'name', 30), cand(2, 'date', 12)], 60);
    expect(b.widths).toEqual(a.widths);
  });

  it('пустой набор колонок — пустой план', () => {
    const plan = fitColumnWidthsToWidth([], 80);
    expect(plan.widths).toEqual({});
    expect(plan.total).toBe(0);
  });

  it('ядро безразмерное: та же раскладка в миллиметрах даёт те же пропорции', () => {
    const inCh = fitColumnWidthsToWidth([cand(1, 'name', 40), cand(2, 'num', 14)], 50);
    const inMm = fitColumnWidthsToWidth(
      [
        { index: 1, natural: 80, min: 40, max: 160, eagerness: 0.35, surplusPriority: 0 },
        { index: 2, natural: 28, min: 24, max: 64, eagerness: 1.5, surplusPriority: 3 },
      ],
      100,
    );
    expect(inMm.overflow).toBe(inCh.overflow);
    expect(inMm.widths[1]!).toBeGreaterThan(inMm.widths[2]!);
    expect(inMm.total).toBeLessThanOrEqual(100);
  });
});
