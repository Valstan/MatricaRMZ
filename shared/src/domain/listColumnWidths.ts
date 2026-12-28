/**
 * Ширина колонок списка — по содержимому, а не по заголовку (владелец 09.12.2026,
 * голосовой заказ: «по заголовкам колонок в списках не надо ориентировать ширину
 * колонки, нужно её оптимизировать по содержимому… чтобы самым важным колонкам
 * побольше места оставлялось… длинные номера контрактов при этом могут сжиматься»).
 *
 * Правило живёт в общем доменном слое (`shared/`), рядом с кодом каталога и печати:
 * клиент, веб-админ и печатная раскладка считают ширины ОДНИМ правилом, и оно
 * тестируется без DOM.
 *
 * **Ядро безразмерное.** Числа — просто «единицы ширины»: на экране это `ch`
 * (ширина цифры «0» шрифтом таблицы, та же единица, что в CSS-переменной
 * `--ui-list-col-N-max-ch`), на бумаге — миллиметры. Правило одно, а контейнер
 * у каждого свой: экран (окно программы) и лист (A4).
 *
 * Что делает ядро:
 *
 * - **ограничения** — у каждой колонки есть минимум (значение не схлопывается в ниточку)
 *   и максимум (одна колонка не забирает всё место);
 * - **приоритет** — важные колонки (наименования) получают больше места, а длинные
 *   номера и прочие «технические» значения сжимаются первыми;
 * - **итог** — сумма ширин ≤ ширины контейнера, поэтому горизонтальная прокрутка
 *   не появляется. Если даже по минимумам не влезает — план помечает это флагом
 *   `overflow` (редкий случай: переполнение с прокруткой допустимо).
 *
 * Модуль чистый: DOM не знает, измерение содержимого — на стороне рендерера (см.
 * `electron-app/src/renderer/src/ui/hooks/useAdaptiveListTables.ts`).
 *
 * **Отношение к планшетной укладке.** У планшета (`electron-app/src/renderer/src/ui/utils/
 * tabletListFit.ts`) своя политика: там колонки, которым не хватило места, ещё и
 * СВОРАЧИВАЮТСЯ (прячутся). Эта задача — общий ЭКРАННЫЙ план: колонки не прячутся,
 * а ужимаются. Распределение ширин (сжатие, минимумы, приоритет) — здесь одно на
 * обе политики: планшетный план зовёт `fitColumnWidthsToWidth`, а сворачивание
 * колонок делает сам.
 */

/** Вид данных в колонке — тот же набор, что у `data-col-kind` в разметке. */
export type ListColumnWidthKind = 'flag' | 'num' | 'date' | 'name' | 'text' | 'thumbs' | 'rownum' | 'other';

/**
 * Минимальная ширина колонки, ch: ниже неё значение схлопывается в ниточку.
 * Числа — те же, что у планшетной укладки (`FIT_MIN_CH`), чтобы правило «полосы»
 * у таблиц было одно.
 */
export const LIST_COLUMN_MIN_CH: Record<ListColumnWidthKind, number> = {
  name: 10,
  text: 8,
  num: 6,
  date: 7,
  flag: 5,
  thumbs: 6,
  rownum: 3,
  other: 8,
};

/**
 * Максимальная ширина колонки, ch: за ней колонка лучше сжимается, чем забирает экран.
 * Наименованиям разрешено больше (им важно читаться), служебным — меньше.
 */
export const LIST_COLUMN_MAX_CH: Record<ListColumnWidthKind, number> = {
  name: 100,
  text: 80,
  num: 16,
  date: 14,
  flag: 8,
  thumbs: 12,
  rownum: 5,
  other: 32,
};

/**
 * Потолок для цифровой колонки. Номер контракта — это два десятка цифр: в такую
 * ширину он не влезает никогда, поэтому длинный номер сжимается до читаемого
 * предела, а полное значение остаётся в подсказке при наведении.
 */
export const LIST_COLUMN_NUMERIC_MAX_CH = 16;

/**
 * Жёсткий пол ширины колонки, ch. Ниже — «полоска»: значение нечитаемо, толку от
 * такой колонки нет. До этого пола минимумы ужимаются пропорционально.
 */
export const LIST_COLUMN_HARD_MIN_CH = 4;

/**
 * Насколько колонка готова отдать место при нехватке ширины: больше — охотнее.
 *
 * Наименования отдают меньше всего (сначала ужимаются номера и даты), единица —
 * обычная манера: чем больше вес, тем охотнее колонка расступается.
 */
export const LIST_COLUMN_SHRINK_EAGERNESS: Record<ListColumnWidthKind, number> = {
  name: 0.35,
  text: 1,
  num: 1.5,
  date: 1.5,
  flag: 1.5,
  thumbs: 1.2,
  rownum: 1.5,
  other: 1,
};

