import React from 'react';

import { POPUP_Z_INDEX, PopupLayer } from './PopupLayer.js';
import { ColumnResizeHandle, manualThAnchor, manualWidth, manualWidthAttr } from './ColumnResizeHandle.js';
import { ColumnToggleButton } from './ColumnToggleButton.js';
import {
  closeColumnMenu,
  getColumnMenuState,
  getHeaderDragState,
  headerDropTarget,
  openColumnMenu,
  setHeaderDragState,
  subscribeColumnMenu,
  subscribeHeaderDrag,
  type HeaderDropPosition,
} from './listColumnHeaderState.js';
import type { UseColumnLayoutResult } from '../hooks/useColumnLayout.js';
import { listHeaderKindProps, type ListColumnKind } from '../utils/listColumnKinds.js';
import { emojiAttrs } from '../utils/labelEmoji.js';
import { isAndroidPlatform } from '../platform.js';

/**
 * Шапка колонки списка — ЕДИНЫЙ экран управления колонками (владелец 10.12.2026).
 *
 * До этого управление колонками жило в двух местах: ряд плашек над списком
 * (перетаскивание, показ/скрытие) и сами шапки (крестик, ширина). Владелец
 * убрал дублирование: «сделаем прямо в названиях шапки весь этот функционал».
 *
 * Что теперь умеет шапка:
 *
 * - **перетаскивание левой кнопкой** за саму шапку меняет порядок колонок
 *   (как раньше плашки); с крестика и с ручки ширины колонку не тащат;
 * - **крестик** убирает колонку из списка;
 * - **правая кнопка** открывает меню всех колонок списка с галочками: галочка —
 *   колонка видна, нет галочки — скрыта. Это ЕДИНСТВЕННЫЙ способ вернуть
 *   скрытую колонку, поэтому меню показывает все колонки, включая скрытые;
 * - **боковая граница** шапки тянет ширину (см. `ColumnResizeHandle`).
 *
 * Шапка нарисована как ячейка Excel (видимые границы) — так видно, что она
 * неподвижная, и понятно, за что её тянуть.
 */

/**
 * Описание колонки списка — то же, что описывало панель «Колонки списка».
 */
export type ColumnDescriptor = {
  id: string;
  label: string;
  tabletLabel?: string;
  alwaysVisible?: boolean;
};

function useHeaderDragState() {
  return React.useSyncExternalStore(subscribeHeaderDrag, getHeaderDragState, getHeaderDragState);
}

function useColumnMenuState() {
  return React.useSyncExternalStore(subscribeColumnMenu, getColumnMenuState, getColumnMenuState);
}

