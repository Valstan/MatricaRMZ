/**
 * Рисунки мигания неоновой ленты — **чистые расчёты**.
 *
 * Зачем отдельный модуль: рисунок не должен быть «строкой в HTML», которую никто не
 * проверяет. Здесь только формулы и геометрия, без DOM и без таймеров — их покрывает
 * `neon.test.ts`, а рисует сцена (`scene.ts`).
 *
 * Источник — программа «Валентинки» (C#): `knowledge/tools/festive/FestiveStrip.cs`,
 * `knowledge/tools/festive/NeonEdges.cs`, `knowledge/tools/common/FestiveModes.cs`.
 * Формулы перенесены как есть, включая их константы: иначе лента в «Матрице РМЗ» мигала бы
 * не так, как та же лента у соседа.
 */

/** Имена режимов для `settings.ini` (латиницей) — как у программы. */
export const VALENTINKI_NEON_MODES = [
  'run',
  'blink',
  'waves',
  'rainbow',
  'chaserainbow',
  'theater',
  'comet',
  'meteor',
  'fill',
  'step',
  'auto',
] as const;

/** Названия режимов для интерфейса (по-русски) — как у программы. */
export const VALENTINKI_NEON_MODE_TITLES = [
  'Бегущие огни',
  'Мигание парами',
  'Волны',
  'Радуга',
  'Бегущая радуга',
  'Театр',
  'Комета',
  'Метеор',
  'Заливка',
  'Ступени',
  'Автоматически (смена раз в минуту)',
] as const;

/** Номер режима «автоматически». */
export const VALENTINKI_NEON_AUTO_INDEX = VALENTINKI_NEON_MODES.indexOf('auto');

/** Сколько рисунков перебирает авто-режим (без самого «автоматически»). */
export const VALENTINKI_NEON_PATTERN_COUNT = VALENTINKI_NEON_MODES.length - 1;

/** Рисунок по умолчанию — «Волны» (гребни волны видно глазом). */
export const VALENTINKI_NEON_DEFAULT_INDEX = 2;

/** Шаг ячейки ленты, px (у программы — 18: короткие язычки сливались в рябь). */
export const VALENTINKI_NEON_SEGMENT_STEP_PX = 18;

/** Ступеней по цвету (для радуги). */
export const VALENTINKI_NEON_COLOR_STEPS = 32;

/** Ступеней по яркости. */
export const VALENTINKI_NEON_LEVEL_STEPS = 4;

/** Прозрачность ядра сегмента по уровню яркости (потухший — почти не виден). */
export const VALENTINKI_NEON_LEVEL_ALPHA = [0.07, 0.3, 0.62, 1] as const;

/** Палитра ленты: красный, зелёный, синий, жёлтый, белый, розовый, голубой. */
export const VALENTINKI_NEON_PALETTE: ReadonlyArray<readonly [number, number, number]> = [
  [255, 60, 50],
  [80, 255, 110],
  [80, 180, 255],
  [255, 190, 60],
  [255, 255, 255],
  [110, 255, 255],
  [120, 255, 255],
];

/** Смещение нити от края экрана (верх и низ), px. */
export const VALENTINKI_NEON_EDGE_OFFSET = 1.5;

/** Смещение боковой нити от края экрана, px (на пиксель больше — запись владельца). */
export const VALENTINKI_NEON_SIDE_OFFSET = VALENTINKI_NEON_EDGE_OFFSET + 1;

/** Дробная часть числа. */
function frac(v: number): number {
  return v - Math.floor(v);
}

/** НОД — для шага перебора рисунков в авто-режиме. */
function gcd(a: number, b: number): number {
  while (b !== 0) {
    const t = a % b;
    a = b;
    b = t;
  }
  return a;
}

/**
 * Перемешивание числа (простое, без Random): значение должно быть одинаковым при одном
 * и том же номере круга — иначе рисунок «прыгал» бы при перезапуске.
 */
