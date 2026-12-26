import { describe, expect, it } from 'vitest';

import {
  VALENTINKI_FIREWORK_BURST_LIFE,
  VALENTINKI_FIREWORK_FIRST_SALVO_DELAY_SECONDS,
  VALENTINKI_FIREWORK_MAX_RADIUS,
  VALENTINKI_FIREWORK_NATURAL_RADIUS,
  VALENTINKI_FIREWORK_SIZE_MAX_FACTOR,
  VALENTINKI_FIREWORK_SIZE_MIN_FACTOR,
  VALENTINKI_FIREWORK_SPARKS,
  valentinkiFireworkBurstCount,
  valentinkiFireworkNextSalvoDelayMs,
  valentinkiFireworkPlan,
  valentinkiFireworkRandom,
  valentinkiFireworkRandomizeInPlace,
  valentinkiFireworkRescheduleAt,
  valentinkiFireworkSparkColor,
  type ValentinkiFireworkOptions,
} from './fireworks.js';

/**
 * План салюта — перенесён из программы «Валентинки» (`FireworksPlan.cs`).
 *
 * Проверяется то, что легко разъехаться: что взрывы разложены по сетке и не сваливаются
 * в один угол, что салют воспроизводится по зерну (режим «повторять один и тот же
 * салют») и что «рандомизировать всё» действительно меняет выбор.
 */
const options: ValentinkiFireworkOptions = {
  durationSec: 15,
  tempo: 3,
  size: 1,
  type: 1,
  palette: 0,
  brightness: 1,
  randomizeAll: false,
};

const screen = { width: 1920, height: 1080 };

describe('план салюта', () => {
  it('взрывов столько, сколько темп за секунды салюта', () => {
    expect(valentinkiFireworkBurstCount(options)).toBe(45);
    expect(valentinkiFireworkBurstCount({ ...options, durationSec: 10, tempo: 2 })).toBe(20);
    expect(valentinkiFireworkBurstCount({ ...options, tempo: 0 })).toBe(0);
  });

  it('взрывы разложены по всему экрану, а не свалены в угол', () => {
    const plan = valentinkiFireworkPlan(screen, options, 7);
    expect(plan).toHaveLength(45);
    // Взрыв есть и в левой верхней части, и в правой нижней.
    const leftTop = plan.filter((b) => b.x < screen.width / 2 && b.y < screen.height / 2);
    const rightBottom = plan.filter((b) => b.x > screen.width / 2 && b.y > screen.height / 2);
    expect(leftTop.length).toBeGreaterThan(0);
    expect(rightBottom.length).toBeGreaterThan(0);
  });

  it('взрывы не вылезают за экран', () => {
    const plan = valentinkiFireworkPlan(screen, options, 11);
    for (const burst of plan) {
      expect(burst.x - burst.radius).toBeGreaterThanOrEqual(-0.001);
      expect(burst.y - burst.radius).toBeGreaterThanOrEqual(-0.001);
      expect(burst.x + burst.radius).toBeLessThanOrEqual(screen.width + 0.001);
      expect(burst.y + burst.radius).toBeLessThanOrEqual(screen.height + 0.001);
    }
  });

  it('одно зерно — один и тот же салют (режим «повторять один и тот же»)', () => {
    const first = valentinkiFireworkPlan(screen, options, 42);
    const second = valentinkiFireworkPlan(screen, options, 42);
    expect(second.map((b) => [b.x, b.y, b.time, b.radius])).toEqual(
      first.map((b) => [b.x, b.y, b.time, b.radius]),
    );
    // А другое зерно — другой салют.
    const other = valentinkiFireworkPlan(screen, options, 43);
    expect(other.map((b) => b.x)).not.toEqual(first.map((b) => b.x));
  });

  it('взрывы идут во времени от начала салюта и не выходят за его конец', () => {
    const plan = valentinkiFireworkPlan(screen, options, 5);
    for (const burst of plan) {
      expect(burst.time).toBeGreaterThanOrEqual(0);
      expect(burst.time).toBeLessThanOrEqual(options.durationSec);
      expect(burst.life).toBeGreaterThan(0);
      expect(burst.life).toBeLessThanOrEqual(VALENTINKI_FIREWORK_BURST_LIFE);
    }
  });

  it('размер взрыва случаен у каждого взрыва и не зависит от выбранного класса', () => {
    const plan = valentinkiFireworkPlan(screen, options, 3);
    const smallChoice = valentinkiFireworkPlan(screen, { ...options, size: 0 }, 3);
    const largeChoice = valentinkiFireworkPlan(screen, { ...options, size: 2 }, 3);
    // Класс размера из файла настроек больше не выбирает размер: план одинаков.
    expect(smallChoice.map((b) => b.radius)).toEqual(plan.map((b) => b.radius));
    expect(largeChoice.map((b) => b.radius)).toEqual(plan.map((b) => b.radius));
    for (const burst of plan) {
      expect(burst.radius).toBeLessThanOrEqual(VALENTINKI_FIREWORK_MAX_RADIUS);
      expect(burst.radius).toBeGreaterThanOrEqual(12);
    }
    const distinct = new Set(plan.map((b) => Math.round(b.radius)));
    expect(distinct.size).toBeGreaterThan(5);
    expect(VALENTINKI_FIREWORK_NATURAL_RADIUS).toBe(62);
    expect(VALENTINKI_FIREWORK_SIZE_MIN_FACTOR).toBeLessThan(VALENTINKI_FIREWORK_SIZE_MAX_FACTOR);
  });

  it('тип взрыва случаен у каждого взрыва: в салюте работают все четыре типа', () => {
    const types = new Set<number>();
    for (let seed = 1; seed <= 10; seed += 1) {
      for (const burst of valentinkiFireworkPlan(screen, options, seed)) types.add(burst.type);
    }
    expect([...types].sort()).toEqual([0, 1, 2, 3]);
    const plan = valentinkiFireworkPlan(screen, options, 7);
    expect(new Set(plan.map((b) => b.type)).size).toBeGreaterThanOrEqual(3);
  });

  it('«рандомизировать всё» меняет тип, палитру, размер и яркость', () => {
    const rnd = () => 0.5;
    const mixed = valentinkiFireworkRandomizeInPlace(options, rnd);
    expect(mixed.type).not.toBe(options.type);
    expect(mixed.palette).not.toBe(options.palette);
    expect(mixed.size).not.toBe(options.size);
    expect(mixed.brightness).toBeGreaterThanOrEqual(0.55);
    expect(mixed.brightness).toBeLessThanOrEqual(1.4);
  });
});

