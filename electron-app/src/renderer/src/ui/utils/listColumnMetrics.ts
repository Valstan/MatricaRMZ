import type { ColumnWidthSnapshot } from './columnWidthRedistribution.js';

/**
 * Замер ширин колонок списка по DOM (владелец 10.12.2026).
 *
 * Нужен ресайзу: чтобы «колонки справа забирали освободившееся место», надо
 * знать их нынешние ширины, а чтобы «за правый край ничего не вылезало» —
 * ширину окна списка.
 *
 * Меряем шапки (`th[data-list-col-header]`): в `table-layout: auto` ширину
 * колонки задаёт шапка — тело подстраивается под неё. Служебная колонка «№» и
 * хвост-филлер в замер не попадают: у них нет метки колонки.
 */

/** Метка шапки колонки списка (владелец 10.12.2026): по ней меряем ширины. */
export const COLUMN_HEADER_ATTR = 'data-list-col-header';

/** Ширина окна списка: первый прокручиваемый контейнер над таблицей. */
function measureAvailableWidth(table: Element): number {
  let node: Element | null = table.parentElement;
  while (node) {
    const overflowX = window.getComputedStyle(node).overflowX;
    if (overflowX === 'auto' || overflowX === 'scroll') {
      const width = node.clientWidth;
      if (width > 0) return width;
    }
    node = node.parentElement;
  }
  // Прокручиваемого контейнера нет — считаем окном саму таблицу.
  return table.getBoundingClientRect().width;
}

/**
 * Снимок видимых колонок и ширины окна списка на момент начала тяги.
 * Порядок — как в DOM: слева направо; последняя колонка жадная (забирает
 * остаток ширины).
 */
export function measureListColumns(table: Element | null): {
  columns: ColumnWidthSnapshot[];
  availableWidth: number;
} {
  if (!table) return { columns: [], availableWidth: 0 };
  const cells = Array.from(table.querySelectorAll<HTMLElement>(`th[${COLUMN_HEADER_ATTR}]`));
  const columns: ColumnWidthSnapshot[] = [];
  for (const cell of cells) {
    const id = cell.getAttribute(COLUMN_HEADER_ATTR);
    if (!id) continue;
    columns.push({ id, width: cell.getBoundingClientRect().width });
  }
  return { columns, availableWidth: measureAvailableWidth(table) };
}
