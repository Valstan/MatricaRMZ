import React from 'react';

import {
  applyRowNumberWidth,
  clearStoredRowNumberWidth,
  normalizeRowNumberWidth,
  readStoredRowNumberWidth,
  writeStoredRowNumberWidth,
} from '../utils/rowNumberWidth.js';

/**
 * Колонка «№» — крайняя левая, нумеруется при каждом построении списка и НЕ сохраняется
 * (владелец 15.09.2026). Живёт вне `useColumnLayout`: её нельзя скрыть или переставить,
 * но ширину оператор задаёт мышью за правый край шапки (владелец 22.12.2026).
 * `data-col-kind="rownum"` — CSS держит её видимой и не даёт свернуть на планшете.
 */
export function RowNumberHeaderCell(props: {
  style?: React.CSSProperties;
  className?: string;
  title?: string;
  ariaLabel?: string;
  children?: React.ReactNode;
}) {
  const thRef = React.useRef<HTMLTableCellElement | null>(null);
  const handleRef = React.useRef<HTMLSpanElement | null>(null);
  const dragRef = React.useRef<{
    pointerId: number;
    startX: number;
    startWidth: number;
    lastWidth: number;
    moved: boolean;
    table: HTMLElement;
  } | null>(null);

  // Сохранённая ширина — одна на все списки: применяем при монтировании шапки.
  React.useLayoutEffect(() => {
    applyRowNumberWidth(thRef.current?.closest('table') ?? null, readStoredRowNumberWidth());
  }, []);

  function finishDrag(handle: HTMLElement | null, pointerId: number | undefined): void {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    if (drag.moved) writeStoredRowNumberWidth(drag.lastWidth);
    try {
      if (handle && pointerId !== undefined && handle.hasPointerCapture(pointerId)) {
        handle.releasePointerCapture(pointerId);
      }
    } catch {
      // pointer уже потерян — жест всё равно завершён
    }
  }

  return (
    <th
      ref={thRef}
      data-col-kind="rownum"
      className={props.className}
      style={{ position: 'relative', ...props.style }}
      title={props.title ?? 'Номер строки в списке'}
      aria-label={props.ariaLabel ?? 'Номер строки'}
    >
      <span className="row-number-label">{props.children ?? '№'}</span>
      <span
        ref={handleRef}
        className="row-number-resize"
        data-rownum-resize="true"
        title="Потянуть — ширина нумерации (двойной клик — авто)"
        aria-hidden="true"
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => {
          event.stopPropagation();
          clearStoredRowNumberWidth();
          for (const table of document.querySelectorAll('table.list-table')) applyRowNumberWidth(table, null);
        }}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          const th = thRef.current;
          const table = th?.closest('table');
          if (!th || !(table instanceof HTMLElement)) return;
          event.preventDefault();
          event.stopPropagation();
          const startWidth = th.getBoundingClientRect().width;
          dragRef.current = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startWidth,
            lastWidth: startWidth,
            moved: false,
            table,
          };
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch {
            // pointer уже отпущен — тянем до ближайшего up/cancel
          }
        }}
        onPointerMove={(event) => {
          const drag = dragRef.current;
          if (!drag || drag.pointerId !== event.pointerId) return;
          const width = normalizeRowNumberWidth(drag.startWidth + event.clientX - drag.startX);
          if (width === null) return;
          drag.lastWidth = width;
          if (Math.abs(event.clientX - drag.startX) >= 1) drag.moved = true;
          applyRowNumberWidth(drag.table, width);
          event.preventDefault();
        }}
        onPointerUp={(event) => finishDrag(event.currentTarget as HTMLElement, event.pointerId)}
        onPointerCancel={(event) => finishDrag(event.currentTarget as HTMLElement, event.pointerId)}
        onLostPointerCapture={() => finishDrag(null, undefined)}
      />
    </th>
  );
}

/** `n: null` — строка без номера (черновик, заголовок группы): ячейка есть, номера нет. */
export function RowNumberCell(props: { n: number | null; style?: React.CSSProperties }) {
  return (
    <td data-col-kind="rownum" style={props.style}>
      {props.n ?? ''}
    </td>
  );
}