/** Порядок, в котором колонки получают СВОБОДНОЕ место, когда ширины хватает. */
export const LIST_COLUMN_SURPLUS_ORDER: ListColumnWidthKind[] = [
  'name',
  'text',
  'other',
  'num',
  'date',
  'thumbs',
  'flag',
  'rownum',
];

/**
 * Колонка во входе планировщика. Все размеры — в единицах вызывающей стороны
 * (ch на экране, мм на бумаге).
 */
export type ListColumnWidthCandidate = {
  /** Номер колонки в таблице, 1-based (как `nth-child`). */
  index: number;
  /** Естественная ширина по содержимому. */
  natural: number;
  /** Ниже этой ширины значение схлопывается в ниточку. */
  min: number;
  /** Выше этой ширины колонка лучше сжимается, чем забирает место. */
  max: number;
  /**
   * Насколько колонка готова отдать место при нехватке: больше — охотнее.
   * 1 — обычная манера; наименованиям задаётся меньше (см. `LIST_COLUMN_SHRINK_EAGERNESS`).
   */
  eagerness?: number;
  /**
   * Кому отдавать СВОБОДНОЕ место, когда ширины хватает. Больше — важнее:
   * наименование получает остаток прежде, чем дата.
   */
  surplusPriority?: number;
};

/** Результат планирования ширин. */
export type ListColumnWidthPlan = {
  /** Ширина каждой колонки (ключ — номер колонки, 1-based). */
  widths: Record<number, number>;
  /** Сумма ширин. */
  total: number;
  /** Доступная ширина (0 — ширина неизвестна, план не трогает ничего). */
  available: number;
  /**
   * Не влезло даже по минимумам: остаётся переполнение с горизонтальной
   * прокруткой. Редкий случай — узкое окно при многих колонках.
   */
  overflow: boolean;
};

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

/**
 * Текст «цифровой» — по доле цифр без знаков препинания (номер контракта, сумма,
 * количество). Такая колонка сжимается охотче текстовой.
 */
export function isNumericText(value: string): boolean {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return false;
  const stripped = text.replace(/[\s.,:%/\\+=()-]/g, '');
  if (!stripped) return false;
  const digits = stripped.replace(/\D/g, '').length;
  return digits / stripped.length >= 0.75;
}

/** Естественная ширина колонки: содержимое, обрезанное по минимуму и максимуму. */
export function naturalColumnWidth(candidate: ListColumnWidthCandidate): number {
  const min = Math.min(candidate.min, candidate.max);
  return clamp(candidate.natural, min, candidate.max);
}

/**
 * Раздать ширины колонок по ширине контейнера.
 *
 * - Если содержимое шире контейнера — колонки ужимаются: сначала те, кто готов
 *   отдать место (цифровые и технические), наименования — последними.
 * - Если содержимое уже — свободное место достаётся важным колонкам
 *   (`surplusPriority`): «важным колонкам побольше места». Печать этого не делает
 *   (лист печатается как есть) — там `distributeSurplus: false`.
 * - Если не влезает даже по минимумам — план помечает это флагом `overflow`.
 *   **Экран** при этом ужимает минимумы пропорционально (`scaleMinimums: true`):
 *   горизонтальная прокрутка в списке — главная жалоба владельца (09.12.2026), и
 *   список должен помещаться в окно. **Печать** минимумы держит: на бумаге колонки,
 *   которым не хватило места, называются вслух, а не сжимаются в ниточку.
 */
