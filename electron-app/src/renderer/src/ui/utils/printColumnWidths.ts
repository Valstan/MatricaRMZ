/**
 * Ширины колонок печатной формы: чистые функции пересчёта.
 *
 * Вынесены из компонента редактора (`PrintColumnWidthEditor`), потому что правила
 * должны проверяться тестами без рендера: «тянем разделитель — левая колонка
 * сужается, правая расширяется, сумма не меняется» — это арифметика, а не вёрстка.
 *
 * Единицы — миллиметры: вся геометрия печати в программе живёт в них
 * (`printSheet.ts`, `listPrintLayout`, раскладка ПП). Вторая система координат
 * (пиксели, «знаки» Excel) здесь не заводится — иначе расхождение «модель ↔ бумага»
 * вернётся.
 */
import { PRINT_MIN_COLUMN_MM } from '@matricarmz/shared';

/**
 * Идентификаторы колонок-номеров печатного списка.
 *
 * Их нет среди колонок списка (номер рисует общий сборщик `listPrintTable`), но
 * редактор ширин должен видеть и их: колонка «№» — та, где оператор чаще всего
 * видит «цифры превратились в многоточие», и подвинуть её он должен сам.
 */
export const PRINT_NUMBER_COLUMN_ID = '__print_num__';
export const PRINT_GROUP_NUMBER_COLUMN_ID = '__print_group_num__';

/**
 * Перенести границу между двумя соседними колонками.
 *
 * `deltaMm` — на сколько миллиметров двинуть границу (вправа — положительное).
 * Сумма ширин не меняется: одна колонка растёт, другая сжимается. Ниже
 * `PRINT_MIN_COLUMN_MM` колонка не сжимается — иначе её не прочитать.
 */
export function moveColumnBoundaryMm(
  widths: readonly number[],
  index: number,
  deltaMm: number,
  minColumnMm: number = PRINT_MIN_COLUMN_MM,
): number[] {
  const next = [...widths];
  const left = next[index];
  const right = next[index + 1];
  if (left === undefined || right === undefined) return next;
  const total = left + right;
  // Сколько можно отдать одной колонке, оставив другой минимум.
  const minLeft = Math.max(0, Math.min(minColumnMm, total));
  const minRight = Math.max(0, Math.min(minColumnMm, total));
  const nextLeft = Math.max(minLeft, Math.min(left + deltaMm, total - minRight));
  next[index] = nextLeft;
  next[index + 1] = total - nextLeft;
  return next;
}

/**
 * Задать ширину колонки цифрой: разницу берёт у соседней.
 *
 * Сосед выбирается справа, а если справа нет — слева. Так «Марка» не съедает
 * ширину у «№» (колонки номеров должны остаться узкими, но читаемыми).
 */
export function setColumnWidthMm(
  widths: readonly number[],
  index: number,
  widthMm: number,
  minColumnMm: number = PRINT_MIN_COLUMN_MM,
): number[] {
  const next = [...widths];
  const current = next[index];
  if (current === undefined) return next;
  const neighbourIndex = index + 1 < next.length ? index + 1 : index - 1;
  const neighbour = next[neighbourIndex];
  if (neighbour === undefined) return next;
  const target = Math.max(minColumnMm, widthMm);
  next[index] = target;
  next[neighbourIndex] = Math.max(minColumnMm, neighbour + (current - target));
  return next;
}

/** Округлить ширины до десятых миллиметра. */
export function roundColumnWidthsMm(widths: readonly number[]): number[] {
  return widths.map((w) => Math.round(w * 10) / 10);
}

/**
 * Вписать ширины в полосу набора: лишнее раздаётся пропорционально, излишек
 * снимается с широких колонок (узкие не опускаются ниже минимума).
 *
 * Возвращает `{ widths, fits }`: `fits` —false, если в полосу не поместилось
 * (тогда ширины лучше не применять — таблица уедет под обрез).
 */
export function fitColumnWidthsToStrip(
  widths: readonly number[],
  stripWidthMm: number,
  minColumnMm: number = PRINT_MIN_COLUMN_MM,
): { widths: number[]; fits: boolean } {
  const values = widths.map((w) => (Number.isFinite(w) && w > 0 ? w : 0));
  const total = values.reduce((sum, w) => sum + w, 0);
  if (values.length === 0) return { widths: values, fits: true };
  if (Math.abs(total - stripWidthMm) < 0.01) return { widths: values, fits: true };

  if (total < stripWidthMm) {
    const extra = stripWidthMm - total;
    return { widths: values.map((w) => w + (extra * w) / total), fits: true };
  }

  const excess = total - stripWidthMm;
  const reducible = values.map((w) => Math.max(0, w - minColumnMm));
  const reducibleTotal = reducible.reduce((sum, w) => sum + w, 0);
  if (reducibleTotal <= 0) return { widths: values, fits: false };
  const next = values.map((w, i) => Math.max(minColumnMm, w - (excess * (reducible[i] ?? 0)) / reducibleTotal));
  const nextTotal = next.reduce((sum, w) => sum + w, 0);
  return { widths: next, fits: nextTotal <= stripWidthMm + 0.01 };
}

/** Насколько ширины выходят за полосу набора, мм (0 — помещаются). */
export function columnWidthsOverflowMm(widths: readonly number[], stripWidthMm: number): number {
  const total = widths.reduce((sum, w) => sum + (Number.isFinite(w) ? w : 0), 0);
  return Math.max(0, Math.round((total - stripWidthMm) * 100) / 100);
}
