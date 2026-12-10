/**
 * Общее состояние шапок колонок: перетаскивание и открытое меню.
 *
 * Живёт на уровне модуля, а не в React-стейте страницы: шапки одной таблицы —
 * десятки отдельных компонентов, и перетаскиваемую колонку должен видеть
 * ВЕСЬ список (иначе подсветка места сброса не появится там, куда тянут).
 * Модульный стор — единственное место, где состояние общее для всех шапок
 * программы, но зацеплен он за конкретную таблицу: колонка тянется в том
 * списке, в котором зажата.
 */

/** Куда встанет перетаскиваемая колонка относительно колонки-цели. */
export type HeaderDropPosition = 'before' | 'after';

export type HeaderDragState = {
  /** Колонка, которую сейчас тянут (null — тяги нет). */
  draggingId: string | null;
  /** Колонка, под которую тянут. */
  targetId: string | null;
  /** Сторона цели: до неё или после неё встанет перетаскиваемая колонка. */
  position: HeaderDropPosition;
};

export type ColumnMenuState = {
  /** Ключ шапки, открывшей меню (у каждой шапки он свой). */
  key: string | null;
  /** Точка открытия в системе окна. */
  x: number;
  y: number;
};

const EMPTY_DRAG: HeaderDragState = { draggingId: null, targetId: null, position: 'before' };
const EMPTY_MENU: ColumnMenuState = { key: null, x: 0, y: 0 };

let dragState: HeaderDragState = EMPTY_DRAG;
let menuState: ColumnMenuState = EMPTY_MENU;

const dragListeners = new Set<() => void>();
const menuListeners = new Set<() => void>();

function emit(listeners: Set<() => void>) {
  for (const listener of listeners) listener();
}

export function subscribeHeaderDrag(listener: () => void): () => void {
  dragListeners.add(listener);
  return () => {
    dragListeners.delete(listener);
  };
}

export function getHeaderDragState(): HeaderDragState {
  return dragState;
}

export function setHeaderDragState(next: HeaderDragState): void {
  dragState = next;
  emit(dragListeners);
}

export function subscribeColumnMenu(listener: () => void): () => void {
  menuListeners.add(listener);
  return () => {
    menuListeners.delete(listener);
  };
}

export function getColumnMenuState(): ColumnMenuState {
  return menuState;
}

/** Открыть меню колонок. Открытое меню всегда одно: второе закрывает первое. */
export function openColumnMenu(key: string, x: number, y: number): void {
  menuState = { key, x, y };
  emit(menuListeners);
}

export function closeColumnMenu(key?: string): void {
  if (key !== undefined && menuState.key !== key) return;
  if (menuState.key === null) return;
  menuState = EMPTY_MENU;
  emit(menuListeners);
}
