import type { ValentinkiOverlaySceneState } from '@matricarmz/shared';

import {
  VALENTINKI_NEON_LEVEL_ALPHA,
  VALENTINKI_NEON_SEGMENT_STEP_PX,
  valentinkiNeonBandPoint,
  valentinkiNeonBottomEdge,
  valentinkiNeonColorIndex,
  valentinkiNeonEffectiveMode,
  valentinkiNeonLevel,
  valentinkiNeonLoop,
  valentinkiNeonModeIndex,
  valentinkiNeonSegmentColor,
} from './neon.js';

/**
 * Сцена нативного оверлея — то, что видно оператору поверх чужих программ.
 *
 * Две сцены в одном окне:
 *  * **«Календарь РМЗ»** — прозрачные часы над панелью задач (три этажа, как у программы);
 *  * **неоновая лента** — замкнутая лента по краям экрана с рисунком мигания.
 *
 * ПОЧЕМУ СЦЕНА ОТДЕЛЬНЫМ ФАЙЛОМ, А НЕ СТРОКОЙ HTML: формулы рисунков неона живут в
 * `neon.ts` и покрыты тестом. Если бы сцена была строкой в главном процессе, формулы
 * пришлось бы либо продублировать в строке (и тогда их никто не проверит), либо заводить
 * второй экземпляр кода в main — ровно то, что Ф1 вычистил из контура «Валентинок».
 *
 * КАК ПРИХОДИТ СОСТОЯНИЕ: главный процесс читает настройки программы (`settings.ini`) и раз
 * в секунду вызывает `window.__valentinkiApply(state)`. Никаких прав у сцены нет.
 */

/** Отступ виджета от верха панели задач, px (`MarginBottom` программы). */
const MARGIN_BOTTOM = 28;
/** Боковые этажи уже времени на 10 % (`SideWidthRatio` программы). */
const SIDE_WIDTH_RATIO = 0.9;
/** Границы кегля при подборе под ширину (`FitFontSize` программы). */
const FIT_SIZE_MIN = 5;
const FIT_SIZE_MAX = 160;

/** Текущее состояние сцены (последнее полученное от главного процесса). */
let state: ValentinkiOverlaySceneState | null = null;

/** Холст неоновой ленты. */
let canvas: HTMLCanvasElement | null = null;
let ctx: CanvasRenderingContext2D | null = null;
/** Отдельный холст для измерения текста (как у программы — измерения не влияют на вид). */
let measureCtx: CanvasRenderingContext2D | null = null;
/** Идентификатор кадра анимации неона. */
let rafHandle = 0;
/** Минимальный интервал между кадрами ленты, мс (≈30 к/с — по бюджету Ф0). */
const NEON_FRAME_INTERVAL_MS = 1000 / 30;
/** Время последнего нарисованного кадра ленты, мс. */
let lastNeonFrame = 0;
/**
 * Счётчик реальных отрисовок ленты.
 *
 * Нужен для приёмки: «частота кадров» по `requestAnimationFrame` ничего не говорит — сам
 * браузер зовёт его 60–100 раз в секунду, а рисовать ленту 60 раз в секунду не нужно
 * (бюджет Ф0 — не выше примерно 30 отрисовок в секунду).
 */
let neonDraws = 0;

/** Сколько раз лента нарисована с последнего запроса (счётчик живёт в окне). */
export function valentinkiNeonDraws(): number {
  return neonDraws;
}
/** Режим неона, посчитанный на текущую минуту (в «авто»-режиме он меняется раз в минуту). */
let neonMode = 0;
/** Минута, на которой посчитан режим. */
let neonModeMinute = -1;

/** Ширина строки в пикселях при заданном кегле и жирности. */
function measure(text: string, font: string, weight: string, sizePx: number): number {
  if (!measureCtx) return 0;
  measureCtx.font = `${weight} ${sizePx}px "${font}", "Segoe UI", sans-serif`;
  return measureCtx.measureText(text).width;
}

/** Кегль, при котором строка занимает ровно целевую ширину (как `FitFontSize` программы). */
function fitSize(text: string, font: string, weight: string, targetWidth: number): number {
  const base = measure(text, font, weight, 100);
  if (!(base > 0)) return FIT_SIZE_MIN;
  const size = (100 * targetWidth) / base;
  return Math.min(FIT_SIZE_MAX, Math.max(FIT_SIZE_MIN, size));
}