function hash(n: number): number {
  let x = (BigInt(n) * 6364136223846793005n + 1442695040888963407n) & 0xffffffffffffffffn;
  x ^= x >> 33n;
  x = (x * 0xff51afd7ed558ccdn) & 0xffffffffffffffffn;
  x ^= x >> 33n;
  return Number(x % 1000000007n);
}

/**
 * Рисунок авто-режима для заданной минуты.
 *
 * Внутри круга (по числу рисунков) идут ВСЕ рисунки, каждый ровно один раз: порядок задан
 * шагом, взаимно простым с числом рисунков, а начало круга — случайное. Поэтому за круг узор
 * не повторяется, и каждый круг идёт по-своему (запись владельца, 04.12.2026).
 */
export function valentinkiNeonAutoPattern(minute: number): number {
  const n = VALENTINKI_NEON_PATTERN_COUNT;
  if (n < 1) return VALENTINKI_NEON_DEFAULT_INDEX;
  let stride = 3;
  while (stride > 1 && gcd(stride, n) !== 1) stride -= 1;
  const round = Math.floor(minute / n);
  const start = hash(round) % n;
  const pos = ((minute % n) + n) % n;
  return (pos * stride + start) % n;
}

/** Номер режима по имени (неизвестное — рисунок по умолчанию), как у программы. */
export function valentinkiNeonModeIndex(name: string | undefined): number {
  if (!name) return VALENTINKI_NEON_DEFAULT_INDEX;
  const v = name.trim().toLowerCase();
  const index = VALENTINKI_NEON_MODES.indexOf(v as (typeof VALENTINKI_NEON_MODES)[number]);
  return index >= 0 ? index : VALENTINKI_NEON_DEFAULT_INDEX;
}

/**
 * Какой рисунок горит **сейчас**: режим «автоматически» — это рисунок текущей минуты.
 *
 * Номер минуты — тот же, что у программы (`DateTime.Now.Ticks / 600000000`).
 */
export function valentinkiNeonEffectiveMode(mode: number, minute: number): number {
  if (mode !== VALENTINKI_NEON_AUTO_INDEX) return mode;
  return valentinkiNeonAutoPattern(minute);
}

/** Режимы, у которых цвет идёт радугой. */
function usesRainbow(mode: number): boolean {
  return mode === 3 || mode === 4 || mode === 7;
}

/**
 * Яркость сегмента по рисунку горения (0…1).
 *
 * ГЛАВНОЕ ПРАВИЛО (как у программы): длина волны задаётся ДОЛЕЙ длины ленты (`u` — где мы на
 * ленте, 0…1), а не числом сегментов. Иначе рисунок зависит от длины ленты и на длинной
 * полосе превращается в рябь.
 *
 * `i` — номер ячейки (в петле он общий для всех полос, поэтому рисунок продолжается через
 * угол), `u` — положение на ленте.
 */
