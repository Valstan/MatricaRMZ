import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  COLUMN_LAYOUT_CHANGE_EVENT,
  applyHideOnce,
  clearColumnLayout,
  normalizeColumnWidths,
  readColumnLayout,
  writeColumnLayout,
  type ColumnLayoutState,
} from './columnLayoutStore.js';

export type { ColumnLayoutState };

function normalizeOrder(persisted: string[], allColumnIds: string[]): string[] {
  const known = new Set(allColumnIds);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of persisted) {
    if (!known.has(id) || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  for (const id of allColumnIds) {
    if (seen.has(id)) continue;
    result.push(id);
  }
  return result;
}

/**
 * Раскладка из сохранённой записи. Колонка, которой в записи ещё нет (добавлена в коде после
 * того, как оператор настроил список), берёт видимость из `defaultHidden`: иначе каждая новая
 * колонка выезжала бы на экран у всего парка — у любого, кто хоть раз трогал раскладку
 * (поймано смоуком 16.09: три колонки дат в списке двигателей).
 */
export function layoutFromPersisted(
  persisted: ColumnLayoutState | null,
  allColumnIds: string[],
  defaultHidden: string[],
): ColumnLayoutState {
  if (!persisted) return { order: [...allColumnIds], hidden: [...defaultHidden], widths: {} };
  const known = new Set(allColumnIds);
  const seenBefore = new Set(persisted.order);
  const hidden = new Set(persisted.hidden.filter((id) => known.has(id)));
  for (const id of defaultHidden) if (known.has(id) && !seenBefore.has(id)) hidden.add(id);
  const widths = normalizeColumnWidths(Object.fromEntries(Object.entries(persisted.widths ?? {}).filter(([id]) => known.has(id))));
  return { order: normalizeOrder(persisted.order, allColumnIds), hidden: Array.from(hidden), widths };
}

/**
 * Стартовая раскладка: запись + смена умолчаний задним числом (если для этого списка она
 * объявлена и ещё не применялась этому оператору). Результат миграции сразу ложится в
 * хранилище — иначе при следующем открытии списка колонка вернулась бы на экран.
 */
function initialState(layoutId: string, allColumnIds: string[], defaultHidden: string[]): ColumnLayoutState {
  const base = layoutFromPersisted(readColumnLayout(layoutId), allColumnIds, defaultHidden);
  const migrated = applyHideOnce(layoutId, allColumnIds, base);
  if (!migrated) return base;
  writeColumnLayout(layoutId, migrated);
  return migrated;
}

export type UseColumnLayoutResult = {
  order: string[];
  hidden: Set<string>;
  isVisible: (id: string) => boolean;
  setVisible: (id: string, visible: boolean) => void;
  moveColumn: (id: string, direction: -1 | 1) => void;
  /**
   * Поставить колонку рядом с указанной (перетаскивание шапки, владелец 10.12.2026):
   * `before` — перед ней, `after` — после неё (по половине шапки, куда ткнули).
   */
  moveColumnTo: (id: string, targetId: string, position?: 'before' | 'after') => void;
  resetToDefault: () => void;
  /** Ручная ширина колонки, px; null — авто (замер хука ширин). */
  widthOf: (id: string) => number | null;
  /** Живое значение во время drag — стейт, без записи. */
  setWidthLive: (id: string, px: number) => void;
  /** Живые ширины сразу нескольких колонок — перераспределение места вправо. */
  setWidthsLive: (widths: Record<string, number>) => void;
  /** Зафиксировать живые ширины (конец drag). */
  commitWidths: () => void;
  /** Сбросить одну колонку на авто (двойной клик по ручке). */
  clearWidth: (id: string) => void;
};

export function useColumnLayout(
  layoutId: string,
  allColumnIds: string[],
  defaultHidden: string[] = [],
): UseColumnLayoutResult {
  const [state, setState] = useState<ColumnLayoutState>(() => initialState(layoutId, allColumnIds, defaultHidden));

  // Re-normalize if the set of columns changes (e.g. new column added in code).
  useEffect(() => {
    setState((prev) => {
      const next = layoutFromPersisted(prev, allColumnIds, defaultHidden);
      if (
        next.order.length === prev.order.length &&
        next.order.every((id, i) => id === prev.order[i]) &&
        next.hidden.length === prev.hidden.length
      ) {
        return prev;
      }
      return next;
    });
  }, [allColumnIds, defaultHidden]);

  useEffect(() => {
    function onChange(ev: Event) {
      const detail = (ev as CustomEvent<{ layoutId?: string }>).detail;
      if (!detail || detail.layoutId !== layoutId) return;
      setState(layoutFromPersisted(readColumnLayout(layoutId), allColumnIds, defaultHidden));
    }
    window.addEventListener(COLUMN_LAYOUT_CHANGE_EVENT, onChange);
    return () => window.removeEventListener(COLUMN_LAYOUT_CHANGE_EVENT, onChange);
  }, [layoutId, allColumnIds, defaultHidden]);

  const hiddenSet = useMemo(() => new Set(state.hidden), [state.hidden]);

  const setVisible = useCallback(
    (id: string, visible: boolean) => {
      setState((prev) => {
        const set = new Set(prev.hidden);
        if (visible) set.delete(id);
        else set.add(id);
        const next = { ...prev, hidden: Array.from(set) };
        writeColumnLayout(layoutId, next);
        return next;
      });
    },
    [layoutId],
  );

  const moveColumn = useCallback(
    (id: string, direction: -1 | 1) => {
      setState((prev) => {
        const idx = prev.order.indexOf(id);
        if (idx < 0) return prev;
        const swapWith = idx + direction;
        if (swapWith < 0 || swapWith >= prev.order.length) return prev;
        const order = [...prev.order];
        const tmp = order[idx]!;
        order[idx] = order[swapWith]!;
        order[swapWith] = tmp;
        const next = { ...prev, order };
        writeColumnLayout(layoutId, next);
        return next;
      });
    },
    [layoutId],
  );

  const moveColumnTo = useCallback(
    (id: string, targetId: string, position: 'before' | 'after' = 'before') => {
      setState((prev) => {
        const from = prev.order.indexOf(id);
        if (from < 0) return prev;
        const target = prev.order.indexOf(targetId);
        if (target < 0 || target === from) return prev;
        const order = [...prev.order];
        order.splice(from, 1);
        // После вырезания цели её индекс в новом массиве и есть точка вставки.
        const at = order.indexOf(targetId);
        order.splice(position === 'after' ? at + 1 : at, 0, id);
        const next = { ...prev, order };
        writeColumnLayout(layoutId, next);
        return next;
      });
    },
    [layoutId],
  );

  const resetToDefault = useCallback(() => {
    clearColumnLayout(layoutId);
    setState({ order: [...allColumnIds], hidden: [...defaultHidden], widths: {} });
  }, [layoutId, allColumnIds, defaultHidden]);

  const widthOf = useCallback((id: string) => state.widths?.[id] ?? null, [state.widths]);

  /**
   * Живая ширина сразу нескольких колонок (перетаскивание границы, владелец
   * 10.12.2026): колонки справа забирают/отдают освободившееся место, поэтому
   * ширины приходят пачкой. Диапазон — тот же, что у одиночной ширины.
   */
  const setWidthsLive = useCallback((widths: Record<string, number>) => {
    setState((prev) => {
      const next = { ...prev, widths: { ...prev.widths } };
      let changed = false;
      for (const [id, px] of Object.entries(widths)) {
        if (!id) continue;
        const w = Math.max(48, Math.min(1200, Math.round(px)));
        if (!Number.isFinite(w)) continue;
        if (next.widths[id] === w) continue;
        next.widths[id] = w;
        changed = true;
      }
      return changed ? next : prev;
    });
  }, []);

  const setWidthLive = useCallback(
    (id: string, px: number) => {
      setWidthsLive({ [id]: px });
    },
    [setWidthsLive],
  );

  const commitWidths = useCallback(() => {
    setState((prev) => {
      writeColumnLayout(layoutId, prev);
      return prev;
    });
  }, [layoutId]);

  const clearWidth = useCallback(
    (id: string) => {
      setState((prev) => {
        if (!(prev.widths && id in prev.widths)) return prev;
        const widths = { ...prev.widths };
        delete widths[id];
        const next = { ...prev, widths };
        writeColumnLayout(layoutId, next);
        return next;
      });
    },
    [layoutId],
  );

  return {
    order: state.order,
    hidden: hiddenSet,
    isVisible: (id: string) => !hiddenSet.has(id),
    setVisible,
    moveColumn,
    moveColumnTo,
    resetToDefault,
    widthOf,
    setWidthLive,
    setWidthsLive,
    commitWidths,
    clearWidth,
  };
}
