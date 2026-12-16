import { describe, expect, it } from 'vitest';

import {
  PRODUCTION_PROGRAM_SHOP_GRADATIONS,
  productionProgramPaletteContrast,
  productionProgramPaletteHalfTone,
  productionProgramPaletteMonthTone,
  productionProgramPaletteShopTone,
  productionProgramPaletteTone,
  productionProgramPaletteTextColor,
  productionProgramPaletteTextContrast,
  productionProgramPaletteYearTone,
} from './productionProgramPalette.js';

/**
 * Сторож палитры каталога ПП (заказ владельца 09.12.2026).
 *
 * Проверяем не «какие именно hex», а **правило**: гаммы разные, градации считаются
 * по заданному правилу, месяцы различаются внутри года и по сезону, цеха нумеруются
 * 1..8 в своей половине, а текст на заливке всегда читаем.
 *
 * Hex в тесте не хардкодим: он меняется вместе с правилом, и тест должен ловить
 * РЕГРЕССИЮ ПРАВИЛА, а не расхождение с забытой константой.
 */

/**
 * Тёмная краска, которой палитра красит текст на светлой заливке.
 *
 * Держим её здесь тем же значением, что и в домене: краска — часть ПРАВИЛА
 * (контраст считается по ней), и «серый посветлее» в тесте означал бы проверку
 * не того, что на экране.
 */
const INK = '#040608';

/** Светлота заливки в процентах — для сравнения «темнее/светлее». */
function lightness(hex: string): number {
  const raw = hex.replace('#', '');
  const num = Number.parseInt(raw, 16);
  const [r, g, b] = [(num >> 16) & 255, (num >> 8) & 255, num & 255].map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  // Светлота HSL у серого — это сам серый, а не ноль: у белого 100, у #e4e4e4 — 89.
  // (Раньше здесь стояло «max === min → 0»: для цветных гамм это было незаметно,
  // а на бледной серой палитре цеха давало бы 0 вместо 85..100.)
  return ((max + min) / 2) * 100;
}

/** Насыщенность заливки в процентах — по тому же HSL, что и в домене. */
function saturation(hex: string): number {
  const raw = hex.replace('#', '');
  const num = Number.parseInt(raw, 16);
  const [r, g, b] = [(num >> 16) & 255, (num >> 8) & 255, num & 255].map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return 0;
  return (max - min) / (1 - Math.abs(2 * l - 1)) * 100;
}

/**
 * Различие двух заливок в ΔE (CIE76, через Lab).
 *
 * Зачем: «цеха различимы между собой» — утверждение о ГЛАЗЕ, а не о числах в файле.
 * Порог ~2.3 ΔE — «заметно на глаз»; ниже глаз не отличает одну ступень от другой.
 *
 * Считаем здесь, а не в домене: это мера для ПРОВЕРКИ правила, а не часть палитры.
 */
function deltaE(a: string, b: string): number {
  const lab = (hex: string): [number, number, number] => {
    const raw = hex.replace('#', '');
    const num = Number.parseInt(raw, 16);
    const [r, g, b] = [(num >> 16) & 255, (num >> 8) & 255, num & 255].map((v) => {
      const c = v / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047);
    const y = f(0.2126 * r + 0.7152 * g + 0.0722 * b);
    const z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  };
  const [l1, a1, b1] = lab(a);
  const [l2, a2, b2] = lab(b);
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}

/** Градации периода (год, месяц, половина) — общая бледная полоса. */
const PERIOD_SHADES: { label: string; background: string }[] = [
  ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({
    label: `год ${2020 + i}`,
    background: productionProgramPaletteYearTone(2020 + i).background,
  })),
  ...Array.from({ length: 12 }, (_, i) => ({
    label: `месяц ${i + 1}`,
    background: productionProgramPaletteMonthTone(i + 1).background,
  })),
  ...[1, 2].map((h) => ({ label: `половина ${h}`, background: productionProgramPaletteHalfTone(h).background })),
];

