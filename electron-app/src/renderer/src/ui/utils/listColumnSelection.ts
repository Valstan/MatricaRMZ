/**
 * Раскладка печати: что мастер печати печатает, в каком порядке и с какими
 * параметрами отображения.
 *
 * Источник правды — раскладка СПИСКА оператора:
 *  - состав и порядок колонок — `hooks/columnLayoutStore.ts` (`order`, `hidden`);
 *  - сортировка и группировка — состояние списка (`sortKey`, `sortDir`, `groupBy`).
 *
 * Мастер печати эту раскладку ИСПОЛЬЗУЕТ и ПОМНИТ её: в своей записи и в шаблоне
 * печатной формы. Правило владельца (10.12.2026): «что видит оператор на экране, то
 * и должно выводиться» — на лист, в Word, в Excel, при выгрузке и при копировании в
 * буфер обмена.
 *
 * Поэтому порядок колонок печати — это порядок колонок СПИСКА, а не порядок их
 * объявления в коде страницы. Раньше мастер печати брал порядок объявления
 * (`props.columns.filter(...)`), и перестановка колонок мышью до печати не доезжала
 * вовсе.
 *
 * Хранение — `localStorage` по ключу страницы (`list:<x>:printFields`). Одна запись
 * на печать, файл и почту: своего второго набора у кнопок выгрузки нет, иначе лист
 * и файл разъедутся по колонкам.
 *
 * **Что запись значит.** Это не «набор колонок печати», а ОТСТУПЛЕНИЯ от раскладки
 * списка:
 *  - `off` — колонки, снятые оператором в мастере печати (в списке они видимы);
 *  - `on` — колонки, включённые оператором в мастере (в списке их нет).
 * Всё остальное — как в списке: убрали в списке → не печатается; переставили в
 * списке → так и печатается.
 */

export type PrintSortState = {
  /** Поле сортировки списка — как оно названо в списке. */
  key: string;
  /** Направление сортировки. */
  dir: 'asc' | 'desc';
};

/**
 * Раскладка печати, версия 2.
 *
 * Версия 1 — простой массив id: «набор колонок печати». Переносится при чтении
 * (см. `readPrintListLayout`): старый набор = новые «снятое» + «включённое».
 */
export type PrintListLayout = {
  v: 2;
  /** Колонки, снятые оператором в мастере печати. */
  off: string[];
  /** Колонки, включённые оператором в мастере печати (в списке их нет). */
  on: string[];
  /** Сортировка списка, под которой печатали. */
  sort?: PrintSortState;
  /** Группировка списка, под которой печатали. */
  groupBy?: string;
};

const LAYOUT_VERSION = 2;

function uniqueIds(values: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const value of values) {
    const id = String(value ?? '').trim();
    if (!id || out.includes(id)) continue;
    out.push(id);
  }
  return out;
}

function parseSort(value: unknown): PrintSortState | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as { key?: unknown; dir?: unknown };
  const key = String(raw.key ?? '').trim();
  if (!key) return undefined;
  const dir = raw.dir === 'desc' ? 'desc' : 'asc';
  return { key, dir };
}

/**
 * Запись раскладки печати из хранилища.
 *
 * Легаси-запись (массив id — «набор колонок печати») переносится **без потерь**:
 * старый набор = (видимые в списке − снятые) ∪ включённые. Колонка, которая в
 * старом наборе была, но в списке уже не видна, в печать не возвращается: убрали
 * в списке — значит, не печатается (правило владельца). Вернуть её оператор может
 * сам, включив в мастере.
 */
export function readPrintListLayout(
  storageKey: string,
  screenColumnIds: readonly string[] = [],
): PrintListLayout | null {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(storageKey);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const legacy = uniqueIds(parsed);
      return {
        v: LAYOUT_VERSION,
        // Снятые: видимые в списке, которых не было в старом наборе печати.
        off: screenColumnIds.filter((id) => !legacy.includes(id)),
        // Включённые: колонки старого набора, которых в списке уже нет, не
        // возвращаются — убрали в списке, значит, не печатается.
        on: [],
      };
    }
    if (!parsed || typeof parsed !== 'object') return null;
    const obj = parsed as Partial<PrintListLayout> & { v?: unknown };
    const sort = parseSort(obj.sort);
    const groupBy = typeof obj.groupBy === 'string' && obj.groupBy.trim() ? obj.groupBy.trim() : undefined;
    return {
      v: LAYOUT_VERSION,
      off: uniqueIds(Array.isArray(obj.off) ? obj.off : []),
      on: uniqueIds(Array.isArray(obj.on) ? obj.on : []),
      ...(sort ? { sort } : {}),
      ...(groupBy ? { groupBy } : {}),
    };
  } catch {
    return null;
  }
}

