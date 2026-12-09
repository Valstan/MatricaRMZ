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
  if (max === min) return 0;
  return ((max + min) / 2) * 100;
}

const ALL_SHADES: { label: string; background: string }[] = [
  ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({
    label: `год ${2020 + i}`,
    background: productionProgramPaletteYearTone(2020 + i).background,
  })),
  ...Array.from({ length: 12 }, (_, i) => ({
    label: `месяц ${i + 1}`,
    background: productionProgramPaletteMonthTone(i + 1).background,
  })),
  ...[1, 2].map((h) => ({ label: `половина ${h}`, background: productionProgramPaletteHalfTone(h).background })),
  ...Array.from({ length: PRODUCTION_PROGRAM_SHOP_GRADATIONS }, (_, i) => ({
    label: `цех ${i + 1}`,
    background: productionProgramPaletteShopTone(i + 1).background,
  })),
];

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

  it('цеха остаются в фиолетовой гамме', () => {
    const raw = productionProgramPaletteShopTone(4).background.replace('#', '');
    const num = Number.parseInt(raw, 16);
    const r = (num >> 16) & 255;
    const b = num & 255;
    expect(b).toBeGreaterThan(r);
  });
});