export function valentinkiNeonLevel(mode: number, i: number, u: number, time: number): number {
  const t = u;
  const twoPi = 6.2831853;

  switch (mode) {
    case 0: {
      // Бегущие огни: яркая голова, за ней шлейф в треть ленты.
      const head = frac(time * 0.13);
      const d = frac(head - t);
      const dd = d > 0.5 ? 1 - d : d;
      return 0.04 + 0.96 * Math.exp(-6.5 * dd);
    }
    case 1: {
      // Мигание парами: соседние сегменты зажигаются вместе.
      const ph = Math.floor(i / 2) % 2 === 0 ? 0 : Math.PI;
      const s = Math.sin(time * 3.2 + ph);
      return 0.03 + 0.97 * Math.max(0, s);
    }
    case 2: {
      // Две волны навстречу: по два гребня на ленту.
      const w1 = Math.sin(time * 1.7 - t * 4 * twoPi);
      const w2 = Math.sin(time * 1.7 + t * 4 * twoPi + 1.2);
      const s = 0.5 * (w1 + w2);
      return 0.04 + 0.96 * (0.5 + 0.5 * s);
    }
    case 3: {
      // Радуга: по ленте идёт медленная волна яркости.
      const s = Math.sin(time * 1.5 - t * 2 * twoPi);
      return 0.16 + 0.84 * (0.5 + 0.5 * s);
    }
    case 4: {
      // Бегущая радуга: голова с хвостом.
      const head = frac(time * 0.12);
      const d = frac(head - t);
      const dd = d > 0.5 ? 1 - d : d;
      return 0.05 + 0.95 * Math.exp(-4.5 * dd);
    }
    case 5: {
      // «Театр»: из каждых трёх сегментов горит один, и тройка бежит по ленте.
      const g = Math.floor(t * 40 - time * 6);
      return g % 3 === 0 ? 1 : 0.03;
    }
    case 6: {
      // Комета: очень яркая голова, хвост короткий и резкий.
      const head = frac(time * 0.1);
      const d = frac(head - t);
      const dd = d > 0.5 ? 1 - d : d;
      return 0.03 + 0.97 * Math.exp(-11 * dd);
    }
    case 7: {
      // Метеор: длинный след, который постепенно гаснет.
      const head = frac(time * 0.16);
      const d = frac(head - t);
      const dd = d > 0.5 ? 1 - d : d;
      const k = Math.max(0, 1 - dd * 2.2);
      return 0.03 + 0.97 * k * k * k;
    }
    case 8: {
      // Заливка: по ленте идёт граница, за ней лента загорается.
      const front = frac(time * 0.11);
      let d = t - front;
      if (d < 0) d += 1;
      return 0.05 + 0.95 * (1 - Math.exp(-5 * d));
    }
    case 9: {
      // Ступени: восемь ярких лесенок бегут по ленте.
      const pos = frac(t - time * 0.22);
      const s = frac(pos * 8);
      return 0.04 + 0.96 * s * s;
    }
    default:
      return 0.5;
  }
}

/** Цвет по HSL (в .NET Framework своего метода нет — перенесли). */
export function valentinkiNeonHsl(h: number, s: number, l: number): [number, number, number] {
  let hh = h / 360;
  if (hh < 0) hh += 1;
  if (hh > 1) hh -= 1;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hh * 6) % 2) - 1));
  const m = l - c / 2;
  const hp = hh * 6;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hp < 1) {
    r = c;
    g = x;
  } else if (hp < 2) {
    r = x;
    g = c;
  } else if (hp < 3) {
    g = c;
    b = x;
  } else if (hp < 4) {
    g = x;
    b = c;
  } else if (hp < 5) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }
  const clamp = (v: number): number => Math.max(0, Math.min(255, Math.round((v + m) * 255)));
  return [clamp(r), clamp(g), clamp(b)];
}

/**
 * Номер цвета сегмента в палитре кадра (0…31).
 *
 * У радуги цвет зависит от ПОЛОЖЕНИЯ на ленте (`u`), а не от номера сегмента: иначе на
 * длинной ленте цвета мелькали бы рябью, а шли плавным градиентом.
 */
export function valentinkiNeonColorIndex(mode: number, i: number, u: number, time: number): number {
  const t = u;
  if (usesRainbow(mode)) {
    let hue: number;
    if (mode === 4 || mode === 7) {
      // Цвет тянется за головой: радуга закручивается вокруг бегущей точки.
      const speed = mode === 7 ? 0.16 : 0.12;
      const head = frac(time * speed);
      let d = frac(head - t);
      if (d > 0.5) d = 1 - d;
      hue = (head * 360 + d * 90) % 360;
    } else {
      // Радуга: цвет бежит по ленте медленно.
      hue = (t * 360 + time * 25) % 360;
    }
    if (hue < 0) hue += 360;
    return Math.floor((hue / 360) * VALENTINKI_NEON_COLOR_STEPS) % VALENTINKI_NEON_COLOR_STEPS;
  }
  if (mode === 8) {
    // Заливка: по фронту — цвет, перед ним — белый.
    const front = frac(time * 0.11);
    return t < front ? 0 : VALENTINKI_NEON_PALETTE.length - 1;
  }
  return i % VALENTINKI_NEON_PALETTE.length;
}

