/**
 * Ширина колонок нумерации («№») — одна настройка на все списки.
 *
 * Почему отдельно от раскладки колонок: «№» — служебная колонка, её нет в
 * `useColumnLayout` у большинства списков. Но оператору нужно раздвинуть её мышью
 * так же, как обычную колонку, — иначе трёх-четырёхзначный номер обрезается.
 *
 * Ширина живёт в `localStorage`, а применяется CSS-переменной на таблице:
 * `--ui-list-rownum-w`. Одна настройка на парк — номера во всех списках одной
 * ширины; двойной клик по ручке возвращает авто.
 */

export const ROW_NUMBER_WIDTH_STORAGE_KEY = 'matrica:list-rownum-width';
export const ROW_NUMBER_WIDTH_MIN = 28;
export const ROW_NUMBER_WIDTH_MAX = 320;
export const ROW_NUMBER_WIDTH_CSS_VAR = '--ui-list-rownum-w';

/** Нормализовать ширину из storage/ручки: мусор — `null`, значение — в границах. */
export function normalizeRowNumberWidth(value: unknown): number | null {
  if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) return null;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.max(ROW_NUMBER_WIDTH_MIN, Math.min(ROW_NUMBER_WIDTH_MAX, Math.round(n)));
}

/** Прочитать сохранённую ширину; в node/тестах storage нет — `null`. */
export function readStoredRowNumberWidth(): number | null {
  try {
    if (typeof window === 'undefined') return null;
    return normalizeRowNumberWidth(window.localStorage.getItem(ROW_NUMBER_WIDTH_STORAGE_KEY));
  } catch {
    return null;
  }
}

/** Запомнить ширину; недоступный storage не ломает жест. */
export function writeStoredRowNumberWidth(width: number): void {
  const normalized = normalizeRowNumberWidth(width);
  if (normalized === null) return;
  try {
    window.localStorage.setItem(ROW_NUMBER_WIDTH_STORAGE_KEY, String(normalized));
  } catch {
    // Настройка не сохранилась — в этой сессии ширина всё равно применена.
  }
}

/** Вернуть авто-ширину (двойной клик по ручке). */
export function clearStoredRowNumberWidth(): void {
  try {
    window.localStorage.removeItem(ROW_NUMBER_WIDTH_STORAGE_KEY);
  } catch {
    // storage недоступен — сбрасываем только текущую таблицу.
  }
}

/** Применить ширину к таблице; `null` — снять переменную и вернуть авто. */
export function applyRowNumberWidth(table: Element | null, width: number | null): void {
  if (!(table instanceof HTMLElement)) return;
  if (width === null) {
    table.style.removeProperty(ROW_NUMBER_WIDTH_CSS_VAR);
    return;
  }
  const normalized = normalizeRowNumberWidth(width);
  if (normalized === null) return;
  table.style.setProperty(ROW_NUMBER_WIDTH_CSS_VAR, `${normalized}px`);
}
