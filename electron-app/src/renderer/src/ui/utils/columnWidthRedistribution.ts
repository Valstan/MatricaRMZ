/**
 * Перераспределение ширины колонки между соседями справа (владелец 10.12.2026).
 *
 * Модель раскладки списка (два заказа владельца в один день):
 *
 * 1. «Всё прижимать влево, ширину каждой колонки — по вместимому содержимому;
 *    самый правый (последний) столбец забирает весь остаток ширины, даже если
 *    контента в нём мало — пустого места между колонками не остаётся».
 *    ⇒ Последняя видимая колонка — **жадная**: её ширина это остаток окна, а не
 *    содержимое. Остальные колонки держат ширину по содержимому.
 *
 * 2. «При уменьшении ширины колонки колонки справа от неё пропорционально
 *    увеличиваются, забирая освободившееся место (каждая — доля от свободного
 *    места, делённая поровну между оставшимися справа); при увеличении ширины
 *    колонки колонки справа пропорционально сжимаются, чтобы ничего не вылезало
 *    за правый край экрана».
 *    ⇒ Освободившееся/понадобившееся место делится **поровну между колонками
 *    справа**. Жадная последняя колонка отдаёт и забирает своё место сама: она и
 *    есть остаток, поэтому явной ширины у неё нет — она остаётся жадной.
 *
 * Арифметика вынесена из React и DOM — её покрывает обычный unit-тест (jsdom в
 * репо нет, витрина — `node`). Компонент (`ColumnResizeHandle`) держит снимок
 * ширин на момент начала тяги и сюда приходит уже с координатами.
 */

/** Снимок одной видимой колонки на момент начала тяги. */
export type ColumnWidthSnapshot = {
  /** Идентификатор колонки. */
  id: string;
  /** Текущая ширина, px (замер по DOM). */
  width: number;
};

/** Результат расчёта: новые ширины + итоговая ширина перетаскиваемой колонки. */
export type ColumnResizePlan = {
  /** Новые ширины: только те колонки, чья ширина изменилась. */
  widths: Record<string, number>;
  /** Итоговая ширина перетаскиваемой колонки (может быть меньше запрошенной). */
  appliedWidth: number;
};

/** Узкая колонка ниже этого размера не сжимается — иначе подпись и значения не прочитать. */
export const MIN_COLUMN_WIDTH = 48;

function clampWidth(px: number, minWidth: number): number {
  if (!Number.isFinite(px)) return minWidth;
  return Math.max(minWidth, Math.round(px));
}

/**
 * План перераспределения ширины.
 *
 * @param columnId      колонка, которую тянут;
 * @param targetWidth   запрошенная ширина этой колонки, px;
 * @param columns       видимые колонки в порядке отрисовки + их текущие ширины.
 *                      **Последняя в списке — жадная** (забирает остаток окна);
 * @param availableWidth ширина окна списка, px — за неё список не вылезает
 *                      (0 — неизвестно: тогда потолок не применяется);
 * @param minWidth      нижняя граница ширины колонки, px.
 */
export function planColumnResize(params: {
  columnId: string;
  targetWidth: number;
  columns: readonly ColumnWidthSnapshot[];
  availableWidth: number;
  minWidth?: number | undefined;
}): ColumnResizePlan {
  const minWidth = params.minWidth ?? MIN_COLUMN_WIDTH;
  const target = clampWidth(params.targetWidth, minWidth);
  const index = params.columns.findIndex((column) => column.id === params.columnId);
  // Колонки нет в снимке (список перерисовали посреди тяги) — ведём только её.
  if (index < 0) return { widths: { [params.columnId]: target }, appliedWidth: target };

  const current = params.columns[index]?.width ?? target;
  const greedyIndex = params.columns.length - 1;
  const available = params.availableWidth > 0 ? params.availableWidth : 0;

  // ── Тянем жадную (последнюю) колонку: справа от неё никого нет, место не
  //    отдаёшь — только ограничиваем, чтобы за правый край не вылезти.
  if (index === greedyIndex) {
    const othersSum = params.columns.slice(0, index).reduce((acc, column) => acc + column.width, 0);
    const maxWidth = available > 0 ? Math.max(minWidth, available - othersSum) : Number.POSITIVE_INFINITY;
    const applied = Math.min(target, maxWidth);
    return { widths: { [params.columnId]: applied }, appliedWidth: applied };
  }

  const right = params.columns.slice(index + 1);
  const greedy = right[right.length - 1];
  /** Колонки справа, кроме жадной: их ширину задаём явно. */
  const middle = right.slice(0, Math.max(0, right.length - 1));
  const delta = target - current;
  if (delta === 0) return { widths: {}, appliedWidth: target };

  const widths: Record<string, number> = {};

  // ── Сузили: освободившееся место поровну делится между колонками справа.
  //    Жадная последняя забирает свою долю остатком сама (явной ширины у неё нет).
  if (delta < 0) {
    const share = -delta / right.length;
    for (const column of middle) widths[column.id] = Math.round(column.width + share);
    widths[params.columnId] = target;
    return { widths, appliedWidth: target };
  }

  // ── Расширили: место берём у колонок справа (поровну), потом у жадной
  //    последней (она отдаёт остаток сама); если не хватило — ширину режем.
  let need = delta;
  const given: { id: string; width: number }[] = [];
  for (const column of middle) {
    if (need <= 0) break;
    const capacity = Math.max(0, column.width - minWidth);
    const take = Math.min(capacity, need / right.length);
    given.push({ id: column.id, width: Math.round(column.width - take) });
    need -= take;
  }
  if (need > 0) {
    const greedyCapacity = greedy?.width ?? 0;
    need -= Math.min(need, greedyCapacity);
  }
  const applied = Math.round(current + (delta - need));
  widths[params.columnId] = applied;
  for (const item of given) widths[item.id] = item.width;
  return { widths, appliedWidth: applied };
}