/** Цвет сегмента: палитра кадра (у радуги — своя, по 32 ступеням). */
export function valentinkiNeonSegmentColor(
  mode: number,
  colorIndex: number,
): readonly [number, number, number] {
  if (usesRainbow(mode)) {
    return valentinkiNeonHsl((colorIndex * 360) / VALENTINKI_NEON_COLOR_STEPS, 0.85, 0.55);
  }
  return VALENTINKI_NEON_PALETTE[colorIndex % VALENTINKI_NEON_PALETTE.length] as readonly [number, number, number];
}

/**
 * Геометрия петли по краям экрана.
 *
 * Четыре полосы — одна замкнутая лента: верх (направо), право (вниз), низ (налево), лево
 * (вверх). Длина — периметр рабочей области над панелью задач; нижний «край экрана» — верх
 * панели задач (если панели нет — низ экрана).
 */
export type ValentinkiNeonBand = {
  /** Номер полосы: 0 — верх, 1 — право, 2 — низ, 3 — лево. */
  band: 0 | 1 | 2 | 3;
  /** Начало полосы в петле, px. */
  start: number;
  /** Длина полосы, px. */
  length: number;
  /** Полоса идёт по петле в обратную сторону (низ и лево). */
  reverse: boolean;
};

export type ValentinkiNeonLoop = {
  /** Длина всей петли, px. */
  total: number;
  /** Полосы петли — по порядку обхода. */
  bands: readonly ValentinkiNeonBand[];
  /** Нижний край экрана для неона (верх панели задач), px. */
  bottomEdge: number;
  /** Высота рабочей области (до панели задач), px. */
  height: number;
};

/**
 * Нижний «край экрана» для неона: верх панели задач.
 *
 * Панель задач и есть нижний край (запись владельца, 04.12.2026): нить примыкает к ней,
 * а не уходит под неё.
 */
export function valentinkiNeonBottomEdge(taskbarTop: number, screenBottom: number): number {
  if (taskbarTop <= 0) return screenBottom;
  if (taskbarTop > screenBottom) return screenBottom;
  return taskbarTop;
}

/**
 * Точка полосы по её длине: 0 — начало, 1 — конец.
 *
 * Ориентация — как в программе: полосы нарисованы «как есть» (верх слева направо, право
 * сверху вниз, низ слева направо, лево сверху вниз), а разворот нижней и левой полос
 * относительно обхода петли учтён в расчёте ячеек (там, где `d0`/`d1` переворачиваются).
 * Если развернуть и здесь, рисунок в углах рвётся.
 */
export function valentinkiNeonBandPoint(
  band: ValentinkiNeonBand,
  u: number,
  screen: { width: number },
  bottomEdge: number,
): [number, number] {
  switch (band.band) {
    case 0:
      return [u * screen.width, VALENTINKI_NEON_EDGE_OFFSET];
    case 1:
      return [screen.width - VALENTINKI_NEON_SIDE_OFFSET, u * bottomEdge];
    case 2:
      return [u * screen.width, bottomEdge - VALENTINKI_NEON_EDGE_OFFSET];
    default:
      return [VALENTINKI_NEON_SIDE_OFFSET, u * bottomEdge];
  }
}

/**
 * Собрать петлю по краям экрана.
 *
 * `screen` — весь экран (левый верхний угол и размер), `bottomEdge` — верх панели задач.
 */
export function valentinkiNeonLoop(screen: { left: number; top: number; width: number; height: number }, bottomEdge: number): ValentinkiNeonLoop {
  const w = screen.width;
  const h = Math.max(0, bottomEdge - screen.top);
  const total = 2 * w + 2 * h;
  return {
    total,
    height: h,
    bottomEdge,
    bands: [
      { band: 0, start: 0, length: w, reverse: false },
      { band: 1, start: w, length: h, reverse: false },
      { band: 2, start: w + h, length: w, reverse: true },
      { band: 3, start: 2 * w + h, length: h, reverse: true },
    ],
  };
}
