/**
 * Фейерверки — **чистые расчёты**: палитры, цвет искры и план салюта.
 *
 * Источник — программа «Валентинки» (C#): `knowledge/tools/festive/Fireworks.cs`,
 * `knowledge/tools/festive/FireworksPlan.cs`, `knowledge/tools/common/FireworkModes.cs`.
 * Формулы перенесены как есть: план салюта у программы разложен по сетке, а не «случайно
 * по экрану» — так салют гарантированно разбросан и каждый раз выглядит по-разному.
 *
 * Рисует сцена (`scene.ts`), а проверяет всё это `fireworks.test.ts`.
 */

/** Сколько искр в одном взрыве (`Fireworks.Sparks`). */
export const VALENTINKI_FIREWORK_SPARKS = 26;

/** Радиус взрыва «обычного» размера на экране 1920×1080, px. */
export const VALENTINKI_FIREWORK_NATURAL_RADIUS = 62;

/** Больше взрыв не делаем: окно одного взрыва — 224 px вместе со свечением. */
export const VALENTINKI_FIREWORK_MAX_RADIUS = 96;

/**
 * Границы случайного размера взрыва.
 *
 * Решение владельца 26.12.2026: размер больше не выбирают — каждый взрыв получает
 * свой размер случайно в этих пределах. «Все типы и размеры» работают в одном салюте.
 */
export const VALENTINKI_FIREWORK_SIZE_MIN_FACTOR = 0.62;
export const VALENTINKI_FIREWORK_SIZE_MAX_FACTOR = 1.52;

/** Сколько живёт один взрыв, с. */
export const VALENTINKI_FIREWORK_BURST_LIFE = 1.25;

/**
 * Через сколько после запуска — первый салют, с (`Fireworks.FirstSalvoDelay`).
 *
 * Владелец должен сразу увидеть, что фейерверки работают, — ждать пол-интервала нельзя.
 */
export const VALENTINKI_FIREWORK_FIRST_SALVO_DELAY_SECONDS = 5;

/** Кадр во время салюта, мс (у программы — 40 мс, около 25 кадров в секунду). */
export const VALENTINKI_FIREWORK_FRAME_MS = 40;

/** Кадр между салютами, мс (салютов нет — процесс почти молчит). */
export const VALENTINKI_FIREWORK_IDLE_FRAME_MS = 250;

/**
 * Когда начинать следующий салют — **от начала текущего**, а не от его конца.
 *
 * Именно так у программы (`Fireworks.StartSalvo`: `_nextSalvo = Now.AddMinutes(interval)`),
 * поэтому «раз в 30 минут» означает 30 минут между НАЧАЛАМИ салютов, а не пауза в 30 минут
 * после конца салюта.
 */
export function valentinkiFireworkNextSalvoDelayMs(intervalMinutes: number): number {
  return Math.max(0, intervalMinutes) * 60000;
}

/**
 * Когда назначить следующий салют, если интервал **поменяли**.
 *
 * У программы так же (`Fireworks.cs`): сменили интервал — следующий салют планируется по
 * новому значению от текущего момента. Иначе оператор переключил интервал и ждал старого
 * ещё пол-интервала, а критерий Ф2 — «переключение действует сразу».
 */
export function valentinkiFireworkRescheduleAt(now: number, intervalMinutes: number): number {
  return now + valentinkiFireworkNextSalvoDelayMs(intervalMinutes);
}

/** Типы вспышки (`FireworkModes.TypeNames`). */
export const VALENTINKI_FIREWORK_TYPE_RING = 0;
export const VALENTINKI_FIREWORK_TYPE_SPHERE = 1;
export const VALENTINKI_FIREWORK_TYPE_WILLOW = 2;
export const VALENTINKI_FIREWORK_TYPE_SHARDS = 3;

/** Палитра «тёплые (янтарь)». */
export const VALENTINKI_FIREWORK_WARM: ReadonlyArray<readonly [number, number, number]> = [
  [240, 176, 60],
  [255, 132, 40],
  [255, 214, 130],
  [236, 96, 48],
  [255, 244, 210],
];

/** Палитра «холодные (неон)». */
export const VALENTINKI_FIREWORK_COOL: ReadonlyArray<readonly [number, number, number]> = [
  [96, 216, 255],
  [128, 150, 255],
  [216, 130, 255],
  [96, 255, 210],
  [168, 206, 255],
];