export function fitColumnWidthsToWidth(
  columns: readonly ListColumnWidthCandidate[],
  available: number,
  options?: { distributeSurplus?: boolean; scaleMinimums?: boolean },
): ListColumnWidthPlan {
  const cols = [...columns].sort((a, b) => a.index - b.index);
  const widths: Record<number, number> = {};
  for (const col of cols) widths[col.index] = naturalColumnWidth(col);

  const total = () => Object.values(widths).reduce((sum, w) => sum + w, 0);

  // Ширина неизвестна — ничего не режем: план без изменений.
  if (!Number.isFinite(available) || available <= 0 || cols.length === 0) {
    return { widths, total: total(), available: 0, overflow: false };
  }

  const minsOf = (mins: Map<number, number>): Map<number, number> => {
    const out = new Map<number, number>();
    for (const col of cols) out.set(col.index, Math.min(mins.get(col.index) ?? 0, col.max));
    return out;
  };
  const baseMins = new Map<number, number>();
  for (const col of cols) baseMins.set(col.index, Math.min(col.min, col.max));

  /** Ужимает колонки под ширину контейнера, не нарушая минимумы. */
  const shrink = (mins: Map<number, number>): number => {
    let deficit = total() - available;
    // Ужимаем по кругу: сначала пропорционально запасу над минимумом (широкие отдают
    // больше), затем — дорезанием самой широкой. Минимум не нарушается.
    for (let guard = 0; deficit > 0 && guard < 64; guard += 1) {
      const slack = cols.map((col) => Math.max(0, (widths[col.index] ?? 0) - (mins.get(col.index) ?? 0)));
      const weighted = slack.map((s, i) => s * (cols[i]!.eagerness ?? 1));
      const weightedTotal = weighted.reduce((a, b) => a + b, 0);
      if (weightedTotal <= 0) break;
      let moved = 0;
      for (let i = 0; i < cols.length; i += 1) {
        const col = cols[i]!;
        const min = mins.get(col.index) ?? 0;
        const w = widths[col.index] ?? min;
        if (w <= min) continue;
        const share = Math.min(w - min, Math.round((deficit * (weighted[i] ?? 0)) / weightedTotal));
        if (share <= 0) continue;
        widths[col.index] = w - share;
        moved += share;
      }
      deficit -= moved;
      if (moved === 0) {
        // Дорезаем самую широкую по единице — до тех пор, пока есть что резать.
        let idx = -1;
        let widest = -1;
        for (const col of cols) {
          const min = mins.get(col.index) ?? 0;
          const w = widths[col.index] ?? 0;
          if (w <= min) continue;
          if (w > widest) {
            widest = w;
            idx = col.index;
          }
        }
        if (idx < 0) break;
        widths[idx] = (widths[idx] ?? 0) - 1;
        deficit -= 1;
      }
    }
    return deficit;
  };

  let deficit = shrink(minsOf(baseMins));

  if (deficit > 0 && options?.scaleMinimums === true) {
    // По минимумам не влезает: узкое окно при многих колонках. Минимумы ужимаются
    // ПРОПОРЦИОНАЛЬНО — иначе список уехал бы вбок (жалоба владельца 09.12.2026),
    // а это главное требование владельца. Жёсткий пол не даёт колонке схлопнуться в полоску.
    const minSum = cols.reduce((sum, col) => sum + (baseMins.get(col.index) ?? 0), 0);
    const factor = minSum > 0 ? available / minSum : 1;
    const scaled = new Map<number, number>();
    for (const col of cols) {
      const base = baseMins.get(col.index) ?? 0;
      scaled.set(col.index, Math.max(LIST_COLUMN_HARD_MIN_CH, Math.floor(base * factor)));
    }
    deficit = shrink(minsOf(scaled));
  }

  const overflow = deficit > 0;

  // Свободное место (если содержимое уже контейнера) достаётся важным колонкам.
  // Печать это не делает (лист печатается как есть) — там distributeSurplus: false.
  let surplus = available - total();
  if (options?.distributeSurplus !== false && surplus > 0) {
    const byPriority = [...cols].sort(
      (a, b) => (b.surplusPriority ?? 0) - (a.surplusPriority ?? 0) || a.index - b.index,
    );
    for (const col of byPriority) {
      if (surplus <= 0) break;
      const max = Math.max(baseMins.get(col.index) ?? 0, col.max);
      const w = widths[col.index] ?? 0;
      const room = Math.max(0, max - w);
      if (room <= 0) continue;
      const add = Math.min(room, surplus);
      widths[col.index] = w + add;
      surplus -= add;
    }
  }

  return { widths, total: total(), available, overflow };
}

/**
 * Границы и приоритет колонки по виду данных — экранная политика (ch).
 *
 * Вызывающий (рендерер) приносит измеренную ширину содержимого; границы,
 * потолок для цифровых колонок и приоритет — отсюда.
 */
export function screenColumnBounds(kind: ListColumnWidthKind, numeric: boolean): {
  min: number;
  max: number;
  eagerness: number;
  surplusPriority: number;
} {
  const max = numeric ? Math.min(LIST_COLUMN_MAX_CH[kind], LIST_COLUMN_NUMERIC_MAX_CH) : LIST_COLUMN_MAX_CH[kind];
  return {
    min: LIST_COLUMN_MIN_CH[kind],
    max,
    eagerness: LIST_COLUMN_SHRINK_EAGERNESS[kind],
    // Наименования получают свободное место прежде всех: в порядке раздачи наименование
    // стоит первым, а приоритет тем больше, чем раньше колонка в этом порядке.
    surplusPriority: LIST_COLUMN_SURPLUS_ORDER.length - LIST_COLUMN_SURPLUS_ORDER.indexOf(kind),
  };
}
