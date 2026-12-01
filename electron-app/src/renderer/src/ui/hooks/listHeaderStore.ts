import React from 'react';

/**
 * Состояние сворачивания шапки списка (промт КАРМАНА #493).
 *
 * Шапка списка двигателей состоит из трёх частей — управляющие кнопки, фильтры и шаблоны —
 * и сворачивается по частям и целиком. Это настройка ИНТЕРФЕЙСА оператора, а не общее
 * правило программы: сворачивание шапки на планшете — это решение того, кто работает за
 * этой машиной.
 *
 * Где живёт состояние и почему именно так:
 *
 *  - **В `localStorage`, а не в `sessionStorage`.** Критерий приёмки: сворачивание переживает
 *    перезапуск программы и её обновление. Сессия закрылась — а панетка осталась свёрнутой.
 *  - **Ключ с id оператора.** На общей рабочей станции настройка одного оператора не должна
 *    уезжать другому (та же логика, что у раскладок рядов в `panelLayoutStore.ts`).
 *  - **НЕ роумится профилем.** Профиль уезжает на другой компьютер, а критерий приёмки —
 *    «на другой машине шапка в исходном состоянии». Поэтому здесь только локальное хранилище,
 *    в отличие от `panelLayouts`/`reportFilterTemplates`, которые в профиле едут.
 *
 * Часть «фильтры» сворачивается общим механизмом (`facetPanelStore.ts` + `FacetPanelToggle`):
 * своё состояние раскрытости у экрана запрещено сторожем `FacetFilter.guard.test.ts`.
 */

export type ListHeaderPart = 'toolbar' | 'templates';

export type ListHeaderState = {
  /** Шапка свёрнута целиком: на экране остаются кнопки шаблонов и сам список. */
  collapsedAll: boolean;
  /** Какая часть шапки свёрнута (по кнопке оператора). */
  parts: Record<ListHeaderPart, boolean>;
};

const STORAGE_PREFIX = 'matrica:listHeader:';

/** Событие, которым страница узнаёт, что состояние шапки изменилось (в этой же вкладке). */
export const LIST_HEADER_CHANGE_EVENT = 'matrica:list-header-changed';

/** Исходное состояние: шапка развёрнута, все части на месте. */
export function createDefaultListHeaderState(): ListHeaderState {
  return { collapsedAll: false, parts: { toolbar: false, templates: false } };
}

/** Ключ состояния: свой у оператора и у списка. */
export function listHeaderKey(userId: string | undefined, listKey: string): string {
  const user = String(userId ?? '').trim() || 'guest';
  return `${STORAGE_PREFIX}${user}:${listKey}`;
}

function parseState(raw: string | null): ListHeaderState | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ListHeaderState>;
    const parts = (parsed?.parts ?? {}) as Partial<Record<ListHeaderPart, boolean>>;
    return {
      collapsedAll: parsed?.collapsedAll === true,
      parts: {
        toolbar: parts?.toolbar === true,
        templates: parts?.templates === true,
      },
    };
  } catch {
    return null;
  }
}

/** Состояние шапки из хранилища; битое значение — исходное (шапка развёрнута). */
export function readListHeaderState(userId: string | undefined, listKey: string): ListHeaderState {
  try {
    const parsed = parseState(window.localStorage.getItem(listHeaderKey(userId, listKey)));
    return parsed ?? createDefaultListHeaderState();
  } catch {
    return createDefaultListHeaderState();
  }
}

/** Записать состояние шапки и сообщить об этом странице. */
export function writeListHeaderState(userId: string | undefined, listKey: string, state: ListHeaderState): void {
  try {
    window.localStorage.setItem(listHeaderKey(userId, listKey), JSON.stringify(state));
    window.dispatchEvent(new CustomEvent(LIST_HEADER_CHANGE_EVENT, { detail: { userId, listKey } }));
  } catch {
    // Хранилище недоступно — состояние живёт до перезагрузки окна.
  }
}

/**
 * Хук страницы: состояние шапки и переключатели.
 *
 * `collapsedAll` — шапка свёрнута целиком; `parts` — какая часть свёрнута отдельно.
 */
export function useListHeaderState(args: { userId?: string; listKey: string }) {
  const userId = args.userId ?? '';
  const listKey = args.listKey;
  const [state, setState] = React.useState<ListHeaderState>(() => readListHeaderState(userId, listKey));

  React.useEffect(() => {
    setState(readListHeaderState(userId, listKey));
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<{ userId?: string; listKey?: string }>).detail;
      // Чужой список или чужой оператор — не наше состояние.
      if (detail && (detail.listKey !== listKey || (detail.userId ?? '') !== userId)) return;
      setState(readListHeaderState(userId, listKey));
    };
    window.addEventListener(LIST_HEADER_CHANGE_EVENT, onChange);
    return () => window.removeEventListener(LIST_HEADER_CHANGE_EVENT, onChange);
  }, [userId, listKey]);

  const commit = React.useCallback(
    (next: ListHeaderState) => {
      setState(next);
      writeListHeaderState(userId, listKey, next);
    },
    [userId, listKey],
  );

  const togglePart = React.useCallback(
    (part: ListHeaderPart) => {
      setState((prev) => {
        const next: ListHeaderState = { ...prev, parts: { ...prev.parts, [part]: !prev.parts[part] } };
        writeListHeaderState(userId, listKey, next);
        return next;
      });
    },
    [userId, listKey],
  );

  const toggleAll = React.useCallback(() => {
    setState((prev) => {
      const next: ListHeaderState = { ...prev, collapsedAll: !prev.collapsedAll };
      writeListHeaderState(userId, listKey, next);
      return next;
    });
  }, [userId, listKey]);

  return {
    collapsedAll: state.collapsedAll,
    parts: state.parts,
    isPartCollapsed: (part: ListHeaderPart) => state.parts[part] === true,
    togglePart,
    toggleAll,
    reset: () => commit(createDefaultListHeaderState()),
  };
}