describe('цвет искры', () => {
  it('тёплая палитра — янтарь, холодная — неон', () => {
    expect(valentinkiFireworkSparkColor(0, 0, 1)).toEqual([240, 176, 60]);
    expect(valentinkiFireworkSparkColor(1, 0, 1)).toEqual([96, 216, 255]);
  });

  it('праздничная палитра — радуга: цвет зависит от номера и зерна', () => {
    const a = valentinkiFireworkSparkColor(2, 3, 10);
    const b = valentinkiFireworkSparkColor(2, 9, 10);
    expect(a).not.toEqual(b);
    for (const color of [a, b]) {
      for (const channel of color) {
        expect(channel).toBeGreaterThanOrEqual(0);
        expect(channel).toBeLessThanOrEqual(255);
      }
    }
  });

  it('искр в взрыве — 26, как у программы', () => {
    expect(VALENTINKI_FIREWORK_SPARKS).toBe(26);
  });
});

describe('расписание салюта', () => {
  it('следующий салют — через интервал от НАЧАЛА текущего', () => {
    // У программы `_nextSalvo = Now.AddMinutes(interval)` в момент старта салюта: «раз в 30
    // минут» — это пауза между началами, а не 30 минут после конца салюта.
    expect(valentinkiFireworkNextSalvoDelayMs(30)).toBe(30 * 60000);
    expect(valentinkiFireworkNextSalvoDelayMs(15)).toBe(15 * 60000);
    expect(valentinkiFireworkNextSalvoDelayMs(0)).toBe(0);
  });

  it('первый салют — через пять секунд, как у программы', () => {
    expect(VALENTINKI_FIREWORK_FIRST_SALVO_DELAY_SECONDS).toBe(5);
  });

  it('смена интервала перепланирует следующий салют по новому значению', () => {
    // У программы так же: переключил интервал — следующий салют планируется по-новому.
    const now = 1_000_000;
    expect(valentinkiFireworkRescheduleAt(now, 30)).toBe(now + 30 * 60000);
    expect(valentinkiFireworkRescheduleAt(now, 5)).toBe(now + 5 * 60000);
  });

  it('«повторять один и тот же салют» воспроизводим целиком: рандомизация и план', () => {
    // Полный путь: фиксированное зерно → перемешивание настроек → план взрывов.
    const salvo = (): { x: number; y: number; time: number }[] => {
      const mixed = valentinkiFireworkRandomizeInPlace(
        { ...options, randomizeAll: true },
        valentinkiFireworkRandom(12345),
      );
      return valentinkiFireworkPlan(screen, mixed, 12345).map((b) => ({ x: b.x, y: b.y, time: b.time }));
    };
    expect(salvo()).toEqual(salvo());
    // А другое зерно — другой салют.
    const other = valentinkiFireworkRandomizeInPlace(
      { ...options, randomizeAll: true },
      valentinkiFireworkRandom(999),
    );
    const otherPlan = valentinkiFireworkPlan(screen, other, 999).map((b) => b.x);
    const firstPlan = valentinkiFireworkPlan(
      screen,
      valentinkiFireworkRandomizeInPlace({ ...options, randomizeAll: true }, valentinkiFireworkRandom(12345)),
      12345,
    ).map((b) => b.x);
    expect(otherPlan).not.toEqual(firstPlan);
  });
});
