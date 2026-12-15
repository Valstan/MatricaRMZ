/**
 * Палитра каталога производственной программы.
 *
 * Заказ владельца 09.12.2026 (после релиза v3.162.0): цвет нужно довести **до заливки** —
 * вся плашка одноцветная, чтобы было видно, к какому периоду она относится; и внутри
 * одной гаммы — **градации**:
 *
 *   • **год** — синий; соседние годы — разные градации синего;
 *   • **месяц** — зелёный; темнота зависит от сезона (зима темнее, весна светлее, лето
 *     светлее всего, осень снова темнее), а внутри одного года месяцы различимы между собой;
 *   • **половина месяца** — одна гамма, две градации (первая половина темнее, вторая
 *     светлее); пара **общая для всех месяцев** — не «в каждом месяце свой оттенок»;
 *   • **цех** — своя гамма, восемь градаций; в каждой половине месяца набор **полный**
 *     (1..8 по порядку) и в другой половине повторяется — то есть один и тот же цех
 *     в разных половинах получает одну и ту же градацию.
 *
 * **Заказ владельца 09.12.2026 (позже, голосовой): «слишком яркие, слишком насыщенные…
 * нужно сделать постельными, бледными, чтобы чёрный текст на них был виден».**
 *
 * Палитра осталась той же (те же четыре гаммы и тот же порядок градаций), но
 * **приглушение одно на все четыре уровня**:
 *
 *   • **насыщенность** у всех гамм ограничена одним потолком (`SATURATION_CEILING`);
 *   • **светлота** каждой гаммы растягивается в одну общую бледную полосу
 *     (`PALE_BAND`) — порядок градаций внутри гаммы сохраняется, а «год»,
 *     «месяц», «половина» и «цех» бледнеют ОДИНАКОВО;
 *   • **текст на заливке** — тёмный: на бледном фоне контраст с белым ниже, чем с
 *     тёмной краской, поэтому правило «по контрасту» выбирает тёмный текст сам.
 *
 * **Где живёт правило.** Здесь, в общем слое домена (рядом с
 * `productionProgramHierarchy.ts` и `productionProgramPrintLayout.ts`). Компоненты не
 * знают ни одного цвета: они просят тон у домена. Клиент и веб-админ (веб — оболочка над
 * тем же рендерером) считают одно и то же.
 *
 * **Цвета вычисляются, а не перечислены.** Год и месяц — по правилу (индекс в гамме,
 * сезон и позиция месяца в сезоне), а не готовыми значениями: новый месяц или новый год
 * получают свою градацию сами. Единственные «табличные» числа — базы гамм (тон,
 * насыщенность) и параметры сезонов.
 *
 * **Текст на заливке** выбирается по контрасту (WCAG 2.1): из белого и тёмного — тот, у
 * которого выше контраст с заливкой. Иначе текст на тёмной градации стал бы нечитаемым.
 */

/** Уровень узла каталога: год → месяц → половина месяца → цех. */
export type ProductionProgramPaletteLevel = 'year' | 'month' | 'half' | 'shop';

/** Тон плашки: заливка, рамка и текст на ней. */
export type ProductionProgramPaletteTone = {
  /** Заливка плашки (цвет уровня и его градации). */
  background: string;
  /** Рамка плашки — отделяет соседние плишки друг от друга. */
  border: string;
  /** Цвет текста на заливке: белый или тёмный — по контрасту. */
  text: string;
  /**
   * Подложка счётчика на плашке (полупрозрачная).
   *
   * На бледной заливке текст тёмный ⇒ подложка счётчика тоже тёмная, иначе
   * белый кружок «съедает» бледный фон и счётчик перестаёт читаться.
   */
  badge: string;
};

/**
 * Что нужно знать о узле, чтобы посчитать его тон.
 *
 * Поля необязательные: недостающее — деградация к тону уровня «год» (узел нового типа
 * не должен остаться бесцветным).
 */
export type ProductionProgramPaletteTarget = {
  level: ProductionProgramPaletteLevel | string | null | undefined;
  /** Год узла (у года — его год; у месяца и ниже — год родителя). */
  year?: number | null;
  /** Месяц узла (1..12): у месяца и ниже. */
  month?: number | null;
  /** Половина месяца (1 или 2): у половины и цеха. */
  half?: number | null;
  /**
   * Порядковый номер цеха **в своей половине** (1..N) — по нему берётся градация
   * цеховой гаммы. Номер считает домен иерархии: один и тот же цех в разных половинах
   * получает один и тот же номер, поэтому и один и тот же оттенок.
   */
  shopIndex?: number | null;
};

// ────────────────────────────────────────────────────────────
// Гаммы: тон, насыщенность и правило светлоты
// ────────────────────────────────────────────────────────────