/** Градации цеха — своя, ещё бледнее полоса (заказ владельца 10.12.2026). */
const SHOP_SHADES: { label: string; background: string }[] = Array.from(
  { length: PRODUCTION_PROGRAM_SHOP_GRADATIONS },
  (_, i) => ({ label: `цех ${i + 1}`, background: productionProgramPaletteShopTone(i + 1).background }),
);

const ALL_SHADES: { label: string; background: string }[] = [...PERIOD_SHADES, ...SHOP_SHADES];

describe('палитра каталога ПП: гаммы уровней', () => {
  it('уровни не путаются между собой — четыре разные гаммы', () => {
    const tones = [
      productionProgramPaletteTone({ level: 'year', year: 2026 }),
      productionProgramPaletteTone({ level: 'month', month: 12 }),
      productionProgramPaletteTone({ level: 'half', half: 1 }),
      productionProgramPaletteTone({ level: 'shop', shopIndex: 1 }),
    ];
    expect(new Set(tones.map((t) => t.background)).size, 'уровни не отличаются по заливке').toBe(4);
  });

  it('цвет текста на заливке всегда читаем (контраст ≥ 4.5:1)', () => {
    for (const shade of ALL_SHADES) {
      const contrast = productionProgramPaletteTextContrast(shade.background);
      expect(contrast, `${shade.label}: контраст ${contrast.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('текст на заливке — белый или тёмный, а не «как получится»', () => {
    for (const shade of ALL_SHADES) {
      const text = productionProgramPaletteTextColor(shade.background);
      expect(['#ffffff', INK]).toContain(text);
      // Выбранный текст — тот, у которого контраст выше.
      const onWhite = productionProgramPaletteContrast(shade.background, '#ffffff');
      const onInk = productionProgramPaletteContrast(shade.background, INK);
      expect(text).toBe(onWhite >= onInk ? '#ffffff' : INK);
    }
  });

  it('неизвестный уровень берёт гамму года, а не остаётся без цвета', () => {
    const year = productionProgramPaletteTone({ level: 'year', year: 0 });
    expect(productionProgramPaletteTone({ level: 'future-level' })).toEqual(year);
    expect(productionProgramPaletteTone({ level: null })).toEqual(year);
  });
});

describe('палитра каталога ПП: приглушение (заказ владельца 09.12.2026)', () => {
  // Заказ: «слишком яркие, слишком насыщенные… нужно постельными, бледными, чтобы
  // чёрный текст на них был виден». Палитра (гаммы и порядок градаций) сохраняется,
  // приглушение — одно на все четыре уровня.
  //
  // Дальше (заказ владельца 10.12.2026) цех выведен из общей полосы в СВОЮ, ещё
  // бледнее — общая полоса для цеха была «темноватой». Год, месяц и половина месяца
  // в общей полосе остаются.

  it('год, месяц и половина бледные: светлота лежит в общей полосе', () => {
    for (const shade of PERIOD_SHADES) {
      const value = lightness(shade.background);
      expect(value, `${shade.label}: светлота ${value.toFixed(1)} вне бледной полосы`).toBeGreaterThanOrEqual(63);
      expect(value, `${shade.label}: светлота ${value.toFixed(1)} вне бледной полосы`).toBeLessThanOrEqual(91);
    }
  });

  it('цех бледнее общей полосы — самая тёмная ступень остаётся светлой', () => {
    // Заказ владельца 10.12.2026: цеха должны быть «бледные-бледные», и самая тёмная
    // ступень — тоже светлая. Прежняя фиолетовая гамма давала 63.9 — это и был
    // «темноватый» цех, на который указал владелец.
    for (const shade of SHOP_SHADES) {
      const value = lightness(shade.background);
      expect(value, `${shade.label}: светлота ${value.toFixed(1)} темновата`).toBeGreaterThanOrEqual(85);
      expect(value, `${shade.label}: светлота ${value.toFixed(1)} вне бледной полосы`).toBeLessThanOrEqual(100);
    }
  });

  it('насыщенность у всех четырёх уровней не выше одного потолка', () => {
    for (const shade of ALL_SHADES) {
      const s = saturation(shade.background);
      expect(s, `${shade.label}: насыщенность ${s.toFixed(1)} выше потолка`).toBeLessThanOrEqual(42);
    }
  });

  it('текст на бледной заливке — тёмный (чёрный), а не белый', () => {
    for (const shade of ALL_SHADES) {
      expect(productionProgramPaletteTextColor(shade.background), `${shade.label}: текст не тёмный`).toBe(INK);
    }
  });

  it('чёрный текст на подложке читается (контраст ≥ 4.5:1, WCAG AA)', () => {
    for (const shade of ALL_SHADES) {
      const contrast = productionProgramPaletteContrast(shade.background, INK);
      expect(contrast, `${shade.label}: контраст чёрного ${contrast.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('год, месяц и половина бледнеют в общую полосу, цех — в свою, ещё бледнее', () => {
    const levels: { label: string; shades: string[] }[] = [
      { label: 'год', shades: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => productionProgramPaletteYearTone(2020 + i).background) },
      { label: 'месяц', shades: Array.from({ length: 12 }, (_, i) => productionProgramPaletteMonthTone(i + 1).background) },
      { label: 'половина', shades: [1, 2].map((h) => productionProgramPaletteHalfTone(h).background) },
      {
        label: 'цех',
        shades: Array.from({ length: PRODUCTION_PROGRAM_SHOP_GRADATIONS }, (_, i) => productionProgramPaletteShopTone(i + 1).background),
      },
    ];
    const spans = levels.map((l) => {
      const ls = l.shades.map(lightness);
      return { label: l.label, min: Math.min(...ls), max: Math.max(...ls) };
    });
    // Три уровня периода делят одну полосу — их градации не выходят за общий диапазон.
    const periodSpans = spans.filter((s) => s.label !== 'цех');
    const minOfMin = Math.min(...periodSpans.map((s) => s.min));
    const maxOfMax = Math.max(...periodSpans.map((s) => s.max));
    for (const span of periodSpans) {
      expect(span.min, `${span.label}: самая тёмная градация темнее общей полосы`).toBeGreaterThanOrEqual(minOfMin - 1);
      expect(span.max, `${span.label}: самая светлая градация светлее общей полосы`).toBeLessThanOrEqual(maxOfMax + 1);
      expect(span.min, `${span.label}: самая тёмная градация не бледная`).toBeGreaterThanOrEqual(63);
    }
    // Цех — бледнее общей полосы: его самая тёмная ступень светлее самой тёмной
    // ступени периода (иначе цех снова был бы «темноватым»).
    const shop = spans.find((s) => s.label === 'цех')!;
    const darkestPeriod = Math.max(...periodSpans.map((s) => s.min));
    expect(shop.min, 'цех не бледнее периода').toBeGreaterThan(darkestPeriod);
    expect(shop.max, 'цех не бледнее периода').toBeLessThanOrEqual(100);
    // Ни одна гамма не выходит за общий предел насыщенности.
    for (const l of levels) {
      for (const fill of l.shades) {
        expect(saturation(fill), `${l.label}: насыщенность выше потолка`).toBeLessThanOrEqual(42);
      }
    }
  });

  it('подложка счётчика на бледной плашке — тёмная (белый кружок «съел» бы счётчик)', () => {
    const tone = productionProgramPaletteTone({ level: 'year', year: 2026 });
    expect(tone.text).toBe(INK);
    expect(tone.badge).toContain('rgba(4, 6, 8');
  });
});

describe('палитра каталога ПП: градации года', () => {
  it('соседние годы всегда различаются', () => {
    for (let year = 2015; year <= 2040; year += 1) {
      const a = productionProgramPaletteYearTone(year).background;
      const b = productionProgramPaletteYearTone(year + 1).background;
      expect(a, `${year} и ${year + 1} — один цвет`).not.toBe(b);
    }
  });

  it('в гамме года — восемь градаций, и они попарно разные', () => {
    const shades = Array.from({ length: 8 }, (_, i) => productionProgramPaletteYearTone(2020 + i).background);
    expect(new Set(shades).size).toBe(8);
  });

  it('год остаётся в синей гамме', () => {
    // Синий канал должен быть заметно сильнее красного и зелёного.
    const raw = productionProgramPaletteYearTone(2026).background.replace('#', '');
    const num = Number.parseInt(raw, 16);
    const r = (num >> 16) & 255;
    const b = num & 255;
    expect(b).toBeGreaterThan(r);
  });
});

describe('палитра каталога ПП: градации месяца (сезон)', () => {
  it('внутри одного года все двенадцать месяцев различимы', () => {
    const shades = Array.from({ length: 12 }, (_, i) => productionProgramPaletteMonthTone(i + 1).background);
    expect(new Set(shades).size, 'месяцы года слились в один цвет').toBe(12);
  });

  it('зима темнее, лето светлее всего, осень снова темнее весны', () => {
    const l = (month: number) => lightness(productionProgramPaletteMonthTone(month).background);
    // Зима (декабрь, январь, февраль) — самая тёмная часть года.
    expect(Math.max(l(12), l(1), l(2))).toBeLessThan(l(3));
    // Весна светлее осени.
    expect(l(4)).toBeGreaterThan(l(10));
    // Лето — светлее всего.
    expect(Math.min(l(6), l(7), l(8))).toBeGreaterThan(Math.max(l(3), l(4), l(5)));
    expect(Math.min(l(6), l(7), l(8))).toBeGreaterThan(Math.max(l(9), l(10), l(11)));
  });

  it('внутри сезона месяцы различаются между собой', () => {
    expect(productionProgramPaletteMonthTone(1).background).not.toBe(productionProgramPaletteMonthTone(2).background);
    expect(productionProgramPaletteMonthTone(3).background).not.toBe(productionProgramPaletteMonthTone(4).background);
    expect(productionProgramPaletteMonthTone(6).background).not.toBe(productionProgramPaletteMonthTone(7).background);
    expect(productionProgramPaletteMonthTone(9).background).not.toBe(productionProgramPaletteMonthTone(10).background);
  });

  it('месяц остаётся в зелёной гамме', () => {
    const raw = productionProgramPaletteMonthTone(7).background.replace('#', '');
    const num = Number.parseInt(raw, 16);
    const r = (num >> 16) & 255;
    const g = (num >> 8) & 255;
    const b = num & 255;
    expect(g).toBeGreaterThan(r);
    expect(g).toBeGreaterThan(b);
  });
});

describe('палитра каталога ПП: градации половины месяца', () => {
  it('ровно две градации: первая половина темнее, вторая светлее', () => {
    const first = productionProgramPaletteHalfTone(1);
    const second = productionProgramPaletteHalfTone(2);
    expect(first.background).not.toBe(second.background);
    expect(lightness(first.background)).toBeLessThan(lightness(second.background));
  });

  it('пара общая для всех месяцев — не «в каждом месяце свой оттенок»', () => {
    // Тон половины не зависит от месяца: правило берёт только номер половины.
    expect(productionProgramPaletteTone({ level: 'half', month: 1, half: 1 })).toEqual(
      productionProgramPaletteTone({ level: 'half', month: 12, half: 1 }),
    );
    expect(productionProgramPaletteTone({ level: 'half', month: 3, half: 2 })).toEqual(
      productionProgramPaletteTone({ level: 'half', month: 9, half: 2 }),
    );
  });
});

describe('палитра каталога ПП: градации цеха', () => {
  it('восемь градаций, все попарно разные', () => {
    expect(PRODUCTION_PROGRAM_SHOP_GRADATIONS).toBe(8);
    const shades = Array.from({ length: 8 }, (_, i) => productionProgramPaletteShopTone(i + 1).background);
    expect(new Set(shades).size).toBe(8);
  });

  it('номер цеха — его порядок в половине: тот же номер даёт тот же цвет', () => {
    // Набор полный в каждой половине и повторяется: цех №3 в декабре и в мае — одна
    // и та же градация.
    expect(productionProgramPaletteShopTone(3).background).toBe(productionProgramPaletteShopTone(3).background);
    const december = productionProgramPaletteTone({ level: 'shop', month: 12, half: 1, shopIndex: 3 });
    const may = productionProgramPaletteTone({ level: 'shop', month: 5, half: 1, shopIndex: 3 });
    expect(december.background).toBe(may.background);
  });

  it('цеха бледные: белый и светло-серые ступени, а не фиолетовые', () => {
    // Заказ владельца 10.12.2026 (голосовой): «цеха у нас разукрашены в фиолетовый
    // цвет, как-то темновато смотрится… сделать градацией серого… бледные-бледные».
    const first = productionProgramPaletteShopTone(1).background;
    expect(first, 'первый цех должен быть белым').toBe('#ffffff');
    // Ни одна ступень не уходит в фиолетовую гамму: синий канал не «перевешивает»
    // красный так сильно, как в прежней гамме (hue 268).
    for (const shade of SHOP_SHADES) {
      const raw = shade.background.replace('#', '');
      const num = Number.parseInt(raw, 16);
      const r = (num >> 16) & 255;
      const b = num & 255;
      expect(b - r, `${shade.label}: ступень ушла в фиолетовый`).toBeLessThan(14);
    }
  });

  it('цеха различимы между собой — соседние ступени различимы глазом', () => {
    // «Различать цеха по-разному надо по цвету» (владелец). Порог — 2.3 ΔE: ниже
    // глаз ступени не отличает. Чистая серая градация в бледной полосе не даёт
    // столько (шаг светлоты слишком мал), поэтому в правило и добавлены слабые
    // подмалёвки.
    const shades = SHOP_SHADES.map((s) => s.background);
    for (let i = 1; i < shades.length; i += 1) {
      const d = deltaE(shades[i - 1]!, shades[i]!);
      expect(d, `цех ${i} и цех ${i + 1}: ΔE ${d.toFixed(2)} — глаз не отличит`).toBeGreaterThan(2.3);
    }
    // И любые две ступени, не только соседние, — иначе «цех 2» совпал бы с «цех 7».
    for (let i = 0; i < shades.length; i += 1) {
      for (let j = i + 1; j < shades.length; j += 1) {
        const d = deltaE(shades[i]!, shades[j]!);
        expect(d, `цех ${i + 1} и цех ${j + 1}: ΔE ${d.toFixed(2)} — глаз не отличит`).toBeGreaterThan(2.3);
      }
    }
  });

  it('самая тёмная ступень цеха остаётся светлой — «бледные-бледные»', () => {
    const shades = SHOP_SHADES.map((s) => s.background);
    const darkest = shades.reduce((a, b) => (lightness(a) <= lightness(b) ? a : b));
    expect(lightness(darkest), `самая тёмная ступень ${darkest} темновата`).toBeGreaterThanOrEqual(85);
    // Контраст тёмного текста на бледной плашке — заметно выше, чем был на прежней
    // фиолетовой ступени (6.1:1).
    for (const shade of SHOP_SHADES) {
      const contrast = productionProgramPaletteContrast(shade.background, INK);
      expect(contrast, `${shade.label}: контраст ${contrast.toFixed(2)}`).toBeGreaterThan(9);
    }
  });

  it('рамка плашек цеха одна на весь ряд — бледная палитра не кричит', () => {
    const borders = Array.from({ length: 8 }, (_, i) => productionProgramPaletteShopTone(i + 1).border);
    expect(new Set(borders).size, 'рамки разъехались').toBe(1);
  });
});