/** HSV → цвет (в .NET Framework своего метода нет — перенесли). */
export function valentinkiFireworkHsv(h: number, s: number, v: number): [number, number, number] {
  let hh = h;
  if (hh < 0) hh += 1;
  if (hh > 1) hh -= 1;
  const i = Math.floor(hh * 6);
  const f = hh * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const tt = v * (1 - (1 - f) * s);
  let r = 0;
  let g = 0;
  let b = 0;
  switch (i % 6) {
    case 0:
      r = v;
      g = tt;
      b = p;
      break;
    case 1:
      r = q;
      g = v;
      b = p;
      break;
    case 2:
      r = p;
      g = v;
      b = tt;
      break;
    case 3:
      r = p;
      g = q;
      b = v;
      break;
    case 4:
      r = tt;
      g = p;
      b = v;
      break;
    default:
      r = v;
      g = p;
      b = q;
      break;
  }
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}

/** Взять цвет из палитры по кругу (с запасным белым — список не должен быть пустым). */
function pickPaletteColor(
  palette: ReadonlyArray<readonly [number, number, number]>,
  index: number,
): [number, number, number] {
  const found = palette[index % palette.length];
  return found ? [found[0], found[1], found[2]] : [255, 255, 255];
}

/**
 * Цвет искры по палитре и номеру.
 *
 * Тёплая — по кругу, холодная — по кругу, праздничная — настоящая радуга (HSV), и её тон
 * зависит от зерна взрыва, поэтому два взрыва подряд не выглядят одинаково.
 */
export function valentinkiFireworkSparkColor(
  palette: number,
  index: number,
  seed: number,
): [number, number, number] {
  if (palette === 1) return pickPaletteColor(VALENTINKI_FIREWORK_COOL, index);
  if (palette === 2) {
    const hue = ((index * 37 + (seed % 360)) % 360) / 360;
    return valentinkiFireworkHsv(hue, 0.82, 1);
  }
  return pickPaletteColor(VALENTINKI_FIREWORK_WARM, index);
}

/** Настройки салюта — из `[festive]` файла программы. */
export type ValentinkiFireworkOptions = {
  /** Длительность салюта, с. */
  durationSec: number;
  /** Темп: взрывов в секунду. */
  tempo: number;
  /** Размер: 0 — мелкий, 1 — обычный, 2 — крупный, 3 — случайный. */
  size: number;
  /** Тип вспышки: 0 — кольцо, 1 — сфера, 2 — ива, 3 — осколки. */
  type: number;
  /** Палитра: 0 — тёплая, 1 — холодная, 2 — праздничная. */
  palette: number;
  /** Яркость, 0.4…1.5. */
  brightness: number;
  /** «Рандомизировать всё»: тип, палитра, размер и яркость меняются от салюта к салюту. */
  randomizeAll: boolean;
};

/** Один взрыв в салюте. */
export type ValentinkiFireworkBurst = {
  /** Момент появления, с от начала салюта. */
  time: number;
  /** Центр взрыва на экране, px. */
  x: number;
  y: number;
  /** Радиус взрыва, px. */
  radius: number;
  /** Сколько живёт взрыв, с. */
  life: number;
  /** Тип вспышки. */
  type: number;
  /** Палитра. */
  palette: number;
  /** Яркость. */
  brightness: number;
  /** Зерно для рисования искр (чтобы взрыв не менялся от кадра к кадру). */
  seed: number;
};

/**
 * Генератор случайных чисел по зерну (у программы — `new Random(seed)`).
 *
 * Нужен, чтобы «повторять один и тот же салют» работало: с одним зерном план получается
 * одинаковым, с разными — разным.
 */
export function valentinkiFireworkRandom(seed: number): () => number {
  let a = (seed | 0) + 0x6d2b79f5;
  return () => {
    a = Math.imul(a ^ (a >>> 15), 1 | a);
    a = (a + Math.imul(a ^ (a >>> 7), 61 | a)) ^ a;
    return ((a ^ (a >>> 14)) >>> 0) / 4294967296;
  };
}

/** Сколько взрывов в салюте: темп (взрывов в секунду) на секунды. */
export function valentinkiFireworkBurstCount(options: ValentinkiFireworkOptions): number {
  const n = options.durationSec * options.tempo;
  return n > 0 ? n : 0;
}

/**
 * Построить план салюта: сколько взрывов, где и какого размера.
 *
 * Взрывы разложены по **сетке**: их N — значит экран делится примерно на √N на √N ячеек,
 * и в каждой ячейке свой взрыв со случайным сдвигом. Так салют гарантированно разбросан
 * по всему экрану (а не сваливается в один угол, как бывает при честном «случайно»).
 */