/** Год: синяя гамма, восемь градаций по кругу от 2020 года. */
const YEAR_GAMMA = { hue: 218, saturation: 52 } as const;
/** Месяц: зелёная гамма, темнота — по сезону. */
const MONTH_GAMMA = { hue: 152, saturation: 42 } as const;
/** Половина месяца: янтарная гамма, ровно две градации. */
const HALF_GAMMA = { hue: 30, saturation: 82 } as const;
/** Цех: фиолетовая гамма, восемь градаций. */
const SHOP_GAMMA = { hue: 268, saturation: 46 } as const;

/**
 * Приглушение палитры (заказ владельца 09.12.2026, голосовой): «слишком яркие, слишком
 * насыщенные… нужно постельные, бледные, чтобы чёрный текст на них был виден».
 *
 * **Приглушение ОДИНО на все четыре уровня** — иначе «год» стал бы бледным, а
 * «половина месяца» (амбер, насыщенность 82 %) осталась бы кричащей, и владелец
 * увидел бы ровно то, что описал.
 *
 * • `SATURATION_CEILING` — **потолок насыщенности для всех гамм**: цвет гаммы может
 *   быть спокойнее потолка, но громче — никогда.
 * • `PALE_BAND` — **общая бледная полоса по светлоте**: любая гамма целиком лежит в
 *   ней, поэтому «год», «месяц», «половина» и «цех» бледнеют одинаково.
 */
const SATURATION_CEILING = 40;
const PALE_BAND = { min: 64, max: 90 } as const;

/**
 * Градации года: восемь ступеней светлоты. Год берёт ступень по кругу от 2020 года,
 * поэтому **соседние годы всегда различаются** (2027 → 2028: светлая → тёмная).
 */
const YEAR_LIGHTNESS = [28, 33, 38, 43, 48, 53, 58, 63] as const;
/** Год, от которого считается круг градаций. */
const YEAR_PALETTE_BASE = 2020;

/**
 * Сезоны месяца и правило светлоты внутри сезона.
 *
 * Порядок «темнее → светлее»: **зима → осень → весна → лето**. Зима — самая тёмная
 * (заказ владельца), лето — самое светлое, осень — снова темнее весны.
 *
 * Шаг внутри сезона (2) и разные базы дают **12 различных значений на год**: внутри
 * одного года месяцы различимы между собой, а не только по сезону.
 */
const MONTH_SEASONS = {
  winter: { base: 26, step: 2 },
  autumn: { base: 34, step: 2 },
  spring: { base: 42, step: 2 },
  summer: { base: 52, step: 2 },
} as const;

/**
 * Сезон месяца и позиция месяца в сезоне.
 *
 * Месяц в сезоне нужен, чтобы внутри сезона месяцы различались: «декабрь» и «январь» —
 * оба зима, но разные оттенки.
 */
const MONTH_SEASON_OF: ReadonlyArray<{ month: number; season: keyof typeof MONTH_SEASONS; position: number }> = [
  { month: 12, season: 'winter', position: 0 },
  { month: 1, season: 'winter', position: 1 },
  { month: 2, season: 'winter', position: 2 },
  { month: 3, season: 'spring', position: 0 },
  { month: 4, season: 'spring', position: 1 },
  { month: 5, season: 'spring', position: 2 },
  { month: 6, season: 'summer', position: 0 },
  { month: 7, season: 'summer', position: 1 },
  { month: 8, season: 'summer', position: 2 },
  { month: 9, season: 'autumn', position: 0 },
  { month: 10, season: 'autumn', position: 1 },
  { month: 11, season: 'autumn', position: 2 },
];

/** Градации половины месяца: первая половина темнее, вторая светлее. */
const HALF_LIGHTNESS: Record<number, number> = { 1: 32, 2: 46 };

/** Градации цеха: восемь ступеней, порядок 1..8. */
const SHOP_LIGHTNESS = [30, 35, 40, 45, 50, 55, 60, 65] as const;
/** Сколько цехов в гамме (заказ владельца: восемь градаций, полный набор в каждой половине). */
export const PRODUCTION_PROGRAM_SHOP_GRADATIONS = SHOP_LIGHTNESS.length;

// ────────────────────────────────────────────────────────────
// Цвет: HSL → hex, контраст, цвет текста
// ────────────────────────────────────────────────────────────

