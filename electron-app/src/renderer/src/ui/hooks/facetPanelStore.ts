import React from 'react';

/**
 * Состояние панели фильтров — общий источник для кнопки «Фильтры» в тулбаре и для самой панели
 * (владелец 25.11.2026, промт КАРМАНА #151; переживание перезапуска — промт КАРМАНА #493).
 *
 * Почему отдельный стор, а не `useListUiState` (`hooks/useListBehavior.ts`): тот читает состояние
 * ОДИН раз при монтировании и на внешние изменения НЕ подписан ⇒ кнопка в тулбаре переключила бы
 * своё состояние, а панель — своё, и они разошлись бы (владелец нажал «Фильтры» — а панель не
 * открылась). Здесь один источник с подпиской: кто переключил, тот и увидел.
 *
 * Ключ — по `usageKey` списка: своя панель у каждого экрана, переживает переход между экранами.
 *
 * Хранилище — `localStorage` (как раскладки рядов в `panelLayoutStore.ts`), а не `sessionStorage`:
 * сворачивание шапки — это настройка интерфейса ОПЕРАТОРА, и она должна переживать перезапуск
 * программы и её обновление (промт КАРМАНА #493, пункт 8). Ключ с id оператора: на общей
 * рабочей станции свёрнутая панель одного оператора не должна уезжать другому.
 */

export type FacetPanelState = {
  /** Панель развёрнута. По умолчанию — да (владелец 24.11.2026: «по умолчанию панель развёрнута»). */
  expanded: boolean;
  /**
   * Сколько ступеней отбора активно. Живёт на кнопке «Фильтры» в тулбаре: свёрнутая панель
   * исчезает с экрана целиком, и без числа оператор не поймёт, почему список короче
   * (ловушка «почему тут не все?» — её уже чинили 12.11.2026).
   */
  activeCount: number;
};

const MEMORY = new Map<string, FacetPanelState>();
const LISTENERS = new Map<string, Set<(state: FacetPanelState) => void>>();

/** Оператор, чьи панели фильтров живут на этой машине (вызывается из App при логине). */
let currentUserId = '';

/** Скоуп ключей: вызывается из App при логине/смене пользователя. */
export function setFacetPanelUser(userId: string): void {
  currentUserId = String(userId ?? '').trim();
}

/** Ключ состояния панели: свой у каждого списка и у каждого оператора. */
export function facetPanelKey(usageKey?: string): string {
  const user = currentUserId || 'guest';
  return `${user}:${usageKey ?? 'facets'}:facetPanel`;
}

function readStored(key: string): FacetPanelState {
  const cached = MEMORY.get(key);
  if (cached) return cached;
  try {
    const raw = window.localStorage.getItem(key);
    const parsed = raw ? (JSON.parse(raw) as Partial<FacetPanelState>) : null;
    const count = Number(parsed?.activeCount);
    return {
      expanded: parsed?.expanded !== false,
      activeCount: Number.isFinite(count) && count > 0 ? count : 0,
    };
  } catch {
    return { expanded: true, activeCount: 0 };
  }
}

function write(key: string, state: FacetPanelState) {
  MEMORY.set(key, state);
  try {
    window.localStorage.setItem(key, JSON.stringify(state));
  } catch {
    // Хранилище недоступно — состояние живёт до перезагрузки окна.
  }
  const listeners = LISTENERS.get(key);
  if (listeners) for (const listener of listeners) listener(state);
}

export function readFacetPanelState(usageKey?: string): FacetPanelState {
  return readStored(facetPanelKey(usageKey));
}

export function setFacetPanelExpanded(usageKey: string | undefined, expanded: boolean): void {
  const key = facetPanelKey(usageKey);
  write(key, { ...readStored(key), expanded });
}

export function toggleFacetPanel(usageKey: string | undefined): void {
  const key = facetPanelKey(usageKey);
  const prev = readStored(key);
  write(key, { ...prev, expanded: !prev.expanded });
}

/** Счётчик активных ступеней публикует панель: она знает свой отбор. */
export function setFacetPanelActiveCount(usageKey: string | undefined, activeCount: number): void {
  const key = facetPanelKey(usageKey);
  const prev = readStored(key);
  if (prev.activeCount === activeCount) return;
  write(key, { ...prev, activeCount });
}

/**
 * Подписка на состояние панели. Ключ — **сырой** `usageKey`, как у всех остальных функций
 * модуля: ключ считается внутри (`facetPanelKey`). Если сюда передать уже посчитанный ключ,
 * подписка встанет на ДРУГОЙ ключ, чем запись, — и панель не получит уведомления (поймано
 * на живом смоуке 25.11.2026: кнопка сворачивала панель, а та не исчезала).
 */
export function subscribeFacetPanel(
  usageKey: string | undefined,
  listener: (state: FacetPanelState) => void,
): () => void {
  const key = facetPanelKey(usageKey);
  const listeners = LISTENERS.get(key) ?? new Set<(state: FacetPanelState) => void>();
  listeners.add(listener);
  LISTENERS.set(key, listeners);
  return () => {
    listeners.delete(listener);
  };
}

/** Хук для кнопки тулбара и для самой панели: одно состояние на обоих. */
export function useFacetPanelState(usageKey?: string) {
  const [state, setState] = React.useState<FacetPanelState>(() => readFacetPanelState(usageKey));

  React.useEffect(() => {
    setState(readFacetPanelState(usageKey));
    return subscribeFacetPanel(usageKey, setState);
  }, [usageKey]);

  return {
    expanded: state.expanded,
    activeCount: state.activeCount,
    setExpanded: (expanded: boolean) => setFacetPanelExpanded(usageKey, expanded),
    toggle: () => toggleFacetPanel(usageKey),
  };
}
