import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  applyPanelLayout,
  hidePanelItem,
  movePanelItem,
  shiftPanelItem,
  showPanelItem,
  type PanelLayoutEntry,
  type PanelLayoutState,
} from '@matricarmz/shared';

import {
  PANEL_LAYOUT_CHANGE_EVENT,
  clearPanelLayout,
  readPanelLayout,
  writePanelLayout,
} from './panelLayoutStore.js';

/**
 * Раскладка переставляемого ряда (промт КАРМАНА #281): порядок + состав
 * (что под спойлером). Одна модель на кнопки панели управления и на плашки
 * фильтров — разные только ключи (`toolbar:…` и `facetchips:…`).
 *
 * Хранение — локальное, по оператору (`panelLayoutStore.ts`), и оно же уезжает
 * в профиль пользователя на сервере: перестановка переживает перезапуск и
 * обновление программы и доезжает до другой машины того же оператора.
 */
export type UsePanelLayoutResult = {
  /** Полный порядок ряда (включая спрятанные под спойлер). */
  order: string[];
  /** Что сейчас под спойлером. */
  hidden: string[];
  isHidden: (id: string) => boolean;
  /** Поставить элемент перед указанным (перетаскивание мышью). */
  moveTo: (id: string, targetId: string) => void;
  /** Сдвинуть элемент на шаг (клавиатурный режим: ←/→). */
  shift: (id: string, direction: -1 | 1) => void;
  /** Отправить элемент под спойлер. */
  hide: (id: string) => void;
  /** Вернуть элемент из спойлера в ряд (мышью — с указанием места). */
  show: (id: string, targetId?: string) => void;
  /** Вернуть порядок и состав по умолчанию. */
  reset: () => void;
};

export function usePanelLayout(layoutId: string, allIds: readonly string[]): UsePanelLayoutResult {
  const [entry, setEntry] = useState<PanelLayoutEntry | null>(() => readPanelLayout(layoutId));
  // Ключи набора могут прийти новым массивом каждый рендер — сравниваем по строке.
  // JSON, а не склейка: ключ элемента может содержать «|» (id ступени — «ступень:значение»).
  const idsKey = JSON.stringify(allIds);

  // Чужая правка раскладки (другая вкладка, гидрация из профиля) — ряды должны
  // увидеть её сразу, а не после перезапуска.
  useEffect(() => {
    function onChange(event: Event) {
      const detail = (event as CustomEvent<{ layoutId?: string }>).detail;
      if (!detail || detail.layoutId !== layoutId) return;
      setEntry(readPanelLayout(layoutId));
    }
    window.addEventListener(PANEL_LAYOUT_CHANGE_EVENT, onChange);
    return () => window.removeEventListener(PANEL_LAYOUT_CHANGE_EVENT, onChange);
  }, [layoutId]);

  const state = useMemo<PanelLayoutState>(
    () => applyPanelLayout(entry, JSON.parse(idsKey) as string[]),
    [entry, idsKey],
  );

  const commit = useCallback(
    (next: PanelLayoutState) => {
      writePanelLayout(layoutId, next);
      setEntry(readPanelLayout(layoutId));
    },
    [layoutId],
  );

  const moveTo = useCallback(
    (id: string, targetId: string) => {
      if (id === targetId) return;
      commit({ ...state, order: movePanelItem(state.order, id, targetId) });
    },
    [commit, state],
  );

  const shift = useCallback(
    (id: string, direction: -1 | 1) => {
      commit({ ...state, order: shiftPanelItem(state.order, id, direction) });
    },
    [commit, state],
  );

  const hide = useCallback(
    (id: string) => {
      commit(hidePanelItem(state, id));
    },
    [commit, state],
  );

  const show = useCallback(
    (id: string, targetId?: string) => {
      commit(showPanelItem(state, id, targetId));
    },
    [commit, state],
  );

  const reset = useCallback(() => {
    clearPanelLayout(layoutId);
    setEntry(readPanelLayout(layoutId));
  }, [layoutId]);

  const hiddenSet = useMemo(() => new Set(state.hidden), [state.hidden]);

  return {
    order: state.order,
    hidden: state.hidden,
    isHidden: (id: string) => hiddenSet.has(id),
    moveTo,
    shift,
    hide,
    show,
    reset,
  };
}