export function ListColumnHeaderCell(props: {
  /** id колонки в раскладке списка. */
  columnId: string;
  /** Подпись колонки (для подсказки и значка эмодзи). */
  label: string;
  /** Вид колонки — определяет, чем меряется её ширина. */
  kind?: ListColumnKind | undefined;
  /** Своя подсказка поверх подписи (есть у части списков). */
  title?: string | undefined;
  /** Колонку нельзя скрыть (служебная). */
  alwaysVisible?: boolean | undefined;
  /** Раскладка списка: порядок, видимость, ширины. */
  layout: UseColumnLayoutResult;
  /** ВСЕ колонки списка (в том числе скрытые) — для меню с галочками. */
  columns: readonly ColumnDescriptor[];
  /** Оформление шапки, принятое на странице. */
  style?: React.CSSProperties | undefined;
  /** Клик по шапке — сортировка (страница решает, по какой колонке). */
  onClick?: (() => void) | undefined;
  /** Содержимое шапки: подпись со стрелкой сортировки и т.п. */
  children?: React.ReactNode;
}) {
  const dragState = useHeaderDragState();
  const menuState = useColumnMenuState();
  /** Ключ шапки: по нему меню знает, кто его открыл. */
  const cellKey = React.useId();
  const thRef = React.useRef<HTMLTableCellElement | null>(null);
  /**
   * Тяга шапки мышью/пером: pointer capture на ячейке, цель и сторона — по координате.
   *
   * Раньше перетаскивание висело на нативном HTML5 drag-and-drop у `<th>`: в реальном
   * окне Electron жест не поднимался (drag-and-drop табличной ячейки), хотя синтетические
   * DragEvent в смоуке проходили. Поэтому тянем сами — pointer-событиями, как ручка ширины;
   * клик без движения остаётся сортировкой.
   */
  const dragRef = React.useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    dragging: boolean;
    targetId: string | null;
    position: HeaderDropPosition;
  } | null>(null);

  const width = props.layout.widthOf(props.columnId);
  const isDragging = dragState.draggingId === props.columnId;
  const isDropTarget = dragState.targetId === props.columnId;

  /** Колонки списка в текущем порядке — меню показывает их именно так. */
  const orderedColumns = React.useMemo(() => {
    const byId = new Map(props.columns.map((column) => [column.id, column]));
    const known = new Set(props.layout.order);
    const ordered = props.layout.order
      .map((id) => byId.get(id))
      .filter((column): column is ColumnDescriptor => Boolean(column));
    // Колонки, о которых страница не знает (список переехал), — в конец.
    const extra = props.columns.filter((column) => !known.has(column.id));
    return [...ordered, ...extra];
  }, [props.columns, props.layout.order]);

  /** Шапка под курсором в этой же таблице (кроме собственной). */
  function headerUnderPointer(clientX: number): { id: string; position: HeaderDropPosition } | null {
    const table = thRef.current?.closest('table');
    if (!table) return null;
    const cells = Array.from(table.querySelectorAll<HTMLTableCellElement>('thead th[data-list-col-header]')).map((cell) => {
      const rect = cell.getBoundingClientRect();
      return { id: cell.getAttribute('data-list-col-header') ?? '', left: rect.left, width: rect.width };
    });
    return headerDropTarget(clientX, cells, props.columnId);
  }

  function handleMouseDown(event: React.MouseEvent<HTMLTableCellElement>) {
    const target = event.target as HTMLElement | null;
    // С крестика и с ручки ширины колонку не перетаскивают — это другие действия.
    if (target?.closest?.('[data-list-col-hide], [data-col-resize]')) return;
    // Тяга шапки не должна выделять текст; click (сортировка) это не отменяет.
    event.preventDefault();
  }

  function handlePointerDown(event: React.PointerEvent<HTMLTableCellElement>) {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest?.('[data-list-col-hide], [data-col-resize]')) return;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      dragging: false,
      targetId: null,
      position: 'before',
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // pointer уже отпущен — тяга пойдёт без capture до первого up/cancel
    }
  }

  function handlePointerMove(event: React.PointerEvent<HTMLTableCellElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (!drag.dragging) {
      // Порог, чтобы щелчок по шапке (сортировка) не считался перетаскиванием.
      if (Math.abs(event.clientX - drag.startX) < 4 && Math.abs(event.clientY - drag.startY) < 4) return;
      drag.dragging = true;
      setHeaderDragState({ draggingId: props.columnId, targetId: null, position: 'before' });
    }
    const hit = headerUnderPointer(event.clientX);
    drag.targetId = hit?.id ?? null;
    drag.position = hit?.position ?? 'before';
    const state = getHeaderDragState();
    if (state.targetId !== drag.targetId || state.position !== drag.position) {
      setHeaderDragState({ draggingId: props.columnId, targetId: drag.targetId, position: drag.position });
    }
  }

  function finishPointerDrag(event: React.PointerEvent<HTMLTableCellElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // capture уже нет — тяга всё равно завершена
    }
    setHeaderDragState({ draggingId: null, targetId: null, position: 'before' });
    if (!drag.dragging) return;
    // pointercancel — отмена без перестановки; при pointerup цель берём по точке отпускания.
    const hit = event.type === 'pointerup' ? headerUnderPointer(event.clientX) : null;
    const target = hit ?? (drag.targetId ? { id: drag.targetId, position: drag.position } : null);
    if (target && props.layout.order.includes(props.columnId)) {
      props.layout.moveColumnTo(props.columnId, target.id, target.position);
    }
    swallowNextClick();
  }

  function handleLostPointerCapture() {
    if (!dragRef.current) return;
    dragRef.current = null;
    setHeaderDragState({ draggingId: null, targetId: null, position: 'before' });
    swallowNextClick();
  }

  function handleContextMenu(event: React.MouseEvent<HTMLTableCellElement>) {
    event.preventDefault();
    event.stopPropagation();
    openColumnMenu(cellKey, event.clientX, event.clientY);
  }

  /** Клик после перетаскивания не должен сортировать список. */
  function swallowNextClick() {
    const swallow = (event: MouseEvent) => {
      event.stopPropagation();
      event.preventDefault();
      window.removeEventListener('click', swallow, true);
    };
    window.addEventListener('click', swallow, true);
    window.setTimeout(() => window.removeEventListener('click', swallow, true), 500);
  }

  return (
    <th
      ref={thRef}
      data-list-col-header={props.columnId}
      data-list-col-drop={isDropTarget ? dragState.position : undefined}
      data-list-col-dragging={isDragging ? 'true' : undefined}
      onMouseDown={handleMouseDown}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishPointerDrag}
      onPointerCancel={finishPointerDrag}
      onLostPointerCapture={handleLostPointerCapture}
      onContextMenu={handleContextMenu}
      onClick={props.onClick}
      {...listHeaderKindProps(props.kind, props.label)}
      {...(props.title ? { title: props.title } : {})}
      {...manualWidthAttr(width)}
      style={{
        ...manualThAnchor(),
        ...props.style,
        ...manualWidth(width),
      }}
    >
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
        <span>{props.children}</span>
        <ColumnToggleButton
          colId={props.columnId}
          visible
          alwaysVisible={props.alwaysVisible}
          onToggle={() => props.layout.setVisible(props.columnId, false)}
        />
      </span>
      <ColumnResizeHandle columnId={props.columnId} layout={props.layout} />
      {menuState.key === cellKey ? (
        <ColumnVisibilityMenu
          x={menuState.x}
          y={menuState.y}
          columns={orderedColumns}
          isVisible={props.layout.isVisible}
          onToggle={props.layout.setVisible}
          onReset={props.layout.resetToDefault}
          onClose={() => closeColumnMenu(cellKey)}
        />
      ) : null}
    </th>
  );
}

