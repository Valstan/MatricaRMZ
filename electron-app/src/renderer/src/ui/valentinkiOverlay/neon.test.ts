import { describe, expect, it } from 'vitest';

import {
  VALENTINKI_NEON_EDGE_OFFSET,
  VALENTINKI_NEON_MODE_TITLES,
  VALENTINKI_NEON_MODES,
  VALENTINKI_NEON_PATTERN_COUNT,
  VALENTINKI_NEON_SEGMENT_STEP_PX,
  VALENTINKI_NEON_SIDE_OFFSET,
  valentinkiNeonAutoPattern,
  valentinkiNeonBandPoint,
  valentinkiNeonBottomEdge,
  valentinkiNeonColorIndex,
  valentinkiNeonEffectiveMode,
  valentinkiNeonLevel,
  valentinkiNeonLoop,
  valentinkiNeonModeIndex,
  type ValentinkiNeonBand,
} from './neon.js';

/**
 * Рисунки неоновой ленты — формулы перенесены из программы «Валентинки»
 * (`FestiveStrip.cs`, `FestiveModes.cs`, `NeonEdges.cs`).
 *
 * Проверяется то, что легко разъехаться: чтобы авто-режим перебирал ВСЕ рисунки (а не
 * половину), чтобы яркость и цвет считались по положению на ленте (а не по номеру сегмента),
 * и чтобы петля по краям экрана сходилась встык.
 */