/** Первая буква заглавная — «пятница» → «Пятница». */
function capitalize(text: string): string {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/* ───────────────────────── Сцена «Календарь РМЗ» ───────────────────────── */

/**
 * Три этажа виджета — как у программы: день недели, время, дата.
 *
 * Раскладка повторяет её: время вписывается в ширину из настроек, боковые этажи — в 0,9
 * ширины времени, у каждой строки тень со сдвигом +1/+2 px.
 */
function renderClock(): void {
  const root = document.getElementById('clock');
  if (!root || !state) return;
  root.textContent = '';
  root.className = '';
  if (!state.clock) return;

  const a = state.appearance;
  const colors = state.colors;
  const now = new Date();
  const font = a.font || 'Segoe UI';
  const weekdayLong = capitalize(new Intl.DateTimeFormat('ru-RU', { weekday: 'long' }).format(now));
  const weekdayShort = capitalize(new Intl.DateTimeFormat('ru-RU', { weekday: 'short' }).format(now));
  const monthShort = new Intl.DateTimeFormat('ru-RU', { month: 'short' }).format(now).replace(/\.$/, '');
  const dayNumber = new Intl.DateTimeFormat('ru-RU', { day: 'numeric' }).format(now);
  const timeText = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', hour12: false }).format(now);
  const dayMonth = `${dayNumber} ${new Intl.DateTimeFormat('ru-RU', { month: 'long' }).format(now)}`;

  root.style.fontFamily = `"${font}", "Segoe UI", sans-serif`;
  root.style.bottom = `${state.geometry.screenHeight - state.geometry.workAreaBottom + MARGIN_BOTTOM}px`;

  const floor = (text: string, color: string, weight: string, sizePx: number): HTMLDivElement => {
    const el = document.createElement('div');
    el.textContent = text;
    el.style.color = color;
    el.style.fontWeight = weight;
    el.style.fontSize = `${sizePx}px`;
    return el;
  };

  if (a.variant === 1) {
    root.className = 'oneline';
    root.appendChild(
      floor(`${weekdayShort}, ${dayNumber} ${monthShort}, ${timeText}`, colors.floor2, a.bold ? '700' : '400', Math.round(a.size * 1.3333)),
    );
    return;
  }

  const sideWeight = a.bold ? '700' : '400';
  const timeSize = fitSize(timeText, font, '700', a.width);
  const timeWidth = measure(timeText, font, '700', timeSize);
  const sideSize = Math.min(
    fitSize(weekdayLong, font, sideWeight, timeWidth * SIDE_WIDTH_RATIO),
    fitSize(dayMonth, font, sideWeight, timeWidth * SIDE_WIDTH_RATIO),
  );
  root.appendChild(floor(weekdayLong, colors.floor1, sideWeight, sideSize));
  root.appendChild(floor(timeText, colors.floor2, '700', timeSize));
  root.appendChild(floor(dayMonth, colors.floor3, sideWeight, sideSize));
}

/* ───────────────────────── Сцена неоновой ленты ───────────────────────── */

/**
 * Перерисовать ленту.
 *
 * Лента — **одна замкнутая петля**: верх → право → низ → лево. Ячейки считаются от
 * начала петли, поэтому в углах рисунок не рвётся (запись владельца, 04.12.2026: «надо их
 * закольцеовать, чтобы рисунок мигания работал как на единой ленте»).
 */
function renderNeon(time: number): void {
  if (!ctx || !canvas || !state) return;
  const width = state.geometry.screenWidth;
  const height = state.geometry.screenHeight;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  ctx.clearRect(0, 0, width, height);
  neonDraws += 1;
  if (!state.neon.enabled) return;

  // Нижний край экрана для неона — верх панели задач (или низ экрана, если панели нет).
  const bottomEdge = valentinkiNeonBottomEdge(state.geometry.workAreaBottom, height);
  const screen = { left: 0, top: 0, width, height };
  const loop = valentinkiNeonLoop(screen, bottomEdge);

  // Режим: в «авто» — рисунок текущей минуты, он меняется раз в минуту.
  const minute = Math.floor(Date.now() / 60000);
  if (minute !== neonModeMinute) {
    neonModeMinute = minute;
    neonMode = valentinkiNeonEffectiveMode(valentinkiNeonModeIndex(state.neon.mode), minute);
  }
  const mode = neonMode;

  // Подложка-лента: тёмная полоса, чтобы свет читался как лента (сначала она, потом свет).
  ctx.lineCap = 'butt';
  ctx.strokeStyle = 'rgba(26, 24, 30, 0.43)';
  ctx.lineWidth = 2.8;
  for (const band of loop.bands) {
    const [x0, y0] = valentinkiNeonBandPoint(band, 0, screen, bottomEdge);
    const [x1, y1] = valentinkiNeonBandPoint(band, 1, screen, bottomEdge);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }

  // Свет: широкий ореол, потом тонкое ядро. Каждый сегмент — отдельным отрезком, иначе
  // лента слилась бы в сплошную нить и рисунка не было бы видно.
  const step = VALENTINKI_NEON_SEGMENT_STEP_PX;
  for (const band of loop.bands) {
    const s0 = band.reverse ? band.start + band.length : band.start;
    const s1 = band.reverse ? band.start : band.start + band.length;
    const sFrom = Math.min(s0, s1);
    const sTo = Math.max(s0, s1);
    const kFirst = Math.floor(sFrom / step);
    const kLast = Math.floor((sTo - 0.001) / step);

    for (let k = kFirst; k <= kLast; k += 1) {
      const cellS = k * step;
      const cellEnd = cellS + step * 0.62;
      const d0 = band.reverse ? band.start + band.length - cellEnd : cellS - band.start;
      const d1 = band.reverse ? band.start + band.length - cellS : cellEnd - band.start;
      const a = Math.max(0, Math.min(d0, d1));
      const b = Math.min(band.length, Math.max(d0, d1));
      if (b - a < 0.5) continue;

      // Положение на петле — по нему считается рисунок (длина волны задаётся долей ленты).
      const u = cellS / loop.total;
      let level = valentinkiNeonLevel(mode, k, u, time);
      if (level <= 0.04) continue;
      level = level * level;

      const colorIndex = valentinkiNeonColorIndex(mode, k, u, time);
      const [cr, cg, cb] = valentinkiNeonSegmentColor(mode, colorIndex);
      const lit = VALENTINKI_NEON_LEVEL_ALPHA[Math.min(3, Math.round(level * 3))] ?? 1;

      const [x0, y0] = valentinkiNeonBandPoint(band, a / band.length, screen, bottomEdge);
      const [x1, y1] = valentinkiNeonBandPoint(band, b / band.length, screen, bottomEdge);

      // Ореол: чем ярче сегмент, тем шире и плотнее свечение вокруг него.
      const bloom = Math.round(52 * lit);
      if (bloom > 3) {
        ctx.strokeStyle = `rgba(${cr}, ${cg}, ${cb}, ${bloom / 255})`;
        ctx.lineWidth = 7;
        strokeSegment(x0, y0, x1, y1);
      }
      const glow = Math.round(70 * lit);
      if (glow > 4) {
        ctx.strokeStyle = `rgba(${cr}, ${cg}, ${cb}, ${glow / 255})`;
        ctx.lineWidth = 3.4;
        strokeSegment(x0, y0, x1, y1);
      }
      ctx.strokeStyle = `rgba(${cr}, ${cg}, ${cb}, ${lit})`;
      ctx.lineWidth = 1.8;
      strokeSegment(x0, y0, x1, y1);
    }
  }
}

/** Один отрезок сегмента — отдельным штрихом (иначе сегменты слиплись бы в нить). */
function strokeSegment(x0: number, y0: number, x1: number, y1: number): void {
  if (!ctx) return;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

/**
 * Кадр анимации неона: рисуем ленту и просим следующий кадр.
 *
 * Частота ограничена: `requestAnimationFrame` на 60-герцевом экране даёт 60 кадров в секунду,
 * а бюджет Ф0 — «не выше примерно 30 к/с» (лишние кадры только жгут процессор, лента
 * мигает с той же скоростью).
 */
function neonFrame(): void {
  rafHandle = requestAnimationFrame(neonFrame);
  const now = performance.now();
  if (now - lastNeonFrame < NEON_FRAME_INTERVAL_MS) return;
  lastNeonFrame = now;
  renderNeon(now / 1000);
}

/** Запустить или остановить анимацию ленты — по состоянию, а не всегда. */
function syncNeonAnimation(): void {
  const wanted = Boolean(state?.neon.enabled);
  if (wanted && !rafHandle) {
    rafHandle = requestAnimationFrame(neonFrame);
  }
  if (!wanted && rafHandle) {
    cancelAnimationFrame(rafHandle);
    rafHandle = 0;
  }
}

/**
 * Принять состояние от главного процесса.
 *
 * Единственная точка входа сцены: и виджет, и лента смотрят только на неё.
 */
export function applyState(next: ValentinkiOverlaySceneState | null): void {
  state = next;
  renderClock();
  syncNeonAnimation();
  if (state?.neon.enabled) renderNeon(performance.now() / 1000);
}

/** Подготовка сцены: холсты и измеритель текста. */
function boot(): void {
  canvas = document.getElementById('neon') as HTMLCanvasElement | null;
  ctx = canvas?.getContext('2d') ?? null;
  const measureCanvas = document.createElement('canvas');
  measureCtx = measureCanvas.getContext('2d');
  applyState(null);
}

// Сцена живёт в отдельном окне без прелоада: состояние приходит вызовом из главного процесса.
declare global {
  interface Window {
    __valentinkiApply?: (state: ValentinkiOverlaySceneState | null) => void;
    __valentinkiNeonDraws?: () => number;
  }
}

window.__valentinkiApply = applyState;
window.__valentinkiNeonDraws = valentinkiNeonDraws;
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
