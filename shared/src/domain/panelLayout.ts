// Раскладка переставляемого ряда: порядок + состав (что в ряду, что под спойлером).
//
// ОДНА модель на все переставляемые ряды программы (промт КАРМАНА #281):
//  - ряд управляющих кнопок списка (`ui/components/PageToolbar.tsx`);
//  - ряд плашек выбранных значений фильтра (`ui/components/FacetFilter.tsx`).
//
// Раньше «порядок + закреплённые + скрытые» жили только у вкладок меню
// (`uiShellV2.ts` → `V2ButtonLayout`), и вторая копия правила для кнопок тулбара
// была бы ровно тем «вторым колесом», которого проект не заводит. Поэтому
// модель — здесь, а хранилище — рядом с раскладкой колонок (`columnLayouts`
// в профиле пользователя): один ключ, одна форма, одна граница.
//
// Ключи у рядов РАЗНЫЕ (у кнопок тулбара — свои, у плашек — свои), а правило —
// одно: тот же порядок, тот же спойлер, та же правая кнопка мыши.
//
// Что в модели:
//  - `order` — полный порядок ВСЕХ элементов ряда (включая спрятанные под спойлер);
//  - `hidden` — те, что сейчас под спойлером (в ряду их не видно, но в `order` они есть,
//    поэтому «вернуть на место» возвращает элемент туда, где он стоял).
//
// Устойчивость к чужим id: элемент, которого ряд больше не знает, молча выбрасывается
// (релиз добавил/убрал кнопку — чужая запись не должна ломать ряд).

/** Одна раскладка: порядок ряда + состав (что под спойлером). */
export type PanelLayoutEntry = {
  /** Полный порядок элементов ряда, включая спрятанные под спойлер. */
  order: string[];
  /** Элементы под спойлером (в ряду не видны). */
  hidden: string[];
  /** Штамп последней правки — граница LWW для синхронизации между машинами. */
  updatedAt: number;
};

/** Потолки: раскладка — часть профиля пользователя, а профиль едет на сервер. */
export const PANEL_LAYOUT_MAX_IDS = 200;
export const PANEL_LAYOUT_MAX_ID_LEN = 120;
export const PANEL_LAYOUT_MAX_LAYOUTS = 200;

function sanitizeId(value: unknown): string {
  return String(value ?? '').trim().slice(0, PANEL_LAYOUT_MAX_ID_LEN);
}

function sanitizeIdList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    const id = sanitizeId(item);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= PANEL_LAYOUT_MAX_IDS) break;
  }
  return out;
}

/** Одна раскладка из сырья; `null` — запись битая, её лучше не принимать. */
export function sanitizePanelLayoutEntry(raw: unknown): PanelLayoutEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { order?: unknown; hidden?: unknown; updatedAt?: unknown };
  const updatedAt = Number(r.updatedAt);
  return {
    order: sanitizeIdList(r.order),
    hidden: sanitizeIdList(r.hidden),
    updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? Math.floor(updatedAt) : 0,
  };
}

/** Все раскладки профиля: `layoutId` → раскладка. */
export function sanitizePanelLayouts(raw: unknown): Record<string, PanelLayoutEntry> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, PanelLayoutEntry> = {};
  let n = 0;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const layoutId = sanitizeId(key);
    if (!layoutId) continue;
    const entry = sanitizePanelLayoutEntry(value);
    if (!entry) continue;
    out[layoutId] = entry;
    n += 1;
    if (n >= PANEL_LAYOUT_MAX_LAYOUTS) break;
  }
  return out;
}

/**
 * Порядок ряда по сохранённой записи: чужие id выбрасываются, недостающие
 * дописываются в конец (в порядке умолчания). Элемент, добавленный в код после
 * того, как оператор настроил ряд, встаёт в конец и не ломает чужую раскладку.
 */
export function normalizePanelOrder(persisted: readonly string[], allIds: readonly string[]): string[] {
  const known = new Set(allIds);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of persisted) {
    if (!known.has(id) || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  for (const id of allIds) {
    if (seen.has(id)) continue;
    result.push(id);
  }
  return result;
}

/** Готовая раскладка ряда: порядок + состав под спойлером. */
export type PanelLayoutState = {
  order: string[];
  hidden: string[];
};

/**
 * Раскладка, применённая к текущему набору элементов ряда.
 * `entry === null` — сохранённого ряда нет: порядок умолчания, спойлер пуст.
 */
export function applyPanelLayout(entry: PanelLayoutEntry | null, allIds: readonly string[]): PanelLayoutState {
  const order = normalizePanelOrder(entry?.order ?? [], allIds);
  const known = new Set(order);
  const hidden = (entry?.hidden ?? []).filter((id) => known.has(id));
  return { order, hidden };
}

/**
 * Поставить элемент НА МЕСТО указанного (перетаскивание мышью).
 *
 * ⚠️ Промт КАРМАНА #881: элемент встаёт на ИСХОДНУЮ позицию цели, а остальные
 * сдвигаются. Прежде было «вставить перед целью в массиве, из которого источник уже
 * убран», и бросок на ПРАВОГО соседа давал исходный порядок: источник удалялся, цель
 * сдвигалась на один влево, а вставка по старому индексу ставила источник обратно.
 * Выглядело это как «плашка мышью не перетаскивается» — а тянуть плашку на соседнюю
 * самое естественное дело.
 */
export function movePanelItem(order: readonly string[], id: string, targetId: string): string[] {
  const from = order.indexOf(id);
  const target = order.indexOf(targetId);
  if (from < 0 || target < 0) return [...order];
  const next = [...order];
  next.splice(from, 1);
  next.splice(target, 0, id);
  return next;
}

/** Сдвинуть элемент на шаг (клавиатурный режим: ←/→). */
export function shiftPanelItem(order: readonly string[], id: string, direction: -1 | 1): string[] {
  const index = order.indexOf(id);
  if (index < 0) return [...order];
  const target = index + direction;
  if (target < 0 || target >= order.length) return [...order];
  const next = [...order];
  const tmp = next[index]!;
  next[index] = next[target]!;
  next[target] = tmp;
  return next;
}

/** Отправить элемент под спойлер (в ряду его больше нет, но в `order` он остаётся). */
export function hidePanelItem(state: PanelLayoutState, id: string): PanelLayoutState {
  if (state.hidden.includes(id)) return state;
  return { order: [...state.order], hidden: [...state.hidden, id] };
}

/**
 * Вернуть элемент из спойлера в ряд. `targetId` — куда поставить (перетаскивание
 * мышью); без него элемент встаёт на своё прежнее место в порядке.
 */
export function showPanelItem(state: PanelLayoutState, id: string, targetId?: string): PanelLayoutState {
  if (!state.hidden.includes(id)) return state;
  const hidden = state.hidden.filter((x) => x !== id);
  const order = targetId ? movePanelItem(state.order, id, targetId) : [...state.order];
  return { order, hidden };
}