export function valentinkiFireworkPlan(
  screen: { width: number; height: number },
  options: ValentinkiFireworkOptions,
  seed: number,
): ValentinkiFireworkBurst[] {
  const n = valentinkiFireworkBurstCount(options);
  if (n === 0) return [];

  const rnd = valentinkiFireworkRandom(seed);
  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  const cells = cols * rows;
  const cellW = screen.width / cols;
  const cellH = screen.height / rows;

  // Естественный радиус масштабируется под экран: на 1080p — 62 px.
  let natural = VALENTINKI_FIREWORK_NATURAL_RADIUS * (Math.min(screen.width, screen.height) / 1080);
  if (natural < 24) natural = 24;
  if (natural > VALENTINKI_FIREWORK_MAX_RADIUS) natural = VALENTINKI_FIREWORK_MAX_RADIUS;

  // Порядок ячеек перемешиваем: очередность взрывов тоже случайная.
  const order = Array.from({ length: cells }, (_v, i) => i);
  for (let i = cells - 1; i > 0; i -= 1) {
    const j = Math.floor(rnd() * (i + 1));
    const tmp = order[i] as number;
    order[i] = order[j] as number;
    order[j] = tmp;
  }

  const step = options.tempo > 0 ? 1 / options.tempo : 1;
  const bursts: ValentinkiFireworkBurst[] = [];
  for (let i = 0; i < n; i += 1) {
    const cell = order[i] as number;
    const col = cell % cols;
    const row = Math.floor(cell / cols);

    // Размер и тип — свои у каждого взрыва (решение владельца 26.12.2026):
    // все четыре типа и разные размеры идут в одном салюте, а не выбираются на салют.
    const factor =
      VALENTINKI_FIREWORK_SIZE_MIN_FACTOR +
      rnd() * (VALENTINKI_FIREWORK_SIZE_MAX_FACTOR - VALENTINKI_FIREWORK_SIZE_MIN_FACTOR);
    const type = Math.floor(rnd() * 4);
    let radius = natural * factor;
    radius *= 0.88 + rnd() * 0.24;
    // Взрыв должен поместиться в свою ячейку и в окно.
    const cellCap = Math.min(cellW, cellH) * 0.48;
    if (radius > cellCap) radius = cellCap;
    if (radius > VALENTINKI_FIREWORK_MAX_RADIUS) radius = VALENTINKI_FIREWORK_MAX_RADIUS;
    if (radius < 12) radius = 12;

    // Место: случайный сдвиг внутри ячейки, и не вылезает за экран.
    let cx = (col + 0.5) * cellW + (rnd() - 0.5) * cellW * 0.55;
    let cy = (row + 0.5) * cellH + (rnd() - 0.5) * cellH * 0.55;
    if (cx < radius) cx = radius;
    if (cx > screen.width - radius) cx = screen.width - radius;
    if (cy < radius) cy = radius;
    if (cy > screen.height - radius) cy = screen.height - radius;

    // Время: ровный шаг плюс разброс — взрывы идут не «по метрону».
    let t = i * step + (rnd() - 0.5) * step * 0.6;
    if (t < 0) t = 0;
    if (t > options.durationSec - 0.05) t = options.durationSec - 0.05;

    let life = VALENTINKI_FIREWORK_BURST_LIFE;
    const tail = options.durationSec - t + 0.5;
    if (life > tail) life = tail;

    bursts.push({
      time: t,
      x: cx,
      y: cy,
      radius,
      life,
      type,
      palette: options.palette,
      brightness: options.brightness,
      seed: seed * 31 + i * 7919,
    });
  }
  return bursts;
}

/**
 * Перемешать выбор в начале салюта («рандомизировать всё»).
 *
 * Зачем: «случайный размер» и «выбранный руками размер» спорят друг с другом. Когда
 * владелец включил «рандомизировать всё», его ручной выбор не действует — иначе салют
 * будет то «выбранным», то «случайным».
 */
export function valentinkiFireworkRandomizeInPlace(
  options: ValentinkiFireworkOptions,
  rnd: () => number,
): ValentinkiFireworkOptions {
  return {
    ...options,
    type: Math.floor(rnd() * 4),
    palette: Math.floor(rnd() * 3),
    size: Math.floor(rnd() * 4),
    brightness: 0.55 + rnd() * 0.85,
  };
}