/**
 * Меню колонок списка (правая кнопка по шапке): все колонки с галочками.
 *
 * Галочка — колонка видна в списке (и идёт на печать), без галочки — скрыта.
 * Скрытая колонка возвращается ТОЛЬКО здесь: отдельного ряда плашек больше нет.
 */
export function ColumnVisibilityMenu(props: {
  x: number;
  y: number;
  columns: readonly ColumnDescriptor[];
  isVisible: (id: string) => boolean;
  onToggle: (id: string, visible: boolean) => void;
  onReset?: (() => void) | undefined;
  onClose: () => void;
}) {
  const menuRef = React.useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = React.useState({ left: props.x, top: props.y });
  const onCloseRef = React.useRef(props.onClose);
  onCloseRef.current = props.onClose;

  // Зажим по краям окна: панель не должна уезжать за экран.
  React.useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const padding = 8;
    const rect = el.getBoundingClientRect();
    let left = props.x;
    let top = props.y;
    if (left + rect.width > window.innerWidth - padding) left = window.innerWidth - padding - rect.width;
    if (left < padding) left = padding;
    if (top + rect.height > window.innerHeight - padding) top = window.innerHeight - padding - rect.height;
    if (top < padding) top = padding;
    setPos({ left, top });
  }, [props.x, props.y, props.columns]);

  React.useEffect(() => {
    const onDocDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      onCloseRef.current();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('mousedown', onDocDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('mousedown', onDocDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, []);

  return (
    <PopupLayer>
      <div
        ref={menuRef}
        data-list-col-menu="true"
        style={{
          position: 'fixed',
          left: pos.left,
          top: pos.top,
          zIndex: POPUP_Z_INDEX,
          minWidth: 220,
          maxHeight: '70vh',
          overflowY: 'auto',
          background: 'var(--surface, #fff)',
          color: 'var(--text, #111)',
          border: '1px solid var(--border)',
          boxShadow: 'var(--chat-menu-shadow)',
          padding: 6,
        }}
      >
        <div style={{ fontSize: 11, color: 'var(--muted)', padding: '2px 6px 6px' }}>Колонки списка</div>
        {props.columns.map((column) => {
          const visible = props.isVisible(column.id);
          const locked = column.alwaysVisible === true;
          const label = isAndroidPlatform() ? (column.tabletLabel ?? column.label) : column.label;
          return (
            <label
              key={column.id}
              data-list-col-menu-item={column.id}
              data-list-col-menu-item-state={visible ? 'on' : 'off'}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '4px 6px',
                fontSize: 13,
                cursor: locked ? 'default' : 'pointer',
                opacity: locked ? 0.6 : 1,
                whiteSpace: 'nowrap',
              }}
            >
              <input
                type="checkbox"
                checked={visible}
                disabled={locked}
                onChange={() => props.onToggle(column.id, !visible)}
                style={{
                  width: 15,
                  height: 15,
                  margin: 0,
                  flex: '0 0 auto',
                  accentColor: '#2563eb',
                  cursor: locked ? 'default' : 'pointer',
                }}
              />
              <span {...emojiAttrs(label)}>{label}</span>
            </label>
          );
        })}
        {props.onReset ? (
          <button
            type="button"
            data-list-col-menu-reset
            onClick={() => {
              props.onReset?.();
              onCloseRef.current();
            }}
            style={{
              display: 'block',
              width: '100%',
              textAlign: 'left',
              marginTop: 4,
              padding: '6px 6px',
              border: 'none',
              borderTop: '1px solid var(--border)',
              background: 'transparent',
              color: 'var(--muted)',
              cursor: 'pointer',
              fontSize: 12,
            }}
          >
            Вернуть колонки по умолчанию
          </button>
        ) : null}
      </div>
    </PopupLayer>
  );
}