/** Записать раскладку печати. */
export function writePrintListLayout(storageKey: string, layout: PrintListLayout): void {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(layout));
  } catch {
    // localStorage недоступен — выбор просто не переживёт перезапуск.
  }
}

/**
 * Колонки, которые печатает мастер: состав и порядок.
 *
 * Порядок — порядок колонок СПИСКА (`visibleColumnIds` приходит именно в нём:
 * страница собирает его из `columnLayout.order`). Колонки, включённые в мастере и
 * которых нет в списке, идут в конце.
 *
 * **Пустой набор — это поломка, а не замысел.** Если запись мастера (например, старая
 * легаси-запись, перенесённая из прежнего формата) закрыла собой все видимые колонки,
 * оператор получил бы пустую печатную форму без всяких объяснений. Поэтому пустой
 * результат лечится: печатаем то, что видно в списке.
 */
export function resolvePrintColumnIds(config: {
  storageKey: string;
  columns: readonly { id: string }[];
  visibleColumnIds: readonly string[];
}): string[] {
  const known = new Set(config.columns.map((c) => c.id));
  const visible = config.visibleColumnIds.filter((id) => known.has(id));
  const stored = readPrintListLayout(config.storageKey, visible);
  if (!stored) {
    // Записи нет — печатаем ровно то, что видно в списке, и в его порядке.
    return visible.length > 0 ? visible : config.columns.slice(0, 5).map((c) => c.id);
  }
  const off = new Set(stored.off);
  const result: string[] = [];
  for (const id of visible) {
    if (off.has(id)) continue;
    result.push(id);
  }
  for (const id of stored.on) {
    if (!known.has(id) || result.includes(id)) continue;
    result.push(id);
  }
  // Набор пуст — печатать нечего: отдаём видимые колонки, чтобы форма не была пустой.
  if (result.length === 0 && visible.length > 0) return [...visible];
  return result;
}

/**
 * Запомнить набор колонок печати (он же — набор выгрузки).
 *
 * Запоминаются не «текущие колонки печати», а ОТСТУПЛЕНИЯ от раскладки списка:
 * что оператор снял в мастере (`off`) и что включил (`on`). Всё остальное — как в
 * списке, поэтому убранная в списке колонка не возвращается, а перестановка в
 * списке доезжает до печати.
 */
export function persistPrintColumnIds(
  storageKey: string,
  ids: readonly string[],
  screenColumnIds: readonly string[],
): void {
  const wanted = new Set(ids);
  const screen = new Set(screenColumnIds);
  const current = readPrintListLayout(storageKey, screenColumnIds);
  // Отклонения не пересобираются с нуля, а ДОБАВЛЯЮТСЯ к прежним: снятая в мастере
  // колонка остаётся снятой и после того, как её убрали из списка (иначе вернули бы
  // её обратно на печать при следующем возврате в список).
  const off = [
    ...new Set([
      ...(current?.off ?? []).filter((id) => !wanted.has(id)),
      ...screenColumnIds.filter((id) => !wanted.has(id)),
    ]),
  ];
  const on = [
    ...new Set([
      ...(current?.on ?? []).filter((id) => wanted.has(id)),
      ...ids.filter((id) => !screen.has(id)),
    ]),
  ];
  writePrintListLayout(storageKey, {
    v: LAYOUT_VERSION,
    off,
    on,
    ...(current?.sort ? { sort: current.sort } : {}),
    ...(current?.groupBy ? { groupBy: current.groupBy } : {}),
  });
}

/**
 * Запомнить параметры отображения (сортировку и группировку) рядом с набором
 * колонок: одна запись — одна раскладка.
 */
export function persistPrintListLayout(
  storageKey: string,
  patch: { sort?: PrintSortState; groupBy?: string },
  screenColumnIds: readonly string[] = [],
): void {
  const current = readPrintListLayout(storageKey, screenColumnIds);
  const sort = patch.sort ?? current?.sort;
  const groupBy = patch.groupBy ?? current?.groupBy;
  writePrintListLayout(storageKey, {
    v: LAYOUT_VERSION,
    off: current?.off ?? [],
    on: current?.on ?? [],
    ...(sort ? { sort } : {}),
    ...(groupBy ? { groupBy } : {}),
  });
}