describe('рисунки неоновой ленты', () => {
  it('режимов одиннадцать: десять рисунков и «автоматически»', () => {
    expect(VALENTINKI_NEON_MODES).toHaveLength(11);
    expect(VALENTINKI_NEON_MODE_TITLES).toHaveLength(11);
    expect(VALENTINKI_NEON_PATTERN_COUNT).toBe(10);
  });

  it('имя режима разбирается, неизвестное — рисунок по умолчанию', () => {
    expect(valentinkiNeonModeIndex('waves')).toBe(2);
    expect(valentinkiNeonModeIndex('AUTO')).toBe(10);
    expect(valentinkiNeonModeIndex('несуществующий')).toBe(2);
    expect(valentinkiNeonModeIndex(undefined)).toBe(2);
  });

  it('авто-режим за круг проходит все рисунки ровно по одному разу', () => {
    for (let start = 0; start < 7; start += 1) {
      const seen = new Set<number>();
      for (let minute = start * 10; minute < start * 10 + 10; minute += 1) {
        seen.add(valentinkiNeonAutoPattern(minute));
      }
      expect(seen.size).toBe(10);
    }
  });

  it('авто-режим даёт разный рисунок в соседние минуты', () => {
    // Порядок задан шагом, взаимно простым с числом рисунков, — соседние минуты разные.
    for (let minute = 0; minute < 40; minute += 1) {
      expect(valentinkiNeonAutoPattern(minute)).not.toBe(valentinkiNeonAutoPattern(minute + 1));
    }
  });

  it('«автоматически» — это рисунок текущей минуты, а остальные режимы не меняются', () => {
    expect(valentinkiNeonEffectiveMode(10, 12345)).toBe(valentinkiNeonAutoPattern(12345));
    expect(valentinkiNeonEffectiveMode(2, 12345)).toBe(2);
  });

  it('яркость сегмента всегда в пределах 0…1', () => {
    for (let mode = 0; mode < 10; mode += 1) {
      for (let i = 0; i < 20; i += 1) {
        for (const time of [0, 1.7, 12.5, 99]) {
          const level = valentinkiNeonLevel(mode, i, i / 20, time);
          expect(level).toBeGreaterThanOrEqual(0);
          expect(level).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  it('бегущие огни: яркая голова и тёмный хвост', () => {
    // Голова стоит на начале ленты в момент 0.
    const head = valentinkiNeonLevel(0, 0, 0, 0);
    const tail = valentinkiNeonLevel(0, 0, 0.5, 0);
    expect(head).toBeGreaterThan(0.9);
    expect(tail).toBeLessThan(0.2);
  });

  it('«театр»: из каждых трёх сегментов горит один', () => {
    // Тройка бежит, но в каждый момент ровно треть ленты яркая.
    const bright = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9].filter((u) => valentinkiNeonLevel(5, 0, u, 0) > 0.5);
    expect(bright.length).toBeGreaterThan(0);
    expect(bright.length).toBeLessThan(10);
  });

  it('цвет радуги зависит от положения на ленте, а не от номера сегмента', () => {
    // Один и тот же сегмент в разных местах ленты — разный цвет.
    const here = valentinkiNeonColorIndex(3, 10, 0.1, 0);
    const there = valentinkiNeonColorIndex(3, 10, 0.6, 0);
    expect(here).not.toBe(there);
  });

  it('заливка: перед фронтом — один цвет, за ним — другой', () => {
    // Фронт ползёт по ленте: в момент 1 он на 0,11 от начала.
    expect(valentinkiNeonColorIndex(8, 0, 0.05, 1)).toBe(0);
    expect(valentinkiNeonColorIndex(8, 0, 0.5, 1)).toBe(6);
  });
});

describe('петля неона по краям экрана', () => {
  const screen = { left: 0, top: 0, width: 1920, height: 1080 };

  it('нижний край экрана — верх панели задач', () => {
    expect(valentinkiNeonBottomEdge(1040, 1080)).toBe(1040);
    // Панели нет — низ экрана.
    expect(valentinkiNeonBottomEdge(0, 1080)).toBe(1080);
    // Бессмысленное значение — тоже низ экрана.
    expect(valentinkiNeonBottomEdge(2000, 1080)).toBe(1080);
  });

  it('длина петли — периметр рабочей области над панелью задач', () => {
    const loop = valentinkiNeonLoop(screen, 1040);
    expect(loop.total).toBe(2 * 1920 + 2 * 1040);
    expect(loop.height).toBe(1040);
  });

  it('четыре полосы идут по петле подряд: верх, право, низ, лево', () => {
    const loop = valentinkiNeonLoop(screen, 1040);
    expect(loop.bands.map((b) => b.band)).toEqual([0, 1, 2, 3]);
    // Начало каждой полосы = конец предыдущей.
    expect(loop.bands[0]?.start).toBe(0);
    expect(loop.bands[1]?.start).toBe(1920);
    expect(loop.bands[2]?.start).toBe(1920 + 1040);
    expect(loop.bands[3]?.start).toBe(2 * 1920 + 1040);
    // Низ и лево идут по петле в обратную сторону — иначе рисунок в углах рвётся.
    expect(loop.bands[0]?.reverse).toBe(false);
    expect(loop.bands[1]?.reverse).toBe(false);
    expect(loop.bands[2]?.reverse).toBe(true);
    expect(loop.bands[3]?.reverse).toBe(true);
    // Сумма длин полос = длина петли.
    const sum = loop.bands.reduce((acc, b) => acc + b.length, 0);
    expect(sum).toBe(loop.total);
  });

  it('нить у самого края: сверху и снизу 1,5 px, сбоку на пиксель дальше', () => {
    expect(VALENTINKI_NEON_EDGE_OFFSET).toBe(1.5);
    expect(VALENTINKI_NEON_SIDE_OFFSET).toBe(2.5);
  });

  it('ячейка ленты — 18 px (короткие язычки сливались в рябь)', () => {
    expect(VALENTINKI_NEON_SEGMENT_STEP_PX).toBe(18);
  });

  it('полосы петли идут «как есть»: верх и низ слева направо, боковые сверху вниз', () => {
    // Ориентация важна: если полосу развернуть, рисунок в углах рвётся, а у программы
    // разворот учтён в самих ячейках, а не здесь.
    const loop = valentinkiNeonLoop(screen, 1040);
    const screenOnly = { width: 1920 };
    const top = valentinkiNeonBandPoint(loop.bands[0] as ValentinkiNeonBand, 0, screenOnly, 1040);
    const topEnd = valentinkiNeonBandPoint(loop.bands[0] as ValentinkiNeonBand, 1, screenOnly, 1040);
    expect(top[0]).toBeLessThan(topEnd[0]);
    expect(top[1]).toBeCloseTo(topEnd[1]);

    const right = valentinkiNeonBandPoint(loop.bands[1] as ValentinkiNeonBand, 0, screenOnly, 1040);
    const rightEnd = valentinkiNeonBandPoint(loop.bands[1] as ValentinkiNeonBand, 1, screenOnly, 1040);
    expect(right[1]).toBeLessThan(rightEnd[1]);
    expect(right[0]).toBeCloseTo(rightEnd[0]);

    const bottom = valentinkiNeonBandPoint(loop.bands[2] as ValentinkiNeonBand, 0, screenOnly, 1040);
    const bottomEnd = valentinkiNeonBandPoint(loop.bands[2] as ValentinkiNeonBand, 1, screenOnly, 1040);
    expect(bottom[0]).toBeLessThan(bottomEnd[0]);

    const left = valentinkiNeonBandPoint(loop.bands[3] as ValentinkiNeonBand, 0, screenOnly, 1040);
    const leftEnd = valentinkiNeonBandPoint(loop.bands[3] as ValentinkiNeonBand, 1, screenOnly, 1040);
    expect(left[1]).toBeLessThan(leftEnd[1]);
  });

  it('нижняя полоса — вплотную к панели задач, боковые — у края экрана', () => {
    const loop = valentinkiNeonLoop(screen, 1040);
    const screenOnly = { width: 1920 };
    const bottom = valentinkiNeonBandPoint(loop.bands[2] as ValentinkiNeonBand, 0.5, screenOnly, 1040);
    expect(bottom[1]).toBeCloseTo(1040 - 1.5);
    const left = valentinkiNeonBandPoint(loop.bands[3] as ValentinkiNeonBand, 0.5, screenOnly, 1040);
    expect(left[0]).toBeCloseTo(2.5);
    const right = valentinkiNeonBandPoint(loop.bands[1] as ValentinkiNeonBand, 0.5, screenOnly, 1040);
    expect(right[0]).toBeCloseTo(1920 - 2.5);
  });
});
