// Планшетная укладка списков (промт КАРМАНА #70, п.2: «все данные желательно
// перестраивать под экран планшета, потому что они уходят за край»).
//
// Логика чистая и без DOM — её можно посчитать и проверить тестом. На входе:
// колонки (вид данных + естественная ширина содержимого) и ширина экрана в «ch»
// (ширина цифры «0» шрифтом ячейки). На выходе — какие колонки остаются на
// экране, какие свёрнуты и какой ширины каждая оставшаяся.
//
// Порядок решений — «сначала ужать, потом свернуть»: колонка, которую можно
// показать в читаемой ширине, не должна исчезать только потому, что справа от
// неё стоит ещё одна. Но и в ниточку её не сжимаем: если даже минимальной
// ширины не хватает — колонка сворачивается (прячется), а не обрезается.
//
// **Сжатие — общим правилом.** Ширины считает общий доменный модуль
// (`shared/src/domain/listColumnWidths.ts`): минимумы, потолки, приоритет
// наименований и «кто отдаёт место первым» — одни и те же на экране и на
// планшете (владелец 09.12.2026: «единое правило ширины колонок»). Отличие
// планшета одно: колонки, которым места не хватило, он ещё и СВОРАЧИВАЕТ.

import {
  fitColumnWidthsToWidth,
  LIST_COLUMN_SHRINK_EAGERNESS,
  type ListColumnWidthCandidate,
} from '@matricarmz/shared';

export type FitColumnKind = 'flag' | 'num' | 'date' | 'name' | 'text' | 'thumbs' | 'rownum' | 'other';

export type FitColumn = {
  /** Номер колонки в таблице (1-based — как nth-child). */
  index: number;
  kind: FitColumnKind;
  /** Естественная ширина содержимого в ch (по квантилям данных). */
  contentCh: number;
};

export type FitPlan = {
  /** Колонки, остающиеся на экране (по возрастанию номера). */
  visible: number[];
  /** Колонки, свёрнутые под ширину экрана. */
  collapsed: number[];
  /** Ширина каждой видимой колонки в ch (ключ — номер колонки). */
  widthsCh: Record<number, number>;
};

/** Минимальная читаемая ширина колонки, ch. Ниже неё колонка — полоска. */
export const FIT_MIN_CH: Record<FitColumnKind, number> = {
  name: 10,
  text: 8,
  num: 6,
  date: 7,
  flag: 5,
  thumbs: 6,
  rownum: 3,
  other: 8,
};

/** Верхняя ширина колонки: за ней колонку лучше свернуть, чем сжимать в ниточку. */
export const FIT_MAX_CH: Record<FitColumnKind, number> = {
  name: 26,
  text: 20,
  num: 14,
  date: 12,
  flag: 7,
  thumbs: 10,
  rownum: 4,
  other: 16,
};

/**
 * Колонки, которые не сворачиваем, пока есть что свернуть: имя объекта — это
 * ключевые данные списка, а «№» — служебная колонка. Сворачиваются они последними.
 */
function isProtected(kind: FitColumnKind): boolean {
  return kind === 'name' || kind === 'rownum';
}

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function sum(values: number[]): number {
  return values.reduce((acc, v) => acc + v, 0);
}

/** Естественная ширина колонки с учётом потолка по виду данных. */
export function naturalWidthCh(column: FitColumn): number {
  return clamp(column.contentCh, FIT_MIN_CH[column.kind], FIT_MAX_CH[column.kind]);
}

/**
 * Ужимает колонки под ширину экрана общим правилом (тот же, что на десктопе):
 * сначала пропорционально запасу над минимумом (широкие отдают больше, наименования
 * — последними), затем — дорезанием самой широкой. Минимум не нарушается: если даже
 * он не влезает — план решает это сворачиванием.
 */
function shrinkToFit(columns: FitColumn[], availableCh: number): number[] {
  const candidates: ListColumnWidthCandidate[] = columns.map((col) => ({
    index: col.index,
    natural: naturalWidthCh(col),
    min: FIT_MIN_CH[col.kind],
    max: FIT_MAX_CH[col.kind],
    // Кто отдаёт место первым — то же правило, что на экране: наименования держатся
    // дольше всех, цифровые и технические колонки расступаются сразу.
    eagerness: LIST_COLUMN_SHRINK_EAGERNESS[col.kind],
  }));
  const plan = fitColumnWidthsToWidth(candidates, availableCh, { distributeSurplus: false });
  return columns.map((col) => plan.widths[col.index] ?? naturalWidthCh(col));
}

/**
 * Кого сворачиваем: самую широкую из незащищённых (при равенстве — правую:
 * справа обычно служебные подписи). Если незащищённых не осталось — самую
 * широкую из оставшихся, кроме служебной «№».
 */
function pickVictim(columns: FitColumn[]): FitColumn | null {
  let victim: FitColumn | null = null;
  for (const col of columns) {
    if (isProtected(col.kind)) continue;
    const w = naturalWidthCh(col);
    const vw = victim ? naturalWidthCh(victim) : -1;
    if (!victim || w > vw || (w === vw && col.index > victim.index)) victim = col;
  }
  if (victim) return victim;
  for (const col of columns) {
    if (col.kind === 'rownum') continue;
    const w = naturalWidthCh(col);
    const vw = victim ? naturalWidthCh(victim) : -1;
    if (!victim || w > vw || (w === vw && col.index > victim.index)) victim = col;
  }
  return victim;
}

/**
 * План укладки списка под ширину экрана.
 *
 * availableCh — ширина экрана в ch. Ширину неизвестна (0 или мусор) — ничего не
 * трогаем: план без изменений, чтобы не спрятать колонки наугад.
 */
export function planTabletFit(columns: FitColumn[], availableCh: number): FitPlan {
  const cols = [...columns].sort((a, b) => a.index - b.index);

  if (!Number.isFinite(availableCh) || availableCh <= 0) {
    const natural = cols.map((c) => [c.index, naturalWidthCh(c)] as const);
    return { visible: cols.map((c) => c.index), collapsed: [], widthsCh: Object.fromEntries(natural) };
  }

  const visible = cols.slice();
  const collapsed: number[] = [];
  let widths = shrinkToFit(visible, availableCh);

  while (sum(widths) > availableCh && visible.length > 1) {
    const victim = pickVictim(visible);
    if (!victim) break;
    visible.splice(visible.indexOf(victim), 1);
    collapsed.push(victim.index);
    widths = shrinkToFit(visible, availableCh);
  }

  const widthsCh: Record<number, number> = {};
  visible.forEach((col, i) => {
    widthsCh[col.index] = widths[i] ?? naturalWidthCh(col);
  });

  return { visible: visible.map((c) => c.index), collapsed: collapsed.slice().sort((a, b) => a - b), widthsCh };
}