/** HSL → hex (`#rrggbb`). */
export function productionProgramPaletteHex(hue: number, saturation: number, lightness: number): string {
  const h = ((hue % 360) + 360) % 360;
  const s = Math.min(100, Math.max(0, saturation)) / 100;
  const l = Math.min(100, Math.max(0, lightness)) / 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r1, g1, b1] =
    h < 60
      ? [c, x, 0]
      : h < 120
        ? [x, c, 0]
        : h < 180
          ? [0, c, x]
          : h < 240
            ? [0, x, c]
            : h < 300
              ? [x, 0, c]
              : [c, 0, x];
  const toHex = (v: number): string =>
    Math.round((v + m) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${toHex(r1)}${toHex(g1)}${toHex(b1)}`;
}

function hexToRgb(hex: string): [number, number, number] {
  const raw = String(hex ?? '').trim().replace('#', '');
  const full = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw;
  const num = Number.parseInt(full.slice(0, 6) || '000000', 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

/** Относительная яркость цвета (WCAG 2.1). */
export function productionProgramPaletteLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const channel = v / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Контраст двух цветов (WCAG 2.1): от 1 (не различимы) до 21 (белый на чёрном). */
export function productionProgramPaletteContrast(a: string, b: string): number {
  const la = productionProgramPaletteLuminance(a);
  const lb = productionProgramPaletteLuminance(b);
  const [light, dark] = la >= lb ? [la, lb] : [lb, la];
  return (light + 0.05) / (dark + 0.05);
}

/**
 * Тёмная краска для текста на светлой заливке.
 *
 * Почему почти чёрная, а не привычный «тёмно-серый»: у серой краски есть
 * **мёртвая зона** — светлота заливки, где ни белый, ни тёмный текст не набирают
 * 4.5:1 (контраст темного текста тем больше, чем он темнее). Здесь порог
 * проходит: тёмная краска темнее ⇒ на светлых градациях контраст выше, и зоны,
 * где текст нечитаем, не остаётся вовсе.
 */
const INK = '#040608';
/** Светлая краска для текста на тёмной заливке. */
const PAPER = '#ffffff';

/**
 * Цвет текста на заливке — по контрасту: белый или тёмный, что читается лучше.
 *
 * Порог AA (4.5:1) — «обычный текст». Если ни один из двух не дотягивает, берём тот,
 * у которого контраст выше: недостижимое — не повод оставлять текст нечитаемым.
 */
export function productionProgramPaletteTextColor(background: string): string {
  const onPaper = productionProgramPaletteContrast(background, PAPER);
  const onInk = productionProgramPaletteContrast(background, INK);
  return onPaper >= onInk ? PAPER : INK;
}

/** Контраст текста к заливке — для проверок (сторож палитры). */
export function productionProgramPaletteTextContrast(background: string): number {
  return productionProgramPaletteContrast(background, productionProgramPaletteTextColor(background));
}

// ────────────────────────────────────────────────────────────
// Тон узла
// ────────────────────────────────────────────────────────────

/**
 * Размах «сырой» светлоты набора значений — по нему гамма растягивается в бледную
 * полосу. Считается из самих градаций, а не вписан руками: разъезд константы и
 * диапазона тихо ломал бы правило приглушения.
 */
function rangeOf(values: readonly number[]): { min: number; max: number } {
  const nums = values.filter((v) => Number.isFinite(v));
  if (nums.length === 0) return { min: 0, max: 0 };
  return { min: Math.min(...nums), max: Math.max(...nums) };
}

/**
 * Тон гаммы: заливка, рамка (темнее заливки) и текст (по контрасту).
 *
 * **Приглушение — здесь и только здесь** (заказ владельца 09.12.2026):
 * насыщенность ограничена общим потолком, а светлота растягивается в общую
 * бледную полосу. Порядок градаций внутри гаммы при этом сохраняется — «год»,
 * «месяц», «половина» и «цех» бледнеют ОДИНАКОВО.
 *
 * `rawRange` — размах «сырой» светлоты гаммы: по нему видно, где гамма начинается
 * и где кончается, и в какую бледную полосу её надо растянуть.
 */
function toneOf(
  gamut: { hue: number; saturation: number },
  rawLightness: number,
  rawRange: { min: number; max: number },
): ProductionProgramPaletteTone {
  const saturation = Math.min(SATURATION_CEILING, gamut.saturation);
  const span = rawRange.max - rawRange.min;
  const ratio = span > 0 ? (rawLightness - rawRange.min) / span : 0;
  const lightness = PALE_BAND.min + ratio * (PALE_BAND.max - PALE_BAND.min);
  const background = productionProgramPaletteHex(gamut.hue, saturation, lightness);
  // Рамка — та же гамма, но заметно глубже: на бледной заливке она и есть то, что
  // отделяет соседние плишки друг от друга.
  const border = productionProgramPaletteHex(gamut.hue, saturation, Math.max(24, lightness - 18));
  const text = productionProgramPaletteTextColor(background);
  return { background, border, text, badge: badgeBackground(text) };
}

/**
 * Подложка счётчика на плашке — по цвету текста.
 *
 * Тёмный текст (а на бледной заливке он тёмный) ⇒ тёмная полупрозрачная
 * подложка: белый кружок на бледном фоне «съел» бы счётчик.
 */
function badgeBackground(text: string): string {
  return text === INK ? 'rgba(4, 6, 8, 0.07)' : 'rgba(255, 255, 255, 0.22)';
}


/** Тон года: синяя гамма, градация по кругу от 2020 года. */
export function productionProgramPaletteYearTone(year: number): ProductionProgramPaletteTone {
  const y = Number(year);
  const index = Number.isFinite(y) ? (((Math.trunc(y) - YEAR_PALETTE_BASE) % YEAR_LIGHTNESS.length) + YEAR_LIGHTNESS.length) % YEAR_LIGHTNESS.length : 0;
  return toneOf(YEAR_GAMMA, YEAR_LIGHTNESS[index] ?? YEAR_LIGHTNESS[0], rangeOf(YEAR_LIGHTNESS));
}

/** «Сырая» светлота месяца: сезон и позиция месяца в сезоне. */
function monthRawLightness(month: number): number {
  const found = MONTH_SEASON_OF.find((s) => s.month === month) ?? { season: 'winter' as const, position: 0 };
  const season = MONTH_SEASONS[found.season];
  return season.base + season.step * found.position;
}

/** Тон месяца: зелёная гамма, темнота — по сезону, внутри сезона — по позиции месяца. */
export function productionProgramPaletteMonthTone(month: number): ProductionProgramPaletteTone {
  const m = Math.min(12, Math.max(1, Math.trunc(Number(month) || 0)));
  return toneOf(MONTH_GAMMA, monthRawLightness(m), rangeOf(MONTH_SEASON_OF.map((s) => monthRawLightness(s.month))));
}

/** Тон половины месяца: янтарная гамма, две градации — первая темнее, вторая светлее. */
export function productionProgramPaletteHalfTone(half: number): ProductionProgramPaletteTone {
  const h = Math.trunc(Number(half) || 1);
  return toneOf(HALF_GAMMA, HALF_LIGHTNESS[h] ?? HALF_LIGHTNESS[1] ?? 32, rangeOf(Object.values(HALF_LIGHTNESS)));
}

/**
 * Тон цеха: фиолетовая гамма, восемь градаций по порядку цеха в своей половине.
 *
 * Номер больше восьми (цехов больше, чем градаций) — оборачивается по кругу: гамма
 * остаётся одной, порядок сохраняется.
 */
export function productionProgramPaletteShopTone(shopIndex: number): ProductionProgramPaletteTone {
  const i = Math.trunc(Number(shopIndex) || 0);
  const index = ((i - 1) % SHOP_LIGHTNESS.length + SHOP_LIGHTNESS.length) % SHOP_LIGHTNESS.length;
  return toneOf(SHOP_GAMMA, SHOP_LIGHTNESS[index] ?? SHOP_LIGHTNESS[0], rangeOf(SHOP_LIGHTNESS));
}

/**
 * Тон узла каталога — **единственная точка входа** правила.
 *
 * Клиент и веб-админ зовут её с одними и теми же координатами узла, поэтому заливка в
 * двух отрисовках (дерево каталога и широкая таблица «по периодам») совпадает.
 *
 * Неизвестный уровень (узел нового типа) — тон года: лучше «как верхний уровень», чем
 * никак.
 */
export function productionProgramPaletteTone(target: ProductionProgramPaletteTarget): ProductionProgramPaletteTone {
  const level = String(target?.level ?? '') as ProductionProgramPaletteLevel;
  switch (level) {
    case 'month':
      return productionProgramPaletteMonthTone(target.month ?? 0);
    case 'half':
      return productionProgramPaletteHalfTone(target.half ?? 1);
    case 'shop':
      return productionProgramPaletteShopTone(target.shopIndex ?? 1);
    case 'year':
    default:
      return productionProgramPaletteYearTone(target.year ?? 0);
  }
}

/**
 * Светлота (0..100) заливки узла — для проверок и отчётов.
 *
 * Вспомогательное: правило остаётся в `productionProgramPaletteTone`, а градации
 * (год → месяц → половина → цех) читаются прямо из тона.
 */
export function productionProgramPaletteLightness(target: ProductionProgramPaletteTarget): number {
  const tone = productionProgramPaletteTone(target);
  const [r, g, b] = hexToRgb(tone.background).map((v) => v / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === min) return 0;
  return ((max + min) / 2) * 100;
}
